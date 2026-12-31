import {
  calculationBundleSchema,
  calculationJsonPointer,
  calculationLibraryValueLimit,
  characterActionsDefinitionSchema,
  definitionKey,
  inspectCalculationStructure,
  type ActionApplicationDeclaration,
  type ActionBehavior,
  type ActionBuffSpawn,
  type ActionChannelDeclaration,
  type ActionFrames,
  type ActionHitDeclaration,
  type ActionKind,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type ActionVariantOverride,
  type Build,
  type CalculationBundle,
  type CalculationDiagnostic,
  type CharacterActionsDefinition,
  type Project,
  type StructuredCharacterDefinition,
} from '@leyline/schema';
import { compiledData, deduplicateCalculationBundle, type CompiledCalculation } from '../core/compile';
import { collectCalculationRoots, compileStructuredCharacter } from '../runtime/build-context';

export type CharacterActionEntry = CharacterActionsDefinition['actions'][number];

export interface MergedActionSpec {
  action?: CharacterActionEntry;
  durationMs: number | null;
  cancelAfterMs: number | null;
  frames?: ActionFrames;
  behavior?: ActionBehavior;
  channel: ActionChannelDeclaration | null;
  hits: ActionHitDeclaration[];
  particles: ActionParticleDeclaration[];
  applications: ActionApplicationDeclaration[];
  summonCadence: ActionSummonCadence | null;
  summonCadences: ActionSummonCadence[];
  spawnsBuffs: ActionBuffSpawn[];
}

interface ActionDefQuery {
  actionId?: string;
  skillId?: string;
  kind?: ActionKind;
  variant?: string;
  ascension?: number;
  constellation?: number;
}

interface UnmetActionActivation {
  requiredAscension?: number;
  currentAscension?: number;
  requiredConstellation?: number;
  currentConstellation?: number;
}

export interface ActionDefResolution {
  action?: CharacterActionEntry;
  variantKey?: string;
  ambiguous?: boolean;
  locked?: boolean;
  unmetActivation?: UnmetActionActivation;
  gapReason?: string;
}

type ResolvedActionParticle =
  | {
      ok: true;
      countMin: number;
      countMax: number;
      expectedCount: number;
      spawnOffsetMs: number;
      travelMs: number;
      probability: number;
    }
  | {
      ok: false;
      missingFields: string[];
      reason: string;
    };

const NON_BASE_SKILL_ID_PATTERN = /(?:^|[._-])(hold|special|emitted|follow-?up|coordinated|exit|leave|end)(?:[._-]|$)/i;
const SPECIAL_OR_HOLD_ID_PATTERN = /(?:^|[._-])(hold|special)(?:[._-]|$)/i;
const CHARGED_ID_PATTERN = /(?:^|[._-])charged(?:[._-]|$)/i;

export function inferActionKind(input: {
  actionKind?: ActionKind;
  actionVariant?: string;
  fieldSwitch?: boolean;
  talentCategory?: 'normal' | 'skill' | 'burst';
  actionDefKind?: ActionKind;
}): ActionKind {
  if (input.fieldSwitch) return 'swap';
  if (input.actionKind) return input.actionKind;
  if (input.actionDefKind) return input.actionDefKind;
  const variant = input.actionVariant?.toLowerCase();
  if (variant === 'dash') return 'dash';
  if (variant === 'jump') return 'jump';
  if (variant === 'walk') return 'walk';
  if (variant === 'swap' || variant === 'switch') return 'swap';
  if (variant === 'charged' || variant === 'charge') return 'charged';
  if (variant === 'aim' || variant === 'aimed') return 'aim';
  if (variant === 'plunge') return 'plunge';
  if (variant && /^[an]\d+$/i.test(variant)) return 'normal';
  if (variant === 'burst' || variant === 'special-burst') return 'burst';
  if (variant === 'tap' || variant === 'hold' || variant === 'skill' || variant === 'special-skill') return 'skill';
  if (input.talentCategory === 'skill') return 'skill';
  if (input.talentCategory === 'burst') return 'burst';
  if (input.talentCategory === 'normal') return 'normal';
  return 'other';
}

