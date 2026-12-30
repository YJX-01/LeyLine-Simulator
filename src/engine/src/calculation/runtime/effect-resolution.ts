import {
  calculationJsonPointer,
  subjectFacts,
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
import type { CalculationSession, TraceOrigin } from '../core/interpret';
import {
  bindingFactFields,
  inactiveBuffControl,
  selectionFacts,
} from './condition-presets';
import {
  derivedTeamFactKeys,
  isUnconditionalPermanentEffect,
} from './effect-predicates';
import {
  effectRecipientMatches,
  eventOrder,
  hitMatches,
  instanceActive,
  isFieldHandoff,
  type RuntimeEffectInstance,
} from './effects';

type FormulaTemplateLookup = (ref: DefinitionRef) => CompiledFormula['configuration']['template'] | undefined;

const baselineOneFacts = new Set(['hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies']);
const inactiveEnumLabels = new Set(['none', '无效果', '未生效', '未触发']);

export const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(primary, key) ? primary[key] : own(secondary, key);

export const part = (value: string | null | undefined): string =>
  value == null ? '-' : `${value.length}:${value}`;

export const subjectKey = (subject: CombatContext['factIntervals'][number]['subject'], key: string): string =>
  subject.kind === 'actor' ? `a:${part(subject.id)}:${part(key)}`
    : subject.kind === 'target' ? `g:${part(subject.id)}:${part(key)}`
      : subject.kind === 'team' ? `t:${part(key)}` : `e:${part(key)}`;

// ---------------------------------------------------------------------------
// Fact lookup store & readers
// ---------------------------------------------------------------------------

export interface FactLookupStore {
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly intervals: ReadonlyMap<string, CombatContext['factIntervals']>;
  readonly overrides: ReadonlyMap<string, CalculationFact>;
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

export function safeFactFallback(key: string, type: ValueType, bounds?: { min?: number; max?: number }): Value {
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
}

export function collectConfirmedPredicateDefaults(
  binding: CalculationBinding | undefined,
  lookup: FormulaTemplateLookup,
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
    if (!isSourceFact && binding.key === 'onField') {
      if (binding.scope === 'recipient') {
        record('recipient:onField', { kind: 'boolean', value: active });
      }
      return;
    }
    record(isSourceFact ? 'source:' + binding.key : binding.key, { kind: 'boolean', value: active });
    return;
  }
  if (binding.kind !== 'formula') return;
  const template = lookup(binding.formula);
  if (!template) return;
  if (template.id === 'condition-group') {
    const terms = Object.values(binding.inputs);
    const required = active !== template.negate;
    // By De Morgan's law, only a 1-term group or a conjunction guarantees every term.
    if (
      terms.length === 1
      || (template.operator === 'all' && required)
      || (template.operator === 'any' && !required)
    ) {
      for (const term of terms) {
        collectConfirmedPredicateDefaults(term, lookup, required, target, conflicts);
      }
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
  if (template.id === 'quantity-condition' && template.threshold !== undefined && active) {
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact' || input.type.kind !== 'quantity') return;
    if (input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return;
    const isSourceFact = input.at === 'source-event' || input.scope === 'source-event';
    let value: number | undefined;
    if (template.relation === 'eq' || template.relation === 'lte') {
      value = template.threshold;
    } else if (template.relation === 'gte') {
      value = input.key === 'hpRatio' ? Math.max(template.threshold, 1) : template.threshold;
    } else if (template.relation === 'lt') {
      value = template.threshold > 0 ? template.threshold / 2 : template.threshold - 1;
    } else if (template.relation === 'gt') {
      value = input.key === 'hpRatio' && template.threshold < 1 ? 1 : template.threshold + 1;
    }
    if (value !== undefined) {
      record(isSourceFact ? 'source:' + input.key : input.key, { kind: 'quantity', unit: input.type.unit, value });
    }
  }
}

const sameDefaultValue = (a: Value | undefined, b: Value | undefined): boolean =>
  a !== undefined && b !== undefined && a.kind === b.kind && a.value === b.value
  && (a.kind !== 'quantity' || (b.kind === 'quantity' && a.unit === b.unit));

export const recipientBucketKey = (recipient: EffectDefinition['recipient']): string =>
  recipient.role === 'team' ? (recipient.excludeOwner ? 'team:excludeOwner' : 'team')
    : recipient.role === 'fact-actor' ? `fact-actor:${recipient.input}` : recipient.role;

function intersectConfirmedDefaults(
  effects: readonly EffectDefinition[],
  lookup: FormulaTemplateLookup,
  targetRecipient?: EffectDefinition['recipient'],
): ReadonlyMap<string, Value> {
  const bucket = targetRecipient ? recipientBucketKey(targetRecipient) : undefined;
  const scoped = bucket ? effects.filter(effect => recipientBucketKey(effect.recipient) === bucket) : effects;
  if (!scoped.length) return new Map();
  let common: Map<string, Value> | undefined;
  for (const effect of scoped) {
    const map = new Map<string, Value>();
    const conflicts = new Set<string>();
    collectConfirmedPredicateDefaults(effect.predicate, lookup, true, map, conflicts);
    for (const key of conflicts) map.delete(key);
    if (!common) {
      common = map;
    } else {
      for (const [key, value] of common) {
        if (!sameDefaultValue(map.get(key), value)) common.delete(key);
      }
    }
    if (!common.size) return common;
  }
  return common ?? new Map();
}

export function computeConfirmedPredicateDefaults(
  instances: readonly RuntimeEffectInstance[],
  instance: RuntimeEffectInstance,
  buffKey: string,
  lookup: FormulaTemplateLookup,
  keyOf: (ref: DefinitionRef) => string,
): ReadonlyMap<string, Value> {
  const seenDefs = new Set<EffectDefinition>();
  const effects: EffectDefinition[] = [];
  for (const candidate of instances) {
    if (candidate.owner.id !== instance.owner.id) continue;
    if (keyOf(candidate.definition.buff ?? candidate.definition.identity) !== buffKey) continue;
    if (seenDefs.has(candidate.definition)) continue;
    seenDefs.add(candidate.definition);
    effects.push(candidate.definition);
  }
  return intersectConfirmedDefaults(effects, lookup, instance.definition.recipient);
}

export function resolveConfirmedBuffPredicateDefaults(
  effects: readonly EffectDefinition[],
  buffKey: string,
  lookup: FormulaTemplateLookup,
  keyOf: (ref: DefinitionRef) => string,
  targetRecipient?: EffectDefinition['recipient'],
): ReadonlyMap<string, Value> {
  return intersectConfirmedDefaults(
    effects.filter(effect => keyOf(effect.buff ?? effect.identity) === buffKey),
    lookup,
    targetRecipient,
  );
}

function resolveOptionalActivationFallback(
  effect: EffectDefinition,
  key: string,
  type: ValueType,
  recipientId: string,
  optionalActivation: 'predicate' | 'permanent',
  lookup: FormulaTemplateLookup,
): CalculationFact | undefined {
  let value = inactiveBuffControl(key, type);
  if (optionalActivation === 'permanent' && value?.kind === 'quantity' && value.value !== 0) value = undefined;
  if (!value && type.kind === 'enum' && optionalActivation === 'predicate') {
    const required = selectionFacts(effect.predicate, lookup, true, recipientId).find(setting => setting.key === key);
    const off = required && type.values.find(option => option !== required.value.value);
    if (off !== undefined) value = { kind: 'enum', value: off };
  }
  return value ? { value, provenance: 'preset', sourceRefs: [] } : undefined;
}

function hasRecordedBindingFact(
  binding: CalculationBinding | undefined,
  ownerId: string,
  frame: Pick<CombatFrame, 'recipientId' | 'contributorId' | 'targetId' | 'facts'>,
  eventFacts: Record<string, CalculationFact>,
  readScopedFact: (subject: { kind: 'actor' | 'target'; id: string } | { kind: 'team' }, key: string) => CalculationFact | undefined,
): boolean {
  const fields = bindingFactFields(binding, ownerId, frame.recipientId, frame.contributorId ?? undefined);
  const nonPreset = (fact: CalculationFact | undefined) => (fact && fact.provenance !== 'preset' ? fact : undefined);
  return fields.some(({ key, type, subject }) => {
    const inactive = inactiveBuffControl(key, type);
    if (!subject || type.kind !== 'enum' && !inactive) return false;
    const resolvedSubject = subject.kind === 'target' ? { kind: 'target' as const, id: frame.targetId } : subject;
    const fact = resolvedSubject.kind === 'event'
      ? nonPreset(own(frame.facts, key))
        ?? nonPreset(own(eventFacts, key))
        ?? nonPreset(readScopedFact({ kind: 'actor', id: ownerId }, key))
      : nonPreset(readScopedFact(resolvedSubject, key));
    return fact !== undefined && fact.value?.value !== false && fact.value?.value !== 0
      && (inactive?.kind !== 'enum' || fact.value?.value !== inactive.value);
  });
}

function isNeutralEffectValue(host: ContributionHost, effect: EffectDefinition, value: EvaluatedValue): boolean {
  if (value.state !== 'known' || value.value.kind !== 'quantity') return false;
  const combine = effect.target.kind === 'attribute'
    ? host.data.attributes.get(host.keyOf(effect.target.attribute))?.combine
    : host.data.formulas.get(host.keyOf(effect.target.formula))?.definition.modifierPorts?.[effect.target.port]?.combine;
  if (combine === 'sum') return value.value.value === 0;
  if (combine === 'product') return value.value.value === 1;
  return false;
}

function resolveFactFallbackSubject(
  bindingScope: string,
  eventId: string,
  targetId: string,
  scope: string | null | undefined,
  instanceId: string | undefined,
): string {
  if (bindingScope === 'query') return 'event:' + eventId;
  if (bindingScope === 'team') return 'team';
  if (bindingScope === 'target') return 'target:' + targetId;
  if (scope) return 'actor:' + scope;
  return instanceId ? 'effect:' + instanceId : 'event:' + eventId;
}

function applyMissingFactFallback(
  session: CalculationSession,
  fact: CalculationFact | undefined,
  params: {
    key: string;
    type: ValueType;
    bounds?: { min?: number; max?: number };
    subject: string;
    allowBuffFallback: boolean;
    allowHitFallback: boolean;
    counterMissing?: boolean;
  },
): CalculationFact | undefined {
  const missingBuffFact = params.allowBuffFallback && (
    fact === undefined
    || Boolean(params.counterMissing)
    || fact.value === null && fact.provenance !== 'explicit' && fact.provenance !== 'recorded'
  );
  const missingHitFact = params.allowHitFallback && (
    fact === undefined
    || (fact.value === null && fact.provenance !== 'explicit' && fact.provenance !== 'recorded')
  );
  if (!missingBuffFact && !missingHitFact) return fact;
  const isHit = !missingBuffFact;
  const value = safeFactFallback(params.key, params.type, params.bounds);
  session.assume({
    category: isHit ? 'hit-premise' : 'buff-fallback',
    subject: params.subject,
    key: params.key,
    value,
    label: isHit ? '主命中缺参数按安全下限计算' : '已激活增益缺参数按安全下限计算',
  });
  return { value, provenance: 'preset', sourceRefs: [] };
}

export function assumeVirtualCapture(session: CalculationSession, slotId: string, eventId: string): void {
  session.assume({
    category: 'hit-premise',
    subject: 'capture:' + slotId,
    key: slotId,
    value: { kind: 'enum', value: eventId },
    label: '按本击时刻面板即时锁面板',
  });
}

function assumeSkippedPredicateGate(session: CalculationSession): void {
  session.assume({
    category: 'hit-premise',
    subject: 'event',
    key: 'predicate',
    value: { kind: 'boolean', value: true },
    label: '已选命中跳过未明前提门控',
  });
}

function assumeUnknownBuffPredicate(session: CalculationSession, instanceId: string, effectId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key: effectId,
    value: { kind: 'boolean', value: false },
    label: '条件未明确，默认未激活',
  });
}

function assumeUnknownBuffApplicability(session: CalculationSession, instanceId: string, key: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key,
    value: { kind: 'boolean', value: false },
    label: '增益适用条件未明确，默认未激活',
  });
}

