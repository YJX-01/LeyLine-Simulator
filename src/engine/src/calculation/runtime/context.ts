import { bindingFactFields, derivedTeamFactKeys, inactiveBuffControl, selectionFacts, stackChoice } from '../project/condition-presets';
import { subjectFacts, boundFormulaSchema, calculationBindingSchema, calculationJsonPointer, combatContextSchema, combatFrameSchema, definitionKey, inspectCalculationStructure, talentCurveValue, valueMatchesType, valueTypeAssignable,
  type AttributeDefinition, type BoundFormula, type CalculationActorSelector, type CalculationBinding, type CalculationDiagnostic, type CalculationFact,
  type CalculationReadTime, type CombatContext, type CombatFrame, type DefinitionRef, type EffectDefinition, type EvaluatedValue, type FormulaEvaluation, type Value, type ValueType } from '@leyline/schema';
import { compiledData, type CompiledCalculation, type CompiledData, type CompiledFormula } from '../core/compile';
import { validateBinding, validateBoundFormula } from '../core/binding-validation';
import { collectEffectInstances, effectRecipientMatches, eventOrder, hasRecipientCharges, teamHealthCounter, hitMatches, instanceActive, isFieldHandoff, stackExpiryUncertain, type EffectInstance } from './effects';
import { interpretFormula, type FormulaEvaluationOptions } from '../core/interpret';
import { CalculationSession, type TraceOrigin } from '../core/session';
import { factsHaveSources, validateContextDefinitions } from './context-validation';

interface ReadFrame extends CombatFrame { optionalActivation?: 'predicate' | 'permanent'; evaluatingStage?: 'predicate' | 'value'; ignorePresets?: boolean; excluded: ReadonlySet<string>; instance: EffectInstance | null; confirmedPredicateDefaults?: ReadonlyMap<string, Value> }
export type BoundAttributeReader = (actorId: string, key: DefinitionRef, eventId: string, phase: CombatFrame['phase']) => Value | null | undefined;
interface Contribution { instance: EffectInstance; value: EvaluatedValue }
const boolean: ValueType = { kind: 'boolean' };
const baselineOneFacts = new Set(['hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies']);
const inactiveEnumLabels = new Set(['none', '无效果', '未生效', '未触发']);
const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const safeFactFallback = (key: string, type: ValueType, bounds?: { min?: number; max?: number }): Value => {
  if (type.kind === 'boolean') return { kind: 'boolean', value: false };
  if (type.kind === 'enum') {
    const inactive = type.values.find(option => inactiveEnumLabels.has(option));
    return { kind: 'enum', value: inactive ?? type.values[0] };
  }
  let value = baselineOneFacts.has(key) ? 1 : 0;
  if (bounds?.min !== undefined && value < bounds.min) value = bounds.min;
  if (bounds?.max !== undefined && value > bounds.max) value = bounds.max;
  if (type.unit === 'count' || type.unit === 'milliseconds') value = Math.max(0, Math.ceil(value));
  return { kind: 'quantity', unit: type.unit, value };
};
const compareContribution = (a: Contribution, b: Contribution): number => {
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
};
function collectConfirmedPredicateDefaults(
  binding: CalculationBinding | undefined,
  lookup: (ref: DefinitionRef) => CompiledFormula['configuration']['template'] | undefined,
  active: boolean,
  target: Map<string, Value>,
  conflicts: Set<string>,
): void {
  if (!binding) return;
  const record = (key: string, value: Value) => {
    const existing = target.get(key);
    if (!existing) target.set(key, value);
    else if (existing.kind !== value.kind || existing.value !== value.value) conflicts.add(key);
  };
  if (binding.kind === 'fact') {
    if (binding.type.kind !== 'boolean') return;
    if (binding.scope === 'team' && derivedTeamFactKeys.has(binding.key)) return;
    const isSourceFact = binding.at === 'source-event' || binding.scope === 'source-event';
    if (!isSourceFact && binding.key === 'onField') return;
    record(isSourceFact ? 'source:' + binding.key : binding.key, { kind: 'boolean', value: active });
    return;
  }
  if (binding.kind !== 'formula') return;
  const template = lookup(binding.formula);
  if (!template) return;
  if (template.id === 'condition-group') {
    const required = active !== template.negate;
    for (const term of Object.values(binding.inputs)) {
      collectConfirmedPredicateDefaults(term, lookup, required, target, conflicts);
    }
    return;
  }
  if (template.id === 'enum-condition') {
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact' || input.type.kind !== 'enum') return;
    if (input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return;
    const candidates = input.type.values.filter(value => (value === template.equals) === active);
    if (candidates.length === 1) {
      const isSourceFact = input.at === 'source-event' || input.scope === 'source-event';
      record(isSourceFact ? 'source:' + input.key : input.key, { kind: 'enum', value: candidates[0] });
    }
    return;
  }
  if (template.id === 'quantity-condition' && template.threshold !== undefined && template.relation === 'eq' && active) {
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact' || input.type.kind !== 'quantity') return;
    if (input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return;
    const isSourceFact = input.at === 'source-event' || input.scope === 'source-event';
    record(isSourceFact ? 'source:' + input.key : input.key, { kind: 'quantity', unit: input.type.unit, value: template.threshold });
  }
}
const quantityValue = (value: EvaluatedValue) => ((value as Extract<EvaluatedValue, { state: 'known' }>).value as Extract<Value, { kind: 'quantity' }>).value;
const emptyDeps: string[] = [];
const emptyReasons: string[] = [];
const emptyInputs: Record<string, Value | null> = Object.freeze({});
const emptyInstances: readonly EffectInstance[] = [];
const emptyContributions: Contribution[] = [];
const emptyExcluded = new Set<string>();
const skillLevelBonus = { namespace: 'builtin', id: 'attribute.skillTalentLevelBonus' } as const;
const skillLevelBonusKey = definitionKey(skillLevelBonus);
const defKeyCache = new WeakMap<DefinitionRef, string>();
const defPartKeyCache = new WeakMap<DefinitionRef, string>();
const originCache = new WeakMap<object, TraceOrigin>();
const effectOriginCache = new WeakMap<EffectDefinition, TraceOrigin>();
type ModifierPortEntry = {
  portId: string;
  portKey: string;
  neutralId: string;
  port: NonNullable<CompiledFormula['definition']['modifierPorts']>[string];
};
const portMapCache = new WeakMap<CompiledFormula, Map<string, ModifierPortEntry> | null>();
const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.hasOwn(record, key) ? record[key] : undefined;
const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined => Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);
const hasOwnKeys = (record: Record<string, unknown>): boolean => {
  for (const key in record) if (Object.hasOwn(record, key)) return true;
  return false;
};
const fastDefinitionKey = (reference: DefinitionRef): string => {
  let key = defKeyCache.get(reference);
  if (key === undefined) {
    key = definitionKey(reference);
    defKeyCache.set(reference, key);
  }
  return key;
};
const part = (value: string | null | undefined) => value == null ? '-' : `${value.length}:${value}`;
const fastDefinitionPartKey = (reference: DefinitionRef): string => {
  let cached = defPartKeyCache.get(reference);
  if (cached === undefined) {
    cached = part(fastDefinitionKey(reference));
    defPartKeyCache.set(reference, cached);
  }
  return cached;
};
const originOf = (definition: { identity: DefinitionRef; sources: string[] }, pointer = ''): TraceOrigin => {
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
const fastEffectOrigin = (effect: EffectDefinition): TraceOrigin => {
  let cached = effectOriginCache.get(effect);
  if (!cached) {
    cached = { definition: effect, pointer: '/effects' + calculationJsonPointer([fastDefinitionKey(effect.identity)]) };
    effectOriginCache.set(effect, cached);
  }
  return cached;
};
const getPortMap = (formula: CompiledFormula, reference: DefinitionRef): Map<string, ModifierPortEntry> | null => {
  let cached = portMapCache.get(formula);
  if (cached !== undefined) return cached;
  const ports = formula.definition.modifierPorts;
  if (!ports) {
    portMapCache.set(formula, null);
    return null;
  }
  const map = new Map<string, ModifierPortEntry>();
  const formulaKey = fastDefinitionKey(reference);
  for (const [portId, port] of Object.entries(ports)) {
    map.set(port.input, { portId, portKey: `${formulaKey}|${portId}`, neutralId: `${port.input}.neutral`, port });
  }
  portMapCache.set(formula, map);
  return map;
};
const subjectKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string) =>
  subject.kind === 'actor' ? `a:${part(subject.id)}:${part(key)}`
  : subject.kind === 'target' ? `g:${part(subject.id)}:${part(key)}`
  : subject.kind === 'team' ? `t:${part(key)}` : `e:${part(key)}`;
const stateFrameKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string, eventId: string, phase: CombatFrame['phase']) =>
  `${subjectKey(subject, key)}|${part(eventId)}|${phase}`;

