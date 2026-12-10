import {
  definitionKey,
  type CalculationEvent,
  type CalculationEventSelector,
  type CalculationHitSelector,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type TimelineBuff,
} from '@leyline/schema';
import type { CompiledData } from '../core/compile';

export interface EffectInstance {
  id: string;
  owner: CombatActor;
  definition: EffectDefinition;
  source: CalculationEvent | null;
  buffInterval?: TimelineBuff;
  afterSource?: EventPosition;
  triggerKnown: boolean;
  until?: number;
}

export function calculationEffectInstanceId(ownerId: string, definition: DefinitionRef, sourceEventId: string | null): string {
  return JSON.stringify([ownerId, definition.namespace, definition.id, sourceEventId]);
}

const pairKey = (a: string, b: string) => `${a.length}:${a}|${b}`;
const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
type EventPosition = Pick<CalculationEvent, 'id' | 'order' | 'timeMs'>;
const comparePosition = (a: { timeMs: number; order: number }, b: { timeMs: number; order: number }) =>
  a.timeMs - b.timeMs || a.order - b.order;

export function eventOrder(a: EventPosition, b: EventPosition, deterministic = false): number | null {
  if (a.id === b.id) return 0;
  const diff = comparePosition(a, b);
  if (diff !== 0) return Math.sign(diff);
  return deterministic ? Math.sign(compareString(a.id, b.id)) : null;
}

