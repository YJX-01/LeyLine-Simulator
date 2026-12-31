import {
  buildSetCounts,
  createTalentRankReader,
  definitionKey,
  isBuffModifierVisibleInView,
  isDamageConditionalTarget,
  resolveAttributeDomain,
  talentParameterAt,
  type AttributeDefinition,
  type BuffViewProfile,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationEvent,
  type CalculationEventSelector,
  type CalculationHitSelector,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type Project,
  type TimelineBuff,
} from '@leyline/schema';
import type { CompiledData } from '../core/compile';

export interface RuntimeEffectInstance {
  id: string;
  owner: CombatActor;
  definition: EffectDefinition;
  source: CalculationEvent | null;
  buffInterval?: TimelineBuff;
  afterSource?: EventPosition;
  triggerKnown: boolean;
  until?: number;
}

type EffectRecipientScope = 'owner' | 'team' | 'on-field' | 'target' | 'specific';

type EventPosition = Pick<CalculationEvent, 'id' | 'order' | 'timeMs'>;

// ---------------------------------------------------------------------------
// Identity & deterministic ordering helpers
// ---------------------------------------------------------------------------

export function calculationEffectInstanceId(ownerId: string, definition: DefinitionRef, sourceEventId: string | null): string {
  return JSON.stringify([ownerId, definition.namespace, definition.id, sourceEventId]);
}

const pairKey = (a: string, b: string) => `${a.length}:${a}|${b}`;
const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const comparePosition = (a: { timeMs: number; order: number }, b: { timeMs: number; order: number }) =>
  a.timeMs - b.timeMs || a.order - b.order;

export function eventOrder(a: EventPosition, b: EventPosition): number {
  if (a.id === b.id) return 0;
  const diff = comparePosition(a, b);
  if (diff !== 0) return Math.sign(diff);
  return Math.sign(compareString(a.id, b.id));
}

// ---------------------------------------------------------------------------
// Activation & matching predicates
// ---------------------------------------------------------------------------

function matchesObservation(
  observation: NonNullable<CalculationEventSelector['observation']>,
  event: CalculationEvent,
  ownerId: string,
): boolean | null {
  const { key, test } = observation;
  if (key === 'leftField') {
    return event.derivedStates?.before[ownerId]?.onField?.value?.value === true
      && event.derivedStates?.after[ownerId]?.onField?.value?.value === false;
  }
  if (key === 'handoffFromOwner') {
    if (event.facts.enteredField?.value?.value !== true || event.actorId === ownerId) return false;
    const previous = event.derivedStates?.before[ownerId]?.onField?.value;
    return previous?.kind === 'boolean' ? previous.value : null;
  }
  const fact = event.facts[key] ?? (observation.source === 'owner-before' ? event.derivedStates?.before[ownerId]?.[key] : undefined);
  const value = fact?.value;
  if (!fact) return false;
  if (!value) return null;
  return test === 'true'
    ? value.kind === 'boolean' && value.value
    : value.kind === 'quantity' && (test === 'increase' ? value.value > 0 : test === 'decrease' ? value.value < 0 : value.value !== 0);
}

