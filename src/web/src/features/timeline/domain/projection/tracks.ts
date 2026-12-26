import {
  actorBurstCapacity,
  buildActorEnergySeries,
  createOnFieldResolver,
  estimateActionTiming,
  type OnFieldResolver,
  type ProjectedEnergyPoint,
} from '@leyline/engine';
import {
  elements,
  findBuildHit,
  type ActionKind,
  type Element,
  type EvaluationResult,
  type Project,
  type TimingSource,
} from '@leyline/schema';
import { damageFamilyLabel, formatRecordLabel, realElementLabel } from '../../../../shared/lib/workbench-labels';
import { formatActionVariantBadge } from '../../../../entities/project/timeline/timeline-actions';
import { clampTimeMs } from '../../../../entities/project/timeline/timeline-scale';
import { recordLayerOf, sortTimelineRecords, stripSeparatorDot } from '../../../../entities/project/timeline/layers';
import {
  mergeBuffInstances,
  projectGlobalBuffBars,
  type ProjectedBuffBar,
} from './buff-bars';
import { projectActorStates, type ProjectedStateItem } from './states';

export interface ProjectedEnergyItem {
  id: string;
  actorId: string;
  label: string;
  timeMs: number;
  sourceId?: string;
  sourceTimeMs?: number;
  element?: Element;
  isDerived?: boolean;
  hasTimeOverride?: boolean;
  order: number;
}

export type ActionSubRow = 0 | 1 | 2;

function actionSubRowOf(kind: ActionKind): ActionSubRow {
  if (kind === 'skill') return 1;
  if (kind === 'burst') return 2;
  return 0;
}

export interface ProjectedActionClip {
  id: string;
  kind: ActionKind;
  row: ActionSubRow;
  label: string;
  shortLabel: string;
  variantBadge: string;
  timeMs: number;
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  cooldownStartOffsetMs: number;
  timingSource: TimingSource;
  hasWarning: boolean;
  warningText: string;
  order: number;
}

export interface ProjectedDamageClip {
  id: string;
  label: string;
  shortLabel: string;
  timeMs: number;
  value: number | null;
  share: number;
  selectedInObjective: boolean;
  element: Element;
  isDerived?: boolean;
  hasTimeOverride?: boolean;
  timingSource?: TimingSource;
  snapshot?: boolean;
  snapshotSourceTimeMs?: number;
  snapshotSourceLabel?: string;
  order: number;
}

export type { ProjectedStateItem } from './states';

export interface ActorTimelineProjection {
  actorId: string;
  element: Element;
  maxEnergy: number;
  actions: ProjectedActionClip[];
  damages: ProjectedDamageClip[];
  energyItems: ProjectedEnergyItem[];
  energyCurve: ProjectedEnergyPoint[];
  energyWarnings: { timeMs: number; label: string }[];
  buffs: ProjectedBuffBar[];
  buffRowCount: number;
  states: ProjectedStateItem[];
  stateRowCount: number;
  onFieldSpans: { actorId: string; startMs: number; endMs: number; openEnded?: boolean }[];
}

export interface ProjectedEnemySegment {
  id: string;
  startMs: number;
  endMs: number;
  isBase: boolean;
  label: string;
  level: number;
  defRed: number;
  defIgn: number;
  resistances: { element: Element; label: string; pct: number }[];
  segmentId?: string;
}

export interface TimelineProjection {
  durationMs: number;
  activeSpanMs: number;
  totalDamage: number | null;
  knownSubtotal: number | undefined;
  dps: number | null;
  actionCount: number;
  damageCount: number;
  warningCount: number;
  auraItems: { id: string; actorId: string; element: Element; label: string; startMs: number; endMs: number }[];
  globalBuffs: ProjectedBuffBar[];
  globalBuffRowCount: number;
  enemySegments: ProjectedEnemySegment[];
  byActor: Map<string, ActorTimelineProjection>;
  actionEdgesMs: number[];
}

const ACTION_SHORT_LABELS: Record<ActionKind, string> = {
  normal: '普攻',
  charged: '重击',
  plunge: '下落',
  skill: '战技',
  burst: '爆发',
  dash: '闪避',
  jump: '跳跃',
  walk: '移动',
  swap: '切人',
  aim: '瞄准',
  other: '动作',
};

