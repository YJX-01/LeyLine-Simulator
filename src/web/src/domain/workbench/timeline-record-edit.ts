import {
  calculationEffectInstanceId,
  grantedBuildEffects,
} from '@leyline/engine';
import {
  definitionKey,
  findBuildHit,
  projectSchema,
  putHitFact,
  subjectFacts,
  type DamageRequest,
  type DefinitionRef,
  type FactSubject,
  type Project,
  type QuantityUnit,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import { calculatorEffectControls } from '../calculator/buffs/controls';
import { setDamageSelected } from './axis-input';
import { addAttributeCapture } from './real-project';
import { DEFAULT_CONDITIONAL_BUFF_DURATION_MS, isFieldHandoffEffect } from './timeline-quick-options';
import { clampTimeMs, TIMELINE_MAX_MS } from './timeline-scale';

type TimelineRecord = Project['timeline'][number];
type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];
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
  | { field: 'ungroup' };

export type TimelineProjectBuffEdit =
  | { kind: 'toggle-revision'; instanceIds: readonly string[]; disabled: boolean; recordId?: string }
  | { kind: 'set-revision-value'; instanceId: string; value: { value: number; unit: QuantityUnit } | null }
  | { kind: 'set-range'; id: string; startMs?: number; endMs?: number; durationMs?: number }
  | { kind: 'set-fact'; id: string; key: string; value: Value | undefined }
  | { kind: 'set-recipient'; id: string; recipientId: string | undefined }
  | { kind: 'ungroup'; id: string };

export interface ResolvedTimelineBuff {
  buff: TimelineBuff;
  ownerId: string;
  ref: DefinitionRef;
  grants: BuildGrant[];
  isEvent: boolean;
  isPermanent: boolean;
  isHandoff: boolean;
  explicit: boolean;
  startMs: number;
  endMs: number;
  maxDurationMs?: number;
  disabled: boolean;
  instanceIds: string[];
  stackControl?: { key: string; max: number; subject?: FactSubject };
  counterSpec?: { fact: string; cap: number; overflowFact?: string };
  parentId?: string;
  recipientId?: string;
}

export interface AddTimelineBuffParams {
  actorId: string;
  ref: DefinitionRef;
  startMs: number;
  endMs?: number;
  durationMs?: number;
  parentId?: string;
  stacks?: number;
  counterValue?: number;
  recipientId?: string;
  facts?: Record<string, Value>;
}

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

export function nextTimelineBuffId(project: Project): string {
  const used = new Set<string>([
    ...project.timeline.map(record => record.id),
    ...(project.buffs ?? []).map(buff => buff.id),
  ]);
  let index = (project.buffs?.length ?? 0) + 1;
  while (used.has(`buff-${index}`)) index++;
  return `buff-${index}`;
}