function resolveVariantKeyOnAction(action: CharacterActionEntry, variant?: string): string | undefined {
  if (!variant || !action.variants) return undefined;
  if (action.variants[variant]) return variant;
  const lower = variant.toLowerCase();
  if (lower === 'special-skill' && action.variants.hold) return 'hold';
  if (lower === 'hold' && action.variants['special-skill']) return 'special-skill';
  return undefined;
}

export function mergeActionVariantSpec(action: CharacterActionEntry | undefined, variant?: string): MergedActionSpec {
  if (!action) {
    return { durationMs: null, cancelAfterMs: null, channel: null, hits: [], particles: [], applications: [], summonCadence: null, summonCadences: [], spawnsBuffs: [] };
  }
  const effectiveVariantKey = resolveVariantKeyOnAction(action, variant);
  const override: ActionVariantOverride | undefined = effectiveVariantKey ? action.variants?.[effectiveVariantKey] : undefined;
  const frames: ActionFrames | undefined = override?.frames
    ? {
        ...action.frames,
        ...override.frames,
        cancels: action.frames?.cancels || override.frames.cancels
          ? { ...action.frames?.cancels, ...override.frames.cancels }
          : undefined,
      }
    : action.frames;
  const behavior: ActionBehavior | undefined = override?.behavior
    ? { ...action.behavior, ...override.behavior }
    : action.behavior;
  const baseCadences: ActionSummonCadence[] = action.summonCadences !== undefined
    ? [...action.summonCadences]
    : (action.summonCadence ? [action.summonCadence] : []);
  const summonCadences: ActionSummonCadence[] = override?.summonCadences !== undefined
    ? [...override.summonCadences]
    : override?.summonCadence !== undefined
      ? (override.summonCadence ? [override.summonCadence] : [])
      : baseCadences;
  return {
    action,
    durationMs: override?.durationMs !== undefined ? override.durationMs : action.durationMs,
    cancelAfterMs: override?.cancelAfterMs !== undefined ? override.cancelAfterMs : action.cancelAfterMs,
    frames,
    behavior,
    channel: override?.channel !== undefined ? (override.channel ?? null) : (action.channel ?? null),
    hits: override?.hits ?? action.hits,
    particles: override?.particles ?? action.particles ?? [],
    applications: override?.applications ?? action.applications ?? [],
    summonCadence: summonCadences[0] ?? null,
    summonCadences,
    spawnsBuffs: override?.spawnsBuffs ?? action.spawnsBuffs ?? [],
  };
}

/** Return true when a variant override modifies at least one field consumed by the current evaluator (beyond P3-only applications). */
export function isActionVariantEffective(override: ActionVariantOverride | undefined): boolean {
  if (!override) return false;
  return override.durationMs !== undefined
    || override.cancelAfterMs !== undefined
    || override.frames !== undefined
    || override.behavior !== undefined
    || override.hits !== undefined
    || override.particles !== undefined
    || override.summonCadence !== undefined
    || override.summonCadences !== undefined
    || override.spawnsBuffs !== undefined
    || override.channel !== undefined;
}

export function isActionActivationUnlocked(
  activation: { ascension?: number; constellation?: number } | undefined,
  query: Pick<ActionDefQuery, 'ascension' | 'constellation'>,
): boolean {
  if (!activation) return true;
  if (activation.ascension !== undefined && query.ascension !== undefined && query.ascension < activation.ascension) {
    return false;
  }
  if (activation.constellation !== undefined && query.constellation !== undefined && query.constellation < activation.constellation) {
    return false;
  }
  return true;
}

function checkActionActivation(
  entry: CharacterActionEntry,
  query: Pick<ActionDefQuery, 'ascension' | 'constellation'>,
): { unlocked: true } | { unlocked: false; unmetActivation: UnmetActionActivation; gapReason: string } {
  const unmet: UnmetActionActivation = {};
  const parts: string[] = [];
  if (entry.activation.ascension !== undefined && query.ascension !== undefined && query.ascension < entry.activation.ascension) {
    unmet.requiredAscension = entry.activation.ascension;
    unmet.currentAscension = query.ascension;
    parts.push(`突破需达到 ${entry.activation.ascension}（当前 ${query.ascension}）`);
  }
  if (entry.activation.constellation !== undefined && query.constellation !== undefined && query.constellation < entry.activation.constellation) {
    unmet.requiredConstellation = entry.activation.constellation;
    unmet.currentConstellation = query.constellation;
    parts.push(`命座需达到 ${entry.activation.constellation}（当前 ${query.constellation}）`);
  }
  if (!parts.length) return { unlocked: true };
  return {
    unlocked: false,
    unmetActivation: unmet,
    gapReason: `动作 ${entry.id} 未解锁（${parts.join('，')}），已保留动作且未展开伤害`,
  };
}

