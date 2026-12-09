import { buildSetCounts, type Build, type Project, type TimelineBuff, subjectFacts, definitionKey, type CalculationEvent, type CalculationFact, type CalculationEventSelector, type CalculationHitSelector,
  type CombatActor, type CombatContext, type CombatFrame, type DefinitionRef, type EffectDefinition } from '@leyline/schema';
import type { CompiledData } from '../core/compile';

export interface EffectInstance { id: string; owner: CombatActor; definition: EffectDefinition; source: CalculationEvent | null; buffInterval?: TimelineBuff; triggerKnown: boolean; until?: number; replacedBy?: CalculationEvent; possibleEndMs?: number; certainEndMs?: number }
export function calculationEffectInstanceId(ownerId: string, definition: DefinitionRef, sourceEventId: string | null): string {
  return JSON.stringify([ownerId, definition.namespace, definition.id, sourceEventId]);
}
const pairKey = (a: string, b: string) => `${a.length}:${a}|${b}`;
const tripleKey = (a: string, b: string, c: string) => `${a.length}:${a}|${b.length}:${b}|${c}`;
const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
type EventPosition = Pick<CalculationEvent, 'id' | 'order' | 'timeMs'>;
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
  return (!selector.skillIds || hit.skillId !== null && selector.skillIds.includes(hit.skillId)) && (!selector.hitIds || hit.hitId !== null && selector.hitIds.includes(hit.hitId))
    && (!selector.excludeHitIds || hit.hitId === null || !selector.excludeHitIds.includes(hit.hitId))
    && (!selector.elements || selector.elements.includes(hit.element)) && (!selector.categories || hit.category !== null && selector.categories.includes(hit.category))
    && (!selector.families || selector.families.includes(hit.family)) && (!selector.origins || selector.origins.includes(hit.origin))
    && (!selector.reactionIds || hit.reactionId !== null && selector.reactionIds.includes(hit.reactionId));
}
export function effectRecipientMatches(recipient: EffectDefinition['recipient'], ownerId: string, recipientId: string,
  identity?: Pick<NonNullable<CombatActor['identity']>, 'element' | 'weaponType' | 'suppliesMoonsign' | 'hexerei'>, factActor?: string | null): boolean | null {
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

export function buffTriggerMatches(definition: EffectDefinition, event: CalculationEvent, ownerId: string, targetId: string, deterministic = false): boolean | null {
  if (definition.trigger.kind !== 'event') return false;
  if (event.confirmedBuff) {
    if (event.confirmedBuff.recipientId) return false;
    if (event.kind !== 'state-change' || event.occurred === false || event.actorId !== ownerId || definitionKey(event.confirmedBuff) !== definitionKey(definition.buff ?? definition.identity)) return false;
    return event.occurred === null ? null : true;
  }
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
export function effectUnlocked(activation: EffectDefinition['activation'], owner: Pick<CombatActor, 'ascension' | 'constellation' | 'refinement' | 'setCounts'> & { identity?: Pick<NonNullable<CombatActor['identity']>,'element'|'weaponType'|'gameId'> }): boolean {
  return owner.ascension !== null && owner.ascension >= (activation.ascension ?? 0)
    && owner.constellation !== null && owner.constellation >= (activation.constellation ?? 0)
    && owner.refinement !== null && owner.refinement >= (activation.refinement ?? 1)
    && (!activation.weaponTypes || !!owner.identity?.weaponType && activation.weaponTypes.includes(owner.identity.weaponType))
    && (!activation.characterGameIds || !!owner.identity?.gameId && activation.characterGameIds.includes(owner.identity.gameId))
    && (!activation.elements || !!owner.identity && activation.elements.includes(owner.identity.element))
    && (!activation.set || (owner.setCounts[activation.set.id] ?? 0) >= activation.set.pieces);
}
export function buffSources(definition: EffectDefinition, context: Pick<CombatContext,'events'|'factIntervals'|'defaultResolution'>, owner: string, target: string, visit?: () => boolean) {
  const sources: { source: CalculationEvent; triggerKnown: boolean; until?: number }[] = [];
  const trigger = definition.trigger;
  if (trigger.kind !== 'event') return sources;
  const deterministic = Boolean(context.defaultResolution);
  const key = trigger.duringTeamInterval;
  const windows = key && context.factIntervals.filter(row => row.subject.kind === 'team' && row.facts[key]?.value?.value === true);
  const cooldown = trigger.cooldownMs ?? 0;
  const events = cooldown ? [...context.events].sort((a,b) => comparePosition(a, b) || compareString(a.id, b.id)) : context.events;
  let ready = 0, possible = 0, lastWindow: string | undefined;
  for (const source of events) {
    if (visit && !visit()) break;
    const matches = buffTriggerMatches(definition, source, owner, target, deterministic);
    if (matches === false || deterministic && matches !== true) continue;
    const window = windows ? windows.find(w => w.startMs <= source.timeMs && source.timeMs < w.endMs) : undefined;
    if (key && !window) continue;
    if (window?.id !== lastWindow) { ready = 0; possible = 0; lastWindow = window?.id; }
    if (!source.confirmedBuff && source.timeMs < ready) continue;
    const known = matches === true && (Boolean(source.confirmedBuff) || source.timeMs >= possible);
    sources.push({source,triggerKnown:known,until:window?.endMs});
    if (cooldown && !source.confirmedBuff) {
      possible = source.timeMs + cooldown;
      if (known) ready = possible;
    }
  }
  return sources;
}
export function collectEffectInstances(data: CompiledData, context: CombatContext, targetId: string, visit: () => boolean): EffectInstance[] {
  const result: EffectInstance[] = [];
  const replacements = new Map<string, EffectInstance[]>();
  const explicitBuffMode = context.buffs !== undefined;
  let buffsByOwnerBuff: Map<string, TimelineBuff[]> | undefined;
  if (context.buffs?.length) {
    buffsByOwnerBuff = new Map();
    for (const interval of context.buffs) {
      const key = pairKey(interval.actorId, definitionKey(interval.buff));
      const list = buffsByOwnerBuff.get(key);
      if (list) list.push(interval);
      else buffsByOwnerBuff.set(key, [interval]);
    }
  }
  let legacyConfirmedContext: Pick<CombatContext, 'events' | 'factIntervals' | 'defaultResolution'> | undefined;
  if (explicitBuffMode) {
    const confirmedEvents = context.events.filter(event => event.confirmedBuff !== undefined);
    if (confirmedEvents.length) {
      legacyConfirmedContext = { ...context, events: confirmedEvents };
    }
  }
  for (const owner of context.actors) for (const reference of owner.effects) {
    if (!visit()) return result;
    const definition = data.effects.get(definitionKey(reference))!;
    if (!effectUnlocked(definition.activation, owner)) continue;
    const buffRef = definition.buff ?? reference;
    if (definition.trigger.kind === 'permanent' || definition.windowFact) result.push({ id: calculationEffectInstanceId(owner.id, buffRef, null), owner, definition, source: null, triggerKnown: true });
    const buffIntervals = buffsByOwnerBuff?.get(pairKey(owner.id, definitionKey(buffRef)));
    if (buffIntervals) {
      for (const interval of buffIntervals) {
        if (!visit()) return result;
        result.push({
          id: calculationEffectInstanceId(owner.id, buffRef, interval.id),
          owner,
          definition,
          source: null,
          buffInterval: interval,
          triggerKnown: true,
        });
      }
    }
    const skipImplicitEventSources = explicitBuffMode && definition.trigger.kind === 'event' && !definition.trigger.duringTeamInterval;
    if (skipImplicitEventSources && !legacyConfirmedContext) continue;
    const sources = buffSources(definition, skipImplicitEventSources ? legacyConfirmedContext! : context, owner.id, targetId, visit);
    let previous: EffectInstance[] = [];
    if (definition.stacking.refreshUnverified || definition.stacking.refreshAll) sources.sort((a, b) => comparePosition(a.source, b.source) || compareString(a.source.id, b.source.id));
    for (const match of sources) {
      const instance: EffectInstance = {id: calculationEffectInstanceId(owner.id,definition.buff ?? reference,match.source.id),owner,definition,...match};
      const baseEnd = buffEndMs(definition, instance.source, match.until, owner.id, context.hitlagExtensions);
      if (context.hitlagExtensions?.length && definition.lifetime.kind === 'interval' && definition.recipient.role === 'owner') {
        instance.certainEndMs = baseEnd;
      }
      if (definition.stacking.refreshUnverified || definition.stacking.refreshAll) {
        const end = baseEnd;
        previous = previous.filter(p => (p.possibleEndMs ?? p.certainEndMs ?? buffEndMs(definition,p.source,p.until,p.owner.id,context.hitlagExtensions)) > match.source.timeMs);
        if (!match.source.confirmedBuff) for (const prior of previous) {
          if (!visit()) return result;
          const latest = Math.min(end, prior.until ?? Infinity);
          const certainEnd = prior.certainEndMs ?? buffEndMs(definition,prior.source,prior.until,prior.owner.id,context.hitlagExtensions);
          const strictlyLater = context.defaultResolution
            ? (eventOrder(prior.source!, match.source, true) ?? 0) < 0
            : prior.source!.timeMs < match.source.timeMs || prior.source!.order < match.source.order;
          const knownRefresh = definition.stacking.refreshAll && match.triggerKnown && prior.triggerKnown
            && strictlyLater && match.source.timeMs < certainEnd;
          if (knownRefresh) prior.certainEndMs = Math.max(certainEnd,latest);
          if (latest > (prior.possibleEndMs ?? certainEnd)) prior.possibleEndMs = latest;
        }
        previous.push(instance);
        if (previous.length > definition.stacking.maxStacks && (definition.stacking.refreshUnverified
          || Boolean(context.defaultResolution)
          || previous.every(item => item.triggerKnown) && previous.every((item, index) => index === 0
            || item.source!.timeMs !== previous[index - 1].source!.timeMs || item.source!.order !== previous[index - 1].source!.order))) previous.shift();
      }
      result.push(instance);
      if (definition.stacking.endOnNewTrigger) {
        const key = definition.stacking.scope === 'owner' ? pairKey(definition.stacking.group, 'o:' + owner.id) : pairKey(definition.stacking.group, 'g');
        const group = replacements.get(key) ?? [];
        group.push(instance);
        replacements.set(key, group);
      }
    }
  }
  for (const group of replacements.values()) {
    group.sort((a, b) => comparePosition(b.source!, a.source!) || (context.defaultResolution ? compareString(b.source!.id, a.source!.id) : 0));
    let next: CalculationEvent | undefined;
    for (let i=0; i<group.length;) {
      const start = i, at = group[i].source!;
      do { group[i++].replacedBy = next; }
      while (i < group.length && !context.defaultResolution && group[i].source!.timeMs === at.timeMs && group[i].source!.order === at.order);
      const confirmed = group.slice(start,i).find(instance => instance.triggerKnown);
      if (confirmed) next = confirmed.source!;
    }
  }
  return result;
}
export function buffEndMs(
  definition: EffectDefinition,
  source: CalculationEvent | null,
  until = Infinity,
  ownerId?: string,
  hitlagExtensions?: CombatContext['hitlagExtensions'],
): number {
  if (!source || definition.lifetime.kind !== 'interval') return 3600001;
  let end = Math.min(until, source.timeMs + Math.min(definition.lifetime.durationMs, source.confirmedBuff?.remainingMs ?? Infinity));
  if (ownerId && hitlagExtensions?.length && definition.recipient.role === 'owner') {
    for (const ext of hitlagExtensions) {
      if (ext.actorId !== ownerId) continue;
      if (ext.atMs < source.timeMs) continue;
      if (ext.atMs >= end) break;
      end = Math.min(until, end + ext.extensionMs);
    }
  }
  return end;
}

export function stackExpiryUncertain(instance: EffectInstance, timeMs: number): boolean {
  return instance.possibleEndMs !== undefined && timeMs >= (instance.certainEndMs ?? buffEndMs(instance.definition, instance.source, instance.until)) && timeMs < instance.possibleEndMs;
}

export function instanceActive(instance: EffectInstance, event: EventPosition, phase: CombatFrame['phase'], deterministic = false): boolean | null {
  if (instance.buffInterval) {
    return event.timeMs >= instance.buffInterval.startMs && event.timeMs < instance.buffInterval.endMs;
  }
  const lifetime = instance.definition.lifetime;
  if (lifetime.kind === 'permanent' || !instance.source) return instance.triggerKnown ? true : null;
  const end = instance.certainEndMs ?? buffEndMs(instance.definition, instance.source, instance.until);
  if (event.timeMs >= (instance.possibleEndMs ?? end) || event.timeMs < instance.source.timeMs) return false;
  const order = eventOrder(instance.source, event, deterministic);
  if (order === null) return null;
  if (order > 0 || order === 0 && lifetime.phase === 'after' && phase === 'before') return false;
  if (instance.replacedBy) {
    const replacement = eventOrder(instance.replacedBy, event, deterministic);
    if (replacement === null) return null;
    if (replacement < 0 || replacement === 0 && (lifetime.phase === 'before' || phase === 'after')) return false;
  }
  return event.timeMs < end && instance.triggerKnown ? true : null;
}

export function hasRecipientCharges(instance: EffectInstance, events: Iterable<CalculationEvent>, current: CalculationEvent, recipient: string, deterministic = false): boolean | null {
  const limit = instance.definition.charges;
  if (!limit) return true;
  let used = 0, possible = 0;
  for (const event of events) {
    if (event.kind !== 'hit' || event.occurred === false || event.actorId !== recipient || !event.category || !limit.categories.includes(event.category)) continue;
    const order = eventOrder(event, current, deterministic);
    if (order !== null && order >= 0 || instanceActive(instance, event, 'before', deterministic) === false) continue;
    const application = event.applications?.find(entry => entry.instanceId === instance.id);
    if (application?.active === false) continue;
    const targets = event.facts.targetsDamaged;
    const cost = targets?.value?.kind === 'quantity' ? targets.value.value : targets ? limit.perRecipient : event.targetIds?.length ?? limit.perRecipient;
    possible += cost;
    if (order !== null && event.occurred !== null && (targets ? targets.value !== null : event.targetIds) && instanceActive(instance, event, 'before', deterministic) && (application ? application.active : instance.definition.application !== 'explicit')) used += cost;
  }
  return used >= limit.perRecipient ? false : possible >= limit.perRecipient ? null : true;
}

export function teamHealthCounter(instance: EffectInstance, events: Iterable<CalculationEvent>, current: CalculationEvent,
  phase: CombatFrame['phase'], key: string, currentPoints?: CalculationFact, override?: CalculationFact, deterministic = false) {
  const rule = instance.definition.counter;
  if (!rule || (!instance.source && !instance.buffInterval) || instance.owner.constellation === null) return null;
  let initial = 0, cap = rule.cap, factor = rule.perRatio;
  for (const adjustment of rule.bonuses) if (instance.owner.constellation >= adjustment.constellation) {
    initial += adjustment.initial ?? 0; cap += adjustment.extraCap ?? 0; factor *= adjustment.gainFactor ?? 1;
  }
  const sources = new Set(instance.definition.sources);
  const overflow = key === rule.overflowFact;
  const pointsOf = (fact: CalculationFact | undefined) => fact?.value?.kind === 'quantity' && fact.value.unit === 'scalar' && fact.value.value >= 0 ? fact.value.value : null;
  const result = (value: number) => ({ value: { kind: 'quantity' as const, unit: 'scalar' as const, value }, provenance: 'derived' as const, sourceRefs: [...sources] });
  if (override) {
    const value = pointsOf(override);
    if (value === null || !overflow && value > cap) return null;
    if (overflow && currentPoints && value > 0 && pointsOf(currentPoints) !== cap) return null;
    return override;
  }
  if (overflow && currentPoints) {
    currentPoints.sourceRefs.forEach(source => sources.add(source));
    const points = pointsOf(currentPoints);
    return points !== null && points < cap ? result(0) : null;
  }
  let total = initial;
  if (instance.source?.confirmedBuff) {
    const snapshot = instance.source.facts[rule.fact], points = pointsOf(snapshot);
    if (points === null || points > cap) return null;
    snapshot.sourceRefs.forEach(source => sources.add(source));
    total = points;
    if (overflow && points === cap) {
      const excess = instance.source.facts[key], value = pointsOf(excess);
      if (value === null) return null;
      excess.sourceRefs.forEach(source => sources.add(source));
      total += value;
    }
  }
  for (const event of events) {
    const change = event.kind === 'state-change' && event.facts[rule.change];
    if (!change) continue;
    const start = instance.source
      ? eventOrder(event, instance.source, deterministic)
      : event.timeMs < instance.buffInterval!.startMs ? -1 : 1;
    const end = eventOrder(event, current, deterministic);
    if (start !== null && start <= 0 || end !== null && (end > 0 || end === 0 && phase === 'before')) continue;
    if (start === null || end === null || !event.actorId || change.value?.kind !== 'quantity' || change.value.unit !== 'scalar' || Math.abs(change.value.value) > 1) return null;
    total += Math.abs(change.value.value) * factor;
    change.sourceRefs.forEach(source => sources.add(source));
  }
  return result(overflow ? Math.max(0, total - cap) : Math.min(total, cap));
}

type SourceOwnerFactReader = (owner: string, source: CalculationEvent, key: string) => boolean | null;
/** Index source-time facts once for event projections that do not have query overrides. */
export function sourceOwnerFactReader(context: CombatContext): SourceOwnerFactReader {
  const allowPreset = Boolean(context.defaultResolution);
  const frames = new Map<string, CalculationFact>();
  for (const entry of context.stateFrames ?? []) if (entry.subject.kind === 'actor' && entry.phase === 'before') {
    for (const [key, fact] of Object.entries(entry.facts)) frames.set(tripleKey(entry.subject.id, entry.eventId, key), fact);
  }
  const intervals = new Map<string, CombatContext['factIntervals']>();
  for (const interval of context.factIntervals) if (interval.subject.kind === 'actor') for (const key of Object.keys(interval.facts)) {
    const id = pairKey(interval.subject.id, key), list = intervals.get(id) ?? [];
    list.push(interval); intervals.set(id, list);
  }
  for (const list of intervals.values()) list.sort((a, b) => a.startMs - b.startMs);
  const actors = new Map(context.actors.map(actor => [actor.id, actor]));
  return (owner, source, key) => {
    const observed = subjectFacts(source.subjectFacts, { kind: 'actor', id: owner })?.[key];
    let fact = observed?.provenance !== 'preset' ? observed : undefined;
    fact ??= frames.get(tripleKey(owner, source.id, key)) ?? source.derivedStates?.before[owner]?.[key];
    if (!fact) {
      const list = intervals.get(pairKey(owner, key)) ?? [];
      fact = intervalFactAt(list, source.timeMs, key);
    }
    const base = actors.get(owner)?.facts[key];
    fact ??= base?.provenance !== 'preset' ? base : undefined;
    if (!fact && allowPreset) fact = observed ?? base;
    return (!allowPreset && fact?.provenance === 'preset') || fact?.value?.kind !== 'boolean' ? null : fact.value.value;
  };
}

function intervalFactAt(intervals: CombatContext['factIntervals'], timeMs: number, key: string) {
  let start = 0;
  let end = intervals.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (intervals[middle].startMs <= timeMs) start = middle + 1;
    else end = middle;
  }
  const latest = intervals[start - 1];
  return latest && timeMs < latest.endMs ? latest.facts[key] : undefined;
}

type Position = {timeMs: number; order: number};
const comparePosition = (a: Position, b: Position) => a.timeMs - b.timeMs || a.order - b.order;

/** Records with the same time and order share an observation boundary. */
function groupTimelineRecords<T extends { timeMs: number; order: number }>(records: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const record of [...records].sort(comparePosition)) {
    const group = groups.at(-1);
    if (group && group[0].timeMs === record.timeMs && group[0].order === record.order) group.push(record);
    else groups.push([record]);
  }
  return groups;
}

