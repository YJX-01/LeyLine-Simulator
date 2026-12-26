import {
  calculationJsonPointer,
  definitionKey,
  subjectFacts,
  talentCurveValue,
  valueMatchesType,
  valueTypeAssignable,
  type BoundFormula,
  type CalculationActorSelector,
  type CalculationBinding,
  type CalculationFact,
  type CalculationReadTime,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
  type FormulaEvaluation,
  type Value,
  type ValueType,
} from '@leyline/schema';
import type { CompiledCalculation, CompiledData } from '../core/compile';
import { interpretFormula, type CalculationSession, type TraceOrigin } from '../core/interpret';
import {
  assumeVirtualCapture,
  collectEffectContributions,
  combineContributions,
  combineReplaceContributions,
  computeConfirmedPredicateDefaults,
  computeExcludedInstances,
  evaluateFactBinding,
  getModifierPortMap,
  type ContributionHost,
  type FactResolutionHost,
  type RuntimeReadFrame,
} from './effect-resolution';
import { collectEffectInstances, eventOrder, type RuntimeEffectInstance } from './effects';

const emptyDeps: string[] = [];
const emptyReasons: string[] = [];
const emptyInputs: Record<string, Value | null> = Object.freeze({});
export const emptyExcluded = new Set<string>();

/** Runtime-wide singleton WeakMap caches keyed by definition object identity. */
const defKeyCache = new WeakMap<DefinitionRef, string>();
const defPartKeyCache = new WeakMap<DefinitionRef, string>();
const originCache = new WeakMap<object, TraceOrigin>();

export const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);

export const part = (value: string | null | undefined): string =>
  value == null ? '-' : `${value.length}:${value}`;

export const fastDefinitionKey = (reference: DefinitionRef): string => {
  let key = defKeyCache.get(reference);
  if (key === undefined) {
    key = definitionKey(reference);
    defKeyCache.set(reference, key);
  }
  return key;
};

export const fastDefinitionPartKey = (reference: DefinitionRef): string => {
  let cached = defPartKeyCache.get(reference);
  if (cached === undefined) {
    cached = part(fastDefinitionKey(reference));
    defPartKeyCache.set(reference, cached);
  }
  return cached;
};

export const originOf = (definition: { identity: DefinitionRef; sources: string[] }, pointer = ''): TraceOrigin => {
  if (pointer === '') {
    let cached = originCache.get(definition);
    if (!cached) {
      cached = { definition, pointer: '' };
      originCache.set(definition, cached);
    }
    return cached;
  }
  return { definition, pointer };
};

export const subjectKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string): string =>
  subject.kind === 'actor' ? `a:${part(subject.id)}:${part(key)}`
    : subject.kind === 'target' ? `g:${part(subject.id)}:${part(key)}`
      : subject.kind === 'team' ? `t:${part(key)}` : `e:${part(key)}`;

export const stateFrameKey = (
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  eventId: string,
  phase: CombatFrame['phase'],
): string => `${subjectKey(subject, key)}|${part(eventId)}|${phase}`;

// ---------------------------------------------------------------------------
// Fact readers
// ---------------------------------------------------------------------------

export interface FactLookupStore {
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly intervals: ReadonlyMap<string, CombatContext['factIntervals']>;
  readonly overrides: ReadonlyMap<string, CalculationFact>;
  readonly stateFrames: ReadonlyMap<string, CalculationFact>;
  readonly initialEventId: string;
  readonly subjects: {
    readonly team: CombatContext['team'];
    readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
    readonly targets: ReadonlyMap<string, CombatContext['targets'][number]>;
  };
}

function findIntervalFact(
  store: FactLookupStore,
  identity: string,
  key: string,
  eventId: string,
): CalculationFact | undefined {
  const entries = store.intervals.get(identity) ?? [];
  const timeMs = store.events.get(eventId)!.timeMs;
  let left = 0;
  let right = entries.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (entries[middle].startMs <= timeMs) left = middle + 1;
    else right = middle;
  }
  const interval = entries[left - 1];
  return interval && timeMs < interval.endMs ? interval.facts[key] : undefined;
}

export function readExplicitFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const identity = subjectKey(subject, key);
  const override = frame.eventId === store.initialEventId ? store.overrides.get(identity) : undefined;
  if (override && override.provenance !== 'preset') return override;
  const recordFact = subjectFacts(store.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
  return recordFact && recordFact.provenance !== 'preset' ? recordFact : undefined;
}

export function readIntervalStateFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const intervalFact = findIntervalFact(store, subjectKey(subject, key), key, frame.eventId);
  return intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived'
    ? intervalFact
    : undefined;
}

