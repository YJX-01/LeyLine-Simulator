import type {
  ActionKind,
  AttackType,
  Build,
  CancelActionKind,
  HitlagDeclaration,
  Project,
  TimingSource,
} from '@leyline/schema';
import { mergeActionVariantSpec, type CharacterActionEntry } from '../calculation/project/actions';

// ---------------------------------------------------------------------------
// Generic reference timing table & action timing resolution
// ---------------------------------------------------------------------------

type WeaponTimingCategory = 'sword' | 'claymore' | 'polearm' | 'bow' | 'catalyst';

interface GenericTimingEntry {
  readonly animMs: number;
  readonly cancelMs: number;
  readonly hitOffsetMs: number | null;
}

interface WeaponGenericTimingProfile {
  readonly normal: readonly GenericTimingEntry[];
  readonly charged: GenericTimingEntry;
  readonly plunge: GenericTimingEntry;
  readonly aim: GenericTimingEntry;
  readonly skill: GenericTimingEntry;
  readonly skillHold: GenericTimingEntry;
  readonly burst: GenericTimingEntry;
  readonly specialBurst: GenericTimingEntry;
}

/**
 * Public, transparent fallback timing table keyed by weapon type and action kind.
 * Used only when a character lacks measured `character-actions` frame data;
 * every fallback usage is tagged `timingSource: 'estimated'` with an explicit gap reason.
 */
