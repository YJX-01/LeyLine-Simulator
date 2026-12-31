import {
  inferActionKind,
  listActionCandidateHits,
  mergeActionVariantSpec,
  spawnActionChildren,
} from '@leyline/engine';
import {
  characterHitRef,
  derivedSourceKey,
  findBuildHit,
  projectSchema,
  putHitFact,
  subjectFacts,
  type ActionChannelDeclaration,
  type DamageRequest,
  type FactSubject,
  type Project,
  type Value,
} from '@leyline/schema';
import { addAttributeCapture, setDamageSelected } from '../../../../entities/combat/project/mutations';
import {
  clampTimeMs,
  inferDefaultStellarVariant,
  type TimelineRecord,
} from '../../../../entities/project/timeline';

export function ungroupTimelineRecord(project: Project, id: string): boolean {
  const record = project.timeline.find(entry => entry.id === id);
  if (!record || (!record.derivedFrom && record.provenance !== 'derived')) return false;
  delete record.derivedFrom;
  delete record.provenance;
  delete record.timeOverrideMs;
  return true;
}

function nextDerivedHitId(project: Project, actionId: string): string {
  const used = new Set<string>([
    ...project.timeline.map(record => record.id),
    ...(project.buffs ?? []).map(buff => buff.id),
  ]);
  const prefix = actionId.length <= 140 ? `derived-${actionId}` : `derived-${actionId.slice(0, 140)}`;
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index++;
  return `${prefix}-${index}`;
}

function findActorActionDef(project: Project, actorId: string, actionId: string | undefined) {
  if (!actionId) return undefined;
  return project.actorActions
    ?.find(state => state.actorId === actorId)
    ?.actions.actions.find(entry => entry.id === actionId);
}

function clampChannelHoldDuration(channel: ActionChannelDeclaration | null | undefined, rawMs: number): number {
  const minMs = channel?.minDurationMs ?? 0;
  const maxMs = channel?.maxDurationMs ?? 3600000;
  return Math.max(minMs, Math.min(maxMs, Math.round(rawMs)));
}

function actionDefMatchesHit(project: Project, actorId: string, actionId: string | undefined, hitId: string): boolean {
  const actionDef = findActorActionDef(project, actorId, actionId);
  if (!actionDef) return false;
  return Boolean(
    actionDef.hits.some(hit => hit.hitId === hitId)
    || Object.values(actionDef.variants ?? {}).some(variant =>
      variant.hits?.some(hit => hit.hitId === hitId)
      || variant.summonCadence?.hitId === hitId
      || variant.summonCadences?.some(cadence => cadence.hitId === hitId),
    )
    || actionDef.summonCadence?.hitId === hitId
    || actionDef.summonCadences?.some(cadence => cadence.hitId === hitId),
  );
}

function resolveAutoCaptureForDerivedHit(
  project: Project,
  action: TimelineRecord,
  hitTimeMs: number,
  hitOrder: number,
  snapshot: NonNullable<ReturnType<typeof findBuildHit>>['hit']['snapshot'],
): NonNullable<NonNullable<TimelineRecord['damage']>['capture']> | undefined {
  if (!snapshot) return undefined;
  const actionPrecedesHit = action.timeMs < hitTimeMs || (action.timeMs === hitTimeMs && action.order < hitOrder);
  if (snapshot.sourceKind === 'capture-only') {
    const existingCapture = project.timeline
      .filter(entry =>
        entry.kind === 'capture'
        && entry.actor === action.actor
        && entry.skillId === snapshot.sourceSkillId
        && (entry.timeMs < hitTimeMs || (entry.timeMs === hitTimeMs && entry.order < hitOrder)),
      )
      .sort((a, b) => b.timeMs - a.timeMs || b.order - a.order)[0];
    return existingCapture ? { recordId: existingCapture.id, phase: 'after' } : undefined;
  }
  if (action.skillId === snapshot.sourceSkillId && actionPrecedesHit) {
    return { recordId: action.id, phase: 'after' };
  }
  return undefined;
}

/**
 * Replaces the target hit on an existing derived child hit record under `actionId` in place,
 * preserving its NLE group link, timing, and objective membership without re-expanding any actions.
 */