export function eventMatches(selector: CalculationEventSelector, event: CalculationEvent, ownerId: string, targetId: string): boolean | null {
  if (event.occurred === false || !selector.kinds.includes(event.kind) && !(event.kind === 'hit' && event.reactionId && selector.kinds.includes('reaction'))) return false;
  const checks: (boolean | null)[] = [];
  if (event.occurred === null) checks.push(null);
  if (selector.actor !== 'any') checks.push(event.actorId === null ? null : (event.actorId === ownerId) === (selector.actor === 'owner'));
  if (selector.target === 'enemy') checks.push(event.targetIds === null ? null : event.targetIds.length > 0);
  const contact = event.facts.targetsHit;
  if (event.kind === 'hit' && selector.target !== 'any' && contact?.value?.kind === 'quantity' && contact.value.value === 0) checks.push(false);
  if (event.kind === 'hit' && selector.zeroDamage === 'unknown') {
    const damaged = event.facts.targetsDamaged;
    checks.push(damaged?.value?.kind === 'quantity' ? damaged.value.value > 0 : true);
  } else if (event.kind === 'hit' && selector.target !== 'any' && !selector.allowZeroDamage && event.facts.targetsDamaged) {
    const count = event.facts.targetsDamaged.value;
    checks.push(count?.kind === 'quantity' ? count.value > 0 : true);
  }
  if (selector.target === 'query') checks.push(event.targetIds === null ? null : event.targetIds.includes(targetId));
  if (selector.skillIds) checks.push(event.skillId === undefined ? null : selector.skillIds.includes(event.skillId));
  if (selector.hitIds) checks.push(event.hitId === undefined ? null : selector.hitIds.includes(event.hitId));
  if (selector.categories) checks.push(event.category === undefined ? null : selector.categories.includes(event.category));
  if (selector.reactionIds || selector.reactionElements) {
    const elements = event.reactionId && selector.reactionElements?.[event.reactionId];
    checks.push(event.reactionId === undefined ? null
      : elements ? event.reactionElement === undefined ? null : elements.includes(event.reactionElement)
      : selector.reactionIds?.includes(event.reactionId) ?? false);
  }
  if (selector.actionIds) checks.push(event.actionId === undefined ? null : selector.actionIds.includes(event.actionId));
  if (selector.observation) checks.push(matchesObservation(selector.observation, event, ownerId));
  return checks.includes(false) ? false : checks.includes(null) ? null : true;
}

export function isFieldHandoff(effect: EffectDefinition): boolean {
  return effect.trigger.kind === 'event' && !Array.isArray(effect.trigger.selector)
    && effect.trigger.selector.observation?.key === 'handoffFromOwner';
}

export function hitMatches(selector: CalculationHitSelector, hit: CombatFrame['hit']): boolean | null {
  if (!Object.keys(selector).length) return true;
  if (!hit) return null;
  return (!selector.skillIds || hit.skillId !== null && selector.skillIds.includes(hit.skillId))
    && (!selector.hitIds || hit.hitId !== null && selector.hitIds.includes(hit.hitId))
    && (!selector.excludeHitIds || hit.hitId === null || !selector.excludeHitIds.includes(hit.hitId))
    && (!selector.elements || selector.elements.includes(hit.element))
    && (!selector.categories || hit.category !== null && selector.categories.includes(hit.category))
    && (!selector.families || selector.families.includes(hit.family))
    && (!selector.origins || selector.origins.includes(hit.origin))
    && (!selector.reactionIds || hit.reactionId !== null && selector.reactionIds.includes(hit.reactionId));
}

export function effectRecipientMatches(
  recipient: EffectDefinition['recipient'],
  ownerId: string,
  recipientId: string,
  identity?: Pick<NonNullable<CombatActor['identity']>, 'element' | 'weaponType' | 'suppliesMoonsign' | 'hexerei'>,
  factActor?: string | null,
): boolean | null {
  if (recipient.role === 'owner') return ownerId === recipientId;
  if (recipient.role === 'target') return true;
  if (recipient.role === 'fact-actor') return factActor == null ? null : factActor === recipientId;
  if (recipient.moonsign && identity?.suppliesMoonsign === false
    || recipient.hexerei && identity?.hexerei === false
    || recipient.excludeOwner && ownerId === recipientId
    || recipient.elements && identity && !recipient.elements.includes(identity.element)
    || recipient.weaponTypes && identity?.weaponType && !recipient.weaponTypes.includes(identity.weaponType)) return false;
  return recipient.moonsign && identity?.suppliesMoonsign === undefined
    || recipient.hexerei && identity?.hexerei === undefined
    || recipient.elements && !identity || recipient.weaponTypes && !identity?.weaponType ? null : true;
}

