import { clonePlain, spawnActionChildren, spawnBuffsForRecords, spawnStatesForRecords } from '@leyline/engine';
import type { Project, StateOverride, TimelineBuff } from '@leyline/schema';
import { removeTimelineRecord } from '../../../../entities/combat/project/mutations';
import {
  addQuickAction,
  clampBuffWindow,
  clampTimeMs,
  collectTimelineDiffAgainstLocks,
  emptyImpact,
  formatLockedLayerMessage,
  isRecordOnLockedLayer,
  recordLayerOf,
  removeTimelineBuff,
  resolveUnlockedSelectionIds,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type TimelineBatchContext,
  type TimelineClipboard,
} from '../../../../entities/project/timeline';
import { removeStateOverride } from '../editing/state-override';
import { copyTimelineRecords } from './clipboard';
import {
  applyTimelineSnapshot,
  cloneTimelineMutableProject,
  collectDerivedDescendantRecordIds,
  enforceDependentOrder,
  planDeleteRecordsImpact,
  planMoveOrShiftImpact,
  shiftStateOverrideByDelta,
  stripInvalidatedParentCaptures,
  upsertStateOverrideBatch,
  upsertTimelineBuffBatch,
} from './grouping';

function shiftBuffCopy(buff: TimelineBuff, deltaMs: number): TimelineBuff {
  const { startMs, endMs } = clampBuffWindow(buff.startMs + deltaMs, buff.endMs - buff.startMs);
  return { ...buff, startMs, endMs };
}

function shiftDerivedParticle(record: Project['timeline'][number], deltaMs: number): void {
  if (!record.derivedParticle) return;
  record.derivedParticle = {
    ...record.derivedParticle,
    spawnMs: clampTimeMs(record.derivedParticle.spawnMs + deltaMs),
  };
}

function clampSelectionDelta(
  targets: readonly Project['timeline'][number][],
  buffTargets: readonly NonNullable<Project['buffs']>[number][],
  stateTargets: readonly StateOverride[],
  deltaMs: number,
): number {
  const minTime = Math.min(
    ...targets.map(entry => entry.timeMs),
    ...buffTargets.map(entry => entry.startMs),
    ...stateTargets.map(entry => entry.startMs),
  );
  const maxTime = Math.max(
    ...targets.map(entry => entry.timeMs),
    ...buffTargets.map(entry => entry.endMs),
    ...stateTargets.map(entry => entry.endMs ?? entry.startMs),
  );
  return Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
}

function moveResult(
  status: 'empty' | 'noop' | 'locked' | 'applied',
  count = 0,
  cascadedCount = 0,
  blockedLayers: EditableLayerId[] = [],
  message = '',
) {
  return { status, count, cascadedCount, blockedLayers, message };
}

function lockedMoveResult(blockedLayers: EditableLayerId[], cascaded: boolean) {
  return moveResult('locked', 0, 0, blockedLayers, formatLockedLayerMessage(blockedLayers, cascaded));
}

function deleteResult(
  status: 'empty' | 'noop' | 'locked' | 'applied',
  extra?: {
    count?: number;
    cascadedCount?: number;
    rewrittenCount?: number;
    blockedLayers?: EditableLayerId[];
    message?: string;
    clipboard?: TimelineClipboard;
  },
) {
  return {
    status,
    count: extra?.count ?? 0,
    ...(extra?.clipboard ? { clipboard: extra.clipboard } : {}),
    cascadedCount: extra?.cascadedCount ?? 0,
    rewrittenCount: extra?.rewrittenCount ?? 0,
    blockedLayers: extra?.blockedLayers ?? [],
    message: extra?.message ?? '',
  };
}

