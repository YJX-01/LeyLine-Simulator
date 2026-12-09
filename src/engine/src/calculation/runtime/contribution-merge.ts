import {
  calculationJsonPointer,
  type AttributeDefinition,
  type CalculationBinding,
  type CalculationFact,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type EvaluatedValue,
  type Value,
  type ValueType,
} from '@leyline/schema';
import type { CompiledData, CompiledFormula } from '../core/compile';
import type { CalculationSession, TraceOrigin } from '../core/session';
import {
  effectRecipientMatches,
  eventOrder,
  hasRecipientCharges,
  hitMatches,
  instanceActive,
  isFieldHandoff,
  stackExpiryUncertain,
  type EffectInstance,
} from './effects';
import {
  assumeCrossOwnerStackingFallback,
  assumeReplacementTieFallback,
  assumeStackingOrderFallback,
  assumeUnknownBuffApplicability,
  assumeUnknownBuffPredicate,
  assumeUnknownBuffValue,
  hasRecordedActivation,
} from './default-resolution';

export interface Contribution {
  instance: EffectInstance;
  value: EvaluatedValue;
}

export interface RuntimeReadFrame extends CombatFrame {
  optionalActivation?: 'predicate' | 'permanent';
  evaluatingStage?: 'predicate' | 'value';
  ignorePresets?: boolean;
  excluded: ReadonlySet<string>;
  instance: EffectInstance | null;
  confirmedPredicateDefaults?: ReadonlyMap<string, Value>;
}

export interface ContributionHost {
  readonly session: CalculationSession;
  readonly context: CombatContext;
  readonly data: CompiledData;
  readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly effectRevisions: ReadonlyMap<string, NonNullable<CombatContext['effectRevisions']>[number]>;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined;
  confirmedPredicateDefaults(instance: EffectInstance): ReadonlyMap<string, Value>;
  binding(binding: CalculationBinding, frame: RuntimeReadFrame, origin: TraceOrigin, depth: number, bounds?: { min?: number; max?: number }): EvaluatedValue;
  keyOf(reference: DefinitionRef): string;
}

export type ModifierPortEntry = {
  portId: string;
  portKey: string;
  neutralId: string;
  port: NonNullable<CompiledFormula['definition']['modifierPorts']>[string];
};

const effectOriginCache = new WeakMap<EffectDefinition, TraceOrigin>();
const portMapCache = new WeakMap<CompiledFormula, Map<string, ModifierPortEntry> | null>();

function fastEffectOrigin(effect: EffectDefinition, keyOf: (reference: DefinitionRef) => string): TraceOrigin {
  let cached = effectOriginCache.get(effect);
  if (!cached) {
    cached = { definition: effect, pointer: '/effects' + calculationJsonPointer([keyOf(effect.identity)]) };
    effectOriginCache.set(effect, cached);
  }
  return cached;
}

export function getModifierPortMap(
  formula: CompiledFormula,
  reference: DefinitionRef,
  keyOf: (reference: DefinitionRef) => string,
): Map<string, ModifierPortEntry> | null {
  let cached = portMapCache.get(formula);
  if (cached !== undefined) return cached;
  const ports = formula.definition.modifierPorts;
  if (!ports) { portMapCache.set(formula, null); return null; }
  const map = new Map<string, ModifierPortEntry>();
  const formulaKey = keyOf(reference);
  for (const [portId, port] of Object.entries(ports)) {
    map.set(port.input, { portId, portKey: `${formulaKey}|${portId}`, neutralId: `${port.input}.neutral`, port });
  }
  portMapCache.set(formula, map);
  return map;
}

export const emptyContributions: Contribution[] = [];

const booleanType: ValueType = { kind: 'boolean' };
const emptyDeps: string[] = [];
const emptyReasons: string[] = [];

const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const part = (value: string | null | undefined) => value == null ? '-' : `${value.length}:${value}`;
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;
const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);
const hasOwnKeys = (record: Record<string, unknown>): boolean => {
  for (const key in record) if (Object.hasOwn(record, key)) return true;
  return false;
};
const quantityValue = (value: EvaluatedValue) =>
  ((value as Extract<EvaluatedValue, { state: 'known' }>).value as Extract<Value, { kind: 'quantity' }>).value;