export function readTargetInputAt(
  events: ReadonlyMap<string, CombatContext['events'][number]>,
  target: CombatContext['targets'][number],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const intervals = target.inputIntervals;
  if (!intervals?.length) return undefined;
  const event = events.get(frame.eventId);
  if (!event) return undefined;
  const timeMs = event.timeMs;
  for (let i = 0; i < intervals.length; i++) {
    const interval = intervals[i];
    if (interval.startMs <= timeMs && timeMs < interval.endMs) {
      const hit = own(interval.inputs, key);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function readScopedFact(
  store: FactLookupStore,
  subject: CombatContext['factIntervals'][number]['subject'],
  key: string,
  frame: RuntimeReadFrame,
): CalculationFact | undefined {
  const identity = subjectKey(subject, key);
  const override = frame.eventId === store.initialEventId ? store.overrides.get(identity) : undefined;
  if (override && override.provenance !== 'preset') return override;
  const recordFact = subjectFacts(store.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
  if (recordFact && recordFact.provenance !== 'preset') return recordFact;
  const intervalFact = findIntervalFact(store, identity, key, frame.eventId);
  if (intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived') return intervalFact;
  const eventFrame = store.stateFrames.get(stateFrameKey(subject, key, frame.eventId, frame.phase));
  if (eventFrame && (!frame.ignorePresets || eventFrame.provenance !== 'preset')) return eventFrame;
  const resource = subject.kind === 'actor' ? store.events.get(frame.eventId)?.derivedStates?.[frame.phase][subject.id]?.[key] : undefined;
  if (resource && resource.provenance !== 'preset') return resource;
  if (intervalFact && (!frame.ignorePresets || intervalFact.provenance !== 'preset')) return intervalFact;
  const baseContainer = subject.kind === 'team'
    ? store.subjects.team.facts
    : subject.kind === 'actor'
      ? store.subjects.actors.get(subject.id)?.facts
      : store.subjects.targets.get(subject.id)?.facts;
  const base = baseContainer ? own(baseContainer, key) : undefined;
  if (base && base.provenance !== 'preset') return base;
  if (frame.ignorePresets) return undefined;
  return override ?? recordFact ?? resource ?? base;
}

// ---------------------------------------------------------------------------
// Binding readers
// ---------------------------------------------------------------------------

const skillLevelBonus = { namespace: 'builtin', id: 'attribute.skillTalentLevelBonus' } as const;
const skillLevelBonusKey = definitionKey(skillLevelBonus);

interface BindingReaderHost {
  readonly context: CombatContext;
  readonly data: CompiledData;
  readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly invocation: BoundFormula;
  readonly session: CalculationSession;
  readonly hasSkillLevelBonus: boolean;
  actor(selector: CalculationActorSelector, frame: RuntimeReadFrame, origin: TraceOrigin): string | EvaluatedValue;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined;
  time(at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue;
  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible?: boolean): EvaluatedValue;
}

function validateCaptureOrder(
  host: Pick<BindingReaderHost, 'session'>,
  origin: TraceOrigin,
  slot: string,
  event: CombatContext['events'][number],
  current: CombatContext['events'][number],
  capturePhase: RuntimeReadFrame['phase'],
  framePhase: RuntimeReadFrame['phase'],
): EvaluatedValue | null {
  const order = eventOrder(event, current);
  if (order > 0 || order === 0 && capturePhase === 'after' && framePhase === 'before') {
    return host.session.invalid(origin, slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
  }
  return null;
}

function resolveSourceTime(host: Pick<BindingReaderHost, 'events' | 'session' | 'missing'>, frame: RuntimeReadFrame, origin: TraceOrigin, phase: RuntimeReadFrame['phase']): RuntimeReadFrame | EvaluatedValue {
  const silent = Boolean(frame.instance !== null || frame.ignorePresets);
  if (!frame.sourceEventId) {
    const interval = frame.instance?.buffInterval;
    if (interval) {
      const current = host.events.get(frame.eventId);
      const parent = interval.parentId ? host.events.get(interval.parentId) : undefined;
      if (parent && current) {
        const order = eventOrder(parent, current);
        if (order < 0 || order === 0 && !(frame.phase === 'before' && phase === 'after')) return { ...frame, eventId: parent.id, phase };
      }
      return { ...frame, phase: phase === 'after' && frame.phase === 'before' ? 'before' : phase };
    }
    return host.missing(origin, 'sourceEventId', { kind: 'enum', values: [...host.events.keys()] }, 'source-event', silent);
  }
  const source = host.events.get(frame.sourceEventId);
  const current = host.events.get(frame.eventId);
  if (!source || !current) return host.session.invalid(origin, 'source-event', '/frame/sourceEventId', '来源事件引用已失效。', 'stale-reference');
  const order = eventOrder(source, current);
  if (order > 0 || order === 0 && frame.phase === 'before' && phase === 'after') {
    return host.session.invalid(origin, 'source-event', '/frame/sourceEventId', '不得读取未来来源事件。', 'invalid-range');
  }
  return { ...frame, eventId: source.id, phase };
}

function resolveReadTime(
  host: Pick<BindingReaderHost, 'events' | 'invocation' | 'session' | 'missing' | 'scopedFact'>,
  at: CalculationReadTime,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  attribute: DefinitionRef,
  actorId: string,
): RuntimeReadFrame | EvaluatedValue {
  if (at.kind === 'current') {
    if (frame.phase === 'before' && at.phase === 'after') return host.session.invalid(origin, 'phase', '/frame/phase', '当前阶段不得读取事件之后的属性。', 'invalid-range');
    return { ...frame, phase: at.phase === 'same' ? frame.phase : at.phase };
  }
  if (at.kind === 'source-event') return resolveSourceTime(host, frame, origin, at.phase);
  if (at.kind === 'source-event-or-manual') {
    if (frame.sourceEventId || frame.instance?.buffInterval) return resolveSourceTime(host, frame, origin, at.phase);
    const instance = frame.instance;
    if (instance && !instance.source && instance.definition.windowFact) {
      const manual = host.scopedFact({ kind: 'actor', id: instance.owner.id }, instance.definition.windowFact, frame);
      if (manual && manual.provenance !== 'preset' && manual.provenance !== 'derived' && manual.value?.kind === 'boolean' && manual.value.value) return frame;
    }
    return host.missing(origin, 'sourceEventId', { kind: 'enum', values: [...host.events.keys()] }, 'source-event', Boolean(frame.instance !== null || frame.ignorePresets));
  }
  const slot = host.invocation.captures.find(candidate => candidate.id === at.slot);
  const capture = own(frame.captures, at.slot);
  if (!slot || !slot.attributes.some(reference => definitionKey(reference) === definitionKey(attribute))) {
    return host.session.invalid(origin, at.slot, '/invocation/captures', '属性未在捕获槽中声明。', 'missing-dependency');
  }
  if (!capture) {
    assumeVirtualCapture(host.session, at.slot, frame.eventId);
    return { ...frame, eventId: frame.eventId, phase: 'before' };
  }
  const event = host.events.get(capture.eventId);
  const current = host.events.get(frame.eventId)!;
  if (capture.virtual) {
    if (!event) return host.session.invalid(origin, at.slot, '/frame/captures', '捕获事件引用已失效。', 'stale-reference');
    const orderErr = validateCaptureOrder(host, origin, at.slot, event, current, capture.phase, frame.phase);
    if (orderErr) return orderErr;
    assumeVirtualCapture(host.session, at.slot, event.id);
    return { ...frame, eventId: event.id, phase: capture.phase };
  }
  if (!event || event.actorId !== actorId || event.skillId !== slot.sourceSkillId || !slot.allowedPhases.includes(capture.phase)) {
    return host.session.invalid(origin, at.slot, '/frame/captures', '捕获事件、施放者、技能或阶段不符合声明。', 'stale-reference');
  }
  return validateCaptureOrder(host, origin, at.slot, event, current, capture.phase, frame.phase) ?? { ...frame, eventId: event.id, phase: capture.phase };
}

function readTeamAttribute(
  host: Pick<BindingReaderHost, 'context' | 'data' | 'session' | 'time' | 'attribute'>,
  binding: Extract<CalculationBinding, { kind: 'team-attribute' }>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  depth: number,
): EvaluatedValue {
  const type = host.data.attributes.get(definitionKey(binding.key))!.type;
  if (type.kind !== 'quantity') return host.session.invalid(origin, binding.key.id, '/bindings', '队伍聚合只读取数值属性。', 'unit-mismatch');
  const at = binding.at ? host.time(binding.at, frame, origin, binding.key, frame.ownerId) : frame;
  if ('state' in at) return at;
  const excluded = frame.instance ? new Set([...frame.excluded, frame.instance.id]) : frame.excluded;
  const dependencies: string[] = [];
  let total = binding.aggregate === 'max' ? -Infinity : 0;
  for (const actor of host.context.actors) {
    const value = host.attribute(binding.key, actor.id, { ...at, ownerId: actor.id, recipientId: actor.id, excluded }, depth + 1, binding.excludeNonConvertible);
    if (value.state !== 'known') return value;
    if (value.value.kind !== 'quantity') return host.session.invalid(origin, binding.key.id, '/bindings', '队伍属性单位无效。', 'unit-mismatch');
    dependencies.push(value.traceId);
    total = binding.aggregate === 'max' ? Math.max(total, value.value.value) : total + value.value.value;
  }
  return host.session.known(origin, binding.key.id, { kind: 'quantity', unit: type.unit, value: total }, dependencies, type);
}

export function readTeamCountOrRegion(
  host: Pick<BindingReaderHost, 'context' | 'actors' | 'session' | 'missing'>,
  binding: Extract<CalculationBinding, { kind: 'team-count' | 'team-region' }>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  silentMissing: boolean,
): EvaluatedValue {
  const relative = binding.kind === 'team-count' && binding.elements === 'owner';
  const owner = host.actors.get(frame.ownerId)?.identity;
  let count = 0;
  let unknownElement: string | undefined;
  const sources = !host.session.fast ? new Set<string>(relative ? owner?.sourceRefs : []) : undefined;
  const distinct = new Set<string>();
  for (const actor of host.context.actors) {
    if (binding.excludeOwner && actor.id === frame.ownerId) continue;
    if (binding.kind === 'team-region') {
      if (actor.identity?.region === undefined) {
        return host.missing(origin, actor.id + '.region', { kind: 'enum', values: [binding.region, 'other'] }, 'team-composition', silentMissing);
      }
      if (sources) actor.identity.sourceRefs.forEach(source => sources.add(source));
      if ((actor.identity.region === binding.region) !== (binding.match === 'exclude')) count++;
      continue;
    }
    const self = relative && actor.id === frame.ownerId;
    if (!self && (!actor.identity || relative && !owner)) {
      unknownElement ??= actor.identity ? frame.ownerId : actor.id;
      continue;
    }
    if (sources) actor.identity?.sourceRefs.forEach(source => sources.add(source));
    const matches = binding.elements === 'owner'
      ? self || actor.identity?.element === owner?.element
      : actor.identity !== undefined && binding.elements.includes(actor.identity.element);
    if (matches === (binding.match === 'include')) {
      distinct.add(actor.identity?.element ?? actor.id);
      count = binding.distinctElements ? distinct.size : count + 1;
    }
    if (count === binding.cap) {
      unknownElement = undefined;
      break;
    }
  }
  if (unknownElement) {
    return host.missing(origin, unknownElement + '.element', { kind: 'enum', values: ['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'] }, 'team-composition', silentMissing);
  }
  const value = host.session.known(origin, 'team-count', { kind: 'quantity', unit: 'count', value: count });
  if (sources) {
    const trace = host.session.trace.at(-1);
    if (trace?.id === value.traceId) trace.sourceRefs = [...new Set([...trace.sourceRefs, ...sources])];
  }
  return value;
}

function readTalentParameter(
  host: BindingReaderHost,
  binding: Extract<CalculationBinding, { kind: 'talent-parameter' }>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  depth: number,
  silentMissing: boolean,
): EvaluatedValue {
  const actorId = host.actor(binding.actor, frame, origin);
  if (typeof actorId !== 'string') return actorId;
  const actor = host.actors.get(actorId)!;
  if (actor.ascension === null && !actor.talents.length) return host.missing(origin, binding.parameterId, binding.type, 'actor-build', silentMissing);
  const talent = actor.talents.find(candidate => candidate.id === binding.skillId);
  const parameter = talent?.parameters.find(candidate => candidate.id === binding.parameterId);
  const pointer = () => '/context/actors/' + host.context.actors.findIndex(entry => entry.id === actorId) + '/talents';
  if (!talent || !parameter) {
    return host.session.invalid(origin, binding.parameterId, pointer(), '队员缺少绑定的技能参数：' + binding.skillId + '.' + binding.parameterId, 'missing-dependency');
  }
  if (parameter.type && !valueTypeAssignable(parameter.type, binding.type)) {
    return host.session.invalid(origin, binding.parameterId, pointer(), '队员参数与绑定的类型或单位不匹配。', 'unit-mismatch');
  }
  let rank: Pick<typeof talent, 'level' | 'upperLevel'> = talent;
  if (talent.category === 'skill' && host.hasSkillLevelBonus) {
    const bonus = host.attribute(skillLevelBonus, actorId, frame, depth + 1);
    if (bonus.state !== 'known') return bonus;
    if (bonus.value.kind !== 'quantity' || !Number.isInteger(bonus.value.value)) {
      return host.session.invalid(origin, binding.parameterId, pointer(), '临时天赋加级必须为整数。', 'invalid-range');
    }
    const offset = bonus.value.value;
    if (offset) rank = { level: talent.level + offset, upperLevel: talent.upperLevel === undefined ? undefined : talent.upperLevel + offset };
  }
  const value = talentCurveValue(parameter.values, rank, (a, b) => a?.kind === b?.kind && a?.value === b?.value);
  if (value === undefined && rank.upperLevel) return host.missing(origin, binding.skillId + '.teamTalentLevel', binding.type, actorId, silentMissing);
  if (value == null || !parameter?.type) return host.missing(origin, binding.skillId + '.' + binding.parameterId, binding.type, actorId, silentMissing);
  return host.readFact(origin, binding.parameterId, binding.type, actorId, { value, provenance: 'derived', sourceRefs: talent.sourceRefs }, silentMissing);
}

export function hasMultipleOnField(evaluator: Pick<BindingReaderHost, 'scopedFact'>, context: CombatContext, frame: RuntimeReadFrame): boolean {
  return context.actors.filter(actor => {
    const value = evaluator.scopedFact({ kind: 'actor', id: actor.id }, 'onField', frame)?.value;
    return value?.kind === 'boolean' && value.value;
  }).length > 1;
}

// ---------------------------------------------------------------------------
// BoundEvaluator
// ---------------------------------------------------------------------------

export type BoundAttributeReader = (actorId: string, key: DefinitionRef, eventId: string, phase: CombatFrame['phase']) => Value | null | undefined;

const emptyInstances: readonly RuntimeEffectInstance[] = [];

/** All reads and memo entries belong to this invocation, including hypothetical candidate evaluations. */
export class BoundEvaluator implements ContributionHost, FactResolutionHost {
  readonly actors: Map<string, CombatContext['actors'][number]>;
  readonly targets: Map<string, CombatContext['targets'][number]>;
  readonly events: Map<string, CombatContext['events'][number]>;
  readonly instances: RuntimeEffectInstance[];
  readonly instancesByAttr = new Map<string, RuntimeEffectInstance[]>();
  readonly instancesByPort = new Map<string, RuntimeEffectInstance[]>();
  readonly effectRevisions = new Map<string, NonNullable<CombatContext['effectRevisions']>[number]>();
  readonly intervals = new Map<string, CombatContext['factIntervals']>();
  readonly overrides = new Map<string, CalculationFact>();
  readonly stateFrames = new Map<string, CalculationFact>();
  readonly memo = new Map<string, EvaluatedValue>();
  readonly active = new Set<string>();
  readonly confirmedPredicateCache = new Map<string, ReadonlyMap<string, Value>>();
  readonly keyOf = fastDefinitionKey;
  readonly subjectKey = subjectKey;
  readonly templateOf = (ref: DefinitionRef) => this.data.formulas.get(fastDefinitionKey(ref))?.configuration.template;
  private readonly factStore: FactLookupStore;
  readonly hasSkillLevelBonus: boolean;

  constructor(
    readonly program: CompiledCalculation,
    readonly data: CompiledData,
    readonly context: CombatContext,
    readonly invocation: BoundFormula,
    readonly session: CalculationSession,
    readonly initialFrame: CombatFrame,
    readonly attributeReader?: BoundAttributeReader,
  ) {
    this.actors = new Map(context.actors.map(actor => [actor.id, actor]));
    this.targets = new Map(context.targets.map(target => [target.id, target]));
    this.events = new Map(context.events.map(event => [event.id, event]));
    for (const revision of context.effectRevisions ?? []) {
      if (!this.effectRevisions.has(revision.instanceId)) this.effectRevisions.set(revision.instanceId, revision);
    }
    for (const interval of context.factIntervals) {
      for (const field of Object.keys(interval.facts)) {
        const key = subjectKey(interval.subject, field);
        const entries = this.intervals.get(key) ?? [];
        entries.push(interval);
        this.intervals.set(key, entries);
      }
    }
    for (const entries of this.intervals.values()) entries.sort((a, b) => a.startMs - b.startMs);
    for (const override of initialFrame.factOverrides) {
      for (const [field, fact] of Object.entries(override.facts)) {
        this.overrides.set(subjectKey(override.subject, field), fact);
      }
    }
    for (const entry of context.stateFrames ?? []) {
      for (const [field, fact] of Object.entries(entry.facts)) {
        this.stateFrames.set(stateFrameKey(entry.subject, field, entry.eventId, entry.phase), fact);
      }
    }
    this.instances = collectEffectInstances(data, context, initialFrame.targetId, () => !session.enter(undefined, 'effect-instance', 1));
    for (let i = 0; i < this.instances.length; i++) {
      const instance = this.instances[i];
      const target = instance.definition.target;
      const bucket = target.kind === 'attribute' ? this.instancesByAttr : this.instancesByPort;
      const key = target.kind === 'attribute' ? fastDefinitionKey(target.attribute) : `${fastDefinitionKey(target.formula)}|${target.port}`;
      let list = bucket.get(key);
      if (!list) {
        list = [];
        bucket.set(key, list);
      }
      list.push(instance);
    }
    this.factStore = {
      events: this.events,
      intervals: this.intervals,
      overrides: this.overrides,
      stateFrames: this.stateFrames,
      initialEventId: initialFrame.eventId,
      subjects: { team: context.team, actors: this.actors, targets: this.targets },
    };
    this.hasSkillLevelBonus = this.instancesByAttr.has(skillLevelBonusKey);
  }

  silent(frame: RuntimeReadFrame): boolean {
    return Boolean(frame.instance !== null || frame.ignorePresets);
  }

  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent = false): EvaluatedValue {
    if (silent) return this.session.emit(origin, key, emptyDeps, null, 'unknown', emptyReasons, 'read');
    return this.session.missing(origin, key, type, scope, '/context' + calculationJsonPointer([scope, key]));
  }

  actor(selector: CalculationActorSelector, frame: RuntimeReadFrame, origin: TraceOrigin): string | EvaluatedValue {
    const id = selector.role === 'owner' ? frame.ownerId
      : selector.role === 'recipient' ? frame.recipientId
        : selector.role === 'contributor' ? frame.contributorId
          : selector.role === 'fact-actor' ? firstOwn(frame.actorFacts, this.context.team.actorFacts, selector.input) : null;
    return id == null
      ? this.missing(origin, selector.role === 'fact-actor' ? selector.input : selector.role, { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame))
      : this.actors.has(id) ? id : this.session.invalid(origin, 'actor', '/frame', '队员引用已失效。', 'stale-reference');
  }

  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent = false): EvaluatedValue {
    if (fact?.value == null) return this.missing(origin, key, type, scope, silent);
    const result = valueMatchesType(fact.value, type)
      ? this.session.known(origin, key, fact.value)
      : this.session.invalid(origin, key, '/context' + calculationJsonPointer([scope, key]), '事实类型或单位不匹配。', 'unit-mismatch');
    if (!this.session.fast) {
      const trace = this.session.trace.at(-1);
      if (trace?.id === result.traceId) {
        trace.provenance = fact.provenance;
        trace.sourceRefs = [...new Set([...trace.sourceRefs, ...fact.sourceRefs])];
      }
    }
    return result;
  }

  explicitFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readExplicitFact(this.factStore, subject, key, frame);
  }

  intervalStateFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readIntervalStateFact(this.factStore, subject, key, frame);
  }

  confirmedPredicateDefaults(instance: RuntimeEffectInstance): ReadonlyMap<string, Value> {
    const buffKey = fastDefinitionKey(instance.definition.buff ?? instance.definition.identity);
    const cacheKey = `${part(instance.owner.id)}|${part(buffKey)}`;
    const cached = this.confirmedPredicateCache.get(cacheKey);
    if (cached) return cached;
    const merged = computeConfirmedPredicateDefaults(this.instances, instance, buffKey, this.templateOf, fastDefinitionKey);
    this.confirmedPredicateCache.set(cacheKey, merged);
    return merged;
  }

  targetInputAt(target: CombatContext['targets'][number], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readTargetInputAt(this.events, target, key, frame);
  }

  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readScopedFact(this.factStore, subject, key, frame);
  }

  sourceTime(frame: RuntimeReadFrame, origin: TraceOrigin, phase: RuntimeReadFrame['phase']): RuntimeReadFrame | EvaluatedValue {
    return resolveSourceTime(this, frame, origin, phase);
  }

  time(at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue {
    return resolveReadTime(this, at, frame, origin, attribute, actorId);
  }

  private evalAttributeOrEnemyBinding(
    binding: Extract<CalculationBinding, { kind: 'attribute' | 'enemy' }>,
    frame: RuntimeReadFrame,
    origin: TraceOrigin,
    depth: number,
  ): EvaluatedValue {
    const actorId = binding.kind === 'enemy' ? frame.targetId : this.actor(binding.actor, frame, origin);
    if (typeof actorId !== 'string') return actorId;
    const at = this.time(binding.at, frame, origin, binding.key, actorId);
    if ('state' in at) return at;
    const excluded = binding.kind === 'attribute' && (binding.excludeCurrentEffect || binding.excludeExtraAttack || binding.excludeOwnerBuffs)
      ? computeExcludedInstances(this.instances, frame.excluded, frame.instance, actorId, binding, fastDefinitionKey)
      : frame.excluded;
    const nextFrame = at === frame && excluded === frame.excluded ? frame : { ...at, excluded };
    const value = this.attribute(binding.key, actorId, nextFrame, depth + 1, binding.kind === 'attribute' && binding.excludeNonConvertible);
    if (binding.at.kind !== 'capture') return value;
    if (this.session.fast && value.state === 'known' && !this.session.budgetValue) return value;
    return this.session.emit(
      origin,
      binding.at.slot,
      this.session.fast ? emptyDeps : [value.traceId],
      value.state === 'known' ? value.value : null,
      value.state,
      value.state === 'known' ? emptyReasons : value.reasons,
      'capture',
      { eventId: at.eventId, phase: at.phase, actorId, captureSlot: binding.at.slot },
    );
  }

  binding(binding: CalculationBinding, frame: RuntimeReadFrame, origin: TraceOrigin, depth: number, bounds?: { min?: number; max?: number }): EvaluatedValue {
    const exhausted = this.session.enter(origin, binding.kind, depth);
    if (exhausted) return exhausted;
    const silentMissing = this.silent(frame);
    if (binding.kind === 'constant') return this.session.known(origin, 'constant', binding.value);
    if (binding.kind === 'formula') return this.formula(binding.formula, binding.inputs, binding.output, frame, depth + 1, false).outputs[binding.output];
    if (binding.kind === 'actor-state') {
      const actorId = this.actor(binding.actor, frame, origin);
      if (typeof actorId !== 'string') return actorId;
      const value = this.actors.get(actorId)![binding.property];
      return value === null
        ? this.missing(origin, binding.property, { kind: 'quantity', unit: 'count' }, 'actor-build', silentMissing)
        : this.session.known(origin, binding.property, { kind: 'quantity', unit: 'count', value });
    }
    if (binding.kind === 'team-attribute') return readTeamAttribute(this, binding, frame, origin, depth);
    if (binding.kind === 'team-count' || binding.kind === 'team-region') return readTeamCountOrRegion(this, binding, frame, origin, silentMissing);
    if (binding.kind === 'refinement-parameter') {
      const actor = this.actors.get(frame.ownerId)!;
      if (actor.refinement === null) return this.missing(origin, 'refinement', binding.type, 'actor-build', silentMissing);
      return this.session.known(origin, 'refinement', { kind: 'quantity', unit: binding.type.unit, value: binding.values[actor.refinement - 1] }, [], binding.type);
    }
    if (binding.kind === 'talent-parameter') {
      return readTalentParameter(this, binding, frame, origin, depth, silentMissing);
    }
    if (binding.kind === 'fact') return evaluateFactBinding(this, binding, frame, origin, silentMissing, bounds);
    return this.evalAttributeOrEnemyBinding(binding, frame, origin, depth);
  }

  formula(reference: DefinitionRef, bindings: Record<string, CalculationBinding>, output: string, frame: RuntimeReadFrame, depth: number, ports: boolean): FormulaEvaluation {
    const formula = this.data.formulas.get(fastDefinitionKey(reference))!;
    const origin = formula;
    const portMap = ports ? getModifierPortMap(formula, reference, fastDefinitionKey) : null;
    return interpretFormula(this.program, reference, emptyInputs, { outputs: [output] }, {
      session: this.session,
      depth,
      resolveInput: (key, spec, inputDepth) => {
        const portInfo = portMap?.get(key);
        if (portInfo) {
          if (portInfo.port.scope === 'contributor' && frame.contributorId === null) {
            return this.missing(origin, 'contributor', { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame));
          }
          const portFrame = portInfo.port.scope === 'contributor' ? { ...frame, recipientId: frame.contributorId! } : frame;
          const contributions = collectEffectContributions(this, portFrame, origin, inputDepth + 1, this.instancesByPort.get(portInfo.portKey) ?? emptyInstances);
          return combineContributions(origin, key, this.session.known(origin, portInfo.neutralId, portInfo.port.neutral), contributions, portInfo.port.combine, spec.type, this);
        }
        const binding = own(bindings, key);
        return binding ? this.binding(binding, frame, origin, inputDepth + 1, spec) : undefined;
      },
    });
  }

  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible = false): EvaluatedValue {
    const refKey = fastDefinitionKey(reference);
    const definition = this.data.attributes.get(refKey)!;
    const origin = originOf(definition);
    const excludedKey = frame.excluded.size === 0 ? ''
      : frame.excluded.size === 1 ? part(frame.excluded.values().next().value)
        : [...frame.excluded].sort().map(part).join(',');
    const key = `${fastDefinitionPartKey(reference)}|${part(actorId)}|${part(frame.ownerId)}|${part(frame.recipientId)}|${part(frame.contributorId)}|${part(frame.targetId)}|${part(frame.eventId)}|${frame.phase}|${part(frame.sourceEventId)}|${part(frame.instance?.id)}|${excludeNonConvertible ? 1 : 0}|${frame.ignorePresets ? 1 : 0}|${frame.excludeOffPanel ? 1 : 0}|${excludedKey}`;
    const memoized = this.memo.get(key);
    if (memoized !== undefined) return memoized;
    const exhausted = this.session.enter(origin, definition.identity.id, depth);
    if (exhausted) return exhausted;
    const silentMissing = this.silent(frame);
    const external = frame.excluded.size || excludeNonConvertible ? undefined : this.attributeReader?.(actorId, reference, frame.eventId, frame.phase);
    if (external !== undefined) {
      const read = external === null
        ? this.missing(origin, reference.id, definition.type, 'project-attribute', silentMissing)
        : this.session.known(origin, reference.id, external, emptyDeps, definition.type);
      const value = this.session.fast && read.state === 'known' && !this.session.budgetValue
        ? read
        : this.session.emit(
          origin, reference.id, this.session.fast ? emptyDeps : [read.traceId],
          read.state === 'known' ? read.value : null, read.state,
          read.state === 'known' ? emptyReasons : read.reasons, 'attribute',
          { eventId: frame.eventId, phase: frame.phase, actorId },
        );
      this.memo.set(key, value);
      return value;
    }
    if (this.active.has(key)) {
      return this.session.invalid(origin, definition.identity.id, '/attributes', '属性与效果存在依赖循环；需要显式排除当前效果或修正规则。', 'cycle');
    }
    this.active.add(key);
    const contribFrame = definition.scope === 'target' || frame.recipientId === actorId ? frame : { ...frame, recipientId: actorId };
    const contributions = collectEffectContributions(this, contribFrame, origin, depth + 1, this.instancesByAttr.get(refKey) ?? emptyInstances, excludeNonConvertible);
    let value: EvaluatedValue;
    if (definition.combine === 'replace' && contributions.length) {
      value = combineReplaceContributions(origin, definition.identity.id, contributions, definition.type, this);
    } else {
      let base: EvaluatedValue;
      if (definition.base.kind === 'input') {
        const subject = definition.scope === 'target' ? this.targets.get(frame.targetId)! : definition.scope === 'team' ? this.context.team : this.actors.get(actorId)!;
        const inputFact = definition.scope === 'hit'
          ? own(frame.facts, definition.base.key)
          : (definition.scope === 'target' ? this.targetInputAt(subject as CombatContext['targets'][number], definition.base.key, frame) : undefined)
            ?? own(subject.inputs, definition.base.key);
        base = this.readFact(origin, definition.base.key, definition.type, definition.scope === 'team' ? 'team' : actorId, inputFact, silentMissing);
      } else {
        const baseFrame: RuntimeReadFrame = definition.scope === 'target' || definition.scope === 'team' || (frame.ownerId === actorId && frame.recipientId === actorId)
          ? frame.evaluatingStage || frame.optionalActivation ? { ...frame, evaluatingStage: undefined, optionalActivation: undefined } : frame
          : { ...frame, ownerId: actorId, recipientId: actorId, evaluatingStage: undefined, optionalActivation: undefined };
        base = this.binding(definition.base, baseFrame, origin, depth + 1);
      }
      value = combineContributions(origin, definition.identity.id, base, contributions, definition.combine, definition.type, this);
    }
    if (value.state === 'known' && value.value.kind === 'quantity' && definition.bounds) {
      value = this.session.known(
        origin, this.session.fast ? 'bounds' : definition.identity.id + '.bounds',
        { kind: 'quantity', unit: value.value.unit, value: Math.min(definition.bounds.max ?? Infinity, Math.max(definition.bounds.min ?? -Infinity, value.value.value)) },
        this.session.fast ? emptyDeps : [value.traceId], definition.type,
      );
    }
    const result = this.session.fast && value.state === 'known' && !this.session.budgetValue
      ? value
      : this.session.emit(
        origin, definition.identity.id, this.session.fast ? emptyDeps : [value.traceId],
        value.state === 'known' ? value.value : null, value.state,
        value.state === 'known' ? emptyReasons : value.reasons, 'attribute',
        { eventId: frame.eventId, phase: frame.phase, actorId },
      );
    this.active.delete(key);
    this.memo.set(key, result);
    return result;
  }
}