export function moveTimelineRecord(project: Project, params: { recordId: string; nextTimeMs: number }): boolean {
  const buffTarget = project.buffs?.find(entry => entry.id === params.recordId);
  if (buffTarget) {
    const shifted = shiftBuffCopy(buffTarget, params.nextTimeMs - buffTarget.startMs);
    if (shifted.startMs === buffTarget.startMs && shifted.endMs === buffTarget.endMs) return false;
    upsertTimelineBuffBatch(project, [shifted], new Set([buffTarget.id]));
    return true;
  }
  const stateTarget = project.stateOverrides?.find(entry => entry.id === params.recordId);
  if (stateTarget) {
    const shifted = shiftStateOverrideByDelta(stateTarget, params.nextTimeMs - stateTarget.startMs);
    if (shifted.startMs === stateTarget.startMs && shifted.endMs === stateTarget.endMs) return false;
    upsertStateOverrideBatch(project, [shifted], new Set([stateTarget.id]));
    return true;
  }
  const target = project.timeline.find(entry => entry.id === params.recordId);
  if (!target) return false;
  const clampedNext = clampTimeMs(params.nextTimeMs);
  if (clampedNext === target.timeMs) return false;
  const deltaMs = clampedNext - target.timeMs;
  target.timeMs = clampedNext;

  const groupRecordIds = collectDerivedDescendantRecordIds(project.timeline, new Set([target.id]));
  const isActionLike = target.kind === 'action' || Boolean(target.fieldSwitch);

  if (target.provenance === 'derived' && target.derivedFrom) {
    target.timeOverrideMs = clampedNext;
  }

  for (const child of project.timeline) {
    if (child.id === target.id || !groupRecordIds.has(child.id)) continue;
    child.timeMs = clampTimeMs(child.timeMs + deltaMs);
    if (child.timeOverrideMs !== undefined) {
      child.timeOverrideMs = clampTimeMs(child.timeOverrideMs + deltaMs);
    }
    shiftDerivedParticle(child, deltaMs);
  }

  const movingBuffs = (project.buffs ?? []).filter(
    entry => entry.parentId !== undefined && groupRecordIds.has(entry.parentId),
  );
  if (movingBuffs.length) {
    upsertTimelineBuffBatch(
      project,
      movingBuffs.map(entry => shiftBuffCopy(entry, deltaMs)),
      new Set(movingBuffs.map(entry => entry.id)),
    );
  }

  const movingStates = (project.stateOverrides ?? []).filter(
    entry => entry.parentId !== undefined && groupRecordIds.has(entry.parentId),
  );
  if (movingStates.length) {
    upsertStateOverrideBatch(
      project,
      movingStates.map(entry => shiftStateOverrideByDelta(entry, deltaMs)),
      new Set(movingStates.map(entry => entry.id)),
    );
  }

  if (target.provenance === 'derived' && target.derivedFrom) {
    const parent = project.timeline.find(entry => entry.id === target.derivedFrom!.actionRecordId);
    if (parent && clampedNext < parent.timeMs) {
      stripInvalidatedParentCaptures(project, parent.id, parent.timeMs);
    }
  } else if (isActionLike) {
    stripInvalidatedParentCaptures(project, target.id, clampedNext);
  }
  enforceDependentOrder(project);
  return true;
}

