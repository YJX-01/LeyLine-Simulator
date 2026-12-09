import {
  projectSchema,
  type Project,
  type TimelineBuff,
  type TimelineExpansionConflict,
} from '@leyline/schema';
import { nextRecordId } from '../../workbench/workbench-project';
import { estimateActionTiming } from '../actions/timeline-actions';
import { clampTimeMs, TIMELINE_MAX_MS } from '../actions/timeline-scale';
import { nextTimelineBuffId } from '../editing/buff-edit';
import {
  applyExpandedTimeline,
  collectDerivedDescendantRecordIds,
  enforceDependentOrder,
} from './grouping';
import {
  collectTimelineDiffAgainstLocks,
  editableLayerOrder,
  emptyImpact,
  formatLockedLayerMessage,
  isRecordOnLockedLayer,
  recordLayerOf,
  resolveUnlockedSelectionIds,
  sortTimelineRecords,
  type BatchCommandStatus,
  type EditableLayerId,
  type TimelineBatchContext,
} from './layers';

export interface TimelineClipboard {
  originMs: number;
  records: Project['timeline'][number][];
  buffs?: TimelineBuff[];
  /** Source damage IDs counted toward the objective at copy time. */
  objectiveSelectedIds?: string[];
}

export interface BatchCloneOutcome {
  status: BatchCommandStatus;
  clonedIds: string[];
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export interface BatchPasteOutcome {
  status: BatchCommandStatus;
  pastedIds: string[];
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export function copyTimelineRecords(project: Project, recordIds: ReadonlySet<string>): TimelineClipboard | null {
  const directTimelineIds = new Set(
    project.timeline.filter(entry => recordIds.has(entry.id)).map(entry => entry.id),
  );
  const groupRecordIds = collectDerivedDescendantRecordIds(project.timeline, directTimelineIds);
  const selected = sortTimelineRecords(project.timeline.filter(entry => groupRecordIds.has(entry.id)));
  const selectedBuffs = (project.buffs ?? [])
    .filter(entry => recordIds.has(entry.id) || (entry.parentId !== undefined && groupRecordIds.has(entry.parentId)))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
  if (!selected.length && !selectedBuffs.length) return null;
  const originMs = Math.min(
    ...(selected.length ? [selected[0].timeMs] : []),
    ...(selectedBuffs.length ? [selectedBuffs[0].startMs] : []),
  );
  const included = project.objective.damageIds && new Set(project.objective.damageIds);
  return {
    originMs,
    records: selected.map(entry => JSON.parse(JSON.stringify(entry)) as Project['timeline'][number]),
    ...(selectedBuffs.length ? { buffs: selectedBuffs.map(entry => JSON.parse(JSON.stringify(entry)) as TimelineBuff) } : {}),
    objectiveSelectedIds: selected.filter(entry => entry.kind === 'damage' && (!included || included.has(entry.id))).map(entry => entry.id),
  };
}

export function pasteTimelineRecords(
  project: Project,
  clipboard: TimelineClipboard,
  targetTimeMs: number,
): string[] {
  const hasRecords = clipboard.records.length > 0;
  const hasBuffs = Boolean(clipboard.buffs?.length);
  if (!hasRecords && !hasBuffs) return [];
  const safeTarget = clampTimeMs(targetTimeMs);
  const validActors = new Set(project.candidate.actors.map(actor => actor.id));

  // Filter valid cloneable records before allocating IDs so skipped records never leave dangling remaps.
  const actorMatched = clipboard.records.filter(source => validActors.has(source.actor));
  const actorMatchedIds = new Set(actorMatched.map(source => source.id));
  const eligible = actorMatched.filter(source => !source.particleSource || actorMatchedIds.has(source.particleSource));
  const eligibleBuffs = (clipboard.buffs ?? []).filter(source => validActors.has(source.actorId));
  if (!eligible.length && !eligibleBuffs.length) return [];

  const idMap = new Map<string, string>();
  const existingIds = new Set<string>([
    ...project.timeline.map(entry => entry.id),
    ...(project.buffs ?? []).map(entry => entry.id),
  ]);
  const allocateId = () => {
    let candidate = nextRecordId(project);
    let idx = existingIds.size + idMap.size + 1;
    while (existingIds.has(candidate)) {
      candidate = `record-${idx++}`;
    }
    existingIds.add(candidate);
    return candidate;
  };

  for (const source of eligible) {
    idMap.set(source.id, allocateId());
  }

  let nextOrder = Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1;
  const clones: Project['timeline'][number][] = [];

  for (const source of eligible) {
    const clone = JSON.parse(JSON.stringify(source)) as Project['timeline'][number];
    const newId = idMap.get(source.id)!;
    clone.id = newId;
    clone.timeMs = clampTimeMs(safeTarget + (source.timeMs - clipboard.originMs));
    clone.order = nextOrder++;

    if (clone.timeOverrideMs !== undefined) {
      clone.timeOverrideMs = clone.timeMs;
    }

    if (clone.derivedParticle) {
      clone.derivedParticle = {
        ...clone.derivedParticle,
        spawnMs: clampTimeMs(clone.derivedParticle.spawnMs + (clone.timeMs - source.timeMs)),
      };
    }

    if (clone.derivedFrom) {
      const remappedParent = idMap.get(clone.derivedFrom.actionRecordId);
      if (remappedParent) {
        clone.derivedFrom = { ...clone.derivedFrom, actionRecordId: remappedParent };
      } else {
        // A detached event cannot claim a scheduled hit or particle from the original cast.
        const parentId = clone.derivedFrom.actionRecordId;
        clone.sourceEventIds = clone.sourceEventIds?.filter(ref => ref !== parentId);
        delete clone.timingSource;
        delete clone.derivedParticle;
        delete clone.derivedFrom;
        clone.provenance = 'manual';
        delete clone.timeOverrideMs;
      }
    }

    if (clone.sourceEventIds) {
      clone.sourceEventIds = clone.sourceEventIds
        .map(ref => idMap.get(ref) ?? (existingIds.has(ref) ? ref : undefined))
        .filter((ref): ref is string => Boolean(ref));
      if (!clone.sourceEventIds.length) delete clone.sourceEventIds;
    }

    if (clone.particleSource) {
      const remapped = idMap.get(clone.particleSource)!;
      clone.particleSource = remapped;
      clone.sourceEventIds = [remapped];
    }

    if (clone.summon) {
      clone.summon.nearby = clone.summon.nearby
        .map(ref => idMap.get(ref) ?? ref)
        .filter(ref => existingIds.has(ref));
      if (clone.summon.replace) {
        const replaced = idMap.get(clone.summon.replace) ?? clone.summon.replace;
        if (existingIds.has(replaced)) clone.summon.replace = replaced;
        else delete clone.summon.replace;
      }
    }

    if (clone.damage?.capture?.recordId) {
      const remapped = idMap.get(clone.damage.capture.recordId);
      if (remapped) {
        clone.damage.capture.recordId = remapped;
      } else if (!existingIds.has(clone.damage.capture.recordId)) {
        delete clone.damage.capture;
      }
    }

    clones.push(clone);
  }

  const buffClones: TimelineBuff[] = [];
  for (const source of eligibleBuffs) {
    const clone = JSON.parse(JSON.stringify(source)) as TimelineBuff;
    const durationMs = Math.max(1, source.endMs - source.startMs);
    const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
    const startMs = Math.max(0, Math.min(maxStart, Math.round(safeTarget + (source.startMs - clipboard.originMs))));
    const endMs = clampTimeMs(Math.max(startMs + 1, startMs + durationMs));
    let buffId = nextTimelineBuffId(project);
    let idx = existingIds.size + buffClones.length + 1;
    while (existingIds.has(buffId)) {
      buffId = `buff-${idx++}`;
    }
    existingIds.add(buffId);
    clone.id = buffId;
    clone.startMs = startMs;
    clone.endMs = endMs;
    if (clone.parentId !== undefined) {
      const remappedParent = idMap.get(clone.parentId);
      if (remappedParent) clone.parentId = remappedParent;
      else delete clone.parentId;
    }
    if (clone.recipientId !== undefined && !validActors.has(clone.recipientId)) {
      delete clone.recipientId;
    }
    buffClones.push(clone);
  }

  if (!clones.length && !buffClones.length) return [];
  const nextTimeline = [...project.timeline.map(record => ({ ...record })), ...clones];
  const nextBuffs = buffClones.length
    ? [...(project.buffs ?? []), ...buffClones]
    : project.buffs;
  const objective = { ...project.objective };
  if (objective.damageIds) {
    const included = clipboard.objectiveSelectedIds && new Set(clipboard.objectiveSelectedIds);
    const added = eligible.filter(source => source.kind === 'damage' && (!included || included.has(source.id)));
    objective.damageIds = [...objective.damageIds, ...added.map(source => idMap.get(source.id)!)];
  }
  const candidate: Project = {
    ...project,
    objective,
    timeline: nextTimeline,
    ...(nextBuffs !== undefined ? { buffs: nextBuffs } : {}),
  };
  if (clones.length) enforceDependentOrder(candidate);
  const parsed = projectSchema.parse(candidate);
  project.timeline = parsed.timeline;
  project.objective = parsed.objective;
  if (parsed.buffs !== undefined) project.buffs = parsed.buffs;
  else delete project.buffs;

  return [...clones.map(entry => entry.id), ...buffClones.map(entry => entry.id)];
}

export function cloneTimelineSelection(
  project: Project,
  recordIds: ReadonlySet<string>,
  customDurations?: Readonly<Record<string, number>>,
): string[] {
  const clipboard = copyTimelineRecords(project, recordIds);
  if (!clipboard) return [];
  let maxEndMs = clipboard.originMs;
  for (const entry of clipboard.records) {
    const duration = recordLayerOf(entry) === 'action'
      ? estimateActionTiming(project, entry, customDurations).windupMs
      : 100;
    maxEndMs = Math.max(maxEndMs, entry.timeMs + duration);
  }
  for (const buff of clipboard.buffs ?? []) {
    maxEndMs = Math.max(maxEndMs, buff.endMs);
  }
  return pasteTimelineRecords(project, clipboard, maxEndMs);
}

export function runBatchCloneSelection(
  ctx: TimelineBatchContext,
): BatchCloneOutcome {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
    ctx.fallbackSelectedId,
  );
  if (!activeCount) return { status: 'empty', clonedIds: [], blockedLayers: [], message: '' };
  if (!unlockedIds.size) {
    return {
      status: 'locked',
      clonedIds: [],
      blockedLayers: lockedSelectionLayers,
      message: formatLockedLayerMessage(lockedSelectionLayers, false),
    };
  }
  const clipboard = copyTimelineRecords(ctx.project, unlockedIds);
  if (!clipboard) {
    return { status: 'noop', clonedIds: [], blockedLayers: [], message: '' };
  }
  const lockedCloneLayers = editableLayerOrder.filter(layer =>
    ctx.lockedLayers[layer] && clipboard.records.some(rec => recordLayerOf(rec) === layer),
  );
  if (lockedCloneLayers.length > 0) {
    return {
      status: 'locked',
      clonedIds: [],
      blockedLayers: lockedCloneLayers,
      message: formatLockedLayerMessage(lockedCloneLayers, true),
    };
  }
  const snapshot = JSON.parse(JSON.stringify(ctx.project)) as Project;
  const clonedIds = cloneTimelineSelection(snapshot, unlockedIds, ctx.customDurations);
  if (!clonedIds.length) {
    return { status: 'noop', clonedIds: [], blockedLayers: [], message: '' };
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, snapshot, ctx.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      clonedIds: [],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyExpandedTimeline(draft, snapshot), { skipSpawn: true, skipBuffSpawn: true });
  ctx.setSelection(clonedIds);
  ctx.setSelectedId(clonedIds[0]);
  return {
    status: 'applied',
    clonedIds,
    blockedLayers: [],
    message: `已克隆 ${clonedIds.length} 条记录`,
  };
}

export function runPasteClipboard(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command' | 'setSelection' | 'setSelectedId'>,
  clipboard: TimelineClipboard,
  targetMs: number,
): BatchPasteOutcome {
  const lockedClipboardLayers = editableLayerOrder.filter(layer =>
    ctx.lockedLayers[layer] && clipboard.records.some(rec => recordLayerOf(rec) === layer),
  );
  if (lockedClipboardLayers.length > 0) {
    const allLocked = clipboard.records.every(rec => isRecordOnLockedLayer(rec, ctx.lockedLayers)) && !clipboard.buffs?.length;
    return {
      status: 'locked',
      pastedIds: [],
      blockedLayers: lockedClipboardLayers,
      message: formatLockedLayerMessage(lockedClipboardLayers, !allLocked),
    };
  }
  const snapshot = JSON.parse(JSON.stringify(ctx.project)) as Project;
  const pastedIds = pasteTimelineRecords(snapshot, clipboard, targetMs);
  if (!pastedIds.length) {
    return { status: 'noop', pastedIds: [], blockedLayers: [], message: '' };
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, snapshot, ctx.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      pastedIds: [],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyExpandedTimeline(draft, snapshot), { skipSpawn: true, skipBuffSpawn: true });
  ctx.setSelectedId(pastedIds[0]);
  return {
    status: 'applied',
    pastedIds,
    blockedLayers: [],
    message: `已粘贴 ${pastedIds.length} 条记录`,
  };
}
