import {
  findBuildHit,
  putHitFact,
  subjectFacts,
  type DamageRequest,
  type FactSubject,
  type Project,
  type Value,
} from '@leyline/schema';
import { setDamageSelected } from '../../workbench/axis-input';
import { addAttributeCapture } from '../../workbench/real-project';
import { editProjectBuff, ungroupTimelineBuff } from './buff-edit';
import { appendActionDerivedHit, replaceActionDerivedHit, ungroupTimelineRecord } from './derived-hit-edit';

type TimelineRecord = Project['timeline'][number];
type EditableHitTarget = NonNullable<TimelineRecord['damage']> | NonNullable<TimelineRecord['reactionEvent']>;

export type TimelineRecordEdit =
  | { field: 'order'; value: number }
  | { field: 'definition' | 'source'; value: string }
  | { field: 'crit'; value: DamageRequest['crit'] }
  | { field: 'reaction'; value: DamageRequest['reaction'] }
  | { field: 'targetsHit'; value: number | null }
  | { field: 'confirmedProc'; value: boolean | null }
  | { field: 'target'; value: boolean }
  | { field: 'durationOverrideMs'; value: number | undefined }
  | { field: 'resetTimeOverride' }
  | { field: 'hitOrdinal'; value: number | undefined }
  | { field: 'hitFact'; subject: FactSubject; key: string; value: Value | null | undefined }
  | { field: 'effectApplication'; instanceId: string; active: boolean | null | undefined }
  | { field: 'capture'; recordId: string | null | undefined; phase: 'before' | 'after' | null }
  | { field: 'createAndBindCapture' }
  | { field: 'buffDuration'; durationMs: number | undefined }
  | { field: 'buffEndMs'; endMs: number }
  | { field: 'buffFact'; key: string; value: Value | null | undefined }
  | { field: 'buffRecipient'; recipientId: string | undefined }
  | { field: 'buffToggleDisabled'; instanceIds: readonly string[]; disabled: boolean }
  | { field: 'ungroup' }
  | { field: 'replace-derived-hit'; hitRecordId: string; hitId: string }
  | { field: 'append-derived-hit'; hitId: string; offsetMs?: number };

function getEditableHitTarget(record: TimelineRecord): EditableHitTarget | undefined {
  if (record.kind !== 'damage') return undefined;
  return record.damage ?? record.reactionEvent;
}

function deleteHitFact(target: EditableHitTarget, subject: FactSubject, key: string): void {
  if (!target.facts?.length) return;
  const row = subjectFacts(target.facts, subject);
  if (row) delete row[key];
  const remaining = target.facts.filter(entry => Object.keys(entry.values).length > 0);
  if (remaining.length) target.facts = remaining;
  else delete target.facts;
}

export function editableRecordDefinitions(project: Project, record: TimelineRecord) {
  if (record.damage || record.reactionEvent || record.sceneHit) return [];
  return project.definitions.filter(definition => {
    if (record.kind === 'damage') return definition.damage !== undefined;
    if (definition.damage !== undefined) return false;
    return record.kind !== 'capture' || (!definition.nodes.length && !definition.effects.length);
  });
}

