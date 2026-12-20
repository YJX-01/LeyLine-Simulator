import {
  boundFormulaSchema,
  combatFrameSchema,
  inspectCalculationStructure,
  type BoundFormula,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
} from '@leyline/schema';
import { validateBoundFormula } from '../core/binding-validation';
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
  frameRefsValid,
  validateContextDefinitions,
  validateRuntimeFrame,
} from './context-validation';
import type { RuntimeReadFrame } from './contribution-merge';
import { resolveInvocationPredicateGate } from './default-resolution';

export type { BoundAttributeReader } from './bound-evaluator';
export { evaluateCombatBindings } from './combat-bindings';
export { evaluateBoundFormula, interpretBoundFormula } from './formula-interpreter';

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
