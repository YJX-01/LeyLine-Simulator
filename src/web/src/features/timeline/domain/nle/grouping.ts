import { clonePlain, createDefaultEnemy, upsertStateOverrideInterval, upsertTimelineBuffInterval } from '@leyline/engine';
import {
  DEFAULT_COMBAT_BASELINE,
  type Project,
  type ProjectTimingSettings,
  type StateOverride,
  type TimelineBuff,
} from '@leyline/schema';
import { hydrateProjectActorActions, syncProjectBuiltinDefinitions } from '../../../../entities/combat/project/hydration';
import { collectCascadeDeletedRecordIds } from '../../../../entities/combat/project/mutations';
import {
  clampBuffWindow,
  clampTimeMs,
  collectBlockedLayers,
  newTimelineTiming,
  type EditableLayerId,
  type TimelineEditImpact,
} from '../../../../entities/project/timeline';

/**
 * Clones mutable timeline, objective, buffs, stateOverrides, and timing fields for NLE dry-runs
 * while sharing immutable heavy subtrees (`candidate`, `actorActions`, `reactionRules`, etc.) by reference.
 */
export function cloneTimelineMutableProject(project: Project): Project {
  return {
    ...project,
    timeline: clonePlain(project.timeline),
    objective: clonePlain(project.objective),
    ...(project.buffs !== undefined ? { buffs: clonePlain(project.buffs) } : {}),
    ...(project.stateOverrides !== undefined ? { stateOverrides: clonePlain(project.stateOverrides) } : {}),
    ...(project.timing !== undefined ? { timing: clonePlain(project.timing) } : {}),
  };
}

