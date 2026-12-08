import {
  findBuildHit,
  putHitFact,
  subjectFacts,
  type DamageRequest,
  type FactSubject,
  type Project,
  type QuantityUnit,
  type Value,
} from '@leyline/schema';
import { setDamageSelected } from './axis-input';
import { addAttributeCapture } from './real-project';
import {
  applyEffectRevision,
  BUFF_DISABLED_FACT_KEY,
  clearHitAppSyncMarker,
  clearHitFactSyncMarker,
  getSyncableHitTarget,
  isStorableBuffRecordFactKey,
  resolveConfirmedBuffGrants,
  syncTimelineBuffEffects,
  type SyncableHitTarget,
} from './timeline-buff-sync';
import { TIMELINE_MAX_MS } from './timeline-scale';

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
  | { field: 'resetTimeOverride' }
  | { field: 'hitOrdinal'; value: number | undefined }
  | { field: 'hitFact'; subject: FactSubject; key: string; value: Value | null | undefined }
  | { field: 'effectApplication'; instanceId: string; active: boolean | null | undefined }
  | { field: 'capture'; recordId: string | null | undefined; phase: 'before' | 'after' | null }
  | { field: 'createAndBindCapture' }
  | { field: 'buffDuration'; durationMs: number | undefined }
  | { field: 'buffFact'; key: string; value: Value | null | undefined }
  | { field: 'buffToggleDisabled'; instanceIds: readonly string[]; disabled: boolean };

export type TimelineProjectBuffEdit =
  | { kind: 'toggle-revision'; instanceIds: readonly string[]; disabled: boolean; recordId?: string }
  | { kind: 'set-revision-value'; instanceId: string; value: { value: number; unit: QuantityUnit } | null };

export function editableRecordDefinitions(project: Project, record: TimelineRecord) {
  if (record.damage || record.reactionEvent || record.sceneHit) return [];
  return project.definitions.filter(definition => {
    if (record.kind === 'damage') return definition.damage !== undefined;
    if (definition.damage !== undefined) return false;
    return record.kind !== 'capture' || (!definition.nodes.length && !definition.effects.length);
  });
}

function deleteHitFact(target: SyncableHitTarget, subject: FactSubject, key: string): void {
  if (!target.facts?.length) return;
  const row = subjectFacts(target.facts, subject);
  if (row) delete row[key];
  const remaining = target.facts.filter(entry => Object.keys(entry.values).length > 0);
  if (remaining.length) target.facts = remaining;
  else delete target.facts;
}

export function editProjectBuff(project: Project, edit: TimelineProjectBuffEdit): void {
  if (edit.kind === 'set-revision-value') {
    applyEffectRevision(project, [edit.instanceId], { value: edit.value });
    return;
  }
  const record = edit.recordId ? project.timeline.find(row => row.id === edit.recordId) : undefined;
  if (record?.confirmedBuff) {
    const resolved = resolveConfirmedBuffGrants(project, record);
    if (resolved) {
      if (resolved.isEvent && resolved.revisionInstanceIds.length) {
        applyEffectRevision(project, resolved.revisionInstanceIds, { disabled: edit.disabled });
      }
      if (resolved.isPermanent || resolved.isHandoff) {
        record.facts ??= {};
        if (edit.disabled) {
          record.facts[BUFF_DISABLED_FACT_KEY] = {
            value: { kind: 'boolean', value: true },
            provenance: 'explicit',
            sourceRefs: [],
          };
        } else {
          delete record.facts[BUFF_DISABLED_FACT_KEY];
          if (!Object.keys(record.facts).length) delete record.facts;
        }
        if (resolved.isPermanent && edit.instanceIds.length) {
          // Ensure permanent null-source revision is not left disabled when user re-enables.
          if (!edit.disabled) applyEffectRevision(project, edit.instanceIds, { disabled: false });
        }
      }
      syncTimelineBuffEffects(project);
      return;
    }
  }
  if (edit.instanceIds.length) {
    applyEffectRevision(project, edit.instanceIds, { disabled: edit.disabled });
  }
}

export function editTimelineRecord(project: Project, id: string, edit: TimelineRecordEdit): void {
  const record = project.timeline.find(row => row.id === id);
  if (!record) return;
  switch (edit.field) {
    case 'order':
      record.order = edit.value;
      if (record.confirmedBuff) syncTimelineBuffEffects(project);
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
      if (record.damage) {
        clearHitFactSyncMarker(record, { kind: 'event' }, 'targetsHit');
        putHitFact(record.damage.facts ??= [], { kind: 'event' }, 'targetsHit',
          edit.value === null ? null : { kind: 'quantity', unit: 'count', value: edit.value });
      }
      break;
    case 'confirmedProc': {
      if (!record.damage) return;
      const build = project.candidate.actors.find(actor => actor.id === record.actor)?.build;
      const rule = findBuildHit(build, record.damage.hit)?.hit.confirmedProc;
      if (rule) {
        clearHitFactSyncMarker(record, { kind: 'event' }, rule.confirmedFact);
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
      const hitTarget = getSyncableHitTarget(record);
      if (!hitTarget) return;
      clearHitFactSyncMarker(record, edit.subject, edit.key);
      if (edit.value === undefined) {
        deleteHitFact(hitTarget, edit.subject, edit.key);
        syncTimelineBuffEffects(project);
      } else {
        putHitFact(hitTarget.facts ??= [], edit.subject, edit.key, edit.value, 'explicit');
      }
      break;
    }
    case 'effectApplication': {
      const hitTarget = getSyncableHitTarget(record);
      if (!hitTarget) return;
      clearHitAppSyncMarker(record, edit.instanceId);
      const rest = (hitTarget.effectApplications ?? []).filter(entry => entry.instanceId !== edit.instanceId);
      if (edit.active === undefined) {
        if (rest.length) hitTarget.effectApplications = rest;
        else delete hitTarget.effectApplications;
        syncTimelineBuffEffects(project);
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
    case 'buffDuration': {
      if (!record.confirmedBuff) return;
      const resolved = resolveConfirmedBuffGrants(project, record);
      if (!resolved) return;
      if (resolved.isEvent && resolved.maxDurationMs !== undefined) {
        if (edit.durationMs === undefined || edit.durationMs >= resolved.maxDurationMs) {
          delete record.confirmedBuff.remainingMs;
        } else {
          record.confirmedBuff.remainingMs = Math.max(1, Math.min(resolved.maxDurationMs, Math.round(edit.durationMs)));
        }
      } else {
        record.durationOverrideMs = Math.max(100, Math.min(TIMELINE_MAX_MS, Math.round(edit.durationMs ?? 10000)));
      }
      syncTimelineBuffEffects(project);
      break;
    }
    case 'buffFact': {
      if (!record.confirmedBuff) return;
      if (!isStorableBuffRecordFactKey(edit.key)) return;
      if (edit.value === undefined) {
        if (record.facts) {
          delete record.facts[edit.key];
          if (!Object.keys(record.facts).length) delete record.facts;
        }
      } else {
        (record.facts ??= {})[edit.key] = {
          value: edit.value,
          provenance: 'explicit',
          sourceRefs: [],
        };
      }
      syncTimelineBuffEffects(project);
      break;
    }
    case 'buffToggleDisabled':
      editProjectBuff(project, {
        kind: 'toggle-revision',
        instanceIds: edit.instanceIds,
        disabled: edit.disabled,
        recordId: record.id,
      });
      break;
  }
}
