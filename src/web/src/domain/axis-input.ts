import { elements, type Enemy, type Project } from '@leyline/schema';

export function defaultEnemy(level = 90): Enemy {
  return { level, resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'], defenseReduction: 0, defenseIgnore: 0 };
}

export function setDamageSelected(project: Project, id: string, selected: boolean): void {
  const ids = project.objective.damageIds ?? project.timeline.filter(record => record.kind === 'damage').map(record => record.id);
  const next = new Set(ids);
  if (selected) next.add(id); else next.delete(id);
  project.objective.damageIds = [...next];
}

export function removeTimelineRecord(project: Project, id: string): void {
  project.timeline = project.timeline.filter(record => record.id !== id && record.particleSource !== id);
  for (const record of project.timeline) {
    if (record.summon) {
      record.summon.nearby = record.summon.nearby.filter(source => source !== id);
      if (record.summon.replace === id) delete record.summon.replace;
    }
    if (record.sourceEventIds) record.sourceEventIds = record.sourceEventIds.filter(source => source !== id);
  }
  if (project.objective.damageIds) project.objective.damageIds = project.objective.damageIds.filter(selected => selected !== id);
}