export function createProjectFromTeam(
  teamName: string,
  teamProject: Project,
  defaultTiming?: ProjectTimingSettings,
): Project {
  const next = clonePlain(teamProject);
  next.id = crypto.randomUUID();
  next.name = `${teamName} 新轴`;
  next.candidate.id = `${next.id}-candidate`;
  next.enemy ??= createDefaultEnemy(100);
  next.combatBaseline ??= { ...DEFAULT_COMBAT_BASELINE };
  next.buffs = Array.isArray(next.buffs) ? next.buffs : [];
  next.timing = newTimelineTiming(defaultTiming ?? next.timing);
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
  return hydrateProjectActorActions(synced);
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

export function shiftStateOverrideByDelta(entry: StateOverride, deltaMs: number): StateOverride {
  if (entry.endMs !== undefined) {
    const next = clampBuffWindow(entry.startMs + deltaMs, entry.endMs - entry.startMs);
    return { ...entry, startMs: next.startMs, endMs: next.endMs };
  }
  const { endMs: _omitted, ...rest } = entry;
  return { ...rest, startMs: clampTimeMs(entry.startMs + deltaMs) };
}

/**
 * Optionally removes `removeIds` first, then inserts `entries` through `upsertStateOverrideInterval`
 * in deterministic order so moving/pasting bars clip stationary bars without corrupting each other
 * or colliding with split-tail IDs assigned to still-pending entries.
 */
export function upsertStateOverrideBatch(
  project: Project,
  entries: readonly StateOverride[],
  removeIds?: ReadonlySet<string>,
): void {
  if (removeIds?.size) {
    const remaining = (project.stateOverrides ?? []).filter(item => !removeIds.has(item.id));
    project.stateOverrides = remaining.length ? remaining : undefined;
  }
  if (!entries.length) return;
  const sorted = [...entries].sort(
    (a, b) =>
      a.startMs - b.startMs
      || (a.endMs ?? Number.POSITIVE_INFINITY) - (b.endMs ?? Number.POSITIVE_INFINITY)
      || a.actor.localeCompare(b.actor)
      || a.stateKey.localeCompare(b.stateKey)
      || a.id.localeCompare(b.id),
  );
  const usedIds = new Set<string>([
    ...project.timeline.map(item => item.id),
    ...(project.buffs ?? []).map(item => item.id),
    ...(project.stateOverrides ?? []).map(item => item.id),
    ...sorted.map(item => item.id),
  ]);
  const pendingIds = new Set(sorted.map(item => item.id));
  const allocFreshId = (): string => {
    let idx = usedIds.size + 1;
    while (usedIds.has(`state-ovr-${idx}`)) idx++;
    const id = `state-ovr-${idx}`;
    usedIds.add(id);
    return id;
  };
  for (const entry of sorted) {
    pendingIds.delete(entry.id);
    upsertStateOverrideInterval(project, entry);
    if (!pendingIds.size || !project.stateOverrides) continue;
    for (const current of project.stateOverrides) usedIds.add(current.id);
    for (const item of project.stateOverrides) {
      if (item.id !== entry.id && pendingIds.has(item.id)) {
        item.id = allocFreshId();
      }
    }
  }
}

/**
 * Optionally removes `removeIds` first, then inserts `entries` through `upsertTimelineBuffInterval`
 * in deterministic order so moving/pasting bars clip stationary bars without corrupting each other
 * or colliding with split-tail IDs assigned to still-pending entries.
 */
export function upsertTimelineBuffBatch(
  project: Project,
  entries: readonly TimelineBuff[],
  removeIds?: ReadonlySet<string>,
): void {
  if (removeIds?.size && project.buffs) {
    project.buffs = project.buffs.filter(item => !removeIds.has(item.id));
  }
  if (!entries.length) return;
  const sorted = [...entries].sort(
    (a, b) =>
      a.startMs - b.startMs
      || a.endMs - b.endMs
      || a.actorId.localeCompare(b.actorId)
      || a.id.localeCompare(b.id),
  );
  const usedIds = new Set<string>([
    ...project.timeline.map(item => item.id),
    ...(project.buffs ?? []).map(item => item.id),
    ...(project.stateOverrides ?? []).map(item => item.id),
    ...sorted.map(item => item.id),
  ]);
  const pendingIds = new Set(sorted.map(item => item.id));
  const allocFreshId = (): string => {
    let idx = usedIds.size + 1;
    while (usedIds.has(`buff-${idx}`)) idx++;
    const id = `buff-${idx}`;
    usedIds.add(id);
    return id;
  };
  for (const entry of sorted) {
    pendingIds.delete(entry.id);
    upsertTimelineBuffInterval(project, entry);
    if (!pendingIds.size || !project.buffs) continue;
    for (const current of project.buffs) usedIds.add(current.id);
    for (const item of project.buffs) {
      if (item.id !== entry.id && pendingIds.has(item.id)) {
        item.id = allocFreshId();
      }
    }
  }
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
  for (const state of project.stateOverrides ?? []) {
    if (initialIds.has(state.id) || (state.parentId !== undefined && deletedIds.has(state.parentId))) {
      deletedIds.add(state.id);
    }
  }
  const rewrittenIds = new Set<string>();
  for (const record of project.timeline) {
    if (deletedIds.has(record.id)) continue;
    const touchesSource = Boolean(record.sourceEventIds?.some(ref => deletedIds.has(ref)));
    const touchesCapture = Boolean(record.damage?.capture?.recordId && deletedIds.has(record.damage.capture.recordId));
    if (touchesSource || touchesCapture) rewrittenIds.add(record.id);
  }
  const affectedIds = new Set<string>([...deletedIds, ...rewrittenIds]);
  const buffIds = new Set((project.buffs ?? []).map(buff => buff.id));
  const stateIds = new Set((project.stateOverrides ?? []).map(state => state.id));
  const { blockedIds, blockedLayers } = collectBlockedLayers(project.timeline, affectedIds, lockedLayers, buffIds, stateIds);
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
      const { startMs: nextStart, endMs: nextEnd } = clampBuffWindow(buff.startMs + parentDelta, buff.endMs - buff.startMs);
      if (nextStart !== buff.startMs || nextEnd !== buff.endMs) {
        movedIds.add(buff.id);
      }
    }
  }
  for (const state of project.stateOverrides ?? []) {
    const directMs = directTimeById.get(state.id);
    if (directMs !== undefined) {
      const shifted = shiftStateOverrideByDelta(state, directMs - state.startMs);
      if (shifted.startMs !== state.startMs || shifted.endMs !== state.endMs) {
        movedIds.add(state.id);
      }
      continue;
    }
    if (state.parentId === undefined) continue;
    const parentDelta = deltaByRecordId.get(state.parentId);
    if (parentDelta !== undefined && parentDelta !== 0) {
      const shifted = shiftStateOverrideByDelta(state, parentDelta);
      if (shifted.startMs !== state.startMs || shifted.endMs !== state.endMs) {
        movedIds.add(state.id);
      }
    }
  }
  const checkIds = new Set<string>([...movedIds, ...directTimeById.keys()]);
  const buffIds = new Set((project.buffs ?? []).map(buff => buff.id));
  const stateIds = new Set((project.stateOverrides ?? []).map(state => state.id));
  const { blockedIds, blockedLayers } = collectBlockedLayers(project.timeline, checkIds, lockedLayers, buffIds, stateIds);
  return {
    deletedIds: new Set(),
    movedIds,
    rewrittenIds: new Set(),
    blockedIds,
    blockedLayers,
  };
}

export function applyTimelineSnapshot(project: Project, validated: Project): void {
  if (validated.timing) project.timing = validated.timing;
  else delete project.timing;
  project.timeline = validated.timeline;
  project.objective = validated.objective;
  if (validated.buffs !== undefined) project.buffs = validated.buffs;
  else delete project.buffs;
  if (validated.stateOverrides !== undefined && validated.stateOverrides.length > 0) {
    project.stateOverrides = validated.stateOverrides;
  } else {
    delete project.stateOverrides;
  }
}
