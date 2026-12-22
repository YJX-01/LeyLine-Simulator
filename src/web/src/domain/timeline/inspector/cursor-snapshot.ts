import type { EvaluationResult, Project } from '@leyline/schema';
import { createOnFieldResolver } from '../actions/timeline-actions';
import { clampTimeMs } from '../actions/timeline-scale';
import type { ProjectedBuffBar } from '../projection/buff-bars';
import { projectTimelineView } from '../projection/tracks';
import { buildTimelineBuffInspection, type TimelineBuffInspection } from './buff-inspection';

export interface TimelineCursorBuffEntry {
  bar: ProjectedBuffBar;
  inspection: TimelineBuffInspection;
  remainingMs?: number;
  affectsSelectedActor: boolean;
}

export interface TimelineCursorBuffSnapshot {
  timed: TimelineCursorBuffEntry[];
  permanent: TimelineCursorBuffEntry[];
  totalCount: number;
}

export interface CollectCursorBuffOptions {
  actorId?: string;
  onFieldActorId?: string;
  focusGlobalBuffs?: boolean;
  customDurations?: Readonly<Record<string, number>>;
}

function barAffectsActor(
  project: Project,
  bar: ProjectedBuffBar,
  actorId: string | undefined,
  onFieldActorId: string | undefined,
): boolean {
  if (!actorId) return true;
  if (bar.globalKind || bar.scope === 'target' || bar.scope === 'team') return true;
  if (bar.scope === 'owner') return bar.ownerId === actorId;
  const explicitRecipientId = bar.recordId
    ? project.buffs?.find(entry => entry.id === bar.recordId)?.recipientId
    : undefined;
  if (bar.scope === 'on-field') {
    if (explicitRecipientId) return explicitRecipientId === actorId;
    return onFieldActorId ? onFieldActorId === actorId : bar.recipientId === actorId;
  }
  return (explicitRecipientId ?? bar.recipientId) === actorId || bar.laneId === actorId;
}

/**
 * Collect all active buff bars covering `cursorMs` (timed first, permanent second),
 * enriched with card metadata and remaining duration for the default floating inspector.
 */
export function collectActiveBuffSnapshotsAt(
  project: Project,
  result: EvaluationResult | undefined,
  cursorMs: number,
  options: CollectCursorBuffOptions = {},
): TimelineCursorBuffSnapshot {
  const safeCursorMs = clampTimeMs(cursorMs);
  const effectiveResult: EvaluationResult = result ?? {
    status: 'complete',
    points: [],
    objectiveValue: null,
    totalValue: null,
    diagnostics: [],
    plan: project,
    effectInstances: [],
    reads: [],
  };
  const onFieldResolver = createOnFieldResolver(project);
  const resolvedOnFieldId = options.onFieldActorId ?? onFieldResolver.resolveAt(safeCursorMs).actorId;
  const view = projectTimelineView(
    project,
    effectiveResult,
    options.customDurations,
    onFieldResolver,
    { showPermanentBuffs: true },
  );

  const seen = new Set<string>();
  const timed: TimelineCursorBuffEntry[] = [];
  const permanent: TimelineCursorBuffEntry[] = [];

  const allBars: ProjectedBuffBar[] = [
    ...view.globalBuffs,
    ...[...view.byActor.values()].flatMap(lane => lane.buffs),
  ];

  for (const bar of allBars) {
    if (seen.has(bar.id)) continue;
    seen.add(bar.id);
    if (bar.disabled) continue;

    if (bar.meta.permanent) {
      const inspection = buildTimelineBuffInspection(project, result, bar);
      permanent.push({
        bar,
        inspection,
        affectsSelectedActor: options.focusGlobalBuffs
          ? Boolean(bar.globalKind)
          : barAffectsActor(project, bar, options.actorId, resolvedOnFieldId),
      });
      continue;
    }

    if (safeCursorMs < bar.startMs || safeCursorMs >= bar.endMs) continue;
    const inspection = buildTimelineBuffInspection(project, result, bar);
    timed.push({
      bar,
      inspection,
      remainingMs: Math.max(0, bar.endMs - safeCursorMs),
      affectsSelectedActor: options.focusGlobalBuffs
        ? Boolean(bar.globalKind)
        : barAffectsActor(project, bar, options.actorId, resolvedOnFieldId),
    });
  }

  timed.sort((a, b) =>
    Number(b.affectsSelectedActor) - Number(a.affectsSelectedActor)
    || a.bar.startMs - b.bar.startMs
    || a.bar.endMs - b.bar.endMs
    || a.bar.label.localeCompare(b.bar.label),
  );
  permanent.sort((a, b) =>
    Number(b.affectsSelectedActor) - Number(a.affectsSelectedActor)
    || Number(Boolean(b.bar.globalKind)) - Number(Boolean(a.bar.globalKind))
    || a.bar.label.localeCompare(b.bar.label),
  );

  return {
    timed,
    permanent,
    totalCount: timed.length + permanent.length,
  };
}
