export const ENGINE_VERSION = '0.6.0';
export * from './calculation/project/condition-presets';
export { evaluateTimeline, evaluateNativeTimeline, type EvaluateTimelineOptions } from './timeline';
export { spawnBuffsForRecords } from './timeline/buff-spawner';
export { createCombatStateReader } from './timeline/combat-state';
export {
  inferActionKind,
  isActionActivationUnlocked,
  mergeActionVariantSpec,
  resolveActionParticleDeclaration,
  resolveCharacterActionDef,
  resolveRecordedAction,
} from './calculation/project/action-resolution';
export type {
  ActionDefQuery,
  ActionDefResolution,
  CharacterActionEntry,
  MergedActionSpec,
  ResolvedActionParticle,
  UnmetActionActivation,
} from './calculation/project/action-resolution';
export {
  GENERIC_REFERENCE_TIMING_TABLE,
  GENERIC_UTILITY_TIMING_MS,
  framesToMs,
  normalizeWeaponTimingCategory,
  resolveActionTiming,
  resolveGenericActionTiming,
} from './timeline/generic-timing';
export type {
  GenericTimingEntry,
  ResolvedActionTiming,
  ResolvedGenericTiming,
  WeaponGenericTimingProfile,
  WeaponTimingCategory,
} from './timeline/generic-timing';
export { ClockBand, createJumpingClock } from './timeline/jumping-clock';
export type { ClockTask, JumpingClock } from './timeline/jumping-clock';
export { listActionCandidateHits, resolveFallbackHits } from './timeline/fallback-hits';
export type { ActionCandidateHit, FallbackHitResolution } from './timeline/fallback-hits';
export {
  TIMELINE_MAX_MS,
  computeTransitionDelayMs,
  spawnActionChildren,
  summarizeTimelineSchedule,
} from './timeline/scheduler';
export type {
  SpawnActionChildrenOptions,
  SpawnActionChildrenResult,
  SummarizeScheduleOptions,
} from './timeline/scheduler';
export { compileCalculation, calculationBudgets } from './calculation/core/compile';
export type { CompileResult, CompiledCalculation } from './calculation/core/compile';
export { evaluateFormula } from './calculation/core/interpret';
export type { FormulaEvaluationOptions } from './calculation/core/interpret';
export { evaluateBoundFormula, evaluateCombatBindings } from './calculation/runtime/context';
export { resolveConfirmedBuffPredicateDefaults } from './calculation/runtime/default-resolution';
export {
  buffEndMs,
  calculationEffectInstanceId,
  classifyEffectRecipientScope,
  effectRecipientMatches,
  effectUnlocked,
  eventMatches,
  hitMatches,
  instanceActive,
  isFieldHandoff,
} from './calculation/runtime/effects';
export type { EffectRecipientScope } from './calculation/runtime/effects';
export {
  createTimelinePanelReader,
  projectCalculationEvent,
  readBuildPanel as resolveBuild,
  readTimelinePanelAt,
  evaluateBuildHit as evaluateDamage,
  resolveEquipmentPanel,
  type TimelinePanelReader,
} from './calculation/project/project';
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
export { buildRecipientIdentity, isHexerei, suppliesMoonsign, suppliesStellarConduct, grantedBuildEffects, grantedDamageChanges, grantedGleamEffects, grantedPolarFieldEffects, grantedResonances } from './calculation/runtime/grants';
export {
  collectAttributeReads,
  collectTeamConsumedConditionalTargets,
  effectTargetId,
  isBuffVisibleInView,
  isGrantVisibleInView,
} from './calculation/runtime/buff-visibility';
export { projectBuffContext } from './calculation/project/project';
export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  applyForcedCritMode,
  createDamageAnalysisSession,
  computeSubstatMarginalGains,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeCritBalance,
  createFastArtifactEvaluator,
  createFastTeamArtifactEvaluator,
  syncReplacedActorSetBuffs,
  inferFixedSetConstraint,
  optimizeArtifacts,
  optimizeTeamArtifacts,
  createSeededRng,
  computeSequentialGuaranteeDistribution,
  convolveTierRolls,
  averageSubstatRollValue,
  resolveConditionalBaseRollDistribution,
  inferInitialFourLineProbability,
  pickWeightedKey,
  sampleMainStat,
  sampleDistinctSubstats,
  sampleSubstatTierRoll,
  enhancementExpBetween,
  presetEnhanceStrategy,
  summarizeQuantiles,
  summarizeWeightedQuantiles,
  buildHistogram,
  buildWeightedHistogram,
  emptyTierCounts,
  toRollTiers,
  analyzeDustReroll,
  rankDustInventory,
  analyzeSanctifyingElixir,
  analyzeUpgradeDecision,
  simulateFarmingEvolution,
  compareFarmingRoi,
  generateArtifacts,
  simulateTeamFarmingEvolution,
  compareTeamFarmingRoi,
  rankTeamDustInventory,
  analyzeTeamSanctifyingElixir,
} from './analysis';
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
  FastActorStatOverride,
  FastArtifactEvaluatorOptions,
  FastArtifactPiece,
  OptimizerStatConstraints,
  PanelConstraintMode,
  PanelStats,
  SetComboEvaluator,
  FastEvaluatorHandle,
  FastTeamArtifactEvaluatorOptions,
  TeamComboEvaluator,
  FastTeamEvaluatorHandle,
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
  ArtifactSlot,
  ProjectionEvaluationContext,
  SeededRng,
  WeightedValue,
  UpgradeAllocationOutcome,
  DistributionBin,
  QuantileSummary,
  SubstatBaseRollInfo,
  ProjectionArtifactInput,
  ProjectionProgress,
  DustGuaranteeTier,
  DustRerollRequest,
  DustPairOptionResult,
  DustRerollResult,
  DustInventoryRankRequest,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  ElixirAnalysisRequest,
  ElixirOptionResult,
  ElixirAnalysisResult,
  UpgradeDecisionRequest,
  UpgradeCheckpointAdvice,
  UpgradeDecisionResult,
  FarmingStartMode,
  FarmingSolverMode,
  EnhanceStrategyPreset,
  EnhanceStrategyConfig,
  FarmingChannelConfig,
  FarmingEvolutionRequest,
  FarmingCheckpointPoint,
  SlotWeaknessDiagnosis,
  FarmingEvolutionResult,
  FarmingRoiCompareRequest,
  FarmingRoiCompareEntry,
  FarmingRoiCompareResult,
  GeneratorMode,
  GeneratorRollTierPolicy,
  ArtifactGenerateRequest,
  GeneratedArtifactOutput,
  ArtifactGenerateResult,
  TeamProjectionActorSpec,
  TeamProjectionContext,
  TeamFarmingEvolutionRequest,
  TeamActorEvolutionBreakdown,
  TeamFarmingEvolutionResult,
  TeamFarmingRoiCompareRequest,
  TeamActorRoiContribution,
  TeamFarmingRoiCompareEntry,
  TeamFarmingRoiCompareResult,
  TeamDustRankRequest,
  TeamDustRankEntry,
  TeamDustRankResult,
  TeamElixirAnalysisRequest,
  TeamElixirOptionResult,
  TeamElixirAnalysisResult,
} from './analysis';