function matchActionDefCandidates(
  candidates: readonly CharacterActionEntry[],
  query: ActionDefQuery,
): ActionDefResolution {
  const bySkill = query.skillId
    ? candidates.filter(entry => entry.skillId === query.skillId)
    : candidates;
  if (!bySkill.length) return {};

  const lowerVariant = query.variant?.toLowerCase();
  const isHoldOrSpecialSkill = query.kind === 'skill' && (
    lowerVariant === 'hold'
    || lowerVariant === 'special-skill'
    || lowerVariant === 'hold-1'
    || lowerVariant === 'hold-2'
  );
  const isTapSkill = query.kind === 'skill' && (!lowerVariant || lowerVariant === 'tap' || lowerVariant === 'skill');
  const isSpecialBurst = query.kind === 'burst' && lowerVariant === 'special-burst';

  if (isHoldOrSpecialSkill) {
    const priorityKeys = lowerVariant === 'special-skill'
      ? ['special-skill', 'hold']
      : lowerVariant === 'hold'
        ? ['hold', 'special-skill']
        : [lowerVariant!];
    for (const key of priorityKeys) {
      const matches = bySkill.filter(entry =>
        entry.variant?.toLowerCase() === key || Boolean(entry.variants?.[key]),
      );
      if (matches.length === 1) {
        return {
          action: matches[0],
          variantKey: matches[0].variants?.[key] ? key : undefined,
        };
      }
      if (matches.length > 1) {
        return {
          ambiguous: true,
          gapReason: `存在多个长按/特殊战技动作定义（${matches.map(m => m.id).join('、')}），无法唯一确定，已保留动作供手动指定`,
        };
      }
    }
    const idMatches = bySkill.filter(entry => SPECIAL_OR_HOLD_ID_PATTERN.test(entry.id));
    if (idMatches.length === 1) return { action: idMatches[0] };
    if (idMatches.length > 1) {
      return {
        ambiguous: true,
        gapReason: `存在多个特殊战技动作定义（${idMatches.map(m => m.id).join('、')}），无法唯一确定，已保留动作供手动指定`,
      };
    }
    return {
      ambiguous: true,
      gapReason: '角色动作资料未声明对应的长按/特殊战技变体，已保留动作供手动指定',
    };
  }

  if (isTapSkill) {
    const explicitTap = bySkill.filter(entry =>
      entry.variant?.toLowerCase() === 'tap' || Boolean(entry.variants?.tap),
    );
    if (explicitTap.length === 1) {
      return {
        action: explicitTap[0],
        variantKey: explicitTap[0].variants?.tap ? 'tap' : undefined,
      };
    }
    if (explicitTap.length > 1) {
      return {
        ambiguous: true,
        gapReason: `存在多个点按战技动作定义（${explicitTap.map(m => m.id).join('、')}），无法唯一确定，已保留动作供手动指定`,
      };
    }
    const kindMatches = bySkill.filter(entry =>
      entry.kind === 'skill' && entry.layer !== 'L3' && !entry.hiddenFromActionBar && (!entry.variant || entry.variant.toLowerCase() === 'tap'),
    );
    if (kindMatches.length === 1) return { action: kindMatches[0] };
    if (bySkill.length === 1 && !NON_BASE_SKILL_ID_PATTERN.test(bySkill[0].id) && !bySkill[0].variant) {
      return { action: bySkill[0] };
    }
    const baseCandidates = bySkill.filter(entry => {
      const v = entry.variant?.toLowerCase();
      if (v && v !== 'tap' && v !== 'skill') return false;
      return !NON_BASE_SKILL_ID_PATTERN.test(entry.id);
    });
    if (baseCandidates.length === 1) return { action: baseCandidates[0] };
    if (baseCandidates.length > 1) {
      return {
        ambiguous: true,
        gapReason: `战技存在多个候选动作定义（${baseCandidates.map(m => m.id).join('、')}），无法唯一确定，已保留动作供手动指定`,
      };
    }
    return {};
  }

  if (isSpecialBurst) {
    const explicit = bySkill.filter(entry =>
      entry.variant?.toLowerCase() === 'special-burst' || Boolean(entry.variants?.['special-burst']),
    );
    if (explicit.length === 1) {
      return { action: explicit[0], variantKey: explicit[0].variants?.['special-burst'] ? 'special-burst' : undefined };
    }
    const idMatches = bySkill.filter(entry => SPECIAL_OR_HOLD_ID_PATTERN.test(entry.id));
    if (idMatches.length === 1) return { action: idMatches[0] };
    return {
      ambiguous: true,
      gapReason: '角色动作资料未声明唯一的特殊爆发变体，已保留动作供手动指定',
    };
  }

  if (query.variant) {
    const exactVariant = bySkill.filter(entry =>
      entry.variant === query.variant || Boolean(entry.variants?.[query.variant!]),
    );
    if (exactVariant.length === 1) {
      return {
        action: exactVariant[0],
        variantKey: exactVariant[0].variants?.[query.variant] ? query.variant : undefined,
      };
    }
    if (exactVariant.length > 1) {
      const kindFiltered = query.kind ? exactVariant.filter(entry => entry.kind === query.kind) : exactVariant;
      if (kindFiltered.length === 1) {
        return {
          action: kindFiltered[0],
          variantKey: kindFiltered[0].variants?.[query.variant] ? query.variant : undefined,
        };
      }
      const visibleExact = kindFiltered.filter(entry => !entry.hiddenFromActionBar);
      if (visibleExact.length === 1) {
        return {
          action: visibleExact[0],
          variantKey: visibleExact[0].variants?.[query.variant] ? query.variant : undefined,
        };
      }
      return {
        ambiguous: true,
        gapReason: `变体 ${query.variant} 存在多个动作定义，无法唯一确定，已保留动作供手动指定`,
      };
    }
  }

  if (query.kind === 'burst') {
    const baseBursts = bySkill.filter(entry => {
      const v = entry.variant?.toLowerCase();
      return (!v || v === 'burst') && !SPECIAL_OR_HOLD_ID_PATTERN.test(entry.id);
    });
    if (baseBursts.length === 1) return { action: baseBursts[0] };
  }

  if (query.kind === 'charged' && (!query.variant || lowerVariant === 'charged')) {
    const chargedMatches = bySkill.filter(entry =>
      entry.kind === 'charged' || entry.variant === 'charged' || CHARGED_ID_PATTERN.test(entry.id),
    );
    if (chargedMatches.length === 1) return { action: chargedMatches[0] };
    if (chargedMatches.length > 1) {
      const primaryCharged = chargedMatches.filter(entry =>
        !entry.hiddenFromActionBar && !entry.stance && (entry.slotOrder === 1 || !entry.variant || entry.variant === 'charged'),
      );
      if (primaryCharged.length === 1) return { action: primaryCharged[0] };
      const exactCharged = chargedMatches.filter(entry => !entry.hiddenFromActionBar && !entry.stance && entry.variant === 'charged');
      if (exactCharged.length === 1) return { action: exactCharged[0] };
    }
    // Bow characters often declare only `aim` without a separate `charged` entry.
    const visibleBaseAim = bySkill.filter(entry =>
      entry.kind === 'aim' && !entry.hiddenFromActionBar && !entry.stance,
    );
    if (visibleBaseAim.length === 1) return { action: visibleBaseAim[0] };
    if (visibleBaseAim.length > 1) {
      const primaryAim = visibleBaseAim.filter(entry => entry.slotOrder === 1 || !entry.variant || entry.variant === 'aim');
      if (primaryAim.length === 1) return { action: primaryAim[0] };
      const slotOneAim = visibleBaseAim.filter(entry => entry.slotOrder === 1);
      if (slotOneAim.length === 1) return { action: slotOneAim[0] };
    }
  }

  if (query.kind === 'aim' && !query.variant) {
    const visibleBaseAim = bySkill.filter(entry =>
      entry.kind === 'aim' && !entry.hiddenFromActionBar && !entry.stance,
    );
    if (visibleBaseAim.length === 1) return { action: visibleBaseAim[0] };
    if (visibleBaseAim.length > 1) {
      const primaryAim = visibleBaseAim.filter(entry => entry.slotOrder === 1 || !entry.variant || entry.variant === 'aim');
      if (primaryAim.length === 1) return { action: primaryAim[0] };
      const slotOneAim = visibleBaseAim.filter(entry => entry.slotOrder === 1);
      if (slotOneAim.length === 1) return { action: slotOneAim[0] };
    }
  }

  if (query.kind === 'plunge' && !query.variant) {
    const visibleBasePlunge = bySkill.filter(entry =>
      entry.kind === 'plunge' && !entry.hiddenFromActionBar && !entry.stance,
    );
    if (visibleBasePlunge.length === 1) return { action: visibleBasePlunge[0] };
    if (visibleBasePlunge.length > 1) {
      const primaryPlunge = visibleBasePlunge.filter(entry =>
        entry.slotOrder === 1 || !entry.variant || entry.variant === 'plunge' || entry.variant === 'high-plunge',
      );
      if (primaryPlunge.length === 1) return { action: primaryPlunge[0] };
      const slotOnePlunge = visibleBasePlunge.filter(entry => entry.slotOrder === 1);
      if (slotOnePlunge.length === 1) return { action: slotOnePlunge[0] };
    }
  }

  if (query.kind === 'normal' && !query.variant) {
    const visibleBaseNormal = bySkill.filter(entry =>
      entry.kind === 'normal' && !entry.hiddenFromActionBar && !entry.stance,
    );
    if (visibleBaseNormal.length === 1) return { action: visibleBaseNormal[0] };
  }

  if (query.kind === 'normal' && lowerVariant) {
    const stepMatch = lowerVariant.match(/^[an](\d+)$/);
    if (stepMatch) {
      const step = stepMatch[1];
      const stepPattern = new RegExp(`(?:^|[._-])(?:normal[._-])?[an]?${step}$`, 'i');
      const stepMatches = bySkill.filter(entry => stepPattern.test(entry.id));
      if (stepMatches.length === 1) return { action: stepMatches[0] };
    }
  }

  if (query.kind) {
    const byKind = bySkill.filter(entry => entry.kind === query.kind && (!query.variant || entry.variant === query.variant));
    if (byKind.length === 1) return { action: byKind[0] };
  }

  if (query.skillId && !query.variant && bySkill.length === 1) {
    return { action: bySkill[0] };
  }

  return {};
}