function buildOnFieldSpans(resolver: OnFieldResolver, durationMs: number): ActorTimelineProjection['onFieldSpans'] {
  const boundarySet = new Set<number>([0, durationMs]);
  for (const ms of resolver.boundaryTimesMs) {
    if (ms >= 0 && ms <= durationMs) boundarySet.add(ms);
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b);

  const spans: ActorTimelineProjection['onFieldSpans'] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startMs = boundaries[i];
    const endMs = boundaries[i + 1];
    if (endMs <= startMs) continue;

    const resolution = resolver.resolveAt(startMs);
    if (!resolution.actorId) continue;

    const openEnded = endMs === durationMs && resolution.source !== 'interval';
    const prev = spans[spans.length - 1];
    if (prev && prev.actorId === resolution.actorId && prev.endMs === startMs) {
      prev.endMs = endMs;
      if (openEnded) prev.openEnded = true;
      else delete prev.openEnded;
    } else {
      spans.push({ actorId: resolution.actorId, startMs, endMs, ...(openEnded ? { openEnded: true } : {}) });
    }
  }
  return spans;
}

function buildEnemySegments(project: Project, durationMs: number): ProjectedEnemySegment[] {
  const enemy = project.enemy;
  const level = enemy?.level ?? 100;
  const baseDefRed = Number(((enemy?.defenseReduction ?? 0) * 100).toPrecision(10));
  const baseDefIgn = Number(((enemy?.defenseIgnore ?? 0) * 100).toPrecision(10));
  const buildResistances = (source?: Partial<Record<Element, number>>) =>
    elements.map(el => ({
      element: el,
      label: realElementLabel(el),
      pct: Number((((source?.[el] ?? 0.1) * 100)).toPrecision(10)),
    }));
  const baseResistances = buildResistances(enemy?.resistances);

  const customSegments = [...(project.enemySegments ?? [])]
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  if (!customSegments.length) {
    return [{
      id: 'enemy-base-0',
      startMs: 0,
      endMs: durationMs,
      isBase: true,
      label: '常驻抗性',
      level,
      defRed: baseDefRed,
      defIgn: baseDefIgn,
      resistances: baseResistances,
    }];
  }

  const segments: ProjectedEnemySegment[] = [];
  let cursor = 0;
  let baseIdx = 0;
  for (const seg of customSegments) {
    const startMs = Math.max(0, Math.min(durationMs, seg.startMs));
    const endMs = Math.max(0, Math.min(durationMs, seg.endMs));
    if (startMs > cursor) {
      segments.push({
        id: `enemy-base-${baseIdx++}`,
        startMs: cursor,
        endMs: startMs,
        isBase: true,
        label: '常驻抗性',
        level,
        defRed: baseDefRed,
        defIgn: baseDefIgn,
        resistances: baseResistances,
      });
    }
    if (endMs > startMs) {
      segments.push({
        id: `enemy-seg-${seg.id}`,
        segmentId: seg.id,
        startMs,
        endMs,
        isBase: false,
        label: seg.label ?? '阶段抗性',
        level,
        defRed: seg.defenseReduction !== undefined
          ? Number((seg.defenseReduction * 100).toPrecision(10))
          : baseDefRed,
        defIgn: baseDefIgn,
        resistances: buildResistances(seg.resistances),
      });
      cursor = Math.max(cursor, endMs);
    }
  }
  if (cursor < durationMs) {
    segments.push({
      id: `enemy-base-${baseIdx++}`,
      startMs: cursor,
      endMs: durationMs,
      isBase: true,
      label: '常驻抗性',
      level,
      defRed: baseDefRed,
      defIgn: baseDefIgn,
      resistances: baseResistances,
    });
  }
  return segments;
}

type ScheduledActionEntry = NonNullable<NonNullable<EvaluationResult['schedule']>['actions']>[number];
type DamagePointEntry = EvaluationResult['points'][number];
type TimelineRecord = Project['timeline'][number];