const orderedSteps = <T extends EventPosition>(groups: T[][], deterministic: boolean): T[][] =>
  deterministic ? groups.flatMap(g => (g.length > 1 ? [...g].sort((a, b) => compareString(a.id, b.id)) : g).map(item => [item])) : groups;

type CategoryStackRule = NonNullable<Build['weapon']>['metadata']['categoryStacks'] extends (infer T)[] | undefined ? T : never;
type CategoryStackWindow = { certainUntil: number; possibleUntil: number; certainSource?: string; possibleSource?: string };

const recorded = (fact?: CalculationFact) => fact && (fact.provenance === 'explicit' || fact.provenance === 'recorded');

/** Both equipment stack rules project observations onto the same ordered events. */
export function applyEquipmentStacks(timeline: Project['timeline'], context: CombatContext, builds: Map<string, Build>, events: Map<string, CalculationEvent>): void {
  const holders = [...builds].filter(([, build]) => build.weapon?.metadata.categoryStacks?.length
    || build.weapon?.metadata.sharedEventStacks?.length || build.sets.some(set => set.metadata.categoryStacks?.length));
  if (!holders.length) return;
  const groups = groupTimelineRecords(timeline);
  const sources = new Map<string, string>();
  applyCategoryStacks(context, holders, { groups, events, sources });
  applySharedEventStacks(context, holders, events, sources);
  const existing = new Set(context.sources.map(source => source.id));
  for (const [id, reference] of sources) if (!existing.has(id)) context.sources.push({ id, kind: 'recording', reference });
}

