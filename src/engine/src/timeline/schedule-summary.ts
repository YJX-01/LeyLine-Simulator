import {
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  type ActionDelayKey,
  type ActionKind,
  type ActionSummonCadence,
  type CancelActionKind,
  type Project,
  type ProjectTimingSettings,
  type ScheduledActionSummary,
  type ScheduledParticleEvent,
  type TimelineScheduleReport,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveActionParticleDeclaration,
  resolveRecordedAction,
  type ActionDefResolution,
  type CharacterActionEntry,
} from '../calculation/project/actions';
import { resolveActionTiming, resolveFallbackHits } from './timing';

// ---------------------------------------------------------------------------
// Shared action resolution & timing helpers
// ---------------------------------------------------------------------------

const TIMELINE_MAX_MS = 3600000;

const DELAY_KEYS: Partial<Record<ActionKind, ActionDelayKey>> = {
  swap: 'swap',
  skill: 'skill',
  burst: 'burst',
  normal: 'attack',
  charged: 'charge',
  aim: 'aim',
  dash: 'dash',
  jump: 'jump',
};

export type TimelineRecord = Project['timeline'][number];
type ActorEntry = Project['candidate']['actors'][number];

export interface SummarizeScheduleOptions {
  /** Optional timing settings override; defaults to project.timing or DEFAULT_PROJECT_TIMING. */
  timing?: ProjectTimingSettings;
  /** Optional per-action next-cancel-kind override for sequential quick-input timing queries. */
  nextKindOverrides?: ReadonlyMap<string, CancelActionKind>;
}

export interface ResolvedActionItem {
  record: TimelineRecord;
  actor?: ActorEntry;
  build?: ActorEntry['build'];
  resolution: ActionDefResolution;
  actionDef?: CharacterActionEntry;
  kind: ActionKind;
  actionId?: string;
  skillId?: string;
  startMs: number;
}

export const clampMs = (ms: number): number =>
  Number.isFinite(ms) ? Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms))) : 0;

export const byTimelineOrder = (a: TimelineRecord, b: TimelineRecord): number =>
  a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id);

export const modeKey = (actorId: string, mode: string): string => JSON.stringify([actorId, mode]);

const toCancelKind = (kind: ActionKind): CancelActionKind | undefined =>
  kind === 'other' ? undefined : kind;

function resolveEffectiveTiming(project: Project, override?: ProjectTimingSettings): ProjectTimingSettings {
  const timing = override ?? project.timing ?? DEFAULT_PROJECT_TIMING;
  return {
    ...timing,
    delaysMs: timing.mode === 'optimal' ? { ...OPTIMAL_ACTION_DELAYS_MS } : { ...timing.delaysMs },
  };
}

export function resolveActionItem(
  record: TimelineRecord,
  actorsById: ReadonlyMap<string, ActorEntry>,
  actionStatesByActor: ReadonlyMap<string, readonly CharacterActionEntry[]>,
): ResolvedActionItem {
  const actor = actorsById.get(record.actor);
  const build = actor?.build;
  const talent = build?.character.talents.find(t => t.id === record.skillId);
  const resolution = resolveRecordedAction(record, build, actionStatesByActor.get(record.actor));
  const actionDef = resolution.action;
  const kind = inferActionKind({
    actionKind: record.actionKind,
    actionVariant: record.actionVariant,
    fieldSwitch: Boolean(record.fieldSwitch),
    talentCategory: talent?.category,
    actionDefKind: actionDef?.kind,
  });
  return {
    record,
    actor,
    build,
    resolution,
    actionDef,
    kind,
    actionId: record.actionId ?? actionDef?.id,
    skillId: record.skillId ?? actionDef?.skillId ?? talent?.id,
    startMs: clampMs(record.timeMs),
  };
}

export function resolveModeVariant(item: ResolvedActionItem, activeModes: Set<string>) {
  let variant = item.resolution.variantKey ?? item.record.actionVariant;
  const modeVariant = item.actionDef?.summonModeVariant;
  if (modeVariant && !item.resolution.locked) {
    const key = modeKey(item.record.actor, modeVariant.mode);
    if (variant === modeVariant.variant) activeModes.add(key);
    if (activeModes.has(key)) variant = modeVariant.variant;
  }
  return { variant, spec: mergeActionVariantSpec(item.actionDef, variant) };
}

export function pushGap(
  gaps: TimelineTimingGap[],
  item: ResolvedActionItem,
  area: NonNullable<TimelineTimingGap['area']>,
  reason: string,
): void {
  gaps.push({
    actorId: item.record.actor,
    actionRecordId: item.record.id,
    skillId: item.skillId,
    actionId: item.actionId,
    kind: item.kind,
    area,
    reason,
  });
}