export function effectUnlocked(
  activation: EffectDefinition['activation'],
  owner: Pick<CombatActor, 'ascension' | 'constellation' | 'refinement' | 'setCounts'> & { identity?: Pick<NonNullable<CombatActor['identity']>, 'element' | 'weaponType' | 'gameId'> },
): boolean {
  return owner.ascension !== null && owner.ascension >= (activation.ascension ?? 0)
    && owner.constellation !== null && owner.constellation >= (activation.constellation ?? 0)
    && owner.refinement !== null && owner.refinement >= (activation.refinement ?? 1)
    && (!activation.weaponTypes || !!owner.identity?.weaponType && activation.weaponTypes.includes(owner.identity.weaponType))
    && (!activation.characterGameIds || !!owner.identity?.gameId && activation.characterGameIds.includes(owner.identity.gameId))
    && (!activation.elements || !!owner.identity && activation.elements.includes(owner.identity.element))
    && (!activation.set || (owner.setCounts[activation.set.id] ?? 0) >= activation.set.pieces);
}

function sceneTriggerMatches(definition: EffectDefinition, event: CalculationEvent, ownerId: string, targetId: string): boolean | null {
  if (definition.trigger.kind !== 'event') return false;
  const { selector } = definition.trigger;
  if (!Array.isArray(selector)) return eventMatches(selector, event, ownerId, targetId);
  let unknown = false;
  for (const branch of selector) {
    const match = eventMatches(branch, event, ownerId, targetId);
    if (match === true) return true;
    if (match === null) unknown = true;
  }
  return unknown ? null : false;
}

// ---------------------------------------------------------------------------
// Recipient scope projection
// ---------------------------------------------------------------------------

/** Classify an effect's recipient scope into normalized categories (`owner`, `team`, `on-field`, `target`, `specific`). */
export function classifyEffectRecipientScope(
  effect: EffectDefinition,
  bundle: CalculationBundle,
): EffectRecipientScope {
  if (effect.recipient.role === 'target') return 'target';
  if (effect.recipient.role === 'owner') return 'owner';
  if (effect.recipient.role === 'fact-actor') return 'specific';
  if (
    effect.recipient.excludeOwner
    || effect.recipient.elements?.length
    || effect.recipient.weaponTypes?.length
    || effect.recipient.moonsign
    || effect.recipient.hexerei
  ) {
    return 'specific';
  }
  const templates = new Map(bundle.formulas.map(formula => [definitionKey(formula.identity), formula.template]));
  let recipientOnField = false;
  let recipientOffField = false;
  let recipientSpecificFact = false;
  function inspectPredicate(binding: CalculationBinding | undefined, negated: boolean) {
    if (!binding) return;
    if (binding.kind === 'fact') {
      if (binding.scope !== 'recipient') return;
      if (binding.key === 'onField') {
        if (negated) recipientOffField = true;
        else recipientOnField = true;
      } else if (binding.key !== 'hpRatio') {
        recipientSpecificFact = true;
      }
      return;
    }
    if (binding.kind !== 'formula') return;
    const tpl = templates.get(definitionKey(binding.formula));
    const inputs = Object.values(binding.inputs);
    if (tpl?.id === 'condition-group') {
      const nextNegated = tpl.negate ? !negated : negated;
      if (inputs.length === 1 || (!nextNegated && tpl.operator === 'all') || (nextNegated && tpl.operator === 'any')) {
        for (const input of inputs) inspectPredicate(input, nextNegated);
      }
      return;
    }
    for (const input of inputs) inspectValue(input);
  }
  function inspectValue(binding: CalculationBinding | undefined) {
    if (!binding) return;
    if (binding.kind === 'fact') {
      if (binding.scope === 'recipient' && binding.key !== 'onField' && binding.key !== 'hpRatio') {
        recipientSpecificFact = true;
      }
      return;
    }
    if (binding.kind === 'formula') {
      for (const input of Object.values(binding.inputs)) inspectValue(input);
    }
  }
  inspectPredicate(effect.predicate, false);
  inspectValue(effect.value);
  return recipientOffField ? 'specific' : recipientOnField ? 'on-field' : recipientSpecificFact ? 'specific' : 'team';
}