const GENERIC_REFERENCE_TIMING_TABLE: Readonly<Record<WeaponTimingCategory, WeaponGenericTimingProfile>> = Object.freeze({
  sword: {
    normal: [
      { animMs: 380, cancelMs: 260, hitOffsetMs: 180 },
      { animMs: 400, cancelMs: 280, hitOffsetMs: 190 },
      { animMs: 450, cancelMs: 330, hitOffsetMs: 230 },
      { animMs: 480, cancelMs: 360, hitOffsetMs: 250 },
      { animMs: 560, cancelMs: 430, hitOffsetMs: 300 },
    ],
    charged: { animMs: 650, cancelMs: 540, hitOffsetMs: 340 },
    plunge: { animMs: 760, cancelMs: 620, hitOffsetMs: 440 },
    aim: { animMs: 650, cancelMs: 540, hitOffsetMs: 340 },
    skill: { animMs: 600, cancelMs: 460, hitOffsetMs: 280 },
    skillHold: { animMs: 950, cancelMs: 800, hitOffsetMs: 520 },
    burst: { animMs: 1500, cancelMs: 1350, hitOffsetMs: 900 },
    specialBurst: { animMs: 1200, cancelMs: 1050, hitOffsetMs: 700 },
  },
  claymore: {
    normal: [
      { animMs: 580, cancelMs: 430, hitOffsetMs: 300 },
      { animMs: 620, cancelMs: 470, hitOffsetMs: 330 },
      { animMs: 680, cancelMs: 530, hitOffsetMs: 380 },
      { animMs: 780, cancelMs: 620, hitOffsetMs: 440 },
    ],
    charged: { animMs: 850, cancelMs: 720, hitOffsetMs: 480 },
    plunge: { animMs: 820, cancelMs: 680, hitOffsetMs: 480 },
    aim: { animMs: 850, cancelMs: 720, hitOffsetMs: 480 },
    skill: { animMs: 650, cancelMs: 510, hitOffsetMs: 320 },
    skillHold: { animMs: 1000, cancelMs: 860, hitOffsetMs: 560 },
    burst: { animMs: 1550, cancelMs: 1400, hitOffsetMs: 950 },
    specialBurst: { animMs: 1250, cancelMs: 1100, hitOffsetMs: 750 },
  },
  polearm: {
    normal: [
      { animMs: 350, cancelMs: 230, hitOffsetMs: 160 },
      { animMs: 370, cancelMs: 250, hitOffsetMs: 180 },
      { animMs: 420, cancelMs: 300, hitOffsetMs: 210 },
      { animMs: 460, cancelMs: 340, hitOffsetMs: 240 },
      { animMs: 540, cancelMs: 410, hitOffsetMs: 290 },
    ],
    charged: { animMs: 680, cancelMs: 550, hitOffsetMs: 360 },
    plunge: { animMs: 740, cancelMs: 600, hitOffsetMs: 430 },
    aim: { animMs: 680, cancelMs: 550, hitOffsetMs: 360 },
    skill: { animMs: 580, cancelMs: 440, hitOffsetMs: 270 },
    skillHold: { animMs: 920, cancelMs: 780, hitOffsetMs: 500 },
    burst: { animMs: 1500, cancelMs: 1350, hitOffsetMs: 880 },
    specialBurst: { animMs: 1200, cancelMs: 1050, hitOffsetMs: 680 },
  },
  bow: {
    normal: [
      { animMs: 360, cancelMs: 240, hitOffsetMs: 170 },
      { animMs: 380, cancelMs: 260, hitOffsetMs: 185 },
      { animMs: 430, cancelMs: 310, hitOffsetMs: 220 },
      { animMs: 470, cancelMs: 350, hitOffsetMs: 250 },
      { animMs: 520, cancelMs: 390, hitOffsetMs: 280 },
    ],
    charged: { animMs: 1150, cancelMs: 1020, hitOffsetMs: 880 },
    plunge: { animMs: 740, cancelMs: 600, hitOffsetMs: 430 },
    aim: { animMs: 1150, cancelMs: 1020, hitOffsetMs: 880 },
    skill: { animMs: 580, cancelMs: 450, hitOffsetMs: 270 },
    skillHold: { animMs: 950, cancelMs: 800, hitOffsetMs: 520 },
    burst: { animMs: 1500, cancelMs: 1350, hitOffsetMs: 900 },
    specialBurst: { animMs: 1200, cancelMs: 1050, hitOffsetMs: 700 },
  },
  catalyst: {
    normal: [
      { animMs: 420, cancelMs: 290, hitOffsetMs: 210 },
      { animMs: 450, cancelMs: 320, hitOffsetMs: 230 },
      { animMs: 500, cancelMs: 370, hitOffsetMs: 270 },
      { animMs: 560, cancelMs: 430, hitOffsetMs: 310 },
    ],
    charged: { animMs: 780, cancelMs: 650, hitOffsetMs: 460 },
    plunge: { animMs: 760, cancelMs: 620, hitOffsetMs: 440 },
    aim: { animMs: 780, cancelMs: 650, hitOffsetMs: 460 },
    skill: { animMs: 600, cancelMs: 460, hitOffsetMs: 280 },
    skillHold: { animMs: 950, cancelMs: 800, hitOffsetMs: 520 },
    burst: { animMs: 1500, cancelMs: 1350, hitOffsetMs: 900 },
    specialBurst: { animMs: 1200, cancelMs: 1050, hitOffsetMs: 700 },
  },
});

export const DEFAULT_SWAP_DURATION_MS = 100;

const GENERIC_UTILITY_TIMING_MS: Readonly<Record<'dash' | 'jump' | 'walk' | 'swap' | 'other', GenericTimingEntry>> = Object.freeze({
  dash: { animMs: 320, cancelMs: 320, hitOffsetMs: null },
  jump: { animMs: 380, cancelMs: 380, hitOffsetMs: null },
  walk: { animMs: 100, cancelMs: 100, hitOffsetMs: null },
  swap: { animMs: DEFAULT_SWAP_DURATION_MS, cancelMs: DEFAULT_SWAP_DURATION_MS, hitOffsetMs: null },
  other: { animMs: 500, cancelMs: 400, hitOffsetMs: 250 },
});

export function framesToMs(frames: number, fps = 60): number {
  const safeFps = Number.isFinite(fps) && fps >= 1 ? fps : 60;
  return Math.max(0, Math.round(frames * 1000 / safeFps));
}