interface StackTimeline {
  groups: Project['timeline'][];
  events: Map<string, CalculationEvent>;
  sources: Map<string, string>;
}

function applyCategoryStacks(context: CombatContext, builds: [string, Build][], { groups, events, sources }: StackTimeline): void {
  const useDefaults = Boolean(context.defaultResolution);
  const steps = orderedSteps(groups, useDefaults);
  const observed = (value: CalculationFact | undefined) =>
    value?.value?.kind === 'quantity' && (recorded(value) || useDefaults && value.provenance === 'preset') ? value.value.value : undefined;
  for (const [owner, build] of builds) {
    const rules: CategoryStackRule[] = [...build.weapon?.metadata.categoryStacks ?? [], ...build.sets.flatMap(set =>
      (set.metadata.categoryStacks ?? []).filter(rule => rule.pieces !== undefined && (buildSetCounts(build)[set.id] ?? 0) >= rule.pieces))];
    for (const rule of rules) {
      const windows = new Map(rule.categories.map(category => [category, { certainUntil: 0, possibleUntil: useDefaults ? 0 : rule.durationMs } as CategoryStackWindow]));
      const marker = 'category-stack-' + owner + '-' + rule.fact + '-';
      let anchorSources: string[] = [];
      for (const event of context.events) for (const phase of ['before', 'after'] as const) {
        const facts = event.derivedStates?.[phase]?.[owner];
        if (facts?.[rule.fact]?.provenance === 'derived') delete facts[rule.fact];
      }
      function write(id: string, phase: 'before' | 'after', time: number) {
        const event = events.get(id);
        if (!event) return;
        const current = [...windows.values()];
        const lower = Math.min(rule.maxStacks, current.filter(window => time < window.certainUntil).length);
        const upper = Math.min(rule.maxStacks, current.filter(window => time < window.possibleUntil).length);
        const refs = [...new Set([...anchorSources, ...current.flatMap(window => [window.certainSource, window.possibleSource].filter((value): value is string => !!value))])].map(source => marker + source);
        event.derivedStates ??= { before: {}, after: {} };
        (event.derivedStates[phase][owner] ??= {})[rule.fact] = {
          value: lower === upper || useDefaults ? { kind: 'quantity', unit: 'count', value: lower } : null,
          provenance: 'derived', sourceRefs: refs,
        };
      }
      for (const step of steps) {
        const manual = step.flatMap(record => {
          const fact = record.damage && subjectFacts(record.damage.facts, { kind: 'actor', id: owner })?.[rule.fact];
          return recorded(fact) ? [{ fact: fact!, id: record.id }] : [];
        });
        if (manual.length) {
          const clear = manual.every(({ fact }) => fact.value?.kind === 'quantity' && fact.value.unit === 'count' && fact.value.value === 0);
          anchorSources = manual.map(item => item.id);
          for (const item of manual) sources.set(marker + item.id, item.id);
          for (const window of windows.values()) {
            window.certainUntil = 0; window.possibleUntil = clear ? 0 : step[0].timeMs + rule.durationMs;
            window.certainSource = undefined; window.possibleSource = undefined;
          }
        }
        for (const record of step) write(record.id, 'before', record.timeMs);
        for (const record of step) {
          if (record.damage?.hit.definition.group !== 'characters') continue;
          const event = events.get(record.id), category = event?.category;
          const window = category && category !== 'other' ? windows.get(category) : undefined;
          if (!event || !window || event.occurred === false || event.actorId !== owner && event.actorId !== null) continue;
          const hits = observed(event.facts.targetsHit), damaged = observed(event.facts.targetsDamaged);
          const contact = hits !== undefined ? hits > 0 : damaged !== undefined && damaged > 0 ? true : useDefaults ? true : null;
          if (contact === false) continue;
          const end = record.timeMs + rule.durationMs;
          if (contact === true && event.actorId === owner && (event.occurred !== null || useDefaults)) {
            window.certainUntil = end; window.certainSource = record.id;
          }
          if (!useDefaults || contact === true && event.actorId === owner) {
            window.possibleUntil = end; window.possibleSource = record.id;
            sources.set(marker + record.id, record.id);
          }
        }
        for (const record of step) write(record.id, 'after', record.timeMs);
      }
    }
  }
}