function computeTimelineBounds(
  project: Project,
  sorted: readonly TimelineRecord[],
  scheduledActionsById: ReadonlyMap<string, ScheduledActionEntry>,
  customDurations?: Readonly<Record<string, number>>,
  actionStateRuns?: EvaluationResult['actionStateRuns'],
): { activeSpanMs: number; durationMs: number } {
  let maxEventMs = 0;
  for (const record of sorted) {
    const timing = recordLayerOf(record) === 'action'
      ? (record.durationOverrideMs ?? scheduledActionsById.get(record.id)?.windupMs ?? estimateActionTiming(project, record, customDurations).windupMs)
      : 0;
    maxEventMs = Math.max(maxEventMs, record.timeMs + timing);
  }
  for (const buff of project.buffs ?? []) maxEventMs = Math.max(maxEventMs, buff.endMs);
  for (const override of project.stateOverrides ?? []) maxEventMs = Math.max(maxEventMs, override.endMs ?? override.startMs);
  for (const run of actionStateRuns ?? []) {
    for (const seg of run.segments ?? []) {
      if (seg.endMs !== null) maxEventMs = Math.max(maxEventMs, seg.endMs);
    }
  }
  for (const seg of project.enemySegments ?? []) maxEventMs = Math.max(maxEventMs, seg.endMs);
  return {
    activeSpanMs: maxEventMs,
    durationMs: clampTimeMs(Math.max(15000, maxEventMs + 3000)),
  };
}

function initActorProjections(
  project: Project,
  result: EvaluationResult,
  allOnField: ActorTimelineProjection['onFieldSpans'],
  durationMs: number,
  showPermanent: boolean,
): Map<string, ActorTimelineProjection> {
  const byActor = new Map<string, ActorTimelineProjection>();
  for (const actor of project.candidate.actors) {
    const element: Element = actor.build?.character.identity.element ?? actor.element ?? 'anemo';
    const maxEnergy = actorBurstCapacity(project, actor);
    const { bars: buffs, rowCount: buffRowCount } = mergeBuffInstances(
      project,
      result.effectInstances ?? [],
      actor.id,
      { durationMs, showPermanent },
    );
    const { items: states, rowCount: stateRowCount } = projectActorStates(project, result, actor.id, durationMs);
    byActor.set(actor.id, {
      actorId: actor.id,
      element,
      maxEnergy,
      actions: [],
      damages: [],
      energyItems: [],
      energyCurve: [],
      energyWarnings: [],
      buffs,
      buffRowCount,
      states,
      stateRowCount,
      onFieldSpans: allOnField.filter(span => span.actorId === actor.id),
    });
  }
  return byActor;
}

function projectActionClip(
  project: Project,
  record: TimelineRecord,
  fallbackIndex: number | undefined,
  scheduled: ScheduledActionEntry | undefined,
  customDurations?: Readonly<Record<string, number>>,
): { clip: ProjectedActionClip; hasWarning: boolean } {
  const timing = estimateActionTiming(project, record, customDurations);
  const schedWarn = scheduled?.warnings[0];
  const hasWarning = Boolean(schedWarn);
  const warningText = schedWarn?.kind === 'energy'
    ? '能量不足'
    : hasWarning ? '冷却中' : '';
  const hasOverride = record.durationOverrideMs !== undefined;
  const resolvedSource: TimingSource = hasOverride
    ? 'override'
    : (scheduled?.timingSource ?? record.timingSource ?? timing.timingSource);
  const resolvedWindup = hasOverride
    ? record.durationOverrideMs!
    : (scheduled?.windupMs ?? timing.windupMs);
  const matchedActionDef = record.actionId
    ? project.actionStates?.find(state => state.actorId === record.actor)?.actions.actions.find(item => item.id === record.actionId)
    : undefined;
  return {
    hasWarning,
    clip: {
      id: record.id,
      kind: timing.kind,
      row: actionSubRowOf(timing.kind),
      label: stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex)),
      shortLabel: ACTION_SHORT_LABELS[timing.kind] ?? '动作',
      variantBadge: formatActionVariantBadge(record.actionVariant, matchedActionDef, record.holdDurationMs),
      timeMs: record.timeMs,
      windupMs: resolvedWindup,
      activeMs: timing.activeMs,
      cooldownMs: timing.cooldownMs,
      cooldownStartOffsetMs: timing.cooldownStartOffsetMs,
      timingSource: resolvedSource,
      hasWarning,
      warningText,
      order: record.order,
    },
  };
}

