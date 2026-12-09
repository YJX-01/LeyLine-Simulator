import {
  spawnActionChildren,
  summarizeTimelineSchedule,
  type SpawnActionChildrenOptions,
  type SummarizeScheduleOptions,
} from '@leyline/engine';
import {
  DEFAULT_COMBAT_BASELINE,
  projectSchema,
  type Project,
  type ProjectTimingSettings,
  type TimelineBuff,
  type TimelineExpansionConflict,
  type TimelineScheduleReport,
} from '@leyline/schema';
import { hydrateProjectActionStates, syncProjectBuiltinDefinitions } from '../../workbench/action-states-hydration';
import { collectCascadeDeletedRecordIds, defaultEnemy } from '../../workbench/axis-input';
import { newAxisTiming } from '../actions/project-timing';
import { clampTimeMs, TIMELINE_MAX_MS } from '../actions/timeline-scale';
import { editTimelineRecord, type TimelineRecordEdit } from '../editing/record-edit';
import {
  collectBlockedLayers,
  collectTimelineDiffAgainstLocks,
  emptyImpact,
  formatLockedLayerMessage,
  recordLayerOf,
  type BatchCommandStatus,
  type EditableLayerId,
  type TimelineBatchContext,
  type TimelineEditImpact,
} from './layers';

export { hydrateProjectActionStates } from '../../workbench/action-states-hydration';

export interface ExpandProjectActionsOptions extends SpawnActionChildrenOptions, SummarizeScheduleOptions {}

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

export function shouldAutoExpandProject(
  project: Pick<Project, 'timing'>,
  timingOverride?: ProjectTimingSettings,
): boolean {
  return Boolean((timingOverride ?? project.timing)?.autoExpand);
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

/** Creates an independent axis project from a saved team, aligns built-in definitions, and attaches official character-actions data. */
export async function prepareProjectFromTeam(
  teamName: string,
  teamProject: Project,
  defaultTiming?: ProjectTimingSettings,
): Promise<Project> {
  const next = createProjectFromTeam(teamName, teamProject, defaultTiming);
  const { project: synced } = await syncProjectBuiltinDefinitions(next);
  return hydrateProjectActionStates(synced);
}

function findUnspawnedActionIds(project: Project): string[] {
  const spawnedParentIds = new Set<string>();
  for (const record of project.timeline) {
    if (record.derivedFrom?.actionRecordId) {
      spawnedParentIds.add(record.derivedFrom.actionRecordId);
    }
  }
  return project.timeline
    .filter(record => record.kind === 'action' && record.provenance !== 'derived' && !spawnedParentIds.has(record.id))
    .map(record => record.id);
}

function spawnMissingChildrenOnSnapshot(
  plainSnapshot: Project,
  options?: ExpandProjectActionsOptions,
): { project: Project; schedule: TimelineScheduleReport } {
  if (options?.timing) {
    plainSnapshot.timing = { ...options.timing, delaysMs: { ...options.timing.delaysMs } };
  }
  const unspawnedIds = findUnspawnedActionIds(plainSnapshot);
  let spawnGaps: TimelineScheduleReport['gaps'] = [];
  if (unspawnedIds.length > 0) {
    const spawned = spawnActionChildren(plainSnapshot, unspawnedIds, {
      ...(options?.timing ? { timing: options.timing } : {}),
      ...(options?.spawnBuffs !== undefined ? { spawnBuffs: options.spawnBuffs } : {}),
    });
    spawnGaps = spawned.gaps;
  }
  const validated = projectSchema.parse(plainSnapshot);
  const baseSchedule = summarizeTimelineSchedule(validated, {
    ...(options?.timing ? { timing: options.timing } : {}),
    ...(options?.nextKindOverrides ? { nextKindOverrides: options.nextKindOverrides } : {}),
  });
  const schedule: TimelineScheduleReport = {
    ...baseSchedule,
    derivedRecordIds: validated.timeline
      .filter(record => record.kind === 'damage' && Boolean(record.derivedFrom))
      .map(record => record.id),
    gaps: baseSchedule.gaps.length ? baseSchedule.gaps : spawnGaps,
    conflicts: [],
  };
  return { project: validated, schedule };
}

export function planExpandProjectActions(
  project: Project,
  options?: ExpandProjectActionsOptions,
): { project: Project; schedule: TimelineScheduleReport } {
  return spawnMissingChildrenOnSnapshot(JSON.parse(JSON.stringify(project)) as Project, options);
}

export function applyExpandedTimeline(project: Project, validated: Project): void {
  if (validated.timing) project.timing = validated.timing;
  else delete project.timing;
  project.definitions = validated.definitions;
  project.timeline = validated.timeline;
  project.objective = validated.objective;
  if (validated.buffs !== undefined) project.buffs = validated.buffs;
  else delete project.buffs;
}

export function expandProjectActions(
  project: Project,
  options?: ExpandProjectActionsOptions,
): TimelineScheduleReport {
  const { project: validated, schedule } = planExpandProjectActions(project, options);
  applyExpandedTimeline(project, validated);
  return schedule;
}

export function simulateDependentOrder(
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

export function enforceDependentOrder(project: Project): void {
  const positions = new Map(project.timeline.map(record => [record.id, { timeMs: record.timeMs, order: record.order }]));
  simulateDependentOrder(project.timeline, positions);
  for (const record of project.timeline) {
    const next = positions.get(record.id);
    if (!next) continue;
    record.timeMs = next.timeMs;
    record.order = next.order;
  }
}

export function collectDerivedDescendantRecordIds(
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

export function shiftBuffByDelta(buff: TimelineBuff, deltaMs: number): boolean {
  const durationMs = Math.max(1, buff.endMs - buff.startMs);
  const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
  const nextStart = Math.max(0, Math.min(maxStart, Math.round(buff.startMs + deltaMs)));
  const nextEnd = clampTimeMs(Math.max(nextStart + 1, nextStart + durationMs));
  if (nextStart === buff.startMs && nextEnd === buff.endMs) return false;
  buff.startMs = nextStart;
  buff.endMs = nextEnd;
  return true;
}

export function stripInvalidatedParentCaptures(project: Project, parentActionId: string, parentTimeMs: number): void {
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

function applyTimingOverride(
  project: Project,
  id: string,
  edit: Extract<TimelineRecordEdit, { field: 'durationOverrideMs' | 'resetTimeOverride' }>,
) {
  const draft: Project = JSON.parse(JSON.stringify(project));
  editTimelineRecord(draft, id, edit);
  applyExpandedTimeline(project, projectSchema.parse(draft));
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

export function runExpandProjectActions(
  ctx: Pick<TimelineBatchContext, 'project' | 'lockedLayers' | 'timing' | 'command'>,
  options?: ExpandProjectActionsOptions,
): ExpandActionsOutcome {
  const effectiveOptions = options ?? (ctx.timing ? { timing: ctx.timing } : undefined);
  const { project: expanded, schedule } = planExpandProjectActions(ctx.project, effectiveOptions);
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
  ctx.command(draft => applyExpandedTimeline(draft, expanded), { skipSpawn: true, skipBuffSpawn: true });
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
  ctx.command(draft => {
    draft.timing = nextTiming;
  }, { skipSpawn: true, skipBuffSpawn: true });
  return {
    status: 'applied',
    blockedLayers: [],
    message: `已保存当前轴节奏设置（${next.mode === 'optimal' ? '理论帧' : '实战节奏'}）`,
  };
}
