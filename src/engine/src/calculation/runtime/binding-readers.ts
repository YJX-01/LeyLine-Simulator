import {
  definitionKey, talentCurveValue, valueTypeAssignable,
  type BoundFormula, type CalculationActorSelector, type CalculationBinding,
  type CalculationFact, type CalculationReadTime, type CombatContext,
  type DefinitionRef, type EvaluatedValue, type ValueType,
} from '@leyline/schema';
import type { CompiledData } from '../core/compile';
import type { CalculationSession, TraceOrigin } from '../core/session';
import type { RuntimeReadFrame } from './contribution-merge';
import { assumeVirtualCapture } from './default-resolution';
import { own } from './definition-cache';
import { eventOrder } from './effects';

const skillLevelBonus = { namespace: 'builtin', id: 'attribute.skillTalentLevelBonus' } as const;
export const skillLevelBonusKey = definitionKey(skillLevelBonus);

export interface TeamAttributeReaderHost {
  readonly context: CombatContext;
  readonly data: CompiledData;
  readonly session: CalculationSession;
  time(at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue;
  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible?: boolean): EvaluatedValue;
}

export interface TeamCountReaderHost {
  readonly context: CombatContext;
  readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
  readonly session: CalculationSession;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
}

export interface TalentParameterOps {
  actor(selector: CalculationActorSelector, frame: RuntimeReadFrame, origin: TraceOrigin): string | EvaluatedValue;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent?: boolean): EvaluatedValue;
  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible?: boolean): EvaluatedValue;
}

export interface TalentParameterReaderHost {
  readonly context: CombatContext;
  readonly actors: ReadonlyMap<string, CombatContext['actors'][number]>;
  readonly hasSkillLevelBonus: boolean;
  readonly session: CalculationSession;
  readonly ops: TalentParameterOps;
}

export interface ReadTimeHost {
  readonly events: ReadonlyMap<string, CombatContext['events'][number]>;
  readonly invocation: BoundFormula;
  readonly session: CalculationSession;
  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent?: boolean): EvaluatedValue;
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined;
}

export interface OnFieldCheckHost {
  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined;
}

function validateCaptureOrder(host: ReadTimeHost, origin: TraceOrigin, slot: string, event: CombatContext['events'][number], current: CombatContext['events'][number], capturePhase: RuntimeReadFrame['phase'], framePhase: RuntimeReadFrame['phase']): EvaluatedValue | null {
  const order = eventOrder(event, current);
  if (order > 0 || order === 0 && capturePhase === 'after' && framePhase === 'before') {
    return host.session.invalid(origin, slot, '/frame/captures', '不得读取未来捕获。', 'invalid-range');
  }
  return null;
}

export function resolveSourceTime(host: ReadTimeHost, frame: RuntimeReadFrame, origin: TraceOrigin, phase: RuntimeReadFrame['phase']): RuntimeReadFrame | EvaluatedValue {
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

export function resolveReadTime(host: ReadTimeHost, at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue {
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

export function readTeamAttribute(
  host: TeamAttributeReaderHost,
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
  host: TeamCountReaderHost,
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

export function readTalentParameter(
  host: TalentParameterReaderHost,
  binding: Extract<CalculationBinding, { kind: 'talent-parameter' }>,
  frame: RuntimeReadFrame,
  origin: TraceOrigin,
  depth: number,
  silentMissing: boolean,
): EvaluatedValue {
  const actorId = host.ops.actor(binding.actor, frame, origin);
  if (typeof actorId !== 'string') return actorId;
  const actor = host.actors.get(actorId)!;
  if (actor.ascension === null && !actor.talents.length) return host.ops.missing(origin, binding.parameterId, binding.type, 'actor-build', silentMissing);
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
    const bonus = host.ops.attribute(skillLevelBonus, actorId, frame, depth + 1);
    if (bonus.state !== 'known') return bonus;
    if (bonus.value.kind !== 'quantity' || !Number.isInteger(bonus.value.value)) {
      return host.session.invalid(origin, binding.parameterId, pointer(), '临时天赋加级必须为整数。', 'invalid-range');
    }
    const offset = bonus.value.value;
    if (offset) rank = { level: talent.level + offset, upperLevel: talent.upperLevel === undefined ? undefined : talent.upperLevel + offset };
  }
  const value = talentCurveValue(parameter.values, rank, (a, b) => a?.kind === b?.kind && a?.value === b?.value);
  if (value === undefined && rank.upperLevel) return host.ops.missing(origin, binding.skillId + '.teamTalentLevel', binding.type, actorId, silentMissing);
  if (value == null || !parameter?.type) return host.ops.missing(origin, binding.skillId + '.' + binding.parameterId, binding.type, actorId, silentMissing);
  return host.ops.readFact(origin, binding.parameterId, binding.type, actorId, { value, provenance: 'derived', sourceRefs: talent.sourceRefs }, silentMissing);
}

export function hasMultipleOnField(evaluator: OnFieldCheckHost, context: CombatContext, frame: RuntimeReadFrame): boolean {
  return context.actors.filter(actor => {
    const value = evaluator.scopedFact({ kind: 'actor', id: actor.id }, 'onField', frame)?.value;
    return value?.kind === 'boolean' && value.value;
  }).length > 1;
}