function normalizeWeaponTimingCategory(weaponType?: string): WeaponTimingCategory {
  if (!weaponType) return 'sword';
  const normalized = weaponType.trim().toLowerCase();
  if (normalized === 'claymore' || normalized === 'weapon_claymore') return 'claymore';
  if (normalized === 'polearm' || normalized === 'pole' || normalized === 'weapon_pole') return 'polearm';
  if (normalized === 'bow' || normalized === 'weapon_bow') return 'bow';
  if (normalized === 'catalyst' || normalized === 'weapon_catalyst') return 'catalyst';
  return 'sword';
}

interface ResolvedGenericTiming {
  durationMs: number;
  cancelAfterMs: number;
  hitOffsetMs: number | null;
  timingSource: 'estimated';
  weaponCategory: WeaponTimingCategory;
  gapReason: string;
}

export function resolveGenericActionTiming(
  weaponType: string | undefined,
  kind: ActionKind,
  variant?: string,
): ResolvedGenericTiming {
  const weaponCategory = normalizeWeaponTimingCategory(weaponType);
  const profile = GENERIC_REFERENCE_TIMING_TABLE[weaponCategory];
  let entry: GenericTimingEntry;
  if (kind === 'dash' || kind === 'jump' || kind === 'walk' || kind === 'swap' || kind === 'other') {
    entry = GENERIC_UTILITY_TIMING_MS[kind];
  } else if (kind === 'normal') {
    const match = variant?.match(/^[an](\d+)$/i);
    const stepIndex = match ? Math.max(0, Math.min(profile.normal.length - 1, Number(match[1]) - 1)) : 0;
    entry = profile.normal[stepIndex] ?? profile.normal[0];
  } else if (kind === 'charged') {
    entry = profile.charged;
  } else if (kind === 'aim') {
    entry = profile.aim;
  } else if (kind === 'plunge') {
    entry = profile.plunge;
  } else if (kind === 'skill') {
    const lowerVariant = variant?.toLowerCase();
    entry = lowerVariant === 'hold' || lowerVariant === 'hold-1' || lowerVariant === 'hold-2' || lowerVariant === 'special-skill'
      ? profile.skillHold
      : profile.skill;
  } else {
    entry = variant === 'special-burst' ? profile.specialBurst : profile.burst;
  }
  return {
    durationMs: entry.animMs,
    cancelAfterMs: entry.cancelMs,
    hitOffsetMs: entry.hitOffsetMs,
    timingSource: 'estimated',
    weaponCategory,
    gapReason: `缺少实测动作帧，已按 ${weaponCategory}/${kind}${variant ? `(${variant})` : ''} 通用帧表排布`,
  };
}

const FALLBACK_SUBHIT_SPACING_MS = 80;

/**
 * Compute a stable default hit offset (in ms) from the weapon's generic timing profile,
 * accounting for normal-attack combo step (1-based) and sequential sub-hit index (0-based).
 */
function resolveGenericHitOffsetMs(params: {
  weaponType?: string;
  kind: ActionKind;
  variant?: string;
  stepIndex?: number;
  subHitIndex?: number;
}): number {
  const effectiveVariant = params.kind === 'normal' && params.stepIndex !== undefined && params.stepIndex >= 1
    ? `a${Math.floor(params.stepIndex)}`
    : params.variant;
  const timing = resolveGenericActionTiming(params.weaponType, params.kind, effectiveVariant);
  const base = timing.hitOffsetMs ?? Math.round(timing.durationMs / 2);
  const subOffset = params.subHitIndex && params.subHitIndex > 0
    ? Math.floor(params.subHitIndex) * FALLBACK_SUBHIT_SPACING_MS
    : 0;
  return Math.max(0, base + subOffset);
}

export interface ResolvedActionTiming {
  durationMs: number;
  cancelMs: number;
  genericHitOffsetMs: number | null;
  timingSource: TimingSource;
  hitlag: HitlagDeclaration | null;
  fps: number;
  gapReason?: string;
}

