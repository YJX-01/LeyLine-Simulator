import { spawnActionChildren, spawnBuffsForRecords } from '@leyline/engine';
import {
  projectSchema,
  type Project,
  type TimelineExpansionConflict,
} from '@leyline/schema';
import { removeTimelineRecord } from '../../workbench/axis-input';
import { addQuickAction, type AddQuickActionParams, type QuickActionResult } from '../actions/timeline-actions';
import { clampTimeMs, TIMELINE_MAX_MS } from '../actions/timeline-scale';
import { moveTimelineBuff, removeTimelineBuff } from '../editing/buff-edit';
import { copyTimelineRecords, type TimelineClipboard } from './clipboard';
import {
  collectDerivedDescendantRecordIds,
  enforceDependentOrder,
  planDeleteRecordsImpact,
  planMoveOrShiftImpact,
  shiftBuffByDelta,
  stripInvalidatedParentCaptures,
} from './grouping';
import {
  collectTimelineDiffAgainstLocks,
  emptyImpact,
  formatLockedLayerMessage,
  isRecordOnLockedLayer,
  recordLayerOf,
  resolveUnlockedSelectionIds,
  type BatchCommandStatus,
  type EditableLayerId,
  type TimelineBatchContext,
} from './layers';

export interface MoveRecordParams {
  recordId: string;
  nextTimeMs: number;
}

export interface DeleteRecordsParams {
  recordIds: ReadonlySet<string>;
}