export function editTimelineRecord(project: Project, id: string, edit: TimelineRecordEdit): void {
  const buff = project.buffs?.find(entry => entry.id === id);
  if (buff) {
    if (edit.field === 'buffDuration') {
      editProjectBuff(project, { kind: 'set-range', id, durationMs: edit.durationMs });
      return;
    }
    if (edit.field === 'buffEndMs') {
      editProjectBuff(project, { kind: 'set-range', id, endMs: edit.endMs });
      return;
    }
    if (edit.field === 'buffFact') {
      editProjectBuff(project, { kind: 'set-fact', id, key: edit.key, value: edit.value ?? undefined });
      return;
    }
    if (edit.field === 'buffRecipient') {
      editProjectBuff(project, { kind: 'set-recipient', id, recipientId: edit.recipientId });
      return;
    }
    if (edit.field === 'buffToggleDisabled') {
      editProjectBuff(project, {
        kind: 'toggle-revision',
        instanceIds: edit.instanceIds,
        disabled: edit.disabled,
        recordId: id,
      });
      return;
    }
    if (edit.field === 'ungroup') {
      ungroupTimelineBuff(project, id);
      return;
    }
    return;
  }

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
    case 'ungroup':
      ungroupTimelineRecord(project, id);
      break;
    case 'replace-derived-hit':
      if (record.kind === 'action') {
        replaceActionDerivedHit(project, record.id, edit.hitRecordId, edit.hitId);
      } else if (record.kind === 'damage' && record.derivedFrom) {
        replaceActionDerivedHit(project, record.derivedFrom.actionRecordId, record.id, edit.hitId);
      }
      break;
    case 'append-derived-hit':
      if (record.kind === 'action') {
        appendActionDerivedHit(project, record.id, edit.hitId, edit.offsetMs);
      }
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
      if (record.damage) {
        putHitFact(record.damage.facts ??= [], { kind: 'event' }, 'targetsHit',
          edit.value === null ? null : { kind: 'quantity', unit: 'count', value: edit.value });
      }
      break;
    case 'confirmedProc': {
      if (!record.damage) return;
      const build = project.candidate.actors.find(actor => actor.id === record.actor)?.build;
      const rule = findBuildHit(build, record.damage.hit)?.hit.confirmedProc;
      if (rule) {
        putHitFact(record.damage.facts ??= [], { kind: 'event' }, rule.confirmedFact,
          edit.value === null ? null : { kind: 'boolean', value: edit.value });
      }
      break;
    }
    case 'hitOrdinal':
      if (!record.damage) return;
      if (edit.value === undefined) delete record.damage.hitOrdinal;
      else record.damage.hitOrdinal = edit.value;
      break;
    case 'hitFact': {
      const hitTarget = getEditableHitTarget(record);
      if (!hitTarget) return;
      if (edit.value === undefined) {
        deleteHitFact(hitTarget, edit.subject, edit.key);
      } else {
        putHitFact(hitTarget.facts ??= [], edit.subject, edit.key, edit.value, 'explicit');
      }
      break;
    }
    case 'effectApplication': {
      const hitTarget = getEditableHitTarget(record);
      if (!hitTarget) return;
      const rest = (hitTarget.effectApplications ?? []).filter(entry => entry.instanceId !== edit.instanceId);
      if (edit.active === undefined) {
        if (rest.length) hitTarget.effectApplications = rest;
        else delete hitTarget.effectApplications;
      } else {
        hitTarget.effectApplications = [...rest, { instanceId: edit.instanceId, active: edit.active }];
      }
      break;
    }
    case 'capture':
      if (!record.damage) return;
      if (edit.recordId === undefined) {
        delete record.damage.capture;
      } else {
        record.damage.capture = {
          recordId: edit.recordId,
          phase: edit.recordId === null ? null : (edit.phase ?? 'after'),
        };
      }
      break;
    case 'createAndBindCapture': {
      if (!record.damage) return;
      const actor = project.candidate.actors.find(member => member.id === record.actor);
      const snapshot = findBuildHit(actor?.build, record.damage.hit)?.hit.snapshot;
      if (!snapshot) return;
      const insertOrder = record.order;
      for (const entry of project.timeline) {
        if (entry.timeMs === record.timeMs && entry.order >= insertOrder) entry.order++;
      }
      const captureId = addAttributeCapture(project, record.actor, snapshot.sourceSkillId, record.timeMs);
      const captureRecord = project.timeline.find(entry => entry.id === captureId);
      if (captureRecord) captureRecord.order = insertOrder;
      record.damage.capture = { recordId: captureId, phase: 'after' };
      break;
    }
    case 'buffDuration':
    case 'buffEndMs':
    case 'buffFact':
    case 'buffRecipient':
    case 'buffToggleDisabled':
      break;
  }
}
