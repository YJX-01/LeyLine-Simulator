import {
  definitionKey,
  type DefinitionRef,
  type EffectDefinition,
  type EffectInstance,
  type FactSubject,
  type Project,
  type TimelineBuff,
} from '@leyline/schema';
import { derivedTeamFactKeys } from '../../calculation/project/condition-presets';
import { calculationEffectInstanceId } from '../../calculation/runtime/effects';
import {
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
} from '../../calculation/runtime/grants';
import {
  calculatorEffectControls,
  resolveBuffRecipientScope,
  type BuffRecipientScope,
} from '../../calculation/snapshot';

const TIMELINE_MAX_MS = 3600000;

export type ProjectedGlobalBuffKind = 'resonance' | 'gleam' | 'scene' | 'field';
export type ProjectedBuffCategory = 'character' | 'weapon' | 'artifact' | 'scene' | 'resonance' | 'gleam';
export type TimelineBuildGrant = ReturnType<typeof grantedBuildEffects>[number];

export interface ResolvedTimelineBuffCore {
  buff: TimelineBuff;
  grants: TimelineBuildGrant[];
  globalKind?: ProjectedGlobalBuffKind;
  scope: BuffRecipientScope;
  supportsRecipient: boolean;
  isEvent: boolean;
  isHandoff: boolean;
  explicit: boolean;
  startMs: number;
  endMs: number;
  maxDurationMs?: number;
  disabled: boolean;
  instanceIds: string[];
  stackControl?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  recipientId?: string;
}

export interface ProjectedBuffSpanMeta {
  parentId?: string;
  isConfirmedRecord?: boolean;
  supportsRecipient?: boolean;
  unconfirmed?: boolean;
  requiresApplication?: boolean;
  permanent?: boolean;
  stacks?: number;
  maxStacks?: number;
  effectRef?: DefinitionRef;
}

export interface ProjectedBuffSpan {
  id: string;
  instanceIds: string[];
  recordId?: string;
  ownerId: string;
  recipientId: string;
  scope: BuffRecipientScope;
  globalKind?: ProjectedGlobalBuffKind;
  category: ProjectedBuffCategory;
  startMs: number;
  endMs: number;
  disabled: boolean;
  matchedGrant?: TimelineBuildGrant;
  sourceInstance?: EffectInstance;
  meta: ProjectedBuffSpanMeta;
}

function clampTimelineMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms)));
}

/** Return true when an event-triggered effect represents an on-field handoff from owner (e.g. TTDS). */
export function isFieldHandoffEffect(effect: EffectDefinition): boolean {
  return effect.trigger.kind === 'event'
    && !Array.isArray(effect.trigger.selector)
    && effect.trigger.selector.observation?.key === 'handoffFromOwner';
}

/** Return true when a permanent grant depends on explicit activation, window facts, stacks, HP, or toggles. */
export function isPermanentConditionalGrant(grant: TimelineBuildGrant, ownerId: string): boolean {
  if (grant.effect.trigger.kind !== 'permanent') return false;
  if (grant.effect.application === 'explicit' || grant.effect.windowFact) return true;
  const controls = calculatorEffectControls(grant.effect, grant.entity.calculation.bundle, ownerId, ownerId, ownerId);
  const nonDerivedFields = controls.fields.filter(
    field => !field.fromTrigger && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)),
  );
  return nonDerivedFields.length > 0 || Boolean(controls.stacks) || Boolean(controls.hp) || Boolean(controls.toggleFact);
}

/** Return true when a buff groups both an owner-scoped and an excludeOwner team-scoped modifier. */
export function isMixedOwnerAndTeammateFieldGrants(grants: readonly TimelineBuildGrant[]): boolean {
  return grants.some(g => g.effect.recipient.role === 'owner')
    && grants.some(g => {
      const r = g.effect.recipient;
      return r.role === 'team'
        && Boolean(r.excludeOwner)
        && !r.elements?.length
        && !r.weaponTypes?.length
        && !r.moonsign
        && !r.hexerei;
    });
}