// ---------------------------------------------------------------------------
// Grant collection & interval lifetime evaluation
// ---------------------------------------------------------------------------

function indexBuffIntervals(context: CombatContext): {
  buffsByOwnerBuff?: Map<string, TimelineBuff[]>;
  eventsById?: Map<string, CalculationEvent>;
} {
  if (!context.buffs?.length) return {};
  const buffsByOwnerBuff = new Map<string, TimelineBuff[]>();
  let eventsById: Map<string, CalculationEvent> | undefined;
  for (const interval of context.buffs) {
    if (interval.parentId && !eventsById) {
      eventsById = new Map(context.events.map(event => [event.id, event]));
    }
    const key = pairKey(interval.actorId, definitionKey(interval.buff));
    const list = buffsByOwnerBuff.get(key);
    if (list) list.push(interval);
    else buffsByOwnerBuff.set(key, [interval]);
  }
  return { buffsByOwnerBuff, eventsById };
}

function resolveBuffIntervals(
  buffsByOwnerBuff: Map<string, TimelineBuff[]> | undefined,
  ownerId: string,
  refKey: string,
  buffKey: string,
): TimelineBuff[] | undefined {
  if (!buffsByOwnerBuff) return undefined;
  const primary = buffsByOwnerBuff.get(pairKey(ownerId, buffKey));
  const fallback = buffKey !== refKey ? buffsByOwnerBuff.get(pairKey(ownerId, refKey)) : undefined;
  return primary && fallback ? [...primary, ...fallback] : primary ?? fallback;
}

function collectBuffIntervalInstances(
  result: RuntimeEffectInstance[],
  owner: CombatActor,
  definition: EffectDefinition,
  buffRef: DefinitionRef,
  intervals: TimelineBuff[],
  eventsById: Map<string, CalculationEvent> | undefined,
  visit: () => boolean,
): boolean {
  for (const interval of intervals) {
    if (!visit()) return false;
    const sourceEvent = interval.parentId ? eventsById?.get(interval.parentId) : undefined;
    const afterSource = sourceEvent && sourceEvent.timeMs === interval.startMs ? { afterSource: sourceEvent } : {};
    const count = definition.stacking.policy === 'add' && definition.stacking.maxStacks > 1
      ? Math.min(definition.stacking.maxStacks, Math.max(1, interval.stacks ?? 1))
      : 1;
    for (let idx = 0; idx < count; idx++) {
      if (idx > 0 && !visit()) return false;
      const instanceSourceId = idx === 0 ? interval.id : `${interval.id}#${idx + 1}`;
      result.push({
        id: calculationEffectInstanceId(owner.id, buffRef, instanceSourceId),
        owner,
        definition,
        source: null,
        buffInterval: interval,
        ...afterSource,
        triggerKnown: true,
      });
    }
  }
  return true;
}

function collectDuringTeamIntervalInstances(
  result: RuntimeEffectInstance[],
  context: CombatContext,
  owner: CombatActor,
  definition: EffectDefinition,
  buffRef: DefinitionRef,
  intervalKey: string,
  targetId: string,
  visit: () => boolean,
): boolean {
  const windows = context.factIntervals.filter(row => row.subject.kind === 'team' && row.facts[intervalKey]?.value?.value === true);
  if (!windows.length) return true;
  for (const source of context.events) {
    if (!visit()) return false;
    if (sceneTriggerMatches(definition, source, owner.id, targetId) !== true) continue;
    const window = windows.find(row => row.startMs <= source.timeMs && source.timeMs < row.endMs);
    if (!window) continue;
    result.push({
      id: calculationEffectInstanceId(owner.id, buffRef, source.id),
      owner,
      definition,
      source,
      triggerKnown: true,
      until: window.endMs,
    });
  }
  return true;
}

