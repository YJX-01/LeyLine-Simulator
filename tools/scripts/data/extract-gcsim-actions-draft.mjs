import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRuntimeCatalog } from '../../lib/catalog/runtime-catalog.mjs';
import { loadContentSchema } from '../../lib/catalog/load-content-schema.mjs';
import {
  buildGoSymbolEnv,
  evalGoNumericExpr,
  loadGcsimFilesForCharacter,
  parseGcsimReference,
  stripGoComments,
} from '../../lib/audit/actions/gcsim-action-parser.mjs';

const root = resolve(import.meta.dirname, '../../..');
const args = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const [key, value] = args.splice(index, 2);
  if (!value || value.startsWith('--')) throw new Error(`${key} 需要参数值。`);
  return value;
}

const outDirArg = option('--out-dir') ?? '.references/plans/action/drafts';
const idsArg = args.join(',');
const targetIds = idsArg.split(',').map(s => s.trim()).filter(Boolean);
if (!targetIds.length) {
  console.error('用法：node tools/scripts/data/extract-gcsim-actions-draft.mjs <id1,id2,...> [--out-dir <dir>]');
  process.exit(1);
}

const outDir = resolve(root, outDirArg);
const actionsDir = resolve(root, 'src/game-data/data/actions');
if (outDir.toLowerCase().startsWith(actionsDir.toLowerCase())) {
  throw new Error('安全保护：草案提取脚本禁止直接写入 src/game-data/data/actions/，请先审阅后再采纳。');
}

const framesToMs = frames => Math.max(0, Math.round((frames * 1000) / 60));

const ELEMENT_MAP = {
  Pyro: 'pyro',
  Hydro: 'hydro',
  Electro: 'electro',
  Cryo: 'cryo',
  Anemo: 'anemo',
  Geo: 'geo',
  Dendro: 'dendro',
  Physical: 'physical',
};