export function compareContribution(a: Contribution, b: Contribution): number {
  const priority = b.instance.definition.priority - a.instance.definition.priority;
  if (priority) return priority;
  const sa = a.instance.source, sb = b.instance.source;
  const ta = sa?.timeMs ?? a.instance.buffInterval?.startMs;
  const tb = sb?.timeMs ?? b.instance.buffInterval?.startMs;
  if (ta !== undefined && tb !== undefined) {
    return tb - ta || (sb?.order ?? 0) - (sa?.order ?? 0)
      || compareString(sb?.id ?? b.instance.buffInterval!.id, sa?.id ?? a.instance.buffInterval!.id)
      || compareString(a.instance.id, b.instance.id);
  }
  return ta !== undefined ? -1 : tb !== undefined ? 1 : compareString(a.instance.id, b.instance.id);
}

export function computeExcludedInstances(
  instances: readonly EffectInstance[],
  frameExcluded: ReadonlySet<string>,
  frameInstance: EffectInstance | null,
  actorId: string,
  options: {
    excludeCurrentEffect?: boolean;
    excludeExtraAttack?: boolean;
    excludeOwnerBuffs?: readonly DefinitionRef[];
  },
  keyOf: (reference: DefinitionRef) => string,
): ReadonlySet<string> {
  const selected = new Set(frameExcluded);
  const ownerBuffs = options.excludeOwnerBuffs ? new Set(options.excludeOwnerBuffs.map(keyOf)) : undefined;
  for (const instance of instances) {
    const sameEffect = instance.owner.id === frameInstance?.owner.id && instance.definition === frameInstance.definition;
    const ownBuff = ownerBuffs !== undefined
      && instance.owner.id === actorId
      && ownerBuffs.has(keyOf(instance.definition.buff ?? instance.definition.identity));
    if (ownBuff || options.excludeCurrentEffect && sameEffect || options.excludeExtraAttack && instance.definition.extraAttack) {
      selected.add(instance.id);
    }
  }
  return selected;
}

export function collectOverriddenPermanentEffects(
  candidates: readonly EffectInstance[],
  eventTimeMs: number,
  frame: Pick<RuntimeReadFrame, 'excluded' | 'recipientId' | 'applications'>,
  effectRevisions: ReadonlyMap<string, NonNullable<CombatContext['effectRevisions']>[number]>,
): Map<string, Set<EffectDefinition>> | undefined {
  const hasApps = frame.applications.length > 0;
  let overriddenPermanent: Map<string, Set<EffectDefinition>> | undefined;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const ci = candidate.buffInterval;
    if (!ci || ci.disabled) continue;
    if (frame.excluded.has(candidate.id) || eventTimeMs < ci.startMs || eventTimeMs >= ci.endMs) continue;
    if (ci.recipientId && frame.recipientId !== ci.recipientId) continue;
    if (effectRevisions.get(candidate.id)?.disabled) continue;
    if (hasApps && frame.applications.find(app => app.instanceId === candidate.id)?.active === false) continue;
    let defs = overriddenPermanent?.get(candidate.owner.id);
    if (!defs) {
      defs = new Set();
      (overriddenPermanent ??= new Map()).set(candidate.owner.id, defs);
    }
    defs.add(candidate.definition);
  }
  return overriddenPermanent;
}