export interface BatchMoveOutcome {
  status: BatchCommandStatus;
  count: number;
  cascadedCount: number;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export interface BatchDeleteOutcome {
  status: BatchCommandStatus;
  clipboard?: TimelineClipboard;
  count: number;
  cascadedCount: number;
  rewrittenCount: number;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export interface QuickAddOutcome {
  status: BatchCommandStatus;
  result?: QuickActionResult;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export function moveTimelineRecord(project: Project, params: MoveRecordParams): boolean {
  if (project.buffs?.some(entry => entry.id === params.recordId)) {
    return moveTimelineBuff(project, params.recordId, params.nextTimeMs);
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
    if (child.derivedParticle) {
      child.derivedParticle = {
        ...child.derivedParticle,
        spawnMs: clampTimeMs(child.derivedParticle.spawnMs + deltaMs),
      };
    }
  }

  for (const buff of project.buffs ?? []) {
    if (buff.parentId !== undefined && groupRecordIds.has(buff.parentId)) {
      shiftBuffByDelta(buff, deltaMs);
    }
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
  if (!targets.length && !directBuffTargets.length) return false;
  const minTime = Math.min(
    ...targets.map(entry => entry.timeMs),
    ...directBuffTargets.map(entry => entry.startMs),
  );
  const maxTime = Math.max(
    ...targets.map(entry => entry.timeMs),
    ...directBuffTargets.map(entry => entry.endMs),
  );
  const clampedDelta = Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
  if (clampedDelta === 0) return false;

  const movedRecordIds = collectDerivedDescendantRecordIds(
    project.timeline,
    new Set(targets.map(entry => entry.id)),
  );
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
        if (entry.derivedParticle) {
          entry.derivedParticle = {
            ...entry.derivedParticle,
            spawnMs: clampTimeMs(entry.derivedParticle.spawnMs + clampedDelta),
          };
        }
      }
      touchedParentIds.add(entry.derivedFrom.actionRecordId);
    } else {
      if (entry.derivedParticle) {
        entry.derivedParticle = {
          ...entry.derivedParticle,
          spawnMs: clampTimeMs(entry.derivedParticle.spawnMs + clampedDelta),
        };
      }
      if (isActionLike) {
        touchedParentIds.add(entry.id);
      }
    }
  }

  for (const buff of project.buffs ?? []) {
    if (recordIds.has(buff.id) || (buff.parentId !== undefined && movedRecordIds.has(buff.parentId))) {
      shiftBuffByDelta(buff, clampedDelta);
    }
  }

  for (const parentId of touchedParentIds) {
    const parent = project.timeline.find(entry => entry.id === parentId);
    if (parent) stripInvalidatedParentCaptures(project, parentId, parent.timeMs);
  }

  if (targets.length) enforceDependentOrder(project);
  return true;
}

export function deleteTimelineRecords(project: Project, params: DeleteRecordsParams): number {
  const beforeTimeline = project.timeline.length;
  const beforeBuffs = project.buffs?.length ?? 0;
  if (!params.recordIds.size || (beforeTimeline === 0 && beforeBuffs === 0)) return 0;
  for (const id of params.recordIds) {
    if (!removeTimelineBuff(project, id)) {
      removeTimelineRecord(project, id);
    }
  }
  return (beforeTimeline - project.timeline.length) + (beforeBuffs - (project.buffs?.length ?? 0));
}

export function runMoveRecord(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  recordId: string,
  nextTimeMs: number,
): BatchMoveOutcome {
  const buffTarget = ctx.project.buffs?.find(entry => entry.id === recordId);
  if (buffTarget) {
    if (ctx.lockedLayers.buffs) {
      return {
        status: 'locked',
        count: 0,
        cascadedCount: 0,
        blockedLayers: ['buffs'],
        message: formatLockedLayerMessage(['buffs'], false),
      };
    }
    const durationMs = Math.max(1, buffTarget.endMs - buffTarget.startMs);
    const clampedStart = Math.max(0, Math.min(Math.max(0, TIMELINE_MAX_MS - durationMs), Math.round(nextTimeMs)));
    if (clampedStart === buffTarget.startMs) {
      return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
    }
    ctx.command(draft => {
      moveTimelineBuff(draft, recordId, clampedStart);
    }, { skipSpawn: true, skipBuffSpawn: true });
    return { status: 'applied', count: 1, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const target = ctx.project.timeline.find(entry => entry.id === recordId);
  if (!target) return { status: 'empty', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  if (isRecordOnLockedLayer(target, ctx.lockedLayers)) {
    const layer = recordLayerOf(target) as EditableLayerId;
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      blockedLayers: [layer],
      message: formatLockedLayerMessage([layer], false),
    };
  }
  const clampedNext = clampTimeMs(nextTimeMs);
  if (clampedNext === target.timeMs) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const impact = planMoveOrShiftImpact(ctx.project, new Map([[recordId, clampedNext]]), ctx.lockedLayers);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  if (!impact.movedIds.size) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  ctx.command(draft => {
    moveTimelineRecord(draft, { recordId, nextTimeMs: clampedNext });
  }, { skipSpawn: true, skipBuffSpawn: true });
  const cascadedCount = Math.max(0, impact.movedIds.size - (impact.movedIds.has(recordId) ? 1 : 0));
  const message = cascadedCount > 0
    ? `已移动 ${impact.movedIds.size} 条记录（含 ${cascadedCount} 条联动依赖记录）`
    : '';
  return { status: 'applied', count: impact.movedIds.size, cascadedCount, blockedLayers: [], message };
}

export function runBatchShiftSelection(
  ctx: TimelineBatchContext,
  deltaMs: number,
): BatchMoveOutcome {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
    ctx.fallbackSelectedId,
  );
  if (!activeCount) return { status: 'empty', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  if (!unlockedIds.size) {
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      blockedLayers: lockedSelectionLayers,
      message: formatLockedLayerMessage(lockedSelectionLayers, false),
    };
  }
  const targets = ctx.project.timeline.filter(entry => unlockedIds.has(entry.id));
  const buffTargets = (ctx.project.buffs ?? []).filter(entry => unlockedIds.has(entry.id));
  if ((!targets.length && !buffTargets.length) || deltaMs === 0) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const minTime = Math.min(
    ...targets.map(entry => entry.timeMs),
    ...buffTargets.map(entry => entry.startMs),
  );
  const maxTime = Math.max(
    ...targets.map(entry => entry.timeMs),
    ...buffTargets.map(entry => entry.endMs),
  );
  const clampedDelta = Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
  if (clampedDelta === 0) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const directTimeById = new Map<string, number>();
  for (const entry of targets) {
    directTimeById.set(entry.id, clampTimeMs(entry.timeMs + clampedDelta));
  }
  const impact = planMoveOrShiftImpact(ctx.project, directTimeById, ctx.lockedLayers);
  for (const buff of buffTargets) impact.movedIds.add(buff.id);
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  if (!impact.movedIds.size) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  ctx.command(draft => {
    shiftSelectionRecords(draft, unlockedIds, clampedDelta);
  }, { skipSpawn: true, skipBuffSpawn: true });
  let directMovedCount = 0;
  for (const id of unlockedIds) {
    if (impact.movedIds.has(id)) directMovedCount++;
  }
  const cascadedCount = Math.max(0, impact.movedIds.size - directMovedCount);
  const message = cascadedCount > 0
    ? `已平移 ${impact.movedIds.size} 条记录（含 ${cascadedCount} 条联动依赖记录）`
    : `已平移 ${impact.movedIds.size} 条记录`;
  return { status: 'applied', count: impact.movedIds.size, cascadedCount, blockedLayers: [], message };
}

export function runBatchDeleteSelection(
  ctx: TimelineBatchContext,
  mode: 'delete' | 'cut' = 'delete',
): BatchDeleteOutcome {
  const { activeCount, unlockedIds, lockedSelectionLayers } = resolveUnlockedSelectionIds(
    ctx.project,
    ctx.selectedIds,
    ctx.lockedLayers,
    ctx.fallbackSelectedId,
  );
  if (!activeCount) {
    return { status: 'empty', count: 0, cascadedCount: 0, rewrittenCount: 0, blockedLayers: [], message: '' };
  }
  if (!unlockedIds.size) {
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      rewrittenCount: 0,
      blockedLayers: lockedSelectionLayers,
      message: formatLockedLayerMessage(lockedSelectionLayers, false),
    };
  }
  const impact = planDeleteRecordsImpact(ctx.project, unlockedIds, ctx.lockedLayers);
  if (impact.blockedIds.size > 0) {
    const cascaded = [...impact.blockedIds].some(id => !unlockedIds.has(id));
    return {
      status: 'locked',
      count: 0,
      cascadedCount: 0,
      rewrittenCount: 0,
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, cascaded),
    };
  }
  if (!impact.deletedIds.size) {
    return { status: 'noop', count: 0, cascadedCount: 0, rewrittenCount: 0, blockedLayers: [], message: '' };
  }
  let nextSelectedId = '';
  const actualDeleted = impact.deletedIds.size;
  const clipboard = mode === 'cut' ? copyTimelineRecords(ctx.project, impact.deletedIds) : undefined;
  ctx.command(draft => {
    deleteTimelineRecords(draft, { recordIds: impact.deletedIds });
    nextSelectedId = draft.timeline[0]?.id ?? '';
  }, { skipSpawn: true, skipBuffSpawn: true });
  ctx.setSelection([]);
  ctx.setSelectedId(nextSelectedId);
  const directDeletedCount = [...unlockedIds].filter(id => impact.deletedIds.has(id)).length;
  const cascadedCount = Math.max(0, actualDeleted - directDeletedCount);
  const parts: string[] = [];
  if (cascadedCount > 0) parts.push(`含 ${cascadedCount} 条联动依赖记录`);
  if (impact.rewrittenIds.size > 0) parts.push(`同步清理 ${impact.rewrittenIds.size} 条引用`);
  const suffix = parts.length ? `（${parts.join('，')}）` : '';
  return {
    status: 'applied',
    count: actualDeleted,
    ...(clipboard ? { clipboard } : {}),
    cascadedCount,
    rewrittenCount: impact.rewrittenIds.size,
    blockedLayers: [],
    message: `已删除 ${actualDeleted} 条记录${suffix}`,
  };
}

