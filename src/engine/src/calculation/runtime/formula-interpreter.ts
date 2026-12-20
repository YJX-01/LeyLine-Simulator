import {
  boundFormulaSchema,
  calculationJsonPointer,
  combatContextSchema,
  combatFrameSchema,
  definitionKey,
  inspectCalculationStructure,
  type CalculationBinding,
  type CalculationDiagnostic,
  type CombatContext,
  type FormulaEvaluation,
} from '@leyline/schema';
import { validateBinding, validateBoundFormula } from '../core/binding-validation';
import { compiledData, type CompiledCalculation } from '../core/compile';
import type { FormulaEvaluationOptions } from '../core/interpret';
import { CalculationSession } from '../core/session';
import { BoundEvaluator, hasMultipleOnField, originOf, type BoundAttributeReader } from './bound-evaluator';
import {
  applyLimits,
  collectParseDiagnostics,
  frameRefsValid,
  validateContextDefinitions,
  validateRuntimeFrame,
} from './context-validation';
import type { RuntimeReadFrame } from './contribution-merge';
import { resolveInvocationPredicateGate } from './default-resolution';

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
