import type { ActionKind, AttackType, Build, Project } from '@leyline/schema';
import { resolveGenericHitOffsetMs } from './generic-timing';

const CHINESE_STEP_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八'] as const;
const SEQUENTIAL_SUBHIT_PATTERN = /第\s*(\d+)\s*击/;
const SEQUENTIAL_SUBHIT_STRIP_PATTERN = /[（(]\s*第\s*\d+\s*击\s*[）)]|第\s*\d+\s*击/g;
const HOLD_NAME_PATTERN = /长按|蓄力/;
const TAP_NAME_PATTERN = /点按/;

const CHARGED_PRIMARY_PATTERN = /^(?:满蓄力瞄准射击|重击伤害|重击循环伤害|重击终结伤害)$/;
const SKILL_PRIMARY_PATTERN = /^(?:技能伤害|一段伤害|状态激发伤害|召唤伤害|雷楔伤害|突刺伤害|突进伤害|突进攻击伤害|挥舞伤害|岩脊生成伤害|基础伤害|上挑攻击伤害)$/;
const BURST_PRIMARY_PATTERN = /^(?:技能伤害|爆发伤害|斩击伤害|一段挥舞伤害|飞踢伤害|梦想一刀基础伤害)$|(?:初始伤害|施放伤害|技能发动伤害|区域生成伤害)$/;
const PLUNGE_HIGH_PATTERN = /高空/;
const PLUNGE_LOW_PATTERN = /低空/;
const PLUNGE_IMPACT_PATTERN = /低空|高空/;

type CharacterDef = Build['character'];
type CharacterTalent = CharacterDef['talents'][number];
type TalentHit = CharacterTalent['hits'][number];

export interface FallbackHitResolution {
  hitIds: string[];
  gapReason?: string;
}

export interface ActionCandidateHit {
  skillId: string;
  hitId: string;
  name: string;
  category: AttackType;
  defaultOffsetMs: number;
  isDefaultPrimary: boolean;
  isPinned: boolean;
}

function isUtilityKind(kind: ActionKind): boolean {
  return kind === 'swap' || kind === 'dash' || kind === 'jump' || kind === 'walk' || kind === 'other';
}

function isCalculableHit(hit: TalentHit): boolean {
  return !hit.damage || Object.keys(hit.damage).length > 0;
}

function preferUnlockedHits(hits: readonly TalentHit[], constellation: number | undefined): TalentHit[] {
  if (constellation === undefined) return [...hits];
  const unlocked = hits.filter(hit => (hit.selection?.minConstellation ?? 0) <= constellation);
  return unlocked.length > 0 ? unlocked : [...hits];
}

function stripSequentialSuffix(name: string): string {
  return name.replace(SEQUENTIAL_SUBHIT_STRIP_PATTERN, '').trim();
}

function pickSequentialGroup(hits: readonly TalentHit[]): TalentHit[] | undefined {
  if (hits.length <= 1) return undefined;
  const bases = new Set<string>();
  const indices = new Set<number>();
  for (const hit of hits) {
    const match = hit.name.match(SEQUENTIAL_SUBHIT_PATTERN);
    if (!match) return undefined;
    indices.add(Number(match[1]));
    bases.add(stripSequentialSuffix(hit.name));
  }
  if (bases.size === 1 && indices.size === hits.length) {
    return [...hits];
  }
  return undefined;
}

function expandSequentialSiblings(chosen: TalentHit, pool: readonly TalentHit[]): TalentHit[] {
  if (!SEQUENTIAL_SUBHIT_PATTERN.test(chosen.name)) return [chosen];
  const base = stripSequentialSuffix(chosen.name);
  const siblings = pool.filter(hit =>
    SEQUENTIAL_SUBHIT_PATTERN.test(hit.name) && stripSequentialSuffix(hit.name) === base,
  );
  return pickSequentialGroup(siblings) ?? [chosen];
}

function parseNormalStepIndex(name: string): number | undefined {
  for (let i = 0; i < CHINESE_STEP_NUMERALS.length; i++) {
    if (name.includes(`${CHINESE_STEP_NUMERALS[i]}段`)) return i + 1;
  }
  return undefined;
}

function parseSubHitIndex(name: string): number {
  const digitMatch = name.match(SEQUENTIAL_SUBHIT_PATTERN);
  if (digitMatch) return Math.max(0, Number(digitMatch[1]) - 1);
  for (let i = 0; i < CHINESE_STEP_NUMERALS.length; i++) {
    if (name.includes(`第${CHINESE_STEP_NUMERALS[i]}击`)) return i;
  }
  return 0;
}