export function collectEffectContributions(
  host: ContributionHost,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  depth: number,
  candidates: readonly EffectInstance[],
  excludeNonConvertible = false,
): Contribution[] {
  if (!candidates.length) return emptyContributions;
  let groups: Map<string, Contribution[]> | undefined;
  const { session } = host;
  const fast = session.fast;
  const useDefaults = Boolean(host.context.defaultResolution);
  const event = host.events.get(frame.eventId)!;
  const hasApps = frame.applications.length > 0;
  const overriddenPermanent = collectOverriddenPermanentEffects(candidates, event.timeMs, frame, host.effectRevisions);

  for (let i = 0; i < candidates.length; i++) {
    const instance = candidates[i];
    const exhausted = session.enter(origin, 'effect-selection', depth);
    if (exhausted) return [{ instance, value: exhausted }];
    if (frame.excluded.has(instance.id) || (excludeNonConvertible && instance.definition.nonConvertible)) continue;
    const interval = instance.buffInterval;
    if (interval?.disabled) continue;
    if (!instance.source && !interval && overriddenPermanent?.get(instance.owner.id)?.has(instance.definition)) continue;
    const revision = host.effectRevisions.get(instance.id);
    if (revision?.disabled) continue;
    const effect = instance.definition, recipient = effect.recipient;
    if (interval?.recipientId && frame.recipientId !== interval.recipientId) continue;
    const recipientActor = recipient.role === 'fact-actor'
      ? (interval?.recipientId ?? firstOwn(instance.owner.actorFacts, frame.actorFacts, recipient.input))
      : undefined;
    const recipientMatches = effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, host.actors.get(frame.recipientId)?.identity, recipientActor);
    const hit = hitMatches(effect.appliesTo, frame.hit);
    const handoff = isFieldHandoff(effect);
    if (handoff && instance.source && !instance.source.confirmedBuff && instance.source.actorId !== frame.recipientId) continue;
    const window = !interval && effect.windowFact ? host.scopedFact({ kind: 'actor', id: handoff ? frame.recipientId : instance.owner.id }, effect.windowFact, frame) : undefined;
    const observed = window && window.provenance !== 'preset' ? window : undefined;
    if (!interval && effect.windowFact && (instance.source ? observed !== undefined : !observed)) continue;
    const uncertainExpiry = stackExpiryUncertain(instance, event.timeMs);
    const application = hasApps ? frame.applications.find(candidate => candidate.instanceId === instance.id) : undefined;
    if (useDefaults && effect.application === 'explicit' && !application && !interval) {
      if (!fast && hit !== false && recipientMatches !== false) host.readFact(fastEffectOrigin(effect, host.keyOf), instance.id, booleanType,
        'effect-applicability', { value: { kind: 'boolean', value: false }, provenance: 'preset', sourceRefs: [] });
      continue;
    }
    const active = interval ? instanceActive(instance, event, frame.phase, useDefaults)
      : observed ? observed.value?.kind === 'boolean' ? observed.value.value : null
      : uncertainExpiry && typeof application?.active === 'boolean' ? application.active : instanceActive(instance, event, frame.phase, useDefaults);
    if (recipientMatches === false || hit === false || active === false || application?.active === false) continue;
    const charges = effect.charges ? hasRecipientCharges(instance, host.events.values(), event, frame.recipientId, useDefaults) : true;
    if (charges === false) continue;
    const optionalActivation = Boolean(useDefaults && !application && !instance.source?.confirmedBuff && !interval && !revision && !observed
      && !hasRecordedActivation(effect, instance.owner.id, frame, event.facts, (subject, key) => host.scopedFact(subject, key, frame)));
    const effectFrame: RuntimeReadFrame = {
      ...frame,
      optionalActivation: optionalActivation ? 'predicate' : undefined,
      evaluatingStage: 'predicate',
      ownerId: instance.owner.id,
      sourceEventId: instance.source?.id ?? null,
      instance,
      confirmedPredicateDefaults: interval && effect.predicate ? host.confirmedPredicateDefaults(instance) : undefined,
      actorFacts: hasOwnKeys(instance.owner.actorFacts) ? { ...frame.actorFacts, ...instance.owner.actorFacts } : frame.actorFacts,
    };
    const effectOrigin = fastEffectOrigin(effect, host.keyOf);
    const confirmedSource = (instance.source?.confirmedBuff
      || (interval && !(interval.facts && effect.predicate?.kind === 'fact' && Object.hasOwn(interval.facts, effect.predicate.key)))
      || observed && !instance.source) && effect.predicate?.kind === 'fact'
      && effect.predicate.at === 'source-event' && effect.predicate.type.kind === 'boolean';
    const switchedRecipient = handoff && instance.source && !instance.source.confirmedBuff;
    const predicate = effect.predicate && !confirmedSource && !switchedRecipient
      ? host.binding(effect.predicate, effectFrame, effectOrigin, depth + 1) : undefined;
    if (predicate?.state === 'known' && predicate.value.kind === 'boolean' && !predicate.value.value) continue;
    if (useDefaults && predicate?.state === 'unknown') {
      assumeUnknownBuffPredicate(session, instance.id, effect.identity.id);
      continue;
    }
    let value: EvaluatedValue;
    if (predicate && predicate.state !== 'known') value = predicate;
    else if (charges === null || recipientMatches === null || hit === null || active === null || application?.active === null || effect.application === 'explicit' && !interval && application?.active !== true) {
      const key = uncertainExpiry ? (effect.buff ?? effect.identity).id + '.stackRefresh' : effect.identity.id;
      if (useDefaults) {
        assumeUnknownBuffApplicability(session, instance.id, key);
        continue;
      }
      value = host.missing(effectOrigin, uncertainExpiry ? key : instance.id, booleanType, 'effect-applicability');
    } else if (revision?.value) {
      const type = effect.target.kind === 'attribute' ? host.data.attributes.get(host.keyOf(effect.target.attribute))!.type
        : host.data.formulas.get(host.keyOf(effect.target.formula))!.definition.modifierPorts![effect.target.port].type;
      value = session.known(effectOrigin, 'revision', revision.value, emptyDeps, type);
    } else value = host.binding(effect.value, {
      ...effectFrame,
      optionalActivation: optionalActivation && effect.trigger.kind === 'permanent' ? 'permanent' : undefined,
      evaluatingStage: 'value',
      confirmedPredicateDefaults: undefined,
    }, effectOrigin, depth + 1);
    if (useDefaults && value.state === 'unknown') {
      assumeUnknownBuffValue(session, instance.id, effect.identity.id);
      continue;
    }
    if (!(fast && value.state === 'known' && !session.budgetValue)) {
      value = session.emit(effectOrigin, effect.identity.id, fast ? emptyDeps : [value.traceId, ...predicate ? [predicate.traceId] : []],
        value.state === 'known' ? value.value : null, value.state, value.state === 'known' ? emptyReasons : value.reasons, 'effect',
        { eventId: frame.eventId, phase: frame.phase, actorId: instance.owner.id, recipientId: frame.recipientId, effectInstanceId: instance.id });
    }
    const scope = effect.stacking.scope === 'owner' ? instance.owner.id : effect.stacking.scope === 'recipient' ? frame.recipientId : 'team';
    const key = `${part(effect.stacking.group)}|${part(scope)}`;
    if (!groups) groups = new Map<string, Contribution[]>();
    let group = groups.get(key);
    if (!group) { group = []; groups.set(key, group); }
    group.push({ instance, value });
  }
  if (!groups) return emptyContributions;
  if (groups.size === 1) return stackContributions(groups.values().next().value!, origin, host);
  const stacked: Contribution[] = [];
  for (const group of groups.values()) {
    const items = stackContributions(group, origin, host);
    for (let i = 0; i < items.length; i++) stacked.push(items[i]);
  }
  return stacked;
}

