export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  computeSubstatMarginalGains,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeCritBalance,
} from './damage';
export type {
  AnalysisCritMode,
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
} from './damage';
export { createFastArtifactEvaluator } from './fast-evaluator';
export type {
  FastArtifactPiece,
  OptimizerStatConstraints,
  SetComboEvaluator,
  FastEvaluatorHandle,
} from './fast-evaluator';
export { optimizeArtifacts } from './optimizer';
export type {
  OptimizerSetConstraint,
  OptimizerSearchMode,
  OptimizerProgress,
  OptimizerCandidate,
  ArtifactOptimizeRequest,
  ArtifactOptimizeResult,
} from './optimizer';