function assumeUnknownBuffValue(session: CalculationSession, instanceId: string, effectId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key: effectId,
    value: null,
    label: '辅助增益条件未知，已按中性值跳过',
  });
}

function assumeStackingOrderFallback(
  session: CalculationSession,
  group: string,
  selectedInstanceId: string,
  unverified: boolean,
): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'stacking:' + group,
    key: group,
    value: { kind: 'enum', value: selectedInstanceId },
    label: unverified ? '叠层保留规则未核验，按确定顺序截取' : '叠层顺序并列，按确定顺序裁决',
  });
}

function assumeReplacementTieFallback(session: CalculationSession, id: string, selectedInstanceId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'replacement:' + id,
    key: id,
    value: { kind: 'enum', value: selectedInstanceId },
    label: '同优先级替换冲突，按确定顺序选出唯一项',
  });
}

function assumeCrossOwnerStackingFallback(session: CalculationSession, id: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'attribute:' + id,
    key: id,
    value: null,
    label: '多位队员提供未核验叠加增益，已按默认策略合并',
  });
}

type PredicateGateResolution =
  | { kind: 'allow' }
  | { kind: 'excluded' }
  | { kind: 'invalid-type' }
  | { kind: 'passthrough'; value: EvaluatedValue };

export function resolveInvocationPredicateGate(
  active: EvaluatedValue,
  session: CalculationSession,
): PredicateGateResolution {
  if (active.state === 'unknown') {
    assumeSkippedPredicateGate(session);
    return { kind: 'allow' };
  }
  if (active.state !== 'known') return { kind: 'passthrough', value: active };
  if (active.value.kind !== 'boolean') return { kind: 'invalid-type' };
  if (!active.value.value) return { kind: 'excluded' };
  return { kind: 'allow' };
}