/**
 * Single-track explicit Buff collector:
 * - Permanent effects & windowFact-driven effects are collected directly (source: null).
 * - Event-triggered effects are driven solely by explicit `context.buffs` (TimelineBuff) intervals
 *   (plus scene-level `duringTeamInterval` triggers when an active battle scene interval exists).
 */
export function collectEffectInstances(data: CompiledData, context: CombatContext, targetId: string, visit: () => boolean): RuntimeEffectInstance[] {
  const result: RuntimeEffectInstance[] = [];
  const { buffsByOwnerBuff, eventsById } = indexBuffIntervals(context);
  for (const owner of context.actors) {
    for (const reference of owner.effects) {
      if (!visit()) return result;
      const refKey = definitionKey(reference);
      const definition = data.effects.get(refKey)!;
      if (!effectUnlocked(definition.activation, owner)) continue;
      const buffRef = definition.buff ?? reference;
      const buffKey = definition.buff ? definitionKey(buffRef) : refKey;
      if (definition.trigger.kind === 'permanent' || definition.windowFact) {
        result.push({ id: calculationEffectInstanceId(owner.id, buffRef, null), owner, definition, source: null, triggerKnown: true });
      }
      const buffIntervals = resolveBuffIntervals(buffsByOwnerBuff, owner.id, refKey, buffKey);
      if (buffIntervals && !collectBuffIntervalInstances(result, owner, definition, buffRef, buffIntervals, eventsById, visit)) {
        return result;
      }
      if (definition.trigger.kind === 'event' && definition.trigger.duringTeamInterval) {
        if (!collectDuringTeamIntervalInstances(result, context, owner, definition, buffRef, definition.trigger.duringTeamInterval, targetId, visit)) {
          return result;
        }
      }
    }
  }
  return result;
}

export function buffEndMs(
  definition: EffectDefinition,
  source: CalculationEvent | null,
  until = Infinity,
): number {
  if (!source || definition.lifetime.kind !== 'interval') return 3600001;
  return Math.min(until, source.timeMs + definition.lifetime.durationMs);
}

export function instanceActive(instance: RuntimeEffectInstance, event: EventPosition, phase: CombatFrame['phase']): boolean | null {
  if (instance.buffInterval) {
    if (event.timeMs < instance.buffInterval.startMs || event.timeMs >= instance.buffInterval.endMs) return false;
    if (instance.afterSource && event.timeMs === instance.afterSource.timeMs) {
      const order = eventOrder(instance.afterSource, event);
      if (order > 0 || (order === 0 && instance.definition.lifetime.kind === 'interval' && instance.definition.lifetime.phase === 'after' && phase === 'before')) return false;
    }
    return true;
  }
  const lifetime = instance.definition.lifetime;
  if (lifetime.kind === 'permanent' || !instance.source) return instance.triggerKnown ? true : null;
  const end = buffEndMs(instance.definition, instance.source, instance.until);
  if (event.timeMs >= end || event.timeMs < instance.source.timeMs) return false;
  const order = eventOrder(instance.source, event);
  if (order > 0 || order === 0 && lifetime.phase === 'after' && phase === 'before') return false;
  return instance.triggerKnown ? true : null;
}

// ---------------------------------------------------------------------------
// Build, resonance, gleam & polar-field effect grants
// ---------------------------------------------------------------------------

type Entity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];
export interface Grant {
  entity: Entity;
  effect: EffectDefinition;
  resonance?: string;
  gleam?: string;
  field?: string;
  scene?: { id:string; name:string };
  passive?: Build['character']['passives'][number];
  constellation?: Build['character']['constellations'][number];
  talent?: Build['character']['talents'][number];
  set?: Build['sets'][number]['effects'][number];
}

