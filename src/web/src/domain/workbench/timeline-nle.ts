import { DEFAULT_COMBAT_BASELINE } from '@leyline/schema';
import { expandTimelineActions, type ExpandTimelineOptions } from '@leyline/engine';
import {
  canonicalJson,
  projectSchema,
  type Project,
  type ProjectTimingSettings,
  type TimelineBuff,
  type TimelineExpansionConflict,
  type TimelineScheduleReport,
} from '@leyline/schema';
import { collectCascadeDeletedRecordIds, defaultEnemy, removeTimelineRecord } from './axis-input';
import { hydrateProjectActionStates } from './action-states-hydration';
import { addQuickAction, estimateActionTiming, type AddQuickActionParams, type QuickActionResult } from './timeline-actions';
import { clampTimeMs, TIMELINE_MAX_MS } from './timeline-scale';
import {
  editTimelineRecord,
  moveTimelineBuff,
  nextTimelineBuffId,
  removeTimelineBuff,
  type TimelineRecordEdit,
} from './timeline-record-edit';
import { newAxisTiming } from './project-timing';
import { nextRecordId } from './workbench-project';

export { hydrateProjectActionStates } from './action-states-hydration';

export function shouldAutoExpandProject(
  project: Pick<Project, 'timing'>,
  timingOverride?: ProjectTimingSettings,
): boolean {
  return Boolean((timingOverride ?? project.timing)?.autoExpand);
}

export type EditableLayerId = 'action' | 'damage' | 'energy' | 'state';
export type RecordLayerId = EditableLayerId | 'buffs';
export type FocusLayerId = EditableLayerId | 'buffs' | 'monster';
export type DerivedLayerId = 'buffs' | 'auras' | 'monster';
export type TimelineLayerId = EditableLayerId | DerivedLayerId;