/**
 * Shared formal action-definition & variant resolver enforcing ascension/constellation gates.
 * Never silently substitutes a mismatched or locked action.
 */
export function resolveCharacterActionDef(
  actions: readonly CharacterActionEntry[] | undefined,
  query: ActionDefQuery,
): ActionDefResolution {
  if (!actions?.length) return {};

  if (query.actionId) {
    const exact = actions.find(entry => entry.id === query.actionId);
    if (!exact) return {};
    const activation = checkActionActivation(exact, query);
    if (!activation.unlocked) {
      return {
        locked: true,
        unmetActivation: activation.unmetActivation,
        gapReason: activation.gapReason,
      };
    }
    return { action: exact, variantKey: resolveVariantKeyOnAction(exact, query.variant) };
  }

  const eligible = actions.filter(entry => checkActionActivation(entry, query).unlocked);
  const resolvedEligible = matchActionDefCandidates(eligible, query);
  if (resolvedEligible.action) return resolvedEligible;

  const lockedOnly = actions.filter(entry => !checkActionActivation(entry, query).unlocked);
  if (lockedOnly.length > 0) {
    const resolvedLocked = matchActionDefCandidates(lockedOnly, query);
    if (resolvedLocked.action) {
      const activation = checkActionActivation(resolvedLocked.action, query);
      if (!activation.unlocked) {
        return {
          locked: true,
          unmetActivation: activation.unmetActivation,
          gapReason: activation.gapReason,
        };
      }
    }
  }

  return resolvedEligible;
}