export function shiftSelectionRecords(
  project: Project,
  recordIds: ReadonlySet<string>,
  deltaMs: number,
): boolean {
  if (!recordIds.size || deltaMs === 0) return false;
  const targets = project.timeline.filter(entry => recordIds.has(entry.id));
  const directBuffTargets = (project.buffs ?? []).filter(entry => recordIds.has(entry.id));
  const directStateTargets = (project.stateOverrides ?? []).filter(entry => recordIds.has(entry.id));
  if (!targets.length && !directBuffTargets.length && !directStateTargets.length) return false;

  const movedRecordIds = collectDerivedDescendantRecordIds(
    project.timeline,
    new Set(targets.map(entry => entry.id)),
  );
  const movingBuffs = (project.buffs ?? []).filter(
    entry => recordIds.has(entry.id) || (entry.parentId !== undefined && movedRecordIds.has(entry.parentId)),
  );
  const movingStates = (project.stateOverrides ?? []).filter(
    entry => recordIds.has(entry.id) || (entry.parentId !== undefined && movedRecordIds.has(entry.parentId)),
  );
  const clampedDelta = clampSelectionDelta(targets, movingBuffs, movingStates, deltaMs);
  if (clampedDelta === 0) return false;
  const touchedParentIds = new Set<string>();

  for (const entry of project.timeline) {
    if (!movedRecordIds.has(entry.id)) continue;
    entry.timeMs = clampTimeMs(entry.timeMs + clampedDelta);
    const isActionLike = entry.kind === 'action' || Boolean(entry.fieldSwitch);
    if (entry.derivedFrom) {
      const parentMoved = movedRecordIds.has(entry.derivedFrom.actionRecordId);
      if (!parentMoved) {
        if (entry.provenance === 'derived') entry.timeOverrideMs = entry.timeMs;
      } else {
        if (entry.timeOverrideMs !== undefined) {
          entry.timeOverrideMs = clampTimeMs(entry.timeOverrideMs + clampedDelta);
        }
        shiftDerivedParticle(entry, clampedDelta);
      }
      touchedParentIds.add(entry.derivedFrom.actionRecordId);
    } else {
      shiftDerivedParticle(entry, clampedDelta);
      if (isActionLike) touchedParentIds.add(entry.id);
    }
  }

  if (movingBuffs.length) {
    upsertTimelineBuffBatch(
      project,
      movingBuffs.map(entry => shiftBuffCopy(entry, clampedDelta)),
      new Set(movingBuffs.map(entry => entry.id)),
    );
  }

  if (movingStates.length) {
    upsertStateOverrideBatch(
      project,
      movingStates.map(entry => shiftStateOverrideByDelta(entry, clampedDelta)),
      new Set(movingStates.map(entry => entry.id)),
    );
  }

  for (const parentId of touchedParentIds) {
    const parent = project.timeline.find(entry => entry.id === parentId);
    if (parent) stripInvalidatedParentCaptures(project, parentId, parent.timeMs);
  }

  if (targets.length) enforceDependentOrder(project);
  return true;
}

export function deleteTimelineRecords(project: Project, params: { recordIds: ReadonlySet<string> }): number {
  const beforeTimeline = project.timeline.length;
  const beforeBuffs = project.buffs?.length ?? 0;
  const beforeStates = project.stateOverrides?.length ?? 0;
  if (!params.recordIds.size || (beforeTimeline === 0 && beforeBuffs === 0 && beforeStates === 0)) return 0;
  for (const id of params.recordIds) {
    if (!removeTimelineBuff(project, id) && !removeStateOverride(project, id)) {
      removeTimelineRecord(project, id);
    }
  }
  return (
    (beforeTimeline - project.timeline.length)
    + (beforeBuffs - (project.buffs?.length ?? 0))
    + (beforeStates - (project.stateOverrides?.length ?? 0))
  );
}

