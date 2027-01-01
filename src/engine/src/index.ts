export * from './calculation/runtime/condition-presets';
export {
  buildStaticTeamFacts,
  compareNumericRelation,
  derivedTeamFactKeys,
  entityHitInputKeys,
  formulaTemplateOf,
  isUnconditionalPermanentEffect,
  staticRankSatisfied,
} from './calculation/runtime/effect-predicates';
export * from './calculation/snapshot';
export {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  appendAttributeCapture,
  appendSingleContributorReaction,
  clonePlain,
  collectBuildFactKeys,
  collectFormulaNodes,
  createCombatStateReader,
  createDefaultEnemy,
  nextTimelineRecordId,
  pruneObsoleteProjectFacts,
  type SingleContributorReaction,
} from './calculation/project/project-primitives';
export {
  compareTimelineLoadouts,
  evaluateNativeTimeline,
  evaluateTimeline,
} from './timeline/evaluate';
export {
  isMultiInstanceAdditiveBuff,
  splitTimelineBuffInterval,
  upsertTimelineBuffInterval,
} from './timeline/buff-intervals';
export { spawnBuffsForRecords } from './timeline/buff-spawner';
export {
  spawnStatesForRecords,
  splitStateOverrideAt,
  upsertStateOverrideInterval,
} from './timeline/state-spawner';
export {
  compileCharacterActions,
  inferActionKind,
  isActionActivationUnlocked,
  isActionVariantEffective,
  mergeActionVariantSpec,
  resolveCharacterActionDef,
} from './calculation/project/actions';
export {
  DEFAULT_SWAP_DURATION_MS,
  listActionCandidateHits,
  resolveActionTiming,
  resolveFallbackHits,
  resolveGenericActionTiming,
} from './timeline/timing';
export {
  ClockBand,
  createJumpingClock,
} from './timeline/jumping-clock';
export { summarizeTimelineSchedule } from './timeline/schedule-summary';
export { spawnActionChildren } from './timeline/scheduler';
export { compileCalculation } from './calculation/core/compile';
export type { CompiledCalculation } from './calculation/core/compile';
export { evaluateFormula } from './calculation/core/interpret';
export {
  evaluateBoundAggregate,
  evaluateBoundFormula,
  evaluateCombatBindings,
  evaluateDamageQuery,
  selectCalculationValue,
} from './calculation/runtime/context';
export { evaluateAggregate } from './calculation/runtime/aggregate';
export { resolveConfirmedBuffPredicateDefaults } from './calculation/runtime/effect-resolution';
export {
  buffEndMs,
  buildRecipientIdentity,
  calculationEffectInstanceId,
  classifyEffectRecipientScope,
  collectTeamConsumedConditionalTargets,
  effectRecipientMatches,
  grantedBuildEffects,
  grantedGleamEffects,
  grantedPolarFieldEffects,
  grantedResonances,
  hitMatches,
  instanceActive,
  isFieldHandoff,
  isGrantVisibleInView,
  isHexerei,
  suppliesMoonsign,
  suppliesStellarReaction,
} from './calculation/runtime/effects';
export {
  createSingleHitScalarEvaluator,
  createTimelinePanelReader,
  evaluateSingleHit,
  resolveBuild,
  readTimelinePanelAt,
  evaluateDamage,
  resolveEquipmentPanel,
  projectBuffContext,
  type SingleHitEvalResult,
  type SingleHitScalarEvaluator,
} from './calculation/project/project';
export {
  collectCalculationRoots,
  compileStructuredCharacter,
  computeBuildStaticBreakdown,
  computeCharacterBaseStats,
  computeWeaponBaseStats,
  createStructuredCombatContext,
  evaluateStructuredHit,
  prepareStructuredBuilds,
} from './calculation/runtime/build-context';
export type { PreparedStructuredTeam } from './calculation/runtime/build-context';
export { describeCalculationTemplate } from './calculation/core/templates';
export * from './timeline/projection';
export {
  aggregateGrantScope,
  collectActorSpawnedBuffKeys,
  collectActorStateKeys,
  collectActorTimelineGrantsCore,
  isHitInputOwnedGrant,
  isPermanentConditionalGrant,
  isStateTrackOwnedGrant,
  projectActorBuffSpans,
  projectGlobalBuffSpans,
  resolveTimelineBuffCore,
  type ProjectedBuffSpan,
  type TimelineBuildGrant,
} from './timeline/buff-projection';
export {
  buildArtifactSetMap,
  convertArtifactsToFastPieces,
  forceExpectedCritProject,
  projectWithCritModes,
  toFastArtifactPiece,
  type AnalysisTargetSpec,
  type ArtifactPoolEntry,
} from './analysis/fast-evaluator/hit-evaluator';
export * from './analysis/artifact-rolls';
export * from './analysis/damage';
export * from './analysis/fast-evaluator';
export * from './analysis/optimizer';
export * from './analysis/reverse';
export * from './analysis/projection';