type Buff = NonNullable<Build['character']['metadata']['buffs']>[number];
type Owner = Pick<Grant, 'entity' | 'passive' | 'constellation' | 'talent' | 'set'> & { refs: DefinitionRef[]; buffs?: Buff[] };
function contentOwners(build: Build, counts?: Record<string, number>) {
  const setCounts = counts ?? buildSetCounts(build);
  const owners: Owner[] = [];
  for (const entity of [build.character, build.weapon, ...build.sets]) {
    if (!entity) continue;
    owners.push({ entity, refs: entity.calculation.ruleIds, buffs: entity.metadata.buffs });
    if (entity.kind === 'character-definition') {
      for (const talent of entity.talents) owners.push({ entity, talent, refs: talent.ruleIds, buffs: entity.metadata.talents.find(t => t.id === talent.id)?.buffs });
      for (const passive of entity.passives) {
        if (build.ascension >= (passive.unlockAscension ?? 0)) {
          owners.push({
            entity,
            passive,
            refs: passive.ruleIds,
            buffs: entity.metadata.passives.find(p => p.id === passive.id)?.buffs,
          });
        }
      }
      for (const constellation of entity.constellations) {
        if (build.constellation >= constellation.rank) {
          owners.push({
            entity,
            constellation,
            refs: constellation.ruleIds,
            buffs: entity.metadata.constellations.find(c => c.rank === constellation.rank)?.buffs,
          });
        }
      }
    }
    if (entity.kind === 'artifact-set-definition') for (const set of entity.effects) {
      if ((setCounts[entity.id] ?? 0) >= set.pieces) owners.push({ entity, set, refs: set.ruleIds, buffs: entity.metadata.effects.find(e => e.pieces === set.pieces)?.buffs });
    }
  }
  return { owners, state: { ...build, identity: build.character.identity, setCounts } };
}
export function grantedBuildEffects(build: Build, counts?: Record<string, number>): Grant[] {
  const { owners, state } = contentOwners(build, counts);
  const definitions = new Map<Entity, Map<string, EffectDefinition>>();
  return owners.flatMap(({ refs, buffs, ...owner }) => {
    let effects = definitions.get(owner.entity);
    if (!effects) {
      effects = new Map(owner.entity.calculation.bundle.effects.map(effect => [definitionKey(effect.identity), effect]));
      definitions.set(owner.entity, effects);
    }
    return refs.flatMap(ref => {
      const effect = effects.get(definitionKey(ref));
      return effect && effectUnlocked(effect.activation, state) ? [{ ...owner, effect }] : [];
    });
  });
}
export function suppliesMoonsign(build:Build) {
  return build.character.passives.some(p=>p.moonsignLevel===1 && build.ascension>=(p.unlockAscension??0));
}

export function isHexerei(build: Build) {
  return build.character.identity.hexerei === true;
}

export function buildRecipientIdentity(build: Build | undefined) {
  return build && { ...build.character.identity, suppliesMoonsign: suppliesMoonsign(build), hexerei: isHexerei(build) };
}

