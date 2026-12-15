import {
  calculationEffectInstanceId,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
} from '@leyline/engine';
import {
  definitionKey,
  projectSchema,
  type DefinitionRef,
  type FactSubject,
  type Project,
  type QuantityUnit,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import {
  calculatorEffectControls,
  resolveBuffRecipientScope,
  type BuffRecipientScope,
} from '../../calculator';
import { DEFAULT_CONDITIONAL_BUFF_DURATION_MS, isFieldHandoffEffect, resolveGlobalBuffLabel } from '../actions/timeline-quick-options';
import { clampTimeMs, TIMELINE_MAX_MS } from '../actions/timeline-scale';

type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];
export type TimelineGlobalBuffKind = 'resonance' | 'gleam' | 'scene' | 'field';

interface ActorTimelineGrantEntry {
  grant: BuildGrant;
  globalKind?: TimelineGlobalBuffKind;
  globalLabel?: string;
}

export function collectActorTimelineGrants(project: Project, actorId: string): ActorTimelineGrantEntry[] {
  const members = project.candidate.actors;
  const owner = members.find(actor => actor.id === actorId);
  if (!owner?.build) return [];
  const ownerName = owner.name ?? owner.build.character.identity.name;
  const entries: ActorTimelineGrantEntry[] = grantedBuildEffects(owner.build).map(grant => ({ grant }));
  const resonances = grantedResonances(members);
  if (resonances?.ownerId === actorId) {
    for (const grant of resonances.grants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      entries.push({
        grant,
        globalKind: 'resonance',
        globalLabel: resolveGlobalBuffLabel(refId, grant.resonance ?? '元素共鸣', ownerName, 'resonance'),
      });
    }
  }
  const polarField = grantedPolarFieldEffects(members);
  if (polarField?.ownerId === actorId) {
    for (const grant of polarField.grants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      entries.push({
        grant,
        globalKind: 'field',
        globalLabel: resolveGlobalBuffLabel(refId, grant.field ?? '极星辉域', ownerName, 'field'),
      });
    }
  }
  const gleamGrants = grantedGleamEffects(members).get(actorId);
  if (gleamGrants?.length) {
    for (const grant of gleamGrants) {
      const refId = (grant.effect.buff ?? grant.effect.identity).id;
      entries.push({
        grant,
        globalKind: 'gleam',
        globalLabel: resolveGlobalBuffLabel(refId, grant.gleam ?? '月兆满辉', ownerName, 'gleam'),
      });
    }
  }
  return entries;
}

export type TimelineProjectBuffEdit =
  | { kind: 'toggle-revision'; instanceIds: readonly string[]; disabled: boolean; recordId?: string }
  | { kind: 'set-revision-value'; instanceId: string; value: { value: number; unit: QuantityUnit } | null }
  | { kind: 'set-range'; id: string; startMs?: number; endMs?: number; durationMs?: number }
  | { kind: 'set-fact'; id: string; key: string; value: Value | undefined }
  | { kind: 'set-recipient'; id: string; recipientId: string | undefined }
  | { kind: 'move-recipient'; id: string; startMs: number; recipientId: string }
  | { kind: 'split'; id: string; splitMs: number; recipientId: string }
  | { kind: 'ungroup'; id: string };

export interface ResolvedTimelineBuff {
  buff: TimelineBuff;
  ownerId: string;
  ref: DefinitionRef;
  grants: BuildGrant[];
  globalKind?: TimelineGlobalBuffKind;
  globalLabel?: string;
  scope: BuffRecipientScope;
  supportsRecipient: boolean;
  isEvent: boolean;
  isPermanent: boolean;
  isHandoff: boolean;
  explicit: boolean;
  startMs: number;
  endMs: number;
  maxDurationMs?: number;
  disabled: boolean;
  instanceIds: string[];
  stackControl?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  parentId?: string;
  recipientId?: string;
}

