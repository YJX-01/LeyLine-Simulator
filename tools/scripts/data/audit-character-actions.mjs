import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createRuntimeCatalog } from '../../lib/catalog/runtime-catalog.mjs';
import { loadContentSchema } from '../../lib/catalog/load-content-schema.mjs';
import { readContentSource } from '../../lib/catalog/content-source.mjs';
import { metadataAcquisitionPath } from '../../../src/schema/src/content/metadata-fields.ts';

const root = resolve(import.meta.dirname, '../../..');
const args = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const [key, value] = args.splice(index, 2);
  if (!value || value.startsWith('--')) throw new Error(`${key} 需要文件名。`);
  return value;
}

const reportPath = option('--report');
const flags = new Set(args);
for (const flag of flags) {
  if (!['--json', '--check', '--verbose', '--diff'].includes(flag)) {
    throw new Error(`未知动作审计参数：${flag}`);
  }
}

const GCSIM_KEY_ALIASES = {
  kaedeharakazuha: 'kazuha',
  kamisatoayaka: 'ayaka',
  kamisatoayato: 'ayato',
  raidenshogun: 'raiden',
  sangonomiyakokomi: 'kokomi',
  kujousara: 'sara',
  shikanoinheizou: 'heizou',
  aratakiitto: 'itto',
  yaemiko: 'yaemiko',
  kukishinobu: 'kuki',
  yumemizukimizuki: 'mizuki',
  hutao: 'hutao',
  yunjin: 'yunjin',
};

const GCSIM_PR_REFS = {
  vodyanitsa: 'origin/pr-3274',
  linnea: 'origin/pr-2596',
  nefer: 'origin/pr-3285',
};

const GCSIM_ACTION_TO_CANCEL = {
  ActionAttack: 'normal',
  ActionCharge: 'charged',
  ActionLowPlunge: 'plunge',
  ActionHighPlunge: 'plunge',
  ActionSkill: 'skill',
  ActionBurst: 'burst',
  ActionDash: 'dash',
  ActionJump: 'jump',
  ActionWalk: 'walk',
  ActionSwap: 'swap',
  ActionAim: 'aim',
};

function loadGcsimFilesForCharacter(charId) {
  const gcsimRoot = resolve(root, '.references/gcsim');
  if (!existsSync(gcsimRoot)) return null;

  const key = GCSIM_KEY_ALIASES[charId] ?? charId;
  const charDir = resolve(gcsimRoot, 'internal/characters', key);
  const fileNames = ['attack.go', 'charge.go', 'plunge.go', 'skill.go', 'burst.go', 'aim.go'];
  const files = {};
  let sourcePrefix = '';

  if (existsSync(charDir)) {
    sourcePrefix = `gcsim:internal/characters/${key}`;
    for (const fn of fileNames) {
      const full = resolve(charDir, fn);
      if (existsSync(full)) files[fn] = readFileSync(full, 'utf8');
    }
  } else if (GCSIM_PR_REFS[charId]) {
    const ref = GCSIM_PR_REFS[charId];
    sourcePrefix = `gcsim:${ref}:internal/characters/${key}`;
    for (const fn of fileNames) {
      try {
        const txt = execFileSync(
          'git',
          ['-C', gcsimRoot, 'show', `${ref}:internal/characters/${key}/${fn}`],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        );
        if (txt) files[fn] = txt;
      } catch {
        // file absent on branch
      }
    }
  }

  if (Object.keys(files).length === 0) return null;
  return { key, sourcePrefix, files };
}

function evalSimpleArith(expr) {
  const cleaned = expr.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!/^-?\d+(?:\.\d+)?(?:\s*[+-]\s*\d+(?:\.\d+)?)*$/.test(cleaned)) return null;
  let total = 0;
  let sign = 1;
  for (const token of cleaned.match(/[+-]|\d+(?:\.\d+)?/g) ?? []) {
    if (token === '+') sign = 1;
    else if (token === '-') sign = -1;
    else {
      total += sign * Number(token);
      sign = 1;
    }
  }
  return total;
}

function parseIntList(str) {
  const nums = [];
  for (const part of str.split(',')) {
    const val = evalSimpleArith(part);
    if (val !== null) nums.push(Math.round(val));
  }
  return nums;
}

function parseNumberList(str) {
  const nums = [];
  for (const part of str.split(',')) {
    const val = evalSimpleArith(part);
    if (val !== null) nums.push(val);
  }
  return nums;
}