function replaceActionDerivedHit(
  project: Project,
  actionId: string,
  hitRecordId: string,
  nextHitId: string,
): string {
  const action = project.timeline.find(entry => entry.id === actionId && entry.kind === 'action');
  if (!action) throw new Error('未找到对应的动作记录。');
  const hitRecord = project.timeline.find(entry =>
    entry.id === hitRecordId
    && entry.kind === 'damage'
    && Boolean(entry.damage)
    && entry.derivedFrom?.actionRecordId === actionId,
  );
  if (!hitRecord || !hitRecord.damage) throw new Error('未找到该动作下的派生命中记录。');
  const actor = project.candidate.actors.find(entry => entry.id === action.actor);
  if (!actor?.build) throw new Error('该队员缺少配装快照，无法替换命中。');
  const hitRef = characterHitRef(actor.build.character, nextHitId);
  const found = findBuildHit(actor.build, hitRef);
  if (!found) throw new Error('所选命中不属于当前角色配装。');

  if (hitRecord.damage.hit.hitId === nextHitId && hitRecord.damage.hit.definition.id === hitRef.definition.id) {
    return hitRecord.id;
  }

  const prevFound = findBuildHit(actor.build, hitRecord.damage.hit);
  const sameElement = prevFound?.hit.element === found.hit.element;
  const nextReaction = sameElement ? (hitRecord.damage.reaction ?? 'none') : 'none';
  const autoCapture = resolveAutoCaptureForDerivedHit(project, action, hitRecord.timeMs, hitRecord.order, found.hit.snapshot);

  hitRecord.damage = {
    hit: hitRef,
    crit: hitRecord.damage.crit ?? 'expected',
    reaction: nextReaction,
    ...(autoCapture ? { capture: autoCapture } : {}),
  };
  if (hitRecord.actionId !== undefined && !actionDefMatchesHit(project, action.actor, hitRecord.actionId, nextHitId)) {
    delete hitRecord.actionId;
  }
  projectSchema.parse(project);
  return hitRecord.id;
}

/**
 * Appends a new real derived child hit record linked to `actionId` via `derivedFrom`
 * without re-expanding other actions or writing shell definitions in native timeline mode.
 */
function appendActionDerivedHit(
  project: Project,
  actionId: string,
  hitId: string,
  offsetMs?: number,
): string {
  const action = project.timeline.find(entry => entry.id === actionId && entry.kind === 'action');
  if (!action) throw new Error('未找到对应的动作记录。');
  const actor = project.candidate.actors.find(entry => entry.id === action.actor);
  if (!actor?.build) throw new Error('该队员缺少配装快照，无法追加命中。');
  const hitRef = characterHitRef(actor.build.character, hitId);
  const found = findBuildHit(actor.build, hitRef);
  if (!found) throw new Error('所选命中不属于当前角色配装。');

  let resolvedOffsetMs = offsetMs;
  if (resolvedOffsetMs === undefined) {
    const talent = actor.build.character.talents.find(entry => entry.id === action.skillId);
    const kind = inferActionKind({
      actionKind: action.actionKind,
      actionVariant: action.actionVariant,
      fieldSwitch: Boolean(action.fieldSwitch),
      talentCategory: talent?.category,
    });
    const candidates = listActionCandidateHits(actor.build, action.skillId, kind);
    const matched = candidates.find(entry => entry.hitId === hitId)
      ?? listActionCandidateHits(actor.build).find(entry => entry.hitId === hitId);
    resolvedOffsetMs = matched?.defaultOffsetMs ?? 0;
  }

  const hitTimeMs = clampTimeMs(action.timeMs + Math.max(0, Math.round(resolvedOffsetMs)));
  const maxOrderAtTime = project.timeline
    .filter(entry => entry.timeMs === hitTimeMs)
    .reduce((max, entry) => Math.max(max, entry.order), -1);
  const order = Math.max(maxOrderAtTime + 1, hitTimeMs === action.timeMs ? action.order + 1 : 0);

  const existingDerivedKeys = new Set<string>(
    project.timeline.flatMap(entry => (entry.derivedFrom ? [derivedSourceKey(entry.derivedFrom)] : [])),
  );
  const slotKey = `custom:${hitId}`;
  let ordinal = 0;
  while (existingDerivedKeys.has(derivedSourceKey({ actionRecordId: action.id, slotKey, ordinal }))) {
    ordinal++;
  }
  const derivedFrom = { actionRecordId: action.id, slotKey, ordinal };

  const id = nextDerivedHitId(project, action.id);
  const autoCapture = resolveAutoCaptureForDerivedHit(project, action, hitTimeMs, order, found.hit.snapshot);
  const actionPrecedesHit = action.timeMs < hitTimeMs || (action.timeMs === hitTimeMs && action.order < order);
  const matchingActionId = actionDefMatchesHit(project, action.actor, action.actionId, hitId) ? action.actionId : undefined;

  const record: TimelineRecord = {
    id,
    actor: action.actor,
    kind: 'damage',
    timeMs: hitTimeMs,
    order,
    provenance: 'derived',
    derivedFrom,
    timingSource: 'estimated',
    damage: {
      hit: hitRef,
      crit: 'expected',
      reaction: 'none',
      ...(autoCapture ? { capture: autoCapture } : {}),
    },
    ...(matchingActionId ? { actionId: matchingActionId } : {}),
    ...(actionPrecedesHit ? { sourceEventIds: [action.id] } : {}),
  };

  project.timeline.push(record);
  if (project.objective.damageIds && !project.objective.damageIds.includes(id)) {
    project.objective.damageIds.push(id);
  }
  projectSchema.parse(project);
  return id;
}

