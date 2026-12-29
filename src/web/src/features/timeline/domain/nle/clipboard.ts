import { clonePlain, estimateActionTiming, nextTimelineRecordId } from '@leyline/engine';
import {
  safeParseProjectEdit,
  timelineSnippetSchema,
  type Project,
  type StateOverride,
  type TimelineBuff,
  type TimelineSnippet,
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
  TIMELINE_MAX_MS,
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
  upsertTimelineBuffBatch,
} from './grouping';

interface BatchCommandOutcome {
  status: BatchCommandStatus;
  createdIds: string[];
  blockedLayers: EditableLayerId[];
  message: string;
}

function collectAllProjectRecordIds(project: Project): Set<string> {
  const ids = new Set<string>();
  for (const record of project.timeline) ids.add(record.id);
  for (const buff of project.buffs ?? []) ids.add(buff.id);
  for (const state of project.stateOverrides ?? []) ids.add(state.id);
  return ids;
}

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
    ...(project.buffs !== undefined ? { buffs: clonePlain(project.buffs) } : {}),
    ...(project.stateOverrides !== undefined ? { stateOverrides: clonePlain(project.stateOverrides) } : {}),
  };
  if (buffClones.length) upsertTimelineBuffBatch(candidate, buffClones);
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

/**
 * Packages the selected records (or the entire axis when `recordIds` is empty) into a
 * normalized, build-free `TimelineSnippet` anchored at `originMs = 0`.
 */
export function buildTimelineSnippetFromSelection(
  project: Project,
  recordIds: ReadonlySet<string>,
  meta: { id: string; accountId: string; name: string; createdAt?: number },
): TimelineSnippet | null {
  const targetIds = recordIds.size > 0 ? recordIds : collectAllProjectRecordIds(project);
  if (!targetIds.size) return null;
  const clipboard = copyTimelineRecords(project, targetIds);
  if (!clipboard) return null;

  const originMs = clipboard.originMs;
  let maxEndMs = 0;
  for (const entry of clipboard.records) {
    const duration = recordLayerOf(entry) === 'action'
      ? estimateActionTiming(project, entry).windupMs
      : 100;
    maxEndMs = Math.max(maxEndMs, entry.timeMs - originMs + duration);
  }
  for (const buff of clipboard.buffs ?? []) {
    maxEndMs = Math.max(maxEndMs, buff.endMs - originMs);
  }
  for (const state of clipboard.stateOverrides ?? []) {
    maxEndMs = Math.max(maxEndMs, (state.endMs ?? state.startMs) - originMs);
  }
  const durationMs = Math.max(100, Math.min(TIMELINE_MAX_MS, Math.round(maxEndMs)));

  const records = clipboard.records.map(entry => {
    const shifted = clonePlain(entry);
    shifted.timeMs = clampTimeMs(entry.timeMs - originMs);
    if (entry.timeOverrideMs !== undefined) {
      shifted.timeOverrideMs = clampTimeMs(entry.timeOverrideMs - originMs);
    }
    if (shifted.derivedParticle) {
      shifted.derivedParticle = {
        ...shifted.derivedParticle,
        spawnMs: clampTimeMs(shifted.derivedParticle.spawnMs - originMs),
      };
    }
    return shifted;
  });

  const buffs = (clipboard.buffs ?? []).map(entry => {
    const shifted = clonePlain(entry);
    shifted.startMs = clampTimeMs(entry.startMs - originMs);
    shifted.endMs = clampTimeMs(Math.max(shifted.startMs + 1, entry.endMs - originMs));
    return shifted;
  });

  const stateOverrides = (clipboard.stateOverrides ?? []).map(entry => {
    const shifted = clonePlain(entry);
    shifted.startMs = clampTimeMs(entry.startMs - originMs);
    if (entry.endMs !== undefined) {
      shifted.endMs = clampTimeMs(Math.max(shifted.startMs + 1, entry.endMs - originMs));
    }
    return shifted;
  });

  const referencedActorIds = new Set<string>();
  for (const record of records) referencedActorIds.add(record.actor);
  for (const buff of buffs) {
    referencedActorIds.add(buff.actorId);
    if (buff.recipientId !== undefined) referencedActorIds.add(buff.recipientId);
  }
  for (const state of stateOverrides) referencedActorIds.add(state.actor);

  const actors = project.candidate.actors
    .filter(actor => actor.build && referencedActorIds.has(actor.id))
    .map(actor => ({
      actorId: actor.id,
      characterId: actor.build!.character.id,
      name: (actor.name?.trim() || actor.build!.character.identity.name).slice(0, 80),
    }));

  return timelineSnippetSchema.parse({
    id: meta.id,
    accountId: meta.accountId,
    name: meta.name.trim(),
    createdAt: meta.createdAt ?? Date.now(),
    durationMs,
    actors,
    records,
    ...(buffs.length ? { buffs } : {}),
    ...(stateOverrides.length ? { stateOverrides } : {}),
    objectiveSelectedIds: [...(clipboard.objectiveSelectedIds ?? [])],
  });
}

/**
 * Silently inserts a snippet at `targetTimeMs`, remapping actor IDs by exact `(actorId, characterId)`
 * match first and then by `characterId`. Entries referencing absent actors (including buff `recipientId`)
 * are skipped so nothing is applied to the wrong character.
 */