function parseSingleCancelBlock(code, varExpr) {
  const escaped = varExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const abilMatch = code.match(new RegExp(`${escaped}\\s*=\\s*frames\\.InitAbilSlice\\(([^)]+)\\)`));
  const normMatch = code.match(new RegExp(`${escaped}\\s*=\\s*frames\\.InitNormalCancelSlice\\([^,]+,([^)]+)\\)`));
  const animExpr = abilMatch ? abilMatch[1] : normMatch ? normMatch[1] : null;
  const anim = animExpr !== null ? evalSimpleArith(animExpr) : null;
  if (anim === null) return null;

  const cancels = {};
  const assignRe = new RegExp(`${escaped}\\[action\\.(\\w+)\\]\\s*=\\s*([^\\n/]+)`, 'g');
  for (const m of code.matchAll(assignRe)) {
    const cancelKey = GCSIM_ACTION_TO_CANCEL[m[1]];
    const val = evalSimpleArith(m[2]);
    if (cancelKey && val !== null) cancels[cancelKey] = Math.round(val);
  }
  return { anim: Math.round(anim), cancels };
}

function parseGcsimReference(refBundle) {
  const entries = new Map(); // key: `${kind}:${variant}` -> { anim, hit, cancels, hitlagHalt, source }

  // 1. Normal attacks (attack.go)
  if (refBundle.files['attack.go']) {
    const code = refBundle.files['attack.go'];
    const source = `${refBundle.sourcePrefix}/attack.go`;

    const hitmarksBlock = code.match(/attackHitmarks\s*=\s*\[\]\[\]int\{([\s\S]*?)\n\s*\}/);
    const hitmarksPerStep = [];
    if (hitmarksBlock) {
      for (const row of hitmarksBlock[1].matchAll(/\{([^}]*)\}/g)) {
        const nums = parseIntList(row[1]);
        if (nums.length) hitmarksPerStep.push(nums);
      }
    }

    const haltBlock = code.match(/attackHitlagHaltFrame\s*=\s*\[\]\[\]float64\{([\s\S]*?)\n\s*\}/);
    const haltPerStep = [];
    if (haltBlock) {
      for (const row of haltBlock[1].matchAll(/\{([^}]*)\}/g)) {
        const nums = parseNumberList(row[1]);
        if (nums.length) haltPerStep.push(nums);
      }
    } else {
      const flatHalt = code.match(/attackHitlagHaltFrame\s*=\s*\[\]float64\{([^}]*)\}/);
      if (flatHalt) {
        for (const v of parseNumberList(flatHalt[1])) haltPerStep.push([v]);
      }
    }

    for (let i = 0; i < 8; i++) {
      const parsed = parseSingleCancelBlock(code, `attackFrames[${i}]`);
      if (!parsed) continue;
      const stepHitmarks = hitmarksPerStep[i];
      const stepHalt = haltPerStep[i];
      const haltVal = stepHalt && stepHalt.length === 1
        ? (stepHalt[0] > 0 && stepHalt[0] < 1 ? Math.round(stepHalt[0] * 60) : Math.round(stepHalt[0]))
        : null;
      entries.set(`normal:a${i + 1}`, {
        anim: parsed.anim,
        hit: stepHitmarks?.length ? stepHitmarks[stepHitmarks.length - 1] : null,
        cancels: parsed.cancels,
        hitlagHalt: haltVal,
        source,
      });
    }
  }

  // 2. Charged attack (charge.go)
  if (refBundle.files['charge.go']) {
    const code = refBundle.files['charge.go'];
    const source = `${refBundle.sourcePrefix}/charge.go`;
    const parsed = parseSingleCancelBlock(code, 'chargeFrames');
    const hitMatch = code.match(/(?:chargeHitmark|hitmark)\s*=\s*(\d+)/);
    if (parsed) {
      entries.set('charged:charged', {
        anim: parsed.anim,
        hit: hitMatch ? Number(hitMatch[1]) : null,
        cancels: parsed.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 3. Skill (skill.go)
  if (refBundle.files['skill.go']) {
    const code = refBundle.files['skill.go'];
    const source = `${refBundle.sourcePrefix}/skill.go`;
    const plain = parseSingleCancelBlock(code, 'skillFrames');
    const hitMatch = code.match(/(?:skillHitmark|ousiaBubbleHitmark|pressHitmark)\s*=\s*(\d+)/);
    if (plain) {
      entries.set('skill:tap', {
        anim: plain.anim,
        hit: hitMatch ? Number(hitMatch[1]) : null,
        cancels: plain.cancels,
        hitlagHalt: null,
        source,
      });
    }
    const ousia = parseSingleCancelBlock(code, 'skillFrames[ousia]');
    if (ousia) {
      entries.set('skill:tap', {
        anim: ousia.anim,
        hit: hitMatch ? Number(hitMatch[1]) : null,
        cancels: ousia.cancels,
        hitlagHalt: null,
        source,
      });
    }
    const pneuma = parseSingleCancelBlock(code, 'skillFrames[pneuma]');
    if (pneuma) {
      entries.set('skill:pneuma', {
        anim: pneuma.anim,
        hit: null,
        cancels: pneuma.cancels,
        hitlagHalt: null,
        source,
      });
    }
    const press = parseSingleCancelBlock(code, 'skillPressFrames') ?? parseSingleCancelBlock(code, 'skillFrames[0]');
    if (press && !entries.has('skill:tap')) {
      entries.set('skill:tap', {
        anim: press.anim,
        hit: hitMatch ? Number(hitMatch[1]) : null,
        cancels: press.cancels,
        hitlagHalt: null,
        source,
      });
    }
    const hold = parseSingleCancelBlock(code, 'skillHoldFrames') ?? parseSingleCancelBlock(code, 'skillFrames[1]');
    if (hold) {
      entries.set('skill:hold', {
        anim: hold.anim,
        hit: null,
        cancels: hold.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 4. Burst (burst.go)
  if (refBundle.files['burst.go']) {
    const code = refBundle.files['burst.go'];
    const source = `${refBundle.sourcePrefix}/burst.go`;
    const parsed = parseSingleCancelBlock(code, 'burstFrames');
    const hitMatch = code.match(/(?:burstHitmark|hitmark)\s*=\s*(\d+)/);
    if (parsed) {
      entries.set('burst:burst', {
        anim: parsed.anim,
        hit: hitMatch ? Number(hitMatch[1]) : null,
        cancels: parsed.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 5. Plunge (plunge.go)
  if (refBundle.files['plunge.go']) {
    const code = refBundle.files['plunge.go'];
    const source = `${refBundle.sourcePrefix}/plunge.go`;
    const high = parseSingleCancelBlock(code, 'highPlungeFrames');
    const low = parseSingleCancelBlock(code, 'lowPlungeFrames');
    if (high) {
      entries.set('plunge:plunge', { anim: high.anim, hit: null, cancels: high.cancels, hitlagHalt: null, source });
    }
    if (low) {
      entries.set('plunge:low-plunge', { anim: low.anim, hit: null, cancels: low.cancels, hitlagHalt: null, source });
    }
  }

  return entries;
}

function compareSpecAgainstReference(characterId, actionId, kind, variant, spec, refMap) {
  const ref = refMap.get(`${kind}:${variant}`);
  if (!ref) return { checked: 0, matched: 0, diffs: [] };

  let checked = 0;
  let matched = 0;
  const diffs = [];

  const checkField = (field, adopted, reference) => {
    if (reference === null || reference === undefined) return;
    checked++;
    const delta = typeof adopted === 'number' ? adopted - reference : null;
    if (delta === 0) {
      matched++;
    } else {
      diffs.push({
        characterId,
        actionId,
        variant,
        field,
        adopted: adopted ?? null,
        reference,
        delta,
        source: ref.source,
      });
    }
  };

  if (spec.frames) {
    checkField('frames.anim', spec.frames.anim, ref.anim);
    if (ref.hit !== null && spec.frames.hit !== undefined) {
      checkField('frames.hit', spec.frames.hit, ref.hit);
    }
    if (spec.frames.cancels) {
      for (const [cancelKey, refFrame] of Object.entries(ref.cancels)) {
        if (Object.hasOwn(spec.frames.cancels, cancelKey)) {
          checkField(`frames.cancels.${cancelKey}`, spec.frames.cancels[cancelKey], refFrame);
        }
      }
    }
    if (ref.hitlagHalt !== null && spec.frames.hitlag) {
      checkField('frames.hitlag.haltFrames', spec.frames.hitlag.haltFrames, ref.hitlagHalt);
    }
  }

  return { checked, matched, diffs };
}

function inspectTimingBlock(block, label, stats) {
  const hasAnim = typeof block.frames?.anim === 'number' || typeof block.durationMs === 'number';
  const hasCancel = typeof block.cancelAfterMs === 'number'
    || Object.values(block.frames?.cancels ?? {}).some(v => typeof v === 'number');
  if (hasAnim) stats.measuredTiming++;
  else stats.missingTiming.push(`${label}:anim`);

  if (hasCancel) stats.measuredCancel++;
  else stats.missingCancel.push(`${label}:cancel`);

  if (block.frames?.hitlag) {
    if (block.frames.hitlag.haltFrames === null || block.frames.hitlag.factor === null || block.frames.hitlag.canBeDefenseHalted === null) {
      stats.missingHitlag.push(`${label}:hitlag`);
    } else {
      stats.measuredHitlag++;
    }
  }

  for (const hit of block.hits ?? []) {
    stats.totalHitRefs++;
    const nullOffsets = hit.offsetsMs.filter(offset => offset === null).length;
    stats.totalHitInstances += hit.offsetsMs.length;
    stats.measuredHitInstances += hit.offsetsMs.length - nullOffsets;
    if (nullOffsets > 0) {
      stats.missingHitOffsets.push(`${label}:${hit.hitId}(${nullOffsets}/${hit.offsetsMs.length})`);
    }
  }

  for (const [idx, particle] of (block.particles ?? []).entries()) {
    stats.totalParticles++;
    const missing = [];
    const hasDistribution = Array.isArray(particle.distribution) && particle.distribution.length > 0;
    if (!hasDistribution && (particle.countMin === null || particle.countMax === null)) missing.push('count');
    if (particle.sourceKind !== 'tick' && particle.spawnOffsetMs === null) missing.push('spawnOffsetMs');
    if (particle.travelMs === null) missing.push('travelMs');
    if (particle.probability === null) missing.push('probability');
    if (missing.length > 0) stats.missingParticles.push(`${label}:particles[${idx}](${missing.join(',')})`);
    else stats.measuredParticles++;
  }

  for (const [idx, app] of (block.applications ?? []).entries()) {
    stats.totalApplications++;
    const missing = [];
    if (app.offsetMs === null) missing.push('offsetMs');
    if (app.units === null) missing.push('units');
    if (missing.length > 0) stats.missingApplications.push(`${label}:applications[${idx}](${missing.join(',')})`);
    else stats.measuredApplications++;
  }

  const cadences = block.summonCadences?.length
    ? block.summonCadences
    : (block.summonCadence ? [block.summonCadence] : []);
  for (const c of cadences) {
    stats.totalSummons++;
    const missing = [];
    if (c.spawnOffsetMs === null) missing.push('spawnOffsetMs');
    if (c.firstTickOffsetMs === null) missing.push('firstTickOffsetMs');
    if (c.durationMs === null) missing.push('durationMs');
    if (c.intervalMs === null) missing.push('intervalMs');
    if (c.intervalsMs?.some(v => v === null)) missing.push('intervalsMs');
    if (missing.length > 0) stats.missingSummons.push(`${label}:summon(${c.id}:${missing.join(',')})`);
    else stats.measuredSummons++;
  }

  if (block.behavior) {
    if (block.behavior.cooldownStartOffsetMs === null) stats.missingBehavior.push(`${label}:cooldownStartOffsetMs`);
    if (block.behavior.energyDrainOffsetMs === null) stats.missingBehavior.push(`${label}:energyDrainOffsetMs`);
  }
}

export async function auditCharacterActions() {
  const catalog = await createRuntimeCatalog();
  const schemas = await loadContentSchema();
  const engine = await loadContentSchema('/src/engine/src/index.ts');
  const actionResolution = await loadContentSchema('/src/engine/src/calculation/project/action-resolution.ts');

  const allCharacterIds = catalog.inventory.characters;
  const actionIds = catalog.inventory.actions;
  const actionIdSet = new Set(actionIds);

  const errors = [];
  const characters = [];
  const allDiffRows = [];
  const unverifiedCharacters = [];

  for (const id of actionIds) {
    const file = resolve(root, 'src/game-data/data/actions', `${id}.json`);
    const text = readFileSync(file, 'utf8');
    const raw = readContentSource(file);

    const charErrors = [];
    if (text.charCodeAt(0) === 0xfeff) charErrors.push('文件包含 UTF-8 BOM');
    if (text.includes('\r')) charErrors.push('文件包含 CRLF 换行符');
    if (text !== JSON.stringify(raw, null, 2) + '\n') charErrors.push('JSON 缩进或末尾换行不符合严格 2 空格 LF 规范');

    const acqField = metadataAcquisitionPath(raw);
    if (acqField) charErrors.push(`运行时动作文件包含采集元数据字段：/${acqField.join('/')}`);

    const parsed = schemas.characterActionsDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        charErrors.push(`schema校验失败 /${issue.path.join('/')}: ${issue.message}`);
      }
    }

    if (raw.character?.id !== id) {
      charErrors.push(`文件名 ${id}.json 与 character.id (${raw.character?.id}) 不一致`);
    }

    let characterEntity;
    if (!allCharacterIds.includes(id)) {
      charErrors.push(`对应角色 ${id} 不存在于正式角色目录`);
    } else {
      try {
        characterEntity = await catalog.get('characters', id);
        const linkedActions = await catalog.get('actions', id);
        const compiled = engine.compileCharacterActions(linkedActions, characterEntity);
        if (!compiled.ok) {
          for (const diag of compiled.diagnostics) {
            charErrors.push(`compileCharacterActions 失败 ${diag.jsonPointer}: ${diag.message}`);
          }
        }
      } catch (err) {
        charErrors.push(`目录链接或编译异常：${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const refBundle = loadGcsimFilesForCharacter(id);
    const refMap = refBundle ? parseGcsimReference(refBundle) : null;

    const stats = {
      id,
      name: characterEntity?.identity?.name ?? id,
      element: characterEntity?.identity?.element ?? null,
      weaponType: characterEntity?.identity?.weaponType ?? null,
      actionCount: Array.isArray(raw.actions) ? raw.actions.length : 0,
      variantCount: 0,
      measuredTiming: 0,
      measuredCancel: 0,
      measuredHitlag: 0,
      totalHitRefs: 0,
      totalHitInstances: 0,
      measuredHitInstances: 0,
      totalParticles: 0,
      measuredParticles: 0,
      totalApplications: 0,
      measuredApplications: 0,
      totalSummons: 0,
      measuredSummons: 0,
      missingTiming: [],
      missingCancel: [],
      missingHitlag: [],
      missingHitOffsets: [],
      missingParticles: [],
      missingApplications: [],
      missingSummons: [],
      missingBehavior: [],
      gaps: (raw.gaps ?? []).map(g => ({ id: g.id, area: g.area })),
      gapAreas: {},
      status: 'frameless',
      verification: {
        status: 'unverified',
        source: refBundle?.sourcePrefix ?? null,
        checkedFields: 0,
        matchedFields: 0,
        mismatchedFields: 0,
        diffs: [],
      },
      errors: charErrors,
    };

    for (const gap of raw.gaps ?? []) {
      stats.gapAreas[gap.area] = (stats.gapAreas[gap.area] ?? 0) + 1;
    }

    const machine = raw.calculation?.bundle?.stateMachines?.find(entry =>
      entry.identity.id === raw.calculation.stateMachine.id && entry.identity.namespace === raw.calculation.stateMachine.namespace);
    stats.transitionCount = machine?.transitions.length ?? 0;
    const catalogHits = new Set(characterEntity?.talents.flatMap(talent => talent.hits.map(hit => hit.id)) ?? []);
    const mappedHits = new Set();
    function inspectMapping(spec) {
      for (const hit of spec.hits) mappedHits.add(hit.hitId);
      for (const summon of spec.summonCadences) if (summon.hitId) mappedHits.add(summon.hitId);
    }
    const combatBlocks = [];
    for (const action of raw.actions ?? []) {
      if (action.skillId === null) continue;
      combatBlocks.push(action.id);
      // Use runtime mergeActionVariantSpec so inheritance matches engine execution identically.
      const baseSpec = actionResolution.mergeActionVariantSpec(action);
      inspectMapping(baseSpec);
      inspectTimingBlock(baseSpec, action.id, stats);
      if (refMap && action.kind) {
        const baseVariant = action.variant ?? (action.kind === 'skill' ? 'tap' : action.kind);
        const cmp = compareSpecAgainstReference(id, action.id, action.kind, baseVariant, baseSpec, refMap);
        stats.verification.checkedFields += cmp.checked;
        stats.verification.matchedFields += cmp.matched;
        stats.verification.mismatchedFields += cmp.diffs.length;
        stats.verification.diffs.push(...cmp.diffs);
        allDiffRows.push(...cmp.diffs);
      }

      for (const variantKey of Object.keys(action.variants ?? {})) {
        stats.variantCount++;
        const merged = actionResolution.mergeActionVariantSpec(action, variantKey);
        inspectMapping(merged);
        inspectTimingBlock(merged, `${action.id}[${variantKey}]`, stats);
        if (refMap && action.kind) {
          const cmp = compareSpecAgainstReference(id, action.id, action.kind, variantKey, merged, refMap);
          stats.verification.checkedFields += cmp.checked;
          stats.verification.matchedFields += cmp.matched;
          stats.verification.mismatchedFields += cmp.diffs.length;
          stats.verification.diffs.push(...cmp.diffs);
          allDiffRows.push(...cmp.diffs);
        }
      }
    }

    if (stats.verification.checkedFields === 0) {
      stats.verification.status = 'unverified';
      unverifiedCharacters.push({
        characterId: id,
        reason: refBundle ? 'no-comparable-reference-fields' : 'no-local-reference',
      });
    } else if (stats.verification.mismatchedFields === 0) {
      stats.verification.status = 'verified';
    } else {
      stats.verification.status = 'diff';
    }

    const totalTimedBlocks = combatBlocks.length + stats.variantCount;
    if (stats.measuredTiming === 0) {
      stats.status = 'frameless';
    } else if (stats.missingTiming.length === 0 && stats.missingHitOffsets.length === 0) {
      stats.status = 'measured';
    } else {
      stats.status = 'partial';
    }

    if (charErrors.length > 0) {
      for (const msg of charErrors) errors.push(`${id}: ${msg}`);
    }

    stats.unmappedHits = [...catalogHits].filter(hit => !mappedHits.has(hit));
    stats.catalogHits = catalogHits.size;
    stats.mappedHits = catalogHits.size - stats.unmappedHits.length;
    stats.totalTimedBlocks = totalTimedBlocks;
    characters.push(stats);
  }

  const missingCharacters = allCharacterIds.filter(id => !actionIdSet.has(id));
  const referenceDiff = {
    verifiedCharacters: characters.filter(c => c.verification.status === 'verified').length,
    diffCharacters: characters.filter(c => c.verification.status === 'diff').length,
    unverifiedCharactersCount: unverifiedCharacters.length,
    checkedFields: characters.reduce((sum, c) => sum + c.verification.checkedFields, 0),
    matchedFields: characters.reduce((sum, c) => sum + c.verification.matchedFields, 0),
    mismatchedFields: allDiffRows.length,
    rows: allDiffRows,
    unverifiedCharacters,
  };

  const summary = {
    totalCatalogCharacters: allCharacterIds.length,
    coveredCharacters: actionIds.length,
    activeStateMachines: characters.filter(c => c.transitionCount > 0).length,
    catalogHits: characters.reduce((sum, c) => sum + c.catalogHits, 0),
    mappedHits: characters.reduce((sum, c) => sum + c.mappedHits, 0),
    coveragePercent: Number(((actionIds.length / Math.max(1, allCharacterIds.length)) * 100).toFixed(2)),
    measuredCharacters: characters.filter(c => c.status === 'measured').length,
    partialCharacters: characters.filter(c => c.status === 'partial').length,
    framelessCharacters: characters.filter(c => c.status === 'frameless').length,
    totalActions: characters.reduce((sum, c) => sum + c.actionCount, 0),
    totalVariants: characters.reduce((sum, c) => sum + c.variantCount, 0),
    measuredTimingBlocks: characters.reduce((sum, c) => sum + c.measuredTiming, 0),
    missingTimingBlocks: characters.reduce((sum, c) => sum + c.missingTiming.length, 0),
    totalHitInstances: characters.reduce((sum, c) => sum + c.totalHitInstances, 0),
    measuredHitInstances: characters.reduce((sum, c) => sum + c.measuredHitInstances, 0),
    totalParticles: characters.reduce((sum, c) => sum + c.totalParticles, 0),
    measuredParticles: characters.reduce((sum, c) => sum + c.measuredParticles, 0),
    totalApplications: characters.reduce((sum, c) => sum + c.totalApplications, 0),
    measuredApplications: characters.reduce((sum, c) => sum + c.measuredApplications, 0),
    totalSummons: characters.reduce((sum, c) => sum + c.totalSummons, 0),
    measuredSummons: characters.reduce((sum, c) => sum + c.measuredSummons, 0),
    registeredGaps: characters.reduce((sum, c) => sum + c.gaps.length, 0),
    validationErrors: errors.length,
    referenceVerifiedCharacters: referenceDiff.verifiedCharacters,
    referenceDiffCharacters: referenceDiff.diffCharacters,
    referenceUnverifiedCharacters: referenceDiff.unverifiedCharactersCount,
    referenceCheckedFields: referenceDiff.checkedFields,
    referenceMismatchedFields: referenceDiff.mismatchedFields,
  };

  return { summary, characters, missingCharacters, referenceDiff, errors };
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) {
  const result = await auditCharacterActions();
  if (reportPath) {
    writeFileSync(resolve(root, reportPath), JSON.stringify(result, null, 2) + '\n', 'utf8');
  }
  if (flags.has('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const s = result.summary;
    const r = result.referenceDiff;
    const coverage = (part, total) => total ? (100 * part / total).toFixed(2) + '%' : 'n/a';
    console.log(
      `State machines with transitions: ${s.activeStateMachines}/${s.coveredCharacters} (${coverage(s.activeStateMachines, s.coveredCharacters)}); `
      + `unique character hits mapped: ${s.mappedHits}/${s.catalogHits} (${coverage(s.mappedHits, s.catalogHits)})`,
    );
    console.log(
      `Character actions audit: ${s.coveredCharacters}/${s.totalCatalogCharacters} (${s.coveragePercent}%) `
      + `[measured=${s.measuredCharacters}, partial=${s.partialCharacters}, frameless=${s.framelessCharacters}]`,
    );
    console.log(
      `Blocks: actions=${s.totalActions}, variants=${s.totalVariants}, `
      + `timing=${s.measuredTimingBlocks}/${s.measuredTimingBlocks + s.missingTimingBlocks}, `
      + `hits=${s.measuredHitInstances}/${s.totalHitInstances}, `
      + `particles=${s.measuredParticles}/${s.totalParticles}, `
      + `applications=${s.measuredApplications}/${s.totalApplications}, `
      + `summons=${s.measuredSummons}/${s.totalSummons}, `
      + `gaps=${s.registeredGaps}, errors=${s.validationErrors}`,
    );
    console.log(
      `Reference diff: verified=${r.verifiedCharacters}, diff=${r.diffCharacters}, unverified=${r.unverifiedCharactersCount}, `
      + `fields=${r.matchedFields}/${r.checkedFields} matched (${r.mismatchedFields} diffs)`,
    );
    if (flags.has('--verbose')) {
      for (const c of result.characters) {
        console.log(
          `  ${c.id.padEnd(18)} ${c.status.padEnd(9)} ref=${c.verification.status.padEnd(10)} `
          + `act=${String(c.actionCount).padStart(2)} time=${c.measuredTiming}/${c.totalTimedBlocks} `
          + `transitions=${c.transitionCount} mapped=${c.mappedHits}/${c.catalogHits} `
          + `hits=${c.measuredHitInstances}/${c.totalHitInstances} part=${c.measuredParticles}/${c.totalParticles} `
          + `sum=${c.measuredSummons}/${c.totalSummons} diff=${c.verification.mismatchedFields}/${c.verification.checkedFields}`,
        );
      }
    }
    if (flags.has('--diff')) {
      if (r.rows.length === 0) {
        console.log('Reference diff details: 0 mismatches across all compared fields.');
      } else {
        console.log(`Reference diff details (${r.rows.length} mismatches):`);
        for (const row of r.rows) {
          console.log(
            `  ${row.characterId} | ${row.actionId}[${row.variant}] | ${row.field}: `
            + `adopted=${row.adopted} vs ref=${row.reference} (delta=${row.delta}) [${row.source}]`,
          );
        }
      }
      if (r.unverifiedCharacters.length > 0) {
        console.log(`Unverified (${r.unverifiedCharacters.length}): ${r.unverifiedCharacters.map(u => `${u.characterId}(${u.reason})`).join(', ')}`);
      }
    }
    if (result.errors.length > 0) {
      console.error('Action audit validation errors:');
      for (const err of result.errors) console.error('  -', err);
    }
  }
  if (flags.has('--check') && result.errors.length > 0) {
    process.exitCode = 1;
  }
}