function findTalentForAction(
  character: CharacterDef,
  skillId: string | undefined,
  kind: ActionKind,
): CharacterTalent | undefined {
  return (skillId ? character.talents.find(t => t.id === skillId) : undefined)
    ?? character.talents.find(t =>
      (kind === 'skill' && t.category === 'skill')
      || (kind === 'burst' && t.category === 'burst')
      || ((kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') && t.category === 'normal'),
    );
}

interface DeterministicPickOptions {
  pool: readonly TalentHit[];
  pinned: readonly string[];
  namedPattern?: RegExp;
  constellation?: number;
  charName: string;
  actionLabel: string;
  alwaysWarn?: boolean;
}

function chooseDeterministicPrimary(opts: DeterministicPickOptions): FallbackHitResolution {
  const eligible = preferUnlockedHits(opts.pool, opts.constellation);
  if (!eligible.length) return { hitIds: [] };

  const formatGap = (chosen: TalentHit): string =>
    `${opts.charName} ${opts.actionLabel}缺少动作定义，默认选用主命中「${chosen.name}」，可在检查器替换`;

  if (eligible.length === 1) {
    return opts.alwaysWarn
      ? { hitIds: [eligible[0].id], gapReason: formatGap(eligible[0]) }
      : { hitIds: [eligible[0].id] };
  }

  const allSeq = pickSequentialGroup(eligible);
  if (allSeq) {
    return opts.alwaysWarn
      ? { hitIds: allSeq.map(hit => hit.id), gapReason: formatGap(allSeq[0]) }
      : { hitIds: allSeq.map(hit => hit.id) };
  }

  // Priority 2: metadata.calculator.pinnedHits in curated order.
  const pinnedMatches: TalentHit[] = [];
  for (const id of opts.pinned) {
    const found = eligible.find(hit => hit.id === id);
    if (found && !pinnedMatches.includes(found)) pinnedMatches.push(found);
  }
  if (pinnedMatches.length > 0) {
    const chosen = pinnedMatches[0];
    const expanded = expandSequentialSiblings(chosen, eligible);
    const exactSinglePinned = pinnedMatches.length === 1 || pinnedMatches.every(hit => expanded.includes(hit));
    return exactSinglePinned && !opts.alwaysWarn
      ? { hitIds: expanded.map(hit => hit.id) }
      : { hitIds: expanded.map(hit => hit.id), gapReason: formatGap(expanded[0]) };
  }

  // Priority 3: named primary hit pattern.
  if (opts.namedPattern) {
    const named = eligible.filter(hit => opts.namedPattern!.test(hit.name));
    if (named.length > 0) {
      const chosen = named[0];
      const expanded = expandSequentialSiblings(chosen, eligible);
      const exactSingleNamed = named.length === 1 || named.every(hit => expanded.includes(hit));
      return exactSingleNamed && !opts.alwaysWarn
        ? { hitIds: expanded.map(hit => hit.id) }
        : { hitIds: expanded.map(hit => hit.id), gapReason: formatGap(expanded[0]) };
    }
  }

  // Priority 4: deterministic fallback to first legal calculable hit.
  const chosen = eligible[0];
  const expanded = expandSequentialSiblings(chosen, eligible);
  return {
    hitIds: expanded.map(hit => hit.id),
    gapReason: formatGap(expanded[0]),
  };
}

function resolveFallbackHitsForBuild(
  build: Build | undefined,
  actorName: string | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  const character = build?.character;
  if (!character || isUtilityKind(kind)) return { hitIds: [] };

  const charName = actorName ?? character.identity.name;
  const talent = findTalentForAction(character, skillId, kind);
  if (!talent || talent.noIndependentDamage || !talent.hits.length) return { hitIds: [] };

  const allHits = talent.hits.filter(isCalculableHit);
  if (!allHits.length) return { hitIds: [] };

  const independent = allHits.filter(hit => !hit.coordinated && hit.origin !== 'triggered');
  const basePool = independent.length > 0 ? independent : allHits;
  const usedTriggeredFallback = independent.length === 0;
  const pinned = character.metadata.calculator?.pinnedHits ?? [];
  const constellation = build.constellation;

  if (kind === 'normal') {
    const sameCat = basePool.filter(hit => (hit.category ?? talent.category) === 'normal');
    const normalHits = sameCat.length > 0 ? sameCat : basePool;
    const relaxed = sameCat.length === 0 || usedTriggeredFallback;
    const match = variant?.match(/^[an](\d+)$/i);
    const step = match ? Number(match[1]) : 1;
    const numeral = CHINESE_STEP_NUMERALS[step - 1];

    if (numeral) {
      const stepHits = normalHits.filter(hit => hit.name.includes(`${numeral}段`));
      if (stepHits.length > 0) {
        return chooseDeterministicPrimary({
          pool: stepHits,
          pinned,
          namedPattern: new RegExp(`^${numeral}段伤害$`),
          constellation,
          charName,
          actionLabel: `普攻第 ${step} 段`,
          alwaysWarn: relaxed,
        });
      }
    }

    return chooseDeterministicPrimary({
      pool: normalHits,
      pinned,
      namedPattern: /^(?:一段伤害|普通攻击伤害)$/,
      constellation,
      charName,
      actionLabel: `普攻第 ${step} 段`,
      alwaysWarn: relaxed || normalHits.length > 1 || step > 1,
    });
  }

  if (kind === 'charged' || kind === 'aim') {
    const sameCat = basePool.filter(hit => (hit.category ?? talent.category) === 'charged');
    const chargedHits = sameCat.length > 0 ? sameCat : basePool;
    const relaxed = sameCat.length === 0 || usedTriggeredFallback;

    if (kind === 'aim') {
      const exactUnchargedAim = chargedHits.filter(hit =>
        hit.name.includes('瞄准') && !hit.name.includes('满蓄力') && !hit.name.includes('蓄力'),
      );
      if (exactUnchargedAim.length > 0) {
        return chooseDeterministicPrimary({
          pool: exactUnchargedAim,
          pinned,
          namedPattern: /^瞄准射击$/,
          constellation,
          charName,
          actionLabel: '瞄准射击',
          alwaysWarn: relaxed,
        });
      }
      const anyAim = chargedHits.filter(hit => hit.name.includes('瞄准') && !hit.name.includes('满蓄力'));
      if (anyAim.length > 0) {
        return chooseDeterministicPrimary({
          pool: anyAim,
          pinned,
          namedPattern: /^瞄准射击$/,
          constellation,
          charName,
          actionLabel: '瞄准射击',
          alwaysWarn: true,
        });
      }
      return chooseDeterministicPrimary({
        pool: chargedHits,
        pinned,
        namedPattern: CHARGED_PRIMARY_PATTERN,
        constellation,
        charName,
        actionLabel: '瞄准射击',
        alwaysWarn: true,
      });
    }

    return chooseDeterministicPrimary({
      pool: chargedHits,
      pinned,
      namedPattern: CHARGED_PRIMARY_PATTERN,
      constellation,
      charName,
      actionLabel: '重击',
      alwaysWarn: relaxed,
    });
  }

  if (kind === 'plunge') {
    const sameCat = basePool.filter(hit => (hit.category ?? talent.category) === 'plunge');
    const plungeHits = sameCat.length > 0 ? sameCat : basePool;
    const relaxed = sameCat.length === 0 || usedTriggeredFallback;

    if (variant === 'high-plunge') {
      const high = plungeHits.filter(hit => PLUNGE_HIGH_PATTERN.test(hit.name));
      if (high.length > 0) {
        return chooseDeterministicPrimary({
          pool: high,
          pinned,
          namedPattern: /^高空坠地冲击伤害$/,
          constellation,
          charName,
          actionLabel: '高空下落攻击',
          alwaysWarn: relaxed,
        });
      }
    }
    if (variant === 'low-plunge') {
      const low = plungeHits.filter(hit => PLUNGE_LOW_PATTERN.test(hit.name));
      if (low.length > 0) {
        return chooseDeterministicPrimary({
          pool: low,
          pinned,
          namedPattern: /^低空坠地冲击伤害$/,
          constellation,
          charName,
          actionLabel: '低空下落攻击',
          alwaysWarn: relaxed,
        });
      }
    }

    const impactHits = plungeHits.filter(hit => PLUNGE_IMPACT_PATTERN.test(hit.name));
    const pool = impactHits.length > 0 ? impactHits : plungeHits;
    const singlePinnedImpact = pool.filter(hit => pinned.includes(hit.id)).length === 1;
    return chooseDeterministicPrimary({
      pool,
      pinned,
      namedPattern: /高空坠地冲击伤害|高空/,
      constellation,
      charName,
      actionLabel: '下落攻击',
      alwaysWarn: relaxed || (!singlePinnedImpact && pool.length > 1),
    });
  }

  if (kind === 'skill') {
    const sameCat = basePool.filter(hit => (hit.category ?? talent.category) === 'skill');
    const directHits = sameCat.length > 0 ? sameCat : basePool;
    const relaxed = (sameCat.length === 0 && basePool.length > 1) || usedTriggeredFallback;
    const lowerVariant = variant?.toLowerCase();
    const isHold = lowerVariant === 'hold'
      || lowerVariant === 'special-skill'
      || lowerVariant === 'hold-1'
      || lowerVariant === 'hold-2';

    if (isHold) {
      if (lowerVariant === 'hold-1') {
        const tier1 = directHits.filter(hit => hit.name.includes('一段蓄力'));
        if (tier1.length > 0) {
          return chooseDeterministicPrimary({
            pool: tier1,
            pinned,
            constellation,
            charName,
            actionLabel: '一段蓄力战技',
            alwaysWarn: relaxed,
          });
        }
      }
      if (lowerVariant === 'hold-2') {
        const tier2 = directHits.filter(hit => hit.name.includes('二段蓄力'));
        if (tier2.length > 0) {
          return chooseDeterministicPrimary({
            pool: tier2,
            pinned,
            constellation,
            charName,
            actionLabel: '二段蓄力战技',
            alwaysWarn: relaxed,
          });
        }
      }
      const holdHits = directHits.filter(hit => HOLD_NAME_PATTERN.test(hit.name));
      if (holdHits.length > 0) {
        const hasMultiTierHold = holdHits.length > 1
          || directHits.some(hit => hit.name.includes('一段蓄力') || hit.name.includes('二段蓄力'));
        return chooseDeterministicPrimary({
          pool: holdHits,
          pinned,
          namedPattern: /(?:长按伤害|长按技能伤害|蓄力完成伤害|一段蓄力)/,
          constellation,
          charName,
          actionLabel: '长按战技',
          alwaysWarn: relaxed || hasMultiTierHold,
        });
      }
      return chooseDeterministicPrimary({
        pool: directHits,
        pinned,
        namedPattern: SKILL_PRIMARY_PATTERN,
        constellation,
        charName,
        actionLabel: '长按战技',
        alwaysWarn: true,
      });
    }

    const tapHits = directHits.filter(hit => TAP_NAME_PATTERN.test(hit.name));
    if (tapHits.length > 0) {
      return chooseDeterministicPrimary({
        pool: tapHits,
        pinned,
        constellation,
        charName,
        actionLabel: '战技',
        alwaysWarn: relaxed,
      });
    }

    const nonHold = directHits.filter(hit => !HOLD_NAME_PATTERN.test(hit.name));
    const tapPool = nonHold.length > 0 ? nonHold : directHits;
    return chooseDeterministicPrimary({
      pool: tapPool,
      pinned,
      namedPattern: SKILL_PRIMARY_PATTERN,
      constellation,
      charName,
      actionLabel: '战技',
      alwaysWarn: relaxed,
    });
  }

  // kind === 'burst'
  const sameCat = basePool.filter(hit => (hit.category ?? talent.category) === 'burst');
  const directHits = sameCat.length > 0 ? sameCat : basePool;
  const relaxed = (sameCat.length === 0 && basePool.length > 1) || usedTriggeredFallback;

  if (variant?.toLowerCase() === 'special-burst') {
    const specialPool = basePool.some(hit => (hit.category ?? talent.category) !== 'burst' && pinned.includes(hit.id))
      ? basePool
      : directHits;
    return chooseDeterministicPrimary({
      pool: specialPool,
      pinned,
      namedPattern: BURST_PRIMARY_PATTERN,
      constellation,
      charName,
      actionLabel: '特殊爆发',
      alwaysWarn: true,
    });
  }

  const openingHits = directHits.filter(hit => /^技能伤害.*第\s*\d+\s*击/.test(hit.name));
  const openingSeq = pickSequentialGroup(openingHits);
  if (openingSeq) {
    return { hitIds: openingSeq.map(hit => hit.id) };
  }

  const primaryPool = directHits.filter(hit => !/附加元素伤害|次级/.test(hit.name));
  const burstPool = primaryPool.length > 0 ? primaryPool : directHits;
  return chooseDeterministicPrimary({
    pool: burstPool,
    pinned,
    namedPattern: BURST_PRIMARY_PATTERN,
    constellation,
    charName,
    actionLabel: '元素爆发',
    alwaysWarn: relaxed,
  });
}

function candidateOffsetMs(
  weaponType: string | undefined,
  talent: CharacterTalent,
  hit: TalentHit,
  kind: ActionKind | undefined,
): number {
  const hitCategory: AttackType = hit.category ?? talent.category;
  const stepIndex = hitCategory === 'normal' ? parseNormalStepIndex(hit.name) : undefined;
  const subHitIndex = parseSubHitIndex(hit.name);

  if (kind === 'aim') {
    return resolveGenericHitOffsetMs({ weaponType, kind: 'aim', subHitIndex });
  }
  if (kind === 'normal' || kind === 'charged' || kind === 'plunge') {
    return resolveGenericHitOffsetMs({ weaponType, kind, stepIndex, subHitIndex });
  }
  if (kind === 'skill') {
    if (hitCategory === 'normal' && stepIndex !== undefined) {
      return resolveGenericHitOffsetMs({ weaponType, kind: 'normal', stepIndex, subHitIndex });
    }
    const variant = HOLD_NAME_PATTERN.test(hit.name) ? 'hold' : undefined;
    return resolveGenericHitOffsetMs({ weaponType, kind: 'skill', variant, subHitIndex });
  }
  if (kind === 'burst') {
    if (hitCategory === 'normal' && stepIndex !== undefined) {
      return resolveGenericHitOffsetMs({ weaponType, kind: 'normal', stepIndex, subHitIndex });
    }
    return resolveGenericHitOffsetMs({ weaponType, kind: 'burst', subHitIndex });
  }

  const variant = hitCategory === 'skill' && HOLD_NAME_PATTERN.test(hit.name) ? 'hold' : undefined;
  return resolveGenericHitOffsetMs({
    weaponType,
    kind: hitCategory,
    variant,
    stepIndex,
    subHitIndex,
  });
}

/** List all legal calculable candidate hits and default offsets for an actor's action. */
export function listActionCandidateHits(
  build: Build,
  skillId?: string,
  kind?: ActionKind,
): ActionCandidateHit[] {
  const character = build?.character;
  if (!character) return [];
  if (kind && isUtilityKind(kind)) return [];

  let talents: CharacterTalent[];
  if (skillId) {
    const found = character.talents.find(t => t.id === skillId);
    talents = found ? [found] : [];
  } else if (kind) {
    const found = findTalentForAction(character, undefined, kind);
    talents = found ? [found] : [];
  } else {
    talents = character.talents.filter(t => !t.noIndependentDamage && t.hits.length > 0);
  }

  const pinnedSet = new Set(character.metadata.calculator?.pinnedHits ?? []);
  const weaponType = character.identity.weaponType;
  const results: ActionCandidateHit[] = [];

  for (const talent of talents) {
    if (talent.noIndependentDamage || !talent.hits.length) continue;

    const calculableHits = talent.hits.filter(isCalculableHit);
    let filteredHits: TalentHit[];
    if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') {
      const targetCategory: AttackType = kind === 'aim' ? 'charged' : kind;
      filteredHits = calculableHits.filter(hit => (hit.category ?? talent.category) === targetCategory);
    } else {
      filteredHits = calculableHits;
    }

    const effectiveKind: ActionKind = kind ?? talent.category;
    const defaultPrimary = resolveFallbackHitsForBuild(
      build,
      character.identity.name,
      talent.id,
      effectiveKind,
      undefined,
    );
    const defaultPrimarySet = new Set(defaultPrimary.hitIds);

    for (const hit of filteredHits) {
      results.push({
        skillId: talent.id,
        hitId: hit.id,
        name: hit.name,
        category: hit.category ?? talent.category,
        defaultOffsetMs: candidateOffsetMs(weaponType, talent, hit, kind),
        isDefaultPrimary: defaultPrimarySet.has(hit.id),
        isPinned: pinnedSet.has(hit.id),
      });
    }
  }

  return results;
}

/**
 * Deterministic primary-hit fallback resolver when a character lacks measured `character-actions` definitions.
 * Priority: exact variant/step match -> metadata.calculator.pinnedHits -> named primary pattern -> deterministic first calculable hit.
 */
export function resolveFallbackHits(
  actor: Project['candidate']['actors'][number] | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  return resolveFallbackHitsForBuild(actor?.build, actor?.name, skillId, kind, variant);
}
