import {
  calculationBindingSchema,
  calculationJsonPointer,
  combatContextSchema,
  combatFrameSchema,
  inspectCalculationStructure,
  type CalculationBinding,
  type DefinitionRef,
  type FormulaEvaluation,
} from '@leyline/schema';
import { validateBinding } from '../core/binding-validation';
import { compiledData, type CompiledCalculation } from '../core/compile';
import type { FormulaEvaluationOptions } from '../core/interpret';
import { CalculationSession } from '../core/session';
import { BoundEvaluator, originOf } from './bound-evaluator';
import {
  applyLimits,
  bindingFrameRefsValid,
  validateContextDefinitions,
  validateRuntimeFrame,
} from './context-validation';
import type { RuntimeReadFrame } from './contribution-merge';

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
