import {
  subjectFacts, boundFormulaSchema, calculationBindingSchema, calculationJsonPointer, combatContextSchema, combatFrameSchema, definitionKey, inspectCalculationStructure, talentCurveValue, valueMatchesType, valueTypeAssignable,
  type BoundFormula, type CalculationActorSelector, type CalculationBinding, type CalculationDiagnostic, type CalculationFact,
  type CalculationReadTime, type CombatContext, type CombatFrame, type DefinitionRef, type EvaluatedValue, type FormulaEvaluation, type Value, type ValueType,
} from '@leyline/schema';
import { compiledData, type CompiledCalculation, type CompiledData } from '../core/compile';
import { validateBinding, validateBoundFormula } from '../core/binding-validation';
import { collectEffectInstances, eventOrder, type EffectInstance } from './effects';
import { interpretFormula, type FormulaEvaluationOptions } from '../core/interpret';
import { CalculationSession, type TraceOrigin } from '../core/session';
import {
  applyLimits, bindingFrameRefsValid, collectParseDiagnostics, frameRefsValid, validateContextDefinitions, validateRuntimeFrame,
} from './context-validation';
import {
  assumeVirtualCapture, computeConfirmedPredicateDefaults, evaluateFactBinding, resolveInvocationPredicateGate, type FactResolutionHost,
} from './default-resolution';
import {
  collectEffectContributions, combineContributions, combineReplaceContributions, computeExcludedInstances, getModifierPortMap,
  type ContributionHost, type RuntimeReadFrame,
} from './contribution-merge';

export type BoundAttributeReader = (actorId: string, key: DefinitionRef, eventId: string, phase: CombatFrame['phase']) => Value | null | undefined;

const boolean: ValueType = { kind: 'boolean' };
const emptyDeps: string[] = [];
const emptyReasons: string[] = [];
const emptyInputs: Record<string, Value | null> = Object.freeze({});
const emptyInstances: readonly EffectInstance[] = [];
const emptyExcluded = new Set<string>();
const skillLevelBonus = { namespace: 'builtin', id: 'attribute.skillTalentLevelBonus' } as const;
const skillLevelBonusKey = definitionKey(skillLevelBonus);
const defKeyCache = new WeakMap<DefinitionRef, string>();
const defPartKeyCache = new WeakMap<DefinitionRef, string>();
const originCache = new WeakMap<object, TraceOrigin>();
const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.hasOwn(record, key) ? record[key] : undefined;
const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined => Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);
const fastDefinitionKey = (reference: DefinitionRef): string => {
  let key = defKeyCache.get(reference);
  if (key === undefined) { key = definitionKey(reference); defKeyCache.set(reference, key); }
  return key;
};
const part = (value: string | null | undefined) => value == null ? '-' : `${value.length}:${value}`;
const fastDefinitionPartKey = (reference: DefinitionRef): string => {
  let cached = defPartKeyCache.get(reference);
  if (cached === undefined) { cached = part(fastDefinitionKey(reference)); defPartKeyCache.set(reference, cached); }
  return cached;
};
const originOf = (definition: { identity: DefinitionRef; sources: string[] }, pointer = ''): TraceOrigin => {
  if (pointer === '') {
    let cached = originCache.get(definition);
    if (!cached) { cached = { definition, pointer: '' }; originCache.set(definition, cached); }
    return cached;
  }
  return { definition, pointer };
};
const subjectKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string) =>
  subject.kind === 'actor' ? `a:${part(subject.id)}:${part(key)}`
  : subject.kind === 'target' ? `g:${part(subject.id)}:${part(key)}`
  : subject.kind === 'team' ? `t:${part(key)}` : `e:${part(key)}`;
const stateFrameKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string, eventId: string, phase: CombatFrame['phase']) =>
  `${subjectKey(subject, key)}|${part(eventId)}|${phase}`;