function isDerivedRecordManuallyEdited(
  record: TimelineRecord,
  actionRecordId: string,
  derivedCaptureIds: ReadonlySet<string>,
): boolean {
  if (record.timeOverrideMs !== undefined) return true;
  if (record.derivedFrom?.slotKey.startsWith('custom:')) return true;
  if (record.kind === 'damage' && record.damage) {
    if (record.damage.crit !== 'expected') return true;
    if (record.damage.reaction !== 'none') return true;
    if (record.damage.facts?.length) return true;
    if (record.damage.effectApplications?.length) return true;
    if (record.damage.hitOrdinal !== undefined) return true;
    if (record.damage.capture !== undefined) {
      const capId = record.damage.capture.recordId;
      if (
        capId === null
        || record.damage.capture.phase === 'before'
        || (capId !== actionRecordId && !derivedCaptureIds.has(capId))
      ) {
        return true;
      }
    }
  }
  return false;
}

function nextOrderAtTime(project: Project, timeMs: number): number {
  let maxOrder = -1;
  for (const entry of project.timeline) {
    if (entry.timeMs === timeMs && entry.order > maxOrder) maxOrder = entry.order;
  }
  return maxOrder + 1;
}

interface DerivedHitMigration {
  crit: DamageRequest['crit'];
  reaction: DamageRequest['reaction'];
  facts: DamageRequest['facts'];
  effectApplications: DamageRequest['effectApplications'];
  hitOrdinal: DamageRequest['hitOrdinal'];
  timeOverrideMs: TimelineRecord['timeOverrideMs'];
  capture: DamageRequest['capture'];
}

interface RemovedDerivedHitSlot {
  edit?: DerivedHitMigration;
  selectedInObjective?: boolean;
  claimed?: boolean;
}

/**
 * Refreshes grouped derived hits, particles, captures (and child buffs/states on `'replace'`) for `actionRecordId`
 * without clobbering later casts or ungrouped/split-off tails, while migrating matching manual hit edits.
 */