/** Read an actor's burst energy capacity parameter (0 for special/no-energy bursts, undefined if unavailable). */
export function readActorEnergyCapacity(
  project: Pick<Project, 'candidate'>,
  actor: Project['candidate']['actors'][number] | undefined,
): number | undefined {
  const burst = actor?.build?.character.talents.find(talent => talent.category === 'burst');
  if (!actor?.build || !burst || burst.energyCapacity === undefined) return undefined;
  if (burst.energyCapacity === 0) return 0;
  const reader = createTalentRankReader(project.candidate.actors);
  const rank = reader(actor.build, 'burst');
  const val = talentParameterAt(burst, burst.energyCapacity.parameter, rank);
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function grantedGleamEffects(members:readonly {id:string;build?:Build}[]) {
  const grants=new Map<string,Grant[]>();
  if(members.filter(m=>!m.build || suppliesMoonsign(m.build)).length<2) return grants;
  for(const {id,build} of members) {
    if(!build || suppliesMoonsign(build)) continue;
    const entity=build.character, rule=entity.calculation.gleam;
    if(!rule) continue;
    const keys=new Set(rule.ruleIds.map(definitionKey));
    grants.set(id,entity.calculation.bundle.effects.filter(effect=>keys.has(definitionKey(effect.identity))).map(effect=>({entity,effect,gleam:rule.name})));
  }
  return grants;
}

const POLAR_FIELD_EFFECT_IDS = new Set([
  'reaction.stellar-conduct.physical-resistance',
  'reaction.stellar-conduct.polar-field-bonus',
  'reaction.stellar-conduct.polar-field-coefficient',
]);
const SUPERCONDUCT_SHRED_ID = 'reaction.superconduct.physical-resistance';

export function suppliesStellarReaction(build: Build, family: 'stellar-conduct' | 'stellar-swirl'): boolean {
  const targetId = `attribute.reaction.${family}.baseBonus`;
  return build.character.calculation.bundle.effects.some(
    effect => effect.target.kind === 'attribute' && effect.target.attribute.id === targetId,
  );
}

export function grantedPolarFieldEffects(members: readonly { id: string; build?: Build; element?: string }[]) {
  const owner = members.find(actor => actor.build);
  if (!owner?.build) return;
  const entity = owner.build.character;
  if (members.some(member => Boolean(member.build && suppliesStellarReaction(member.build, 'stellar-conduct')))) {
    const grants: Grant[] = entity.calculation.bundle.effects
      .filter(effect => effect.identity.namespace === 'builtin' && POLAR_FIELD_EFFECT_IDS.has(effect.identity.id))
      .map(effect => ({ entity, effect, field: '极星辉域' }));
    if (grants.length) return { ownerId: owner.id, grants };
  }
  const elements = members.map(actor => actor.build?.character.identity.element ?? actor.element);
  if (elements.includes('cryo') && elements.includes('electro')) {
    const grants: Grant[] = entity.calculation.bundle.effects
      .filter(effect => effect.identity.namespace === 'builtin' && effect.identity.id === SUPERCONDUCT_SHRED_ID)
      .map(effect => ({ entity, effect, field: '超导减物抗' }));
    if (grants.length) return { ownerId: owner.id, grants };
  }
  return;
}

export function grantedResonances(members: readonly { id: string; build?: Build; element?: string }[]) {
  if (members.length !== 4) return;
  const owner = members.find(actor => actor.build);
  if (!owner?.build) return;
  const entity = owner.build.character;
  const elements = members.map(actor => actor.build?.character.identity.element ?? actor.element);
  const available = new Map(entity.calculation.bundle.effects.map(effect => [definitionKey(effect.identity), effect]));
  const grants: Grant[] = [];
  const particles: NonNullable<NonNullable<Build['character']['calculation']['resonances']>[number]['particles']>[] = [];
  for (const rule of entity.calculation.resonances ?? []) {
    const qualifies = rule.element === 'distinct' ? elements.every(element => element && element !== 'physical') && new Set(elements).size === 4
      : elements.filter(element => element === rule.element).length >= 2;
    if (!qualifies) continue;
    if (rule.particles) particles.push(rule.particles);
    for (const reference of rule.ruleIds) {
      const effect = available.get(definitionKey(reference));
      if (effect) grants.push({ entity, effect, resonance: rule.name });
    }
  }
  return { ownerId: owner.id, grants, particles };
}

// ---------------------------------------------------------------------------
// Buff view visibility filtering
// ---------------------------------------------------------------------------

type VisibilityGrant = Pick<
  ReturnType<typeof grantedBuildEffects>[number],
  'effect' | 'entity' | 'scene' | 'resonance' | 'gleam' | 'field'
>;

function effectTargetId(effect: EffectDefinition): string {
  return effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
}

function collectAttributeReads(binding: CalculationBinding | undefined, out: Set<string>): void {
  if (!binding) return;
  if (binding.kind === 'attribute' || binding.kind === 'team-attribute' || binding.kind === 'enemy') {
    out.add(binding.key.id);
    return;
  }
  if (binding.kind === 'formula') {
    for (const input of Object.values(binding.inputs)) {
      collectAttributeReads(input, out);
    }
  }
}

function collectBundleAttributes(actors: readonly { id: string; build?: Build }[]): Map<string, AttributeDefinition> {
  const byId = new Map<string, AttributeDefinition>();
  for (const actor of actors) {
    const build = actor.build;
    if (!build) continue;
    const entities = [build.character, ...(build.weapon ? [build.weapon] : []), ...build.sets];
    for (const entity of entities) {
      for (const attribute of entity.calculation.bundle.attributes) {
        if (attribute.domain && !byId.has(attribute.identity.id)) {
          byId.set(attribute.identity.id, attribute);
        }
      }
    }
  }
  return byId;
}

/**
 * Determine which `damage-conditional` attributes (such as `attribute.energyRecharge`
 * or `attribute.healingBonus`) are actually read by any damage-affecting formula or
 * conversion effect across the current party's builds.
 */
export function collectTeamConsumedConditionalTargets(
  actors: readonly { id: string; build?: Build }[],
): Set<string> {
  const attributes = collectBundleAttributes(actors);
  const allGrants: ReturnType<typeof grantedBuildEffects>[number][] = [];
  const consumed = new Set<string>();

  for (const actor of actors) {
    const build = actor.build;
    if (!build) continue;
    for (const grant of grantedBuildEffects(build)) {
      allGrants.push(grant);
    }
    for (const talent of build.character.talents) {
      for (const hit of talent.hits) {
        for (const variant of Object.values(hit.damage)) {
          if (!variant) continue;
          if ('bindings' in variant && variant.bindings) {
            for (const binding of Object.values(variant.bindings)) {
              collectAttributeReads(binding, consumed);
            }
          }
          if ('predicate' in variant && variant.predicate) {
            collectAttributeReads(variant.predicate, consumed);
          }
        }
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const grant of allGrants) {
      const target = effectTargetId(grant.effect);
      const isDamageTarget = resolveAttributeDomain(target, attributes) === 'damage' || consumed.has(target);
      if (!isDamageTarget) continue;
      const before = consumed.size;
      collectAttributeReads(grant.effect.value, consumed);
      collectAttributeReads(grant.effect.predicate, consumed);
      if (consumed.size > before) changed = true;
    }
  }

  const conditional = new Set<string>();
  for (const target of consumed) {
    if (isDamageConditionalTarget(target, attributes)) {
      conditional.add(target);
    }
  }
  return conditional;
}

export function isGrantVisibleInView(
  grant: VisibilityGrant,
  profile: BuffViewProfile,
  consumedConditionalTargets?: ReadonlySet<string>,
): boolean {
  const target = effectTargetId(grant.effect);
  const isGlobal = Boolean(grant.scene || grant.resonance || grant.gleam || grant.field);
  const card = isGlobal
    ? undefined
    : grant.entity.metadata.calculator?.buffs?.[grant.effect.buff?.id ?? grant.effect.identity.id];
  return isBuffModifierVisibleInView(target, profile, {
    card,
    attributes: grant.entity.calculation.bundle.attributes,
    consumedConditionalTargets,
  });
}

export function isBuffVisibleInView(
  grants: readonly VisibilityGrant[],
  profile: BuffViewProfile,
  consumedConditionalTargets?: ReadonlySet<string>,
): boolean {
  return grants.some(grant => isGrantVisibleInView(grant, profile, consumedConditionalTargets));
}
