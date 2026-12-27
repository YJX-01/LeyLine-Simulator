import { absorbedElements, resolveHitElement } from '@leyline/schema/hit-bindings';
import {
  boundFormulaSchema,
  calculationBindingSchema,
  calculationJsonPointer,
  combatContextSchema,
  combatFrameSchema,
  definitionKey,
  inspectCalculationStructure,
  inventoryAllocationsSchema,
  partyInfusionFact,
  selectedPartyInfusion,
  valueMatchesType,
  type AggregateEvaluation,
  type BoundFormula,
  type CalculationBinding,
  type CalculationDiagnostic,
  type CalculationFeasibility,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
  type FormulaEvaluation,
  type StructuredBuild,
  type findBuildHit,
} from '@leyline/schema';
import {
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
  const finishInvalid = (message: string): FormulaEvaluation => session.finish({ invalid: session.invalid(undefined, 'attributes', '/context', message, 'invalid-range') });
  if ([contextInput, bindingsInput, frameInput].some(value => inspectCalculationStructure(value).length)) return finishInvalid('属性读取结构无效。');
  const data = compiledData(program);
  const context = combatContextSchema.safeParse(contextInput);
  const frame = combatFrameSchema.safeParse(frameInput);
  if (!data || !context.success || !frame.success) return finishInvalid('属性读取上下文无效。');
  const validation = validateContextDefinitions(data, context.data);
  if (validation.diagnostics.length) return finishInvalid(validation.diagnostics.map(diagnostic => diagnostic.message).join('；'));
  if (!applyLimits(session, options.limits)) return finishInvalid('属性读取预算无效。');
  const bindings: Record<string, CalculationBinding> = {};
  for (const [key, input] of Object.entries(bindingsInput)) {
    const parsed = calculationBindingSchema.safeParse(input);
    if (!parsed.success) return finishInvalid('属性绑定格式无效。');
    bindings[key] = parsed.data;
    validateBinding(data, parsed.data, '/bindings' + calculationJsonPointer([key]), (code, path, message) => session.report(code, path, message));
  }
  const current = frame.data;
  if (!bindingFrameRefsValid(context.data, current)) return finishInvalid('属性读取引用已失效。');
  if (session.diagnostics.length) return finishInvalid('属性绑定依赖无效。');
  const evaluator = new BoundEvaluator(program, data, context.data, { formula: reference, bindings: {}, output: 'attributes', captures: [] }, session, current);
  const frameIssue = validateRuntimeFrame(evaluator.context, evaluator.actors, evaluator.targets, evaluator.events, evaluator.instances, current);
  if (frameIssue) return finishInvalid(frameIssue);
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
// Shared evaluation result absorption helper
// ---------------------------------------------------------------------------

/** Rebase diagnostics, trace nodes, assumptions, and visit counts from a child evaluation into the parent session. */
export function absorb(session: CalculationSession, result: FormulaEvaluation | AggregateEvaluation, scope: string, eventId: string): (value: EvaluatedValue) => EvaluatedValue {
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
