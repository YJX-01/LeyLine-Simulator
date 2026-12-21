export const ENGINE_VERSION = '0.6.0';
export * from './calculation/project/condition-presets';
export { evaluateTimeline, evaluateNativeTimeline } from './timeline';
export { spawnBuffsForRecords } from './timeline/buff-spawner';
export { createCombatStateReader } from './timeline/combat-state';
export {
  inferActionKind,
  isActionActivationUnlocked,
  mergeActionVariantSpec,
  resolveCharacterActionDef,
} from './calculation/project/action-resolution';
export {
  GENERIC_REFERENCE_TIMING_TABLE,
  resolveActionTiming,
  resolveGenericActionTiming,
} from './timeline/generic-timing';
export { ClockBand, createJumpingClock } from './timeline/jumping-clock';
export { listActionCandidateHits, resolveFallbackHits } from './timeline/fallback-hits';
export {
  computeTransitionDelayMs,
  spawnActionChildren,
  summarizeTimelineSchedule,
} from './timeline/scheduler';
export { compileCalculation } from './calculation/core/compile';
export type { CompiledCalculation } from './calculation/core/compile';
export { evaluateFormula } from './calculation/core/interpret';
export { evaluateBoundFormula, evaluateCombatBindings } from './calculation/runtime/context';
export { resolveConfirmedBuffPredicateDefaults } from './calculation/runtime/default-resolution';
export {
  buffEndMs,
  calculationEffectInstanceId,
  classifyEffectRecipientScope,
  effectRecipientMatches,
  hitMatches,
  instanceActive,
} from './calculation/runtime/effects';
export {
  createSingleHitScalarEvaluator,
  createTimelinePanelReader,
  evaluateSingleHit,
  readBuildPanel as resolveBuild,
  readTimelinePanelAt,
  evaluateBuildHit as evaluateDamage,
  resolveEquipmentPanel,
  projectBuffContext,
  type SingleHitEvalRequest,
  type SingleHitEvalResult,
  type SingleHitScalarEvaluator,
} from './calculation/project/project';
export { evaluateDamageQuery, selectCalculationValue } from './calculation/runtime/queries';
export {
  computeBuildStaticBreakdown,
  prepareStructuredBuilds,
  createStructuredCombatContext,
  evaluateStructuredHit,
} from './calculation/build/build-context';
export type { PreparedStructuredTeam } from './calculation/build/build-context';
export { compileStructuredCharacter } from './calculation/build/character';
export { collectCalculationRoots, collectCalculationClosure } from './calculation/build/closure';
export { evaluateAggregate } from './calculation/runtime/aggregate';
export { evaluateBoundAggregate } from './calculation/runtime/bound-aggregate';
export { evaluateStateMachine } from './calculation/project/state-machine';
export { compileCharacterActions } from './calculation/project/actions';
export { compareTimelineLoadouts } from './timeline/loadout-comparison';
export { describeCalculationTemplate } from './calculation/templates/templates';
export {
  buildRecipientIdentity,
  isHexerei,
  suppliesMoonsign,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
} from './calculation/runtime/grants';
export {
  collectTeamConsumedConditionalTargets,
  isGrantVisibleInView,
} from './calculation/runtime/buff-visibility';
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
  runReverseSearch,
  buildGroupedBuffVariables,
  getAtomStackField,
  linkedBuffAtomKeys,
  resolveLinkedAtomLocks,
  presetEnhanceStrategy,
  analyzeDustReroll,
  rankDustInventory,
  analyzeSanctifyingElixir,
  analyzeUpgradeDecision,
  simulateFarmingEvolution,
  compareFarmingRoi,
  generateArtifacts,
} from './analysis';
export type {
  MarginalStatKey,
  RollTierMode,
  SubstatMarginalEntry,
  SubstatMarginalResult,
  EffectAttributionTarget,
  EffectAttributionResult,
  MultiplierDiffResult,
  CritBalanceSummary,
  FastArtifactPiece,
  OptimizerStatConstraints,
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
  ReverseBuffAssignment,
  ReverseBuffAtom,
  ReverseBuffChoice,
  ReverseBuffLock,
  ReverseScenarioInput,
  ReverseSearchMatch,
  ReverseSearchProgress,
  ActorEvolutionBreakdown,
  ActorRoiContribution,
  ArtifactGenerateResult,
  ArtifactSlot,
  DistributionBin,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustPairOptionResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ElixirOptionResult,
  EnhanceStrategyConfig,
  EnhanceStrategyPreset,
  FarmingChannelConfig,
  FarmingCheckpointPoint,
  FarmingEvolutionResult,
  FarmingRoiCompareEntry,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  ProjectionActorSpec,
  ProjectionArtifactInput,
  ProjectionEvaluationContext,
  ProjectionProgress,
  SlotWeaknessDiagnosis,
  SubstatBaseRollInfo,
  UpgradeDecisionResult,
  WeightedValue,
} from './analysis';