function applySharedEventStacks(context: CombatContext, builds: [string, Build][], events: Map<string, CalculationEvent>, sources: Map<string, string>): void {
  const useDefaults = Boolean(context.defaultResolution);
  const steps = orderedSteps(groupTimelineRecords(context.events), useDefaults);
  const readSource = sourceOwnerFactReader(context);
  for (const [owner, build] of builds) for (const rule of build.weapon?.metadata.sharedEventStacks ?? []) {
    let lower = 0, upper = useDefaults ? 0 : rule.initialStacks ?? rule.maxStacks;
    let certainUntil = 0, possibleUntil = useDefaults ? 0 : rule.durationMs;
    let certainEnds: number[] = [];
    let ready = 0, possibleReady = useDefaults ? 0 : rule.initialCooldownMs ?? rule.cooldownMs, refs: string[] = [];
    const actor = context.actors.find(item => item.id === owner);
    const marker = 'shared-event-stack-' + owner + '-' + rule.countFact + '-';
    if (rule.fullTriggerFact) for (const event of context.events) {
      if (event.actorId === owner && event.facts[rule.fullTriggerFact]?.provenance === 'derived') delete event.facts[rule.fullTriggerFact];
    }
    const manualIntervals = new Map([rule.countFact, ...(rule.fullFact ? [rule.fullFact] : [])].map(key => [key, context.factIntervals
      .filter(row => row.subject.kind === 'actor' && row.subject.id === owner && recorded(row.facts[key]))
      .sort((a, b) => a.startMs - b.startMs)]));
    const manual = (eventId: string, time: number, key: string) =>
      !!(recorded(subjectFacts(events.get(eventId)?.subjectFacts, { kind: 'actor', id: owner })?.[key])
        || intervalFactAt(manualIntervals.get(key) ?? [], time, key) || recorded(actor?.facts[key]));
    function write(eventId: string, phase: 'before' | 'after', time: number) {
      const event = events.get(eventId); if (!event) return;
      const count = lower === upper ? lower : null;
      const full = lower === rule.maxStacks ? true : upper < rule.maxStacks ? false : null;
      const countManual = manual(eventId, time, rule.countFact), fullManual = rule.fullFact && manual(eventId, time, rule.fullFact);
      const states = event.derivedStates ??= { before: {}, after: {} };
      const facts = states[phase][owner] ??= {};
      if (!countManual) facts[rule.countFact] = { value: count === null ? null : { kind: 'quantity', unit: 'count', value: count }, provenance: 'derived', sourceRefs: refs };
      else if (facts[rule.countFact]?.provenance === 'derived') delete facts[rule.countFact];
      if (rule.fullFact && !fullManual && !countManual) facts[rule.fullFact] = { value: full === null ? null : { kind: 'boolean', value: full }, provenance: 'derived', sourceRefs: refs };
      else if (rule.fullFact && facts[rule.fullFact]?.provenance === 'derived') delete facts[rule.fullFact];
    }
    for (const step of steps) {
      const time = step[0].timeMs;
      if (rule.refresh === 'unverified') { certainEnds = certainEnds.filter(end => time < end); lower = certainEnds.length; }
      else if (time >= certainUntil) lower = 0;
      if (useDefaults) upper = lower;
      else if (time >= possibleUntil) upper = 0;
      const beforeLower = lower, beforeUpper = upper, beforeRefs = refs;
      for (const record of step) write(record.id, 'before', time);
      for (const record of step) {
        const event = events.get(record.id); if (!event || time < ready) continue;
        const matches = eventMatches(rule.selector, event, owner, 'target', useDefaults);
        if (matches === false || useDefaults && matches !== true) continue;
        const field = rule.sourceOwnerFact ? readSource(owner, event, rule.sourceOwnerFact) : true;
        if (field === false || useDefaults && field !== true) continue;
        const certain = matches === true && field === true && time >= possibleReady && step.length === 1;
        if (certain) {
          if (rule.refresh === 'unverified') {
            certainEnds.sort((a, b) => a - b);
            if (certainEnds.length >= rule.maxStacks) certainEnds.pop();
            certainEnds.push(time + rule.durationMs); lower = certainEnds.length;
          } else { lower = Math.min(rule.maxStacks, lower + 1); certainUntil = time + rule.durationMs; }
          ready = time + rule.cooldownMs;
        }
        upper = useDefaults ? lower : Math.min(rule.maxStacks, upper + 1);
        possibleUntil = useDefaults ? certainUntil : time + rule.durationMs;
        possibleReady = time + rule.cooldownMs;
        const source = marker + event.id; refs = [...refs, source].slice(-rule.maxStacks); sources.set(source, event.id);
        if (rule.fullTriggerFact) {
          const full = certain && lower === rule.maxStacks ? true : upper < rule.maxStacks ? false : null;
          event.facts[rule.fullTriggerFact] = { value: full === null ? null : { kind: 'boolean', value: full }, provenance: 'derived', sourceRefs: refs };
        }
      }
      if (step.length > 1 && (lower !== beforeLower || upper !== beforeUpper)) {
        const afterLower = lower, afterUpper = upper, afterRefs = refs;
        lower = Math.min(beforeLower, afterLower); upper = Math.max(beforeUpper, afterUpper);
        refs = [...new Set([...beforeRefs, ...afterRefs])].slice(-rule.maxStacks);
        for (const record of step) write(record.id, 'before', time);
        lower = afterLower; upper = afterUpper; refs = afterRefs;
      }
      for (const record of step) write(record.id, 'after', time);
    }
  }
}
