import { projectSchema, type Project } from '@leyline/schema';
import { removeTimelineRecord } from './axis-input';
import { estimateActionTiming } from './timeline-actions';
import { clampTimeMs, TIMELINE_MAX_MS } from './timeline-scale';
import { nextRecordId } from './workbench-project';

export type EditableLayerId = 'action' | 'damage' | 'energy' | 'state';
export type RecordLayerId = EditableLayerId | 'buffs';
export type FocusLayerId = EditableLayerId | 'buffs' | 'monster';
export type DerivedLayerId = 'buffs' | 'auras' | 'monster';
export type TimelineLayerId = EditableLayerId | DerivedLayerId;

export interface TimelineClipboard {
  originMs: number;
  records: Project['timeline'][number][];
}

export interface BoxBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SelectableItemBox {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function stripSeparatorDot(raw: string): string {
  return raw.replace(/\s+·\s+/g, ' ');
}

export function nextCombatStateId(project: Project): string {
  const existing = new Set((project.combatStates ?? []).map(entry => entry.id));
  let index = existing.size + 1;
  while (existing.has(`state-${index}`)) index++;
  return `state-${index}`;
}

export function createProjectFromTeam(teamName: string, teamProject: Project): Project {
  const next = JSON.parse(JSON.stringify(teamProject)) as Project;
  next.id = crypto.randomUUID();
  next.name = `${teamName} 新轴`;
  next.candidate.id = `${next.id}-candidate`;
  return next;
}

export function recordLayerOf(record: Project['timeline'][number]): RecordLayerId {
  if (record.kind === 'damage') return 'damage';
  if (record.confirmedBuff) return 'buffs';
  if (record.particleSource || (record.kind === 'state-change' && Boolean(record.facts?.currentEnergy) && !record.fieldSwitch)) {
    return 'energy';
  }
  if (record.kind === 'action' || Boolean(record.fieldSwitch)) return 'action';
  return 'state';
}

export function isEditableLayer(layer: TimelineLayerId | RecordLayerId): layer is EditableLayerId {
  return layer === 'action' || layer === 'damage' || layer === 'energy' || layer === 'state';
}

export function sortTimelineRecords(records: readonly Project['timeline'][number][]): Project['timeline'][number][] {
  return [...records].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
}

const editableLayerOrder: readonly EditableLayerId[] = ['action', 'damage', 'energy', 'state'];

const editableLayerLabels: Record<EditableLayerId, string> = {
  action: '动作层',
  damage: '伤害层',
  energy: '充能层',
  state: '状态层',
};

export function isRecordOnLockedLayer(
  record: Project['timeline'][number],
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): boolean {
  const layer = recordLayerOf(record);
  return isEditableLayer(layer) && Boolean(lockedLayers[layer]);
}

function collectBlockedLayers(
  records: readonly Project['timeline'][number][],
  ids: ReadonlySet<string>,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): { blockedIds: Set<string>; blockedLayers: EditableLayerId[] } {
  const blockedIds = new Set<string>();
  const layerSet = new Set<EditableLayerId>();
  for (const record of records) {
    if (!ids.has(record.id)) continue;
    const layer = recordLayerOf(record);
    if (isEditableLayer(layer) && lockedLayers[layer]) {
      blockedIds.add(record.id);
      layerSet.add(layer);
    }
  }
  return {
    blockedIds,
    blockedLayers: editableLayerOrder.filter(layer => layerSet.has(layer)),
  };
}

export function formatLockedLayerMessage(blockedLayers: readonly EditableLayerId[], cascaded: boolean): string {
  const names = blockedLayers.map(layer => editableLayerLabels[layer]).join('、') || '目标图层';
  return cascaded
    ? `已取消操作：联动依赖会影响已锁定的${names}记录`
    : `已取消操作：所选记录所在的${names}已锁定`;
}

function simulateDependentOrder(
  timeline: readonly Project['timeline'][number][],
  positions: Map<string, { timeMs: number; order: number }>,
): void {
  const maxPasses = Math.max(1, timeline.length);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    for (const record of timeline) {
      const current = positions.get(record.id);
      if (!current) continue;
      if (record.particleSource) {
        const source = positions.get(record.particleSource);
        if (source && (current.timeMs < source.timeMs || (current.timeMs === source.timeMs && current.order <= source.order))) {
          const nextTime = clampTimeMs(source.timeMs + 1);
          if (nextTime !== current.timeMs) {
            current.timeMs = nextTime;
            changed = true;
          }
        }
      }
      const captureId = record.damage?.capture?.recordId;
      if (captureId) {
        const source = positions.get(captureId);
        if (source) {
          if (current.timeMs < source.timeMs) {
            const nextTime = clampTimeMs(source.timeMs);
            if (nextTime !== current.timeMs) {
              current.timeMs = nextTime;
              changed = true;
            }
          }
          if (current.timeMs === source.timeMs && current.order <= source.order) {
            const nextOrder = source.order + 1;
            if (nextOrder !== current.order) {
              current.order = nextOrder;
              changed = true;
            }
          }
        }
      }
    }
    if (!changed) break;
  }
}

