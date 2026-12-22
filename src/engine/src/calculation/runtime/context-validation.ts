import { calculationJsonPointer, definitionKey, valueMatchesType, type CalculationDiagnostic, type CombatContext, type CombatFrame } from '@leyline/schema';
import type { CompiledData } from '../core/compile';
import type { FormulaEvaluationOptions } from '../core/interpret';
import type { CalculationSession } from '../core/session';
import { effectRecipientMatches, eventOrder, hitMatches, instanceActive, type RuntimeEffectInstance } from './effects';

/** Validate supplied causal records without inventing additional actions or damage occurrences. */
function validateCalculationEvents(context: CombatContext): CalculationDiagnostic[] {
  const diagnostics: CalculationDiagnostic[] = [], events = new Map(context.events.map(event => [event.id, event]));
  const edges = new Map<string, string[]>(), degree = new Map(context.events.map(event => [event.id, 0]));
  for (const [index, event] of context.events.entries()) for (const sourceId of event.sourceEventIds) {
    const source = events.get(sourceId)!, order = eventOrder(source, event);
    if (order !== null && order >= 0) diagnostics.push({ code: 'invalid-range', jsonPointer: `/events/${index}/sourceEventIds`, severity: 'error', eventId: event.id, affectedOutputIds: [], message: '来源事件必须先于派生事件。' });
    const outgoing = edges.get(sourceId) ?? []; outgoing.push(event.id); edges.set(sourceId, outgoing);
    degree.set(event.id, degree.get(event.id)! + 1);
  }
  const ready = context.events.filter(event => degree.get(event.id) === 0).map(event => event.id);
  for (let index = 0; index < ready.length; index++) for (const next of edges.get(ready[index]) ?? []) {
    degree.set(next, degree.get(next)! - 1);
    if (degree.get(next) === 0) ready.push(next);
  }
  if (ready.length !== context.events.length) diagnostics.push({ code: 'cycle', jsonPointer: '/events', severity: 'error', affectedOutputIds: [], message: '事件来源存在依赖循环。' });
  return diagnostics;
}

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
  const actorIds = new Set(context.actors.map(actor => actor.id));
  const targetIds = new Set(context.targets.map(target => target.id));
  for (const [i,event] of context.events.entries()) {
    for (const { subject } of event.subjectFacts ?? []) {
      if (subject.kind === 'actor' && !actorIds.has(subject.id) || subject.kind === 'target' && !targetIds.has(subject.id)) {
        report('stale-reference', '/context/events/' + i + '/subjectFacts', '事实的主体不在当前队伍或目标中。');
      }
    }
    for (const state of Object.values(event.derivedStates ?? {})) for (const actor of Object.keys(state)) {
      if (!actorIds.has(actor)) report('stale-reference', '/context/events/' + i, '推导状态引用了无效的队员。');
    }
  }
  for (const [index, actor] of context.actors.entries()) {
    const keys = actor.effects.map(definitionKey);
    if (new Set(keys).size !== keys.length) report('conflicting-definition', `/context/actors/${index}/effects`, '队员效果身份重复。');
    if (keys.some(key => !data.effects.has(key))) report('stale-reference', `/context/actors/${index}/effects`, '队员效果缺少精确版本。');
    for (const talent of actor.talents) for (const parameter of talent.parameters) if (parameter.type && parameter.values.some(value => value !== null && !valueMatchesType(value, parameter.type!))) report('unit-mismatch', `/context/actors/${index}/talents`, '技能参数类型或单位不匹配。');
  }
  return { diagnostics, sources };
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
  instances: readonly RuntimeEffectInstance[],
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
      return effect.application !== 'always'
        && hitMatches(effect.appliesTo, frame.hit) !== false
        && (!instance.buffInterval?.recipientId || frame.recipientId === instance.buffInterval.recipientId)
        && effectRecipientMatches(recipient, instance.owner.id, frame.recipientId, actors.get(frame.recipientId)?.identity, recipientActor) !== false
        && instanceActive(instance, event, frame.phase) !== false;
    });
    if (!applicable) return '效果适用事实的对象、命中类型、顺序或时效不符合声明。';
  }
  return null;
}