export interface RuntimeReadFrame extends CombatFrame {
  optionalActivation?: 'predicate' | 'permanent';
  evaluatingStage?: 'predicate' | 'value';
  ignorePresets?: boolean;
  excludeOffPanel?: boolean;
  excluded: ReadonlySet<string>;
  instance: RuntimeEffectInstance | null;
  confirmedPredicateDefaults?: ReadonlyMap<string, Value>;
}

export interface FactResolutionHost {
  readonly session: CalculationSession;
  readonly initialFrame: CombatFrame;
  readonly factStore: FactLookupStore;
  readonly templateOf: FormulaTemplateLookup;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
}

export function resolveSourceTime(
  host: Pick<FactResolutionHost, 'factStore' | 'session' | 'missing'>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  phase: RuntimeReadFrame['phase'],
): RuntimeReadFrame | EvaluatedValue {
  const silent = Boolean(frame.instance !== null || frame.ignorePresets);
  const { events } = host.factStore;
  if (!frame.sourceEventId) {
    const interval = frame.instance?.buffInterval;
    if (interval) {
      const current = events.get(frame.eventId);
      const parent = interval.parentId ? events.get(interval.parentId) : undefined;
      if (parent && current) {
        const order = eventOrder(parent, current);
        if (order < 0 || order === 0 && !(frame.phase === 'before' && phase === 'after')) return { ...frame, eventId: parent.id, phase };
      }
      return { ...frame, phase: phase === 'after' && frame.phase === 'before' ? 'before' : phase };
    }
    return host.missing(origin, 'sourceEventId', { kind: 'enum', values: [...events.keys()] }, 'source-event', silent);
  }
  const source = events.get(frame.sourceEventId);
  const current = events.get(frame.eventId);
  if (!source || !current) return host.session.invalid(origin, 'source-event', '/frame/sourceEventId', '来源事件引用已失效。', 'stale-reference');
  const order = eventOrder(source, current);
  if (order > 0 || order === 0 && frame.phase === 'before' && phase === 'after') {
    return host.session.invalid(origin, 'source-event', '/frame/sourceEventId', '不得读取未来来源事件。', 'invalid-range');
  }
  return { ...frame, eventId: source.id, phase };
}