export interface TimelineClipboard {
  originMs: number;
  records: Project['timeline'][number][];
  buffs?: TimelineBuff[];
  /** Source damage IDs counted toward the objective at copy time. */
  objectiveSelectedIds?: string[];
  suppressedDerivedSlots?: Project['suppressedDerivedSlots'];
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

export function createProjectFromTeam(
  teamName: string,
  teamProject: Project,
  defaultTiming?: ProjectTimingSettings,
): Project {
  const next = JSON.parse(JSON.stringify(teamProject)) as Project;
  next.id = crypto.randomUUID();
  next.name = `${teamName} 新轴`;
  next.candidate.id = `${next.id}-candidate`;
  next.enemy ??= defaultEnemy(100);
  next.combatBaseline ??= { ...DEFAULT_COMBAT_BASELINE };
  next.buffs = Array.isArray(next.buffs) ? next.buffs : [];
  next.timing = newAxisTiming(defaultTiming ?? next.timing);
  if (!defaultTiming) next.timing.autoExpand = true;
  return next;
}

/** Creates an independent axis project from a saved team and attaches official character-actions data. */
export async function prepareProjectFromTeam(
  teamName: string,
  teamProject: Project,
  defaultTiming?: ProjectTimingSettings,
): Promise<Project> {
  const next = createProjectFromTeam(teamName, teamProject, defaultTiming);
  return hydrateProjectActionStates(next);
}

export function planExpandProjectActions(
  project: Project,
  options?: ExpandTimelineOptions,
): { project: Project; schedule: TimelineScheduleReport } {
  return expandSnapshot(JSON.parse(JSON.stringify(project)) as Project, options);
}

function expandSnapshot(
  plainSnapshot: Project,
  options?: ExpandTimelineOptions,
) {
  if (options?.timing) {
    plainSnapshot.timing = { ...options.timing, delaysMs: { ...options.timing.delaysMs } };
  }
  const expanded = expandTimelineActions(plainSnapshot, { ...options, cloneInput: false });
  if (expanded.schedule.conflicts.length > 0) {
    return { project: plainSnapshot, schedule: expanded.schedule };
  }
  const validated = projectSchema.parse(expanded.project);
  return { project: validated, schedule: expanded.schedule };
}

export function expandProjectActions(
  project: Project,
  options?: ExpandTimelineOptions,
): TimelineScheduleReport {
  const { project: validated, schedule } = planExpandProjectActions(project, options);
  if (schedule.conflicts.length === 0) {
    applyExpandedTimeline(project, validated);
  }
  return schedule;
}

export function applyExpandedTimeline(project: Project, validated: Project): void {
  if (validated.timing) project.timing = validated.timing;
  else delete project.timing;
  project.definitions = validated.definitions;
  project.timeline = validated.timeline;
  project.objective = validated.objective;
  if (validated.buffs !== undefined) project.buffs = validated.buffs;
  else delete project.buffs;
  if (validated.suppressedDerivedSlots) project.suppressedDerivedSlots = validated.suppressedDerivedSlots;
  else delete project.suppressedDerivedSlots;
}

export function recordLayerOf(record: Project['timeline'][number]): RecordLayerId {
  if (record.kind === 'damage') return 'damage';
  if (record.confirmedBuff) return 'buffs';
  if (record.particleSource || record.derivedParticle || (record.kind === 'state-change' && Boolean(record.facts?.currentEnergy) && !record.fieldSwitch)) {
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

export function formatExpansionConflictMessage(conflicts: readonly TimelineExpansionConflict[]): string {
  if (!conflicts.length) return '';
  const first = conflicts[0];
  const suffix = conflicts.length > 1 ? `（另有 ${conflicts.length - 1} 处冲突）` : '';
  return `已取消操作：重展开会导致引用冲突——${first.message}${suffix}`;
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
          } else if (current.order <= source.order) {
            current.order = source.order + 1;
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
  conflicts?: TimelineExpansionConflict[];
}

function collectDerivedDescendantRecordIds(
  timeline: readonly Project['timeline'][number][],
  seedIds: ReadonlySet<string>,
): Set<string> {
  const all = new Set<string>(seedIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of timeline) {
      if (all.has(record.id)) continue;
      if (record.derivedFrom && all.has(record.derivedFrom.actionRecordId)) {
        all.add(record.id);
        grew = true;
      }
    }
  }
  return all;
}

function shiftBuffByDelta(buff: TimelineBuff, deltaMs: number): boolean {
  const durationMs = Math.max(1, buff.endMs - buff.startMs);
  const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
  const nextStart = Math.max(0, Math.min(maxStart, Math.round(buff.startMs + deltaMs)));
  const nextEnd = clampTimeMs(Math.max(nextStart + 1, nextStart + durationMs));
  if (nextStart === buff.startMs && nextEnd === buff.endMs) return false;
  buff.startMs = nextStart;
  buff.endMs = nextEnd;
  return true;
}

export function planDeleteRecordsImpact(
  project: Project,
  initialIds: ReadonlySet<string>,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
): TimelineEditImpact {
  const existingIds = new Set(project.timeline.map(record => record.id));
  const deletedIds = collectCascadeDeletedRecordIds(
    project.timeline,
    [...initialIds].filter(id => existingIds.has(id)),
  );
  for (const buff of project.buffs ?? []) {
    if (initialIds.has(buff.id) || (buff.parentId !== undefined && deletedIds.has(buff.parentId))) {
      deletedIds.add(buff.id);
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
    const touchesCapture = Boolean(record.damage?.capture?.recordId && deletedIds.has(record.damage.capture.recordId));
    if (touchesSummon || touchesSource || touchesCapture) rewrittenIds.add(record.id);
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
  const originalTimeById = new Map(project.timeline.map(record => [record.id, record.timeMs]));
  const positions = new Map(project.timeline.map(record => [
    record.id,
    { timeMs: directTimeById.get(record.id) ?? record.timeMs, order: record.order },
  ]));
  const deltaByRecordId = new Map<string, number>();
  for (const [id, nextMs] of directTimeById.entries()) {
    const orig = originalTimeById.get(id);
    if (orig !== undefined && nextMs !== orig) {
      deltaByRecordId.set(id, nextMs - orig);
    }
  }
  // All derived descendants (including manually spaced ones with timeOverrideMs) follow their moved parent.
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of project.timeline) {
      if (directTimeById.has(record.id) || deltaByRecordId.has(record.id)) continue;
      const parentId = record.derivedFrom?.actionRecordId;
      if (!parentId) continue;
      const parentDelta = deltaByRecordId.get(parentId);
      if (parentDelta !== undefined && parentDelta !== 0) {
        deltaByRecordId.set(record.id, parentDelta);
        const pos = positions.get(record.id)!;
        pos.timeMs = clampTimeMs(pos.timeMs + parentDelta);
        grew = true;
      }
    }
  }
  simulateDependentOrder(project.timeline, positions);
  const movedIds = new Set<string>();
  for (const record of project.timeline) {
    const next = positions.get(record.id)!;
    if (next.timeMs !== record.timeMs || next.order !== record.order) {
      movedIds.add(record.id);
    }
  }
  for (const buff of project.buffs ?? []) {
    if (buff.parentId === undefined) continue;
    const parentDelta = deltaByRecordId.get(buff.parentId);
    if (parentDelta !== undefined && parentDelta !== 0) {
      const durationMs = Math.max(1, buff.endMs - buff.startMs);
      const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
      const nextStart = Math.max(0, Math.min(maxStart, Math.round(buff.startMs + parentDelta)));
      const nextEnd = clampTimeMs(Math.max(nextStart + 1, nextStart + durationMs));
      if (nextStart !== buff.startMs || nextEnd !== buff.endMs) {
        movedIds.add(buff.id);
      }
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

function applyTimingOverride(project: Project, id: string, edit: Extract<TimelineRecordEdit, { field: 'durationOverrideMs' | 'resetTimeOverride' }>) {
  const draft: Project = JSON.parse(JSON.stringify(project));
  editTimelineRecord(draft, id, edit);
  if (shouldAutoExpandProject(draft)) {
    const { project: expanded, schedule } = expandSnapshot(draft);
    if (schedule.conflicts.length) throw new Error(formatExpansionConflictMessage(schedule.conflicts));
    applyExpandedTimeline(project, expanded);
  } else {
    applyExpandedTimeline(project, projectSchema.parse(draft));
  }
  return true;
}

export function updateActionDurationOverride(
  project: Project,
  recordId: string,
  durationOverrideMs: number | undefined,
): boolean {
  const target = project.timeline.find(entry => entry.id === recordId);
  if (!target || recordLayerOf(target) !== 'action') return false;
  const value = durationOverrideMs === undefined ? undefined : clampTimeMs(durationOverrideMs);
  return target.durationOverrideMs !== value && applyTimingOverride(project, recordId, { field: 'durationOverrideMs', value });
}

export function resetDerivedTimeOverride(project: Project, recordId: string): boolean {
  const target = project.timeline.find(entry => entry.id === recordId);
  if (!target?.derivedFrom || target.timeOverrideMs === undefined) return false;
  return applyTimingOverride(project, recordId, { field: 'resetTimeOverride' });
}

function stripInvalidatedParentCaptures(project: Project, parentActionId: string, parentTimeMs: number): void {
  for (const child of project.timeline) {
    if (child.timeMs >= parentTimeMs) continue;
    if (child.damage?.capture?.recordId === parentActionId) {
      delete child.damage.capture;
    }
    if (child.provenance === 'derived' && child.derivedFrom?.actionRecordId === parentActionId && child.sourceEventIds?.includes(parentActionId)) {
      child.sourceEventIds = child.sourceEventIds.filter(ref => ref !== parentActionId);
      if (!child.sourceEventIds.length) delete child.sourceEventIds;
    }
  }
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
      } else if (entry.timeOverrideMs !== undefined) {
        entry.timeOverrideMs = clampTimeMs(entry.timeOverrideMs + clampedDelta);
      }
      touchedParentIds.add(entry.derivedFrom.actionRecordId);
    } else if (isActionLike) {
      touchedParentIds.add(entry.id);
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

export interface DeleteRecordsParams {
  recordIds: ReadonlySet<string>;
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

export function copyTimelineRecords(project: Project, recordIds: ReadonlySet<string>): TimelineClipboard | null {
  const selected = sortTimelineRecords(project.timeline.filter(entry => recordIds.has(entry.id)));
  const groupRecordIds = collectDerivedDescendantRecordIds(
    project.timeline,
    new Set(selected.map(entry => entry.id)),
  );
  const selectedBuffs = (project.buffs ?? [])
    .filter(entry => recordIds.has(entry.id) || (entry.parentId !== undefined && groupRecordIds.has(entry.parentId)))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
  if (!selected.length && !selectedBuffs.length) return null;
  const originMs = Math.min(
    ...(selected.length ? [selected[0].timeMs] : []),
    ...(selectedBuffs.length ? [selectedBuffs[0].startMs] : []),
  );
  const included = project.objective.damageIds && new Set(project.objective.damageIds);
  const suppressed = project.suppressedDerivedSlots?.filter(slot => recordIds.has(slot.actionRecordId));
  return {
    originMs,
    records: selected.map(entry => JSON.parse(JSON.stringify(entry)) as Project['timeline'][number]),
    ...(selectedBuffs.length ? { buffs: selectedBuffs.map(entry => JSON.parse(JSON.stringify(entry)) as TimelineBuff) } : {}),
    objectiveSelectedIds: selected.filter(entry => entry.kind === 'damage' && (!included || included.has(entry.id))).map(entry => entry.id),
    ...(suppressed?.length ? { suppressedDerivedSlots: suppressed.map(slot => ({ ...slot })) } : {}),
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
  const suppressed = (clipboard.suppressedDerivedSlots ?? []).flatMap(slot => {
    const actionRecordId = idMap.get(slot.actionRecordId);
    return actionRecordId ? [{ ...slot, actionRecordId }] : [];
  });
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
    ...(suppressed.length ? { suppressedDerivedSlots: [...project.suppressedDerivedSlots ?? [], ...suppressed] } : {}),
  };
  if (clones.length) enforceDependentOrder(candidate);
  const parsed = projectSchema.parse(candidate);
  project.timeline = parsed.timeline;
  project.objective = parsed.objective;
  if (parsed.buffs !== undefined) project.buffs = parsed.buffs;
  else delete project.buffs;
  if (suppressed.length) project.suppressedDerivedSlots = parsed.suppressedDerivedSlots;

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
  for (const buff of project.buffs ?? []) {
    if (activeIds.has(buff.id)) unlockedIds.add(buff.id);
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
  timing?: ProjectTimingSettings;
  command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) => void;
  setSelection: (ids: string[]) => void;
  setSelectedId: (id: string) => void;
}

export type BatchCommandStatus = 'empty' | 'noop' | 'locked' | 'conflict' | 'applied';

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

export interface BatchCloneOutcome {
  status: BatchCommandStatus;
  clonedIds: string[];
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

export interface BatchPasteOutcome {
  status: BatchCommandStatus;
  pastedIds: string[];
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export interface ExpandActionsOutcome {
  status: BatchCommandStatus;
  schedule?: TimelineScheduleReport;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

export interface UpdateTimingOutcome {
  status: BatchCommandStatus;
  schedule?: TimelineScheduleReport;
  blockedLayers: EditableLayerId[];
  conflicts?: TimelineExpansionConflict[];
  message: string;
}

function emptyImpact(): TimelineEditImpact {
  return {
    deletedIds: new Set(),
    movedIds: new Set(),
    rewrittenIds: new Set(),
    blockedIds: new Set(),
    blockedLayers: [],
  };
}

function collectTimelineDiffAgainstLocks(
  before: Project,
  after: Project,
  lockedLayers: Readonly<Record<EditableLayerId, boolean>>,
  impact: TimelineEditImpact,
  comparison: 'edit' | 'expanded' = 'edit',
): void {
  const nextById = new Map(after.timeline.map(record => [record.id, record]));
  for (const record of before.timeline) {
    const next = nextById.get(record.id);
    nextById.delete(record.id);
    if (!next) impact.deletedIds.add(record.id);
    else if (record.timeMs !== next.timeMs || record.order !== next.order) impact.movedIds.add(record.id);
    else {
      // Expansion can annotate an existing record without changing its timing or contents.
      const original = comparison === 'expanded' && record.timingSource === undefined && next.timingSource !== undefined
        ? { ...record, timingSource: next.timingSource }
        : record;
      if (canonicalJson(original) !== canonicalJson(next)) impact.rewrittenIds.add(record.id);
    }
  }
  const changed = new Set([...impact.deletedIds, ...impact.movedIds, ...impact.rewrittenIds, ...nextById.keys()]);
  Object.assign(impact, collectBlockedLayers([...before.timeline, ...nextById.values()], changed, lockedLayers));
}

export function assertTimelineLayersUnlocked(
  before: Project, after: Project, locks: TimelineBatchContext['lockedLayers'],
  comparison: 'edit' | 'expanded' = 'edit',
) {
  if (!Object.values(locks).some(Boolean)) return;
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(before, after, locks, impact, comparison);
  if (impact.blockedLayers.length) throw new Error(formatLockedLayerMessage(impact.blockedLayers, true));
  if (locks.damage) {
    const wasSelected = new Set(before.objective.damageIds ?? before.timeline.filter(row => row.kind === 'damage').map(row => row.id));
    const isSelected = new Set(after.objective.damageIds ?? after.timeline.filter(row => row.kind === 'damage').map(row => row.id));
    if (wasSelected.size !== isSelected.size || [...wasSelected].some(id => !isSelected.has(id))) {
      throw new Error(formatLockedLayerMessage(['damage'], false));
    }
  }
}

/** Plan and commit the same expanded timeline so indirect changes also respect layer locks and reference integrity. */
function planExpandedEdit(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing'>,
  impact: TimelineEditImpact,
  edit: (draft: Project) => void,
): (draft: Project) => void {
  if (impact.blockedIds.size || !shouldAutoExpandProject(ctx.project, ctx.timing)) return edit;
  const snapshot = JSON.parse(JSON.stringify(ctx.project)) as Project;
  edit(snapshot);
  if (shouldAutoExpandProject(snapshot, ctx.timing)) {
    const { project: expanded, schedule } = expandSnapshot(
      snapshot,
      ctx.timing ? { timing: ctx.timing } : undefined,
    );
    if (schedule.conflicts.length > 0) {
      impact.conflicts = schedule.conflicts;
      return () => {};
    }
    collectTimelineDiffAgainstLocks(ctx.project, expanded, ctx.lockedLayers, impact, 'expanded');
    return draft => applyExpandedTimeline(draft, expanded);
  }
  collectTimelineDiffAgainstLocks(ctx.project, snapshot, ctx.lockedLayers, impact);
  return draft => applyExpandedTimeline(draft, snapshot);
}

export function runMoveRecord(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  recordId: string,
  nextTimeMs: number,
): BatchMoveOutcome {
  const buffTarget = ctx.project.buffs?.find(entry => entry.id === recordId);
  if (buffTarget) {
    const durationMs = Math.max(1, buffTarget.endMs - buffTarget.startMs);
    const clampedStart = Math.max(0, Math.min(Math.max(0, TIMELINE_MAX_MS - durationMs), Math.round(nextTimeMs)));
    if (clampedStart === buffTarget.startMs) {
      return { status: 'noop', count: 0, cascadedCount: 0, blockedLayers: [], message: '' };
    }
    ctx.command(draft => {
      moveTimelineBuff(draft, recordId, clampedStart);
    });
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
  const edit = planExpandedEdit(ctx, impact, draft => moveTimelineRecord(draft, { recordId, nextTimeMs: clampedNext }));
  if (impact.conflicts?.length) {
    return {
      status: 'conflict',
      count: 0,
      cascadedCount: 0,
      blockedLayers: [],
      conflicts: impact.conflicts,
      message: formatExpansionConflictMessage(impact.conflicts),
    };
  }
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
  ctx.command(edit);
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
  const edit = planExpandedEdit(ctx, impact, draft => shiftSelectionRecords(draft, unlockedIds, clampedDelta));
  if (impact.conflicts?.length) {
    return {
      status: 'conflict',
      count: 0,
      cascadedCount: 0,
      blockedLayers: [],
      conflicts: impact.conflicts,
      message: formatExpansionConflictMessage(impact.conflicts),
    };
  }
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
  ctx.command(edit);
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
  const impact = emptyImpact();
  const baseEdit = (draft: Project) => {
    clonedIds = cloneTimelineSelection(draft, unlockedIds, ctx.customDurations);
  };
  const edit = planExpandedEdit(ctx, impact, baseEdit);
  if (impact.conflicts?.length) {
    return {
      status: 'conflict',
      clonedIds: [],
      blockedLayers: [],
      conflicts: impact.conflicts,
      message: formatExpansionConflictMessage(impact.conflicts),
    };
  }
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      clonedIds: [],
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => {
    if (shouldAutoExpandProject(ctx.project, ctx.timing)) {
      const beforeIds = new Set([
        ...draft.timeline.map(entry => entry.id),
        ...(draft.buffs ?? []).map(entry => entry.id),
      ]);
      edit(draft);
      clonedIds = [
        ...draft.timeline.filter(entry => !beforeIds.has(entry.id)).map(entry => entry.id),
        ...(draft.buffs ?? []).filter(entry => !beforeIds.has(entry.id)).map(entry => entry.id),
      ];
    } else {
      baseEdit(draft);
    }
  }, { skipBuffSpawn: true });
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
  // Include dependent records removed with their source. Re-expansion may also change unrelated casts.
  const cutIds = mode === 'cut' ? new Set(impact.deletedIds) : undefined;
  const remove = (draft: Project) => deleteTimelineRecords(draft, { recordIds: impact.deletedIds });
  const edit = planExpandedEdit(ctx, impact, remove);
  if (impact.conflicts?.length) {
    return {
      status: 'conflict',
      count: 0,
      cascadedCount: 0,
      rewrittenCount: 0,
      blockedLayers: [],
      conflicts: impact.conflicts,
      message: formatExpansionConflictMessage(impact.conflicts),
    };
  }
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
  const clipboard = cutIds && copyTimelineRecords(ctx.project, cutIds);
  ctx.command(draft => {
    edit(draft);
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
  const impact = emptyImpact();
  let committed: Project;
  if (shouldAutoExpandProject(snapshot, effectiveTiming)) {
    const { project: expanded, schedule } = expandSnapshot(
      snapshot,
      effectiveTiming ? { timing: effectiveTiming } : undefined,
    );
    if (schedule.conflicts.length > 0) {
      return {
        status: 'conflict',
        blockedLayers: [],
        conflicts: schedule.conflicts,
        message: formatExpansionConflictMessage(schedule.conflicts),
      };
    }
    collectTimelineDiffAgainstLocks(ctx.project, expanded, ctx.lockedLayers, impact, 'expanded');
    if (impact.blockedIds.size > 0) {
      return {
        status: 'locked',
        blockedLayers: impact.blockedLayers,
        message: formatLockedLayerMessage(impact.blockedLayers, true),
      };
    }
    committed = expanded;
  } else {
    const validated = projectSchema.parse(snapshot);
    collectTimelineDiffAgainstLocks(ctx.project, validated, ctx.lockedLayers, impact);
    if (impact.blockedIds.size > 0) {
      return {
        status: 'locked',
        blockedLayers: impact.blockedLayers,
        message: formatLockedLayerMessage(impact.blockedLayers, true),
      };
    }
    committed = validated;
  }
  ctx.command(draft => applyExpandedTimeline(draft, committed));
  return {
    status: 'applied',
    result,
    blockedLayers: [],
    message: result.notice ?? '',
  };
}

export function runPasteClipboard(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command' | 'setSelection' | 'setSelectedId'>,
  clipboard: TimelineClipboard,
  targetMs: number,
): BatchPasteOutcome {
  const unlockedRecords = clipboard.records.filter(rec => !isRecordOnLockedLayer(rec, ctx.lockedLayers));
  const hasBuffs = Boolean(clipboard.buffs?.length);
  if (!unlockedRecords.length && !hasBuffs) {
    const blockedLayers = editableLayerOrder.filter(layer =>
      ctx.lockedLayers[layer] && clipboard.records.some(rec => recordLayerOf(rec) === layer),
    );
    return {
      status: 'locked',
      pastedIds: [],
      blockedLayers,
      message: formatLockedLayerMessage(blockedLayers, false),
    };
  }
  const snapshot = JSON.parse(JSON.stringify(ctx.project)) as Project;
  const pastedIds = pasteTimelineRecords(snapshot, { ...clipboard, records: unlockedRecords }, targetMs);
  if (!pastedIds.length) {
    return { status: 'noop', pastedIds: [], blockedLayers: [], message: '' };
  }
  const impact = emptyImpact();
  let committed: Project;
  if (shouldAutoExpandProject(snapshot, ctx.timing)) {
    const { project: expanded, schedule } = expandSnapshot(
      snapshot,
      ctx.timing ? { timing: ctx.timing } : undefined,
    );
    if (schedule.conflicts.length > 0) {
      return {
        status: 'conflict',
        pastedIds: [],
        blockedLayers: [],
        conflicts: schedule.conflicts,
        message: formatExpansionConflictMessage(schedule.conflicts),
      };
    }
    collectTimelineDiffAgainstLocks(ctx.project, expanded, ctx.lockedLayers, impact, 'expanded');
    if (impact.blockedIds.size > 0) {
      return {
        status: 'locked',
        pastedIds: [],
        blockedLayers: impact.blockedLayers,
        message: formatLockedLayerMessage(impact.blockedLayers, true),
      };
    }
    committed = expanded;
  } else {
    collectTimelineDiffAgainstLocks(ctx.project, snapshot, ctx.lockedLayers, impact);
    if (impact.blockedIds.size > 0) {
      return {
        status: 'locked',
        pastedIds: [],
        blockedLayers: impact.blockedLayers,
        message: formatLockedLayerMessage(impact.blockedLayers, true),
      };
    }
    committed = snapshot;
  }
  ctx.command(draft => applyExpandedTimeline(draft, committed), { skipBuffSpawn: true });
  ctx.setSelectedId(pastedIds[0]);
  return {
    status: 'applied',
    pastedIds,
    blockedLayers: [],
    message: `已粘贴 ${pastedIds.length} 条记录`,
  };
}

export function runExpandProjectActions(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  options?: ExpandTimelineOptions,
): ExpandActionsOutcome {
  const effectiveOptions = options ?? (ctx.timing ? { timing: ctx.timing } : undefined);
  const { project: expanded, schedule } = planExpandProjectActions(ctx.project, effectiveOptions);
  if (schedule.conflicts.length > 0) {
    return {
      status: 'conflict',
      schedule,
      blockedLayers: [],
      conflicts: schedule.conflicts,
      message: formatExpansionConflictMessage(schedule.conflicts),
    };
  }
  const impact = emptyImpact();
  collectTimelineDiffAgainstLocks(ctx.project, expanded, ctx.lockedLayers, impact, 'expanded');
  if (impact.blockedIds.size > 0) {
    return {
      status: 'locked',
      schedule,
      blockedLayers: impact.blockedLayers,
      message: formatLockedLayerMessage(impact.blockedLayers, true),
    };
  }
  ctx.command(draft => applyExpandedTimeline(draft, expanded));
  const hitCount = schedule.derivedRecordIds.length;
  const hitGaps = schedule.gaps.filter(gap => gap.area === 'hit-selection');
  const message = hitGaps.length > 0
    ? `已展开 ${hitCount} 条派生命中；${hitGaps[0].reason}`
    : schedule.gaps.length > 0
      ? `已展开 ${hitCount} 条派生命中（含 ${schedule.gaps.length} 处参考估算或待测项）`
      : `已展开 ${hitCount} 条派生命中`;
  return {
    status: 'applied',
    schedule,
    blockedLayers: [],
    message,
  };
}

export function runUpdateProjectTiming(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'command'>,
  next: ProjectTimingSettings,
): UpdateTimingOutcome {
  const nextTiming: ProjectTimingSettings = { ...next, delaysMs: { ...next.delaysMs } };
  if (shouldAutoExpandProject(ctx.project, nextTiming)) {
    const { project: expanded, schedule } = planExpandProjectActions(ctx.project, { timing: nextTiming });
    if (schedule.conflicts.length > 0) {
      return {
        status: 'conflict',
        schedule,
        blockedLayers: [],
        conflicts: schedule.conflicts,
        message: formatExpansionConflictMessage(schedule.conflicts),
      };
    }
    const impact = emptyImpact();
    collectTimelineDiffAgainstLocks(ctx.project, expanded, ctx.lockedLayers, impact, 'expanded');
    if (impact.blockedIds.size > 0) {
      return {
        status: 'locked',
        schedule,
        blockedLayers: impact.blockedLayers,
        message: formatLockedLayerMessage(impact.blockedLayers, true),
      };
    }
    ctx.command(draft => applyExpandedTimeline(draft, expanded));
    return {
      status: 'applied',
      schedule,
      blockedLayers: [],
      message: `已保存当前轴节奏设置（${next.mode === 'optimal' ? '理论帧' : '实战节奏'}）`,
    };
  }
  ctx.command(draft => {
    draft.timing = nextTiming;
  });
  return {
    status: 'applied',
    blockedLayers: [],
    message: `已保存当前轴节奏设置（${next.mode === 'optimal' ? '理论帧' : '实战节奏'}）`,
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
