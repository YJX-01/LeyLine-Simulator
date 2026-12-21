import type {
  ActorEvolutionBreakdown,
  ActorRoiContribution,
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ElixirOptionResult,
  EnhanceStrategyConfig,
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
  ProjectionActorSpec,
  ProjectionProgress,
  UpgradeDecisionResult,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
  StatKey,
  SubstatStatKey,
} from '@leyline/schema';
import type { VisualizationTargetInput } from '../analysis/types';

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
  target?: VisualizationTargetInput;
  actorId?: string;
  candidateSets: readonly ArtifactSetDefinition[];
  statConstraints?: OptimizerStatConstraints;
}

export interface EvolutionTaskPayload extends ProjectionTargetPayload {
  subkind: 'evolution';
  startMode: FarmingStartMode;
  solver?: FarmingSolverMode;
  inventory: readonly AccountArtifact[];
  setConstraint: OptimizerSetConstraint;
  channel: FarmingChannelConfig;
  maxRuns: number;
  resinPerDay: number;
  trials: number;
  seed?: number;
}

export interface TeamEvolutionTaskPayload extends ProjectionTargetPayload {
  subkind: 'team-evolution';
  actors: readonly TeamActorInputOption[];
  startMode: FarmingStartMode;
  solver?: FarmingSolverMode;
  inventory: readonly AccountArtifact[];
  channel: FarmingChannelConfig;
  maxRuns: number;
  resinPerDay: number;
  trials: number;
  seed?: number;
}

export interface RoiCompareTaskPayload extends ProjectionTargetPayload {
  subkind: 'roi';
  startMode: FarmingStartMode;
  solver?: FarmingSolverMode;
  inventory: readonly AccountArtifact[];
  setConstraint: OptimizerSetConstraint;
  runs: number;
  resinPerDay: number;
  channels: readonly FarmingChannelConfig[];
  trials: number;
  seed?: number;
}

export interface TeamRoiCompareTaskPayload extends ProjectionTargetPayload {
  subkind: 'team-roi';
  actors: readonly TeamActorInputOption[];
  startMode: FarmingStartMode;
  solver?: FarmingSolverMode;
  inventory: readonly AccountArtifact[];
  runs: number;
  resinPerDay: number;
  channels: readonly FarmingChannelConfig[];
  trials: number;
  seed?: number;
}

export interface DustSingleTaskPayload extends ProjectionTargetPayload {
  subkind: 'dust-single';
  targetArtifact: AccountArtifact;
  guaranteeTier: DustGuaranteeTier;
  initialLinesOverride?: 3 | 4;
  selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
  tierPrecision?: 'exact' | 'average';
}

export interface DustRankTaskPayload extends ProjectionTargetPayload {
  subkind: 'dust-rank';
  inventory: readonly AccountArtifact[];
  guaranteeTier: DustGuaranteeTier;
  setConstraint?: OptimizerSetConstraint;
  topN?: number;
}

export interface TeamDustRankTaskPayload extends ProjectionTargetPayload {
  subkind: 'team-dust-rank';
  actors: readonly TeamActorInputOption[];
  inventory: readonly AccountArtifact[];
  guaranteeTier: DustGuaranteeTier;
  topN?: number;
}

export interface ElixirTaskPayload extends ProjectionTargetPayload {
  subkind: 'elixir';
  targetSetId: string;
  slots?: readonly ArtifactSlot[];
  mainStatsBySlot?: Partial<Record<ArtifactSlot, readonly StatKey[]>>;
  selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  samples?: number;
  seed?: number;
}

export interface TeamElixirTaskPayload extends ProjectionTargetPayload {
  subkind: 'team-elixir';
  actors: readonly TeamActorInputOption[];
  slots?: readonly ArtifactSlot[];
  topN?: number;
}

export interface UpgradeDecisionTaskPayload extends ProjectionTargetPayload {
  subkind: 'upgrade';
  candidateArtifact: AccountArtifact;
  targetDamage?: number;
  targetGainRatio?: number;
  samples?: number;
  seed?: number;
}

export interface GenerateArtifactsTaskPayload extends ProjectionTargetPayload {
  subkind: 'generate';
  mode: GeneratorMode;
  setConstraint: OptimizerSetConstraint;
  mainStats?: Partial<Record<'sands' | 'goblet' | 'circlet', StatKey>>;
  totalEffectiveRolls?: number;
  rollTierPolicy?: GeneratorRollTierPolicy;
  initialLines?: 3 | 4;
  targetRuns?: number;
  targetQuantile?: number;
  sampleSource?: 'domain' | 'strongbox' | 'elixir';
  sampleSlot?: ArtifactSlot | 'all';
  sampleCount?: number;
  elixirMainStat?: StatKey;
  elixirSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  seed?: number;
}

export type ProjectionTaskPayload =
  | EvolutionTaskPayload
  | RoiCompareTaskPayload
  | DustSingleTaskPayload
  | DustRankTaskPayload
  | ElixirTaskPayload
  | UpgradeDecisionTaskPayload
  | GenerateArtifactsTaskPayload
  | TeamEvolutionTaskPayload
  | TeamRoiCompareTaskPayload
  | TeamDustRankTaskPayload
  | TeamElixirTaskPayload;

export type ProjectionTaskResult =
  | { subkind: 'evolution'; data: FarmingEvolutionResult }
  | { subkind: 'roi'; data: FarmingRoiCompareResult }
  | { subkind: 'dust-single'; data: DustRerollResult }
  | { subkind: 'dust-rank'; data: DustInventoryRankResult }
  | { subkind: 'elixir'; data: ElixirAnalysisResult }
  | { subkind: 'upgrade'; data: UpgradeDecisionResult }
  | { subkind: 'generate'; data: ArtifactGenerateResult }
  | { subkind: 'team-evolution'; data: FarmingEvolutionResult }
  | { subkind: 'team-roi'; data: FarmingRoiCompareResult }
  | { subkind: 'team-dust-rank'; data: DustInventoryRankResult }
  | { subkind: 'team-elixir'; data: ElixirAnalysisResult };

export type ProjectionProgressPayload = ProjectionProgress;

export type {
  ActorEvolutionBreakdown,
  ActorRoiContribution,
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  ElixirOptionResult,
  EnhanceStrategyConfig,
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
  ProjectionActorSpec,
  UpgradeDecisionResult,
};
