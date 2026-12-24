import type {
  AnalysisTargetSpec,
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
  ProjectionProgress,
  ProjectionWorkflowRequest,
  ProjectionWorkflowResult,
  UpgradeDecisionResult,
} from '@leyline/engine';
import type { AccountArtifact, ArtifactSetDefinition, DamageCalculatorDocument } from '@leyline/schema';

export type ProjectionTabId = 'evolution' | 'roi' | 'reroll' | 'generator';
export type ProjectionRerollSubtab = 'dust' | 'elixir' | 'upgrade';
export type ProjectionScopeMode = 'single' | 'team';

export interface TeamActorInputOption {
  actorId: string;
  actorName: string;
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

export interface ProjectionTargetPayload {
  document?: DamageCalculatorDocument;
  target?: AnalysisTargetSpec;
  actorId?: string;
  candidateSets: readonly ArtifactSetDefinition[];
  statConstraints?: OptimizerStatConstraints;
}

export type ProjectionTaskPayload = ProjectionWorkflowRequest<
  AccountArtifact,
  ProjectionTargetPayload,
  TeamActorInputOption
>;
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
  ProjectionProgress as ProjectionProgressPayload,
  ProjectionWorkflowResult as ProjectionTaskResult,
  UpgradeDecisionResult,
};