export function stackContributions(
  group: Contribution[],
  origin: TraceOrigin,
  host: Pick<ContributionHost, 'session' | 'context' | 'missing'>,
): Contribution[] {
  const { stacking } = group[0].instance.definition;
  const { session } = host;
  const useDefaults = Boolean(host.context.defaultResolution);
  if (group.length > stacking.maxStacks && stacking.retain === 'unverified') {
    const [first, ...rest] = group;
    const value = first.value.state === 'known' ? first.value.value : undefined;
    if (stacking.maxStacks === 1 && value?.kind === 'quantity' && rest.every(({ value: read }) =>
      read.state === 'known' && read.value.kind === 'quantity' && read.value.unit === value.unit && read.value.value === value.value)) return [first];
    if (!useDefaults) return [{ instance: first.instance, value: host.missing(origin, stacking.group, booleanType, 'stacking-order') }];
    group = [...group].sort(compareContribution).slice(0, stacking.maxStacks);
    assumeStackingOrderFallback(session, stacking.group, group[0].instance.id, true);
  } else if (group.length > stacking.maxStacks) {
    const compare = (a: Contribution, b: Contribution): number | null => {
      if (stacking.retain === 'highest-priority') return a.instance.definition.priority === b.instance.definition.priority ? null : b.instance.definition.priority - a.instance.definition.priority;
      const ta = a.instance.source?.timeMs ?? a.instance.buffInterval?.startMs;
      const tb = b.instance.source?.timeMs ?? b.instance.buffInterval?.startMs;
      if (ta === undefined || tb === undefined) return ta !== undefined ? 1 : tb !== undefined ? -1 : null;
      if (a.instance.source && b.instance.source) {
        const order = eventOrder(a.instance.source, b.instance.source);
        return order === null ? null : stacking.retain === 'earliest' ? order : -order;
      }
      const diff = ta - tb;
      if (diff === 0) return null;
      return stacking.retain === 'earliest' ? Math.sign(diff) : -Math.sign(diff);
    };
    const hasTie = group.some((a, i) => group.slice(i + 1).some(b => compare(a, b) === null));
    if (hasTie && !useDefaults) return [{ instance: group[0].instance, value: host.missing(origin, stacking.group, booleanType, 'stacking-order') }];
    group = [...group].sort((a, b) => compare(a, b) ?? compareContribution(a, b)).slice(0, stacking.maxStacks);
    if (hasTie) assumeStackingOrderFallback(session, stacking.group, group[0].instance.id, false);
  }
  if (group.some(contribution => contribution.value.state !== 'known')) return group;
  if (stacking.policy === 'max') {
    const values = group.map(item => item.value).filter((value): value is Extract<EvaluatedValue, { state: 'known' }> => value.state === 'known');
    const largest = Math.max(...values.map(value => value.value.kind === 'quantity' ? value.value.value : NaN));
    return [{
      instance: group[0].instance,
      value: session.known(origin, stacking.group, { ...(values[0].value as Extract<Value, { kind: 'quantity' }>), value: largest }, session.fast ? emptyDeps : values.map(value => value.traceId)),
    }];
  }
  return group;
}