/** All reads and memo entries belong to this invocation, including hypothetical candidate evaluations. */
class BoundEvaluator implements ContributionHost, FactResolutionHost {
  readonly actors: Map<string, CombatContext['actors'][number]>;
  readonly targets: Map<string, CombatContext['targets'][number]>;
  readonly events: Map<string, CombatContext['events'][number]>;
  readonly instances: EffectInstance[];
  readonly instancesByAttr = new Map<string, EffectInstance[]>();
  readonly instancesByPort = new Map<string, EffectInstance[]>();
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
  constructor(readonly program: CompiledCalculation, readonly data: CompiledData, readonly context: CombatContext,
    readonly invocation: BoundFormula, readonly session: CalculationSession, readonly initialFrame: CombatFrame, readonly attributeReader?: BoundAttributeReader) {
    this.actors = new Map(context.actors.map(actor => [actor.id, actor]));
    this.targets = new Map(context.targets.map(target => [target.id, target]));
    this.events = new Map(context.events.map(event => [event.id, event]));
    for (const revision of context.effectRevisions ?? []) {
      if (!this.effectRevisions.has(revision.instanceId)) this.effectRevisions.set(revision.instanceId, revision);
    }
    for (const interval of context.factIntervals) {
      for (const field of Object.keys(interval.facts)) {
        const key = subjectKey(interval.subject, field), entries = this.intervals.get(key) ?? [];
        entries.push(interval); this.intervals.set(key, entries);
      }
    }
    for (const entries of this.intervals.values()) entries.sort((a, b) => a.startMs - b.startMs);
    for (const override of initialFrame.factOverrides) for (const [field, fact] of Object.entries(override.facts)) this.overrides.set(subjectKey(override.subject, field), fact);
    for (const entry of context.stateFrames ?? []) for (const [field, fact] of Object.entries(entry.facts)) this.stateFrames.set(stateFrameKey(entry.subject, field, entry.eventId, entry.phase), fact);
    this.instances = collectEffectInstances(data, context, initialFrame.targetId, () => !session.enter(undefined, 'effect-instance', 1));
    for (let i = 0; i < this.instances.length; i++) {
      const instance = this.instances[i];
      const target = instance.definition.target;
      const bucket = target.kind === 'attribute' ? this.instancesByAttr : this.instancesByPort;
      const key = target.kind === 'attribute' ? fastDefinitionKey(target.attribute) : `${fastDefinitionKey(target.formula)}|${target.port}`;
      let list = bucket.get(key);
      if (!list) { list = []; bucket.set(key, list); }
      list.push(instance);
    }
  }
  silent(frame: RuntimeReadFrame): boolean {
    return Boolean(frame.instance !== null || frame.ignorePresets);
  }
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent = false): EvaluatedValue {
    if (silent) return this.session.emit(origin, key, emptyDeps, null, 'unknown', emptyReasons, 'read');
    return this.session.missing(origin, key, type, scope, '/context' + calculationJsonPointer([scope, key]));
  }
  actor(selector: CalculationActorSelector, frame: RuntimeReadFrame, origin: TraceOrigin): string | EvaluatedValue {
    const id = selector.role === 'owner' ? frame.ownerId : selector.role === 'recipient' ? frame.recipientId
      : selector.role === 'contributor' ? frame.contributorId : selector.role === 'fact-actor' ? firstOwn(frame.actorFacts, this.context.team.actorFacts, selector.input) : null;
    return id == null ? this.missing(origin, selector.role === 'fact-actor' ? selector.input : selector.role, { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame))
      : this.actors.has(id) ? id : this.session.invalid(origin, 'actor', '/frame', '队员引用已失效。', 'stale-reference');
  }
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent = false): EvaluatedValue {
    if (fact?.value == null) return this.missing(origin, key, type, scope, silent);
    const result = valueMatchesType(fact.value, type) ? this.session.known(origin, key, fact.value)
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
    const identity = subjectKey(subject, key);
    const override = frame.eventId === this.initialFrame.eventId ? this.overrides.get(identity) : undefined;
    if (override && override.provenance !== 'preset') return override;
    const recordFact = subjectFacts(this.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
    return recordFact && recordFact.provenance !== 'preset' ? recordFact : undefined;
  }
  intervalStateFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    const entries = this.intervals.get(subjectKey(subject, key)) ?? [];
    const timeMs = this.events.get(frame.eventId)!.timeMs;
    let left = 0, right = entries.length;
    while (left < right) { const middle = (left + right) >>> 1; if (entries[middle].startMs <= timeMs) left = middle + 1; else right = middle; }
    const interval = entries[left - 1];
    const intervalFact = interval && timeMs < interval.endMs ? interval.facts[key] : undefined;
    return intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived' ? intervalFact : undefined;
  }
  confirmedPredicateDefaults(instance: EffectInstance): ReadonlyMap<string, Value> {
    const buffKey = fastDefinitionKey(instance.definition.buff ?? instance.definition.identity);
    const cacheKey = `${part(instance.owner.id)}|${part(buffKey)}`;
    const cached = this.confirmedPredicateCache.get(cacheKey);
    if (cached) return cached;
    const merged = computeConfirmedPredicateDefaults(this.instances, instance, buffKey, this.templateOf, fastDefinitionKey);
    this.confirmedPredicateCache.set(cacheKey, merged);
    return merged;
  }
  targetInputAt(target: CombatContext['targets'][number], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    const intervals = target.inputIntervals;
    if (!intervals?.length) return undefined;
    const event = this.events.get(frame.eventId);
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
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    const identity = subjectKey(subject, key);
    const override = frame.eventId === this.initialFrame.eventId ? this.overrides.get(identity) : undefined;
    if (override && override.provenance !== 'preset') return override;
    const recordFact = subjectFacts(this.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
    if (recordFact && recordFact.provenance !== 'preset') return recordFact;
    const timeMs = this.events.get(frame.eventId)!.timeMs;
    const entries = this.intervals.get(identity) ?? [];
    let left = 0, right = entries.length;
    while (left < right) { const middle = (left + right) >>> 1; if (entries[middle].startMs <= timeMs) left = middle + 1; else right = middle; }
    const interval = entries[left - 1];
    const intervalFact = interval && timeMs < interval.endMs ? interval.facts[key] : undefined;
    if (intervalFact && intervalFact.provenance !== 'preset' && intervalFact.provenance !== 'derived') return intervalFact;
    const eventFrame = this.stateFrames.get(stateFrameKey(subject, key, frame.eventId, frame.phase));
    if (eventFrame && (!frame.ignorePresets || eventFrame.provenance !== 'preset')) return eventFrame;
    const resource = subject.kind === 'actor' ? this.events.get(frame.eventId)?.derivedStates?.[frame.phase][subject.id]?.[key] : undefined;
    if (resource && resource.provenance !== 'preset') return resource;
    if (intervalFact && (!frame.ignorePresets || intervalFact.provenance !== 'preset')) return intervalFact;
    const baseContainer = subject.kind === 'team' ? this.context.team.facts : subject.kind === 'actor' ? this.actors.get(subject.id)?.facts : this.targets.get(subject.id)?.facts;
    const base = baseContainer ? own(baseContainer, key) : undefined;
    if (base && base.provenance !== 'preset') return base;
    if (frame.ignorePresets) return undefined;
    return override ?? recordFact ?? resource ?? base;
  }
  sourceTime(frame: RuntimeReadFrame, origin: TraceOrigin, phase: RuntimeReadFrame['phase']): RuntimeReadFrame | EvaluatedValue {
    if (!frame.sourceEventId) {
      const interval = frame.instance?.buffInterval;
      if (interval) {
        const current = this.events.get(frame.eventId);
        const parent = interval.parentId ? this.events.get(interval.parentId) : undefined;
        if (parent && current) {
          const order = eventOrder(parent, current);
          if (order < 0 || order === 0 && !(frame.phase === 'before' && phase === 'after')) return { ...frame, eventId: parent.id, phase };
        }
        return { ...frame, phase: phase === 'after' && frame.phase === 'before' ? 'before' : phase };
      }
      return this.missing(origin, 'sourceEventId', { kind: 'enum', values: [...this.events.keys()] }, 'source-event', this.silent(frame));
    }
    const source = this.events.get(frame.sourceEventId), current = this.events.get(frame.eventId);
    if (!source || !current) return this.session.invalid(origin, 'source-event', '/frame/sourceEventId', '来源事件引用已失效。', 'stale-reference');
    const order = eventOrder(source, current);
    if (order > 0 || order === 0 && frame.phase === 'before' && phase === 'after') return this.session.invalid(origin, 'source-event', '/frame/sourceEventId', '不得读取未来来源事件。', 'invalid-range');
    return { ...frame, eventId: source.id, phase };
  }
  time(at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue {
    if (at.kind === 'current') {
      if (frame.phase === 'before' && at.phase === 'after') return this.session.invalid(origin, 'phase', '/frame/phase', '当前阶段不得读取事件之后的属性。', 'invalid-range');
      return { ...frame, phase: at.phase === 'same' ? frame.phase : at.phase };
    }
    if (at.kind === 'source-event') return this.sourceTime(frame, origin, at.phase);
    if (at.kind === 'source-event-or-manual') {
      if (frame.sourceEventId || frame.instance?.buffInterval) return this.sourceTime(frame, origin, at.phase);
      const instance = frame.instance;
      if (instance && !instance.source && instance.definition.windowFact) {
        const manual = this.scopedFact({ kind: 'actor', id: instance.owner.id }, instance.definition.windowFact, frame);
        if (manual && manual.provenance !== 'preset' && manual.provenance !== 'derived' && manual.value?.kind === 'boolean' && manual.value.value) return frame;
      }
      return this.missing(origin, 'sourceEventId', { kind: 'enum', values: [...this.events.keys()] }, 'source-event', this.silent(frame));
    }
    const slot = this.invocation.captures.find(candidate => candidate.id === at.slot), capture = own(frame.captures, at.slot);
    if (!slot || !slot.attributes.some(reference => definitionKey(reference) === definitionKey(attribute))) return this.session.invalid(origin, at.slot, '/invocation/captures', '属性未在捕获槽中声明。', 'missing-dependency');
    if (!capture) {
      assumeVirtualCapture(this.session, at.slot, frame.eventId);
      return { ...frame, eventId: frame.eventId, phase: 'before' };
    }
    const event = this.events.get(capture.eventId), current = this.events.get(frame.eventId)!;
    if (capture.virtual) {
      if (!event) return this.session.invalid(origin, at.slot, '/frame/captures', '捕获事件引用已失效。', 'stale-reference');
      const order = eventOrder(event, current);
      if (order > 0 || order === 0 && capture.phase === 'after' && frame.phase === 'before') return this.session.invalid(origin, at.slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
      assumeVirtualCapture(this.session, at.slot, event.id);
      return { ...frame, eventId: event.id, phase: capture.phase };
    }
    if (!event || event.actorId !== actorId || event.skillId !== slot.sourceSkillId || !slot.allowedPhases.includes(capture.phase)) return this.session.invalid(origin, at.slot, '/frame/captures', '捕获事件、施放者、技能或阶段不符合声明。', 'stale-reference');
    const order = eventOrder(event, current);
    if (order > 0 || order === 0 && capture.phase === 'after' && frame.phase === 'before') return this.session.invalid(origin, at.slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
    return { ...frame, eventId: event.id, phase: capture.phase };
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
      return value === null ? this.missing(origin, binding.property, { kind: 'quantity', unit: 'count' }, 'actor-build', silentMissing)
        : this.session.known(origin, binding.property, { kind: 'quantity', unit: 'count', value });
    }
    if (binding.kind === 'team-attribute') {
      const type = this.data.attributes.get(definitionKey(binding.key))!.type;
      if (type.kind !== 'quantity') return this.session.invalid(origin, binding.key.id, '/bindings', '队伍聚合只读取数值属性。', 'unit-mismatch');
      const at = binding.at ? this.time(binding.at, frame, origin, binding.key, frame.ownerId) : frame;
      if ('state' in at) return at;
      const excluded = frame.instance ? new Set([...frame.excluded, frame.instance.id]) : frame.excluded;
      const dependencies: string[] = [];
      let total = binding.aggregate === 'max' ? -Infinity : 0;
      for (const actor of this.context.actors) {
        const value = this.attribute(binding.key, actor.id, { ...at, ownerId: actor.id, recipientId: actor.id, excluded }, depth + 1, binding.excludeNonConvertible);
        if (value.state !== 'known') return value;
        if (value.value.kind !== 'quantity') return this.session.invalid(origin, binding.key.id, '/bindings', '队伍属性单位无效。', 'unit-mismatch');
        dependencies.push(value.traceId);
        total = binding.aggregate === 'max' ? Math.max(total, value.value.value) : total + value.value.value;
      }
      return this.session.known(origin, binding.key.id, { kind: 'quantity', unit: type.unit, value: total }, dependencies, type);
    }
    if (binding.kind === 'team-count' || binding.kind === 'team-region') {
      const relative = binding.kind === 'team-count' && binding.elements === 'owner';
      const owner = this.actors.get(frame.ownerId)?.identity;
      let count = 0, unknownElement: string | undefined;
      const sources = !this.session.fast ? new Set<string>(relative ? owner?.sourceRefs : []) : undefined;
      const distinct = new Set<string>();
      for (const actor of this.context.actors) {
        if (binding.excludeOwner && actor.id === frame.ownerId) continue;
        if (binding.kind === 'team-region') {
          if (actor.identity?.region === undefined) return this.missing(origin, actor.id + '.region', { kind: 'enum', values: [binding.region, 'other'] }, 'team-composition', silentMissing);
          if (sources) actor.identity.sourceRefs.forEach(source => sources.add(source));
          if ((actor.identity.region === binding.region) !== (binding.match === 'exclude')) count++;
          continue;
        }
        const self = relative && actor.id === frame.ownerId;
        if (!self && (!actor.identity || relative && !owner)) { unknownElement ??= actor.identity ? frame.ownerId : actor.id; continue; }
        if (sources) actor.identity?.sourceRefs.forEach(source => sources.add(source));
        const matches = binding.elements === 'owner'
          ? self || actor.identity?.element === owner?.element
          : actor.identity !== undefined && binding.elements.includes(actor.identity.element);
        if (matches === (binding.match === 'include')) {
          distinct.add(actor.identity?.element ?? actor.id);
          count = binding.distinctElements ? distinct.size : count + 1;
        }
        if (count === binding.cap) { unknownElement = undefined; break; }
      }
      if (unknownElement) return this.missing(origin, unknownElement + '.element', { kind: 'enum', values: ['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'] }, 'team-composition', silentMissing);
      const value = this.session.known(origin, 'team-count', { kind: 'quantity', unit: 'count', value: count });
      if (sources) {
        const trace = this.session.trace.at(-1);
        if (trace?.id === value.traceId) trace.sourceRefs = [...new Set([...trace.sourceRefs, ...sources])];
      }
      return value;
    }
    if (binding.kind === 'refinement-parameter') {
      const actor = this.actors.get(frame.ownerId)!;
      if (actor.refinement === null) return this.missing(origin, 'refinement', binding.type, 'actor-build', silentMissing);
      return this.session.known(origin, 'refinement', { kind: 'quantity', unit: binding.type.unit, value: binding.values[actor.refinement - 1] }, [], binding.type);
    }
    if (binding.kind === 'talent-parameter') {
      const actorId = this.actor(binding.actor, frame, origin);
      if (typeof actorId !== 'string') return actorId;
      const actor = this.actors.get(actorId)!;
      if (actor.ascension === null && !actor.talents.length) return this.missing(origin, binding.parameterId, binding.type, 'actor-build', silentMissing);
      const talent = actor.talents.find(candidate => candidate.id === binding.skillId);
      const parameter = talent?.parameters.find(candidate => candidate.id === binding.parameterId);
      const pointer = () => '/context/actors/' + this.context.actors.findIndex(entry => entry.id === actorId) + '/talents';
      if (!talent || !parameter) return this.session.invalid(origin, binding.parameterId, pointer(), '队员缺少绑定的技能参数：' + binding.skillId + '.' + binding.parameterId, 'missing-dependency');
      if (parameter.type && !valueTypeAssignable(parameter.type, binding.type)) return this.session.invalid(origin, binding.parameterId, pointer(), '队员参数与绑定的类型或单位不匹配。', 'unit-mismatch');
      let rank: Pick<typeof talent, 'level' | 'upperLevel'> = talent;
      if (talent.category === 'skill' && this.instancesByAttr.has(skillLevelBonusKey)) {
        const bonus = this.attribute(skillLevelBonus, actorId, frame, depth + 1);
        if (bonus.state !== 'known') return bonus;
        if (bonus.value.kind !== 'quantity' || !Number.isInteger(bonus.value.value)) return this.session.invalid(origin, binding.parameterId, pointer(), '临时天赋加级必须为整数。', 'invalid-range');
        const offset = bonus.value.value;
        if (offset) rank = { level: talent.level + offset, upperLevel: talent.upperLevel === undefined ? undefined : talent.upperLevel + offset };
      }
      const value = talentCurveValue(parameter.values, rank, (a, b) => a?.kind === b?.kind && a?.value === b?.value);
      if (value === undefined && rank.upperLevel) return this.missing(origin, binding.skillId + '.teamTalentLevel', binding.type, actorId, silentMissing);
      if (value == null || !parameter?.type) return this.missing(origin, binding.skillId + '.' + binding.parameterId, binding.type, actorId, silentMissing);
      return this.readFact(origin, binding.parameterId, binding.type, actorId, { value, provenance: 'derived', sourceRefs: talent.sourceRefs }, silentMissing);
    }
    if (binding.kind === 'fact') return evaluateFactBinding(this, binding, frame, origin, silentMissing, bounds);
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
    return this.session.emit(origin, binding.at.slot, this.session.fast ? emptyDeps : [value.traceId], value.state === 'known' ? value.value : null,
      value.state, value.state === 'known' ? emptyReasons : value.reasons, 'capture', { eventId: at.eventId, phase: at.phase, actorId, captureSlot: binding.at.slot });
  }
  formula(reference: DefinitionRef, bindings: Record<string, CalculationBinding>, output: string, frame: RuntimeReadFrame, depth: number, ports: boolean): FormulaEvaluation {
    const formula = this.data.formulas.get(fastDefinitionKey(reference))!, origin = formula;
    const portMap = ports ? getModifierPortMap(formula, reference, fastDefinitionKey) : null;
    return interpretFormula(this.program, reference, emptyInputs, { outputs: [output] }, { session: this.session, depth, resolveInput: (key, spec, inputDepth) => {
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
    } });
  }
  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible = false): EvaluatedValue {
    const refKey = fastDefinitionKey(reference);
    const definition = this.data.attributes.get(refKey)!, origin = originOf(definition);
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
      const read = external === null ? this.missing(origin, reference.id, definition.type, 'project-attribute', silentMissing) : this.session.known(origin, reference.id, external, emptyDeps, definition.type);
      const value = this.session.fast && read.state === 'known' && !this.session.budgetValue
        ? read
        : this.session.emit(origin, reference.id, this.session.fast ? emptyDeps : [read.traceId], read.state === 'known' ? read.value : null, read.state,
          read.state === 'known' ? emptyReasons : read.reasons, 'attribute', { eventId: frame.eventId, phase: frame.phase, actorId });
      this.memo.set(key, value); return value;
    }
    if (this.active.has(key)) return this.session.invalid(origin, definition.identity.id, '/attributes', '属性与效果存在依赖循环；需要显式排除当前效果或修正规则。', 'cycle');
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
      value = this.session.known(origin, this.session.fast ? 'bounds' : definition.identity.id + '.bounds',
        { kind: 'quantity', unit: value.value.unit, value: Math.min(definition.bounds.max ?? Infinity, Math.max(definition.bounds.min ?? -Infinity, value.value.value)) },
        this.session.fast ? emptyDeps : [value.traceId], definition.type);
    }
    const result = this.session.fast && value.state === 'known' && !this.session.budgetValue
      ? value
      : this.session.emit(origin, definition.identity.id, this.session.fast ? emptyDeps : [value.traceId], value.state === 'known' ? value.value : null, value.state,
        value.state === 'known' ? emptyReasons : value.reasons, 'attribute', { eventId: frame.eventId, phase: frame.phase, actorId });
    this.active.delete(key); this.memo.set(key, result);
    return result;
  }
}