function isMixedOwnerAndTeammateFieldBuff(grants: readonly BuildGrant[]): boolean {
  return grants.some(grant => grant.effect.recipient.role === 'owner')
    && grants.some(grant => {
      const r = grant.effect.recipient;
      return r.role === 'team' && Boolean(r.excludeOwner)
        && !r.elements?.length && !r.weaponTypes?.length && !r.moonsign && !r.hexerei;
    });
}

function aggregateGrantScope(grants: readonly BuildGrant[]): BuffRecipientScope {
  if (isMixedOwnerAndTeammateFieldBuff(grants)) return 'specific';
  const scopes = grants.map(grant => resolveBuffRecipientScope(grant.effect, grant.entity.calculation.bundle));
  if (scopes.includes('target')) return 'target';
  if (scopes.includes('team')) return 'team';
  if (scopes.includes('on-field')) return 'on-field';
  if (scopes.includes('specific')) return 'specific';
  return 'owner';
}

export interface AddTimelineBuffParams {
  actorId: string;
  ref: DefinitionRef;
  startMs: number;
  endMs?: number;
  durationMs?: number;
  parentId?: string;
  stacks?: number;
  recipientId?: string;
  facts?: Record<string, Value>;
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
  const targetKey = definitionKey(buff.buff);
  const matchedEntries = collectActorTimelineGrants(project, buff.actorId).filter(({ grant }) =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey
    || definitionKey(grant.effect.identity) === targetKey,
  );
  if (!matchedEntries.length) return null;
  const grants = matchedEntries.map(entry => entry.grant);
  const globalEntry = matchedEntries.find(entry => entry.globalKind);
  const globalKind = globalEntry?.globalKind;
  const globalLabel = globalEntry?.globalLabel;

  const scope = aggregateGrantScope(grants);
  const supportsRecipient = !globalKind && !isMixedOwnerAndTeammateFieldBuff(grants) && (scope === 'on-field' || scope === 'specific');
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

  const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
  let stackControl: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number } | undefined;
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      buff.actorId,
      buff.actorId,
      buff.actorId,
      owner?.build?.constellation,
    );
    if (!stackControl && controls.stacks) stackControl = controls.stacks;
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
    ...(globalKind ? { globalKind } : {}),
    ...(globalLabel ? { globalLabel } : {}),
    scope,
    supportsRecipient,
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
  const matchedEntries = collectActorTimelineGrants(project, actor.id).filter(({ grant }) =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey
    || definitionKey(grant.effect.identity) === targetKey,
  );
  const grants = matchedEntries.map(entry => entry.grant);
  const isGlobal = matchedEntries.some(entry => Boolean(entry.globalKind));
  const scope = aggregateGrantScope(grants);
  const supportsRecipient = !isGlobal && (scope === 'on-field' || scope === 'specific');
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
    endMs = clampTimeMs(Math.max(startMs + 1, Math.round(params.endMs)));
  } else {
    const defaultDurationMs = isEvent && maxDurationMs !== undefined
      ? (params.durationMs !== undefined ? Math.max(1, Math.min(TIMELINE_MAX_MS, Math.round(params.durationMs))) : maxDurationMs)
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
      actor.build.constellation,
    );
    if (controls.stacks) {
      const count = params.stacks !== undefined
        ? Math.max(0, Math.min(controls.stacks.max, Math.round(params.stacks)))
        : (controls.stacks.defaultValue ?? controls.stacks.max);
      facts[controls.stacks.key] = { kind: 'quantity', unit: 'count', value: count };
    }

    if (controls.hp && !('hpRatio' in facts)) {
      facts.hpRatio = { kind: 'quantity', unit: 'scalar', value: controls.hp.preset };
    }
  }

  if (params.facts) {
    Object.assign(facts, params.facts);
  }

  const candidateRecipientId = params.recipientId
    ?? (isHandoff
      ? (project.candidate.actors.find(member => member.id !== actor.id)?.id ?? actor.id)
      : supportsRecipient
        ? actor.id
        : undefined);
  const recipientId = candidateRecipientId && project.candidate.actors.some(member => member.id === candidateRecipientId)
    ? candidateRecipientId
    : undefined;
  const parentId = params.parentId && project.timeline.some(record => record.id === params.parentId)
    ? params.parentId
    : undefined;

  const buffs = (project.buffs ??= []);
  const shadowedIds = new Set<string>();
  let nextLaterStartMs: number | undefined;

  for (const existing of buffs) {
    if (existing.disabled) continue;
    if (existing.actorId !== actor.id || definitionKey(existing.buff) !== targetKey) continue;
    if ((existing.recipientId ?? '') !== (recipientId ?? '')) continue;
    if (existing.startMs === startMs) {
      shadowedIds.add(existing.id);
    } else if (existing.startMs < startMs && existing.endMs > startMs) {
      // Refreshing the same buff truncates the preceding interval cleanly at the new startMs.
      existing.endMs = Math.max(existing.startMs + 1, startMs);
    } else if (existing.startMs > startMs && existing.startMs < endMs) {
      if (nextLaterStartMs === undefined || existing.startMs < nextLaterStartMs) {
        nextLaterStartMs = existing.startMs;
      }
    }
  }

  if (shadowedIds.size) {
    project.buffs = buffs.filter(existing => !shadowedIds.has(existing.id));
  }
  if (nextLaterStartMs !== undefined) {
    endMs = Math.max(startMs + 1, nextLaterStartMs);
  }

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