export function combineReplaceContributions(
  origin: TraceOrigin,
  id: string,
  contributions: Contribution[],
  type: ValueType,
  host: Pick<ContributionHost, 'session' | 'context' | 'missing'>,
): EvaluatedValue {
  let priority = -Infinity;
  const tied: Contribution[] = [];
  for (const item of contributions) {
    const p = item.instance.definition.priority;
    if (p > priority) { priority = p; tied.length = 0; tied.push(item); }
    else if (p === priority) tied.push(item);
  }
  if (tied.length > 1) {
    if (!host.context.defaultResolution) return host.missing(origin, id, type, 'replacement-priority');
    tied.sort(compareContribution);
    assumeReplacementTieFallback(host.session, id, tied[0].instance.id);
  }
  return tied[0].value;
}

export function combineContributions(
  origin: TraceOrigin,
  id: string,
  baseInput: EvaluatedValue | (() => EvaluatedValue),
  contributions: Contribution[],
  policy: AttributeDefinition['combine'],
  type: ValueType,
  host: Pick<ContributionHost, 'session' | 'context' | 'missing'>,
): EvaluatedValue {
  const { session } = host;
  if (!contributions.length) {
    const base = typeof baseInput === 'function' ? baseInput() : baseInput;
    return base.state === 'known' ? base : session.inherit(origin, id, [base])!;
  }
  if (policy === 'replace') return combineReplaceContributions(origin, id, contributions, type, host);
  const base = typeof baseInput === 'function' ? baseInput() : baseInput;
  let allKnownQuantity = base.state === 'known' && base.value.kind === 'quantity';
  let hasNonKnown = base.state !== 'known';
  let hasCrossOwnerFlag = false;
  for (let i = 0; i < contributions.length; i++) {
    const c = contributions[i];
    if (c.value.state !== 'known') hasNonKnown = true;
    else if (c.value.value.kind !== 'quantity') allKnownQuantity = false;
    const stacking = c.instance.definition.stacking;
    if (stacking.crossOwnerUnverified || stacking.crossOwnerAdditiveGroup) hasCrossOwnerFlag = true;
  }
  if (hasNonKnown) return session.inherit(origin, id, [base, ...contributions.map(c => c.value)])!;
  if (!allKnownQuantity) return session.invalid(origin, id, origin.pointer, '数值合并要求数量。', 'unit-mismatch');
  const baseVal = ((base as Extract<EvaluatedValue, { state: 'known' }>).value as Extract<Value, { kind: 'quantity' }>);
  let sharedAdditiveGroup = false;
  if ((policy === 'sum' || policy === 'product') && hasCrossOwnerFlag) {
    const neutral = policy === 'sum' ? 0 : 1;
    const active = contributions.filter(c => quantityValue(c.value) !== neutral);
    const additiveGroup = active.find(({ instance }) => instance.definition.stacking.crossOwnerAdditiveGroup)?.instance.definition.stacking.crossOwnerAdditiveGroup;
    sharedAdditiveGroup = policy === 'product' && additiveGroup !== undefined
      && active.every(({ instance }) => instance.definition.stacking.crossOwnerAdditiveGroup === additiveGroup);
    const unresolved = active.some(({ instance }) => instance.definition.stacking.crossOwnerUnverified) || additiveGroup !== undefined;
    if (unresolved && !sharedAdditiveGroup && new Set(active.map(({ instance }) => instance.owner.id)).size > 1) {
      if (!host.context.defaultResolution) {
        const deps = session.fast ? emptyDeps : [base.traceId, ...contributions.map(c => c.value.traceId)];
        const reason = session.report('unreviewed-mechanism', origin.pointer, '此项有效增益由多位队员提供，其叠加规则尚未核验。', id);
        return session.emit(origin, id, deps, null, 'unknown', [reason]);
      }
      assumeCrossOwnerStackingFallback(session, id);
    }
  }
  let value = baseVal.value;
  if (policy === 'sum') for (const c of contributions) value += quantityValue(c.value);
  else if (sharedAdditiveGroup) { let extra = 0; for (const c of contributions) extra += quantityValue(c.value) - 1; value *= 1 + extra; }
  else if (policy === 'product') for (const c of contributions) value *= quantityValue(c.value);
  else for (const c of contributions) { const v = quantityValue(c.value); if (v > value) value = v; }
  const deps = session.fast ? emptyDeps : [base.traceId, ...contributions.map(c => c.value.traceId)];
  return session.known(origin, id, { kind: 'quantity', unit: baseVal.unit, value }, deps, type);
}