function hasMultipleOnField(evaluator: BoundEvaluator, context: CombatContext, frame: RuntimeReadFrame): boolean {
  return context.actors.filter(actor => {
    const value = evaluator.scopedFact({ kind: 'actor', id: actor.id }, 'onField', frame)?.value;
    return value?.kind === 'boolean' && value.value;
  }).length > 1;
}

export function evaluateBoundFormula(program: CompiledCalculation, contextInput: unknown, invocationInput: unknown, frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> = {}): FormulaEvaluation {
  return interpretBoundFormula(program, contextInput, invocationInput, frameInput, options);
}

/** Panel reads use the same binding evaluator, without selecting a damage output or inventing a cast. */
export function evaluateCombatBindings(program: CompiledCalculation, contextInput: unknown, bindingsInput: Record<string, CalculationBinding>, frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> & { excludeOffPanel?: boolean } = {}): FormulaEvaluation {
  const reference: DefinitionRef = { namespace: 'builtin', id: 'runtime.attribute-read' }, session = new CalculationSession(reference);
  const fail = (message: string): FormulaEvaluation => session.finish({ invalid: session.invalid(undefined, 'attributes', '/context', message, 'invalid-range') });
  if ([contextInput, bindingsInput, frameInput].some(value => inspectCalculationStructure(value).length)) return fail('属性读取结构无效。');
  const data = compiledData(program), context = combatContextSchema.safeParse(contextInput), frame = combatFrameSchema.safeParse(frameInput);
  if (!data || !context.success || !frame.success) return fail('属性读取上下文无效。');
  const validation = validateContextDefinitions(data, context.data);
  if (validation.diagnostics.length) return fail(validation.diagnostics.map(diagnostic => diagnostic.message).join('；'));
  if (!applyLimits(session, options.limits)) return fail('属性读取预算无效。');
  const bindings: Record<string, CalculationBinding> = {};
  for (const [key, input] of Object.entries(bindingsInput)) {
    const parsed = calculationBindingSchema.safeParse(input);
    if (!parsed.success) return fail('属性绑定格式无效。');
    bindings[key] = parsed.data;
    validateBinding(data, parsed.data, '/bindings' + calculationJsonPointer([key]), (code, path, message) => session.report(code, path, message));
  }
  const current = frame.data;
  if (!bindingFrameRefsValid(context.data, current)) return fail('属性读取引用已失效。');
  if (session.diagnostics.length) return fail('属性绑定依赖无效。');
  const evaluator = new BoundEvaluator(program, data, context.data, { formula: reference, bindings: {}, output: 'attributes', captures: [] }, session, current);
  const frameIssue = validateRuntimeFrame(evaluator.context, evaluator.actors, evaluator.targets, evaluator.events, evaluator.instances, current);
  if (frameIssue) return fail(frameIssue);
  const origin = originOf({ identity: reference, sources: [] });
  const baseFrame: RuntimeReadFrame = { ...current, excluded: new Set(), instance: null, ...(options.excludeOffPanel ? { excludeOffPanel: true } : {}) };
  return session.finish(Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key, evaluator.binding(binding, baseFrame, origin, 0)])));
}