export function resolveRecordedAction(
  record: Project['timeline'][number],
  build: Build | undefined,
  actions?: readonly CharacterActionEntry[],
): ActionDefResolution {
  if (record.kind !== 'action' || !actions?.length) return {};
  return resolveCharacterActionDef(actions, {
    actionId: record.actionId,
    skillId: record.skillId,
    kind: inferActionKind({
      actionKind: record.actionKind,
      actionVariant: record.actionVariant,
      talentCategory: build?.character.talents.find(talent => talent.id === record.skillId)?.category,
    }),
    variant: record.actionVariant,
    ascension: build?.ascension,
    constellation: build?.constellation,
  });
}

export function particleCooldownKey(actorId: string, skillId: string | undefined, source: 'direct' | 'tick', index: number): string {
  return JSON.stringify([actorId, skillId, source, index]);
}

export function takeParticleTrigger(ready: Map<string, number>, key: string, spawnMs: number, icdMs?: number | null): boolean {
  if (icdMs === null) return false;
  if (icdMs === undefined || icdMs === 0) return true;
  if (spawnMs < (ready.get(key) ?? 0)) return false;
  ready.set(key, spawnMs + icdMs);
  return true;
}

/**
 * Resolve an action particle declaration while distinguishing omitted `probability` (default 1.0)
 * from explicit `probability: null` (unmeasured -> emits a gap and never credits energy).
 */