export function pasteTimelineSnippet(
  project: Project,
  snippet: TimelineSnippet,
  targetTimeMs: number,
  options?: { skipValidate?: boolean },
): string[] {
  const actorIdMap = new Map<string, string>();
  const claimedTargetIds = new Set<string>();

  for (const sa of snippet.actors) {
    const exact = project.candidate.actors.find(
      target => target.id === sa.actorId && target.build?.character.id === sa.characterId,
    );
    if (exact) {
      actorIdMap.set(sa.actorId, exact.id);
      claimedTargetIds.add(exact.id);
    }
  }
  for (const sa of snippet.actors) {
    if (actorIdMap.has(sa.actorId)) continue;
    const unclaimed = project.candidate.actors.find(
      target => target.build?.character.id === sa.characterId && !claimedTargetIds.has(target.id),
    );
    if (unclaimed) {
      actorIdMap.set(sa.actorId, unclaimed.id);
      claimedTargetIds.add(unclaimed.id);
      continue;
    }
    const fallback = project.candidate.actors.find(
      target => target.build?.character.id === sa.characterId,
    );
    if (fallback) {
      actorIdMap.set(sa.actorId, fallback.id);
    }
  }

  const mappedRecords = snippet.records
    .filter(record => actorIdMap.has(record.actor))
    .map(record => ({ ...clonePlain(record), actor: actorIdMap.get(record.actor)! }));
  const survivingRecordIds = new Set(mappedRecords.map(record => record.id));

  const mappedBuffs = (snippet.buffs ?? [])
    .filter(buff => actorIdMap.has(buff.actorId) && (buff.recipientId === undefined || actorIdMap.has(buff.recipientId)))
    .map(buff => {
      const cloned = clonePlain(buff);
      cloned.actorId = actorIdMap.get(buff.actorId)!;
      if (cloned.recipientId !== undefined) {
        cloned.recipientId = actorIdMap.get(cloned.recipientId)!;
      }
      return cloned;
    });

  const mappedStates = (snippet.stateOverrides ?? [])
    .filter(state => actorIdMap.has(state.actor))
    .map(state => ({ ...clonePlain(state), actor: actorIdMap.get(state.actor)! }));

  const mappedClipboard: TimelineClipboard = {
    originMs: 0,
    records: mappedRecords,
    ...(mappedBuffs.length ? { buffs: mappedBuffs } : {}),
    ...(mappedStates.length ? { stateOverrides: mappedStates } : {}),
    objectiveSelectedIds: snippet.objectiveSelectedIds.filter(id => survivingRecordIds.has(id)),
  };

  return pasteTimelineRecords(project, mappedClipboard, targetTimeMs, options);
}

/**
 * Repeats the selected records (or the entire axis when `options.ids` is empty/omitted)
 * for `count` cycles spaced by `cycleMs` in a single undoable command.
 */
export function runRepeatTimelineSelection(
  ctx: TimelineBatchContext,
  options: { ids?: ReadonlySet<string>; count: number; cycleMs: number },
): BatchCommandOutcome {
  if (!Number.isFinite(options.count) || !Number.isFinite(options.cycleMs)) {
    return { status: 'noop', createdIds: [], blockedLayers: [], message: '' };
  }
  const targetIds = options.ids && options.ids.size > 0
    ? options.ids
    : collectAllProjectRecordIds(ctx.project);
  if (!targetIds.size) {
    return { status: 'noop', createdIds: [], blockedLayers: [], message: '' };
  }
  const clipboard = copyTimelineRecords(ctx.project, targetIds);
  if (!clipboard) {
    return { status: 'noop', createdIds: [], blockedLayers: [], message: '' };
  }
  const lockedRepeatLayers = editableLayerOrder.filter(layer =>
    ctx.lockedLayers[layer] && hasClipboardLayer(clipboard, layer),
  );
  if (lockedRepeatLayers.length > 0) {
    const allLocked = clipboard.records.every(rec => isRecordOnLockedLayer(rec, ctx.lockedLayers))
      && (!clipboard.buffs?.length || ctx.lockedLayers.buffs)
      && (!clipboard.stateOverrides?.length || ctx.lockedLayers.state);
    return {
      status: 'locked',
      createdIds: [],
      blockedLayers: lockedRepeatLayers,
      message: formatLockedLayerMessage(lockedRepeatLayers, !allLocked),
    };
  }
  const count = Math.max(1, Math.min(10, Math.round(options.count)));
  const cycleMs = Math.max(100, Math.round(options.cycleMs));
  const scratch = cloneTimelineMutableProject(ctx.project);
  const createdIds: string[] = [];
  for (let k = 1; k <= count; k++) {
    createdIds.push(
      ...pasteTimelineRecords(scratch, clipboard, clipboard.originMs + k * cycleMs, { skipValidate: true }),
    );
  }
  if (!createdIds.length) {
    return { status: 'noop', createdIds: [], blockedLayers: [], message: '' };
  }
  const parsed = safeParseProjectEdit(ctx.project, scratch);
  if (!parsed.success) throw parsed.error;
  applyTimelineSnapshot(scratch, parsed.data);
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, scratch, ctx.lockedLayers, impact);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      createdIds: [],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  const survivingIds = collectAllProjectRecordIds(scratch);
  const liveCreatedIds = createdIds.filter(id => survivingIds.has(id));
  ctx.command(draft => applyTimelineSnapshot(draft, scratch), {
    skipSpawn: true,
    skipBuffSpawn: true,
    skipStateSpawn: true,
  });
  ctx.applySelection(liveCreatedIds, liveCreatedIds[0]);
  return {
    status: 'applied',
    createdIds: liveCreatedIds,
    blockedLayers: [],
    message: `已重复 ${count} 轮（新增 ${liveCreatedIds.length} 条记录）`,
  };
}