function enforceDependentOrder(project: Project): void {
  const positions = new Map(project.timeline.map(record => [record.id, { timeMs: record.timeMs, order: record.order }]));
  simulateDependentOrder(project.timeline, positions);
  for (const record of project.timeline) {
    const next = positions.get(record.id);
    if (!next) continue;
    record.timeMs = next.timeMs;
    record.order = next.order;
  }
}

export interface TimelineEditImpact {
  deletedIds: Set<string>;
  movedIds: Set<string>;
  rewrittenIds: Set<string>;
  blockedIds: Set<string>;
  blockedLayers: EditableLayerId[];
}

export function planDeleteRecordsImpact(
  project: Project,
  initialIds: ReadonlySet<string>,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): TimelineEditImpact {
  const existingIds = new Set(project.timeline.map(record => record.id));
  const deletedIds = new Set<string>();
  for (const id of initialIds) {
    if (existingIds.has(id)) deletedIds.add(id);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of project.timeline) {
      if (!deletedIds.has(record.id) && record.particleSource && deletedIds.has(record.particleSource)) {
        deletedIds.add(record.id);
        grew = true;
      }
    }
  }
  const rewrittenIds = new Set<string>();
  for (const record of project.timeline) {
    if (deletedIds.has(record.id)) continue;
    const touchesSummon = Boolean(
      record.summon?.nearby.some(ref => deletedIds.has(ref))
      || (record.summon?.replace !== undefined && deletedIds.has(record.summon.replace)),
    );
    const touchesSource = Boolean(record.sourceEventIds?.some(ref => deletedIds.has(ref)));
    if (touchesSummon || touchesSource) rewrittenIds.add(record.id);
  }
  const affectedIds = new Set<string>([...deletedIds, ...rewrittenIds]);
  const { blockedIds, blockedLayers } = collectBlockedLayers(project.timeline, affectedIds, lockedLayers);
  return {
    deletedIds,
    movedIds: new Set(),
    rewrittenIds,
    blockedIds,
    blockedLayers,
  };
}

export function planMoveOrShiftImpact(
  project: Project,
  directTimeById: ReadonlyMap<string, number>,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): TimelineEditImpact {
  const positions = new Map(project.timeline.map(record => [
    record.id,
    { timeMs: directTimeById.get(record.id) ?? record.timeMs, order: record.order },
  ]));
  simulateDependentOrder(project.timeline, positions);
  const movedIds = new Set<string>();
  for (const record of project.timeline) {
    const next = positions.get(record.id)!;
    if (next.timeMs !== record.timeMs || next.order !== record.order) {
      movedIds.add(record.id);
    }
  }
  const checkIds = new Set<string>([...movedIds, ...directTimeById.keys()]);
  const { blockedIds, blockedLayers } = collectBlockedLayers(project.timeline, checkIds, lockedLayers);
  return {
    deletedIds: new Set(),
    movedIds,
    rewrittenIds: new Set(),
    blockedIds,
    blockedLayers,
  };
}

