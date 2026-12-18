import type {
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  EnhanceStrategyConfig,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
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

export interface ElixirTaskPayload extends ProjectionTargetPayload {
  subkind: 'elixir';
  targetSetId: string;
  slots?: readonly ArtifactSlot[];
  mainStatsBySlot?: Partial<Record<ArtifactSlot, readonly StatKey[]>>;
  selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  samples?: number;
  seed?: number;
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
  | GenerateArtifactsTaskPayload;

export type ProjectionTaskResult =
  | { subkind: 'evolution'; data: FarmingEvolutionResult }
  | { subkind: 'roi'; data: FarmingRoiCompareResult }
  | { subkind: 'dust-single'; data: DustRerollResult }
  | { subkind: 'dust-rank'; data: DustInventoryRankResult }
  | { subkind: 'elixir'; data: ElixirAnalysisResult }
  | { subkind: 'upgrade'; data: UpgradeDecisionResult }
  | { subkind: 'generate'; data: ArtifactGenerateResult };

export type ProjectionProgressPayload = ProjectionProgress;

export type {
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  EnhanceStrategyConfig,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  UpgradeDecisionResult,
};
