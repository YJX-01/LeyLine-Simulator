import { findBuildHit, putHitFact, type DamageRequest, type Project } from '@leyline/schema';
import { setDamageSelected } from './axis-input';

type TimelineRecord = Project['timeline'][number];

export type TimelineRecordEdit =
  | { field: 'order'; value: number }
  | { field: 'definition' | 'source'; value: string }
  | { field: 'crit'; value: DamageRequest['crit'] }
  | { field: 'reaction'; value: DamageRequest['reaction'] }
  | { field: 'targetsHit'; value: number | null }
  | { field: 'confirmedProc'; value: boolean | null }
  | { field: 'target'; value: boolean }
  | { field: 'durationOverrideMs'; value: number | undefined }
  | { field: 'resetTimeOverride' };

export function editableRecordDefinitions(project: Project, record: TimelineRecord) {
  if (record.damage || record.reactionEvent || record.sceneHit) return [];
  return project.definitions.filter(definition => {
    if (record.kind === 'damage') return definition.damage !== undefined;
    if (definition.damage !== undefined) return false;
    return record.kind !== 'capture' || (!definition.nodes.length && !definition.effects.length);
  });
}

export function editTimelineRecord(project: Project, id: string, edit: TimelineRecordEdit): void {
  const record = project.timeline.find(row => row.id === id);
  if (!record) return;
  switch (edit.field) {
    case 'order':
      record.order = edit.value;
      break;
    case 'definition':
      if (!editableRecordDefinitions(project, record).some(def => def.id === edit.value)) {
        throw new Error('此定义不适用于当前记录。');
      }
      record.definition = edit.value;
      break;
    case 'target':
      if (record.kind === 'damage') setDamageSelected(project, id, edit.value);
      break;
    case 'durationOverrideMs':
      if (record.kind !== 'action' && !record.fieldSwitch) return;
      if (edit.value === undefined) delete record.durationOverrideMs;
      else record.durationOverrideMs = edit.value;
      break;
    case 'resetTimeOverride':
      if (record.derivedFrom) delete record.timeOverrideMs;
      break;
    case 'source':
      if (record.damage) record.sourceEventIds = edit.value ? [edit.value] : [];
      break;
    case 'crit':
      if (record.damage) record.damage.crit = edit.value;
      break;
    case 'reaction':
      if (record.damage) record.damage.reaction = edit.value;
      break;
    case 'targetsHit':
      if (record.damage) putHitFact(record.damage.facts ??= [], { kind: 'event' }, 'targetsHit',
        edit.value === null ? null : { kind: 'quantity', unit: 'count', value: edit.value });
      break;
    case 'confirmedProc': {
      if (!record.damage) return;
      const build = project.candidate.actors.find(actor => actor.id === record.actor)?.build;
      const rule = findBuildHit(build, record.damage.hit)?.hit.confirmedProc;
      if (rule) putHitFact(record.damage.facts ??= [], { kind: 'event' }, rule.confirmedFact,
        edit.value === null ? null : { kind: 'boolean', value: edit.value });
      break;
    }
  }
}
