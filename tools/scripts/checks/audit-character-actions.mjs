import { readFileSync } from 'node:fs';
import { loadGcsimFilesForCharacter, parseGcsimReference } from '../../lib/audit/actions/gcsim-action-parser.mjs';
import { readContentSource } from '../../lib/catalog/content-source.mjs';
import { metadataAcquisitionPath } from '../../lib/catalog/domain-modules.mjs';
import { createRuntimeCatalog } from '../../lib/catalog/runtime-catalog.mjs';
import { isMainModule, parseCliArgs } from '../../lib/shared/cli.mjs';
import { withModuleLoader } from '../../lib/shared/module-loader.mjs';
import { REPO_ROOT, repoPath, writeJsonAtomic } from '../../lib/shared/repo.mjs';

function compareSpecAgainstReference(characterId, actionId, kind, variant, spec, refMap) {
  const ref = refMap.get(`${kind}:${variant}`);
  if (!ref) return { checked: 0, matched: 0, diffs: [] };

  let checked = 0;
  let matched = 0;
  const diffs = [];

  const checkField = (field, adopted, reference, options = {}) => {
    if (reference === null || reference === undefined) return;
    checked++;
    const ok = typeof adopted === 'number' && (
      Math.abs(adopted - reference) <= (options.tolerance ?? 0)
      || (options.allowRounded && adopted === Math.round(reference))
    );
    const delta = typeof adopted === 'number' ? Number((adopted - reference).toFixed(3)) : null;
    if (ok) {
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
    if (Array.isArray(ref.lands) && Array.isArray(spec.frames.lands)) {
      const len = Math.min(ref.lands.length, spec.frames.lands.length);
      for (let i = 0; i < len; i++) {
        checkField(`frames.lands[${i}]`, spec.frames.lands[i], ref.lands[i]);
      }
    }
    if (spec.frames.cancels) {
      for (const [cancelKey, refFrame] of Object.entries(ref.cancels)) {
        if (Object.hasOwn(spec.frames.cancels, cancelKey)) {
          checkField(`frames.cancels.${cancelKey}`, spec.frames.cancels[cancelKey], refFrame);
        }
      }
    }
    if (ref.hitlagHalt !== null && spec.frames.hitlag) {
      checkField(
        'frames.hitlag.haltFrames',
        spec.frames.hitlag.haltFrames,
        ref.hitlagHalt,
        { tolerance: 0.01, allowRounded: true },
      );
    }
  }

  return { checked, matched, diffs };
}

function timingSignature(spec) {
  const f = spec.frames;
  return JSON.stringify({
    durationMs: spec.durationMs ?? null,
    cancelAfterMs: spec.cancelAfterMs ?? null,
    anim: f?.anim ?? null,
    hit: f?.hit ?? null,
    lands: f?.lands ?? null,
    cancels: f?.cancels ? Object.fromEntries(Object.entries(f.cancels).sort()) : null,
  });
}

function inspectTimingBlock(block, label, stats) {
  const hasChannel = Boolean(block.channel);
  const hasAnim = hasChannel || typeof block.frames?.anim === 'number' || typeof block.durationMs === 'number';
  const hasCancel = hasChannel || typeof block.cancelAfterMs === 'number'
    || Object.values(block.frames?.cancels ?? {}).some(v => typeof v === 'number');
  if (hasAnim) stats.measuredTiming++;
  else stats.missingTiming.push(`${label}:anim`);

  if (hasCancel) stats.measuredCancel++;
  else stats.missingCancel.push(`${label}:cancel`);

  if (block.frames?.hitlag) {
    const { haltFrames, factor, canBeDefenseHalted } = block.frames.hitlag;
    if (haltFrames === null || factor === null || canBeDefenseHalted === null) {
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

function validateActionFileFormat(text, raw, id, charErrors) {
  if (text.charCodeAt(0) === 0xfeff) charErrors.push('文件包含 UTF-8 BOM');
  if (text.includes('\r')) charErrors.push('文件包含 CRLF 换行符');
  if (text !== JSON.stringify(raw, null, 2) + '\n') charErrors.push('JSON 缩进或末尾换行不符合严格 2 空格 LF 规范');
  const acqField = metadataAcquisitionPath(raw);
  if (acqField) charErrors.push(`运行时动作文件包含采集元数据字段：/${acqField.join('/')}`);
  if (raw.character?.id !== id) {
    charErrors.push(`文件名 ${id}.json 与 character.id (${raw.character?.id}) 不一致`);
  }
}

function validateParsedActionRules(data, charErrors) {
  const normalsByStance = new Map();
  const labelsByActionGroup = new Map();
  for (const action of data.actions) {
    if (!action.kind) {
      charErrors.push(`动作 ${action.id} 缺少必填的 kind 分类字段`);
    }
    if (action.kind === 'other' && action.layer !== 'L4' && !action.hiddenFromActionBar) {
      charErrors.push(`动作 ${action.id} 为非 L4 的 other 触发条目，须显式标注 hiddenFromActionBar: true`);
    }
    if (action.kind === 'normal' && !action.hiddenFromActionBar) {
      const stKey = action.stance ?? '';
      const list = normalsByStance.get(stKey) ?? [];
      list.push(action);
      normalsByStance.set(stKey, list);
    }
    if (!action.hiddenFromActionBar && action.label) {
      const layer = action.layer ?? (['swap', 'dash', 'jump', 'walk'].includes(action.kind) ? 'L1' : 'L2');
      const kindGroup = action.kind === 'aim' ? 'charged' : (action.kind ?? 'other');
      const groupKey = `${action.stance ?? 'base'}|${layer}|${kindGroup}`;
      const seen = labelsByActionGroup.get(groupKey) ?? new Set();
      if (seen.has(action.label)) {
        charErrors.push(`动作组 ${groupKey} 存在重复动作 label：${action.label}`);
      }
      seen.add(action.label);
      labelsByActionGroup.set(groupKey, seen);
    }
    const seenVariantLabels = new Set();
    for (const [variantKey, variant] of Object.entries(action.variants ?? {})) {
      const functionalKeys = Object.keys(variant).filter(key => key !== 'label');
      if (functionalKeys.length === 0) {
        charErrors.push(`动作 ${action.id}[${variantKey}] 为空变体对象，请清理或补全有效声明`);
        continue;
      }
      const isEffective = functionalKeys.some(key => key !== 'applications');
      const variantLabel = typeof variant.label === 'string' ? variant.label.trim() : '';
      if (isEffective && !variantLabel) {
        charErrors.push(`动作 ${action.id}[${variantKey}] 为有效变体，须声明中文 label`);
      }
      if (variantLabel) {
        if (seenVariantLabels.has(variantLabel)) {
          charErrors.push(`动作 ${action.id} 存在重复变体 label：${variantLabel}`);
        }
        seenVariantLabels.add(variantLabel);
      }
    }
  }
  for (const [stKey, list] of normalsByStance.entries()) {
    const steps = list.map(a => a.comboStep).filter(s => typeof s === 'number');
    if (steps.length === 0) continue;
    const unique = new Set(steps);
    if (unique.size !== steps.length) {
      charErrors.push(`姿态 ${stKey || 'base'} 下普攻 comboStep 存在重复`);
    }
    const sorted = [...unique].sort((a, b) => a - b);
    if (sorted.length !== list.length || sorted[0] !== 1 || sorted[sorted.length - 1] !== list.length) {
      charErrors.push(`姿态 ${stKey || 'base'} 下普攻 comboStep 未连续覆盖 1..${list.length}`);
    }
  }
  const actionById = new Map(data.actions.map(a => [a.id, a]));
  for (const stance of data.stances ?? []) {
    for (const refId of [...(stance.entersOnActionIds ?? []), ...(stance.exitsOnActionIds ?? [])]) {
      if (actionById.get(refId)?.hiddenFromActionBar) {
        charErrors.push(`姿态 ${stance.id} 的进/出关联动作 ${refId} 被标记为 hiddenFromActionBar，玩家无法触发`);
      }
    }
  }
}

function createCharacterAuditStats(id, raw, characterEntity, refBundle, charErrors) {
  const gapAreas = {};
  for (const gap of raw.gaps ?? []) {
    gapAreas[gap.area] = (gapAreas[gap.area] ?? 0) + 1;
  }
  const machineRef = raw.calculation?.stateMachine;
  const machine = machineRef
    ? raw.calculation?.bundle?.stateMachines?.find(entry =>
      entry.identity.id === machineRef.id
      && entry.identity.namespace === machineRef.namespace)
    : undefined;

  return {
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
    gapAreas,
    transitionCount: machine?.transitions.length ?? 0,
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
}

function checkSummonBounds(label, cadences, charErrors) {
  for (const c of cadences) {
    if (typeof c.firstTickOffsetMs !== 'number' || typeof c.durationMs !== 'number') continue;
    if (c.firstTickOffsetMs >= c.durationMs) {
      charErrors.push(
        `动作 ${label} 召唤物 ${c.id} 的 firstTickOffsetMs (${c.firstTickOffsetMs}) >= durationMs (${c.durationMs})，将在半开区间内永不触发`,
      );
      continue;
    }
    if (typeof c.tickCap === 'number' && c.tickCap > 1) {
      let lastTick = c.firstTickOffsetMs;
      let reachable = true;
      for (let i = 0; i + 1 < c.tickCap; i++) {
        const step = c.intervalsMs?.length ? c.intervalsMs[i % c.intervalsMs.length] : c.intervalMs;
        if (typeof step !== 'number' || step <= 0) {
          reachable = false;
          break;
        }
        lastTick += step;
      }
      if (reachable && lastTick >= c.durationMs) {
        charErrors.push(
          `动作 ${label} 召唤物 ${c.id} 末次跳伤 (${lastTick}ms, tickCap=${c.tickCap}) >= durationMs (${c.durationMs}ms)，将在半开区间内被截断`,
        );
      }
    }
  }
}

function checkSpawnsBuffsInvariants(raw, characterEntity, engine, charErrors) {
  const effects = characterEntity.calculation?.bundle?.effects ?? [];
  if (effects.length === 0) return;
  const hitInputKeys = engine.entityHitInputKeys(characterEntity);
  const checkBlock = (blockLabel, spawnsBuffs) => {
    for (const spec of spawnsBuffs ?? []) {
      const buffId = spec?.buff?.id;
      if (!buffId) continue;
      const matched = effects.filter(effect => effect.buff?.id === buffId || effect.identity.id === buffId);
      if (matched.length > 0 && matched.every(effect => engine.isUnconditionalPermanentEffect(effect, { hitInputKeys }))) {
        charErrors.push(`动作 ${blockLabel} 的 spawnsBuffs 引用了无条件常驻效果 ${buffId}，不应作为动作派生增益重复派发`);
      }
    }
  };
  for (const action of raw.actions ?? []) {
    checkBlock(action.id, action.spawnsBuffs);
    for (const [variantKey, variant] of Object.entries(action.variants ?? {})) {
      checkBlock(`${action.id}[${variantKey}]`, variant?.spawnsBuffs);
    }
  }
}

function inspectActionAndVariants(id, raw, actionResolution, refMap, stats, mappedHits, charErrors, allDiffRows) {
  const inspectMapping = spec => {
    for (const hit of spec.hits) mappedHits.add(hit.hitId);
    for (const summon of spec.summonCadences) if (summon.hitId) mappedHits.add(summon.hitId);
    if (spec.channel?.tickHitId) mappedHits.add(spec.channel.tickHitId);
    if (spec.channel?.finishHitId) mappedHits.add(spec.channel.finishHitId);
  };
  const recordComparison = (action, variantKey, spec) => {
    if (!refMap || !action.kind) return;
    const cmp = compareSpecAgainstReference(id, action.id, action.kind, variantKey, spec, refMap);
    stats.verification.checkedFields += cmp.checked;
    stats.verification.matchedFields += cmp.matched;
    stats.verification.mismatchedFields += cmp.diffs.length;
    stats.verification.diffs.push(...cmp.diffs);
    allDiffRows.push(...cmp.diffs);
  };

  let combatBlockCount = 0;
  for (const action of raw.actions ?? []) {
    if (action.skillId === null) continue;
    combatBlockCount++;
    // Use runtime mergeActionVariantSpec so inheritance matches engine execution identically.
    const baseSpec = actionResolution.mergeActionVariantSpec(action);
    const baseTimingSig = timingSignature(baseSpec);
    checkSummonBounds(action.id, baseSpec.summonCadences, charErrors);
    inspectMapping(baseSpec);
    inspectTimingBlock(baseSpec, action.id, stats);
    const baseVariant = action.variant ?? (action.kind === 'skill' ? 'tap' : action.kind);
    recordComparison(action, baseVariant, baseSpec);

    for (const variantKey of Object.keys(action.variants ?? {})) {
      stats.variantCount++;
      const merged = actionResolution.mergeActionVariantSpec(action, variantKey);
      if (action.summonModeVariant?.variant !== variantKey && timingSignature(merged) !== baseTimingSig) {
        charErrors.push(`动作 ${action.id}[${variantKey}] 与主动作帧表/时长不同，须拆分为独立 actions[] 条目`);
      }
      checkSummonBounds(`${action.id}[${variantKey}]`, merged.summonCadences, charErrors);
      inspectMapping(merged);
      inspectTimingBlock(merged, `${action.id}[${variantKey}]`, stats);
      recordComparison(action, variantKey, merged);
    }
  }
  return combatBlockCount;
}

async function auditSingleCharacter(id, ctx) {
  const { catalog, schemas, engine, actionResolution, allCharacterIds, allDiffRows, unverifiedCharacters } = ctx;
  const file = repoPath('src/game-data/data/actions', `${id}.json`);
  const text = readFileSync(file, 'utf8');
  const raw = readContentSource(file);

  const charErrors = [];
  validateActionFileFormat(text, raw, id, charErrors);

  const parsed = schemas.characterActionsDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      charErrors.push(`schema校验失败 /${issue.path.join('/')}: ${issue.message}`);
    }
  } else {
    validateParsedActionRules(parsed.data, charErrors);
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

  if (characterEntity) {
    checkSpawnsBuffsInvariants(raw, characterEntity, engine, charErrors);
  }

  const refBundle = loadGcsimFilesForCharacter(REPO_ROOT, id);
  const refMap = refBundle ? parseGcsimReference(refBundle) : null;
  const stats = createCharacterAuditStats(id, raw, characterEntity, refBundle, charErrors);
  const catalogHits = new Set(characterEntity?.talents.flatMap(talent => talent.hits.map(hit => hit.id)) ?? []);
  const mappedHits = new Set();

  const combatBlockCount = inspectActionAndVariants(
    id,
    raw,
    actionResolution,
    refMap,
    stats,
    mappedHits,
    charErrors,
    allDiffRows,
  );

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

  if (stats.measuredTiming === 0) {
    stats.status = 'frameless';
  } else if (stats.missingTiming.length === 0 && stats.missingHitOffsets.length === 0) {
    stats.status = 'measured';
  } else {
    stats.status = 'partial';
  }

  stats.unmappedHits = [...catalogHits].filter(hit => !mappedHits.has(hit));
  stats.catalogHits = catalogHits.size;
  stats.mappedHits = catalogHits.size - stats.unmappedHits.length;
  stats.totalTimedBlocks = combatBlockCount + stats.variantCount;
  return { stats, charErrors };
}

function buildAuditSummary(characters, allCharacterIds, actionIds, referenceDiff, errors) {
  const sumField = fn => characters.reduce((sum, c) => sum + fn(c), 0);
  return {
    totalCatalogCharacters: allCharacterIds.length,
    coveredCharacters: actionIds.length,
    activeStateMachines: characters.filter(c => c.transitionCount > 0).length,
    catalogHits: sumField(c => c.catalogHits),
    mappedHits: sumField(c => c.mappedHits),
    coveragePercent: Number(((actionIds.length / Math.max(1, allCharacterIds.length)) * 100).toFixed(2)),
    measuredCharacters: characters.filter(c => c.status === 'measured').length,
    partialCharacters: characters.filter(c => c.status === 'partial').length,
    framelessCharacters: characters.filter(c => c.status === 'frameless').length,
    totalActions: sumField(c => c.actionCount),
    totalVariants: sumField(c => c.variantCount),
    measuredTimingBlocks: sumField(c => c.measuredTiming),
    missingTimingBlocks: sumField(c => c.missingTiming.length),
    totalHitInstances: sumField(c => c.totalHitInstances),
    measuredHitInstances: sumField(c => c.measuredHitInstances),
    totalParticles: sumField(c => c.totalParticles),
    measuredParticles: sumField(c => c.measuredParticles),
    totalApplications: sumField(c => c.totalApplications),
    measuredApplications: sumField(c => c.measuredApplications),
    totalSummons: sumField(c => c.totalSummons),
    measuredSummons: sumField(c => c.measuredSummons),
    registeredGaps: sumField(c => c.gaps.length),
    validationErrors: errors.length,
    referenceVerifiedCharacters: referenceDiff.verifiedCharacters,
    referenceDiffCharacters: referenceDiff.diffCharacters,
    referenceUnverifiedCharacters: referenceDiff.unverifiedCharactersCount,
    referenceCheckedFields: referenceDiff.checkedFields,
    referenceMismatchedFields: referenceDiff.mismatchedFields,
  };
}

export async function auditCharacterActions(options = {}) {
  return withModuleLoader(async loader => {
    const [schemas, engine, actionResolution] = await loader.loadMany([
      '/src/schema/src/index.ts',
      '/src/engine/src/index.ts',
      '/src/engine/src/calculation/project/actions.ts',
    ]);
    const catalog = await createRuntimeCatalog(undefined, { loader });

    const allCharacterIds = catalog.inventory.characters;
    const allActionIds = catalog.inventory.actions;
    const actionIdSet = new Set(allActionIds);
    const filterSet = options.onlyIds?.length ? new Set(options.onlyIds) : null;
    const actionIds = filterSet ? allActionIds.filter(id => filterSet.has(id)) : allActionIds;

    const errors = [];
    if (filterSet) {
      for (const reqId of filterSet) {
        if (!actionIdSet.has(reqId)) {
          errors.push(`${reqId}: 未找到对应的动作文件 src/game-data/data/actions/${reqId}.json`);
        }
      }
    }

    const characters = [];
    const allDiffRows = [];
    const unverifiedCharacters = [];
    const ctx = { catalog, schemas, engine, actionResolution, allCharacterIds, allDiffRows, unverifiedCharacters };

    for (const id of actionIds) {
      const { stats, charErrors } = await auditSingleCharacter(id, ctx);
      for (const msg of charErrors) errors.push(`${id}: ${msg}`);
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

    const summary = buildAuditSummary(characters, allCharacterIds, actionIds, referenceDiff, errors);
    return { summary, characters, missingCharacters, referenceDiff, errors };
  });
}

function printAuditReport(result, flags) {
  const s = result.summary;
  const r = result.referenceDiff;
  const coverage = (part, total) => (total ? `${(100 * part / total).toFixed(2)}%` : 'n/a');
  console.log(
    `State machines with transitions: ${s.activeStateMachines}/${s.coveredCharacters} `
    + `(${coverage(s.activeStateMachines, s.coveredCharacters)}); `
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
  if (flags.verbose) {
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
  if (flags.diff) {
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
      const list = r.unverifiedCharacters.map(u => `${u.characterId}(${u.reason})`).join(', ');
      console.log(`Unverified (${r.unverifiedCharacters.length}): ${list}`);
    }
  }
  if (result.errors.length > 0) {
    console.error('Action audit validation errors:');
    for (const err of result.errors) console.error('  -', err);
  }
}

if (isMainModule(import.meta.url)) {
  const { flags, options } = parseCliArgs(process.argv.slice(2), {
    flags: ['json', 'check', 'verbose', 'diff'],
    options: ['report', 'only'],
    usage: 'node tools/scripts/checks/audit-character-actions.mjs [--json] [--check] [--verbose] [--diff] [--report <path>] [--only <ids>]',
  });
  const onlyIds = options.only ? options.only.split(',').map(s => s.trim()).filter(Boolean) : null;
  const result = await auditCharacterActions({ onlyIds });
  if (options.report) {
    writeJsonAtomic(repoPath(options.report), result);
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printAuditReport(result, flags);
  }
  if (flags.check && result.errors.length > 0) {
    process.exitCode = 1;
  }
}
