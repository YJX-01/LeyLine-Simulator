import {
  bindingFactFields,
  derivedTeamFactKeys,
  inactiveBuffControl,
  selectionFacts,
  stackChoice,
} from '../project/condition-presets';
import {
  subjectFacts,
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
import type { CompiledFormula } from '../core/compile';
import type { CalculationSession, TraceOrigin } from '../core/session';
import { eventOrder, type RuntimeEffectInstance } from './effects';

export type FormulaTemplateLookup = (ref: DefinitionRef) => CompiledFormula['configuration']['template'] | undefined;

const baselineOneFacts = new Set(['hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies']);
const inactiveEnumLabels = new Set(['none', '无效果', '未生效', '未触发']);

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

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

export function computeConfirmedPredicateDefaults(
  instances: readonly RuntimeEffectInstance[],
  instance: RuntimeEffectInstance,
  buffKey: string,
  lookup: FormulaTemplateLookup,
  keyOf: (ref: DefinitionRef) => string,
): ReadonlyMap<string, Value> {
  const merged = new Map<string, Value>();
  const conflicts = new Set<string>();
  const seenDefs = new Set<EffectDefinition>();
  for (const candidate of instances) {
    if (candidate.owner.id !== instance.owner.id) continue;
    if (keyOf(candidate.definition.buff ?? candidate.definition.identity) !== buffKey) continue;
    if (seenDefs.has(candidate.definition)) continue;
    seenDefs.add(candidate.definition);
    collectConfirmedPredicateDefaults(candidate.definition.predicate, lookup, true, merged, conflicts);
  }
  for (const key of conflicts) {
    const existing = merged.get(key);
    if (key === 'recipient:onField' || existing?.kind !== 'boolean') {
      merged.delete(key);
    } else {
      merged.set(key, { kind: 'boolean', value: false });
    }
  }
  return merged;
}

export function resolveConfirmedBuffPredicateDefaults(
  effects: readonly EffectDefinition[],
  buffKey: string,
  lookup: FormulaTemplateLookup,
  keyOf: (ref: DefinitionRef) => string,
): ReadonlyMap<string, Value> {
  const merged = new Map<string, Value>();
  const conflicts = new Set<string>();
  for (const effect of effects) {
    if (keyOf(effect.buff ?? effect.identity) !== buffKey) continue;
    collectConfirmedPredicateDefaults(effect.predicate, lookup, true, merged, conflicts);
  }
  for (const key of conflicts) {
    const existing = merged.get(key);
    if (key === 'recipient:onField' || existing?.kind !== 'boolean') {
      merged.delete(key);
    } else {
      merged.set(key, { kind: 'boolean', value: false });
    }
  }
  return merged;
}

function resolveOptionalActivationFallback(
  effect: EffectDefinition,
  key: string,
  type: ValueType,
  recipientId: string,
  optionalActivation: 'predicate' | 'permanent',
  lookup: FormulaTemplateLookup,
): CalculationFact | undefined {
  const stack = optionalActivation === 'permanent' && type.kind === 'quantity'
    ? stackChoice(effect.value, lookup, recipientId)
    : undefined;
  if (optionalActivation !== 'predicate' && type.kind !== 'boolean' && stack?.key !== key) return undefined;
  let value = inactiveBuffControl(key, type);
  if (!value && type.kind === 'enum' && optionalActivation === 'predicate') {
    const required = selectionFacts(effect.predicate, lookup, true, recipientId).find(setting => setting.key === key);
    const off = required && type.values.find(option => option !== required.value.value);
    if (off !== undefined) value = { kind: 'enum', value: off };
  }
  return value ? { value, provenance: 'preset', sourceRefs: [] } : undefined;
}

export function hasRecordedActivation(
  effect: EffectDefinition,
  ownerId: string,
  frame: Pick<CombatFrame, 'recipientId' | 'contributorId' | 'targetId' | 'facts'>,
  eventFacts: Record<string, CalculationFact>,
  readScopedFact: (subject: { kind: 'actor' | 'target'; id: string } | { kind: 'team' }, key: string) => CalculationFact | undefined,
): boolean {
  const fields = bindingFactFields(effect.predicate, ownerId, frame.recipientId, frame.contributorId ?? undefined);
  return fields.some(({ key, type, subject }) => {
    if (!subject || type.kind !== 'enum' && !inactiveBuffControl(key, type)) return false;
    const resolvedSubject = subject.kind === 'target' ? { kind: 'target' as const, id: frame.targetId } : subject;
    const fact = resolvedSubject.kind === 'event'
      ? own(frame.facts, key) ?? own(eventFacts, key)
      : readScopedFact(resolvedSubject, key);
    return fact !== undefined && fact.provenance !== 'preset' && fact.value?.value !== false
      && fact.value?.value !== 0 && fact.value?.value !== 'none';
  });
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

export function assumeUnknownBuffPredicate(session: CalculationSession, instanceId: string, effectId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key: effectId,
    value: { kind: 'boolean', value: false },
    label: '条件未明确，默认未激活',
  });
}

export function assumeUnknownBuffApplicability(session: CalculationSession, instanceId: string, key: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key,
    value: { kind: 'boolean', value: false },
    label: '增益适用条件未明确，默认未激活',
  });
}

export function assumeUnknownBuffValue(session: CalculationSession, instanceId: string, effectId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'effect:' + instanceId,
    key: effectId,
    value: null,
    label: '辅助增益条件未知，已按中性值跳过',
  });
}