export function evaluateFactBinding(
  host: FactResolutionHost,
  binding: Extract<CalculationBinding, { kind: 'fact' }>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  silentMissing: boolean,
  bounds?: { min?: number; max?: number },
): EvaluatedValue {
  const { factStore } = host;
  const interval = frame.instance?.buffInterval;
  const intervalValue = interval?.facts ? own(interval.facts, binding.key) : undefined;
  const intervalFact: CalculationFact | undefined = intervalValue !== undefined
    ? { value: intervalValue, provenance: 'explicit', sourceRefs: [] }
    : undefined;
  const allowBuffFallback = !frame.ignorePresets && frame.instance !== null && frame.evaluatingStage === 'value';
  const allowHitFallback = !frame.ignorePresets && frame.instance === null && binding.key !== 'critMode' && binding.key !== 'reactionMode';
  const nonPreset = (f: CalculationFact | undefined) => frame.ignorePresets && f?.provenance === 'preset' ? undefined : f;
  if (interval && (binding.at === 'source-event' || binding.scope === 'source-event')) {
    if (intervalFact) return host.readFact(origin, binding.key, binding.type, 'source-event', intervalFact, silentMissing);
    if (frame.evaluatingStage === 'predicate') {
      const sourceDefault = frame.confirmedPredicateDefaults?.get('source:' + binding.key);
      if (sourceDefault) {
        return host.readFact(origin, binding.key, binding.type, 'source-event', { value: sourceDefault, provenance: 'preset', sourceRefs: [] }, silentMissing);
      }
    }
  }
  if (binding.at === 'hit') {
    const { eventId, phase, facts, actorFacts } = host.initialFrame;
    frame = { ...frame, eventId, phase, facts, actorFacts };
  } else if (binding.at === 'source-event') {
    const source = resolveSourceTime(host, frame, origin, 'before');
    if ('state' in source) return source;
    frame = { ...source, facts: {}, actorFacts: {} };
  }
  if (binding.scope === 'source-event') {
    const source = resolveSourceTime(host, frame, origin, frame.phase);
    if ('state' in source) return source;
    const sourceFact = applyMissingFactFallback(host.session, nonPreset(own(factStore.events.get(source.eventId)!.facts, binding.key)), {
      key: binding.key, type: binding.type, bounds, subject: 'event:' + source.eventId, allowBuffFallback, allowHitFallback,
    });
    return host.readFact(origin, binding.key, binding.type, 'source-event', sourceFact, silentMissing);
  }
  const event = factStore.events.get(frame.eventId)!;
  const scope = binding.scope === 'owner' ? frame.ownerId : binding.scope === 'recipient' ? frame.recipientId
    : binding.scope === 'contributor' ? frame.contributorId : binding.scope === 'event-actor' ? event.actorId : binding.scope;
  const subject: CombatContext['factIntervals'][number]['subject'] | undefined = binding.scope === 'query' ? undefined
    : binding.scope === 'target' ? { kind: 'target', id: frame.targetId }
    : binding.scope === 'team' ? { kind: 'team' } : scope ? { kind: 'actor', id: scope } : undefined;
  const explicitOverride = binding.scope === 'query'
    ? (() => {
      const hitFact = own(frame.facts, binding.key) ?? own(event.facts, binding.key);
      return hitFact && hitFact.provenance !== 'preset' && hitFact.provenance !== 'derived' ? hitFact : undefined;
    })()
    : subject ? readExplicitFact(factStore, subject, binding.key, frame) : undefined;
  let fact: CalculationFact | undefined;
  if (interval && (explicitOverride || intervalFact)) fact = explicitOverride ?? intervalFact;
  else if (
    interval?.recipientId
    && binding.scope === 'recipient'
    && binding.key === 'onField'
    && binding.type.kind === 'boolean'
    && frame.recipientId === interval.recipientId
    && frame.evaluatingStage === 'predicate'
    && frame.confirmedPredicateDefaults?.has('recipient:onField')
  ) {
    fact = { value: frame.confirmedPredicateDefaults.get('recipient:onField')!, provenance: 'preset', sourceRefs: [] };
  } else if (interval && frame.instance && binding.key === frame.instance.definition.windowFact && binding.type.kind === 'boolean') {
    fact = (subject ? readIntervalStateFact(factStore, subject, binding.key, frame) : undefined)
      ?? { value: { kind: 'boolean', value: true }, provenance: 'preset', sourceRefs: [] };
  } else if (interval && frame.evaluatingStage === 'predicate' && frame.confirmedPredicateDefaults?.has(binding.key)) {
    const existingScoped = subject ? readScopedFact(factStore, subject, binding.key, frame) : undefined;
    fact = (subject ? readIntervalStateFact(factStore, subject, binding.key, frame) : undefined)
      ?? (existingScoped?.provenance === 'explicit' ? existingScoped : undefined)
      ?? { value: frame.confirmedPredicateDefaults.get(binding.key)!, provenance: 'preset', sourceRefs: [] };
  } else {
    const queryNonPreset = (f: CalculationFact | undefined) => (f && f.provenance !== 'preset' ? f : undefined);
    fact = binding.scope === 'query'
      ? queryNonPreset(own(frame.facts, binding.key))
        ?? queryNonPreset(own(event.facts, binding.key))
        ?? readScopedFact(factStore, { kind: 'actor', id: frame.ownerId }, binding.key, frame)
        ?? nonPreset(own(frame.facts, binding.key))
        ?? nonPreset(own(event.facts, binding.key))
      : subject ? readScopedFact(factStore, subject, binding.key, frame) : undefined;
  }
  if (binding.at === 'last-observation' && scope && scope !== 'query' && scope !== 'target' && scope !== 'team') {
    const actorSubject = { kind: 'actor', id: scope } as const;
    const current = nonPreset(frame.eventId === host.initialFrame.eventId ? factStore.overrides.get(subjectKey(actorSubject, binding.key)) : undefined);
    let latest: typeof event | undefined, last: CalculationFact | undefined;
    for (const recorded of factStore.events.values()) {
      if (eventOrder(recorded, event) > 0) continue;
      const observed = nonPreset(subjectFacts(recorded.subjectFacts, actorSubject)?.[binding.key]);
      if (observed && (!latest || eventOrder(latest, recorded) < 0)) {
        latest = recorded;
        last = observed;
      }
    }
    fact = current ?? last ?? fact;
  }
  if (!fact && frame.instance && scope && binding.at !== 'source-event') {
    if (frame.optionalActivation) {
      fact = resolveOptionalActivationFallback(frame.instance.definition, binding.key, binding.type, frame.recipientId, frame.optionalActivation, host.templateOf);
    } else if (interval && !frame.ignorePresets && frame.evaluatingStage === 'predicate') {
      const inactive = inactiveBuffControl(binding.key, binding.type);
      if (inactive) fact = { value: inactive, provenance: 'preset', sourceRefs: [] };
    }
  }
  fact = applyMissingFactFallback(host.session, fact, {
    key: binding.key, type: binding.type, bounds, allowBuffFallback, allowHitFallback,
    subject: resolveFactFallbackSubject(binding.scope, frame.eventId, frame.targetId, scope, frame.instance?.id),
  });
  return host.readFact(origin, binding.key, binding.type, scope ?? 'contributor', fact, silentMissing);
}