export function eventMatches(selector: CalculationEventSelector, event: CalculationEvent, ownerId: string, targetId: string, deterministic = false): boolean | null {
  if (event.occurred === false || !selector.kinds.includes(event.kind) && !(event.kind === 'hit' && event.reactionId && selector.kinds.includes('reaction'))) return false;
  const checks: (boolean | null)[] = [];
  if (event.occurred === null) checks.push(null);
  if (selector.actor !== 'any') checks.push(event.actorId === null ? null : (event.actorId === ownerId) === (selector.actor === 'owner'));
  if (selector.target === 'enemy') checks.push(event.targetIds === null ? null : event.targetIds.length > 0);
  const contact = event.facts.targetsHit;
  if (event.kind === 'hit' && selector.target !== 'any' && contact?.value?.kind === 'quantity' && contact.value.value === 0) checks.push(false);
  if (event.kind === 'hit' && selector.zeroDamage === 'unknown') {
    const damaged = event.facts.targetsDamaged;
    if (deterministic) {
      checks.push(damaged?.value?.kind === 'quantity' ? damaged.value.value > 0 : true);
    } else {
      checks.push(damaged?.provenance !== 'preset' && damaged?.value?.kind === 'quantity' && damaged.value.value > 0 ? true : null);
    }
  } else if (event.kind === 'hit' && selector.target !== 'any' && !selector.allowZeroDamage && event.facts.targetsDamaged) {
    const count = event.facts.targetsDamaged.value;
    checks.push(count?.kind === 'quantity' ? count.value > 0 : deterministic ? true : null);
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
  if (selector.observation) {
    const { key, test } = selector.observation;
    if (key === 'leftField') {
      checks.push(event.derivedStates?.before[ownerId]?.onField?.value?.value === true
        && event.derivedStates?.after[ownerId]?.onField?.value?.value === false);
    } else if (key === 'handoffFromOwner') {
      if (event.facts.enteredField?.value?.value !== true || event.actorId === ownerId) return false;
      const previous = event.derivedStates?.before[ownerId]?.onField?.value;
      checks.push(previous?.kind === 'boolean' ? previous.value : null);
    } else {
      const fact = event.facts[key] ?? (selector.observation.source === 'owner-before' ? event.derivedStates?.before[ownerId]?.[key] : undefined);
      const value = fact?.value;
      checks.push(!fact ? false : !value ? null : test === 'true' ? value.kind === 'boolean' && value.value
        : value.kind === 'quantity' && (test === 'increase' ? value.value > 0 : test === 'decrease' ? value.value < 0 : value.value !== 0));
    }
  }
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

function sceneTriggerMatches(definition: EffectDefinition, event: CalculationEvent, ownerId: string, targetId: string, deterministic: boolean): boolean | null {
  if (definition.trigger.kind !== 'event') return false;
  const { selector } = definition.trigger;
  if (!Array.isArray(selector)) return eventMatches(selector, event, ownerId, targetId, deterministic);
  let unknown = false;
  for (const branch of selector) {
    const match = eventMatches(branch, event, ownerId, targetId, deterministic);
    if (match === true) return true;
    if (match === null) unknown = true;
  }
  return unknown ? null : false;
}

/**
 * Single-track explicit Buff collector:
 * - Permanent effects & windowFact-driven effects are collected directly (source: null).
 * - Event-triggered effects are driven solely by explicit `context.buffs` (TimelineBuff) intervals
 *   (plus scene-level `duringTeamInterval` triggers when an active battle scene interval exists).
 */
export function collectEffectInstances(data: CompiledData, context: CombatContext, targetId: string, visit: () => boolean): EffectInstance[] {
  const result: EffectInstance[] = [];
  let buffsByOwnerBuff: Map<string, TimelineBuff[]> | undefined;
  let eventsById: Map<string, CalculationEvent> | undefined;
  if (context.buffs?.length) {
    buffsByOwnerBuff = new Map();
    for (const interval of context.buffs) {
      if (interval.parentId && !eventsById) {
        eventsById = new Map(context.events.map(event => [event.id, event]));
      }
      const key = pairKey(interval.actorId, definitionKey(interval.buff));
      const list = buffsByOwnerBuff.get(key);
      if (list) list.push(interval);
      else buffsByOwnerBuff.set(key, [interval]);
    }
  }
  const deterministic = Boolean(context.defaultResolution);
  for (const owner of context.actors) for (const reference of owner.effects) {
    if (!visit()) return result;
    const definition = data.effects.get(definitionKey(reference))!;
    if (!effectUnlocked(definition.activation, owner)) continue;
    const buffRef = definition.buff ?? reference;
    if (definition.trigger.kind === 'permanent' || definition.windowFact) {
      result.push({ id: calculationEffectInstanceId(owner.id, buffRef, null), owner, definition, source: null, triggerKnown: true });
    }
    const buffIntervals = buffsByOwnerBuff?.get(pairKey(owner.id, definitionKey(buffRef)));
    if (buffIntervals) {
      for (const interval of buffIntervals) {
        if (!visit()) return result;
        const sourceEvent = interval.parentId ? eventsById?.get(interval.parentId) : undefined;
        result.push({
          id: calculationEffectInstanceId(owner.id, buffRef, interval.id),
          owner,
          definition,
          source: null,
          buffInterval: interval,
          ...(sourceEvent && sourceEvent.timeMs === interval.startMs ? { afterSource: sourceEvent } : {}),
          triggerKnown: true,
        });
      }
    }
    if (definition.trigger.kind === 'event' && definition.trigger.duringTeamInterval) {
      const key = definition.trigger.duringTeamInterval;
      const windows = context.factIntervals.filter(row => row.subject.kind === 'team' && row.facts[key]?.value?.value === true);
      if (!windows.length) continue;
      for (const source of context.events) {
        if (!visit()) return result;
        const matches = sceneTriggerMatches(definition, source, owner.id, targetId, deterministic);
        if (matches === false || deterministic && matches !== true) continue;
        const window = windows.find(w => w.startMs <= source.timeMs && source.timeMs < w.endMs);
        if (!window) continue;
        result.push({
          id: calculationEffectInstanceId(owner.id, buffRef, source.id),
          owner,
          definition,
          source,
          triggerKnown: matches === true,
          until: window.endMs,
        });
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

export function instanceActive(instance: EffectInstance, event: EventPosition, phase: CombatFrame['phase'], deterministic = false): boolean | null {
  if (instance.buffInterval) {
    if (event.timeMs < instance.buffInterval.startMs || event.timeMs >= instance.buffInterval.endMs) return false;
    if (instance.afterSource && event.timeMs === instance.afterSource.timeMs) {
      const order = eventOrder(instance.afterSource, event, deterministic);
      if (order === null) return null;
      if (order > 0 || (order === 0 && instance.definition.lifetime.kind === 'interval' && instance.definition.lifetime.phase === 'after' && phase === 'before')) return false;
    }
    return true;
  }
  const lifetime = instance.definition.lifetime;
  if (lifetime.kind === 'permanent' || !instance.source) return instance.triggerKnown ? true : null;
  const end = buffEndMs(instance.definition, instance.source, instance.until);
  if (event.timeMs >= end || event.timeMs < instance.source.timeMs) return false;
  const order = eventOrder(instance.source, event, deterministic);
  if (order === null) return null;
  if (order > 0 || order === 0 && lifetime.phase === 'after' && phase === 'before') return false;
  return instance.triggerKnown ? true : null;
}