export function missingSummonFields(cadence: ActionSummonCadence, overrideSpawnOffset?: number | null): string[] {
  const missing: string[] = [];
  if ((overrideSpawnOffset ?? cadence.spawnOffsetMs) === null) missing.push('spawnOffsetMs');
  if (cadence.firstTickOffsetMs === null) missing.push('firstTickOffsetMs');
  if (cadence.durationMs === null) missing.push('durationMs');
  return missing;
}

// ---------------------------------------------------------------------------
// Read-only schedule summarizer & transition delay
// ---------------------------------------------------------------------------

/**
 * Compute transition delay in ms between consecutive actions.
 * - `optimal` mode: always 0.
 * - Explicit `swap` actions carry swap delay as their own duration (no double-counting).
 * - Implicit actor transitions apply `delaysMs.swap`.
 * - Same-actor `N->N` and `N->C` transitions are exempt when `inputBufferExemptions !== false`.
 */
export function computeTransitionDelayMs(params: {
  timing: ProjectTimingSettings;
  prevActorId?: string;
  prevKind?: ActionKind;
  nextActorId: string;
  nextKind: ActionKind;
}): number {
  const { timing, prevActorId, prevKind, nextActorId, nextKind } = params;
  if (timing.mode === 'optimal' || !prevActorId || nextKind === 'swap' || prevKind === 'swap') return 0;
  if (prevActorId !== nextActorId) return Math.max(0, Math.round(timing.delaysMs.swap));
  if (timing.inputBufferExemptions !== false && prevKind === 'normal' && (nextKind === 'normal' || nextKind === 'charged')) return 0;
  const key = DELAY_KEYS[nextKind];
  return key ? Math.max(0, Math.round(timing.delaysMs[key])) : 0;
}

function collectActionSummaryGaps(params: {
  gaps: TimelineTimingGap[];
  item: ResolvedActionItem;
  variant: string | undefined;
  spec: ReturnType<typeof resolveModeVariant>['spec'];
  resolved: { timingSource: TimingSource; gapReason?: string };
}): void {
  const { gaps, item, variant, spec, resolved } = params;
  if (spec.behavior && Object.hasOwn(spec.behavior, 'cooldownStartOffsetMs') && spec.behavior.cooldownStartOffsetMs === null) {
    pushGap(gaps, item, 'resource', '冷却起算偏移未测定（null），当前按施放起点起算冷却');
  }
  if (item.kind === 'burst' && spec.behavior && Object.hasOwn(spec.behavior, 'energyDrainOffsetMs') && spec.behavior.energyDrainOffsetMs === null) {
    pushGap(gaps, item, 'resource', '爆发耗能偏移未测定（null），当前按施放起点检查能量');
  }
  if (resolved.timingSource === 'estimated' && resolved.gapReason) {
    pushGap(gaps, item, 'timing', resolved.gapReason);
  }
  if (item.resolution.locked || item.resolution.ambiguous) {
    pushGap(gaps, item, 'hit-selection', item.resolution.gapReason ?? '动作含义存在歧义，已保留动作供手动指定');
  } else if (!item.actionDef && item.kind !== 'swap') {
    const fallback = resolveFallbackHits(item.actor, item.skillId, item.kind, variant);
    if (fallback.gapReason) pushGap(gaps, item, 'hit-selection', fallback.gapReason);
  }
  for (const cadence of spec.summonCadences) {
    const missing = missingSummonFields(cadence, spec.behavior?.summonSpawnOffsetMs);
    if (missing.length) {
      pushGap(gaps, item, 'summon', `召唤物节拍 ${cadence.id} 缺少已测定字段（${missing.join('、')}），暂未展开节拍命中`);
    }
  }
  for (const particle of spec.particles) {
    const res = resolveActionParticleDeclaration(particle);
    if (!res.ok) pushGap(gaps, item, 'particle', res.reason);
  }
  if (spec.applications.length) {
    const hasNull = spec.applications.some(app => app.offsetMs === null || app.units === null);
    pushGap(
      gaps,
      item,
      'application',
      hasNull
        ? '动作包含元素附着声明（部分偏移或元素量未测定 null），当前阶段仅存储并在 P3 附着引擎中推导'
        : '动作包含元素附着声明，当前阶段仅存储并在 P3 附着与 ICD 引擎中推导',
    );
  }
}

/**
 * Pure read-only timeline action schedule summarizer.
 * Never mutates `project` or `project.timeline`.
 */