export function runMoveRecord(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  recordId: string,
  nextTimeMs: number,
) {
  const buffTarget = ctx.project.buffs?.find(entry => entry.id === recordId);
  if (buffTarget) {
    if (ctx.lockedLayers.buffs) return lockedMoveResult(['buffs'], false);
    const { startMs: clampedStart } = clampBuffWindow(nextTimeMs, buffTarget.endMs - buffTarget.startMs);
    if (clampedStart === buffTarget.startMs) return moveResult('noop');
    ctx.command(draft => {
      moveTimelineRecord(draft, { recordId, nextTimeMs: clampedStart });
    }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
    return moveResult('applied', 1);
  }
  const stateTarget = ctx.project.stateOverrides?.find(entry => entry.id === recordId);
  if (stateTarget) {
    if (ctx.lockedLayers.state) return lockedMoveResult(['state'], false);
    const shifted = shiftStateOverrideByDelta(stateTarget, nextTimeMs - stateTarget.startMs);
    if (shifted.startMs === stateTarget.startMs && shifted.endMs === stateTarget.endMs) return moveResult('noop');
    ctx.command(draft => {
      moveTimelineRecord(draft, { recordId, nextTimeMs });
    }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
    return moveResult('applied', 1);
  }
  const target = ctx.project.timeline.find(entry => entry.id === recordId);
  if (!target) return moveResult('empty');
  if (isRecordOnLockedLayer(target, ctx.lockedLayers)) {
    return lockedMoveResult([recordLayerOf(target) as EditableLayerId], false);
  }
  const clampedNext = clampTimeMs(nextTimeMs);
  if (clampedNext === target.timeMs) return moveResult('noop');
  const impact = planMoveOrShiftImpact(ctx.project, new Map([[recordId, clampedNext]]), ctx.lockedLayers);
  if (impact.blockedIds.size > 0) return lockedMoveResult(impact.blockedLayers, true);
  if (!impact.movedIds.size) return moveResult('noop');
  ctx.command(draft => {
    moveTimelineRecord(draft, { recordId, nextTimeMs: clampedNext });
  }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
  const cascadedCount = Math.max(0, impact.movedIds.size - (impact.movedIds.has(recordId) ? 1 : 0));
  const message = cascadedCount > 0
    ? `已移动 ${impact.movedIds.size} 条记录（含 ${cascadedCount} 条联动依赖记录）`
    : '';
  return moveResult('applied', impact.movedIds.size, cascadedCount, [], message);
}

export function runBatchShiftSelection(
  ctx: TimelineBatchContext,
  deltaMs: number,
) {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
  );
  if (!activeCount) return moveResult('empty');
  if (!unlockedIds.size) return lockedMoveResult(lockedSelectionLayers, false);
  const targets = ctx.project.timeline.filter(entry => unlockedIds.has(entry.id));
  const buffTargets = (ctx.project.buffs ?? []).filter(entry => unlockedIds.has(entry.id));
  const stateTargets = (ctx.project.stateOverrides ?? []).filter(entry => unlockedIds.has(entry.id));
  if ((!targets.length && !buffTargets.length && !stateTargets.length) || deltaMs === 0) return moveResult('noop');
  const movedRecordIds = collectDerivedDescendantRecordIds(
    ctx.project.timeline,
    new Set(targets.map(entry => entry.id)),
  );
  const allStateTargets = (ctx.project.stateOverrides ?? []).filter(
    entry => unlockedIds.has(entry.id) || (entry.parentId !== undefined && movedRecordIds.has(entry.parentId)),
  );
  const clampedDelta = clampSelectionDelta(targets, buffTargets, allStateTargets, deltaMs);
  if (clampedDelta === 0) return moveResult('noop');
  const directTimeById = new Map<string, number>();
  for (const entry of targets) {
    directTimeById.set(entry.id, clampTimeMs(entry.timeMs + clampedDelta));
  }
  for (const state of stateTargets) {
    const shifted = shiftStateOverrideByDelta(state, clampedDelta);
    directTimeById.set(state.id, shifted.startMs);
  }
  const impact = planMoveOrShiftImpact(ctx.project, directTimeById, ctx.lockedLayers);
  for (const buff of buffTargets) impact.movedIds.add(buff.id);
  for (const state of stateTargets) {
    const shifted = shiftStateOverrideByDelta(state, clampedDelta);
    if (shifted.startMs !== state.startMs || shifted.endMs !== state.endMs) {
      impact.movedIds.add(state.id);
    }
  }
  if (impact.blockedIds.size > 0) return lockedMoveResult(impact.blockedLayers, true);
  if (!impact.movedIds.size) return moveResult('noop');
  ctx.command(draft => {
    shiftSelectionRecords(draft, unlockedIds, clampedDelta);
  }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
  let directMovedCount = 0;
  for (const id of unlockedIds) {
    if (impact.movedIds.has(id)) directMovedCount++;
  }
  const cascadedCount = Math.max(0, impact.movedIds.size - directMovedCount);
  const message = cascadedCount > 0
    ? `已平移 ${impact.movedIds.size} 条记录（含 ${cascadedCount} 条联动依赖记录）`
    : `已平移 ${impact.movedIds.size} 条记录`;
  return moveResult('applied', impact.movedIds.size, cascadedCount, [], message);
}

export function runBatchDeleteSelection(
  ctx: TimelineBatchContext,
  mode: 'delete' | 'cut' = 'delete',
) {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
  );
  if (!activeCount) return deleteResult('empty');
  if (!unlockedIds.size) {
    return deleteResult('locked', {
      blockedLayers: lockedSelectionLayers,
      message: formatLockedLayerMessage(lockedSelectionLayers, false),
    });
  }
  const impact = planDeleteRecordsImpact(ctx.project, unlockedIds, ctx.lockedLayers);
  if (impact.blockedIds.size > 0) {
    const cascaded = [...impact.blockedIds].some(id => !unlockedIds.has(id));
    return deleteResult('locked', {
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, cascaded),
    });
  }
  if (!impact.deletedIds.size) return deleteResult('noop');
  let nextSelectedId = '';
  const actualDeleted = impact.deletedIds.size;
  const clipboard = mode === 'cut' ? copyTimelineRecords(ctx.project, impact.deletedIds) : undefined;
  ctx.command(draft => {
    deleteTimelineRecords(draft, { recordIds: impact.deletedIds });
    nextSelectedId = draft.timeline[0]?.id ?? '';
  }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
  ctx.applySelection([], nextSelectedId);
  const directDeletedCount = [...unlockedIds].filter(id => impact.deletedIds.has(id)).length;
  const cascadedCount = Math.max(0, actualDeleted - directDeletedCount);
  const parts: string[] = [];
  if (cascadedCount > 0) parts.push(`含 ${cascadedCount} 条联动依赖记录`);
  if (impact.rewrittenIds.size > 0) parts.push(`同步清理 ${impact.rewrittenIds.size} 条引用`);
  const suffix = parts.length ? `（${parts.join('，')}）` : '';
  return deleteResult('applied', {
    count: actualDeleted,
    clipboard: clipboard ?? undefined,
    cascadedCount,
    rewrittenCount: impact.rewrittenIds.size,
    message: `已删除 ${actualDeleted} 条记录${suffix}`,
  });
}

export function runQuickAddAction(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  params: Parameters<typeof addQuickAction>[1],
  holdDurationMs?: number,
) {
  if (ctx.lockedLayers.action) {
    return {
      status: 'locked',
      blockedLayers: ['action'],
      message: formatLockedLayerMessage(['action'], false),
    };
  }
  const effectiveTiming = ctx.timing;
  const scratch = cloneTimelineMutableProject(ctx.project);
  if (effectiveTiming) scratch.timing = clonePlain(effectiveTiming);
  const result = addQuickAction(scratch, params, holdDurationMs);
  const createdRecord = scratch.timeline.find(entry => entry.id === result.recordId);
  const spawnDisabled = (effectiveTiming ?? scratch.timing)?.autoExpand === false;
  if (createdRecord?.kind === 'action' && !spawnDisabled) {
    if (result.switchRecordId) {
      spawnStatesForRecords(scratch, [result.switchRecordId]);
    }
    spawnActionChildren(scratch, [result.recordId], {
      ...(effectiveTiming ? { timing: effectiveTiming } : {}),
      spawnBuffs: Array.isArray(scratch.buffs),
    });
  } else if (createdRecord?.kind === 'action') {
    if (Array.isArray(scratch.buffs)) {
      spawnBuffsForRecords(scratch, [result.recordId]);
    }
    const addedIds = result.switchRecordId ? [result.switchRecordId, result.recordId] : [result.recordId];
    spawnStatesForRecords(scratch, addedIds);
  } else if (result.switchRecordId) {
    spawnStatesForRecords(scratch, [result.switchRecordId]);
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, scratch, ctx.lockedLayers, impact, 'expanded');
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyTimelineSnapshot(draft, scratch), {
    skipSpawn: true,
    skipBuffSpawn: true,
    skipStateSpawn: true,
  });
  return {
    status: 'applied',
    result,
    blockedLayers: [],
    message: result.notice ?? '',
  };
}
