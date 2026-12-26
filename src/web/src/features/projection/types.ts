import type {
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ElixirOptionResult,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareEntry,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  UpgradeDecisionResult,
} from '@leyline/engine';
import type {
  ProjectionProgressPayload,
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
  TeamActorInputOption,
} from '../../domain/analysis/worker-protocol';

export type ProjectionTabId = 'evolution' | 'roi' | 'reroll' | 'generator';
export type ProjectionRerollSubtab = 'dust' | 'elixir' | 'upgrade';
export type ProjectionScopeMode = 'single' | 'team';

export type ProjectionTaskFor<K extends ProjectionTaskPayload['subkind']> = Extract<
  ProjectionTaskPayload,
  { subkind: K }
>;

export type {
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ElixirOptionResult,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareEntry,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ProjectionProgressPayload,
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
  TeamActorInputOption,
  UpgradeDecisionResult,
};
