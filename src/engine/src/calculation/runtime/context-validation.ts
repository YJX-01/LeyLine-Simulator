import { calculationJsonPointer, definitionKey, valueMatchesType, type CalculationDiagnostic, type CalculationFact, type CombatContext, type CombatFrame } from '@leyline/schema';
import type { CompiledData } from '../core/compile';
import type { FormulaEvaluationOptions } from '../core/interpret';
import type { CalculationSession } from '../core/session';
import { effectRecipientMatches, eventOrder, hitMatches, instanceActive, stackExpiryUncertain, type EffectInstance } from './effects';
import { validateCalculationEvents } from './events';

const firstOwn = <T>(primary: Record<string, T>, secondary: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(primary, key) ? primary[key] : Object.hasOwn(secondary, key) ? secondary[key] : undefined;

export function validateContextDefinitions(data: CompiledData, context: CombatContext): { diagnostics: CalculationDiagnostic[]; sources: ReadonlySet<string> } {
  const diagnostics = validateCalculationEvents(context), sources = new Set<string>(), contents = new Map<string, string>();
  const report = (code: CalculationDiagnostic['code'], pointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer: pointer, message, affectedOutputIds: [] });
  for (const source of [...data.sources, ...context.sources]) {
    const content = JSON.stringify(source, Object.keys(source).sort());
    if (contents.has(source.id) && contents.get(source.id) !== content) report('conflicting-definition', '/context/sources', '相同来源身份对应不同内容。');
    contents.set(source.id, content); sources.add(source.id);
  }
  const facts = [...context.actors.flatMap(actor => [...Object.values(actor.inputs), ...Object.values(actor.facts)]),
    ...context.targets.flatMap(target => [...Object.values(target.inputs), ...Object.values(target.facts)]), ...Object.values(context.team.inputs), ...Object.values(context.team.facts),
    ...context.events.flatMap(event => Object.values(event.facts)), ...context.factIntervals.flatMap(interval => Object.values(interval.facts)),
    ...(context.stateFrames ?? []).flatMap(entry => Object.values(entry.facts))];
  const actorIds = new Set(context.actors.map(actor => actor.id));
  const targetIds = new Set(context.targets.map(target => target.id));
  for (const [i,event] of context.events.entries()) {
    for (const { subject, values } of event.subjectFacts ?? []) {
      if (subject.kind === 'actor' && !actorIds.has(subject.id) || subject.kind === 'target' && !targetIds.has(subject.id)) {
        report('stale-reference', '/context/events/' + i + '/subjectFacts', '事实的主体不在当前队伍或目标中。');
      }
      facts.push(...Object.values(values));
    }
    for (const state of Object.values(event.derivedStates ?? {})) for (const [actor, values] of Object.entries(state)) {
      if (!actorIds.has(actor)) report('stale-reference', '/context/events/' + i, '推导状态引用了无效的队员。');
      facts.push(...Object.values(values));
    }
  }
  if (!factsHaveSources(facts, sources)) report('missing-dependency', '/context', '事实缺少来源记录。');
  for (const [index, actor] of context.actors.entries()) {
    if (actor.identity?.sourceRefs.some(source => !sources.has(source))) report('missing-dependency', `/context/actors/${index}/identity`, '队员元素身份缺少来源记录。');
    if (actor.talents.some(talent => talent.sourceRefs.some(source => !sources.has(source)))) report('missing-dependency', `/context/actors/${index}/talents`, '技能参数缺少来源记录。');
    const keys = actor.effects.map(definitionKey);
    if (new Set(keys).size !== keys.length) report('conflicting-definition', `/context/actors/${index}/effects`, '队员效果身份重复。');
    if (keys.some(key => !data.effects.has(key))) report('stale-reference', `/context/actors/${index}/effects`, '队员效果缺少精确版本。');
    for (const talent of actor.talents) for (const parameter of talent.parameters) if (parameter.type && parameter.values.some(value => value !== null && !valueMatchesType(value, parameter.type!))) report('unit-mismatch', `/context/actors/${index}/talents`, '技能参数类型或单位不匹配。');
  }
  return { diagnostics, sources };
}
export function factsHaveSources(facts: readonly CalculationFact[], sources: ReadonlySet<string>): boolean {
  return facts.every(fact => fact.sourceRefs.every(source => sources.has(source)));
}

