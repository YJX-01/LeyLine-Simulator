import {
  type ActionKind,
  type Project,
  type ProjectTimingSettings,
  type ScheduledActionSummary,
  type ScheduledParticleEvent,
  type TimelineScheduleReport,
  type TimelineTimingGap,
  type TimingSource,
} from '@leyline/schema';
import { resolveActionParticleDeclaration } from '../calculation/project/action-resolution';
import { resolveFallbackHits } from './fallback-hits';
import { resolveActionTiming } from './generic-timing';
import {
  byTimelineOrder,
  clampMs,
  DELAY_KEYS,
  missingSummonFields,
  modeKey,
  pushGap,
  resolveActionItem,
  resolveEffectiveTiming,
  resolveModeVariant,
  toCancelKind,
  type ResolvedActionItem,
  type SummarizeScheduleOptions,
} from './scheduler-types';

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