// ---------------------------------------------------------------------------
// Effect contribution collection, stacking & combination
// ---------------------------------------------------------------------------

export interface RuntimeEffectContribution {
  instance: RuntimeEffectInstance;
  value: EvaluatedValue;
}

export interface ContributionHost {
  readonly session: CalculationSession;
  readonly context: CombatContext;
  readonly data: CompiledData;
  readonly factStore: FactLookupStore;
  readonly effectRevisions: ReadonlyMap<string, NonNullable<CombatContext['effectRevisions']>[number]>;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
  confirmedPredicateDefaults(instance: RuntimeEffectInstance): ReadonlyMap<string, Value>;
  binding(binding: CalculationBinding, frame: RuntimeReadFrame, origin: TraceOrigin, depth: number, bounds?: { min?: number; max?: number }): EvaluatedValue;
  keyOf(reference: DefinitionRef): string;
}

type ModifierPortEntry = {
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
  if (!ports) {
    portMapCache.set(formula, null);
    return null;
  }
  const map = new Map<string, ModifierPortEntry>();
  const formulaKey = keyOf(reference);
  for (const [portId, port] of Object.entries(ports)) {
    map.set(port.input, { portId, portKey: `${formulaKey}|${portId}`, neutralId: `${port.input}.neutral`, port });
  }
  portMapCache.set(formula, map);
  return map;
}