export function resolveActionParticleDeclaration(particle: ActionParticleDeclaration): ResolvedActionParticle {
  const missing: string[] = [];
  const hasDistribution = Boolean(particle.distribution?.length);
  if (!hasDistribution && (particle.countMin === null || particle.countMax === null)) missing.push('数量');
  if ((particle.sourceKind !== 'tick' && particle.spawnOffsetMs === null) || particle.travelMs === null) missing.push('生成或飞行时长');
  if (particle.probability === null) missing.push('产球概率');
  if (particle.icdMs === null) missing.push('产球内置冷却');
  if (missing.length > 0) {
    return {
      ok: false,
      missingFields: missing,
      reason: `产球声明（${particle.element}）缺少已测定的${missing.join('、')}（null），暂未自动调度`,
    };
  }
  const probability = particle.probability ?? 1;
  let countMin: number;
  let countMax: number;
  let expectedCount: number;
  if (hasDistribution) {
    const entries = particle.distribution!;
    const distMin = Math.min(...entries.map(entry => entry.count));
    const distMax = Math.max(...entries.map(entry => entry.count));
    countMin = particle.countMin ?? distMin;
    countMax = particle.countMax ?? distMax;
    const weighted = entries.reduce((sum, entry) => sum + entry.count * entry.probability, 0);
    expectedCount = weighted * probability;
  } else {
    countMin = particle.countMin!;
    countMax = particle.countMax!;
    expectedCount = ((countMin + countMax) / 2) * probability;
  }
  return {
    ok: true,
    countMin,
    countMax,
    expectedCount,
    spawnOffsetMs: particle.spawnOffsetMs ?? 0,
    travelMs: particle.travelMs!,
    probability,
  };
}

// ---------------------------------------------------------------------------
// Character action bundle compilation
// ---------------------------------------------------------------------------

type CompiledCharacterActions = { ok: true; actions: CharacterActionsDefinition; character: StructuredCharacterDefinition;
  bundle?: CalculationBundle; program?: CompiledCalculation; diagnostics: CalculationDiagnostic[] } | { ok: false; diagnostics: CalculationDiagnostic[] };

const compiledActionsRefCache = new WeakMap<object, WeakMap<object, CompiledCharacterActions>>();
const compiledActionsJsonCache = new Map<string, CompiledCharacterActions>();
const compiledActionsJsonCacheLimit = 32;

function isPlainCacheable(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (!isPlainCacheable(value[i])) return false;
    return true;
  }
  for (const key of Object.keys(value)) {
    const prop = (value as Record<string, unknown>)[key];
    if (prop !== undefined && !isPlainCacheable(prop)) return false;
  }
  return true;
}

