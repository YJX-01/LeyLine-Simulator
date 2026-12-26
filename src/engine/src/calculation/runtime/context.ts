import { absorbedElements, resolveHitElement } from '@leyline/schema/hit-bindings';
import {
  aggregateRequestSchema,
  boundAggregateRequestSchema,
  boundFormulaSchema,
  calculationBindingSchema,
  calculationJsonPointer,
  calculationSelectionSchema,
  combatContextSchema,
  combatFrameSchema,
  damageQuerySchema,
  definitionKey,
  inspectCalculationStructure,
  inventoryAllocationsSchema,
  partyInfusionFact,
  selectedPartyInfusion,
  valueMatchesType,
  type AggregateEvaluation,
  type AggregateRequest,
  type BoundFormula,
  type CalculationBinding,
  type CalculationDiagnostic,
  type CalculationDiagnosticCode,
  type CalculationFeasibility,
  type CalculationTraceNode,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
  type FormulaEvaluation,
  type RequiredInput,
  type StructuredBuild,
  type StructuredDamageEvaluation,
  type StructuredDamageOutput,
  type Value,
  type findBuildHit,
} from '@leyline/schema';
import {
  calculationBudgets,
  compiledData,
  validateBinding,
  validateBoundFormula,
  type CompiledCalculation,
  type CompiledData,
} from '../core/compile';
import { CalculationSession, evaluateFormula, type FormulaEvaluationOptions } from '../core/interpret';
import {
  BoundEvaluator,
  emptyExcluded,
  fastDefinitionKey,
  firstOwn,
  hasMultipleOnField,
  originOf,
  type BoundAttributeReader,
} from './bound-evaluator';
import { resolveInvocationPredicateGate, type RuntimeReadFrame } from './effect-resolution';
import {
  effectRecipientMatches,
  eventOrder,
  hitMatches,
  instanceActive,
  type RuntimeEffectInstance,
} from './effects';

export type { BoundAttributeReader } from './bound-evaluator';

// ---------------------------------------------------------------------------
// Context & frame validation
// ---------------------------------------------------------------------------

