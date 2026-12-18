export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  createDamageAnalysisSession,
  computeSubstatMarginalGains,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeCritBalance,
} from './damage';
export type {
  AnalysisCritMode,
  DamageAnalysisSession,
  MarginalStatKey,
  RollTierMode,
  SubstatCurvePoint,
  SubstatMarginalEntry,
  SubstatMarginalOptions,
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