/** Query orchestration may reuse its owned, already validated context without reparsing it per output. */
export function interpretBoundFormula(program: CompiledCalculation, contextInput: unknown, invocationInput: unknown, frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> & { outputs?: readonly string[]; readBindings?: Record<string, CalculationBinding>; attributeReader?: BoundAttributeReader } = {},
  prepared?: { context: CombatContext; validation: ReturnType<typeof validateContextDefinitions> }): FormulaEvaluation {
  const parsedInvocation = inspectCalculationStructure(invocationInput).length ? null : boundFormulaSchema.safeParse(invocationInput);
  const reference = parsedInvocation?.success ? parsedInvocation.data.formula : { namespace: 'builtin', id: 'invalid' };
  const session = new CalculationSession(reference), data = compiledData(program);
  const invalid = (message: string, diagnostics: CalculationDiagnostic[] = []): FormulaEvaluation => {
    diagnostics.forEach(diagnostic => session.report(diagnostic.code, diagnostic.jsonPointer, diagnostic.message, diagnostic.nodeId, diagnostic.eventId));
    session.report('invalid-range', '/context', message, 'context');
    return session.finish({ invalid: session.emit(undefined, 'context', [], null, 'invalid', session.diagnostics.map((_, index) => `diagnostic-${index + 1}`)) });
  };
  const structure = [...prepared ? [] : [contextInput], frameInput, invocationInput, ...options.readBindings ? [options.readBindings] : []].flatMap(input => inspectCalculationStructure(input));
  if (structure.length) return invalid('战斗上下文结构无效。', structure);
  const parsedContext = prepared ? { success: true as const, data: prepared.context } : combatContextSchema.safeParse(contextInput), parsedFrame = combatFrameSchema.safeParse(frameInput);
  if (!data || !parsedInvocation?.success || !parsedContext.success || !parsedFrame.success) {
    return invalid('战斗上下文、请求或编译程序无效。', collectParseDiagnostics([['context', parsedContext], ['frame', parsedFrame], ['invocation', parsedInvocation]]));
  }
  const context = parsedContext.data, invocation = parsedInvocation.data, frame = parsedFrame.data;
  const contextValidation = prepared?.validation ?? validateContextDefinitions(data, context);
  if (contextValidation.diagnostics.length) return invalid('上下文依赖无效。', contextValidation.diagnostics);
  if (!applyLimits(session, options.limits)) return invalid('执行预算无效。');
  validateBoundFormula(data, invocation, (code, pointer, message) => session.report(code, pointer, message));
  for (const output of options.outputs ?? []) validateBoundFormula(data, { ...invocation, output }, (code, pointer, message) => session.report(code, pointer, message));
  for (const [key, binding] of Object.entries(options.readBindings ?? {})) validateBinding(data, binding, '/bindings' + calculationJsonPointer([key]), (code, pointer, message) => session.report(code, pointer, message));
  if (frame.hit && !data.damageFamilies.includes(frame.hit.family)) session.report('missing-dependency', '/frame/hit/family', '读取帧引用了未声明的伤害族。');
  if (!frameRefsValid(context, frame)) return invalid('战斗读取帧引用已失效。');
  if (session.diagnostics.length) return invalid('公式绑定无效。');
  const evaluator = new BoundEvaluator(program, data, context, invocation, session, frame, options.attributeReader);
  const frameIssue = validateRuntimeFrame(evaluator.context, evaluator.actors, evaluator.targets, evaluator.events, evaluator.instances, frame);
  if (frameIssue) return invalid(frameIssue);
  const initialReadFrame: RuntimeReadFrame = { ...frame, excluded: new Set(), instance: null };
  if (hasMultipleOnField(evaluator, context, initialReadFrame)) return invalid('状态区间与命中覆盖合并后有多位队员站场。');
  if (invocation.predicate) {
    const origin = originOf(data.formulas.get(definitionKey(invocation.formula))!.definition, '/invocation/predicate');
    const predicateFrame = { ...initialReadFrame, ignorePresets: true };
    const active = evaluator.binding(invocation.predicate, predicateFrame, origin, 0);
    const gate = resolveInvocationPredicateGate(active, session);
    if (gate.kind === 'passthrough') return session.finish({ [invocation.output]: gate.value });
    if (gate.kind === 'invalid-type') return invalid('输出条件必须为布尔值。');
    if (gate.kind === 'excluded') {
      const type = data.formulas.get(definitionKey(invocation.formula))!.definition.outputs[invocation.output].type;
      const excluded = type.kind === 'quantity' && type.unit === 'damage'
        ? session.known(origin, 'predicate', { kind: 'quantity', unit: 'damage', value: 0 }, [active.traceId])
        : session.invalid(origin, 'predicate', '/invocation/predicate', '当前条件下不能执行此输出。', 'conflicting-definition', [active.traceId]);
      return session.finish({ [invocation.output]: excluded });
    }
  }
  if (options.readBindings) {
    const origin = originOf(data.formulas.get(definitionKey(invocation.formula))!.definition);
    return session.finish(Object.fromEntries(Object.entries(options.readBindings).map(([key, binding]) => [key, evaluator.binding(binding, initialReadFrame, origin, 0)])));
  }
  const outputs: FormulaEvaluation['outputs'] = Object.create(null) as FormulaEvaluation['outputs'];
  const stages: FormulaEvaluation['stages'] = [];
  for (const output of new Set(options.outputs ?? [invocation.output])) {
    const result = evaluator.formula(invocation.formula, invocation.bindings, output, initialReadFrame, 0, true);
    Object.assign(outputs, result.outputs); stages.push(...result.stages);
  }
  return session.finish(outputs, stages);
}