export function frameFactsHaveSources(frame: CombatFrame, sources: ReadonlySet<string>): boolean {
  return factsHaveSources([...Object.values(frame.facts), ...frame.factOverrides.flatMap(override => Object.values(override.facts))], sources);
}

export function bindingFrameRefsValid(context: CombatContext, frame: CombatFrame): boolean {
  return [frame.ownerId, frame.recipientId, ...frame.contributorId ? [frame.contributorId] : []].every(id => context.actors.some(actor => actor.id === id))
    && context.events.some(event => event.id === frame.eventId)
    && context.targets.some(target => target.id === frame.targetId);
}

export function applyLimits(session: CalculationSession, limits?: FormulaEvaluationOptions['limits']): boolean {
  for (const name of ['visits', 'depth', 'trace'] as const) {
    const requested = limits?.[name];
    if (requested !== undefined) {
      if (!Number.isSafeInteger(requested) || requested < (name === 'trace' ? 2 : 1) || requested > session.limits[name]) return false;
      session.limits[name] = requested;
    }
  }
  return true;
}

export function frameRefsValid(context: CombatContext, frame: CombatFrame): boolean {
  const actors = new Set(context.actors.map(actor => actor.id));
  const events = new Set(context.events.map(event => event.id));
  return [frame.ownerId, frame.recipientId, ...frame.contributorId ? [frame.contributorId] : []].every(id => actors.has(id))
    && context.targets.some(target => target.id === frame.targetId) && events.has(frame.eventId)
    && (frame.sourceEventId === null || events.has(frame.sourceEventId))
    && Object.values(frame.actorFacts).every(id => id === null || actors.has(id));
}

export function collectParseDiagnostics(
  entries: readonly (readonly [string, { success: true } | { success: false; error: { issues: readonly { path: PropertyKey[]; message: string }[] } } | null])[],
): CalculationDiagnostic[] {
  const details: CalculationDiagnostic[] = [];
  for (const [prefix, parsed] of entries) {
    if (parsed && !parsed.success) {
      for (const issue of parsed.error.issues) {
        details.push({
          code: 'invalid-range',
          severity: 'error',
          affectedOutputIds: [],
          jsonPointer: '/' + prefix + calculationJsonPointer(issue.path),
          message: issue.message,
        });
      }
    }
  }
  return details;
}

export function validateRuntimeFrame(
  context: CombatContext,
  actors: ReadonlyMap<string, CombatContext['actors'][number]>,
  targets: ReadonlyMap<string, CombatContext['targets'][number]>,
  events: ReadonlyMap<string, CombatContext['events'][number]>,
  instances: readonly EffectInstance[],
  frame: CombatFrame,
): string | null {
  if (frame.factOverrides.some(override => override.subject.kind !== 'team' && !(override.subject.kind === 'actor' ? actors : targets).has(override.subject.id))) {
    return '状态覆盖引用已失效。';
  }
  if (context.effectRevisions?.some(revision => !instances.some(instance => instance.id === revision.instanceId))) {
    return '效果修订引用已失效。';
  }
  for (const application of frame.applications) {
    const modifiers = instances.filter(instance => instance.id === application.instanceId);
    if (!modifiers.length) return '效果适用事实引用已失效。';
    const event = events.get(frame.eventId)!;
    const applicable = modifiers.some(instance => {
      const { definition: effect, source } = instance, { recipient } = effect;
      const recipientActor = recipient.role === 'fact-actor'
        ? (instance.buffInterval?.recipientId ?? firstOwn(instance.owner.actorFacts, frame.actorFacts, recipient.input))
        : undefined;
      return (effect.application !== 'always' || stackExpiryUncertain(instance, event.timeMs))
        && hitMatches(effect.appliesTo, frame.hit) !== false
        && (!instance.buffInterval?.recipientId || frame.recipientId === instance.buffInterval.recipientId)
        && effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, actors.get(frame.recipientId)?.identity, recipientActor) !== false
        && (!source || eventOrder(source, event, Boolean(context.defaultResolution)) !== null)
        && instanceActive(instance, event, frame.phase, Boolean(context.defaultResolution)) !== false;
    });
    if (!applicable) return '效果适用事实的对象、命中类型、顺序或时效不符合声明。';
  }
  return null;
}