export function resolveTimelineBuff(
  project: Project,
  buff: TimelineBuff,
): ResolvedTimelineBuff | null {
  const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
  if (!owner?.build) return null;
  const targetKey = definitionKey(buff.buff);
  const grants = grantedBuildEffects(owner.build).filter(grant =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey,
  );
  if (!grants.length) return null;

  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isPermanent = !isEvent;
  const isHandoff = grants.some(grant => isFieldHandoffEffect(grant.effect));
  const explicit = grants.some(grant => grant.effect.application === 'explicit');
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;
  const startMs = clampTimeMs(buff.startMs);
  const endMs = clampTimeMs(Math.max(startMs + 1, buff.endMs));

  const instanceIds: string[] = [];
  for (const grant of grants) {
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const id = calculationEffectInstanceId(buff.actorId, buffRef, buff.id);
    if (!instanceIds.includes(id)) instanceIds.push(id);
    if (isPermanent || (isHandoff && grant.effect.windowFact)) {
      const nullId = calculationEffectInstanceId(buff.actorId, buffRef, null);
      if (!instanceIds.includes(nullId)) instanceIds.push(nullId);
    }
  }

  const revisionsById = new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev]));
  const intervalInstanceIds = grants.map(grant =>
    calculationEffectInstanceId(buff.actorId, grant.effect.buff ?? grant.effect.identity, buff.id),
  );
  const revisionDisabled = intervalInstanceIds.length > 0
    && intervalInstanceIds.every(id => revisionsById.get(id)?.disabled === true);
  const disabled = Boolean(buff.disabled || revisionDisabled);

  let stackControl: { key: string; max: number; subject?: FactSubject } | undefined;
  let counterSpec: { fact: string; cap: number; overflowFact?: string } | undefined;
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      buff.actorId,
      buff.actorId,
      buff.actorId,
    );
    if (!stackControl && controls.stacks) stackControl = controls.stacks;
    if (!counterSpec && grant.effect.counter) {
      let cap = grant.effect.counter.cap;
      for (const bonus of grant.effect.counter.bonuses) {
        if (owner.build.constellation >= bonus.constellation) cap += bonus.extraCap ?? 0;
      }
      counterSpec = {
        fact: grant.effect.counter.fact,
        cap,
        ...(grant.effect.counter.overflowFact ? { overflowFact: grant.effect.counter.overflowFact } : {}),
      };
    }
  }

  const recipientId = buff.recipientId !== undefined
    && project.candidate.actors.some(actor => actor.id === buff.recipientId)
    ? buff.recipientId
    : undefined;

  return {
    buff,
    ownerId: buff.actorId,
    ref: buff.buff,
    grants,
    isEvent,
    isPermanent,
    isHandoff,
    explicit,
    startMs,
    endMs,
    maxDurationMs,
    disabled,
    instanceIds,
    stackControl,
    counterSpec,
    ...(buff.parentId ? { parentId: buff.parentId } : {}),
    recipientId,
  };
}

/**
 * Adds a buff object directly to `project.buffs` without touching
 * `project.timeline` or any damage record facts/applications.
 */
export function addTimelineBuff(project: Project, params: AddTimelineBuffParams): string {
  const actor = project.candidate.actors.find(entry => entry.id === params.actorId);
  if (!actor?.build) throw new Error('请选择持有增益的队员。');

  const targetKey = definitionKey(params.ref);
  const grants = grantedBuildEffects(actor.build).filter(grant =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey,
  );
  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isHandoff = grants.some(grant => isFieldHandoffEffect(grant.effect));
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;

  const rawStartMs = clampTimeMs(Math.round(params.startMs));
  const startMs = Math.min(rawStartMs, TIMELINE_MAX_MS - 1);

  let endMs: number;
  if (params.endMs !== undefined) {
    const clampedEnd = clampTimeMs(Math.max(startMs + 1, Math.round(params.endMs)));
    endMs = maxDurationMs !== undefined
      ? Math.max(startMs + 1, Math.min(clampedEnd, clampTimeMs(startMs + maxDurationMs)))
      : clampedEnd;
  } else {
    const defaultDurationMs = isEvent && maxDurationMs !== undefined
      ? (params.durationMs !== undefined ? Math.max(1, Math.min(maxDurationMs, Math.round(params.durationMs))) : maxDurationMs)
      : Math.max(100, Math.min(TIMELINE_MAX_MS, Math.round(params.durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS)));
    endMs = clampTimeMs(Math.max(startMs + 1, startMs + defaultDurationMs));
  }

  const facts: Record<string, Value> = {};
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      actor.id,
      actor.id,
      actor.id,
    );
    if (controls.stacks) {
      const count = params.stacks !== undefined
        ? Math.max(0, Math.min(controls.stacks.max, Math.round(params.stacks)))
        : controls.stacks.max;
      facts[controls.stacks.key] = { kind: 'quantity', unit: 'count', value: count };
    }
    if (grant.effect.counter && params.counterValue !== undefined) {
      let cap = grant.effect.counter.cap;
      for (const bonus of grant.effect.counter.bonuses) {
        if (actor.build.constellation >= bonus.constellation) cap += bonus.extraCap ?? 0;
      }
      facts[grant.effect.counter.fact] = {
        kind: 'quantity',
        unit: 'scalar',
        value: Math.max(0, Math.min(cap, params.counterValue)),
      };
    }

    if (!isEvent && controls.hp && !('hpRatio' in facts)) {
      facts.hpRatio = { kind: 'quantity', unit: 'scalar', value: controls.hp.preset };
    }
  }

  if (params.facts) {
    Object.assign(facts, params.facts);
  }

  const candidateRecipientId = params.recipientId
    ?? (isHandoff ? project.candidate.actors.find(member => member.id !== actor.id)?.id : undefined);
  const recipientId = candidateRecipientId && project.candidate.actors.some(member => member.id === candidateRecipientId)
    ? candidateRecipientId
    : undefined;
  const parentId = params.parentId && project.timeline.some(record => record.id === params.parentId)
    ? params.parentId
    : undefined;

  const id = nextTimelineBuffId(project);
  const entry: TimelineBuff = {
    id,
    actorId: actor.id,
    buff: { ...params.ref },
    startMs,
    endMs,
    ...(parentId ? { parentId } : {}),
    ...(recipientId ? { recipientId } : {}),
    ...(Object.keys(facts).length ? { facts } : {}),
  };

  (project.buffs ??= []).push(entry);
  projectSchema.parse(project);
  return id;
}

