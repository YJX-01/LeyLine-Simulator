export { evaluateTimeline } from './timeline';
export { createCombatStateReader } from './timeline/combat-state';
export { compileCalculation, calculationBudgets } from './calculation/core/compile';
export type { CompileResult, CompiledCalculation } from './calculation/core/compile';
export { evaluateFormula } from './calculation/core/interpret';
export type { FormulaEvaluationOptions } from './calculation/core/interpret';
export { evaluateBoundFormula, evaluateCombatBindings } from './calculation/runtime/context';
export { buffEndMs, calculationEffectInstanceId, effectRecipientMatches, effectUnlocked, eventMatches, hitMatches, instanceActive, stackExpiryUncertain } from './calculation/runtime/effects';
export { projectCalculationEvent, readBuildPanel as resolveBuild, evaluateBuildHit as evaluateDamage, resolveEquipmentPanel } from './calculation/project/project';
export { evaluateDamageQuery, selectCalculationValue } from './calculation/runtime/queries';
export { checkInventoryFeasibility } from './calculation/runtime/feasibility';
export { computeBuildStaticBreakdown, prepareStructuredBuilds, createStructuredCombatContext, evaluateStructuredHit } from './calculation/build/build-context';
export type { PreparedStructuredTeam } from './calculation/build/build-context';
export { compileStructuredCharacter } from './calculation/build/character';
export type { CompiledStructuredCharacter } from './calculation/build/character';
export { collectCalculationRoots, collectCalculationClosure } from './calculation/build/closure';
export type { CalculationClosureResult } from './calculation/build/closure';
export { evaluateAggregate } from './calculation/runtime/aggregate';
export { evaluateBoundAggregate } from './calculation/runtime/bound-aggregate';
export { evaluateStateMachine } from './calculation/project/state-machine';
export { compileCharacterActions, type CompiledCharacterActions } from './calculation/project/actions';
export type { StateMachineEvaluation } from './calculation/project/state-machine';
export type { AggregateEvaluationOptions } from './calculation/runtime/aggregate';
export { compareTimelineLoadouts } from './timeline/loadout-comparison';
export type { EvaluationResult, DamagePoint, EffectInstance, AttributeRead, AttributePanel, DamageResult } from '@leyline/schema';
export { describeCalculationTemplate, standardReactionParameters } from './calculation/templates/templates';
export { buildRecipientIdentity, isHexerei, suppliesMoonsign, grantedBuildEffects, grantedDamageChanges, grantedGleamEffects, grantedResonances } from './calculation/runtime/grants';
export { projectCastFact, projectBuffContext } from './calculation/project/combat-changes';
export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  computeSubstatMarginalGains,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeCritBalance,
} from './analysis/damage-analysis';
export type {
  MarginalStatKey,
  RollTierMode,
  SubstatCurvePoint,
  SubstatMarginalEntry,
  SubstatMarginalResult,
  EffectAttributionTarget,
  EffectAttributionEntry,
  EffectAttributionResult,
  MultiplierBucketDiff,
  MultiplierDiffResult,
  CritBalanceSummary,
} from './analysis/damage-analysis';
export { createFastArtifactEvaluator } from './analysis/fast-evaluator';
export type {
  FastArtifactPiece,
  OptimizerStatConstraints,
  SetComboEvaluator,
  FastEvaluatorHandle,
} from './analysis/fast-evaluator';
export { optimizeArtifacts } from './analysis/artifact-optimizer';
export type {
  OptimizerSetConstraint,
  OptimizerSearchMode,
  OptimizerProgress,
  OptimizerCandidate,
  ArtifactOptimizeRequest,
  ArtifactOptimizeResult,
} from './analysis/artifact-optimizer';
