import { createOnFieldResolver } from '@leyline/engine';
import { definitionKey, type EvaluationResult, type Project } from '@leyline/schema';
import { clampTimeMs } from '../../../../entities/project/timeline';
import { projectTimelineBuffBars, type ProjectedBuffBar } from '../projection/buff-bars';
import { buildTimelineBuffInspection, type TimelineBuffInspection } from './buff-inspection';

export interface TimelineCursorBuffEntry {
  bar: ProjectedBuffBar;
  inspection: TimelineBuffInspection;
  remainingMs?: number;
  affectsSelectedActor: boolean;
}

interface TimelineCursorBuffSnapshot {
  timed: TimelineCursorBuffEntry[];
  permanent: TimelineCursorBuffEntry[];
  totalCount: number;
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
  options: { actorId?: string; onFieldActorId?: string; focusGlobalBuffs?: boolean; customDurations?: Readonly<Record<string, number>> } = {},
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
  const view = projectTimelineBuffBars(project, effectiveResult, {
    showPermanentBuffs: true,
    customDurations: options.customDurations,
  });

  const seen = new Set<string>();
  const timed: TimelineCursorBuffEntry[] = [];
  const permanentByKey = new Map<string, { bar: ProjectedBuffBar; affectsSelectedActor: boolean }>();

  const allBars: ProjectedBuffBar[] = [
    ...view.globalBuffs,
    ...[...view.byActor.values()].flat(),
  ];

  for (const bar of allBars) {
    if (seen.has(bar.id)) continue;
    seen.add(bar.id);
    if (bar.disabled) continue;

    if (!bar.meta.permanent && (safeCursorMs < bar.startMs || safeCursorMs >= bar.endMs)) continue;
    const affectsSelectedActor = options.focusGlobalBuffs
      ? Boolean(bar.globalKind)
      : barAffectsActor(project, bar, options.actorId, resolvedOnFieldId);

    if (bar.meta.permanent) {
      const refKey = bar.meta.effectRef ? definitionKey(bar.meta.effectRef) : (bar.instanceIds[0] ?? bar.label);
      const dedupKey = bar.scope === 'specific' ? `${bar.globalKind ?? ''}|${bar.ownerId}|${refKey}` : bar.id;
      const existing = permanentByKey.get(dedupKey);
      if (existing && !(options.actorId && bar.laneId === options.actorId && existing.bar.laneId !== options.actorId)) {
        existing.affectsSelectedActor ||= affectsSelectedActor;
        continue;
      }
      permanentByKey.set(dedupKey, {
        bar,
        affectsSelectedActor: Boolean(existing?.affectsSelectedActor || affectsSelectedActor),
      });
      continue;
    }

    timed.push({
      bar,
      inspection: buildTimelineBuffInspection(project, result, bar, { sampleMs: safeCursorMs }),
      remainingMs: Math.max(0, bar.endMs - safeCursorMs),
      affectsSelectedActor,
    });
  }

  const permanent: TimelineCursorBuffEntry[] = [...permanentByKey.values()].map(({ bar, affectsSelectedActor }) => ({
    bar,
    inspection: buildTimelineBuffInspection(project, result, bar, { sampleMs: safeCursorMs }),
    affectsSelectedActor,
  }));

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