export function moveTimelineBuff(project: Project, id: string, nextStartMs: number): boolean {
  const entry = project.buffs?.find(item => item.id === id);
  if (!entry) return false;
  const durationMs = Math.max(1, entry.endMs - entry.startMs);
  const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
  const startMs = Math.max(0, Math.min(maxStart, Math.round(nextStartMs)));
  const endMs = clampTimeMs(Math.max(startMs + 1, startMs + durationMs));
  if (startMs === entry.startMs && endMs === entry.endMs) return false;
  entry.startMs = startMs;
  entry.endMs = endMs;
  return true;
}

export function ungroupTimelineBuff(project: Project, id: string): boolean {
  const entry = project.buffs?.find(item => item.id === id);
  if (!entry || entry.parentId === undefined) return false;
  delete entry.parentId;
  return true;
}

export function ungroupTimelineRecord(project: Project, id: string): boolean {
  const record = project.timeline.find(entry => entry.id === id);
  if (!record || (!record.derivedFrom && record.provenance !== 'derived')) return false;
  delete record.derivedFrom;
  delete record.provenance;
  delete record.timeOverrideMs;
  return true;
}

export function removeTimelineBuff(project: Project, id: string): boolean {
  if (!project.buffs?.length) return false;
  const before = project.buffs.length;
  const remaining = project.buffs.filter(entry => entry.id !== id);
  if (remaining.length === before) return false;
  project.buffs = remaining;
  return true;
}

export function removeTimelineBuffsForActor(project: Project, actorId: string): void {
  if (project.buffs === undefined) return;
  const validTimelineIds = new Set(project.timeline.map(record => record.id));
  const remaining: TimelineBuff[] = [];
  for (const entry of project.buffs) {
    if (entry.actorId === actorId) continue;
    if (entry.parentId !== undefined && !validTimelineIds.has(entry.parentId)) continue;
    if (entry.recipientId === actorId) {
      const next: TimelineBuff = { ...entry };
      delete next.recipientId;
      remaining.push(next);
    } else {
      remaining.push(entry);
    }
  }
  project.buffs = remaining;
}

/**
 * Updates `project.effectRevisions` for one or more engine effect instance IDs.
 * Removes redundant revisions when an instance is enabled with no numeric override.
 */
export function applyEffectRevision(
  project: Project,
  instanceIds: readonly string[],
  patch: { disabled?: boolean; value?: { value: number; unit: QuantityUnit } | null },
): void {
  if (!instanceIds.length) return;
  const revisions = [...(project.effectRevisions ?? [])];
  for (const instanceId of instanceIds) {
    const idx = revisions.findIndex(entry => entry.instanceId === instanceId);
    const existing = idx >= 0 ? revisions[idx] : undefined;
    const nextDisabled = patch.disabled !== undefined ? patch.disabled : (existing?.disabled ?? false);
    const nextValue = patch.value === undefined ? existing?.value : patch.value === null ? undefined : patch.value;
    if (!nextDisabled && !nextValue) {
      if (idx >= 0) revisions.splice(idx, 1);
    } else {
      const nextEntry = { instanceId, disabled: nextDisabled, ...(nextValue ? { value: nextValue } : {}) };
      if (idx >= 0) revisions[idx] = nextEntry;
      else revisions.push(nextEntry);
    }
  }
  if (revisions.length) project.effectRevisions = revisions;
  else delete project.effectRevisions;
}