/** Validate supplied causal records without inventing additional actions or damage occurrences. */
function validateCalculationEvents(context: CombatContext): CalculationDiagnostic[] {
  const diagnostics: CalculationDiagnostic[] = [], events = new Map(context.events.map(event => [event.id, event]));
  const edges = new Map<string, string[]>(), degree = new Map(context.events.map(event => [event.id, 0]));
  for (const [index, event] of context.events.entries()) for (const sourceId of event.sourceEventIds) {
    const source = events.get(sourceId)!, order = eventOrder(source, event);
    if (order !== null && order >= 0) diagnostics.push({ code: 'invalid-range', jsonPointer: `/events/${index}/sourceEventIds`, severity: 'error', eventId: event.id, affectedOutputIds: [], message: '来源事件必须先于派生事件。' });
    const outgoing = edges.get(sourceId) ?? [];
    outgoing.push(event.id);
    edges.set(sourceId, outgoing);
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

export function validateContextDefinitions(data: CompiledData, context: CombatContext): { diagnostics: CalculationDiagnostic[]; sources: ReadonlySet<string> } {
  const diagnostics = validateCalculationEvents(context), sources = new Set<string>(), contents = new Map<string, string>();
  const report = (code: CalculationDiagnostic['code'], pointer: string, message: string) => diagnostics.push({ code, severity: 'error', jsonPointer: pointer, message, affectedOutputIds: [] });
  for (const source of [...data.sources, ...context.sources]) {
    const content = JSON.stringify(source, Object.keys(source).sort());
    if (contents.has(source.id) && contents.get(source.id) !== content) report('conflicting-definition', '/context/sources', '相同来源身份对应不同内容。');
    contents.set(source.id, content);
    sources.add(source.id);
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
    for (const talent of actor.talents) {
      for (const parameter of talent.parameters) {
        if (parameter.type && parameter.values.some(value => value !== null && !valueMatchesType(value, parameter.type!))) {
          report('unit-mismatch', `/context/actors/${index}/talents`, '技能参数类型或单位不匹配。');
        }
      }
    }
  }
  return { diagnostics, sources };
}

function bindingFrameRefsValid(context: CombatContext, frame: CombatFrame): boolean {
  return [frame.ownerId, frame.recipientId, ...frame.contributorId ? [frame.contributorId] : []].every(id => context.actors.some(actor => actor.id === id))
    && context.events.some(event => event.id === frame.eventId)
    && context.targets.some(target => target.id === frame.targetId);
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
  const actors = new Set(context.actors.map(actor => actor.id));
  const events = new Set(context.events.map(event => event.id));
  return [frame.ownerId, frame.recipientId, ...frame.contributorId ? [frame.contributorId] : []].every(id => actors.has(id))
    && context.targets.some(target => target.id === frame.targetId) && events.has(frame.eventId)
    && (frame.sourceEventId === null || events.has(frame.sourceEventId))
    && Object.values(frame.actorFacts).every(id => id === null || actors.has(id));
}

function collectParseDiagnostics(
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

function validateRuntimeFrame(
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
      const { definition: effect } = instance, { recipient } = effect;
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

// ---------------------------------------------------------------------------
// Bound combat formula & binding evaluation
// ---------------------------------------------------------------------------

/** Panel reads use the same binding evaluator, without selecting a damage output or inventing a cast. */
export function evaluateCombatBindings(
  program: CompiledCalculation,
  contextInput: unknown,
  bindingsInput: Record<string, CalculationBinding>,
  frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> & { excludeOffPanel?: boolean } = {},
): FormulaEvaluation {
  const reference: DefinitionRef = { namespace: 'builtin', id: 'runtime.attribute-read' };
  const session = new CalculationSession(reference);
  const fail = (message: string): FormulaEvaluation => session.finish({ invalid: session.invalid(undefined, 'attributes', '/context', message, 'invalid-range') });
  if ([contextInput, bindingsInput, frameInput].some(value => inspectCalculationStructure(value).length)) return fail('属性读取结构无效。');
  const data = compiledData(program);
  const context = combatContextSchema.safeParse(contextInput);
  const frame = combatFrameSchema.safeParse(frameInput);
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

export function evaluateBoundFormula(
  program: CompiledCalculation,
  contextInput: unknown,
  invocationInput: unknown,
  frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> = {},
): FormulaEvaluation {
  return interpretBoundFormula(program, contextInput, invocationInput, frameInput, options);
}

/** Query orchestration may reuse its owned, already validated context without reparsing it per output. */
export function interpretBoundFormula(
  program: CompiledCalculation,
  contextInput: unknown,
  invocationInput: unknown,
  frameInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> & {
    outputs?: readonly string[];
    readBindings?: Record<string, CalculationBinding>;
    attributeReader?: BoundAttributeReader;
  } = {},
  prepared?: { context: CombatContext; validation: ReturnType<typeof validateContextDefinitions> },
): FormulaEvaluation {
  const parsedInvocation = inspectCalculationStructure(invocationInput).length ? null : boundFormulaSchema.safeParse(invocationInput);
  const reference = parsedInvocation?.success ? parsedInvocation.data.formula : { namespace: 'builtin', id: 'invalid' };
  const session = new CalculationSession(reference);
  const data = compiledData(program);
  const invalid = (message: string, diagnostics: CalculationDiagnostic[] = []): FormulaEvaluation => {
    diagnostics.forEach(diagnostic => session.report(diagnostic.code, diagnostic.jsonPointer, diagnostic.message, diagnostic.nodeId, diagnostic.eventId));
    session.report('invalid-range', '/context', message, 'context');
    return session.finish({ invalid: session.emit(undefined, 'context', [], null, 'invalid', session.diagnostics.map((_, index) => `diagnostic-${index + 1}`)) });
  };
  const structure = [...prepared ? [] : [contextInput], frameInput, invocationInput, ...options.readBindings ? [options.readBindings] : []]
    .flatMap(input => inspectCalculationStructure(input));
  if (structure.length) return invalid('战斗上下文结构无效。', structure);
  const parsedContext = prepared ? { success: true as const, data: prepared.context } : combatContextSchema.safeParse(contextInput);
  const parsedFrame = combatFrameSchema.safeParse(frameInput);
  if (!data || !parsedInvocation?.success || !parsedContext.success || !parsedFrame.success) {
    return invalid('战斗上下文、请求或编译程序无效。', collectParseDiagnostics([['context', parsedContext], ['frame', parsedFrame], ['invocation', parsedInvocation]]));
  }
  const context = parsedContext.data;
  const invocation = parsedInvocation.data;
  const frame = parsedFrame.data;
  const contextValidation = prepared?.validation ?? validateContextDefinitions(data, context);
  if (contextValidation.diagnostics.length) return invalid('上下文依赖无效。', contextValidation.diagnostics);
  if (!applyLimits(session, options.limits)) return invalid('执行预算无效。');
  validateBoundFormula(data, invocation, (code, pointer, message) => session.report(code, pointer, message));
  for (const output of options.outputs ?? []) {
    validateBoundFormula(data, { ...invocation, output }, (code, pointer, message) => session.report(code, pointer, message));
  }
  for (const [key, binding] of Object.entries(options.readBindings ?? {})) {
    validateBinding(data, binding, '/bindings' + calculationJsonPointer([key]), (code, pointer, message) => session.report(code, pointer, message));
  }
  if (frame.hit && !data.damageFamilies.includes(frame.hit.family)) {
    session.report('missing-dependency', '/frame/hit/family', '读取帧引用了未声明的伤害族。');
  }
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
    Object.assign(outputs, result.outputs);
    stages.push(...result.stages);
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
  const reset = () => {
    session.reset();
    evaluator.memo.clear();
    evaluator.active.clear();
  };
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

// ---------------------------------------------------------------------------
// Party infusion & inventory feasibility
// ---------------------------------------------------------------------------

type Hit = NonNullable<ReturnType<typeof findBuildHit>>['hit'];

export function resolveCombatHitElement(program: CompiledCalculation, context: CombatContext, frame: CombatFrame,
  hit: Hit, family: string, normalTalent: boolean, build: StructuredBuild | undefined, builds: Iterable<StructuredBuild>) {
  let infused: boolean | undefined;
  if (hit.infusion?.minConstellation && (build?.constellation ?? 0) < hit.infusion.minConstellation) infused = false;
  else if (hit.infusion) {
    const read = evaluateCombatBindings(program, context, { infused: { kind: 'fact', scope: 'owner', key: hit.infusion.fact, type: { kind: 'boolean' } } }, frame).outputs.infused;
    if (read?.state === 'known' && read.value.kind === 'boolean') infused = read.value.value;
    else infused = false;
  }
  const observed = context.events.find(event => event.id === frame.eventId)?.facts;
  const readFact = (key: string) => (frame.facts[key] ?? observed?.[key])?.value;
  const partyElement = normalTalent && family === 'ordinary' ? selectedPartyInfusion(hit, build?.weapon?.weaponType, builds, readFact(partyInfusionFact), infused) : undefined;
  const teamElements = context.actors.map(actor => actor.identity?.element);
  let elementFact = hit.elementBy ? readFact(hit.elementBy) : undefined;
  if (hit.elementBy && elementFact == null) {
    if (hit.elementBy === 'absorbedElement') {
      const allyElements = context.actors.filter(actor => actor.id !== frame.ownerId).map(actor => actor.identity?.element);
      elementFact = { kind: 'enum', value: absorbedElements.find(element => allyElements.includes(element)) ?? 'none' };
    } else if (hit.elementBy === 'strikingHand') {
      elementFact = { kind: 'enum', value: 'left' };
    }
  }
  const resolved = resolveHitElement(hit, elementFact, teamElements, infused, partyElement);
  const finalElement: ReturnType<typeof resolveHitElement> = resolved.missing
    ? {
      element: resolved.missing === 'partyPriorityElement'
        ? absorbedElements.find(element => teamElements.includes(element)) ?? hit.element
        : resolved.element,
    }
    : resolved;
  return { ...finalElement, missingInfusion: undefined };
}

/** Equipment claims are read-only facts. Detached snapshots never acquire inventory ownership here. */
export function checkInventoryFeasibility(input: unknown): CalculationFeasibility {
  const unknown: CalculationFeasibility = { category: 'inventory-allocation', status: 'unknown', actorIds: [], itemRefs: [], diagnostics: [] };
  if (input === undefined) return unknown;
  const structural = inspectCalculationStructure(input);
  const parsed = structural.length ? null : inventoryAllocationsSchema.safeParse(input);
  if (!parsed?.success) {
    return {
      ...unknown,
      diagnostics: structural.length
        ? structural
        : [{
          code: 'invalid-range',
          severity: 'error',
          jsonPointer: '/inventoryAllocations',
          affectedOutputIds: [],
          message: '装备占用事实结构无效。',
        }],
    };
  }
  const claims = new Map<string, { accountId: string; itemId: string; actorIds: string[] }>();
  let missing = false;
  for (const allocation of parsed.data) for (const item of allocation.artifacts) {
    if (item.inventoryAccountId === null || item.inventoryItemId === null) {
      missing = true;
      continue;
    }
    const key = JSON.stringify([item.inventoryAccountId, item.inventoryItemId]);
    const claim = claims.get(key) ?? { accountId: item.inventoryAccountId, itemId: item.inventoryItemId, actorIds: [] };
    claim.actorIds.push(allocation.actorId);
    claims.set(key, claim);
  }
  const conflicts = [...claims.values()].filter(claim => claim.actorIds.length > 1);
  return { category: 'inventory-allocation', status: conflicts.length ? 'conflict' : missing ? 'unknown' : 'pass',
    actorIds: [...new Set(conflicts.length ? conflicts.flatMap(claim => claim.actorIds) : parsed.data.map(allocation => allocation.actorId))], itemRefs: conflicts,
    diagnostics: conflicts.map(claim => ({ code: 'inventory-conflict', severity: 'error', jsonPointer: '/inventoryAllocations', affectedOutputIds: [],
      message: `库存物品重复占用：${claim.accountId}/${claim.itemId}；队员：${claim.actorIds.join('、')}` })) };
}

// ---------------------------------------------------------------------------
// Aggregates & bound aggregates
// ---------------------------------------------------------------------------

type Override = { contributorId: string; input: string; value: Value };
interface Outcome { id: string; probability: number; bindings: Override[] }
interface AggregateEvaluationOptions { limits?: { visits?: number; depth?: number; trace?: number; probabilityStates?: number } }

/** Rank inside each admissible probability outcome, then sum probabilities. No expected-value ranking shortcut. */
export function evaluateAggregate(program: CompiledCalculation, input: unknown, options: AggregateEvaluationOptions = {}): AggregateEvaluation {
  return interpretAggregate(program, input, options);
}

/** Internal binding bridge. Runtime callbacks belong to engine code and are never read from JSON. */
function interpretAggregate(
  program: CompiledCalculation,
  input: unknown,
  options: AggregateEvaluationOptions = {},
  runtime?: {
    evaluate(contributorId: string, inputs: Record<string, Value | null>, outputs: string[], rank: boolean,
      limits: { visits: number; depth: number; trace: number }): FormulaEvaluation;
  },
): AggregateEvaluation {
  const structuralIssues = inspectCalculationStructure(input);
  const parsed = aggregateRequestSchema.safeParse(structuralIssues.length ? undefined : input);
  const data = compiledData(program);
  const request = parsed.success ? parsed.data : undefined;
  const definition = request ? data?.aggregates.get(definitionKey(request.definition)) : undefined;
  const diagnostics: CalculationDiagnostic[] = [], trace: CalculationTraceNode[] = [], requiredInputs: RequiredInput[] = [];
  const states: AggregateEvaluation['states'] = [];
  const dependencies: string[] = [];
  const identity = definition?.identity ?? request?.definition ?? { namespace: 'builtin', id: 'invalid-aggregate-request' };
  const limits = {
    visits: calculationBudgets.visits as number,
    depth: calculationBudgets.depth as number,
    trace: calculationBudgets.trace as number,
    probabilityStates: calculationBudgets.probabilityStates as number,
  };
  let visits = 0, invalid = false, unknown = false;
  const report = (code: CalculationDiagnosticCode, jsonPointer: string, message: string, partial = false) => {
    diagnostics.push({ code, severity: 'error', jsonPointer, message, affectedOutputIds: ['value'] });
    if (partial || code === 'missing-fact' || code === 'unreviewed-mechanism') unknown = true;
    else invalid = true;
  };
  const finish = (number?: number): AggregateEvaluation => {
    const state = invalid ? 'invalid' : unknown || number === undefined ? 'unknown' : 'known';
    const traceId = `aggregate-${trace.length + 1}`;
    const value: Value | null = state === 'known' ? { kind: 'quantity', unit: 'damage', value: number! } : null;
    trace.push({ id: traceId, kind: 'aggregate', definition: identity, nodeId: 'value', dependencies: [...new Set(dependencies)], value, state, sourceRefs: definition?.sources ?? [] });
    return { execution: state === 'known' ? 'complete' : state === 'unknown' ? 'partial' : 'invalid',
      value: state === 'known' ? { state, value: value!, traceId } : { state, reasons: diagnostics.map((_, index) => `diagnostic-${index + 1}`), traceId },
      states, trace, diagnostics, requiredInputs, work: { visits, traceNodes: trace.length } };
  };
  for (const key of ['visits', 'depth', 'trace', 'probabilityStates'] as const) {
    const value = options.limits?.[key];
    if (value !== undefined) {
      if (!Number.isSafeInteger(value) || value < (key === 'trace' ? 3 : 1) || value > calculationBudgets[key]) {
        report('invalid-range', '/limits/' + key, '聚合预算必须在运行时上限内。');
        return finish();
      }
      limits[key] = value;
    }
  }
  if (structuralIssues.length) {
    for (const issue of structuralIssues) report(issue.code, issue.jsonPointer, issue.message);
    return finish();
  }
  if (!parsed.success) {
    for (const issue of parsed.error.issues) report('invalid-range', calculationJsonPointer(issue.path), issue.message);
    return finish();
  }
  if (!request || !definition || !data) {
    report('missing-dependency', '/definition', '编译程序中缺少聚合的精确版本。');
    return finish();
  }
  if (definition.policy === 'ranked-weighted-sum' && definition.weights!.length < request.contributors.length) {
    report('unsupported-semantics', '/contributors', '贡献者超过规则已声明的权重范围，不能补0或丢弃贡献者。');
    return finish();
  }
  const formula = data.formulas.get(definitionKey(definition.itemFormula))!;
  const checkBinding = (key: string, value: Value | null, pointer: string) => {
    if (runtime) return;
    const spec = Object.hasOwn(formula.definition.inputs, key) ? formula.definition.inputs[key] : undefined;
    if (!spec || value !== null && (!valueMatchesType(value, spec.type) || value.kind === 'quantity'
      && (spec.min !== undefined && value.value < spec.min || spec.max !== undefined && value.value > spec.max))) report('invalid-range', pointer, '贡献者绑定不符合逐人公式签名或范围。');
  };
  for (const [index, contributor] of request.contributors.entries()) {
    for (const [key, value] of Object.entries(contributor.inputs)) checkBinding(key, value, `/contributors/${index}/inputs` + calculationJsonPointer([key]));
    for (const [key, value] of Object.entries(contributor.rankInputs ?? {})) checkBinding(key, value, `/contributors/${index}/rankInputs` + calculationJsonPointer([key]));
  }
  const probability = request.probability;
  if (probability.kind === 'independent') for (const [index, variable] of probability.variables.entries()) {
    if (variable.probability === null) {
      report('missing-fact', `/probability/variables/${index}/probability`, '独立随机变量的概率尚未明确。');
      requiredInputs.push({ key: variable.id, type: { kind: 'quantity', unit: 'scalar' }, scope: 'probability', requiredBy: ['value'], min: 0, max: 1, sourceRefs: definition.sources });
    }
    for (const binding of variable.bindings) {
      checkBinding(binding.input, binding.yes, `/probability/variables/${index}`);
      checkBinding(binding.input, binding.no, `/probability/variables/${index}`);
    }
  }
  if (probability.kind === 'joint') for (const [index, state] of probability.states.entries()) for (const binding of state.bindings) checkBinding(binding.input, binding.value, `/probability/states/${index}`);
  if (invalid || unknown) return finish();
  let outcomes: Outcome[] = [{ id: 'fixed', probability: 1, bindings: [] }];
  if (probability.kind === 'joint') outcomes = probability.states.filter(state => state.probability > 0);
  if (probability.kind === 'independent') for (const variable of probability.variables) {
    const expanded: Outcome[] = [];
    for (const outcome of outcomes) for (const yes of [false, true]) {
      if (++visits > limits.visits) {
        report('budget', '/probability', '概率展开超过总访问预算。');
        return finish();
      }
      const chance = yes ? variable.probability! : 1 - variable.probability!;
      if (chance === 0) continue;
      const combined = outcome.probability * chance;
      if (combined === 0) {
        report('arithmetic', '/probability', '概率乘积下溢，无法声称精确期望。');
        return finish();
      }
      expanded.push({ id: outcome.id + ':' + variable.id + '=' + String(yes), probability: combined,
        bindings: [...outcome.bindings, ...variable.bindings.map(binding => ({ contributorId: binding.contributorId, input: binding.input, value: yes ? binding.yes : binding.no }))] });
      if (expanded.length > limits.probabilityStates) {
        report('budget', '/probability', '精确概率状态数超过预算。');
        return finish();
      }
    }
    outcomes = expanded;
  }
  if (outcomes.length > limits.probabilityStates) {
    report('budget', '/probability', '精确概率状态数超过预算。');
    return finish();
  }
  const evaluate = (contributorId: string, inputs: Record<string, Value | null>, outputs: string[], prefix: string, rank = false): FormulaEvaluation | undefined => {
    const availableVisits = limits.visits - visits, availableTrace = limits.trace - trace.length - 1;
    if (availableVisits < 1 || availableTrace < 2) {
      report('budget', '', '聚合已达到共享访问或追踪预算。');
      return undefined;
    }
    const itemLimits = { visits: availableVisits, depth: limits.depth, trace: availableTrace };
    const result = runtime ? runtime.evaluate(contributorId, inputs, outputs, rank, itemLimits)
      : evaluateFormula(program, definition.itemFormula, inputs, { outputs, limits: itemLimits });
    visits += result.work.visits;
    const offset = diagnostics.length;
    const rebase = (reason: string) => reason.replace(/^diagnostic-(\d+)$/, (_, index: string) => `diagnostic-${offset + Number(index)}`);
    const rebaseValue = (value: EvaluatedValue): EvaluatedValue => value.state === 'known' ? { ...value, traceId: prefix + value.traceId }
      : { ...value, traceId: prefix + value.traceId, reasons: value.reasons.map(rebase) };
    trace.push(...result.trace.map(node => ({ ...node, id: prefix + node.id, dependencies: node.dependencies.map(id => prefix + id) })));
    diagnostics.push(...result.diagnostics.map(diagnostic => ({ ...diagnostic, affectedOutputIds: ['value'] })));
    requiredInputs.push(...result.requiredInputs.map(required => ({ ...required, scope: prefix + required.scope, requiredBy: ['value'] })));
    if (result.execution === 'invalid') invalid = true;
    else if (result.execution === 'partial') unknown = true;
    return { ...result, outputs: Object.fromEntries(Object.entries(result.outputs).map(([key, value]) => [key, rebaseValue(value)])) };
  };
  const number = (value: EvaluatedValue | undefined): number | undefined => value?.state === 'known' && value.value.kind === 'quantity' && value.value.unit === 'damage' ? value.value.value : undefined;
  const fixedRanks = new Map<string, number | undefined>();
  if (definition.policy === 'ranked-weighted-sum' && definition.rankMetric.at === 'fixed') for (const [index, contributor] of request.contributors.entries()) {
    if (!contributor.rankInputs) {
      report('missing-fact', `/contributors/${index}/rankInputs`, '固定排序依据需要明确的独立输入。');
      continue;
    }
    const result = evaluate(contributor.id, contributor.rankInputs, [definition.rankMetric.output], `rank:c${index}:`, true);
    fixedRanks.set(contributor.id, number(result?.outputs[definition.rankMetric.output]));
    if (result) dependencies.push(result.outputs[definition.rankMetric.output].traceId);
  }
  let expectation = 0;
  for (const [stateIndex, outcome] of outcomes.entries()) {
    const values: { contributorId: string; value: number; rankMetric: number; weight: number }[] = [];
    for (const [index, contributor] of request.contributors.entries()) {
      const inputs = Object.fromEntries([...Object.entries(contributor.inputs), ...outcome.bindings.filter(binding => binding.contributorId === contributor.id).map(binding => [binding.input, binding.value] as const)]);
      const requested = [definition.itemOutput, ...(definition.policy === 'ranked-weighted-sum' && definition.rankMetric.at === 'realized' ? [definition.rankMetric.output] : [])];
      const result = evaluate(contributor.id, inputs, requested, `s${stateIndex}:c${index}:`);
      if (!result) break;
      const value = number(result.outputs[definition.itemOutput]);
      const rankMetric = definition.policy === 'sum' ? value : definition.rankMetric.at === 'fixed' ? fixedRanks.get(contributor.id) : number(result.outputs[definition.rankMetric.output]);
      dependencies.push(...Object.values(result.outputs).map(value => value.traceId));
      if (value !== undefined && rankMetric !== undefined) values.push({ contributorId: contributor.id, value, rankMetric, weight: 1 });
    }
    let total: number | null = null;
    if (values.length === request.contributors.length) {
      let ambiguous = false;
      if (definition.policy === 'ranked-weighted-sum') {
        values.sort((a, b) => {
          visits++;
          return b.rankMetric - a.rankMetric || (a.contributorId < b.contributorId ? -1 : a.contributorId > b.contributorId ? 1 : 0);
        });
        for (let start = 0; start < values.length;) {
          let end = start + 1, unequalValues = false, unequalWeights = false;
          while (end < values.length && values[end].rankMetric === values[start].rankMetric) {
            unequalValues ||= values[end].value !== values[start].value;
            unequalWeights ||= definition.weights![end] !== definition.weights![start];
            visits++;
            end++;
          }
          if (unequalValues && unequalWeights) ambiguous = true;
          start = end;
        }
      }
      if (ambiguous) {
        report('unsupported-semantics', '/contributors', '排序指标并列但贡献与名次权重不同，缺少来源裁定，不能按身份分配权重。', true);
        // Keep component traces, without publishing an invented ranking or weighted subtotal.
        values.length = 0;
      } else {
        total = values.reduce((sum, value, index) => {
          value.weight = definition.policy === 'sum' ? 1 : definition.weights![index];
          return sum + value.value * value.weight;
        }, 0);
        visits += values.length;
        expectation += outcome.probability * total;
        if (!Number.isFinite(total) || !Number.isFinite(expectation)) report('arithmetic', '/contributors', '聚合伤害运算溢出。');
      }
    } else if (!invalid) unknown = true;
    states.push({ id: outcome.id, probability: outcome.probability, ranking: values, value: total });
    if (visits > limits.visits) {
      report('budget', '', '聚合排序或加权超过总访问预算。');
      break;
    }
    if (invalid) break;
  }
  return finish(expectation);
}

/** Resolve every contributor against its own build, then rank separately inside each probability state. */
export function evaluateBoundAggregate(program: CompiledCalculation, contextInput: unknown, input: unknown, options: AggregateEvaluationOptions & { attributeReader?: BoundAttributeReader } = {}): AggregateEvaluation {
  const fallback = { namespace: 'builtin', id: 'runtime.bound-aggregate' };
  const structure = [contextInput, input].flatMap(value => inspectCalculationStructure(value));
  const parsed = boundAggregateRequestSchema.safeParse(structure.length ? undefined : input);
  const session = new CalculationSession(parsed.success ? parsed.data.definition : fallback), requiredInputs: RequiredInput[] = [];
  const finish = (value: EvaluatedValue): AggregateEvaluation => {
    const result = session.finish({ value });
    return { execution: result.execution, value, states: [], diagnostics: result.diagnostics, trace: result.trace,
      requiredInputs: [...result.requiredInputs, ...requiredInputs], work: result.work };
  };
  const invalid = (code: CalculationDiagnosticCode, pointer: string, message: string) => finish(session.invalid(undefined, 'value', pointer, message, code));
  if (structure.length) return invalid(structure[0].code, structure[0].jsonPointer, structure[0].message);
  if (!parsed.success) return invalid('invalid-range', calculationJsonPointer(parsed.error.issues[0].path), parsed.error.issues[0].message);
  const request = parsed.data, data = compiledData(program), parsedContext = combatContextSchema.safeParse(contextInput);
  if (!data || !parsedContext.success) return invalid('invalid-range', '/context', '聚合上下文或编译程序无效。');
  const definition = data.aggregates.get(definitionKey(request.definition));
  if (!definition) return invalid('missing-dependency', '/definition', '缺少聚合的精确版本。');
  for (const key of ['visits', 'depth', 'trace', 'probabilityStates'] as const) {
    const limit = options.limits?.[key];
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < (key === 'trace' ? 3 : 1) || limit > calculationBudgets[key])) return invalid('invalid-range', '/limits/' + key, '聚合预算无效。');
    if (key !== 'probabilityStates' && limit !== undefined) session.limits[key] = limit;
  }
  const context = parsedContext.data, validation = validateContextDefinitions(data, context);
  if (validation.diagnostics.length) return invalid(validation.diagnostics[0].code, validation.diagnostics[0].jsonPointer, validation.diagnostics[0].message);
  const contributors = new Map(request.contributors.map(contributor => [contributor.id, contributor]));
  const actorIds = new Set(context.actors.map(actor => actor.id)), eventIds = new Set(context.events.map(event => event.id)), targetIds = new Set(context.targets.map(target => target.id));
  for (const [index, contributor] of request.contributors.entries()) {
    if (!actorIds.has(contributor.id) || [contributor.frame, ...contributor.rankFrame ? [contributor.rankFrame] : []].some(frame =>
      !eventIds.has(frame.eventId) || !targetIds.has(frame.targetId) || frame.sourceEventId !== null && !eventIds.has(frame.sourceEventId)
      || Object.values(frame.actorFacts).some(id => id !== null && !actorIds.has(id)))) return invalid('stale-reference', `/contributors/${index}/frame`, '贡献者读取帧引用已失效。');
    if (definitionKey(contributor.invocation.formula) !== definitionKey(definition.itemFormula)
      || contributor.invocation.output !== definition.itemOutput) {
      return invalid('conflicting-definition', `/contributors/${index}/invocation`, '贡献者公式及输出须与聚合定义一致。');
    }
    validateBoundFormula(data, contributor.invocation, (code, pointer, message) => session.report(code, `/contributors/${index}` + pointer, message));
  }
  if (session.diagnostics.length) return invalid(session.diagnostics[0].code, session.diagnostics[0].jsonPointer, session.diagnostics[0].message);
  for (const [index, contributor] of request.contributors.entries()) {
    if (contributor.qualified === null) return finish(session.missing(undefined, 'qualified', { kind: 'boolean' }, 'contributor:' + contributor.id, `/contributors/${index}/qualified`));
    if (!contributor.qualified) return invalid('conflicting-definition', `/contributors/${index}/qualified`, '不符合资格的角色不能列入反应贡献者。');
  }
  const absorb = (result: FormulaEvaluation, prefix: string): FormulaEvaluation['outputs'] => {
    const offset = session.diagnostics.length;
    const reason = (id: string) => id.replace(/^diagnostic-(\d+)$/, (_, index: string) => `diagnostic-${offset + Number(index)}`);
    session.visits += result.work.visits;
    session.trace.push(...result.trace.map(node => ({ ...node, id: prefix + node.id, dependencies: node.dependencies.map(id => prefix + id) })));
    session.diagnostics.push(...result.diagnostics.map(diagnostic => ({ ...diagnostic, affectedOutputIds: ['value'] })));
    requiredInputs.push(...result.requiredInputs.map(required => ({ ...required, scope: prefix + required.scope, requiredBy: ['value'] })));
    return Object.fromEntries(Object.entries(result.outputs).map(([key, value]) => [key, value.state === 'known' ? { ...value, traceId: prefix + value.traceId }
      : { ...value, traceId: prefix + value.traceId, reasons: value.reasons.map(reason) }]));
  };
  const probabilityDependencies: string[] = [];
  let probability: AggregateRequest['probability'] = { kind: 'fixed' };
  if (request.probability.kind === 'joint') probability = { ...request.probability, states: request.probability.states.map(state => ({ ...state,
    bindings: state.bindings.map(({ fact, ...binding }) => ({ ...binding, input: fact })) })) };
  if (request.probability.kind === 'independent') {
    const variables: Extract<AggregateRequest['probability'], { kind: 'independent' }>['variables'] = [];
    for (const [index, variable] of request.probability.variables.entries()) {
      let chance: number | null = null;
      if (variable.probability) {
        const contributor = contributors.get(variable.probability.contributorId)!;
        const visits = session.limits.visits - session.visits, trace = session.limits.trace - session.trace.length - 1;
        if (visits < 1 || trace < 2) return finish(session.budget(undefined, 'probability', '概率读取达到共享预算。', trace < 2));
        const result = interpretBoundFormula(program, context, contributor.invocation, contributor.frame,
          { readBindings: { probability: variable.probability.binding }, limits: { visits, depth: session.limits.depth, trace }, attributeReader: options.attributeReader }, { context, validation });
        const values = absorb(result, `p${index}:`), value = values.probability ?? values.invalid;
        if (!value || value.state !== 'known') return value ? finish(value) : invalid('invalid-range', '/probability', '概率读取无效。');
        if (value.value.kind !== 'quantity' || value.value.unit !== 'scalar') return invalid('unit-mismatch', `/probability/variables/${index}`, '概率必须为无量纲数量。');
        if (variable.probability.kind === 'probability' && (value.value.value < 0 || value.value.value > 1)) return invalid('invalid-range', `/probability/variables/${index}`, '概率必须位于0至1之间。');
        chance = variable.probability.kind === 'crit-rate' ? Math.max(0, Math.min(1, value.value.value)) : value.value.value;
        const exhausted = session.enter({ definition, pointer: '/probability' }, variable.id, 1);
        if (exhausted) return finish(exhausted);
        const clamped = session.known({ definition, pointer: '/probability' }, variable.id, { kind: 'quantity', unit: 'scalar', value: chance }, [value.traceId]);
        if (clamped.state !== 'known') return finish(clamped);
        probabilityDependencies.push(clamped.traceId);
      }
      variables.push({ id: variable.id, probability: chance, bindings: variable.bindings.map(({ fact, ...binding }) => ({ ...binding, input: fact })) });
    }
    probability = { kind: 'independent', variables };
  }
  const visits = session.limits.visits - session.visits, trace = session.limits.trace - session.trace.length - 2;
  if (visits < 1 || trace < 3) return finish(session.budget(undefined, 'aggregate', '贡献者求值达到共享预算。', trace < 3));
  const result = interpretAggregate(program, { definition: request.definition, contributors: request.contributors.map(contributor => ({ id: contributor.id,
    inputs: {}, ...contributor.rankFrame ? { rankInputs: {} } : {} })), probability },
  { limits: { visits, depth: session.limits.depth, trace, ...options.limits?.probabilityStates !== undefined ? { probabilityStates: options.limits.probabilityStates } : {} } }, {
    evaluate(id, inputs, outputs, rank, limits) {
      const contributor = contributors.get(id)!, original = rank ? contributor.rankFrame! : contributor.frame;
      const frame: CombatFrame = { ...original, facts: { ...original.facts,
        ...Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, { value, provenance: 'derived' as const, sourceRefs: definition.sources }])) } };
      return interpretBoundFormula(program, context, contributor.invocation, frame, { outputs, limits, attributeReader: options.attributeReader }, { context, validation });
    },
  });
  const { value } = absorb({ ...result, outputs: { value: result.value }, stages: [] }, 'aggregate:');
  const combined = session.emit({ definition, pointer: '' }, 'value', [value.traceId, ...probabilityDependencies],
    value.state === 'known' ? value.value : null, value.state, value.state === 'known' ? [] : value.reasons, 'aggregate');
  return {
    ...result,
    execution: combined.state === 'known' ? 'complete' : combined.state === 'unknown' ? 'partial' : 'invalid',
    value: combined,
    diagnostics: session.diagnostics,
    trace: session.trace,
    requiredInputs,
    work: { visits: session.visits, traceNodes: session.trace.length },
  };
}

// ---------------------------------------------------------------------------
// Damage queries & selection
// ---------------------------------------------------------------------------

function absorb(session: CalculationSession, result: FormulaEvaluation | AggregateEvaluation, scope: string, eventId: string): (value: EvaluatedValue) => EvaluatedValue {
  const reasons = new Map(result.diagnostics.map((diagnostic, index) => [`diagnostic-${index + 1}`, session.report(diagnostic.code,
    '/outputs' + calculationJsonPointer([scope]) + diagnostic.jsonPointer, diagnostic.message, diagnostic.nodeId, eventId)]));
  const traceIds = new Map(result.trace.map((node, index) => [node.id, `trace-${session.trace.length + index + 1}`]));
  session.trace.push(...result.trace.map(node => ({ ...node, id: traceIds.get(node.id)!, dependencies: node.dependencies.map(id => traceIds.get(id)!) })));
  if ('assumptions' in result && result.assumptions?.length) {
    for (const assumption of result.assumptions) session.assume(assumption);
  }
  session.visits += result.work.visits;
  return value => value.state === 'known' ? { ...value, traceId: traceIds.get(value.traceId)! }
    : { ...value, traceId: traceIds.get(value.traceId)!, reasons: value.reasons.map(reason => reasons.get(reason)!) };
}

/** Evaluate only the explicit occurrences of this event. Source-event edges do not add damage a second time. */
export function evaluateDamageQuery(program: CompiledCalculation, contextInput: unknown, queryInput: unknown,
  options: Pick<FormulaEvaluationOptions, 'limits'> & { attributeReader?: BoundAttributeReader } = {}): StructuredDamageEvaluation {
  const runtime: DefinitionRef = { namespace: 'builtin', id: 'runtime.damage-query' };
  const session = new CalculationSession(runtime), outputs: StructuredDamageOutput[] = [], requiredInputs: RequiredInput[] = [];
  const values: Record<string, EvaluatedValue> = Object.create(null) as Record<string, EvaluatedValue>;
  let eventId: string | null = null;
  let feasibility = [checkInventoryFeasibility(undefined)];
  const finish = (total: EvaluatedValue): StructuredDamageEvaluation => {
    const result = session.finish({ ...values, 'event-total': total });
    const diagnostics = result.diagnostics.map(diagnostic => ({ ...diagnostic, affectedOutputIds: diagnostic.affectedOutputIds.filter(id => id !== 'event-total') }));
    for (const output of outputs) output.diagnosticIds = diagnostics.flatMap((diagnostic, index) => diagnostic.affectedOutputIds.includes(output.id) ? [`diagnostic-${index + 1}`] : []);
    return { execution: result.execution, outputs, events: eventId === null ? [] : [{ eventId, outputIds: outputs.map(output => output.outputId), total }],
      totals: { all: total, objective: total }, feasibility, trace: result.trace, diagnostics, requiredInputs,
      ...(result.assumptions?.length ? { assumptions: result.assumptions } : {}),
      work: result.work };
  };
  const invalid = (code: CalculationDiagnostic['code'], pointer: string, message: string) => finish(session.invalid(undefined, 'query', pointer, message, code));
  const structural = [contextInput, queryInput].flatMap(input => inspectCalculationStructure(input));
  if (structural.length) {
    structural.forEach(diagnostic => session.report(diagnostic.code, diagnostic.jsonPointer, diagnostic.message));
    return invalid(structural[0].code, structural[0].jsonPointer, structural[0].message);
  }
  const query = damageQuerySchema.safeParse(queryInput), parsedContext = combatContextSchema.safeParse(contextInput), data = compiledData(program);
  if (!query.success || !parsedContext.success || !data) {
    for (const [prefix, parsed] of [['query', query], ['context', parsedContext]] as const) {
      if (!parsed.success) {
        for (const issue of parsed.error.issues) session.report('invalid-range', '/' + prefix + calculationJsonPointer(issue.path), issue.message);
      }
    }
    return invalid('invalid-range', '', '事件请求、上下文或编译程序无效。');
  }
  for (const key of ['visits', 'depth', 'trace'] as const) {
    const limit = options.limits?.[key];
    if (limit !== undefined) {
      if (!Number.isSafeInteger(limit) || limit < (key === 'trace' ? 3 : 1) || limit > session.limits[key]) return invalid('invalid-range', '/limits/' + key, '事件执行预算无效。');
      session.limits[key] = limit;
    }
  }
  const context = parsedContext.data, request = query.data;
  const contextValidation = validateContextDefinitions(data, context);
  if (contextValidation.diagnostics.length) return invalid(contextValidation.diagnostics[0].code, contextValidation.diagnostics[0].jsonPointer, contextValidation.diagnostics[0].message);
  eventId = request.kind === 'event' ? request.eventId : request.output.eventId;
  const event = context.events.find(event => event.id === eventId);
  if (!event) return invalid('stale-reference', '/eventId', '事件引用已失效。');
  const occurrences = request.kind === 'event' ? request.outputs : [request.output], actorIds = new Set(context.actors.map(actor => actor.id));
  if (event.kind === 'capture' && occurrences.length) return invalid('invalid-range', '/eventId', '独立捕获记录不能携带伤害输出。');
  if (request.inventoryAllocations?.some(allocation => !actorIds.has(allocation.actorId))) return invalid('stale-reference', '/inventoryAllocations', '装备占用引用了不存在的队员。');
  feasibility = [checkInventoryFeasibility(request.inventoryAllocations)];
  if (feasibility[0].status === 'pass' && context.actors.some(actor => !request.inventoryAllocations?.some(allocation => allocation.actorId === actor.id))) feasibility[0].status = 'unknown';
  for (const occurrence of occurrences) {
    session.enter(undefined, occurrence.outputId, 1);
    if (!data.damageFamilies.includes(occurrence.family)) return invalid('missing-dependency', '/outputs', '输出引用了未声明的伤害族。');
    if (occurrence.actorId !== null && !actorIds.has(occurrence.actorId) || occurrence.contributorIds.some(id => !actorIds.has(id))) return invalid('stale-reference', '/outputs', '输出归属或参与队员引用已失效。');
    const id = JSON.stringify([occurrence.eventId, occurrence.outputId]), computation = occurrence.computation;
    if (computation.kind === 'formula' && (event.targetIds !== null && !event.targetIds.includes(computation.frame.targetId)
      || event.actorId !== null && event.actorId !== occurrence.actorId
      || event.reactionId !== undefined && event.reactionId !== computation.frame.hit?.reactionId
      || computation.frame.hit?.origin !== 'reaction' && (event.skillId !== undefined && event.skillId !== computation.frame.hit?.skillId
        || event.hitId !== undefined && event.hitId !== computation.frame.hit?.hitId
        || event.category !== undefined && event.category !== computation.frame.hit?.category))) return invalid('conflicting-definition', '/outputs', '输出读取帧与已确认事件事实冲突。');
    if (computation.kind === 'bound-aggregate' && computation.request.contributors.some(({ frame, rankFrame }) => [frame, ...rankFrame ? [rankFrame] : []].some(read =>
      read.eventId !== occurrence.eventId || read.hit?.family !== occurrence.family || read.hit.origin !== 'reaction'
      || event.targetIds !== null && !event.targetIds.includes(read.targetId)
      || event.reactionId !== undefined && event.reactionId !== read.hit.reactionId))) return invalid('conflicting-definition', '/outputs', '聚合贡献者读取帧与反应事件不一致。');
    const reference = computation.kind === 'formula' ? computation.invocation.formula : computation.request.definition;
    let value: EvaluatedValue, stages: FormulaEvaluation['stages'] = [], aggregation: StructuredDamageOutput['aggregation'];
    const visits = session.limits.visits - session.visits, trace = session.limits.trace - session.trace.length - 3;
    if (session.budgetValue || visits < 1 || trace < (computation.kind === 'formula' ? 2 : 3)) value = session.budget(undefined, occurrence.outputId, '事件输出达到共享预算。', trace < 2);
    else {
      const result = computation.kind === 'formula' ? interpretBoundFormula(program, context, computation.invocation, computation.frame,
        { limits: { visits, trace, depth: session.limits.depth }, attributeReader: options.attributeReader }, { context, validation: contextValidation })
        : computation.kind === 'bound-aggregate' ? evaluateBoundAggregate(program, context, computation.request, { limits: { visits, depth: session.limits.depth, trace }, attributeReader: options.attributeReader })
          : evaluateAggregate(program, computation.request, { limits: { visits, depth: session.limits.depth, trace } });
      const rebase = absorb(session, result, occurrence.outputId, occurrence.eventId);
      const rawValue = 'value' in result ? result.value : result.outputs[computation.kind === 'formula' ? computation.invocation.output : 'value'] ?? result.outputs.invalid;
      value = rebase(rawValue);
      if ('stages' in result) stages = result.stages.map(stage => ({ ...stage, value: rebase(stage.value) }));
      if ('states' in result) aggregation = { states: result.states };
      requiredInputs.push(...result.requiredInputs.map(required => ({ ...required, scope: id + ':' + required.scope, requiredBy: required.requiredBy.length ? [id] : [] })));
    }
    values[id] = value;
    outputs.push({
      id,
      eventId: occurrence.eventId,
      outputId: occurrence.outputId,
      actorId: occurrence.actorId,
      contributorIds: occurrence.contributorIds,
      family: occurrence.family, computation: { kind: computation.kind, definition: reference }, value, stages, diagnosticIds: [], ...(aggregation ? { aggregation } : {}),
      execution: value.state === 'known' ? 'complete' : value.state === 'unknown' ? 'partial' : 'invalid' });
  }
  const failed = session.inherit(undefined, 'event-total', Object.values(values));
  if (failed) return finish(failed);
  let total = 0;
  for (const output of outputs) {
    const exhausted = session.enter(undefined, 'event-total', 1);
    if (exhausted) return finish(exhausted);
    if (output.value.state !== 'known' || output.value.value.kind !== 'quantity' || output.value.value.unit !== 'damage') return invalid('unit-mismatch', '/outputs', '事件伤害输出必须为damage数量。');
    total += output.value.value.value;
  }
  return finish(session.known(undefined, 'event-total', { kind: 'quantity', unit: 'damage', value: total }, outputs.map(output => output.value.traceId)));
}

export function selectCalculationValue(evaluation: StructuredDamageEvaluation, input: unknown): {
  execution: FormulaEvaluation['execution']; value: EvaluatedValue | null; diagnostics: CalculationDiagnostic[];
} {
  const structure = inspectCalculationStructure(input);
  if (structure.length) return { execution: 'invalid', value: null, diagnostics: structure };
  const parsed = calculationSelectionSchema.safeParse(input);
  const selection = parsed.success ? parsed.data : undefined;
  const output = selection?.kind === 'output' ? evaluation.outputs.find(output => output.eventId === selection.eventId && output.outputId === selection.outputId) : undefined;
  const value = selection?.kind === 'event-total' ? evaluation.events.find(event => event.eventId === selection.eventId)?.total : output?.value;
  if (!selection || !value) {
    return {
      execution: 'invalid',
      value: null,
      diagnostics: [{
        code: selection ? 'stale-reference' : 'invalid-range',
        severity: 'error',
        jsonPointer: '/selection',
        affectedOutputIds: [],
        message: '计算结果选择缺失、无效或已失效。',
      }],
    };
  }
  return { execution: value.state === 'known' ? 'complete' : value.state === 'unknown' ? 'partial' : 'invalid', value,
    diagnostics: evaluation.diagnostics.filter(diagnostic => selection.kind === 'event-total' || output && diagnostic.affectedOutputIds.includes(output.id)) };
}