const emptyContributions: RuntimeEffectContribution[] = [];

const booleanType: ValueType = { kind: 'boolean' };
const emptyDeps: string[] = [];
const emptyReasons: string[] = [];

const compareString = (a: string, b: string) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
const hasOwnKeys = (record: Record<string, unknown>): boolean => {
  for (const key in record) if (Object.hasOwn(record, key)) return true;
  return false;
};
const quantityValue = (value: EvaluatedValue) =>
  ((value as Extract<EvaluatedValue, { state: 'known' }>).value as Extract<Value, { kind: 'quantity' }>).value;

export function compareContribution(a: RuntimeEffectContribution, b: RuntimeEffectContribution): number {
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
  instances: readonly RuntimeEffectInstance[],
  frameExcluded: ReadonlySet<string>,
  frameInstance: RuntimeEffectInstance | null,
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

function collectOverriddenPermanentEffects(
  candidates: readonly RuntimeEffectInstance[],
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
  candidates: readonly RuntimeEffectInstance[],
  excludeNonConvertible = false,
): RuntimeEffectContribution[] {
  if (!candidates.length) return emptyContributions;
  let groups: Map<string, RuntimeEffectContribution[]> | undefined;
  const { session } = host;
  const fast = session.fast;
  const event = host.factStore.events.get(frame.eventId)!;
  const hasApps = frame.applications.length > 0;
  const overriddenPermanent = collectOverriddenPermanentEffects(candidates, event.timeMs, frame, host.effectRevisions);

  for (let i = 0; i < candidates.length; i++) {
    const instance = candidates[i];
    const exhausted = session.enter(origin, 'effect-selection', depth);
    if (exhausted) return [{ instance, value: exhausted }];
    if (frame.excluded.has(instance.id) || (excludeNonConvertible && instance.definition.nonConvertible) || (frame.excludeOffPanel && instance.definition.offPanel)) continue;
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
    const recipientMatches = effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, host.factStore.subjects.actors.get(frame.recipientId)?.identity, recipientActor);
    const hit = hitMatches(effect.appliesTo, frame.hit);
    const handoff = isFieldHandoff(effect);
    const window = !interval && effect.windowFact ? readScopedFact(host.factStore, { kind: 'actor', id: handoff ? frame.recipientId : instance.owner.id }, effect.windowFact, frame) : undefined;
    const observed = window && window.provenance !== 'preset' ? window : undefined;
    if (!interval && effect.windowFact && (instance.source ? observed !== undefined : !observed)) continue;
    const application = hasApps ? frame.applications.find(candidate => candidate.instanceId === instance.id) : undefined;
    if (effect.application === 'explicit' && !application && !interval) {
      if (!fast && hit !== false && recipientMatches !== false) host.readFact(fastEffectOrigin(effect, host.keyOf), instance.id, booleanType,
        'effect-applicability', { value: { kind: 'boolean', value: false }, provenance: 'preset', sourceRefs: [] });
      continue;
    }
    const active = interval ? instanceActive(instance, event, frame.phase)
      : observed ? observed.value?.kind === 'boolean' ? observed.value.value : null
      : instanceActive(instance, event, frame.phase);
    if (recipientMatches === false || hit === false || active === false || application?.active === false) continue;
    const readFact = (subject: { kind: 'actor' | 'target'; id: string } | { kind: 'team' }, key: string) =>
      readScopedFact(host.factStore, subject, key, frame);
    const optionalActivation = Boolean(!application && !interval && !revision && !observed
      && !hasRecordedBindingFact(effect.predicate, instance.owner.id, frame, event.facts, readFact));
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
    const confirmedSource = ((interval && !(interval.facts && effect.predicate?.kind === 'fact' && Object.hasOwn(interval.facts, effect.predicate.key)))
      || observed && !instance.source) && effect.predicate?.kind === 'fact'
      && effect.predicate.at === 'source-event' && effect.predicate.type.kind === 'boolean';
    const predicate = effect.predicate && !confirmedSource
      ? host.binding(effect.predicate, effectFrame, effectOrigin, depth + 1) : undefined;
    if (predicate?.state === 'known' && predicate.value.kind === 'boolean' && !predicate.value.value) continue;
    if (predicate?.state === 'unknown') {
      assumeUnknownBuffPredicate(session, instance.id, effect.identity.id);
      continue;
    }
    let value: EvaluatedValue;
    if (predicate && predicate.state !== 'known') value = predicate;
    else if (recipientMatches === null || hit === null || active === null || application?.active === null || effect.application === 'explicit' && !interval && application?.active !== true) {
      assumeUnknownBuffApplicability(session, instance.id, effect.identity.id);
      continue;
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
    if (value.state === 'unknown') {
      assumeUnknownBuffValue(session, instance.id, effect.identity.id);
      continue;
    }
    if (
      optionalActivation
      && effect.trigger.kind === 'permanent'
      && isNeutralEffectValue(host, effect, value)
      && !isUnconditionalPermanentEffect(effect)
      && !hasRecordedBindingFact(effect.value, instance.owner.id, frame, event.facts, readFact)
    ) {
      continue;
    }
    if (!(fast && value.state === 'known' && !session.budgetValue)) {
      value = session.emit(effectOrigin, effect.identity.id, fast ? emptyDeps : [value.traceId, ...predicate ? [predicate.traceId] : []],
        value.state === 'known' ? value.value : null, value.state, value.state === 'known' ? emptyReasons : value.reasons, 'effect',
        { eventId: frame.eventId, phase: frame.phase, actorId: instance.owner.id, recipientId: frame.recipientId, effectInstanceId: instance.id });
    }
    const scope = effect.stacking.scope === 'owner' ? instance.owner.id : effect.stacking.scope === 'recipient' ? frame.recipientId : 'team';
    const key = `${part(effect.stacking.group)}|${part(scope)}`;
    if (!groups) groups = new Map<string, RuntimeEffectContribution[]>();
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
    }
    group.push({ instance, value });
  }
  if (!groups) return emptyContributions;
  if (groups.size === 1) return stackContributions(groups.values().next().value!, origin, host);
  const stacked: RuntimeEffectContribution[] = [];
  for (const group of groups.values()) {
    const items = stackContributions(group, origin, host);
    for (let i = 0; i < items.length; i++) stacked.push(items[i]);
  }
  return stacked;
}