export function editableRecordDefinitions(project: Project, record: TimelineRecord) {
  if (record.damage || record.reactionEvent || record.sceneHit) return [];
  return project.definitions.filter(definition => {
    if (record.kind === 'damage') return definition.damage !== undefined;
    if (definition.damage !== undefined) return false;
    return record.kind !== 'capture' || (!definition.nodes.length && !definition.effects.length);
  });
}

export function editProjectBuff(project: Project, edit: TimelineProjectBuffEdit): void {
  if (edit.kind === 'set-revision-value') {
    applyEffectRevision(project, [edit.instanceId], { value: edit.value });
    return;
  }

  if (edit.kind === 'ungroup') {
    ungroupTimelineBuff(project, edit.id);
    return;
  }

  if (edit.kind === 'toggle-revision') {
    const buff = edit.recordId
      ? project.buffs?.find(entry => entry.id === edit.recordId)
      : undefined;
    if (buff) {
      if (edit.disabled) {
        buff.disabled = true;
      } else {
        delete buff.disabled;
        if (edit.instanceIds.length) {
          applyEffectRevision(project, edit.instanceIds, { disabled: false });
        }
      }
      return;
    }
    if (edit.instanceIds.length) {
      applyEffectRevision(project, edit.instanceIds, { disabled: edit.disabled });
    }
    return;
  }

  if (edit.kind === 'set-range') {
    const buff = project.buffs?.find(entry => entry.id === edit.id);
    if (!buff) return;
    const resolved = resolveTimelineBuff(project, buff);
    const maxDurationMs = resolved?.isEvent ? resolved.maxDurationMs : undefined;

    if (edit.startMs !== undefined && edit.endMs === undefined && !('durationMs' in edit)) {
      moveTimelineBuff(project, edit.id, edit.startMs);
      return;
    }

    const nextStartMs = edit.startMs !== undefined
      ? Math.min(clampTimeMs(Math.round(edit.startMs)), TIMELINE_MAX_MS - 1)
      : buff.startMs;

    let nextEndMs = buff.endMs;
    if (edit.endMs !== undefined) {
      const clampedEnd = clampTimeMs(Math.max(nextStartMs + 1, Math.round(edit.endMs)));
      nextEndMs = maxDurationMs !== undefined
        ? Math.max(nextStartMs + 1, Math.min(clampedEnd, clampTimeMs(nextStartMs + maxDurationMs)))
        : clampedEnd;
    } else if ('durationMs' in edit) {
      const defaultDur = maxDurationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS;
      const requestedDur = edit.durationMs === undefined ? defaultDur : Math.max(1, Math.round(edit.durationMs));
      const cappedDur = maxDurationMs !== undefined ? Math.min(maxDurationMs, requestedDur) : Math.min(TIMELINE_MAX_MS, requestedDur);
      nextEndMs = clampTimeMs(Math.max(nextStartMs + 1, nextStartMs + cappedDur));
    } else {
      nextEndMs = Math.max(nextStartMs + 1, nextEndMs);
    }

    buff.startMs = nextStartMs;
    buff.endMs = nextEndMs;
    return;
  }

  if (edit.kind === 'set-fact') {
    const buff = project.buffs?.find(entry => entry.id === edit.id);
    if (!buff) return;
    if (edit.value === undefined) {
      if (buff.facts) {
        delete buff.facts[edit.key];
        if (!Object.keys(buff.facts).length) delete buff.facts;
      }
    } else {
      (buff.facts ??= {})[edit.key] = edit.value;
    }
    return;
  }

  if (edit.kind === 'set-recipient') {
    const buff = project.buffs?.find(entry => entry.id === edit.id);
    if (!buff) return;
    if (!edit.recipientId) {
      delete buff.recipientId;
    } else if (project.candidate.actors.some(actor => actor.id === edit.recipientId)) {
      buff.recipientId = edit.recipientId;
    }
  }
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