/**
 * Resolve effective animation & cancel timing for an action given the following action kind.
 * Precedence: explicit durationOverrideMs > measured cancel matrix / measured anim > generic fallback.
 * Strictly never converts missing/null measured values to 0.
 */
export function resolveActionTiming(params: {
  weaponType?: string;
  kind: ActionKind;
  variant?: string;
  nextKind?: CancelActionKind;
  actionDef?: CharacterActionEntry;
  durationOverrideMs?: number;
  holdDurationMs?: number;
}): ResolvedActionTiming {
  const generic = resolveGenericActionTiming(params.weaponType, params.kind, params.variant);
  const spec = mergeActionVariantSpec(params.actionDef, params.variant);
  const fps = spec.frames?.fps ?? 60;
  const hitlag = spec.frames?.hitlag ?? null;

  if (params.durationOverrideMs !== undefined) {
    const safe = Math.max(0, Math.round(params.durationOverrideMs));
    return {
      durationMs: safe,
      cancelMs: safe,
      genericHitOffsetMs: generic.hitOffsetMs,
      timingSource: 'override',
      hitlag,
      fps,
    };
  }

  if (spec.channel) {
    const rawHold = params.holdDurationMs ?? spec.channel.defaultDurationMs;
    const minHold = spec.channel.minDurationMs ?? 0;
    const maxHold = spec.channel.maxDurationMs ?? 3600000;
    const holdMs = Math.max(minHold, Math.min(maxHold, Math.round(rawHold)));
    const windupMs = spec.channel.windupMs ?? 0;
    const recoveryMs = spec.channel.recoveryMs ?? 0;
    const durationMs = Math.max(0, windupMs + holdMs + recoveryMs);
    const cancelMs = Math.max(0, windupMs + holdMs);
    return {
      durationMs,
      cancelMs,
      genericHitOffsetMs: generic.hitOffsetMs,
      timingSource: 'measured',
      hitlag,
      fps,
    };
  }

  const measuredAnimMs = typeof spec.frames?.anim === 'number'
    ? framesToMs(spec.frames.anim, fps)
    : typeof spec.durationMs === 'number'
      ? spec.durationMs
      : null;

  const cancels = spec.frames?.cancels;
  const hasCancelMatrix = Boolean(cancels && Object.keys(cancels).length > 0);
  const hasExplicitCancelKey = Boolean(params.nextKind && cancels && Object.prototype.hasOwnProperty.call(cancels, params.nextKind));
  const cancelFrame = params.nextKind ? cancels?.[params.nextKind] : undefined;

  let measuredCancelMs: number | null;
  if (typeof cancelFrame === 'number') {
    measuredCancelMs = framesToMs(cancelFrame, fps);
  } else if (hasExplicitCancelKey && cancelFrame === null) {
    // Explicit null means unmeasured (never treat as 0 frames); fall back to measured anim if available, else generic.
    measuredCancelMs = measuredAnimMs;
  } else if (params.nextKind && hasCancelMatrix) {
    // Action defines frames.cancels but omits nextKind: must complete full animation instead of falling back to cancelAfterMs.
    measuredCancelMs = measuredAnimMs;
  } else if (typeof spec.cancelAfterMs === 'number') {
    // Legacy files without frames.cancels, or default display windup when nextKind is omitted.
    measuredCancelMs = spec.cancelAfterMs;
  } else {
    measuredCancelMs = measuredAnimMs;
  }

  if (measuredCancelMs !== null || measuredAnimMs !== null) {
    const durationMs = measuredAnimMs ?? measuredCancelMs!;
    const cancelMs = measuredCancelMs ?? durationMs;
    return {
      durationMs,
      cancelMs,
      genericHitOffsetMs: generic.hitOffsetMs,
      timingSource: 'measured',
      hitlag,
      fps,
    };
  }

  return {
    durationMs: generic.durationMs,
    cancelMs: generic.cancelAfterMs,
    genericHitOffsetMs: generic.hitOffsetMs,
    timingSource: 'estimated',
    hitlag,
    fps,
    gapReason: generic.gapReason,
  };
}