export function summarizeTimelineSchedule(
  project: Project,
  options: SummarizeScheduleOptions = {},
): TimelineScheduleReport {
  const effectiveTiming = resolveEffectiveTiming(project, options.timing);
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));
  const items = project.timeline
    .filter(record => (record.kind === 'action' || Boolean(record.fieldSwitch)) && record.provenance !== 'derived')
    .sort(byTimelineOrder)
    .map(record => resolveActionItem(record, actorsById, actionStatesByActor));

  const actions: ScheduledActionSummary[] = [];
  const gaps: TimelineTimingGap[] = [];
  const activeModes = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const next = items[i + 1];
    const overrideNextKind = options.nextKindOverrides?.get(item.record.id);
    const { variant, spec } = resolveModeVariant(item, activeModes);

    const swapMs = effectiveTiming.mode === 'optimal' ? 0 : effectiveTiming.delaysMs.swap;
    const baseResolved = item.kind === 'swap' && item.record.durationOverrideMs === undefined
      ? { durationMs: swapMs, cancelMs: swapMs, timingSource: 'measured' as TimingSource, gapReason: undefined }
      : resolveActionTiming({
          weaponType: item.build?.character.identity.weaponType,
          kind: item.kind,
          variant,
          actionDef: item.actionDef,
          durationOverrideMs: item.record.durationOverrideMs,
          holdDurationMs: item.record.holdDurationMs,
        });

    const gapToNextMs = next ? Math.max(0, next.startMs - item.startMs) : Infinity;
    const isWithinCancelWindow = Boolean(overrideNextKind) || (Boolean(next) && gapToNextMs <= baseResolved.durationMs);
    const nextCancelKind = overrideNextKind
      ?? (isWithinCancelWindow && next
        ? (next.record.actor !== item.record.actor ? 'swap' : toCancelKind(next.kind))
        : undefined);

    const resolved = nextCancelKind
      ? (item.kind === 'swap' && item.record.durationOverrideMs === undefined
          ? baseResolved
          : resolveActionTiming({
              weaponType: item.build?.character.identity.weaponType,
              kind: item.kind,
              variant,
              nextKind: nextCancelKind,
              actionDef: item.actionDef,
              durationOverrideMs: item.record.durationOverrideMs,
              holdDurationMs: item.record.holdDurationMs,
            }))
      : baseResolved;

    const effectiveWindupMs = !next || Boolean(overrideNextKind) || item.record.durationOverrideMs !== undefined || item.kind === 'swap'
      ? resolved.cancelMs
      : gapToNextMs > resolved.durationMs
        ? resolved.durationMs
        : Math.min(resolved.durationMs, Math.max(resolved.cancelMs, gapToNextMs));

    collectActionSummaryGaps({ gaps, item, variant, spec, resolved });

    const toggle = spec.behavior?.toggleSummonModeAfterLastHit;
    if (toggle && !item.resolution.locked && spec.hits.length) {
      const key = modeKey(item.record.actor, toggle.mode);
      if (!activeModes.delete(key)) activeModes.add(key);
    }

    actions.push({
      actionRecordId: item.record.id,
      actorId: item.record.actor,
      kind: item.kind,
      ...(variant ? { variant } : {}),
      startMs: item.startMs,
      endMs: clampMs(item.startMs + resolved.durationMs),
      cancelReadyMs: clampMs(item.startMs + resolved.cancelMs),
      windupMs: effectiveWindupMs,
      hitlagMs: 0,
      attackSpeed: 1,
      timingSource: resolved.timingSource,
      warnings: [],
    });
  }

  const particles: ScheduledParticleEvent[] = project.timeline
    .filter(record => Boolean(record.derivedParticle))
    .sort(byTimelineOrder)
    .map(record => ({
      actionRecordId: record.derivedFrom?.actionRecordId ?? record.sourceEventIds?.[0] ?? record.id,
      actorId: record.actor,
      element: record.derivedParticle!.element,
      countMin: record.derivedParticle!.countMin,
      countMax: record.derivedParticle!.countMax,
      expectedCount: record.derivedParticle!.expectedCount,
      spawnMs: record.derivedParticle!.spawnMs,
      arriveMs: clampMs(record.timeMs),
      sourceKind: record.derivedParticle!.sourceKind,
    }));

  const derivedRecordIds = project.timeline
    .filter(record => record.provenance === 'derived' && record.kind === 'damage')
    .map(record => record.id);

  return { mode: effectiveTiming.mode, actions, gaps, particles, derivedRecordIds, latecomers: 0, conflicts: [] };
}