function projectDamageClip(
  project: Project,
  record: TimelineRecord,
  fallbackIndex: number | undefined,
  point: DamagePointEntry | undefined,
  lookups: {
    maxDamage: number;
    fallbackElement: Element;
    actorsById: ReadonlyMap<string, Project['candidate']['actors'][number]>;
    recordsById: ReadonlyMap<string, TimelineRecord>;
  },
): ProjectedDamageClip {
  const value = point?.value ?? null;
  const share = lookups.maxDamage > 0 && value !== null ? Math.max(0.15, Math.min(1, value / lookups.maxDamage)) : 0.35;
  const objectiveDamageIds = project.objective.damageIds;
  const selectedInObjective = !objectiveDamageIds || objectiveDamageIds.includes(record.id);
  const actor = lookups.actorsById.get(record.actor);
  const selectedHit = record.damage ? findBuildHit(actor?.build, record.damage.hit) : undefined;
  const fullLabel = stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex));
  const shortLabel = record.reactionEvent
    ? damageFamilyLabel(record.reactionEvent.family)
    : selectedHit
      ? stripSeparatorDot(selectedHit.hit.name)
      : fullLabel;
  const hitElement: Element = record.reactionEvent?.element ?? (selectedHit?.hit.element ?? lookups.fallbackElement);
  const captureNode = point?.real?.structured?.trace.find(node => node.kind === 'capture');
  const isSnapshotHit = Boolean(captureNode || selectedHit?.hit.snapshot || record.damage?.capture?.recordId);
  const captureSourceId = record.damage?.capture?.recordId
    ?? (captureNode?.context?.eventId && captureNode.context.eventId !== record.id ? captureNode.context.eventId : undefined);
  const captureSourceRecord = captureSourceId ? lookups.recordsById.get(captureSourceId) : undefined;
  const snapshotSourceTimeMs = captureSourceRecord ? captureSourceRecord.timeMs : undefined;
  const snapshotSourceLabel = isSnapshotHit
    ? (captureSourceRecord ? stripSeparatorDot(formatRecordLabel(project, captureSourceRecord)) : '本击即时')
    : undefined;
  return {
    id: record.id,
    label: fullLabel,
    shortLabel,
    timeMs: record.timeMs,
    value,
    share,
    selectedInObjective,
    element: hitElement,
    isDerived: Boolean(record.derivedFrom || record.provenance === 'derived'),
    hasTimeOverride: record.timeOverrideMs !== undefined,
    timingSource: record.timingSource,
    ...(isSnapshotHit ? { snapshot: true } : {}),
    ...(snapshotSourceTimeMs !== undefined ? { snapshotSourceTimeMs } : {}),
    ...(snapshotSourceLabel ? { snapshotSourceLabel } : {}),
    order: record.order,
  };
}

function projectEnergyItem(
  project: Project,
  record: TimelineRecord,
  fallbackIndex: number | undefined,
  recordsById: ReadonlyMap<string, TimelineRecord>,
  fallbackElement: Element,
): ProjectedEnergyItem {
  const source = record.particleSource
    ? recordsById.get(record.particleSource)
    : record.derivedFrom
      ? recordsById.get(record.derivedFrom.actionRecordId)
      : undefined;
  const derivedParticle = record.derivedParticle;
  const derivedLabel = derivedParticle
    ? `${derivedParticle.element === 'clear' ? '无属性' : realElementLabel(derivedParticle.element)}微粒 ×${Number(derivedParticle.expectedCount.toFixed(2))}`
    : undefined;
  return {
    id: record.id,
    actorId: record.actor,
    label: derivedLabel ?? stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex)),
    timeMs: record.timeMs,
    sourceId: record.particleSource ?? record.derivedFrom?.actionRecordId,
    sourceTimeMs: derivedParticle?.spawnMs ?? source?.timeMs,
    element: derivedParticle && derivedParticle.element !== 'clear' ? derivedParticle.element : fallbackElement,
    isDerived: Boolean(record.derivedFrom || record.provenance === 'derived'),
    hasTimeOverride: record.timeOverrideMs !== undefined,
    order: record.order,
  };
}

function projectAuraItem(record: TimelineRecord): TimelineProjection['auraItems'][number] | null {
  if (!record.aura) return null;
  return {
    id: record.id,
    actorId: record.actor,
    element: record.aura.element,
    label: `${realElementLabel(record.aura.element)}附着观测`,
    startMs: record.timeMs,
    endMs: clampTimeMs(record.timeMs + Math.max(500, record.aura.baseDurationMs)),
  };
}

