import {
  boundFormulaSchema,
  calculationBindingSchema,
  calculationJsonPointer,
  combatContextSchema,
  combatFrameSchema,
  definitionKey,
  inspectCalculationStructure,
  type BoundFormula,
  type CalculationBinding,
  type CalculationDiagnostic,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
  type FormulaEvaluation,
} from '@leyline/schema';
import { validateBinding, validateBoundFormula } from '../core/binding-validation';
import { compiledData, type CompiledCalculation } from '../core/compile';
import type { FormulaEvaluationOptions } from '../core/interpret';
import { CalculationSession } from '../core/session';
import {
  BoundEvaluator,
  emptyExcluded,
  fastDefinitionKey,
  hasMultipleOnField,
  originOf,
  type BoundAttributeReader,
} from './bound-evaluator';
import {
  applyLimits,
  bindingFrameRefsValid,
  collectParseDiagnostics,
  frameRefsValid,
  validateContextDefinitions,
  validateRuntimeFrame,
} from './context-validation';
import type { RuntimeReadFrame } from './contribution-merge';
import { resolveInvocationPredicateGate } from './default-resolution';

export type { BoundAttributeReader } from './bound-evaluator';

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