export interface MoveRecordParams {
  recordId: string;
  nextTimeMs: number;
}

export function moveTimelineRecord(project: Project, params: MoveRecordParams): boolean {
  const target = project.timeline.find(entry => entry.id === params.recordId);
  if (!target) return false;
  const clampedNext = clampTimeMs(params.nextTimeMs);
  if (clampedNext === target.timeMs) return false;
  target.timeMs = clampedNext;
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
  if (!targets.length) return false;
  const minTime = Math.min(...targets.map(entry => entry.timeMs));
  const maxTime = Math.max(...targets.map(entry => entry.timeMs));
  const clampedDelta = Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
  if (clampedDelta === 0) return false;
  for (const entry of targets) {
    entry.timeMs = clampTimeMs(entry.timeMs + clampedDelta);
  }
  enforceDependentOrder(project);
  return true;
}

export interface DeleteRecordsParams {
  recordIds: ReadonlySet<string>;
}

export function deleteTimelineRecords(project: Project, params: DeleteRecordsParams): number {
  const before = project.timeline.length;
  if (!params.recordIds.size || before === 0) return 0;
  for (const id of params.recordIds) {
    removeTimelineRecord(project, id);
  }
  return before - project.timeline.length;
}

export function copyTimelineRecords(project: Project, recordIds: ReadonlySet<string>): TimelineClipboard | null {
  const selected = sortTimelineRecords(project.timeline.filter(entry => recordIds.has(entry.id)));
  if (!selected.length) return null;
  const originMs = selected[0].timeMs;
  return {
    originMs,
    records: selected.map(entry => JSON.parse(JSON.stringify(entry)) as Project['timeline'][number]),
  };
}