function stackContributions(
  group: RuntimeEffectContribution[],
  origin: TraceOrigin,
  host: Pick<ContributionHost, 'session' | 'context' | 'missing'>,
): RuntimeEffectContribution[] {
  const { stacking } = group[0].instance.definition;
  const { session } = host;
  const compare = (a: RuntimeEffectContribution, b: RuntimeEffectContribution): number | null => {
    if (stacking.retain === 'highest-priority') return a.instance.definition.priority === b.instance.definition.priority ? null : b.instance.definition.priority - a.instance.definition.priority;
    const ta = a.instance.source?.timeMs ?? a.instance.buffInterval?.startMs;
    const tb = b.instance.source?.timeMs ?? b.instance.buffInterval?.startMs;
    if (ta === undefined || tb === undefined) return ta !== undefined ? 1 : tb !== undefined ? -1 : null;
    if (a.instance.source && b.instance.source) {
      const order = eventOrder(a.instance.source, b.instance.source);
      return stacking.retain === 'earliest' ? order : -order;
    }
    const diff = ta - tb;
    if (diff === 0) return null;
    return stacking.retain === 'earliest' ? Math.sign(diff) : -Math.sign(diff);
  };
  if (group.length > stacking.maxStacks && stacking.policy === 'add') {
    const byActivation = new Map<string, RuntimeEffectContribution[]>();
    for (const item of group) {
      const key = item.instance.id;
      const list = byActivation.get(key);
      if (list) list.push(item);
      else byActivation.set(key, [item]);
    }
    if (byActivation.size > stacking.maxStacks) {
      const stacks = [...byActivation.values()];
      const hasTie = stacks.some((a, i) => stacks.slice(i + 1).some(b => compare(a[0], b[0]) === null));
      const kept = stacks.sort((a, b) => compare(a[0], b[0]) ?? compareContribution(a[0], b[0])).slice(0, stacking.maxStacks);
      if (hasTie) assumeStackingOrderFallback(session, stacking.group, kept[0][0].instance.id, false);
      group = kept.flat();
    }
  } else if (group.length > stacking.maxStacks && stacking.retain === 'unverified') {
    const [first, ...rest] = group;
    const value = first.value.state === 'known' ? first.value.value : undefined;
    if (stacking.maxStacks === 1 && value?.kind === 'quantity' && rest.every(({ value: read }) =>
      read.state === 'known' && read.value.kind === 'quantity' && read.value.unit === value.unit && read.value.value === value.value)) return [first];
    group = [...group].sort(compareContribution).slice(0, stacking.maxStacks);
    assumeStackingOrderFallback(session, stacking.group, group[0].instance.id, true);
  } else if (group.length > stacking.maxStacks) {
    const hasTie = group.some((a, i) => group.slice(i + 1).some(b => compare(a, b) === null));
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
  contributions: RuntimeEffectContribution[],
  type: ValueType,
  host: Pick<ContributionHost, 'session' | 'context' | 'missing'>,
): EvaluatedValue {
  let priority = -Infinity;
  const tied: RuntimeEffectContribution[] = [];
  for (const item of contributions) {
    const p = item.instance.definition.priority;
    if (p > priority) {
      priority = p;
      tied.length = 0;
      tied.push(item);
    }
    else if (p === priority) tied.push(item);
  }
  if (tied.length > 1) {
    tied.sort(compareContribution);
    assumeReplacementTieFallback(host.session, id, tied[0].instance.id);
  }
  return tied[0].value;
}

export function combineContributions(
  origin: TraceOrigin,
  id: string,
  baseInput: EvaluatedValue | (() => EvaluatedValue),
  contributions: RuntimeEffectContribution[],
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
      assumeCrossOwnerStackingFallback(session, id);
    }
  }
  let value = baseVal.value;
  if (policy === 'sum') for (const c of contributions) value += quantityValue(c.value);
  else if (sharedAdditiveGroup) {
    let extra = 0;
    for (const c of contributions) extra += quantityValue(c.value) - 1;
    value *= 1 + extra;
  }
  else if (policy === 'product') for (const c of contributions) value *= quantityValue(c.value);
  else for (const c of contributions) {
    const v = quantityValue(c.value);
    if (v > value) value = v;
  }
  const deps = session.fast ? emptyDeps : [base.traceId, ...contributions.map(c => c.value.traceId)];
  return session.known(origin, id, { kind: 'quantity', unit: baseVal.unit, value }, deps, type);
}
