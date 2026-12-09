import { derivedSourceKey, elements, type Enemy, type Project } from '@leyline/schema';

type TimelineRecord = Project['timeline'][number];

export function defaultEnemy(level = 90): Enemy {
  return { level, resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'], defenseReduction: 0, defenseIgnore: 0 };
}

export function setDamageSelected(project: Project, id: string, selected: boolean): void {
  const ids = project.objective.damageIds ?? project.timeline.filter(record => record.kind === 'damage').map(record => record.id);
  const next = new Set(ids);
  if (selected) next.add(id); else next.delete(id);
  project.objective.damageIds = [...next];
}

/** Collect all record IDs deleted directly or cascaded via `particleSource` / `derivedFrom`. */
export function collectCascadeDeletedRecordIds(
  timeline: readonly TimelineRecord[],
  seedIds: Iterable<string>,
): Set<string> {
  const removed = new Set<string>(seedIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of timeline) {
      if (removed.has(record.id)) continue;
      if (
        (record.particleSource && removed.has(record.particleSource))
        || (record.derivedFrom && removed.has(record.derivedFrom.actionRecordId))
      ) {
        removed.add(record.id);
        grew = true;
      }
    }
  }
  return removed;
}

/** Clean up dangling references to deleted records on surviving timeline records. */
export function stripDeletedRecordReferences(
  timeline: readonly TimelineRecord[],
  removed: ReadonlySet<string>,
  options: { pruneEmptySources?: boolean } = {},
): void {
  for (const record of timeline) {
    if (record.summon) {
      record.summon.nearby = record.summon.nearby.filter(source => !removed.has(source));
      if (record.summon.replace && removed.has(record.summon.replace)) delete record.summon.replace;
    }
    if (record.sourceEventIds) {
      record.sourceEventIds = record.sourceEventIds.filter(source => !removed.has(source));
      if (options.pruneEmptySources && !record.sourceEventIds.length) delete record.sourceEventIds;
    }
    if (record.damage?.capture?.recordId && removed.has(record.damage.capture.recordId)) {
      delete record.damage.capture;
    }
  }
}

export function removeTimelineRecord(project: Project, id: string): void {
  const target = project.timeline.find(record => record.id === id);
  const removed = collectCascadeDeletedRecordIds(project.timeline, [id]);

  // Deleting a single derived hit while its source action survives suppresses that slot across re-expansion.
  if (target?.provenance === 'derived' && target.derivedFrom && !removed.has(target.derivedFrom.actionRecordId)) {
    const existing = project.suppressedDerivedSlots ?? [];
    const key = derivedSourceKey(target.derivedFrom);
    if (!existing.some(slot => derivedSourceKey(slot) === key)) {
      project.suppressedDerivedSlots = [...existing, { ...target.derivedFrom }];
    }
  }
  if (project.suppressedDerivedSlots?.length) {
    const kept = project.suppressedDerivedSlots.filter(slot => !removed.has(slot.actionRecordId));
    if (kept.length) project.suppressedDerivedSlots = kept;
    else delete project.suppressedDerivedSlots;
  }

  project.timeline = project.timeline.filter(record => !removed.has(record.id));
  if (project.buffs !== undefined) {
    project.buffs = project.buffs.filter(buff => !buff.parentId || !removed.has(buff.parentId));
  }
  stripDeletedRecordReferences(project.timeline, removed);
  if (project.objective.damageIds) {
    project.objective.damageIds = project.objective.damageIds.filter(selected => !removed.has(selected));
  }
}
