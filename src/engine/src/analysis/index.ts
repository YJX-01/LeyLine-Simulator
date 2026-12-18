export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  applyForcedCritMode,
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
export {
  createFastArtifactEvaluator,
  createFastTeamArtifactEvaluator,
  syncReplacedActorSetBuffs,
} from './fast-evaluator';
export type {
  FastActorStatOverride,
  FastArtifactEvaluatorOptions,
  FastArtifactPiece,
  FastEvaluatorHandle,
  FastTeamArtifactEvaluatorOptions,
  FastTeamEvaluatorHandle,
  OptimizerStatConstraints,
  PanelConstraintMode,
  PanelStats,
  SetComboEvaluator,
  TeamComboEvaluator,
} from './fast-evaluator';
export { inferFixedSetConstraint, optimizeArtifacts, optimizeTeamArtifacts } from './optimizer';
export type {
  OptimizerSetConstraint,
  OptimizerSearchMode,
  OptimizerProgress,
  OptimizerCandidate,
  ArtifactOptimizeRequest,
  ArtifactOptimizeResult,
  TeamActorOptimizeSpec,
  TeamArtifactOptimizeRequest,
  TeamActorLoadoutCandidate,
  TeamOptimizerCandidate,
  TeamArtifactOptimizeResult,
} from './optimizer';