export function assumeStackingOrderFallback(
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

export function assumeReplacementTieFallback(session: CalculationSession, id: string, selectedInstanceId: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'replacement:' + id,
    key: id,
    value: { kind: 'enum', value: selectedInstanceId },
    label: '同优先级替换冲突，按确定顺序选出唯一项',
  });
}

export function assumeCrossOwnerStackingFallback(session: CalculationSession, id: string): void {
  session.assume({
    category: 'buff-fallback',
    subject: 'attribute:' + id,
    key: id,
    value: null,
    label: '多位队员提供未核验叠加增益，已按默认策略合并',
  });
}

export type PredicateGateResolution =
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

export interface FactResolutionFrame extends CombatFrame {
  optionalActivation?: 'predicate' | 'permanent';
  evaluatingStage?: 'predicate' | 'value';
  ignorePresets?: boolean;
  excluded: ReadonlySet<string>;
  instance: RuntimeEffectInstance | null;
  confirmedPredicateDefaults?: ReadonlyMap<string, Value>;
}

export interface FactResolutionHost {
  readonly session: CalculationSession;
  readonly initialFrame: CombatFrame;
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly overrides: ReadonlyMap<string, CalculationFact>;
  readonly templateOf: FormulaTemplateLookup;
  subjectKey(subject: CombatContext['factIntervals'][number]['subject'], key: string): string;
  sourceTime(frame: FactResolutionFrame, origin: TraceOrigin, phase: FactResolutionFrame['phase']): FactResolutionFrame | EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
  explicitFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: FactResolutionFrame): CalculationFact | undefined;
  intervalStateFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: FactResolutionFrame): CalculationFact | undefined;
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: FactResolutionFrame): CalculationFact | undefined;
}

export function evaluateFactBinding(
  host: FactResolutionHost,
  binding: Extract<CalculationBinding, { kind: 'fact' }>,
  frame: FactResolutionFrame,
  origin: TraceOrigin,
  silentMissing: boolean,
  bounds?: { min?: number; max?: number },
): EvaluatedValue {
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
    const source = host.sourceTime(frame, origin, 'before');
    if ('state' in source) return source;
    frame = { ...source, facts: {}, actorFacts: {} };
  }
  if (binding.scope === 'source-event') {
    const source = host.sourceTime(frame, origin, frame.phase);
    if ('state' in source) return source;
    const sourceFact = applyMissingFactFallback(host.session, nonPreset(own(host.events.get(source.eventId)!.facts, binding.key)), {
      key: binding.key, type: binding.type, bounds, subject: 'event:' + source.eventId, allowBuffFallback, allowHitFallback,
    });
    return host.readFact(origin, binding.key, binding.type, 'source-event', sourceFact, silentMissing);
  }
  const event = host.events.get(frame.eventId)!;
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
    : subject ? host.explicitFact(subject, binding.key, frame) : undefined;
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
    fact = (subject ? host.intervalStateFact(subject, binding.key, frame) : undefined)
      ?? { value: { kind: 'boolean', value: true }, provenance: 'preset', sourceRefs: [] };
  } else if (interval && frame.evaluatingStage === 'predicate' && frame.confirmedPredicateDefaults?.has(binding.key)) {
    const existingScoped = subject ? host.scopedFact(subject, binding.key, frame) : undefined;
    fact = (subject ? host.intervalStateFact(subject, binding.key, frame) : undefined)
      ?? (existingScoped?.provenance === 'explicit' ? existingScoped : undefined)
      ?? { value: frame.confirmedPredicateDefaults.get(binding.key)!, provenance: 'preset', sourceRefs: [] };
  } else {
    const queryNonPreset = (f: CalculationFact | undefined) => (f && f.provenance !== 'preset' ? f : undefined);
    fact = binding.scope === 'query'
      ? queryNonPreset(own(frame.facts, binding.key))
        ?? queryNonPreset(own(event.facts, binding.key))
        ?? host.scopedFact({ kind: 'actor', id: frame.ownerId }, binding.key, frame)
        ?? nonPreset(own(frame.facts, binding.key))
        ?? nonPreset(own(event.facts, binding.key))
      : subject ? host.scopedFact(subject, binding.key, frame) : undefined;
  }
  if (binding.at === 'last-observation' && scope && scope !== 'query' && scope !== 'target' && scope !== 'team') {
    const actorSubject = { kind: 'actor', id: scope } as const;
    const current = nonPreset(frame.eventId === host.initialFrame.eventId ? host.overrides.get(host.subjectKey(actorSubject, binding.key)) : undefined);
    let latest: typeof event | undefined, last: CalculationFact | undefined;
    for (const recorded of host.events.values()) {
      if (eventOrder(recorded, event) > 0) continue;
      const observed = nonPreset(subjectFacts(recorded.subjectFacts, actorSubject)?.[binding.key]);
      if (observed && (!latest || eventOrder(latest, recorded) < 0)) { latest = recorded; last = observed; }
    }
    fact = current ?? last ?? fact;
  }
  if (!fact && frame.optionalActivation && frame.instance && scope && binding.at !== 'source-event') {
    fact = resolveOptionalActivationFallback(frame.instance.definition, binding.key, binding.type, frame.recipientId, frame.optionalActivation, host.templateOf);
  }
  fact = applyMissingFactFallback(host.session, fact, {
    key: binding.key, type: binding.type, bounds, allowBuffFallback, allowHitFallback,
    subject: resolveFactFallbackSubject(binding.scope, frame.eventId, frame.targetId, scope, frame.instance?.id),
  });
  return host.readFact(origin, binding.key, binding.type, scope ?? 'contributor', fact, silentMissing);
}