export function pasteTimelineRecords(
  project: Project,
  clipboard: TimelineClipboard,
  targetTimeMs: number,
): string[] {
  if (!clipboard.records.length) return [];
  const safeTarget = clampTimeMs(targetTimeMs);
  const validActors = new Set(project.candidate.actors.map(actor => actor.id));

  // Filter valid cloneable records before allocating IDs so skipped records never leave dangling remaps.
  const actorMatched = clipboard.records.filter(source => validActors.has(source.actor));
  const actorMatchedIds = new Set(actorMatched.map(source => source.id));
  const eligible = actorMatched.filter(source => !source.particleSource || actorMatchedIds.has(source.particleSource));
  if (!eligible.length) return [];

  const idMap = new Map<string, string>();
  const existingIds = new Set(project.timeline.map(entry => entry.id));
  const allocateId = () => {
    let candidate = nextRecordId(project);
    let idx = project.timeline.length + idMap.size + 1;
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

  if (!clones.length) return [];
  const nextTimeline = [...project.timeline, ...clones];
  const parsed = projectSchema.parse({ ...project, timeline: nextTimeline });
  project.timeline = parsed.timeline;
  enforceDependentOrder(project);

  if (project.objective.damageIds) {
    for (const entry of clones) {
      if (entry.kind === 'damage' && !project.objective.damageIds.includes(entry.id)) {
        project.objective.damageIds.push(entry.id);
      }
    }
  }

  return clones.map(entry => entry.id);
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
  return pasteTimelineRecords(project, clipboard, maxEndMs);
}

export function selectIdsInBox(items: readonly SelectableItemBox[], box: BoxBounds): string[] {
  const left = Math.min(box.left, box.right);
  const right = Math.max(box.left, box.right);
  const top = Math.min(box.top, box.bottom);
  const bottom = Math.max(box.top, box.bottom);
  return items
    .filter(item => item.right >= left && item.left <= right && item.bottom >= top && item.top <= bottom)
    .map(item => item.id);
}

export function resolveUnlockedSelectionIds(
  project: Project,
  selectedIds: readonly string[],
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
  fallbackId?: string,
): { activeIds: Set<string>; activeCount: number; unlockedIds: Set<string>; lockedSelectionLayers: EditableLayerId[] } {
  const activeIds = new Set(selectedIds.length ? selectedIds : fallbackId ? [fallbackId] : []);
  const unlockedIds = new Set<string>();
  const lockedLayerSet = new Set<EditableLayerId>();
  if (!activeIds.size) return { activeIds, activeCount: 0, unlockedIds, lockedSelectionLayers: [] };
  for (const record of project.timeline) {
    if (!activeIds.has(record.id)) continue;
    const layer = recordLayerOf(record);
    if (isEditableLayer(layer) && lockedLayers[layer]) {
      lockedLayerSet.add(layer);
    } else {
      unlockedIds.add(record.id);
    }
  }
  return {
    activeIds,
    activeCount: activeIds.size,
    unlockedIds,
    lockedSelectionLayers: editableLayerOrder.filter(layer => lockedLayerSet.has(layer)),
  };
}

export interface TimelineBatchContext {
  project: Project;
  selectedIds: readonly string[];
  fallbackSelectedId?: string;
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>;
  customDurations?: Readonly<Record<string, number>>;
  command: (edit: (draft: Project) => void) => void;
  setSelection: (ids: string[]) => void;
  setSelectedId: (id: string) => void;
}

export type BatchCommandStatus = 'empty' | 'noop' | 'locked' | 'applied';

export interface BatchMoveOutcome {
  status: BatchCommandStatus;
  count: number;
  cascadedCount: number;
  blockedLayers: EditableLayerId[];
  message: string;
}

export interface BatchDeleteOutcome {
  status: BatchCommandStatus;
  count: number;
  cascadedCount: number;
  rewrittenCount: number;
  blockedLayers: EditableLayerId[];
  message: string;
}

export interface BatchCloneOutcome {
  status: BatchCommandStatus;
  clonedIds: string[];
  blockedLayers: EditableLayerId[];
  message: string;
}

export function runMoveRecord(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'command'>,
  recordId: string,
  nextTimeMs: number,
): BatchMoveOutcome {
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
  });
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
  if (!targets.length || deltaMs === 0) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const minTime = Math.min(...targets.map(entry => entry.timeMs));
  const maxTime = Math.max(...targets.map(entry => entry.timeMs));
  const clampedDelta = Math.max(-minTime, Math.min(TIMELINE_MAX_MS - maxTime, Math.round(deltaMs)));
  if (clampedDelta === 0) {
    return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
  }
  const directTimeById = new Map<string, number>();
  for (const entry of targets) {
    directTimeById.set(entry.id, clampTimeMs(entry.timeMs + clampedDelta));
  }
  const impact = planMoveOrShiftImpact(ctx.project, directTimeById, ctx.lockedLayers);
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
  });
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
  let clonedIds: string[] = [];
  ctx.command(draft => {
    clonedIds = cloneTimelineSelection(draft, unlockedIds, ctx.customDurations);
  });
  if (clonedIds.length) {
    ctx.setSelection(clonedIds);
    ctx.setSelectedId(clonedIds[0]);
  }
  return {
    status: 'applied',
    clonedIds,
    blockedLayers: [],
    message: clonedIds.length ? `已克隆 ${clonedIds.length} 条记录` : '',
  };
}

export function runBatchDeleteSelection(
  ctx: TimelineBatchContext,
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
  let actualDeleted = 0;
  ctx.command(draft => {
    actualDeleted = deleteTimelineRecords(draft, { recordIds: impact.deletedIds });
    nextSelectedId = draft.timeline[0]?.id ?? '';
  });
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
    cascadedCount,
    rewrittenCount: impact.rewrittenIds.size,
    blockedLayers: [],
    message: `已删除 ${actualDeleted} 条记录${suffix}`,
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
