import { inferActionKind, listActionCandidateHits, spawnActionChildren } from '@leyline/engine';
import {
  characterHitRef,
  derivedSourceKey,
  findBuildHit,
  projectSchema,
  type Project,
} from '@leyline/schema';
import { clampTimeMs } from '../actions/timeline-scale';
import type { TimelineRecord } from '../inspector/inspector-format';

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

function actionDefMatchesHit(project: Project, actorId: string, actionId: string | undefined, hitId: string): boolean {
  if (!actionId) return false;
  const actionDef = project.actionStates
    ?.find(state => state.actorId === actorId)
    ?.actions.actions.find(entry => entry.id === actionId);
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
export function replaceActionDerivedHit(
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
export function appendActionDerivedHit(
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

function isDerivedRecordManuallyEdited(record: TimelineRecord): boolean {
  if (record.timeOverrideMs !== undefined) return true;
  if (record.derivedFrom?.slotKey.startsWith('custom:')) return true;
  if (record.kind === 'damage' && record.damage) {
    if (record.damage.crit !== 'expected') return true;
    if (record.damage.reaction !== 'none') return true;
    if (record.damage.facts?.length) return true;
    if (record.damage.effectApplications?.length) return true;
    if (record.damage.hitOrdinal !== undefined) return true;
  }
  return false;
}

/**
 * Refreshes unmodified auto-derived hits, particles, captures, and child buffs for `actionRecordId`
 * after changing its action definition, variant, or channel hold duration, while preserving any
 * user-customized derived child hits.
 */
export function refreshActionDerivedChildren(project: Project, actionRecordId: string): void {
  const action = project.timeline.find(entry => entry.id === actionRecordId && entry.kind === 'action');
  if (!action) return;

  const removableIds = new Set<string>();
  const keptCaptureIds = new Set<string>();
  for (const entry of project.timeline) {
    if (entry.derivedFrom?.actionRecordId !== actionRecordId) continue;
    if (isDerivedRecordManuallyEdited(entry)) {
      const capId = entry.damage?.capture?.recordId;
      if (capId) keptCaptureIds.add(capId);
      continue;
    }
    removableIds.add(entry.id);
  }
  for (const capId of keptCaptureIds) removableIds.delete(capId);

  if (removableIds.size > 0) {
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

  if (Array.isArray(project.buffs)) {
    project.buffs = project.buffs.filter(buff => {
      if (buff.parentId !== actionRecordId) return true;
      const manuallyEdited = Boolean(
        buff.disabled
        || buff.recipientId !== undefined
        || Object.keys(buff.facts ?? {}).length > 0,
      );
      return manuallyEdited;
    });
  }

  const { spawnedRecords } = spawnActionChildren(project, [actionRecordId], {
    ...(project.timing ? { timing: project.timing } : {}),
    spawnBuffs: Array.isArray(project.buffs),
  });
  if (project.objective.damageIds) {
    for (const spawned of spawnedRecords) {
      if (spawned.kind === 'damage' && !project.objective.damageIds.includes(spawned.id)) {
        project.objective.damageIds.push(spawned.id);
      }
    }
  }
}