function refreshActionDerivedChildren(
  project: Project,
  actionRecordId: string,
  mode: 'hold' | 'replace',
): void {
  const action = project.timeline.find(entry => entry.id === actionRecordId && entry.kind === 'action');
  if (!action) return;

  const derivedCaptureIds = new Set<string>(
    project.timeline
      .filter(entry => entry.kind === 'capture' && entry.derivedFrom?.actionRecordId === actionRecordId)
      .map(entry => entry.id),
  );
  const derivedEntries = project.timeline
    .filter(entry => entry.derivedFrom?.actionRecordId === actionRecordId)
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  const removableIds = new Set<string>();
  const keptCaptureIds = new Set<string>();
  for (const entry of derivedEntries) {
    const isCustom = entry.derivedFrom!.slotKey.startsWith('custom:');
    if (mode === 'hold') {
      if (isDerivedRecordManuallyEdited(entry, actionRecordId, derivedCaptureIds)) {
        const capId = entry.damage?.capture?.recordId;
        if (capId) keptCaptureIds.add(capId);
        continue;
      }
      removableIds.add(entry.id);
      continue;
    }
    if (isCustom) {
      const capId = entry.damage?.capture?.recordId;
      if (capId) keptCaptureIds.add(capId);
      continue;
    }
    removableIds.add(entry.id);
  }
  for (const capId of keptCaptureIds) removableIds.delete(capId);

  const objectiveSet = project.objective.damageIds ? new Set(project.objective.damageIds) : undefined;
  const removedCaptureSlotById = new Map<string, string>();
  const removedHitByExactKey = new Map<string, RemovedDerivedHitSlot>();
  const removedHitsByHitId = new Map<string, RemovedDerivedHitSlot[]>();
  if (removableIds.size > 0) {
    for (const entry of derivedEntries) {
      if (!removableIds.has(entry.id)) continue;
      if (entry.kind === 'capture' && entry.derivedFrom) {
        removedCaptureSlotById.set(entry.id, entry.derivedFrom.slotKey);
      }
      if (entry.kind !== 'damage' || !entry.damage) continue;
      const hitId = entry.damage.hit.hitId;
      const slot: RemovedDerivedHitSlot = {};
      if (mode === 'replace' && isDerivedRecordManuallyEdited(entry, actionRecordId, derivedCaptureIds)) {
        slot.edit = {
          crit: entry.damage.crit,
          reaction: entry.damage.reaction,
          facts: entry.damage.facts,
          effectApplications: entry.damage.effectApplications,
          hitOrdinal: entry.damage.hitOrdinal,
          timeOverrideMs: entry.timeOverrideMs,
          capture: entry.damage.capture,
        };
      }
      if (objectiveSet) slot.selectedInObjective = objectiveSet.has(entry.id);
      if (entry.derivedFrom) {
        removedHitByExactKey.set(`${hitId}|${derivedSourceKey(entry.derivedFrom)}`, slot);
      }
      const queue = removedHitsByHitId.get(hitId) ?? [];
      queue.push(slot);
      removedHitsByHitId.set(hitId, queue);
    }

    project.timeline = project.timeline.filter(entry => !removableIds.has(entry.id));
    for (const entry of project.timeline) {
      if (entry.sourceEventIds?.length) {
        const nextSources = entry.sourceEventIds.filter(srcId => !removableIds.has(srcId));
        if (nextSources.length) entry.sourceEventIds = nextSources;
        else delete entry.sourceEventIds;
      }
      if (entry.damage?.capture?.recordId && removableIds.has(entry.damage.capture.recordId)) {
        delete entry.damage.capture;
      }
    }
    if (project.objective.damageIds) {
      project.objective.damageIds = project.objective.damageIds.filter(dmgId => !removableIds.has(dmgId));
    }
  }

  if (mode === 'replace') {
    if (Array.isArray(project.buffs)) {
      project.buffs = project.buffs.filter(buff => buff.parentId !== actionRecordId);
    }
    if (project.stateOverrides) {
      const remaining = project.stateOverrides.filter(entry => entry.parentId !== actionRecordId);
      if (remaining.length) project.stateOverrides = remaining;
      else delete project.stateOverrides;
    }
  }

  const { spawnedRecords } = spawnActionChildren(project, [actionRecordId], {
    spawnBuffs: mode === 'replace' && Array.isArray(project.buffs),
    spawnStates: mode === 'replace',
  });

  const spawnedCaptureIdBySlot = new Map<string, string>();
  const matchedBySpawnedId = new Map<string, RemovedDerivedHitSlot>();
  for (const spawned of spawnedRecords) {
    if (spawned.kind === 'capture' && spawned.derivedFrom) {
      spawnedCaptureIdBySlot.set(spawned.derivedFrom.slotKey, spawned.id);
    }
    if (spawned.kind === 'damage' && spawned.damage && spawned.derivedFrom) {
      const exactSlot = removedHitByExactKey.get(`${spawned.damage.hit.hitId}|${derivedSourceKey(spawned.derivedFrom)}`);
      if (exactSlot && !exactSlot.claimed) {
        exactSlot.claimed = true;
        matchedBySpawnedId.set(spawned.id, exactSlot);
      }
    }
  }

  for (const spawned of spawnedRecords) {
    if (spawned.kind !== 'damage') continue;
    let prevSlot = matchedBySpawnedId.get(spawned.id);
    if (!prevSlot && spawned.damage) {
      const fallback = removedHitsByHitId.get(spawned.damage.hit.hitId)?.find(slot => !slot.claimed);
      if (fallback) {
        fallback.claimed = true;
        prevSlot = fallback;
      }
    }
    if (mode === 'replace' && spawned.damage && prevSlot?.edit) {
      const migrated = prevSlot.edit;
      spawned.damage.crit = migrated.crit;
      spawned.damage.reaction = migrated.reaction;
      if (migrated.facts !== undefined) spawned.damage.facts = migrated.facts;
      if (migrated.effectApplications !== undefined) spawned.damage.effectApplications = migrated.effectApplications;
      if (migrated.hitOrdinal !== undefined) spawned.damage.hitOrdinal = migrated.hitOrdinal;
      if (migrated.timeOverrideMs !== undefined) {
        spawned.timeOverrideMs = migrated.timeOverrideMs;
        if (migrated.timeOverrideMs !== spawned.timeMs) {
          spawned.timeMs = migrated.timeOverrideMs;
          spawned.order = nextOrderAtTime(project, migrated.timeOverrideMs);
        }
      }
      if (migrated.capture !== undefined) {
        const capId = migrated.capture.recordId;
        if (capId === null) {
          spawned.damage.capture = migrated.capture;
        } else if (removedCaptureSlotById.has(capId)) {
          const nextCapId = spawnedCaptureIdBySlot.get(removedCaptureSlotById.get(capId)!);
          if (nextCapId) {
            spawned.damage.capture = { recordId: nextCapId, phase: migrated.capture.phase };
          }
        } else if (!removableIds.has(capId) && project.timeline.some(entry => entry.id === capId)) {
          spawned.damage.capture = migrated.capture;
        }
      }
    }
    if (
      project.objective.damageIds
      && prevSlot?.selectedInObjective !== false
      && !project.objective.damageIds.includes(spawned.id)
    ) {
      project.objective.damageIds.push(spawned.id);
    }
  }
}