function toKebab(raw) {
  return raw
    .replace(/^ICD(?:Group|Tag)/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

function findMatchingBrace(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '{') depth++;
    else if (str[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseDmFile(dmCode) {
  if (!dmCode) return { paramsFor: {}, varSlots: {} };
  const paramsFor = {};
  const paramsStart = dmCode.match(/paramsFor\s*:=\s*map\[action\.Action\]\[\]string\{/);
  if (paramsStart) {
    const braceStart = paramsStart.index + paramsStart[0].length - 1;
    const braceEnd = findMatchingBrace(dmCode, braceStart);
    if (braceEnd > braceStart) {
      const body = dmCode.slice(braceStart + 1, braceEnd);
      for (const m of body.matchAll(/action\.(\w+)\s*:\s*\{([^}]*)\}/g)) {
        paramsFor[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]);
      }
    }
  }

  // Map Go var name -> array of step entries (grouped by distinct hit label / outer brace)
  const varSlots = {};
  let currentVar = null;
  let lastLabel = null;
  for (const line of dmCode.split('\n')) {
    const varMatch = line.match(/^\t([A-Za-z_]\w*)\s*=\s*\[\]/);
    if (varMatch) {
      currentVar = varMatch[1];
      varSlots[currentVar] = [];
      lastLabel = null;
    }
    if (currentVar) {
      const commentMatch = line.match(/\/\/\s*(attack|skill|burst)\s*:\s*[^-]+-\s*(.+?)\s*:\s*(.+)$/);
      if (commentMatch) {
        const category = commentMatch[1] === 'attack' ? 'normal' : commentMatch[1];
        const label = commentMatch[2].trim();
        const slots = [...commentMatch[3].matchAll(/\{(\d+)\}/g)].map(x => Number(x[1]));
        if (slots.length) {
          // Deduplicate repeated sub-hit rows of the same step (e.g. 3-Hit DMG: {2}+{2} repeated twice)
          if (label === lastLabel && varSlots[currentVar].length > 0) {
            continue;
          }
          lastLabel = label;
          varSlots[currentVar].push({ category, label, slots });
        }
      }
    }
  }
  return { paramsFor, varSlots };
}

function extractAttackInfos(code, env) {
  const clean = stripGoComments(code);
  const infos = [];
  for (const m of clean.matchAll(/info\.AttackInfo\{([\s\S]*?)\}/g)) {
    const body = m[1];
    const readField = name => {
      const fm = body.match(new RegExp(`\\b${name}\\s*:\\s*([^,\\n}]+)`));
      return fm ? fm[1].trim() : null;
    };
    const elementRaw = readField('Element')?.replace(/^attributes\./, '') ?? null;
    const durVal = evalGoNumericExpr(readField('Durability'), env);
    const icdTagRaw = readField('ICDTag')?.replace(/^attacks\./, '') ?? null;
    const icdGroupRaw = readField('ICDGroup')?.replace(/^attacks\./, '') ?? null;
    const haltVal = evalGoNumericExpr(readField('HitlagHaltFrames'), env);
    const factorVal = evalGoNumericExpr(readField('HitlagFactor'), env);
    const defHaltRaw = readField('CanBeDefenseHalted');
    const deployableRaw = readField('IsDeployable');
    const abil = readField('Abil')?.replace(/^"|"$/g, '') ?? null;
    infos.push({
      abil,
      element: elementRaw ? (ELEMENT_MAP[elementRaw] ?? null) : null,
      units: durVal !== null ? Number((durVal / 25).toFixed(3)) : null,
      icdTag: icdTagRaw,
      icdGroup: icdGroupRaw,
      haltFrames: haltVal !== null ? Number(haltVal.toFixed(3)) : null,
      factor: factorVal,
      canBeDefenseHalted: defHaltRaw === 'true' ? true : defHaltRaw === 'false' ? false : null,
      deployable: deployableRaw === 'true',
    });
  }
  return infos;
}

function extractBehaviorHints(code, env, kind) {
  if (!code) return {};
  const clean = stripGoComments(code);
  const behavior = {};

  if (kind === 'skill' || kind === 'burst') {
    const cdDelayMatch = clean.match(/SetCDWithDelay(?:AndCharges)?\([^,]+,[^,]+,\s*([^,)]+)/);
    if (cdDelayMatch) {
      const f = evalGoNumericExpr(cdDelayMatch[1], env);
      if (f !== null) behavior.cooldownStartOffsetMs = framesToMs(f);
    } else if (/SetCD\(/.test(clean)) {
      behavior.cooldownStartOffsetMs = 0;
    }
    behavior.attackSpeedAffected = false;
  }
  if (kind === 'burst') {
    const energyMatch = clean.match(/ConsumeEnergy\(\s*([^)]+)\)/);
    if (energyMatch) {
      const f = evalGoNumericExpr(energyMatch[1], env);
      if (f !== null) behavior.energyDrainOffsetMs = framesToMs(f);
    }
  }
  if (kind === 'charged' && /AtkSpdAdjust/.test(clean)) {
    behavior.attackSpeedAffected = true;
  }
  return behavior;
}

function extractApplicationFromInfo(info, offsetMs) {
  if (!info || !info.element || info.element === 'physical' || info.units === null || info.units <= 0) return null;
  const noICD = info.icdTag === 'ICDTagNone';
  return {
    offsetMs,
    element: info.element,
    units: info.units,
    icdGroup: noICD ? null : (info.icdGroup ? toKebab(info.icdGroup) : 'default'),
    icdTag: noICD ? null : (info.icdTag ? toKebab(info.icdTag) : null),
    ...(noICD ? { noICD: true } : {}),
  };
}

function pickDefaultCancelFrame(kind, ref) {
  const c = ref.cancels ?? {};
  if (kind === 'normal') return c.normal ?? c.dash ?? c.swap ?? ref.anim;
  if (kind === 'burst') return c.swap ?? c.dash ?? c.normal ?? ref.anim;
  if (kind === 'skill') return c.swap ?? c.dash ?? c.normal ?? ref.anim;
  if (kind === 'plunge') return c.swap ?? c.dash ?? ref.anim;
  if (kind === 'aim') return c.dash ?? c.jump ?? ref.anim;
  return c.dash ?? c.swap ?? ref.anim;
}

function buildReviewNotes(charId, characterEntity, refBundle, dmInfo, draft) {
  const lines = [];
  lines.push(`# ${charId} (${characterEntity.identity.name}) 动作迁移核对清单`);
  lines.push('');
  lines.push(`- 角色属性：${characterEntity.identity.element} / ${characterEntity.identity.weaponType}`);
  lines.push(`- 参考源码：\`${refBundle.sourcePrefix}\``);
  lines.push(`- 已读取文件：${Object.keys(refBundle.files).sort().join(', ')}`);
  lines.push('');

  // 1. Hit mapping coverage
  const allHits = characterEntity.talents.flatMap(t => t.hits.map(h => ({ talent: t.id, id: h.id, name: h.name, snapshot: h.snapshot?.sourceKind ?? 'dynamic' })));
  const mappedIds = new Set();
  for (const a of draft.actions) {
    for (const h of a.hits) mappedIds.add(h.hitId);
    for (const v of Object.values(a.variants ?? {})) {
      for (const h of v.hits ?? []) mappedIds.add(h.hitId);
    }
  }
  const unmapped = allHits.filter(h => !mappedIds.has(h.id));
  lines.push(`## 1. 命中映射核对（已自动映射 ${allHits.length - unmapped.length}/${allHits.length}）`);
  if (unmapped.length) {
    for (const h of unmapped) {
      lines.push(`- [ ] 未映射 \`${h.id}\`（${h.name}，snapshot=${h.snapshot}）`);
    }
  } else {
    lines.push('- 全部目录命中已映射，请核对偏移帧与变体归属。');
  }
  lines.push('');

  // 2. Registered character buffs (for spawnsBuffs) — filter to character-owned buffs
  const buffMap = new Map();
  for (const eff of characterEntity.calculation.bundle.effects ?? []) {
    const id = eff.buff?.id ?? eff.identity.id;
    if (!id.startsWith(`${charId}.`)) continue;
    const dur = eff.lifetime?.kind === 'interval' ? `${eff.lifetime.durationMs}ms` : eff.lifetime?.kind ?? 'unknown';
    const act = [];
    if (eff.activation?.ascension !== undefined) act.push(`A${eff.activation.ascension}`);
    if (eff.activation?.constellation !== undefined) act.push(`C${eff.activation.constellation}`);
    if (!buffMap.has(id)) buffMap.set(id, { dur, act: act.join('/'), trigger: eff.trigger?.kind });
  }
  lines.push(`## 2. 角色目录已注册 Buff（供核对 \`spawnsBuffs\`，共 ${buffMap.size} 项）`);
  for (const [id, meta] of buffMap.entries()) {
    lines.push(`- [ ] \`${id}\`（duration=${meta.dur}, trigger=${meta.trigger}${meta.act ? `, ${meta.act}` : ''}）`);
  }
  lines.push('');

  // 3. Action params from zz_*.dm.go
  lines.push('## 3. gcsim 动作参数（`paramsFor`）');
  const paramEntries = Object.entries(dmInfo.paramsFor);
  if (paramEntries.length) {
    for (const [act, keys] of paramEntries) {
      lines.push(`- \`${act}\`: ${keys.map(k => `\`${k}\``).join(', ')}`);
    }
  } else {
    lines.push('- 无特殊动作参数。');
  }
  lines.push('');

  // 4. Key mechanics lines in Go files
  lines.push('## 4. 关键衍生机制源码线索（召唤物 / 锁面板 / 产球 / Buff / 退场清除 / 命座）');
  const interestingRe = /(Tasks\.Add|QueueCharTask|QueueAttackWithSnap|\.Snapshot\(|QueueParticle|AddStatus|AddStatMod|AddAttackMod|AddResistMod|AddDefMod|OnCharacterSwap|SetCD|ConsumeEnergy|windup|AtkSpdAdjust|p\[")/;
  for (const [fn, content] of Object.entries(refBundle.files).sort()) {
    if (fn === 'config.yml' || fn.startsWith('zz_')) continue;
    const matches = [];
    content.split('\n').forEach((line, idx) => {
      if (interestingRe.test(line)) {
        matches.push(`  - L${idx + 1}: \`${line.trim()}\``);
      }
    });
    if (matches.length) {
      lines.push(`### ${fn}`);
      lines.push(...matches.slice(0, 30));
      if (matches.length > 30) lines.push(`  - ...（其余 ${matches.length - 30} 行请直接查看源码）`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function buildCharacterDraft(charId, characterEntity, refBundle) {
  const refMap = parseGcsimReference(refBundle);
  const dmKey = Object.keys(refBundle.files).find(fn => fn.startsWith('zz_') && fn.endsWith('.dm.go'));
  const dmInfo = parseDmFile(dmKey ? refBundle.files[dmKey] : '');

  const normalTalent = characterEntity.talents.find(t => t.category === 'normal');
  const skillTalent = characterEntity.talents.find(t => t.category === 'skill');
  const burstTalent = characterEntity.talents.find(t => t.category === 'burst');
  const hitIdSet = new Set(characterEntity.talents.flatMap(t => t.hits.map(h => h.id)));

  const resolveSlotHitId = (category, zeroBasedSlot) => {
    const talent = category === 'normal' ? normalTalent : category === 'skill' ? skillTalent : burstTalent;
    if (!talent) return null;
    const candidate = `${talent.id}.param${zeroBasedSlot + 1}`;
    return hitIdSet.has(candidate) ? candidate : null;
  };

  // Helper: map normal step i (0-based) to hitIds from zz_*.dm.go or fallback param(i+1)
  const attackSlots = dmInfo.varSlots.attack ?? [];
  const actions = [];

  // Build attack.go env for hitlag factor/defHalt
  const attackCode = refBundle.files['attack.go'] ?? '';
  const attackEnv = buildGoSymbolEnv(attackCode);
  const gender = refBundle.gender;

  const getStepArray = (arr, stepIdx) => {
    if (!Array.isArray(arr)) return null;
    if (gender !== null && Array.isArray(arr[gender]) && !Array.isArray(arr[gender][0])) {
      return arr[gender][stepIdx] !== undefined ? [arr[gender][stepIdx]] : null;
    }
    if (Array.isArray(arr[stepIdx])) return arr[stepIdx];
    if (arr[stepIdx] !== undefined) return [arr[stepIdx]];
    return null;
  };

  const defaultAttackFactor = (() => {
    const m = stripGoComments(attackCode).match(/HitlagFactor\s*:\s*([0-9.]+)/);
    return m ? Number(m[1]) : 0.01;
  })();
  const defaultAttackDefHalt = (() => {
    const m = stripGoComments(attackCode).match(/CanBeDefenseHalted\s*:\s*(true|false)/);
    return m ? m[1] === 'true' : null;
  })();

  // 1. Normal attacks a1..a8
  for (let i = 0; i < 8; i++) {
    const ref = refMap.get(`normal:a${i + 1}`);
    if (!ref) continue;
    const lands = ref.lands ?? (ref.hit !== null ? [ref.hit] : []);
    const halts = ref.hitlagHalts ?? [];
    const factors = getStepArray(attackEnv.arrays.attackHitlagFactor, i) ?? [];
    const defHalts = getStepArray(attackEnv.boolArrays.attackDefHalt ?? attackEnv.boolArrays.attackCanBeDefenseHalted, i) ?? [];

    const stepDm = attackSlots[i];
    const hitDecls = [];
    if (lands.length) {
      if (stepDm && stepDm.slots.length > 1 && new Set(stepDm.slots).size > 1) {
        // Distinct param IDs per sub-hit (e.g. Kazuha A3 param3 + param4)
        for (let j = 0; j < lands.length; j++) {
          const slot = stepDm.slots[j] ?? stepDm.slots[stepDm.slots.length - 1];
          const hitId = resolveSlotHitId('normal', slot);
          if (!hitId) continue;
          const halt = halts[j] ?? null;
          hitDecls.push({
            hitId,
            offsetsMs: [framesToMs(lands[j])],
            ...(halt !== null ? {
              hitlag: {
                haltFrames: halt,
                factor: factors[j] ?? defaultAttackFactor,
                canBeDefenseHalted: defHalts[j] ?? defaultAttackDefHalt,
              },
            } : {}),
          });
        }
      } else {
        const slot = stepDm?.slots?.[0] ?? i;
        const hitId = resolveSlotHitId('normal', slot);
        if (hitId) {
          const halt = halts.length === 1 ? halts[0] : (halts.length && new Set(halts).size === 1 ? halts[0] : null);
          hitDecls.push({
            hitId,
            offsetsMs: lands.map(framesToMs),
            ...(halt !== null ? {
              hitlag: {
                haltFrames: halt,
                factor: factors[0] ?? defaultAttackFactor,
                canBeDefenseHalted: defHalts[0] ?? defaultAttackDefHalt,
              },
            } : {}),
          });
        }
      }
    }

    const cancelFrame = pickDefaultCancelFrame('normal', ref);
    const frameHitlag = ref.hitlagHalt !== null ? {
      haltFrames: ref.hitlagHalt,
      factor: factors[0] ?? defaultAttackFactor,
      canBeDefenseHalted: defHalts[0] ?? defaultAttackDefHalt,
    } : undefined;

    actions.push({
      id: `${charId}.normal.${i + 1}`,
      skillId: normalTalent?.id ?? null,
      kind: 'normal',
      variant: `a${i + 1}`,
      durationMs: framesToMs(ref.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, ref.anim)),
      frames: {
        fps: 60,
        anim: ref.anim,
        ...(ref.hit !== null ? { hit: ref.hit } : {}),
        ...(ref.lands ? { lands: ref.lands } : {}),
        ...(Object.keys(ref.cancels).length ? { cancels: ref.cancels } : {}),
        ...(frameHitlag ? { hitlag: frameHitlag } : {}),
      },
      hits: hitDecls,
    });
  }

  // 2. Charged attack
  const chargeRef = refMap.get('charged:charged');
  if (chargeRef) {
    const chargeCode = refBundle.files['charge.go'] ?? '';
    const chargeEnv = buildGoSymbolEnv(chargeCode);
    const chargeInfos = extractAttackInfos(chargeCode, chargeEnv);
    const chargeVar = Object.entries(dmInfo.varSlots).find(([k, v]) => /^(?:charge|nc|ca)/i.test(k) && v.some(x => x.category === 'normal'));
    const lands = chargeRef.lands ?? (chargeRef.hit !== null ? [chargeRef.hit] : []);
    const hits = [];
    if (chargeVar && lands.length) {
      const slotList = chargeVar[1].flatMap(x => x.slots);
      const uniqueSlots = [...new Set(slotList)];
      if (uniqueSlots.length === 1) {
        const hitId = resolveSlotHitId('normal', uniqueSlots[0]);
        if (hitId) hits.push({ hitId, offsetsMs: lands.map(framesToMs) });
      } else {
        for (let j = 0; j < lands.length; j++) {
          const hitId = resolveSlotHitId('normal', slotList[j] ?? slotList[slotList.length - 1]);
          if (hitId && !hits.some(h => h.hitId === hitId)) {
            hits.push({ hitId, offsetsMs: [framesToMs(lands[j])] });
          }
        }
      }
    }
    const cancelFrame = pickDefaultCancelFrame('charged', chargeRef);
    const behavior = extractBehaviorHints(chargeCode, chargeEnv, 'charged');
    const app = chargeInfos.length && lands.length ? extractApplicationFromInfo(chargeInfos[0], framesToMs(lands[0])) : null;
    actions.push({
      id: `${charId}.charged`,
      skillId: normalTalent?.id ?? null,
      kind: 'charged',
      variant: 'charged',
      durationMs: framesToMs(chargeRef.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, chargeRef.anim)),
      frames: {
        fps: 60,
        anim: chargeRef.anim,
        ...(chargeRef.hit !== null ? { hit: chargeRef.hit } : {}),
        ...(chargeRef.lands ? { lands: chargeRef.lands } : {}),
        ...(Object.keys(chargeRef.cancels).length ? { cancels: chargeRef.cancels } : {}),
      },
      ...(Object.keys(behavior).length ? { behavior } : {}),
      hits,
      ...(app ? { applications: [app] } : {}),
    });
  }

  // 3. Aimed shot (bow)
  const aimRef = refMap.get('aim:aim');
  if (aimRef) {
    const aimedCode = refBundle.files['aimed.go'] ?? '';
    const aimedEnv = buildGoSymbolEnv(aimedCode);
    const aimedInfos = extractAttackInfos(aimedCode, aimedEnv);
    const fullAimVar = Object.entries(dmInfo.varSlots).find(([k, v]) => /fullaim|ffa|aimed/i.test(k) && v[0]?.slots?.length);
    const unaimedVar = Object.entries(dmInfo.varSlots).find(([k, v]) => /^aim$/i.test(k) && v[0]?.slots?.length);
    const hitId = fullAimVar ? resolveSlotHitId('normal', fullAimVar[1][0].slots[0]) : null;
    const cancelFrame = pickDefaultCancelFrame('aim', aimRef);
    const variants = {};
    const unaimedRef = refMap.get('aim:unaimed');
    if (unaimedRef) {
      const uHitId = unaimedVar ? resolveSlotHitId('normal', unaimedVar[1][0].slots[0]) : null;
      variants.unaimed = {
        durationMs: framesToMs(unaimedRef.anim),
        cancelAfterMs: framesToMs(Math.min(pickDefaultCancelFrame('aim', unaimedRef), unaimedRef.anim)),
        frames: {
          fps: 60,
          anim: unaimedRef.anim,
          ...(unaimedRef.hit !== null ? { hit: unaimedRef.hit } : {}),
          ...(Object.keys(unaimedRef.cancels).length ? { cancels: unaimedRef.cancels } : {}),
        },
        hits: uHitId && unaimedRef.hit !== null ? [{ hitId: uHitId, offsetsMs: [framesToMs(unaimedRef.hit)] }] : [],
      };
    }
    const lv1Ref = refMap.get('aim:aim-lv1');
    if (lv1Ref) {
      variants['aim-lv1'] = {
        durationMs: framesToMs(lv1Ref.anim),
        cancelAfterMs: framesToMs(Math.min(pickDefaultCancelFrame('aim', lv1Ref), lv1Ref.anim)),
        frames: {
          fps: 60,
          anim: lv1Ref.anim,
          ...(lv1Ref.hit !== null ? { hit: lv1Ref.hit } : {}),
          ...(Object.keys(lv1Ref.cancels).length ? { cancels: lv1Ref.cancels } : {}),
        },
        hits: hitId && lv1Ref.hit !== null ? [{ hitId, offsetsMs: [framesToMs(lv1Ref.hit)] }] : [],
      };
    }
    const app = aimedInfos.length && aimRef.hit !== null ? extractApplicationFromInfo(aimedInfos[0], framesToMs(aimRef.hit)) : null;
    actions.push({
      id: `${charId}.aim`,
      skillId: normalTalent?.id ?? null,
      kind: 'aim',
      variant: 'aim',
      durationMs: framesToMs(aimRef.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, aimRef.anim)),
      frames: {
        fps: 60,
        anim: aimRef.anim,
        ...(aimRef.hit !== null ? { hit: aimRef.hit } : {}),
        ...(Object.keys(aimRef.cancels).length ? { cancels: aimRef.cancels } : {}),
      },
      hits: hitId && aimRef.hit !== null ? [{ hitId, offsetsMs: [framesToMs(aimRef.hit)] }] : [],
      ...(app ? { applications: [app] } : {}),
      ...(Object.keys(variants).length ? { variants } : {}),
    });
  }

  // 4. Plunge
  const highPlungeRef = refMap.get('plunge:plunge');
  const lowPlungeRef = refMap.get('plunge:low-plunge');
  if (highPlungeRef) {
    const highVar = Object.entries(dmInfo.varSlots).find(([k, v]) => /highPlunge/i.test(k) && v[0]?.slots?.length);
    const lowVar = Object.entries(dmInfo.varSlots).find(([k, v]) => /lowPlunge/i.test(k) && v[0]?.slots?.length);
    const highHitId = highVar ? resolveSlotHitId('normal', highVar[1][0].slots[0]) : null;
    const lowHitId = lowVar ? resolveSlotHitId('normal', lowVar[1][0].slots[0]) : null;
    const variants = {};
    if (lowPlungeRef) {
      variants['low-plunge'] = {
        durationMs: framesToMs(lowPlungeRef.anim),
        cancelAfterMs: framesToMs(Math.min(pickDefaultCancelFrame('plunge', lowPlungeRef), lowPlungeRef.anim)),
        frames: {
          fps: 60,
          anim: lowPlungeRef.anim,
          ...(lowPlungeRef.hit !== null ? { hit: lowPlungeRef.hit } : {}),
          ...(Object.keys(lowPlungeRef.cancels).length ? { cancels: lowPlungeRef.cancels } : {}),
        },
        hits: lowHitId ? [{ hitId: lowHitId, offsetsMs: [lowPlungeRef.hit !== null ? framesToMs(lowPlungeRef.hit) : null] }] : [],
      };
    }
    actions.push({
      id: `${charId}.plunge`,
      skillId: normalTalent?.id ?? null,
      kind: 'plunge',
      variant: 'plunge',
      durationMs: framesToMs(highPlungeRef.anim),
      cancelAfterMs: framesToMs(Math.min(pickDefaultCancelFrame('plunge', highPlungeRef), highPlungeRef.anim)),
      frames: {
        fps: 60,
        anim: highPlungeRef.anim,
        ...(highPlungeRef.hit !== null ? { hit: highPlungeRef.hit } : {}),
        ...(Object.keys(highPlungeRef.cancels).length ? { cancels: highPlungeRef.cancels } : {}),
      },
      hits: highHitId ? [{ hitId: highHitId, offsetsMs: [highPlungeRef.hit !== null ? framesToMs(highPlungeRef.hit) : null] }] : [],
      ...(Object.keys(variants).length ? { variants } : {}),
    });
  }

  // 5. Skill (tap & hold)
  const skillCode = refBundle.files['skill.go'] ?? '';
  const skillEnv = buildGoSymbolEnv(skillCode);
  const skillInfos = extractAttackInfos(skillCode, skillEnv);
  const skillTapRef = refMap.get('skill:tap');
  const firstSkillHit = skillTalent?.hits?.[0]?.id ?? null;
  if (skillTapRef) {
    const cancelFrame = pickDefaultCancelFrame('skill', skillTapRef);
    const behavior = extractBehaviorHints(skillCode, skillEnv, 'skill');
    const hitOffset = skillTapRef.hit !== null ? framesToMs(skillTapRef.hit) : null;
    const app = skillInfos.length && hitOffset !== null ? extractApplicationFromInfo(skillInfos[0], hitOffset) : null;
    actions.push({
      id: `${charId}.skill`,
      skillId: skillTalent?.id ?? null,
      kind: 'skill',
      variant: 'tap',
      durationMs: framesToMs(skillTapRef.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, skillTapRef.anim)),
      frames: {
        fps: 60,
        anim: skillTapRef.anim,
        ...(skillTapRef.hit !== null ? { hit: skillTapRef.hit } : {}),
        ...(Object.keys(skillTapRef.cancels).length ? { cancels: skillTapRef.cancels } : {}),
      },
      behavior,
      hits: firstSkillHit && hitOffset !== null ? [{ hitId: firstSkillHit, offsetsMs: [hitOffset] }] : [],
      ...(app ? { applications: [app] } : {}),
    });
  }
  const skillHoldRef = refMap.get('skill:hold');
  if (skillHoldRef) {
    const cancelFrame = pickDefaultCancelFrame('skill', skillHoldRef);
    const behavior = extractBehaviorHints(skillCode, skillEnv, 'skill');
    const hitOffset = skillHoldRef.hit !== null ? framesToMs(skillHoldRef.hit) : null;
    actions.push({
      id: `${charId}.skill.hold`,
      skillId: skillTalent?.id ?? null,
      kind: 'skill',
      variant: 'hold',
      durationMs: framesToMs(skillHoldRef.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, skillHoldRef.anim)),
      frames: {
        fps: 60,
        anim: skillHoldRef.anim,
        ...(skillHoldRef.hit !== null ? { hit: skillHoldRef.hit } : {}),
        ...(Object.keys(skillHoldRef.cancels).length ? { cancels: skillHoldRef.cancels } : {}),
      },
      behavior,
      hits: firstSkillHit && hitOffset !== null ? [{ hitId: firstSkillHit, offsetsMs: [hitOffset] }] : [],
    });
  }

  // 6. Burst
  const burstCode = refBundle.files['burst.go'] ?? '';
  const burstEnv = buildGoSymbolEnv(burstCode);
  const burstInfos = extractAttackInfos(burstCode, burstEnv);
  const burstRef = refMap.get('burst:burst');
  const firstBurstHit = burstTalent?.hits?.[0]?.id ?? null;
  if (burstRef) {
    const cancelFrame = pickDefaultCancelFrame('burst', burstRef);
    const behavior = extractBehaviorHints(burstCode, burstEnv, 'burst');
    const lands = burstRef.lands ?? (burstRef.hit !== null ? [burstRef.hit] : []);
    const hitOffset = lands.length ? framesToMs(lands[0]) : null;
    const app = burstInfos.length && hitOffset !== null ? extractApplicationFromInfo(burstInfos[0], hitOffset) : null;
    actions.push({
      id: `${charId}.burst`,
      skillId: burstTalent?.id ?? null,
      kind: 'burst',
      variant: 'burst',
      durationMs: framesToMs(burstRef.anim),
      cancelAfterMs: framesToMs(Math.min(cancelFrame, burstRef.anim)),
      frames: {
        fps: 60,
        anim: burstRef.anim,
        ...(burstRef.hit !== null ? { hit: burstRef.hit } : {}),
        ...(burstRef.lands ? { lands: burstRef.lands } : {}),
        ...(Object.keys(burstRef.cancels).length ? { cancels: burstRef.cancels } : {}),
      },
      behavior,
      hits: firstBurstHit && lands.length ? [{ hitId: firstBurstHit, offsetsMs: lands.map(framesToMs) }] : [],
      ...(app ? { applications: [app] } : {}),
    });
  }

  return {
    draft: {
      kind: 'character-actions',
      identity: { id: `${charId}.actions` },
      character: { id: charId },
      actions,
      calculation: {
        bundle: {
          stateMachines: [
            {
              identity: { id: `${charId}.actions.state` },
              template: { id: 'event-state' },
              states: [
                {
                  key: `${charId}.active`,
                  type: { kind: 'boolean' },
                  kind: 'value',
                  inactiveValue: { kind: 'boolean', value: false },
                  capacity: null,
                  overflow: 'retain-latest',
                },
              ],
              transitions: [],
            },
          ],
        },
        stateMachine: { id: `${charId}.actions.state` },
      },
    },
    dmInfo,
  };
}