/** Aggregate recipient scope across all modifiers belonging to a single buff group. */
export function aggregateGrantScope(grants: readonly TimelineBuildGrant[]): BuffRecipientScope {
  if (isMixedOwnerAndTeammateFieldGrants(grants)) return 'specific';
  const scopes = grants.map(grant => resolveBuffRecipientScope(grant.effect, grant.entity.calculation.bundle));
  if (scopes.includes('target')) return 'target';
  if (scopes.includes('team')) return 'team';
  if (scopes.includes('on-field')) return 'on-field';
  if (scopes.includes('specific')) return 'specific';
  return 'owner';
}

/** Collect all build + public/global effect grants owned by `actorId` without UI display labels. */
export function collectActorTimelineGrantsCore(
  project: Project,
  actorId: string,
): { grant: TimelineBuildGrant; globalKind?: ProjectedGlobalBuffKind }[] {
  const members = project.candidate.actors;
  const owner = members.find(actor => actor.id === actorId);
  if (!owner?.build) return [];
  const entries: { grant: TimelineBuildGrant; globalKind?: ProjectedGlobalBuffKind }[] =
    grantedBuildEffects(owner.build).map(grant => ({ grant }));
  const resonances = grantedResonances(members);
  if (resonances?.ownerId === actorId) {
    for (const grant of resonances.grants) {
      entries.push({ grant, globalKind: 'resonance' });
    }
  }
  const polarField = grantedPolarFieldEffects(members);
  if (polarField?.ownerId === actorId) {
    for (const grant of polarField.grants) {
      entries.push({ grant, globalKind: 'field' });
    }
  }
  const gleamGrants = grantedGleamEffects(members).get(actorId);
  if (gleamGrants?.length) {
    for (const grant of gleamGrants) {
      entries.push({ grant, globalKind: 'gleam' });
    }
  }
  return entries;
}

/** Resolve structural metadata, scope, timing, disabled state, and stack controls for a `TimelineBuff`. */
export function resolveTimelineBuffCore(
  project: Project,
  buff: TimelineBuff,
): ResolvedTimelineBuffCore | null {
  const targetKey = definitionKey(buff.buff);
  const matchedEntries = collectActorTimelineGrantsCore(project, buff.actorId).filter(
    ({ grant }) => definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey
      || definitionKey(grant.effect.identity) === targetKey,
  );
  if (!matchedEntries.length) return null;
  const grants = matchedEntries.map(entry => entry.grant);
  const globalKind = matchedEntries.find(entry => entry.globalKind)?.globalKind;

  const scope = aggregateGrantScope(grants);
  const supportsRecipient = !globalKind
    && !isMixedOwnerAndTeammateFieldGrants(grants)
    && (scope === 'on-field' || scope === 'specific');
  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isPermanent = !isEvent;
  const isHandoff = grants.some(grant => isFieldHandoffEffect(grant.effect));
  const explicit = grants.some(grant => grant.effect.application === 'explicit');
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;
  const startMs = clampTimelineMs(buff.startMs);
  const endMs = clampTimelineMs(Math.max(startMs + 1, buff.endMs));

  const instanceIds: string[] = [];
  for (const grant of grants) {
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const id = calculationEffectInstanceId(buff.actorId, buffRef, buff.id);
    if (!instanceIds.includes(id)) {
      instanceIds.push(id);
    }
    if (isPermanent || (isHandoff && grant.effect.windowFact)) {
      const nullId = calculationEffectInstanceId(buff.actorId, buffRef, null);
      if (!instanceIds.includes(nullId)) {
        instanceIds.push(nullId);
      }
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
  let stackControl: ResolvedTimelineBuffCore['stackControl'];
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      buff.actorId,
      buff.actorId,
      buff.actorId,
      owner?.build?.constellation,
    );
    if (!stackControl && controls.stacks) {
      stackControl = controls.stacks;
    }
  }

  const recipientId = buff.recipientId !== undefined
    && project.candidate.actors.some(actor => actor.id === buff.recipientId)
    ? buff.recipientId
    : undefined;

  return {
    buff,
    grants,
    ...(globalKind ? { globalKind } : {}),
    scope,
    supportsRecipient,
    isEvent,
    isHandoff,
    explicit,
    startMs,
    endMs,
    maxDurationMs,
    disabled,
    instanceIds,
    stackControl,
    recipientId,
  };
}