export type TimelineRecordEdit =
  | { field: 'order'; value: number }
  | { field: 'source'; value: string }
  | { field: 'crit'; value: DamageRequest['crit'] }
  | { field: 'reaction'; value: DamageRequest['reaction'] }
  | { field: 'targetsHit'; value: number | null }
  | { field: 'target'; value: boolean }
  | { field: 'durationOverrideMs'; value: number | undefined }
  | { field: 'holdDurationMs'; value: number | undefined }
  | { field: 'actionDefinition'; actionId: string }
  | { field: 'actionVariant'; variant: string | undefined }
  | { field: 'resetTimeOverride' }
  | { field: 'hitOrdinal'; value: number | undefined }
  | { field: 'hitFact'; subject: FactSubject; key: string; value: Value | null | undefined }
  | { field: 'effectApplication'; instanceId: string; active: boolean | null | undefined }
  | { field: 'capture'; recordId: string | null | undefined; phase: 'before' | 'after' | null }
  | { field: 'createAndBindCapture' }
  | { field: 'ungroup' }
  | { field: 'replace-derived-hit'; hitRecordId: string; hitId: string }
  | { field: 'reactionElement'; element: NonNullable<TimelineRecord['reactionEvent']>['element'] }
  | { field: 'reactionCoefficient'; coefficient: number }
  | { field: 'append-derived-hit'; hitId: string; offsetMs?: number };