async function main() {
  const catalog = await createRuntimeCatalog();
  const schemas = await loadContentSchema();
  const engine = await loadContentSchema('/src/engine/src/index.ts');
  mkdirSync(outDir, { recursive: true });

  for (const id of targetIds) {
    if (!catalog.inventory.characters.includes(id)) {
      console.error(`[skip] 角色 ${id} 不在正式目录中`);
      continue;
    }
    const refBundle = loadGcsimFilesForCharacter(root, id, { includeAuxiliary: true });
    if (!refBundle) {
      console.error(`[skip] 角色 ${id} 在 .references/gcsim 中无参考源码`);
      continue;
    }
    const characterEntity = await catalog.get('characters', id);
    const { draft, dmInfo } = buildCharacterDraft(id, characterEntity, refBundle);
    const schemaCheck = schemas.characterActionsDefinitionSchema.safeParse(draft);
    const compileCheck = schemaCheck.success
      ? engine.compileCharacterActions(draft, characterEntity)
      : { ok: false, diagnostics: schemaCheck.error.issues };

    const draftPath = resolve(outDir, `${id}.draft.json`);
    const reviewPath = resolve(outDir, `${id}.review.md`);
    writeFileSync(draftPath, JSON.stringify(draft, null, 2) + '\n', 'utf8');
    writeFileSync(reviewPath, buildReviewNotes(id, characterEntity, refBundle, dmInfo, draft), 'utf8');

    console.log(
      `[draft] ${id}: actions=${draft.actions.length}, schema=${schemaCheck.success ? 'ok' : 'FAIL'}, `
      + `compile=${compileCheck.ok ? 'ok' : 'FAIL'} -> ${draftPath}`,
    );
    if (!compileCheck.ok) {
      console.error('  diagnostics:', JSON.stringify(compileCheck.diagnostics, null, 2));
    }
  }
}

await main();