export function projectTimelineView(
  project: Project,
  result: EvaluationResult,
  customDurations?: Readonly<Record<string, number>>,
  cachedOnFieldResolver?: OnFieldResolver,
  options: { showPermanentBuffs?: boolean } = {},
): TimelineProjection {
  const sorted = sortTimelineRecords(project.timeline);
  const pointsById = new Map(result.points.map(point => [point.id, point]));
  const scheduledActionsById = new Map((result.schedule?.actions ?? []).map(item => [item.actionRecordId, item]));
  const { activeSpanMs, durationMs } = computeTimelineBounds(
    project,
    sorted,
    scheduledActionsById,
    customDurations,
    result.actionStateRuns,
  );
  const showPermanent = Boolean(options.showPermanentBuffs);
  const maxDamage = Math.max(0, ...result.points.map(point => point.value ?? 0));
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const recordsById = new Map(sorted.map(record => [record.id, record]));
  const onFieldResolver = cachedOnFieldResolver ?? createOnFieldResolver(project);
  const allOnField = buildOnFieldSpans(onFieldResolver, durationMs);

  const { bars: globalBuffs, rowCount: globalBuffRowCount } = projectGlobalBuffBars(
    project,
    result.effectInstances ?? [],
    durationMs,
    showPermanent,
  );
  const enemySegments = buildEnemySegments(project, durationMs);
  const byActor = initActorProjections(project, result, allOnField, durationMs, showPermanent);

  const kindIndexById = new Map<string, number>();
  const kindCounts = new Map<string, number>();
  for (const entry of project.timeline) {
    const idx = kindCounts.get(entry.kind) ?? 0;
    kindIndexById.set(entry.id, idx);
    kindCounts.set(entry.kind, idx + 1);
  }

  const actionEdges = new Set<number>();
  const auraItems: TimelineProjection['auraItems'] = [];
  let warningCount = 0;

  for (const record of sorted) {
    const lane = byActor.get(record.actor);
    if (!lane) continue;
    const layer = recordLayerOf(record);
    const fallbackIndex = kindIndexById.get(record.id);

    if (layer === 'action') {
      const { clip, hasWarning } = projectActionClip(project, record, fallbackIndex, scheduledActionsById.get(record.id), customDurations);
      if (hasWarning) warningCount++;
      lane.actions.push(clip);
      actionEdges.add(record.timeMs);
      actionEdges.add(clampTimeMs(record.timeMs + clip.windupMs));
    } else if (layer === 'damage') {
      lane.damages.push(projectDamageClip(project, record, fallbackIndex, pointsById.get(record.id), {
        maxDamage,
        fallbackElement: lane.element,
        actorsById,
        recordsById,
      }));
    } else if (layer === 'energy') {
      lane.energyItems.push(projectEnergyItem(project, record, fallbackIndex, recordsById, lane.element));
    } else if (layer !== 'buffs') {
      const aura = projectAuraItem(record);
      if (aura) auraItems.push(aura);
    }
  }

  for (const [actorId, lane] of byActor.entries()) {
    const { energyCurve, energyWarnings } = buildActorEnergySeries(actorId, lane.maxEnergy, sorted);
    lane.energyCurve = energyCurve;
    lane.energyWarnings = energyWarnings;
  }

  const totalDamage = result.totalValue;
  const knownSubtotal = result.knownSubtotal;
  const effectiveDamage = totalDamage ?? knownSubtotal ?? null;
  const dps = effectiveDamage !== null && activeSpanMs > 0
    ? effectiveDamage / (activeSpanMs / 1000)
    : null;

  return {
    durationMs,
    activeSpanMs,
    totalDamage,
    knownSubtotal,
    dps,
    actionCount: sorted.filter(record => recordLayerOf(record) === 'action').length,
    damageCount: sorted.filter(record => record.kind === 'damage').length,
    warningCount,
    auraItems,
    globalBuffs,
    globalBuffRowCount,
    enemySegments,
    byActor,
    actionEdgesMs: [...actionEdges].sort((a, b) => a - b),
  };
}