export interface PreparedBoundEvaluation {
  reset(): void;
  setEffectRevisions(revisions: CombatContext['effectRevisions']): void;
  evaluateFormula(): EvaluatedValue;
  evaluateAttribute(reference: DefinitionRef, actorId: string): EvaluatedValue;
}

/** Pre-validated, trace-free BoundEvaluator reusable across rapid actor.inputs mutations. */
export function prepareBoundEvaluator(
  program: CompiledCalculation,
  context: CombatContext,
  invocationInput: BoundFormula | null,
  frameInput: CombatFrame,
  options: Pick<FormulaEvaluationOptions, 'limits'> & {
    attributeReader?: BoundAttributeReader;
    checkAttributes?: readonly DefinitionRef[];
    excludeOffPanel?: boolean;
  } = {},
  validation?: ReturnType<typeof validateContextDefinitions>,
): PreparedBoundEvaluation | null {
  const data = compiledData(program);
  if (!data) return null;
  if ((invocationInput && inspectCalculationStructure(invocationInput).length) || inspectCalculationStructure(frameInput).length) return null;
  const parsedInvocation = invocationInput ? boundFormulaSchema.safeParse(invocationInput) : null;
  const parsedFrame = combatFrameSchema.safeParse(frameInput);
  if ((parsedInvocation && !parsedInvocation.success) || !parsedFrame.success) return null;
  const fallbackRef: DefinitionRef = { namespace: 'builtin', id: 'runtime.attribute-read' };
  const invocation = parsedInvocation ? parsedInvocation.data : { formula: fallbackRef, bindings: {}, output: 'attributes', captures: [] };
  const frame = parsedFrame.data;
  const contextValidation = validation ?? validateContextDefinitions(data, context);
  if (contextValidation.diagnostics.length) return null;
  const session = new CalculationSession(invocation.formula, true);
  if (!applyLimits(session, options.limits)) return null;
  let valid = true;
  if (parsedInvocation) {
    validateBoundFormula(data, invocation, () => { valid = false; });
    if (frame.hit && !data.damageFamilies.includes(frame.hit.family)) return null;
  }
  for (const attrRef of options.checkAttributes ?? []) if (!data.attributes.has(fastDefinitionKey(attrRef))) return null;
  if (!frameRefsValid(context, frame)) return null;
  if (!valid || session.diagnostics.length) return null;
  const evaluator = new BoundEvaluator(program, data, context, invocation, session, frame, options.attributeReader);
  if (validateRuntimeFrame(evaluator.context, evaluator.actors, evaluator.targets, evaluator.events, evaluator.instances, frame)) return null;
  const initialReadFrame: RuntimeReadFrame = {
    ...frame,
    excluded: emptyExcluded,
    instance: null,
    ...(options.excludeOffPanel ? { excludeOffPanel: true } : {}),
  };
  if (parsedInvocation && hasMultipleOnField(evaluator, context, initialReadFrame)) return null;
  const compiledFormula = parsedInvocation ? data.formulas.get(fastDefinitionKey(invocation.formula))! : undefined;
  const predicateOrigin = compiledFormula && invocation.predicate ? originOf(compiledFormula.definition, '/invocation/predicate') : undefined;
  const predicateFrame = { ...initialReadFrame, ignorePresets: true };
  const outputType = compiledFormula?.definition.outputs[invocation.output].type;
  const excludedDamageValue: EvaluatedValue = { state: 'known', value: { kind: 'quantity', unit: 'damage', value: 0 }, traceId: '' };
  const reset = () => { session.reset(); evaluator.memo.clear(); evaluator.active.clear(); };
  const setEffectRevisions = (revisions: CombatContext['effectRevisions']) => {
    context.effectRevisions = revisions;
    evaluator.effectRevisions.clear();
    for (const revision of revisions ?? []) {
      if (!evaluator.effectRevisions.has(revision.instanceId)) {
        evaluator.effectRevisions.set(revision.instanceId, revision);
      }
    }
    reset();
  };
  return {
    reset,
    setEffectRevisions,
    evaluateFormula(): EvaluatedValue {
      if (!parsedInvocation || !outputType) return session.invalid(undefined, 'formula', '/invocation', '未绑定可求值的伤害公式。', 'missing-dependency');
      reset();
      if (invocation.predicate) {
        const active = evaluator.binding(invocation.predicate, predicateFrame, predicateOrigin!, 0);
        const gate = resolveInvocationPredicateGate(active, session);
        if (gate.kind === 'passthrough') return gate.value;
        if (gate.kind === 'invalid-type') return session.invalid(predicateOrigin, 'predicate', '/invocation/predicate', '输出条件必须为布尔值。');
        if (gate.kind === 'excluded') {
          return outputType.kind === 'quantity' && outputType.unit === 'damage'
            ? excludedDamageValue
            : session.invalid(predicateOrigin, 'predicate', '/invocation/predicate', '当前条件下不能执行此输出。', 'conflicting-definition');
        }
      }
      const result = evaluator.formula(invocation.formula, invocation.bindings, invocation.output, initialReadFrame, 0, true);
      return result.outputs[invocation.output] ?? result.outputs.invalid;
    },
    evaluateAttribute(reference: DefinitionRef, actorId: string): EvaluatedValue {
      return evaluator.attribute(reference, actorId, initialReadFrame, 0);
    },
  };
}