// ---------------------------------------------------------------------------
// Candidate & fallback hit resolution
// ---------------------------------------------------------------------------

type CharacterDef = Build['character'];
type CharacterTalent = CharacterDef['talents'][number];
type TalentHit = CharacterTalent['hits'][number];

interface FallbackHitResolution {
  hitIds: string[];
  gapReason?: string;
}

interface ActionCandidateHit {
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

function findTalentForAction(
  character: CharacterDef,
  skillId: string | undefined,
  kind: ActionKind,
): CharacterTalent | undefined {
  return (skillId ? character.talents.find(t => t.id === skillId) : undefined)
    ?? (kind === 'skill' ? character.talents.find(t => t.category === 'skill')
      : kind === 'burst' ? character.talents.find(t => t.category === 'burst')
        : (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim')
          ? character.talents.find(t => t.category === 'normal')
          : undefined);
}

function parseStepFromVariant(variant: string | undefined): number | undefined {
  if (!variant) return undefined;
  const match = variant.match(/^[an](\d+)$/i);
  return match ? Number(match[1]) : undefined;
}

function resolveFallbackHitsForBuild(
  build: Build | undefined,
  actorName: string | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  if (isUtilityKind(kind) || !build) return { hitIds: [] };
  const character = build.character;
  const talent = findTalentForAction(character, skillId, kind);
  if (!talent || talent.noIndependentDamage || !talent.hits.length) {
    return { hitIds: [] };
  }

  const calculable = preferUnlockedHits(talent.hits.filter(isCalculableHit), build.constellation);
  if (!calculable.length) return { hitIds: [] };

  let pool = calculable;
  if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') {
    const targetCategory: AttackType = kind === 'aim' ? 'charged' : kind;
    const byCategory = calculable.filter(hit => (hit.category ?? talent.category) === targetCategory);
    if (!byCategory.length) return { hitIds: [] };
    pool = byCategory;
  }

  const label = actorName ?? character.identity.name;
  const gapReason = `${label} 缺少该动作的帧表定义，已按确定性降级生成默认主命中`;

  if (kind === 'normal') {
    const step = parseStepFromVariant(variant);
    if (step !== undefined && step >= 1) {
      const chosen = pool[Math.min(step - 1, pool.length - 1)];
      return { hitIds: [chosen.id], gapReason };
    }
    return { hitIds: [pool[0].id], gapReason };
  }

  if (kind === 'aim' && character.identity.weaponType === 'bow') {
    const aimHit = pool.find(hit => hit.name.includes('瞄准射击') && !hit.name.includes('满蓄力'));
    if (aimHit) return { hitIds: [aimHit.id], gapReason };
  }

  const pinnedIds = character.metadata.calculator?.pinnedHits ?? [];
  for (const pinnedId of pinnedIds) {
    const hit = pool.find(candidate => candidate.id === pinnedId);
    if (hit) return { hitIds: [hit.id], gapReason };
  }

  return { hitIds: [pool[0].id], gapReason };
}

function candidateOffsetMs(
  weaponType: string | undefined,
  talent: CharacterTalent,
  hit: TalentHit,
  kind: ActionKind | undefined,
): number {
  const hitCategory = hit.category ?? talent.category;
  if (kind === 'aim') return resolveGenericHitOffsetMs({ weaponType, kind: 'aim' });
  if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'skill' || kind === 'burst') {
    return resolveGenericHitOffsetMs({ weaponType, kind });
  }
  return resolveGenericHitOffsetMs({ weaponType, kind: hitCategory });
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
 * Minimal deterministic fallback hit resolver when a character lacks measured `character-actions` definitions.
 * Priority: normal step index -> metadata.calculator.pinnedHits -> first calculable hit.
 */
export function resolveFallbackHits(
  actor: Project['candidate']['actors'][number] | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  return resolveFallbackHitsForBuild(actor?.build, actor?.name, skillId, kind, variant);
}
