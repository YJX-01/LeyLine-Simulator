export * from './calculation/runtime/condition-presets';
export * from './calculation/snapshot';
export {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  appendAttributeCapture,
  appendSingleContributorReaction,
  clonePlain,
  collectBuildFactKeys,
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
export { spawnBuffsForRecords } from './timeline/buff-spawner';
export {
  compileCharacterActions,
  inferActionKind,
  isActionActivationUnlocked,
  mergeActionVariantSpec,
  resolveCharacterActionDef,
} from './calculation/project/actions';
export {
  listActionCandidateHits,
  resolveActionTiming,
  resolveFallbackHits,
  resolveGenericActionTiming,
} from './timeline/timing';
export {
  ClockBand,
  createJumpingClock,
} from './timeline/jumping-clock';
export {
  computeTransitionDelayMs,
  summarizeTimelineSchedule,
} from './timeline/schedule-summary';
export { spawnActionChildren } from './timeline/scheduler';
export { compileCalculation } from './calculation/core/compile';
export type { CompiledCalculation } from './calculation/core/compile';
export { evaluateFormula } from './calculation/core/interpret';
export {
  evaluateBoundFormula,
  evaluateCombatBindings,
} from './calculation/runtime/context';
export {
  evaluateAggregate,
  evaluateBoundAggregate,
} from './calculation/runtime/aggregate';
export {
  evaluateDamageQuery,
  selectCalculationValue,
} from './calculation/runtime/queries';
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
  isGrantVisibleInView,
  isHexerei,
  suppliesMoonsign,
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
  createStructuredCombatContext,
  evaluateStructuredHit,
  prepareStructuredBuilds,
} from './calculation/runtime/build-context';
export type { PreparedStructuredTeam } from './calculation/runtime/build-context';
export { evaluateStateMachine } from './calculation/project/state-machine';
export { describeCalculationTemplate } from './calculation/core/templates';
export * from './timeline/projection';
export {
  aggregateGrantScope,
  collectActorTimelineGrantsCore,
  isFieldHandoffEffect,
  isPermanentConditionalGrant,
  projectActorBuffSpans,
  projectGlobalBuffSpans,
  resolveTimelineBuffCore,
  type ProjectedBuffSpan,
  type ProjectedGlobalBuffKind,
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
