import {
  buildRecipientIdentity,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  hitMatches,
  isGrantVisibleInView,
  projectBuffContext,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isTransformative,
  subjectFacts,
  type Build,
  type CalculationFact,
  type CombatFrame,
  type DamageRequest,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import {
  calculatorHitElement,
  calculatorIntervals,
  calculatorOnFieldActor,
  withCurrentConditions,
} from '../hits';
import {
  collectHitFactValues,
  collectHitTargets,
  collectInheritedFacts,
  type TalentParameterBinding,
} from './choice-aggregation';
import type { CalculatorBuff, RuntimeBuffContext } from './types';

export type GrantedEffect = ReturnType<typeof grantedBuildEffects>[number];

export type MatchedGrant = GrantedEffect & {
  ownerId: string;
  build: Build;
  target: string;
  card: NonNullable<NonNullable<Build['character']['metadata']['calculator']>['buffs']>[string] | undefined;
  interval?: NonNullable<Project['sceneEffects']>[number];
};

export interface BuffQueryTarget {
  sourceId: string;
  recipientId: string;
  selected: ReturnType<typeof findBuildHit>;
  reaction: ProjectReaction | undefined;
  dealer: ReturnType<typeof calculatorOnFieldActor>;
  hasQueryTarget: boolean;
}

export interface BuffQueryHit {
  skill: NonNullable<ReturnType<typeof findBuildHit>>['talent'] | undefined;
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined;
  family: string | undefined;
  frame: CombatFrame['hit'];
  targets: Set<string>;
  skillRankActors: Set<string>;
}

export interface BuffQueryFactLookup {
  hitFactValues: Map<string, boolean | number | string>;
  derived: Record<string, Record<string, CalculationFact>> | undefined;
  inherited: Map<string, Record<string, CalculationFact>>;
  readTalentParameter: (binding: TalentParameterBinding, ownerId?: string) => void;
  hasExplicitFact: (factKey: string, defaultOwner: string, subject?: CalculatorBuff['fields'][number]['subject']) => boolean;
}

export interface BuffQueryParty {
  members: Project['candidate']['actors'];
  builds: Map<string, Build | undefined>;
  rank: ReturnType<typeof createTalentRankReader>;
  context: RuntimeBuffContext;
  current: DamageRequest;
}

export interface BuffQueryTimeline {
  timeMs: number;
  recordId: string | undefined;
  order: number;
  event: RuntimeBuffContext['events'][number] | undefined;
  disabled: Set<string>;
  applications: Map<string, boolean | null>;
}

export interface BuffQueryContext {
  target: BuffQueryTarget;
  hit: BuffQueryHit;
  facts: BuffQueryFactLookup;
  party: BuffQueryParty;
  timeline: BuffQueryTimeline;
}

/** Resolve target hit/reaction, frame, recipient, inherited facts, and query helpers for buff choice lookup. */
export function resolveBuffQueryContext(
  project: Project,
  sourceId: string,
  damage: DamageRequest,
  timeMs: number,
  recordId: string | undefined,
  intervals: ReturnType<typeof calculatorIntervals>,
): BuffQueryContext | null {
  const members = project.candidate.actors;
  const rank = createTalentRankReader(members);
  const builds = new Map(members.map(member => [member.id, member.build]));
  const context = projectBuffContext(project, true);
  if (!context) return null;
  const selected = findBuildHit(builds.get(sourceId), damage.hit);
  const reaction = !damage.hit.hitId ? project.timeline.find(record => record.id === recordId)?.reactionEvent : undefined;
  const skill = selected?.talent;
  const hit = selected?.hit;
  const dealer = hit?.coordinated ? calculatorOnFieldActor(project, damage, timeMs, recordId) : undefined;
  if (hit?.coordinated && !dealer) return null;
  const recipientId = dealer?.id ?? sourceId;
  const current = withCurrentConditions(
    damage,
    recipientId === sourceId ? intervals : calculatorIntervals(project, recipientId, timeMs, recordId),
    recipientId,
  );
  const families = Object.keys(hit?.damage ?? {});
  const family = reaction ? (isTransformative(reaction.family) ? 'transformative' : reaction.family)
    : families.length === 1 ? families[0] : undefined;
  const frame: CombatFrame['hit'] = reaction && family
    ? { skillId: null, hitId: null, category: null, element: reaction.element, family, origin: 'reaction', reactionId: reaction.family }
    : selected && hit && family
      ? {
        skillId: skill?.id ?? null,
        hitId: hit.id,
        category: hit.category,
        element: dealer?.build?.character.identity.element ?? dealer?.element ?? calculatorHitElement(project, current, selected, sourceId, timeMs, recordId, family),
        family,
        origin: hit.origin,
        reactionId: damage.reaction && damage.reaction !== 'none' ? damage.reaction.type : null,
      }
      : null;
  const hasQueryTarget = Boolean(selected || reaction);
  const hitFactValues = selected && hit ? collectHitFactValues(selected, sourceId, builds.get(sourceId), current) : new Map();
  const order = project.timeline.find(record => record.id === recordId)?.order ?? Infinity;
  const skillRankActors = new Set<string>();
  function readTalentParameter(binding: TalentParameterBinding, ownerId = recipientId) {
    const actorId = binding.actor.role === 'owner' ? ownerId
      : binding.actor.role === 'recipient' ? recipientId
      : binding.actor.role === 'contributor' && hit?.coordinated ? sourceId : undefined;
    if (!actorId || skillRankActors.has(actorId)) return;
    const talent = builds.get(actorId)?.character.talents.find(talent => talent.id === binding.skillId);
    if (talent?.category === 'skill' && talent.parameters.some(parameter => parameter.id === binding.parameterId)) {
      skillRankActors.add(actorId);
    }
  }
  const hitTargets = collectHitTargets(hit, family, frame, reaction, damage.reaction, readTalentParameter);
  const disabled = new Set(project.effectRevisions?.filter(entry => entry.disabled).map(entry => entry.instanceId));
  const applications = new Map(damage.effectApplications?.map(entry => [entry.instanceId, entry.active]));
  const event = context.events.find(item => item.id === recordId && item.timeMs === timeMs);
  const derived = event?.derivedStates?.before;
  const inherited = collectInheritedFacts(context, timeMs, recordId, event, derived);
  const hasExplicitFact = (factKey: string, defaultOwner: string, subject?: CalculatorBuff['fields'][number]['subject']) => {
    const targetSubject = subject ?? { kind: 'actor', id: defaultOwner };
    const fact = subjectFacts(current.facts, targetSubject)?.[factKey];
    if (fact) return fact.provenance !== 'preset' && fact.value != null;
    if (targetSubject.kind === 'actor' && ['onField', 'hpRatio', 'shielded'].includes(factKey)) return false;
    const inheritedFact = inherited.get(JSON.stringify(targetSubject))?.[factKey];
    return inheritedFact !== undefined && inheritedFact.provenance !== 'preset' && inheritedFact.value != null;
  };

  return {
    target: { sourceId, recipientId, selected, reaction, dealer, hasQueryTarget },
    hit: { skill, hit, family, frame, targets: hitTargets, skillRankActors },
    facts: { hitFactValues, derived, inherited, readTalentParameter, hasExplicitFact },
    party: { members, builds, rank, context, current },
    timeline: { timeMs, recordId, order, event, disabled, applications },
  };
}

/** Collect all candidate buff grants matching the active frame, recipient, scene window, and view visibility. */
export function collectMatchedGrants(
  project: Project,
  query: BuffQueryContext,
  timeMs = query.timeline.timeMs,
): MatchedGrant[] {
  const { members, builds, context } = query.party;
  const { recipientId } = query.target;
  const { frame, family } = query.hit;
  const publicBuffs = grantedResonances(members);
  const polarField = grantedPolarFieldEffects(members);
  const gleamGrants = grantedGleamEffects(members);
  const matchedGrants: MatchedGrant[] = [];

  for (const { id: ownerId, build } of members) {
    if (!build) continue;
    for (const grant of [
      ...grantedBuildEffects(build),
      ...(publicBuffs?.ownerId === ownerId ? publicBuffs.grants : []),
      ...(polarField?.ownerId === ownerId ? polarField.grants : []),
      ...(gleamGrants.get(ownerId) ?? []),
      ...(context.sceneGrants.get(ownerId) ?? []),
    ]) {
      const { effect, resonance, gleam, field, scene } = grant;
      const interval = scene && project.sceneEffects?.find(s => s.definition.id === scene.id && s.startMs <= timeMs && timeMs < s.endMs);
      if (scene && !interval) continue;
      if (hitMatches(effect.appliesTo, frame) === false) continue;
      if (effectRecipientMatches(effect.recipient, ownerId, recipientId, buildRecipientIdentity(builds.get(recipientId))) === false) continue;
      const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
      if (family && target.startsWith('attribute.reaction.stellar-') && !target.startsWith('attribute.reaction.' + family + '.')) continue;
      const card = scene || resonance || gleam || field ? undefined : grant.entity.metadata.calculator?.buffs?.[effect.buff?.id ?? effect.identity.id];
      if (!isGrantVisibleInView(grant, 'damage-hit')) continue;
      matchedGrants.push({ ...grant, ownerId, build, target, card, ...(interval ? { interval } : {}) });
    }
  }
  return matchedGrants;
}

/** Independent resistance conditions share a card, so skip ones targeting another element when multiple exist. */
export function shouldSkipSharedResistanceGrant(
  grant: MatchedGrant,
  frame: CombatFrame['hit'],
  matchedGrants: readonly MatchedGrant[],
): boolean {
  const { ownerId, effect, target } = grant;
  const { buff, predicate } = effect;
  return Boolean(
    frame?.element
    && target !== 'target.resistance.' + frame.element
    && buff
    && target.startsWith('target.resistance.')
    && predicate?.kind === 'fact'
    && predicate.type.kind === 'boolean'
    && matchedGrants.some(other =>
      other.ownerId === ownerId
      && other.effect.buff
      && definitionKey(other.effect.buff) === definitionKey(buff)
      && other.target.startsWith('target.resistance.')
      && other.effect.predicate?.kind === 'fact'
      && other.effect.predicate.type.kind === 'boolean'
      && other.effect.predicate.key !== predicate.key),
  );
}