export function runQuickAddAction(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  params: AddQuickActionParams,
): QuickAddOutcome {
  if (ctx.lockedLayers.action) {
    return {
      status: 'locked',
      blockedLayers: ['action'],
      message: formatLockedLayerMessage(['action'], false),
    };
  }
  const effectiveTiming = params.timing ?? ctx.timing;
  const snapshot = JSON.parse(JSON.stringify(ctx.project)) as Project;
  const result = addQuickAction(snapshot, { ...params, timing: effectiveTiming });
  const createdRecord = snapshot.timeline.find(entry => entry.id === result.recordId);
  const spawnDisabled = (effectiveTiming ?? snapshot.timing)?.autoExpand === false;
  if (createdRecord?.kind === 'action' && !spawnDisabled) {
    spawnActionChildren(snapshot, [result.recordId], {
      ...(effectiveTiming ? { timing: effectiveTiming } : {}),
      spawnBuffs: Array.isArray(snapshot.buffs),
    });
  } else if (createdRecord?.kind === 'action' && Array.isArray(snapshot.buffs)) {
    spawnBuffsForRecords(snapshot, [result.recordId]);
  }
  const validated = projectSchema.parse(snapshot);
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, validated, ctx.lockedLayers, impact, 'expanded');
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => {
    if (validated.timing) draft.timing = validated.timing;
    else delete draft.timing;
    draft.timeline = validated.timeline;
    draft.objective = validated.objective;
    if (validated.buffs !== undefined) draft.buffs = validated.buffs;
    else delete draft.buffs;
  }, { skipSpawn: true, skipBuffSpawn: true });
  return {
    status: 'applied',
    result,
    blockedLayers: [],
    message: result.notice ?? '',
  };
}

export function runDeleteRecord(
  ctx: TimelineBatchContext,
  recordId: string,
): BatchDeleteOutcome {
  return runBatchDeleteSelection({
    ...ctx,
    selectedIds: [recordId],
    fallbackSelectedId: undefined,
  });
}