function getEditableHitTarget(record: TimelineRecord) {
  if (record.kind !== 'damage') return undefined;
  return record.damage ?? record.reactionEvent;
}

function deleteHitFact(target: NonNullable<TimelineRecord['damage']> | NonNullable<TimelineRecord['reactionEvent']>, subject: FactSubject, key: string): void {
  if (!target.facts?.length) return;
  const row = subjectFacts(target.facts, subject);
  if (row) delete row[key];
  const remaining = target.facts.filter(entry => Object.keys(entry.values).length > 0);
  if (remaining.length) target.facts = remaining;
  else delete target.facts;
}

export function editTimelineRecord(project: Project, id: string, edit: TimelineRecordEdit): void {
  const record = project.timeline.find(row => row.id === id);
  if (!record) return;
  switch (edit.field) {
    case 'order':
      record.order = edit.value;
      break;
    case 'target':
      if (record.kind === 'damage') setDamageSelected(project, id, edit.value);
      break;
    case 'durationOverrideMs':
      if (record.kind !== 'action' && !record.fieldSwitch) return;
      if (edit.value === undefined) delete record.durationOverrideMs;
      else record.durationOverrideMs = edit.value;
      break;
    case 'holdDurationMs': {
      if (record.kind !== 'action') return;
      if (edit.value === undefined) {
        delete record.holdDurationMs;
      } else {
        const actionDef = findActorActionDef(project, record.actor, record.actionId);
        const channel = mergeActionVariantSpec(actionDef, record.actionVariant).channel;
        if (actionDef && !channel) delete record.holdDurationMs;
        else record.holdDurationMs = clampChannelHoldDuration(channel, edit.value);
      }
      refreshActionDerivedChildren(project, record.id, 'hold');
      break;
    }
    case 'actionDefinition': {
      if (record.kind !== 'action') return;
      const actionDef = findActorActionDef(project, record.actor, edit.actionId);
      if (!actionDef) return;
      const isSameAction = record.actionId === actionDef.id;
      record.actionId = actionDef.id;
      if (actionDef.kind) record.actionKind = actionDef.kind;
      else delete record.actionKind;
      if (actionDef.skillId) record.skillId = actionDef.skillId;
      else delete record.skillId;
      const nextVariant = inferDefaultStellarVariant(project, actionDef.variants) ?? actionDef.variant;
      if (nextVariant !== undefined) record.actionVariant = nextVariant;
      else delete record.actionVariant;
      const channel = mergeActionVariantSpec(actionDef, record.actionVariant).channel;
      if (channel) {
        record.holdDurationMs = clampChannelHoldDuration(
          channel,
          (isSameAction ? record.holdDurationMs : undefined) ?? channel.defaultDurationMs,
        );
      } else {
        delete record.holdDurationMs;
      }
      delete record.durationOverrideMs;
      refreshActionDerivedChildren(project, record.id, 'replace');
      break;
    }
    case 'actionVariant': {
      if (record.kind !== 'action') return;
      if (edit.variant === undefined || edit.variant === '') delete record.actionVariant;
      else record.actionVariant = edit.variant;
      const actionDef = findActorActionDef(project, record.actor, record.actionId);
      if (actionDef) {
        const channel = mergeActionVariantSpec(actionDef, record.actionVariant).channel;
        if (channel) record.holdDurationMs = clampChannelHoldDuration(channel, record.holdDurationMs ?? channel.defaultDurationMs);
        else delete record.holdDurationMs;
      }
      refreshActionDerivedChildren(project, record.id, 'replace');
      break;
    }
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
    case 'reactionElement':
      if (record.reactionEvent) record.reactionEvent.element = edit.element;
      break;
    case 'reactionCoefficient':
      if (record.reactionEvent) record.reactionEvent.coefficient = edit.coefficient;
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
      const latestRecord = project.timeline.find(entry => entry.id === id);
      if (latestRecord?.damage) latestRecord.damage.capture = { recordId: captureId, phase: 'after' };
      break;
    }
  }
}