/** All dependencies come from these two supplied snapshots. An action file cannot replace its character. */
export function compileCharacterActions(input: unknown, characterInput: unknown, dependenciesInput?: unknown): CompiledCharacterActions {
  const canRefCache = dependenciesInput === undefined
    && input !== null && typeof input === 'object'
    && characterInput !== null && typeof characterInput === 'object';
  if (canRefCache) {
    const byChar = compiledActionsRefCache.get(input as object);
    const hit = byChar?.get(characterInput as object);
    if (hit) return hit;
  }
  const cacheKey = isPlainCacheable(input) && isPlainCacheable(characterInput)
    && (dependenciesInput === undefined || isPlainCacheable(dependenciesInput))
    ? JSON.stringify([input, characterInput, dependenciesInput ?? null])
    : null;
  if (cacheKey !== null) {
    const hit = compiledActionsJsonCache.get(cacheKey);
    if (hit) {
      compiledActionsJsonCache.delete(cacheKey);
      compiledActionsJsonCache.set(cacheKey, hit);
      if (canRefCache) {
        let byChar = compiledActionsRefCache.get(input as object);
        if (!byChar) {
          byChar = new WeakMap();
          compiledActionsRefCache.set(input as object, byChar);
        }
        byChar.set(characterInput as object, hit);
      }
      return hit;
    }
  }
  const diagnostics = [...inspectCalculationStructure(input), ...dependenciesInput === undefined ? [] : inspectCalculationStructure(dependenciesInput, calculationLibraryValueLimit)];
  if (diagnostics.length) return { ok: false, diagnostics };
  const parsed = characterActionsDefinitionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, diagnostics: parsed.error.issues.map(issue => ({ code: 'invalid-range', severity: 'error',
    jsonPointer: calculationJsonPointer(issue.path), message: issue.message, affectedOutputIds: [] })) };
  const checked = compileStructuredCharacter(characterInput);
  if (!checked.ok) return checked;
  const actions = parsed.data, character = checked.character;
  const report = (code: CalculationDiagnostic['code'], jsonPointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer, message, affectedOutputIds: [] });
  if (definitionKey(actions.character) !== definitionKey(character)) report('stale-reference', '/character', '动作文件与所选角色的命名空间、身份或修订不匹配。');
  let bundle: CalculationBundle | undefined;
  let program: CompiledCalculation | undefined;
  if (actions.calculation) {
    const dependencies = dependenciesInput === undefined ? null : calculationBundleSchema.safeParse(dependenciesInput);
    if (dependencies && !dependencies.success) {
      return {
        ok: false,
        diagnostics: dependencies.error.issues.map(issue => ({
          code: 'invalid-range',
          severity: 'error',
          jsonPointer: '/dependencies' + calculationJsonPointer(issue.path),
          message: issue.message,
          affectedOutputIds: [],
        })),
      };
    }
    let merged: CalculationBundle = structuredClone(character.calculation.bundle);
    for (const additions of [actions.calculation.bundle, ...dependencies?.success ? [dependencies.data] : []]) {
      merged.damageFamilies = [...new Set([...merged.damageFamilies ?? [], ...additions.damageFamilies ?? []])];
      for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) (merged[key] as unknown[]).push(...additions[key]);
    }
    const sourceIds = [...new Set([...actions.sources, ...actions.actions.flatMap(action => action.sources), ...actions.gaps.flatMap(gap => gap.sources)])];
    const closure = collectCalculationRoots(deduplicateCalculationBundle(merged), { roots: [actions.calculation.stateMachine], sourceIds, families: [] });
    if (!closure.ok) return { ok: false, diagnostics: [...diagnostics, ...closure.diagnostics] };
    merged = structuredClone(character.calculation.bundle);
    merged.damageFamilies = [...new Set([...merged.damageFamilies ?? [], ...closure.bundle.damageFamilies ?? []])];
    for (const key of ['sources', 'formulas', 'tables', 'attributes', 'effects', 'aggregates', 'stateMachines'] as const) (merged[key] as unknown[]).push(...closure.bundle[key]);
    merged = deduplicateCalculationBundle(merged);
    const compiled = compileStructuredCharacter({ ...character, calculation: { ...character.calculation, bundle: merged } });
    if (!compiled.ok) return { ok: false, diagnostics: [...diagnostics, ...compiled.diagnostics] };
    const data = compiledData(compiled.program)!, machine = data.stateMachines.get(definitionKey(actions.calculation.stateMachine));
    if (!machine) report('missing-dependency', '/calculation/stateMachine', '动作文件缺少状态机的精确版本。');
    if (machine) for (const selector of machine.transitions.map(rule => rule.selector)) {
      if (selector.actionIds?.some(id => !actions.actions.some(action => action.id === id))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了未声明的动作。');
      if (selector.skillIds?.some(id => !character.talents.some(talent => talent.id === id))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了不存在的技能。');
      if (selector.hitIds?.some(id => !character.talents.some(talent => talent.hits.some(hit => hit.id === id)))) report('stale-reference', '/calculation/stateMachine', '状态规则引用了不存在的命中。');
    }
    bundle = merged;
    program = compiled.program;
  }
  for (const [index, action] of actions.actions.entries()) {
    if (action.skillId !== null && !character.talents.some(talent => talent.id === action.skillId)) report('stale-reference', `/actions/${index}/skillId`, '动作引用的技能不存在。');
    for (const [hitIndex, reference] of action.hits.entries()) {
      const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === reference.hitId));
      if (!exists) report('stale-reference', `/actions/${index}/hits/${hitIndex}`, '动作引用的命中已失效。');
    }
    if (action.summonCadence?.hitId) {
      const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === action.summonCadence!.hitId));
      if (!exists) report('stale-reference', `/actions/${index}/summonCadence/hitId`, '动作召唤节拍引用的命中已失效。');
    }
    for (const [cadenceIndex, cadence] of (action.summonCadences ?? []).entries()) {
      if (cadence.hitId) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === cadence.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/summonCadences/${cadenceIndex}/hitId`, '动作召唤节拍引用的命中已失效。');
      }
    }
    if (action.channel) {
      if (!character.talents.some(talent => talent.hits.some(hit => hit.id === action.channel!.tickHitId))) {
        report('stale-reference', `/actions/${index}/channel/tickHitId`, '持续引导动作引用的循环命中已失效。');
      }
      if (action.channel.finishHitId && !character.talents.some(talent => talent.hits.some(hit => hit.id === action.channel!.finishHitId))) {
        report('stale-reference', `/actions/${index}/channel/finishHitId`, '持续引导动作引用的收尾命中已失效。');
      }
    }
    for (const [variantKey, variant] of Object.entries(action.variants ?? {})) {
      if (variant.channel) {
        if (!character.talents.some(talent => talent.hits.some(hit => hit.id === variant.channel!.tickHitId))) {
          report('stale-reference', `/actions/${index}/variants/${variantKey}/channel/tickHitId`, '动作变体持续引导引用的循环命中已失效。');
        }
        if (variant.channel.finishHitId && !character.talents.some(talent => talent.hits.some(hit => hit.id === variant.channel!.finishHitId))) {
          report('stale-reference', `/actions/${index}/variants/${variantKey}/channel/finishHitId`, '动作变体持续引导引用的收尾命中已失效。');
        }
      }
      for (const [hitIndex, reference] of (variant.hits ?? []).entries()) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === reference.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/hits/${hitIndex}`, '动作变体引用的命中已失效。');
      }
      if (variant.summonCadence?.hitId) {
        const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === variant.summonCadence!.hitId));
        if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/summonCadence/hitId`, '动作变体召唤节拍引用的命中已失效。');
      }
      for (const [cadenceIndex, cadence] of (variant.summonCadences ?? []).entries()) {
        if (cadence.hitId) {
          const exists = character.talents.some(talent => talent.hits.some(hit => hit.id === cadence.hitId));
          if (!exists) report('stale-reference', `/actions/${index}/variants/${variantKey}/summonCadences/${cadenceIndex}/hitId`, '动作变体召唤节拍引用的命中已失效。');
        }
      }
    }
  }
  const outcome: CompiledCharacterActions = diagnostics.length
    ? { ok: false, diagnostics }
    : {
        ok: true,
        actions,
        character,
        ...(bundle ? { bundle } : {}),
        ...(program ? { program } : {}),
        diagnostics,
      };
  if (outcome.ok) {
    if (cacheKey !== null) {
      compiledActionsJsonCache.set(cacheKey, outcome);
      if (compiledActionsJsonCache.size > compiledActionsJsonCacheLimit) {
        const oldest = compiledActionsJsonCache.keys().next().value;
        if (oldest !== undefined) compiledActionsJsonCache.delete(oldest);
      }
    }
    if (canRefCache) {
      let byChar = compiledActionsRefCache.get(input as object);
      if (!byChar) {
        byChar = new WeakMap();
        compiledActionsRefCache.set(input as object, byChar);
      }
      byChar.set(characterInput as object, outcome);
    }
  }
  return outcome;
}