/** All reads and memo entries belong to this invocation, including hypothetical candidate evaluations. */
class BoundEvaluator {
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
      if (target.kind === 'attribute') {
        const key = fastDefinitionKey(target.attribute);
        let list = this.instancesByAttr.get(key);
        if (!list) { list = []; this.instancesByAttr.set(key, list); }
        list.push(instance);
      } else {
        const key = `${fastDefinitionKey(target.formula)}|${target.port}`;
        let list = this.instancesByPort.get(key);
        if (!list) { list = []; this.instancesByPort.set(key, list); }
        list.push(instance);
      }
    }
  }
  silent(frame: ReadFrame): boolean {
    return Boolean(this.context.defaultResolution && (frame.instance !== null || frame.ignorePresets));
  }
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent = false): EvaluatedValue {
    if (silent) return this.session.emit(origin, key, emptyDeps, null, 'unknown', emptyReasons, 'read');
    return this.session.missing(origin, key, type, scope, '/context' + calculationJsonPointer([scope, key]));
  }
  actor(selector: CalculationActorSelector, frame: ReadFrame, origin: TraceOrigin): string | EvaluatedValue {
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
  explicitFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: ReadFrame): CalculationFact | undefined {
    const identity = subjectKey(subject, key);
    const override = frame.eventId === this.initialFrame.eventId ? this.overrides.get(identity) : undefined;
    if (override && override.provenance !== 'preset') return override;
    const recordFact = subjectFacts(this.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
    if (recordFact && recordFact.provenance !== 'preset') return recordFact;
    return undefined;
  }
  intervalStateFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: ReadFrame): CalculationFact | undefined {
    const identity = subjectKey(subject, key);
    const timeMs = this.events.get(frame.eventId)!.timeMs;
    const entries = this.intervals.get(identity) ?? [];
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
    const lookup = (ref: DefinitionRef) => this.data.formulas.get(fastDefinitionKey(ref))?.configuration.template;
    const merged = new Map<string, Value>();
    const conflicts = new Set<string>();
    const seenDefs = new Set<EffectDefinition>();
    for (const candidate of this.instances) {
      if (candidate.owner.id !== instance.owner.id) continue;
      if (fastDefinitionKey(candidate.definition.buff ?? candidate.definition.identity) !== buffKey) continue;
      if (seenDefs.has(candidate.definition)) continue;
      seenDefs.add(candidate.definition);
      collectConfirmedPredicateDefaults(candidate.definition.predicate, lookup, true, merged, conflicts);
    }
    for (const key of conflicts) merged.delete(key);
    this.confirmedPredicateCache.set(cacheKey, merged);
    return merged;
  }
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: ReadFrame): CalculationFact | undefined {
    const identity = subjectKey(subject, key);
    const override = frame.eventId === this.initialFrame.eventId ? this.overrides.get(identity) : undefined;
    if (override && override.provenance !== 'preset') return override;
    const recordFact = subjectFacts(this.events.get(frame.eventId)?.subjectFacts, subject)?.[key];
    if (recordFact && recordFact.provenance !== 'preset') return recordFact;
    const eventFrame = this.stateFrames.get(stateFrameKey(subject, key, frame.eventId, frame.phase));
    if (eventFrame && (!frame.ignorePresets || eventFrame.provenance !== 'preset')) return eventFrame;
    const resource = subject.kind === 'actor' ? this.events.get(frame.eventId)?.derivedStates?.[frame.phase][subject.id]?.[key] : undefined;
    if (resource && resource.provenance !== 'preset') return resource;
    const timeMs = this.events.get(frame.eventId)!.timeMs;
    const entries = this.intervals.get(identity) ?? [];
    let left = 0, right = entries.length;
    while (left < right) { const middle = (left + right) >>> 1; if (entries[middle].startMs <= timeMs) left = middle + 1; else right = middle; }
    const interval = entries[left - 1];
    const intervalFact = interval && timeMs < interval.endMs ? interval.facts[key] : undefined;
    if (intervalFact && (!frame.ignorePresets || intervalFact.provenance !== 'preset')) return intervalFact;
    const base = subject.kind === 'team' ? own(this.context.team.facts, key) : subject.kind === 'actor' ? own(this.actors.get(subject.id)!.facts, key) : own(this.targets.get(subject.id)!.facts, key);
    if (base && base.provenance !== 'preset') return base;
    if (frame.ignorePresets) return undefined;
    return override ?? recordFact ?? resource ?? base;
  }
  sourceTime(frame: ReadFrame, origin: TraceOrigin, phase: ReadFrame['phase']): ReadFrame | EvaluatedValue {
    const useDefaults = Boolean(this.context.defaultResolution);
    if (!frame.sourceEventId) {
      const interval = frame.instance?.buffInterval;
      if (interval) {
        const current = this.events.get(frame.eventId);
        const parent = interval.parentId ? this.events.get(interval.parentId) : undefined;
        if (parent && current) {
          const order = eventOrder(parent, current, useDefaults);
          if (order !== null && (order < 0 || order === 0 && !(frame.phase === 'before' && phase === 'after'))) {
            return { ...frame, eventId: parent.id, phase };
          }
        }
        return { ...frame, phase: phase === 'after' && frame.phase === 'before' ? 'before' : phase };
      }
      return this.missing(origin, 'sourceEventId', { kind: 'enum', values: [...this.events.keys()] }, 'source-event', this.silent(frame));
    }
    const source = this.events.get(frame.sourceEventId), current = this.events.get(frame.eventId);
    if (!source || !current) return this.session.invalid(origin, 'source-event', '/frame/sourceEventId', '来源事件引用已失效。', 'stale-reference');
    const order = eventOrder(source, current, useDefaults);
    if (order === null) return this.missing(origin, 'sourceEventOrder', boolean, 'source-event');
    if (order > 0 || order === 0 && frame.phase === 'before' && phase === 'after') return this.session.invalid(origin, 'source-event', '/frame/sourceEventId', '不得读取未来来源事件。', 'invalid-range');
    return { ...frame, eventId: source.id, phase };
  }
  time(at: CalculationReadTime, frame: ReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): ReadFrame | EvaluatedValue {
    if (at.kind === 'current') {
      if (frame.phase === 'before' && at.phase === 'after') return this.session.invalid(origin, 'phase', '/frame/phase', '当前阶段不得读取事件之后的属性。', 'invalid-range');
      return { ...frame, phase: at.phase === 'same' ? frame.phase : at.phase };
    }
    if (at.kind === 'source-event') return this.sourceTime(frame, origin, at.phase);
    const useDefaults = Boolean(this.context.defaultResolution);
    if (at.kind === 'source-event-or-manual') {
      if (frame.sourceEventId || frame.instance?.buffInterval) return this.sourceTime(frame, origin, at.phase);
      const instance = frame.instance;
      if (instance && !instance.source && instance.definition.windowFact) {
        const manual = this.scopedFact({ kind: 'actor', id: instance.owner.id }, instance.definition.windowFact, frame);
        if (manual && manual.provenance !== 'preset' && manual.provenance !== 'derived'
          && manual.value?.kind === 'boolean' && manual.value.value) return frame;
      }
      return this.missing(origin, 'sourceEventId', { kind: 'enum', values: [...this.events.keys()] }, 'source-event', this.silent(frame));
    }
    const slot = this.invocation.captures.find(candidate => candidate.id === at.slot), capture = own(frame.captures, at.slot);
    if (!slot || !slot.attributes.some(reference => definitionKey(reference) === definitionKey(attribute))) return this.session.invalid(origin, at.slot, '/invocation/captures', '属性未在捕获槽中声明。', 'missing-dependency');
    const assumeVirtualCapture = (eventId: string, phase: CombatFrame['phase']): ReadFrame => {
      this.session.assume({ category: 'hit-premise', subject: 'capture:' + at.slot, key: at.slot, value: { kind: 'enum', value: eventId }, label: '按本击时刻面板即时锁面板' });
      return { ...frame, eventId, phase };
    };
    if (!capture) {
      if (!useDefaults) return this.missing(origin, at.slot, { kind: 'enum', values: [...this.events.keys()] }, 'capture');
      return assumeVirtualCapture(frame.eventId, 'before');
    }
    const event = this.events.get(capture.eventId), current = this.events.get(frame.eventId)!;
    if (capture.virtual) {
      if (!event) return this.session.invalid(origin, at.slot, '/frame/captures', '捕获事件引用已失效。', 'stale-reference');
      const order = eventOrder(event, current, true);
      if (order === null || order > 0 || order === 0 && capture.phase === 'after' && frame.phase === 'before') {
        return this.session.invalid(origin, at.slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
      }
      return assumeVirtualCapture(event.id, capture.phase);
    }
    if (!event || event.actorId !== actorId || event.skillId !== slot.sourceSkillId || !slot.allowedPhases.includes(capture.phase)) return this.session.invalid(origin, at.slot, '/frame/captures', '捕获事件、施放者、技能或阶段不符合声明。', 'stale-reference');
    const order = eventOrder(event, current, useDefaults);
    if (order === null) return this.missing(origin, 'captureOrder.' + at.slot, boolean, 'capture');
    if (order > 0 || order === 0 && capture.phase === 'after' && frame.phase === 'before') return this.session.invalid(origin, at.slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
    return { ...frame, eventId: event.id, phase: capture.phase };
  }
  binding(binding: CalculationBinding, frame: ReadFrame, origin: TraceOrigin, depth: number, bounds?: { min?: number; max?: number }): EvaluatedValue {
    const exhausted = this.session.enter(origin, binding.kind, depth);
    if (exhausted) return exhausted;
    const useDefaults = Boolean(this.context.defaultResolution);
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
      let count = 0;
      let unknownElement: string | undefined;
      const collectSources = !this.session.fast;
      const sources = collectSources ? new Set<string>(relative ? owner?.sourceRefs : []) : undefined;
      const distinct = new Set<string>();
      for (const actor of this.context.actors) {
        if (binding.excludeOwner && actor.id === frame.ownerId) continue;
        if (binding.kind==='team-region') {
          if (actor.identity?.region === undefined) return this.missing(origin,actor.id+'.region',{kind:'enum',values:[binding.region,'other']},'team-composition', silentMissing);
          if (sources) actor.identity.sourceRefs.forEach(source=>sources.add(source));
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
      const pointer = () => '/context/actors/' + this.context.actors.findIndex(actor => actor.id === actorId) + '/talents';
      if (!talent || !parameter) return this.session.invalid(origin, binding.parameterId, pointer(), '队员缺少绑定的技能参数：' + binding.skillId + '.' + binding.parameterId, 'missing-dependency');
      if (parameter.type && !valueTypeAssignable(parameter.type, binding.type)) return this.session.invalid(origin, binding.parameterId, pointer(), '队员参数与绑定的类型或单位不匹配。', 'unit-mismatch');
      let rank: Pick<typeof talent, 'level' | 'upperLevel'> = talent;
      if (talent.category === 'skill' && this.instancesByAttr.has(skillLevelBonusKey)) {
        const bonus = this.attribute(skillLevelBonus, actorId, frame, depth + 1);
        if (bonus.state !== 'known') return bonus;
        if (bonus.value.kind !== 'quantity' || !Number.isInteger(bonus.value.value)) {
          return this.session.invalid(origin, binding.parameterId, pointer(), '临时天赋加级必须为整数。', 'invalid-range');
        }
        const offset = bonus.value.value;
        if (offset) rank = { level: talent.level + offset, upperLevel: talent.upperLevel === undefined ? undefined : talent.upperLevel + offset };
      }
      const value = talentCurveValue(parameter.values, rank, (a, b) => a?.kind === b?.kind && a?.value === b?.value);
      if (value === undefined && rank.upperLevel) return this.missing(origin, binding.skillId + '.teamTalentLevel', binding.type, actorId, silentMissing);
      if (value == null || !parameter?.type) return this.missing(origin, binding.skillId + '.' + binding.parameterId, binding.type, actorId, silentMissing);
      return this.readFact(origin, binding.parameterId, binding.type, actorId, { value, provenance: 'derived', sourceRefs: talent.sourceRefs }, silentMissing);
    }
    if (binding.kind === 'fact') {
      const interval = frame.instance?.buffInterval;
      const intervalValue = interval?.facts ? own(interval.facts, binding.key) : undefined;
      const intervalFact: CalculationFact | undefined = intervalValue !== undefined
        ? { value: intervalValue, provenance: 'explicit', sourceRefs: [] }
        : undefined;
      const allowBuffFallback = useDefaults && !frame.ignorePresets && frame.instance !== null && frame.evaluatingStage === 'value';
      const allowHitFallback = useDefaults && !frame.ignorePresets && frame.instance === null && binding.key !== 'critMode' && binding.key !== 'reactionMode';
      const nonPreset = (f: CalculationFact | undefined) => frame.ignorePresets && f?.provenance === 'preset' ? undefined : f;
      const fallbackFact = (subject: string, isHit: boolean): CalculationFact => {
        const value = safeFactFallback(binding.key, binding.type, bounds);
        this.session.assume({
          category: isHit ? 'hit-premise' : 'buff-fallback', subject, key: binding.key, value,
          label: isHit ? '主命中缺参数按安全下限计算' : '已激活增益缺参数按安全下限计算',
        });
        return { value, provenance: 'preset', sourceRefs: [] };
      };
      if (interval && (binding.at === 'source-event' || binding.scope === 'source-event')) {
        if (intervalFact) return this.readFact(origin, binding.key, binding.type, 'source-event', intervalFact, silentMissing);
        if (frame.evaluatingStage === 'predicate') {
          const sourceDefault = frame.confirmedPredicateDefaults?.get('source:' + binding.key);
          if (sourceDefault) {
            return this.readFact(origin, binding.key, binding.type, 'source-event', { value: sourceDefault, provenance: 'preset', sourceRefs: [] }, silentMissing);
          }
        }
      }
      if (binding.at === 'hit') {
        const { eventId, phase, facts, actorFacts } = this.initialFrame;
        frame = { ...frame, eventId, phase, facts, actorFacts };
      } else if (binding.at === 'source-event') {
        const source = this.sourceTime(frame, origin, 'before');
        if ('state' in source) return source;
        frame = { ...source, facts: {}, actorFacts: {} };
      }
      if (binding.scope === 'source-event') {
        const source = this.sourceTime(frame, origin, frame.phase);
        if ('state' in source) return source;
        let sourceFact = nonPreset(own(this.events.get(source.eventId)!.facts, binding.key));
        if (allowBuffFallback && (!sourceFact || sourceFact.value === null && sourceFact.provenance !== 'explicit' && sourceFact.provenance !== 'recorded')) {
          sourceFact = fallbackFact('event:' + source.eventId, false);
        } else if (allowHitFallback && sourceFact === undefined) {
          sourceFact = fallbackFact('event:' + source.eventId, true);
        }
        return this.readFact(origin, binding.key, binding.type, 'source-event', sourceFact, silentMissing);
      }
      const event = this.events.get(frame.eventId)!;
      const scope = binding.scope === 'owner' ? frame.ownerId : binding.scope === 'recipient' ? frame.recipientId
        : binding.scope === 'contributor' ? frame.contributorId : binding.scope === 'event-actor' ? event.actorId : binding.scope;
      const subject: CombatContext['factIntervals'][number]['subject'] | undefined = binding.scope === 'query'
        ? undefined
        : binding.scope === 'target' ? { kind: 'target', id: frame.targetId }
          : binding.scope === 'team' ? { kind: 'team' }
            : scope ? { kind: 'actor', id: scope } : undefined;
      const explicitOverride = binding.scope === 'query'
        ? (() => {
          const hitFact = own(frame.facts, binding.key) ?? own(event.facts, binding.key);
          return hitFact && hitFact.provenance !== 'preset' && hitFact.provenance !== 'derived' ? hitFact : undefined;
        })()
        : subject ? this.explicitFact(subject, binding.key, frame) : undefined;
      let fact: CalculationFact | undefined;
      if (interval && (explicitOverride || intervalFact)) {
        fact = explicitOverride ?? intervalFact;
      } else if (interval && frame.instance && binding.key === frame.instance.definition.windowFact && binding.type.kind === 'boolean') {
        fact = (subject ? this.intervalStateFact(subject, binding.key, frame) : undefined)
          ?? { value: { kind: 'boolean', value: true }, provenance: 'preset', sourceRefs: [] };
      } else if (interval && frame.evaluatingStage === 'predicate' && frame.confirmedPredicateDefaults?.has(binding.key)) {
        fact = (subject ? this.intervalStateFact(subject, binding.key, frame) : undefined)
          ?? { value: frame.confirmedPredicateDefaults.get(binding.key)!, provenance: 'preset', sourceRefs: [] };
      } else {
        fact = binding.scope === 'query' ? nonPreset(own(frame.facts, binding.key)) ?? nonPreset(own(event.facts, binding.key))
          : subject ? this.scopedFact(subject, binding.key, frame) : undefined;
      }
      if (binding.at === 'last-observation' && scope && scope !== 'query' && scope !== 'target' && scope !== 'team') {
        const actorSubject = { kind: 'actor', id: scope } as const;
        const current = nonPreset(frame.eventId === this.initialFrame.eventId ? this.overrides.get(subjectKey(actorSubject, binding.key)) : undefined);
        let latest: typeof event | undefined;
        let last: CalculationFact | undefined;
        for (const recorded of this.events.values()) {
          if (useDefaults ? (eventOrder(recorded, event, true) ?? 0) > 0 : recorded.timeMs > event.timeMs || recorded.timeMs === event.timeMs && recorded.order > event.order) continue;
          const observed = nonPreset(subjectFacts(recorded.subjectFacts, actorSubject)?.[binding.key]);
          if (observed && (!latest || (eventOrder(latest, recorded, useDefaults) ?? 0) < 0)) { latest = recorded; last = observed; }
        }
        fact = current ?? last ?? fact;
      }
      const counter = frame.instance?.definition.counter;
      let counterMissing = false;
      if (binding.scope === 'owner' && frame.instance && counter && (counter.fact === binding.key || counter.overflowFact === binding.key)) {
        const ownerSubject = { kind: 'actor', id: frame.ownerId } as const;
        const intervalPoints = interval?.facts && Object.hasOwn(interval.facts, counter.fact)
          ? { value: interval.facts[counter.fact], provenance: 'explicit' as const, sourceRefs: [] }
          : undefined;
        const points = (interval ? (this.explicitFact(ownerSubject, counter.fact, frame) ?? intervalPoints) : undefined)
          ?? this.scopedFact(ownerSubject, counter.fact, frame);
        const computed = teamHealthCounter(frame.instance, this.events.values(), event, frame.phase, binding.key, points, fact, useDefaults);
        fact = computed ?? undefined;
        if (computed === null) counterMissing = true;
      }
      if (!fact && frame.optionalActivation && frame.instance && scope && !counter && binding.at !== 'source-event') {
        const effect = frame.instance.definition;
        const stack = frame.optionalActivation === 'permanent' && binding.type.kind === 'quantity'
          ? stackChoice(effect.value, ref => this.data.formulas.get(fastDefinitionKey(ref))?.configuration.template, frame.recipientId)
          : undefined;
        if (frame.optionalActivation === 'predicate' || binding.type.kind === 'boolean' || stack?.key === binding.key) {
          let value = inactiveBuffControl(binding.key, binding.type);
          if (!value && binding.type.kind === 'enum' && frame.optionalActivation === 'predicate') {
            const lookup = (ref: DefinitionRef) => this.data.formulas.get(fastDefinitionKey(ref))?.configuration.template;
            const required = selectionFacts(effect.predicate, lookup, true, frame.recipientId).find(setting => setting.key === binding.key);
            const off = required && binding.type.values.find(option => option !== required.value.value);
            if (off !== undefined) value = { kind: 'enum', value: off };
          }
          if (value) fact = { value, provenance: 'preset', sourceRefs: [] };
        }
      }
      const assumeSubject = binding.scope === 'query' ? 'event:' + frame.eventId
        : binding.scope === 'team' ? 'team' : binding.scope === 'target' ? 'target:' + frame.targetId
          : scope ? 'actor:' + scope : frame.instance ? 'effect:' + frame.instance.id : 'event:' + frame.eventId;
      if (allowBuffFallback && (fact === undefined || counterMissing || fact.value === null && fact.provenance !== 'explicit' && fact.provenance !== 'recorded')) {
        fact = fallbackFact(assumeSubject, false);
      } else if (allowHitFallback && fact === undefined) {
        fact = fallbackFact(assumeSubject, true);
      }
      return this.readFact(origin, binding.key, binding.type, scope ?? 'contributor', fact, silentMissing);
    }
    const actorId = binding.kind === 'enemy' ? frame.targetId : this.actor(binding.actor, frame, origin);
    if (typeof actorId !== 'string') return actorId;
    const at = this.time(binding.at, frame, origin, binding.key, actorId);
    if ('state' in at) return at;
    let excluded = frame.excluded;
    if (binding.kind === 'attribute' && (binding.excludeCurrentEffect || binding.excludeExtraAttack || binding.excludeOwnerBuffs)) {
      const selected = new Set(frame.excluded);
      const ownerBuffs = binding.excludeOwnerBuffs ? new Set(binding.excludeOwnerBuffs.map(fastDefinitionKey)) : undefined;
      for (const instance of this.instances) {
        const sameEffect = instance.owner.id === frame.instance?.owner.id && instance.definition === frame.instance.definition;
        const ownBuff = ownerBuffs !== undefined && instance.owner.id === actorId && ownerBuffs.has(fastDefinitionKey(instance.definition.buff ?? instance.definition.identity));
        if (ownBuff || binding.excludeCurrentEffect && sameEffect || binding.excludeExtraAttack && instance.definition.extraAttack) selected.add(instance.id);
      }
      excluded = selected;
    }
    const nextFrame = at === frame && excluded === frame.excluded ? frame : { ...at, excluded };
    const value = this.attribute(binding.key, actorId, nextFrame, depth + 1, binding.kind === 'attribute' && binding.excludeNonConvertible);
    if (binding.at.kind !== 'capture') return value;
    if (this.session.fast && value.state === 'known' && !this.session.budgetValue) return value;
    return this.session.emit(origin, binding.at.slot, this.session.fast ? emptyDeps : [value.traceId], value.state === 'known' ? value.value : null,
      value.state, value.state === 'known' ? emptyReasons : value.reasons, 'capture', { eventId: at.eventId, phase: at.phase, actorId, captureSlot: binding.at.slot });
  }
  formula(reference: DefinitionRef, bindings: Record<string, CalculationBinding>, output: string, frame: ReadFrame, depth: number, ports: boolean): FormulaEvaluation {
    const formula = this.data.formulas.get(fastDefinitionKey(reference))!, origin = formula;
    const portMap = ports ? getPortMap(formula, reference) : null;
    return interpretFormula(this.program, reference, emptyInputs, { outputs: [output] }, { session: this.session, depth, resolveInput: (key, spec, inputDepth) => {
      const portInfo = portMap?.get(key);
      if (portInfo) {
        if (portInfo.port.scope === 'contributor' && frame.contributorId === null) {
          return this.missing(origin, 'contributor', { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame));
        }
        const portFrame = portInfo.port.scope === 'contributor' ? { ...frame, recipientId: frame.contributorId! } : frame;
        const contributions = this.contributions(portFrame, origin, inputDepth + 1, this.instancesByPort.get(portInfo.portKey) ?? emptyInstances);
        return this.combine(origin, key, this.session.known(origin, portInfo.neutralId, portInfo.port.neutral), contributions, portInfo.port.combine, spec.type);
      }
      const binding = own(bindings, key);
      return binding ? this.binding(binding, frame, origin, inputDepth + 1, spec) : undefined;
    } });
  }
  attribute(reference: DefinitionRef, actorId: string, frame: ReadFrame, depth: number, excludeNonConvertible = false): EvaluatedValue {
    const refKey = fastDefinitionKey(reference);
    const definition = this.data.attributes.get(refKey)!, origin = originOf(definition);
    const excludedKey = frame.excluded.size === 0 ? ''
      : frame.excluded.size === 1 ? part(frame.excluded.values().next().value)
      : [...frame.excluded].sort().map(part).join(',');
    const key = `${fastDefinitionPartKey(reference)}|${part(actorId)}|${part(frame.ownerId)}|${part(frame.recipientId)}|${part(frame.contributorId)}|${part(frame.targetId)}|${part(frame.eventId)}|${frame.phase}|${part(frame.sourceEventId)}|${part(frame.instance?.id)}|${excludeNonConvertible ? 1 : 0}|${frame.ignorePresets ? 1 : 0}|${excludedKey}`;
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
    const contributions = this.contributions(contribFrame, origin, depth + 1, this.instancesByAttr.get(refKey) ?? emptyInstances, excludeNonConvertible);
    let value: EvaluatedValue;
    if (definition.combine === 'replace' && contributions.length) {
      value = this.combineReplace(origin, definition.identity.id, contributions, definition.type);
    } else {
      let base: EvaluatedValue;
      if (definition.base.kind === 'input') {
        const subject = definition.scope === 'target' ? this.targets.get(frame.targetId)! : definition.scope === 'team' ? this.context.team : this.actors.get(actorId)!;
        base = this.readFact(origin, definition.base.key, definition.type, definition.scope === 'team' ? 'team' : actorId,
          definition.scope === 'hit' ? own(frame.facts, definition.base.key) : own(subject.inputs, definition.base.key), silentMissing);
      } else {
        const baseFrame: ReadFrame = definition.scope === 'target' || definition.scope === 'team' || (frame.ownerId === actorId && frame.recipientId === actorId)
          ? frame.evaluatingStage || frame.optionalActivation ? { ...frame, evaluatingStage: undefined, optionalActivation: undefined } : frame
          : { ...frame, ownerId: actorId, recipientId: actorId, evaluatingStage: undefined, optionalActivation: undefined };
        base = this.binding(definition.base, baseFrame, origin, depth + 1);
      }
      value = this.combine(origin, definition.identity.id, base, contributions, definition.combine, definition.type);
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
  hasRecordedActivation(effect: EffectDefinition, ownerId: string, frame: ReadFrame): boolean {
    const fields = bindingFactFields(effect.predicate, ownerId, frame.recipientId, frame.contributorId ?? undefined);
    return fields.some(({ key, type, subject }) => {
      if (!subject || type.kind !== 'enum' && !inactiveBuffControl(key, type)) return false;
      const fact = subject.kind === 'event' ? own(frame.facts, key) ?? own(this.events.get(frame.eventId)!.facts, key)
        : this.scopedFact(subject, key, frame);
      return fact !== undefined && fact.provenance !== 'preset' && fact.value?.value !== false
        && fact.value?.value !== 0 && fact.value?.value !== 'none';
    });
  }
  contributions(frame: ReadFrame, origin: TraceOrigin, depth: number, candidates: readonly EffectInstance[], excludeNonConvertible = false): Contribution[] {
    if (!candidates.length) return emptyContributions;
    let groups: Map<string, Contribution[]> | undefined;
    const fast = this.session.fast;
    const useDefaults = Boolean(this.context.defaultResolution);
    const event = this.events.get(frame.eventId)!;
    const hasApps = frame.applications.length > 0;
    let overriddenPermanent: Map<string, Set<EffectDefinition>> | undefined;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const ci = candidate.buffInterval;
      if (!ci || ci.disabled) continue;
      if (frame.excluded.has(candidate.id) || event.timeMs < ci.startMs || event.timeMs >= ci.endMs) continue;
      if (ci.recipientId && frame.recipientId !== ci.recipientId) continue;
      if (this.effectRevisions.get(candidate.id)?.disabled) continue;
      if (hasApps && frame.applications.find(app => app.instanceId === candidate.id)?.active === false) continue;
      let defs = overriddenPermanent?.get(candidate.owner.id);
      if (!defs) {
        defs = new Set();
        (overriddenPermanent ??= new Map()).set(candidate.owner.id, defs);
      }
      defs.add(candidate.definition);
    }
    for (let i = 0; i < candidates.length; i++) {
      const instance = candidates[i];
      const exhausted = this.session.enter(origin, 'effect-selection', depth);
      if (exhausted) return [{ instance, value: exhausted }];
      if (frame.excluded.has(instance.id) || (excludeNonConvertible && instance.definition.nonConvertible)) continue;
      const interval = instance.buffInterval;
      if (interval?.disabled) continue;
      if (!instance.source && !interval && overriddenPermanent?.get(instance.owner.id)?.has(instance.definition)) continue;
      const revision = this.effectRevisions.get(instance.id);
      if (revision?.disabled) continue;
      const effect = instance.definition, recipient = effect.recipient;
      if (interval?.recipientId && frame.recipientId !== interval.recipientId) continue;
      const recipientActor = recipient.role === 'fact-actor'
        ? (interval?.recipientId ?? firstOwn(instance.owner.actorFacts, frame.actorFacts, recipient.input))
        : undefined;
      const recipientMatches = effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, this.actors.get(frame.recipientId)?.identity, recipientActor);
      const hit = hitMatches(effect.appliesTo, frame.hit);
      const handoff = isFieldHandoff(effect);
      if (handoff && instance.source && !instance.source.confirmedBuff && instance.source.actorId !== frame.recipientId) continue;
      const window = !interval && effect.windowFact ? this.scopedFact({ kind: 'actor', id: handoff ? frame.recipientId : instance.owner.id }, effect.windowFact, frame) : undefined;
      const observed = window && window.provenance !== 'preset' ? window : undefined;
      if (!interval && effect.windowFact && (instance.source ? observed !== undefined : !observed)) continue;
      const uncertainExpiry = stackExpiryUncertain(instance, event.timeMs);
      const application = hasApps ? frame.applications.find(candidate => candidate.instanceId === instance.id) : undefined;
      if (useDefaults && effect.application === 'explicit' && !application && !interval) {
        if (!fast && hit !== false && recipientMatches !== false) this.readFact(fastEffectOrigin(effect), instance.id, boolean,
          'effect-applicability', { value: { kind: 'boolean', value: false }, provenance: 'preset', sourceRefs: [] });
        continue;
      }
      const active = interval ? instanceActive(instance, event, frame.phase, useDefaults)
        : observed ? observed.value?.kind === 'boolean' ? observed.value.value : null
        : uncertainExpiry && typeof application?.active === 'boolean' ? application.active : instanceActive(instance, event, frame.phase, useDefaults);
      if (recipientMatches === false || hit === false || active === false || application?.active === false) continue;
      const charges = effect.charges ? hasRecipientCharges(instance, this.events.values(), event, frame.recipientId, useDefaults) : true;
      if (charges === false) continue;
      const optionalActivation = Boolean(useDefaults && !application && !instance.source?.confirmedBuff && !interval && !revision && !observed
        && !this.hasRecordedActivation(effect, instance.owner.id, frame));
      const effectFrame: ReadFrame = {
        ...frame,
        optionalActivation: optionalActivation ? 'predicate' : undefined,
        evaluatingStage: 'predicate',
        ownerId: instance.owner.id,
        sourceEventId: instance.source?.id ?? null,
        instance,
        confirmedPredicateDefaults: interval && effect.predicate ? this.confirmedPredicateDefaults(instance) : undefined,
        actorFacts: hasOwnKeys(instance.owner.actorFacts) ? { ...frame.actorFacts, ...instance.owner.actorFacts } : frame.actorFacts,
      };
      const effectOrigin = fastEffectOrigin(effect);
      const confirmedSource = (instance.source?.confirmedBuff
        || (interval && !(interval.facts && effect.predicate?.kind === 'fact' && Object.hasOwn(interval.facts, effect.predicate.key)))
        || observed && !instance.source) && effect.predicate?.kind === 'fact'
        && effect.predicate.at === 'source-event' && effect.predicate.type.kind === 'boolean';
      const switchedRecipient = handoff && instance.source && !instance.source.confirmedBuff;
      const predicate = effect.predicate && !confirmedSource && !switchedRecipient
        ? this.binding(effect.predicate, effectFrame, effectOrigin, depth + 1) : undefined;
      if (predicate?.state === 'known' && predicate.value.kind === 'boolean' && !predicate.value.value) continue;
      if (useDefaults && predicate?.state === 'unknown') {
        this.session.assume({ category: 'buff-fallback', subject: 'effect:' + instance.id, key: effect.identity.id, value: { kind: 'boolean', value: false }, label: '条件未明确，默认未激活' });
        continue;
      }
      let value: EvaluatedValue;
      if (predicate && predicate.state !== 'known') value = predicate;
      else if (charges === null || recipientMatches === null || hit === null || active === null || application?.active === null || effect.application === 'explicit' && !interval && application?.active !== true) {
        const key = uncertainExpiry ? (effect.buff ?? effect.identity).id + '.stackRefresh' : effect.identity.id;
        if (useDefaults) {
          this.session.assume({ category: 'buff-fallback', subject: 'effect:' + instance.id, key, value: { kind: 'boolean', value: false }, label: '增益适用条件未明确，默认未激活' });
          continue;
        }
        value = this.missing(effectOrigin, uncertainExpiry ? key : instance.id, boolean, 'effect-applicability');
      } else if (revision?.value) {
        const type = effect.target.kind === 'attribute' ? this.data.attributes.get(fastDefinitionKey(effect.target.attribute))!.type
          : this.data.formulas.get(fastDefinitionKey(effect.target.formula))!.definition.modifierPorts![effect.target.port].type;
        value = this.session.known(effectOrigin, 'revision', revision.value, emptyDeps, type);
      } else value = this.binding(effect.value, { ...effectFrame,
        optionalActivation: optionalActivation && effect.trigger.kind === 'permanent' ? 'permanent' : undefined,
        evaluatingStage: 'value',
        confirmedPredicateDefaults: undefined,
      }, effectOrigin, depth + 1);
      if (useDefaults && value.state === 'unknown') {
        this.session.assume({ category: 'buff-fallback', subject: 'effect:' + instance.id, key: effect.identity.id, value: null, label: '辅助增益条件未知，已按中性值跳过' });
        continue;
      }
      if (!(fast && value.state === 'known' && !this.session.budgetValue)) {
        value = this.session.emit(effectOrigin, effect.identity.id, fast ? emptyDeps : [value.traceId, ...predicate ? [predicate.traceId] : []],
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
    if (groups.size === 1) return this.stack(groups.values().next().value!, origin);
    const stacked: Contribution[] = [];
    for (const group of groups.values()) {
      const items = this.stack(group, origin);
      for (let i = 0; i < items.length; i++) stacked.push(items[i]);
    }
    return stacked;
  }
  stack(group: Contribution[], origin: TraceOrigin): Contribution[] {
    const { stacking } = group[0].instance.definition;
    const useDefaults = Boolean(this.context.defaultResolution);
    if (group.length > stacking.maxStacks && stacking.retain === 'unverified') {
      const [first, ...rest] = group;
      const value = first.value.state === 'known' ? first.value.value : undefined;
      if (stacking.maxStacks === 1 && value?.kind === 'quantity' && rest.every(({ value: read }) =>
        read.state === 'known' && read.value.kind === 'quantity' && read.value.unit === value.unit && read.value.value === value.value)) return [first];
      if (!useDefaults) return [{ instance: first.instance, value: this.missing(origin, stacking.group, boolean, 'stacking-order') }];
      group = [...group].sort(compareContribution).slice(0, stacking.maxStacks);
      this.session.assume({ category: 'buff-fallback', subject: 'stacking:' + stacking.group, key: stacking.group, value: { kind: 'enum', value: group[0].instance.id }, label: '叠层保留规则未核验，按确定顺序截取' });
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
      if (hasTie && !useDefaults) return [{ instance: group[0].instance, value: this.missing(origin, stacking.group, boolean, 'stacking-order') }];
      group = [...group].sort((a, b) => compare(a, b) ?? compareContribution(a, b)).slice(0, stacking.maxStacks);
      if (hasTie) this.session.assume({ category: 'buff-fallback', subject: 'stacking:' + stacking.group, key: stacking.group, value: { kind: 'enum', value: group[0].instance.id }, label: '叠层顺序并列，按确定顺序裁决' });
    }
    if (group.some(contribution => contribution.value.state !== 'known')) return group;
    if (stacking.policy === 'max') {
      const values = group.map(item => item.value).filter((value): value is Extract<EvaluatedValue, { state: 'known' }> => value.state === 'known');
      const largest = Math.max(...values.map(value => value.value.kind === 'quantity' ? value.value.value : NaN));
      return [{ instance: group[0].instance, value: this.session.known(origin, stacking.group, { ...(values[0].value as Extract<Value, { kind: 'quantity' }>), value: largest }, this.session.fast ? emptyDeps : values.map(value => value.traceId)) }];
    }
    return group;
  }
  combineReplace(origin: TraceOrigin, id: string, contributions: Contribution[], type: ValueType): EvaluatedValue {
    let priority = -Infinity;
    const tied: Contribution[] = [];
    for (const item of contributions) {
      const p = item.instance.definition.priority;
      if (p > priority) { priority = p; tied.length = 0; tied.push(item); }
      else if (p === priority) tied.push(item);
    }
    if (tied.length > 1) {
      if (!this.context.defaultResolution) return this.missing(origin, id, type, 'replacement-priority');
      tied.sort(compareContribution);
      this.session.assume({ category: 'buff-fallback', subject: 'replacement:' + id, key: id, value: { kind: 'enum', value: tied[0].instance.id }, label: '同优先级替换冲突，按确定顺序选出唯一项' });
    }
    return tied[0].value;
  }
  combine(origin: TraceOrigin, id: string, baseInput: EvaluatedValue | (() => EvaluatedValue), contributions: Contribution[], policy: AttributeDefinition['combine'], type: ValueType): EvaluatedValue {
    if (!contributions.length) {
      const base = typeof baseInput === 'function' ? baseInput() : baseInput;
      return base.state === 'known' ? base : this.session.inherit(origin, id, [base])!;
    }
    if (policy === 'replace') return this.combineReplace(origin, id, contributions, type);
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
    if (hasNonKnown) return this.session.inherit(origin, id, [base, ...contributions.map(c => c.value)])!;
    if (!allKnownQuantity) return this.session.invalid(origin, id, origin.pointer, '数值合并要求数量。', 'unit-mismatch');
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
        if (!this.context.defaultResolution) {
          const deps = this.session.fast ? emptyDeps : [base.traceId, ...contributions.map(c => c.value.traceId)];
          const reason = this.session.report('unreviewed-mechanism', origin.pointer, '此项有效增益由多位队员提供，其叠加规则尚未核验。', id);
          return this.session.emit(origin, id, deps, null, 'unknown', [reason]);
        }
        this.session.assume({ category: 'buff-fallback', subject: 'attribute:' + id, key: id, value: null, label: '多位队员提供未核验叠加增益，已按默认策略合并' });
      }
    }
    let value = baseVal.value;
    if (policy === 'sum') for (const c of contributions) value += quantityValue(c.value);
    else if (sharedAdditiveGroup) { let extra = 0; for (const c of contributions) extra += quantityValue(c.value) - 1; value *= 1 + extra; }
    else if (policy === 'product') for (const c of contributions) value *= quantityValue(c.value);
    else for (const c of contributions) { const v = quantityValue(c.value); if (v > value) value = v; }
    const deps = this.session.fast ? emptyDeps : [base.traceId, ...contributions.map(c => c.value.traceId)];
    return this.session.known(origin, id, { kind: 'quantity', unit: baseVal.unit, value }, deps, type);
  }
}

function applyLimits(session: CalculationSession, limits?: FormulaEvaluationOptions['limits']): boolean {
  for (const name of ['visits', 'depth', 'trace'] as const) {
    const requested = limits?.[name];
    if (requested !== undefined) {
      if (!Number.isSafeInteger(requested) || requested < (name === 'trace' ? 2 : 1) || requested > session.limits[name]) return false;
      session.limits[name] = requested;
    }
  }
  return true;
}

function frameRefsValid(context: CombatContext, frame: CombatFrame): boolean {
  const actors = new Set(context.actors.map(actor => actor.id)), events = new Set(context.events.map(event => event.id));
  return [frame.ownerId, frame.recipientId, ...frame.contributorId ? [frame.contributorId] : []].every(id => actors.has(id))
    && context.targets.some(target => target.id === frame.targetId) && events.has(frame.eventId)
    && (frame.sourceEventId === null || events.has(frame.sourceEventId))
    && Object.values(frame.actorFacts).every(id => id === null || actors.has(id));
}

function hasMultipleOnField(evaluator: BoundEvaluator, context: CombatContext, frame: ReadFrame): boolean {
  return context.actors.filter(actor => {
    const value = evaluator.scopedFact({ kind: 'actor', id: actor.id }, 'onField', frame)?.value;
    return value?.kind === 'boolean' && value.value;
  }).length > 1;
}

function validateRuntimeFrame(evaluator: BoundEvaluator, frame: CombatFrame): string | null {
  if (frame.factOverrides.some(override => override.subject.kind !== 'team' && !(override.subject.kind === 'actor' ? evaluator.actors : evaluator.targets).has(override.subject.id))) return '状态覆盖引用已失效。';
  if (evaluator.context.effectRevisions?.some(revision => !evaluator.instances.some(instance => instance.id === revision.instanceId))) return '效果修订引用已失效。';
  for (const application of frame.applications) {
    const modifiers = evaluator.instances.filter(instance => instance.id === application.instanceId);
    if (!modifiers.length) return '效果适用事实引用已失效。';
    const event = evaluator.events.get(frame.eventId)!;
    const applicable = modifiers.some(instance => {
      const { definition: effect, source } = instance, { recipient } = effect;
      const recipientActor = recipient.role === 'fact-actor'
        ? (instance.buffInterval?.recipientId ?? firstOwn(instance.owner.actorFacts, frame.actorFacts, recipient.input))
        : undefined;
      return (effect.application !== 'always' || stackExpiryUncertain(instance, event.timeMs))
        && hitMatches(effect.appliesTo, frame.hit) !== false
        && (!instance.buffInterval?.recipientId || frame.recipientId === instance.buffInterval.recipientId)
        && effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, evaluator.actors.get(frame.recipientId)?.identity, recipientActor) !== false
        && (!source || eventOrder(source, event, Boolean(evaluator.context.defaultResolution)) !== null) && instanceActive(instance, event, frame.phase, Boolean(evaluator.context.defaultResolution)) !== false;
    });
    if (!applicable) return '效果适用事实的对象、命中类型、顺序或时效不符合声明。';
  }
  return null;
}

export function evaluateBoundFormula(program: CompiledCalculation, contextInput: unknown, invocationInput: unknown, frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> = {}): FormulaEvaluation {
  return interpretBoundFormula(program, contextInput, invocationInput, frameInput, options);
}

/** Panel reads use the same binding evaluator, without selecting a damage output or inventing a cast. */
export function evaluateCombatBindings(program: CompiledCalculation, contextInput: unknown, bindingsInput: Record<string, CalculationBinding>, frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> = {}): FormulaEvaluation {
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
  if (![current.ownerId, current.recipientId, ...current.contributorId ? [current.contributorId] : []].every(id => context.data.actors.some(actor => actor.id === id))
    || !context.data.events.some(event => event.id === current.eventId) || !context.data.targets.some(target => target.id === current.targetId)) return fail('属性读取引用已失效。');
  if (!factsHaveSources([...Object.values(current.facts), ...current.factOverrides.flatMap(override => Object.values(override.facts))], validation.sources)) return fail('属性读取事实缺少来源。');
  if (session.diagnostics.length) return fail('属性绑定依赖无效。');
  const evaluator = new BoundEvaluator(program, data, context.data, { formula: reference, bindings: {}, output: 'attributes', captures: [] }, session, current);
  const frameIssue = validateRuntimeFrame(evaluator, current);
  if (frameIssue) return fail(frameIssue);
  const origin = originOf({ identity: reference, sources: [] });
  return session.finish(Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key, evaluator.binding(binding, { ...current, excluded: new Set(), instance: null }, origin, 0)])));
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
    const details: CalculationDiagnostic[] = [];
    for (const [prefix, parsed] of [['context', parsedContext], ['frame', parsedFrame], ['invocation', parsedInvocation]] as const) {
      if (parsed && !parsed.success) for (const issue of parsed.error.issues) details.push({ code: 'invalid-range', severity: 'error', affectedOutputIds: [],
        jsonPointer: '/' + prefix + calculationJsonPointer(issue.path), message: issue.message });
    }
    return invalid('战斗上下文、请求或编译程序无效。', details);
  }
  const context = parsedContext.data, invocation = parsedInvocation.data, frame = parsedFrame.data;
  const contextValidation = prepared?.validation ?? validateContextDefinitions(data, context);
  if (contextValidation.diagnostics.length) return invalid('上下文依赖无效。', contextValidation.diagnostics);
  if (!applyLimits(session, options.limits)) return invalid('执行预算无效。');
  validateBoundFormula(data, invocation, (code, pointer, message) => session.report(code, pointer, message));
  for (const output of options.outputs ?? []) validateBoundFormula(data, { ...invocation, output }, (code, pointer, message) => session.report(code, pointer, message));
  for (const [key, binding] of Object.entries(options.readBindings ?? {})) validateBinding(data, binding, '/bindings' + calculationJsonPointer([key]), (code, pointer, message) => session.report(code, pointer, message));
  if (!data.features.includes('combat-binding-v1')) session.report('unsupported-feature', '/requiredFeatures', '计算闭包未声明上下文绑定能力。');
  if (frame.hit && !data.damageFamilies.includes(frame.hit.family)) session.report('missing-dependency', '/frame/hit/family', '读取帧引用了未声明的伤害族。');
  if (!frameRefsValid(context, frame)) return invalid('战斗读取帧引用已失效。');
  if (!factsHaveSources([...Object.values(frame.facts), ...frame.factOverrides.flatMap(override => Object.values(override.facts))], contextValidation.sources)) return invalid('读取帧事实缺少来源记录。');
  if (session.diagnostics.length) return invalid('公式绑定无效。');
  const evaluator = new BoundEvaluator(program, data, context, invocation, session, frame, options.attributeReader);
  const frameIssue = validateRuntimeFrame(evaluator, frame);
  if (frameIssue) return invalid(frameIssue);
  const initialReadFrame: ReadFrame = { ...frame, excluded: new Set(), instance: null };
  if (hasMultipleOnField(evaluator, context, initialReadFrame)) return invalid('状态区间与命中覆盖合并后有多位队员站场。');
  if (invocation.predicate) {
    const origin = originOf(data.formulas.get(definitionKey(invocation.formula))!.definition, '/invocation/predicate');
    const predicateFrame = context.defaultResolution ? { ...initialReadFrame, ignorePresets: true } : initialReadFrame;
    const active = evaluator.binding(invocation.predicate, predicateFrame, origin, 0);
    if (active.state === 'unknown' && context.defaultResolution) {
      session.assume({ category: 'hit-premise', subject: 'event', key: 'predicate', value: { kind: 'boolean', value: true }, label: '已选命中跳过未明前提门控' });
    } else if (active.state !== 'known') return session.finish({ [invocation.output]: active });
    else if (active.value.kind !== 'boolean') return invalid('输出条件必须为布尔值。');
    else if (!active.value.value) {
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
  evaluateFormula(): EvaluatedValue;
  evaluateAttribute(reference: DefinitionRef, actorId: string): EvaluatedValue;
}

/** Pre-validated, trace-free BoundEvaluator reusable across rapid actor.inputs mutations. */
export function prepareBoundEvaluator(
  program: CompiledCalculation,
  context: CombatContext,
  invocationInput: BoundFormula | null,
  frameInput: CombatFrame,
  options: Pick<FormulaEvaluationOptions, 'limits'> & { attributeReader?: BoundAttributeReader; checkAttributes?: readonly DefinitionRef[] } = {},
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
    if (!data.features.includes('combat-binding-v1')) return null;
    if (frame.hit && !data.damageFamilies.includes(frame.hit.family)) return null;
  }
  for (const attrRef of options.checkAttributes ?? []) {
    if (!data.attributes.has(fastDefinitionKey(attrRef))) return null;
  }
  if (!frameRefsValid(context, frame)) return null;
  if (!factsHaveSources([...Object.values(frame.facts), ...frame.factOverrides.flatMap(override => Object.values(override.facts))], contextValidation.sources)) return null;
  if (!valid || session.diagnostics.length) return null;

  const evaluator = new BoundEvaluator(program, data, context, invocation, session, frame, options.attributeReader);
  if (validateRuntimeFrame(evaluator, frame)) return null;
  const initialReadFrame: ReadFrame = { ...frame, excluded: emptyExcluded, instance: null };
  if (parsedInvocation && hasMultipleOnField(evaluator, context, initialReadFrame)) return null;

  const compiledFormula = parsedInvocation ? data.formulas.get(fastDefinitionKey(invocation.formula))! : undefined;
  const predicateOrigin = compiledFormula && invocation.predicate ? originOf(compiledFormula.definition, '/invocation/predicate') : undefined;
  const predicateFrame = context.defaultResolution ? { ...initialReadFrame, ignorePresets: true } : initialReadFrame;
  const outputType = compiledFormula?.definition.outputs[invocation.output].type;
  const excludedDamageValue: EvaluatedValue = { state: 'known', value: { kind: 'quantity', unit: 'damage', value: 0 }, traceId: '' };

  const reset = () => {
    session.reset();
    evaluator.memo.clear();
    evaluator.active.clear();
  };

  return {
    reset,
    evaluateFormula(): EvaluatedValue {
      if (!parsedInvocation || !outputType) {
        return session.invalid(undefined, 'formula', '/invocation', '未绑定可求值的伤害公式。', 'missing-dependency');
      }
      reset();
      if (invocation.predicate) {
        const active = evaluator.binding(invocation.predicate, predicateFrame, predicateOrigin!, 0);
        if (active.state === 'unknown' && context.defaultResolution) {
          session.assume({ category: 'hit-premise', subject: 'event', key: 'predicate', value: { kind: 'boolean', value: true }, label: '已选命中跳过未明前提门控' });
        } else if (active.state !== 'known') return active;
        else if (active.value.kind !== 'boolean') {
          return session.invalid(predicateOrigin, 'predicate', '/invocation/predicate', '输出条件必须为布尔值。');
        } else if (!active.value.value) {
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
