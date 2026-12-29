import { clonePlain, estimateActionTiming, nextTimelineRecordId } from '@leyline/engine';
import {
  safeParseProjectEdit,
  type Project,
  type StateOverride,
  type TimelineBuff,
} from '@leyline/schema';
import {
  clampBuffWindow,
  clampTimeMs,
  collectTimelineDiffAgainstLocks,
  editableLayerOrder,
  emptyImpact,
  formatLockedLayerMessage,
  isRecordOnLockedLayer,
  nextTimelineBuffId,
  recordLayerOf,
  resolveUnlockedSelectionIds,
  sortTimelineRecords,
  type BatchCommandStatus,
  type EditableLayerId,
  type TimelineBatchContext,
  type TimelineClipboard,
} from '../../../../entities/project/timeline';
import {
  applyTimelineSnapshot,
  cloneTimelineMutableProject,
  collectDerivedDescendantRecordIds,
  enforceDependentOrder,
  shiftStateOverrideByDelta,
  upsertStateOverrideBatch,
} from './grouping';

function hasClipboardLayer(
  clipboard: TimelineClipboard,
  layer: EditableLayerId,
): boolean {
  if (layer === 'buffs') return Boolean(clipboard.buffs?.length);
  if (layer === 'state') {
    return Boolean(clipboard.stateOverrides?.length)
      || clipboard.records.some(rec => recordLayerOf(rec) === 'state');
  }
  return clipboard.records.some(rec => recordLayerOf(rec) === layer);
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
  const selectedStates = (project.stateOverrides ?? [])
    .filter(entry => recordIds.has(entry.id) || (entry.parentId !== undefined && groupRecordIds.has(entry.parentId)))
    .sort((a, b) =>
      a.startMs - b.startMs
      || (a.endMs ?? Number.POSITIVE_INFINITY) - (b.endMs ?? Number.POSITIVE_INFINITY)
      || a.id.localeCompare(b.id),
    );
  if (!selected.length && !selectedBuffs.length && !selectedStates.length) return null;
  const originMs = Math.min(
    ...(selected.length ? [selected[0].timeMs] : []),
    ...(selectedBuffs.length ? [selectedBuffs[0].startMs] : []),
    ...(selectedStates.length ? [selectedStates[0].startMs] : []),
  );
  const included = project.objective.damageIds && new Set(project.objective.damageIds);
  return {
    originMs,
    records: selected.map(entry => clonePlain(entry)),
    ...(selectedBuffs.length ? { buffs: selectedBuffs.map(entry => clonePlain(entry)) } : {}),
    ...(selectedStates.length ? { stateOverrides: selectedStates.map(entry => clonePlain(entry)) } : {}),
    objectiveSelectedIds: selected.filter(entry => entry.kind === 'damage' && (!included || included.has(entry.id))).map(entry => entry.id),
  };
}

export function pasteTimelineRecords(
  project: Project,
  clipboard: TimelineClipboard,
  targetTimeMs: number,
  options?: { skipValidate?: boolean },
): string[] {
  const hasRecords = clipboard.records.length > 0;
  const hasBuffs = Boolean(clipboard.buffs?.length);
  const hasStates = Boolean(clipboard.stateOverrides?.length);
  if (!hasRecords && !hasBuffs && !hasStates) return [];
  const safeTarget = clampTimeMs(targetTimeMs);
  const validActors = new Set(project.candidate.actors.map(actor => actor.id));

  // Filter valid cloneable records before allocating IDs so skipped records never leave dangling remaps.
  const actorMatched = clipboard.records.filter(source => validActors.has(source.actor));
  const actorMatchedIds = new Set(actorMatched.map(source => source.id));
  const eligible = actorMatched.filter(source => !source.particleSource || actorMatchedIds.has(source.particleSource));
  const eligibleBuffs = (clipboard.buffs ?? []).filter(source => validActors.has(source.actorId));
  const eligibleStates = (clipboard.stateOverrides ?? []).filter(source => validActors.has(source.actor));
  if (!eligible.length && !eligibleBuffs.length && !eligibleStates.length) return [];

  const idMap = new Map<string, string>();
  const existingIds = new Set<string>([
    ...project.timeline.map(entry => entry.id),
    ...(project.buffs ?? []).map(entry => entry.id),
    ...(project.stateOverrides ?? []).map(entry => entry.id),
  ]);
  const allocateId = () => {
    let candidate = nextTimelineRecordId(project);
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
    const clone = clonePlain(source);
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
    const clone = clonePlain(source);
    const { startMs, endMs } = clampBuffWindow(
      safeTarget + (source.startMs - clipboard.originMs),
      source.endMs - source.startMs,
    );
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

  const stateClones: StateOverride[] = [];
  const deltaMs = safeTarget - clipboard.originMs;
  for (const source of eligibleStates) {
    const shifted = shiftStateOverrideByDelta(clonePlain(source), deltaMs);
    let idx = 1;
    while (existingIds.has(`state-ovr-${idx}`)) idx++;
    const stateId = `state-ovr-${idx}`;
    existingIds.add(stateId);
    const clone: StateOverride = { ...shifted, id: stateId };
    if (clone.parentId !== undefined) {
      const remappedParent = idMap.get(clone.parentId);
      if (remappedParent) clone.parentId = remappedParent;
      else delete clone.parentId;
    }
    stateClones.push(clone);
  }

  if (!clones.length && !buffClones.length && !stateClones.length) return [];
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
    ...(project.stateOverrides !== undefined ? { stateOverrides: clonePlain(project.stateOverrides) } : {}),
  };
  if (stateClones.length) upsertStateOverrideBatch(candidate, stateClones);
  if (clones.length) enforceDependentOrder(candidate);
  if (options?.skipValidate) {
    applyTimelineSnapshot(project, candidate);
  } else {
    const parsed = safeParseProjectEdit(project, candidate);
    if (!parsed.success) throw parsed.error;
    applyTimelineSnapshot(project, parsed.data);
  }

  return [
    ...clones.map(entry => entry.id),
    ...buffClones.map(entry => entry.id),
    ...stateClones.map(entry => entry.id),
  ];
}