export function splitTimelineBuff(
  project: Project,
  id: string,
  splitMs: number,
  recipientId: string,
): string | null {
  const entry = project.buffs?.find(item => item.id === id);
  if (!entry) return null;
  if (!project.candidate.actors.some(actor => actor.id === recipientId)) return null;
  const durationMs = entry.endMs - entry.startMs;
  if (durationMs < 2) return null;
  const cutMs = Math.max(entry.startMs + 1, Math.min(entry.endMs - 1, Math.round(splitMs)));
  const originalEndMs = entry.endMs;
  entry.endMs = cutMs;
  const nextId = nextTimelineBuffId(project);
  const tail: TimelineBuff = {
    id: nextId,
    actorId: entry.actorId,
    buff: { ...entry.buff },
    startMs: cutMs,
    endMs: originalEndMs,
    recipientId,
    ...(entry.parentId ? { parentId: entry.parentId } : {}),
    ...(entry.disabled ? { disabled: true } : {}),
    ...(entry.facts ? { facts: JSON.parse(JSON.stringify(entry.facts)) as Record<string, Value> } : {}),
  };
  (project.buffs ??= []).push(tail);
  projectSchema.parse(project);
  return nextId;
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
    const defaultDurationMs = (resolved?.isEvent ? resolved.maxDurationMs : undefined) ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS;

    if (edit.startMs !== undefined && edit.endMs === undefined && !('durationMs' in edit)) {
      moveTimelineBuff(project, edit.id, edit.startMs);
      return;
    }

    const nextStartMs = edit.startMs !== undefined
      ? Math.min(clampTimeMs(Math.round(edit.startMs)), TIMELINE_MAX_MS - 1)
      : buff.startMs;

    let nextEndMs = buff.endMs;
    if (edit.endMs !== undefined) {
      nextEndMs = clampTimeMs(Math.max(nextStartMs + 1, Math.round(edit.endMs)));
    } else if ('durationMs' in edit) {
      const requestedDur = edit.durationMs === undefined ? defaultDurationMs : Math.max(1, Math.round(edit.durationMs));
      const clampedDur = Math.min(TIMELINE_MAX_MS, requestedDur);
      nextEndMs = clampTimeMs(Math.max(nextStartMs + 1, nextStartMs + clampedDur));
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
    return;
  }

  if (edit.kind === 'move-recipient') {
    const buff = project.buffs?.find(entry => entry.id === edit.id);
    if (!buff) return;
    moveTimelineBuff(project, edit.id, edit.startMs);
    if (project.candidate.actors.some(actor => actor.id === edit.recipientId)) {
      buff.recipientId = edit.recipientId;
    }
    return;
  }

  if (edit.kind === 'split') {
    splitTimelineBuff(project, edit.id, edit.splitMs, edit.recipientId);
  }
}