function cloneTimelineSelection(
  project: Project,
  recordIds: ReadonlySet<string>,
  customDurations?: Readonly<Record<string, number>>,
  options?: { skipValidate?: boolean },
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
  for (const state of clipboard.stateOverrides ?? []) {
    maxEndMs = Math.max(maxEndMs, state.endMs ?? state.startMs + 100);
  }
  return pasteTimelineRecords(project, clipboard, maxEndMs, options);
}

export function runBatchCloneSelection(
  ctx: TimelineBatchContext,
) {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
  );
  if (!activeCount) return { status: 'empty' as BatchCommandStatus, clonedIds: [] as string[], blockedLayers: [] as EditableLayerId[], message: '' };
  if (!unlockedIds.size) {
    return {
      status: 'locked' as BatchCommandStatus,
      clonedIds: [] as string[],
      blockedLayers: lockedSelectionLayers,
      message: formatLockedLayerMessage(lockedSelectionLayers, false),
    };
  }
  const clipboard = copyTimelineRecords(ctx.project, unlockedIds);
  if (!clipboard) {
    return { status: 'noop' as BatchCommandStatus, clonedIds: [] as string[], blockedLayers: [] as EditableLayerId[], message: '' };
  }
  const lockedCloneLayers = editableLayerOrder.filter(layer =>
    ctx.lockedLayers[layer] && hasClipboardLayer(clipboard, layer),
  );
  if (lockedCloneLayers.length > 0) {
    return {
      status: 'locked' as BatchCommandStatus,
      clonedIds: [] as string[],
      blockedLayers: lockedCloneLayers,
      message: formatLockedLayerMessage(lockedCloneLayers, true),
    };
  }
  const scratch = cloneTimelineMutableProject(ctx.project);
  const clonedIds = cloneTimelineSelection(scratch, unlockedIds, ctx.customDurations, { skipValidate: true });
  if (!clonedIds.length) {
    return { status: 'noop' as BatchCommandStatus, clonedIds: [] as string[], blockedLayers: [] as EditableLayerId[], message: '' };
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, scratch, ctx.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked' as BatchCommandStatus,
      clonedIds: [] as string[],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyTimelineSnapshot(draft, scratch), {
    skipSpawn: true,
    skipBuffSpawn: true,
    skipStateSpawn: true,
  });
  ctx.applySelection(clonedIds, clonedIds[0]);
  return {
    status: 'applied' as BatchCommandStatus,
    clonedIds,
    blockedLayers: [] as EditableLayerId[],
    message: `已克隆 ${clonedIds.length} 条记录`,
  };
}

export function runPasteClipboard(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command' | 'applySelection'>,
  clipboard: TimelineClipboard,
  targetMs: number,
) {
  const lockedClipboardLayers = editableLayerOrder.filter(layer =>
    ctx.lockedLayers[layer] && hasClipboardLayer(clipboard, layer),
  );
  if (lockedClipboardLayers.length > 0) {
    const allLocked = clipboard.records.every(rec => isRecordOnLockedLayer(rec, ctx.lockedLayers))
      && (!clipboard.buffs?.length || ctx.lockedLayers.buffs)
      && (!clipboard.stateOverrides?.length || ctx.lockedLayers.state);
    return {
      status: 'locked' as BatchCommandStatus,
      pastedIds: [] as string[],
      blockedLayers: lockedClipboardLayers,
      message: formatLockedLayerMessage(lockedClipboardLayers, !allLocked),
    };
  }
  const scratch = cloneTimelineMutableProject(ctx.project);
  const pastedIds = pasteTimelineRecords(scratch, clipboard, targetMs, { skipValidate: true });
  if (!pastedIds.length) {
    return { status: 'noop' as BatchCommandStatus, pastedIds: [] as string[], blockedLayers: [] as EditableLayerId[], message: '' };
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, scratch, ctx.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked' as BatchCommandStatus,
      pastedIds: [] as string[],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyTimelineSnapshot(draft, scratch), {
    skipSpawn: true,
    skipBuffSpawn: true,
    skipStateSpawn: true,
  });
  ctx.applySelection(pastedIds, pastedIds[0]);
  return {
    status: 'applied' as BatchCommandStatus,
    pastedIds,
    blockedLayers: [] as EditableLayerId[],
    message: `已粘贴 ${pastedIds.length} 条记录`,
  };
}
