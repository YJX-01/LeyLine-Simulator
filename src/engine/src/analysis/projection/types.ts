import type {
  ArtifactItem,
  ArtifactMainTable,
  ArtifactProbabilityTable,
  ArtifactRollTiers,
  ArtifactSetDefinition,
  FiveStarSubstatTierTable,
  Project,
  StatKey,
  SubstatStatKey,
} from '@leyline/schema';
import type { AnalysisCritMode } from '../damage';
import type {
  FastArtifactPiece,
  OptimizerStatConstraints,
  PanelConstraintMode,
  PanelStats,
} from '../fast-evaluator';
import type { OptimizerSetConstraint } from '../optimizer';

export type ArtifactSlot = ArtifactItem['slot'];

/** Shared evaluation context across all single- and multi-actor artifact projection engines (<= 8 fields). */
export interface ProjectionEvaluationContext {
  project: Project;
  recordIds?: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  artifactMain: ArtifactMainTable;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  forceCritMode?: AnalysisCritMode;
  panelConstraintMode?: PanelConstraintMode;
}

/** Unified per-actor specification for single-actor (`actors.length === 1`) and team projection. */
export interface ProjectionActorSpec {
  actorId: string;
  actorName?: string;
  currentPieces: readonly FastArtifactPiece[];
  setConstraint?: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  /** Optional +20 candidates (equipped + inventory) for Dust reroll ranking. */
  dustCandidates?: readonly ProjectionArtifactInput[];
  /** Optional target set ID for Sanctifying Elixir crafting (inferred from setConstraint/equipped if omitted). */
  targetSetId?: string;
  /** Optional explicit main stats per variable slot for Elixir crafting. */
  mainStatsBySlot?: Partial<Record<ArtifactSlot, readonly StatKey[]>>;
  /** Optional fixed 2 substats for Elixir crafting. */
  selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
}

/** Deterministic seeded PRNG interface. */
export interface SeededRng {
  next(): number;
  nextInt(maxExclusive: number): number;
}

/** Discrete scalar value with exact probability mass. */
export interface WeightedValue {
  value: number;
  probability: number;
}

/** Exact joint distribution entry for upgrade roll allocation across 4 substats. */
export interface UpgradeAllocationOutcome {
  counts: readonly [number, number, number, number];
  probability: number;
}

/** Histogram bin for damage or gain distributions. */
export interface DistributionBin {
  from: number;
  to: number;
  probability: number;
}

/** Summary statistics for a scalar random variable (e.g. damage or gain). */
export interface QuantileSummary {
  mean: number;
  stdDev: number;
  min: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
}

/** Conditional base-roll specification for one substat under 口径 1 (conditional exact). */
export interface SubstatBaseRollInfo {
  stat: SubstatStatKey;
  observedValue: number;
  rolls?: number;
  tiers?: ArtifactRollTiers;
  baseRollDistribution?: readonly WeightedValue[];
}

/** Rich artifact input carrying optional conditional roll history for reroll / upgrade analysis. */
export interface ProjectionArtifactInput {
  id: string;
  setId: string;
  slot: ArtifactSlot;
  level: number;
  mainStat: StatKey;
  mainValue: number;
  substats: readonly SubstatBaseRollInfo[];
  initialFourLineProbability?: number;
}

/** Progress payload emitted during long-running projection tasks. */
export interface ProjectionProgress {
  phase: string;
  completed: number;
  total: number;
  ratio: number;
}

/* ===========================
 * 1. Dust of Enlightenment (启圣之尘)
 * =========================== */

export type DustGuaranteeTier = 2 | 3 | 4;

export interface DustRerollRequest extends ProjectionEvaluationContext {
  actorId: string;
  recordId?: string;
  statConstraints?: OptimizerStatConstraints;
  currentPieces: readonly FastArtifactPiece[];
  targetPiece: ProjectionArtifactInput;
  guaranteeTier: DustGuaranteeTier;
  initialLinesOverride?: 3 | 4;
  selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
  tierPrecision?: 'exact' | 'average';
  histogramBins?: number;
}

export interface DustPairOptionResult {
  selectedStats: readonly [SubstatStatKey, SubstatStatKey];
  expectedDamage: number;
  expectedGain: number;
  expectedGainRatio: number;
  gainPerDust: number;
  gainRatioPerDust: number;
  improveProbability: number;
  probGainAtLeast2Pct: number;
  probGainAtLeast5Pct: number;
  quantiles: QuantileSummary;
  gainHistogram: DistributionBin[];
}

export interface DustRerollResult {
  pieceId: string;
  slot: ArtifactSlot;
  setId: string;
  dustCost: number;
  guaranteeTier: DustGuaranteeTier;
  initialFourLineProbability: number;
  baseDamage: number;
  bestOption: DustPairOptionResult;
  allOptions: DustPairOptionResult[];
  equivalentDomainRuns?: number;
}

export interface DustInventoryRankRequest extends ProjectionEvaluationContext {
  actors: readonly ProjectionActorSpec[];
  guaranteeTier: DustGuaranteeTier;
  topN?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface DustInventoryRankEntry {
  actorId: string;
  actorName: string;
  pieceId: string;
  slot: ArtifactSlot;
  setId: string;
  mainStat: StatKey;
  isEquipped: boolean;
  dustCost: number;
  initialFourLineProbability: number;
  bestSelectedStats: readonly [SubstatStatKey, SubstatStatKey];
  expectedGain: number;
  expectedGainRatio: number;
  gainPerDust: number;
  gainRatioPerDust: number;
  improveProbability: number;
}

export interface DustInventoryRankResult {
  baseDamage: number;
  guaranteeTier: DustGuaranteeTier;
  scannedCount: number;
  entries: DustInventoryRankEntry[];
}

/* ===========================
 * 2. Sanctifying Elixir (祝圣之霜)
 * =========================== */

export interface ElixirAnalysisRequest extends ProjectionEvaluationContext {
  actors: readonly ProjectionActorSpec[];
  slots?: readonly ArtifactSlot[];
  topN?: number;
  samples?: number;
  seed?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface ElixirOptionResult {
  actorId: string;
  actorName: string;
  slot: ArtifactSlot;
  setId: string;
  mainStat: StatKey;
  selectedSubstats: readonly [SubstatStatKey, SubstatStatKey];
  elixirCost: number;
  baseDamage: number;
  expectedDamage: number;
  expectedGain: number;
  expectedGainRatio: number;
  gainPerElixir: number;
  gainRatioPerElixir: number;
  improveProbability: number;
  quantiles: QuantileSummary;
  gainHistogram: DistributionBin[];
}

export interface ElixirAnalysisResult {
  baseDamage: number;
  targetSetId?: string;
  entries: ElixirOptionResult[];
}

/* ===========================
 * 3. Unfinished Artifact Upgrade Decision (up-model)
 * =========================== */

export interface UpgradeDecisionRequest extends ProjectionEvaluationContext {
  actorId: string;
  recordId?: string;
  statConstraints?: OptimizerStatConstraints;
  currentPieces: readonly FastArtifactPiece[];
  candidatePiece: ProjectionArtifactInput;
  targetDamage?: number;
  targetGainRatio?: number;
  samples?: number;
  seed?: number;
}

export interface UpgradeCheckpointAdvice {
  targetLevel: 4 | 8 | 12 | 16 | 20;
  additionalExpCost: number;
  expectedGainIfContinue: number;
  beatBaselineProbability: number;
}

export interface UpgradeDecisionResult {
  pieceId: string;
  slot: ArtifactSlot;
  currentLevel: number;
  remainingRolls: number;
  hasFourSubstats: boolean;
  baseDamage: number;
  targetDamage: number;
  beatBaselineProbability: number;
  reachTargetProbability: number;
  expectedFinalDamage: number;
  expectedGain: number;
  expectedGainRatio: number;
  remainingExpCost: number;
  remainingMoraCost: number;
  gainPer10kExp: number;
  recommendation: 'continue' | 'gamble-next' | 'stop';
  quantiles: QuantileSummary;
  gainHistogram: DistributionBin[];
  checkpoints: UpgradeCheckpointAdvice[];
}

/* ===========================
 * 4. Farming Evolution & N-Run ROI (成长推演 & 刷本收益)
 * =========================== */

export type FarmingStartMode = 'current-build' | 'current-inventory' | 'scratch';
export type FarmingSolverMode = 'analytic' | 'monte-carlo';
export type EnhanceStrategyPreset = 'strict' | 'standard' | 'relaxed';

export interface EnhanceStrategyConfig {
  preset: EnhanceStrategyPreset;
  minUsefulInitialSubstats: number;
  gambleThreeLineToPlus4: boolean;
  checkpointMinUsefulRolls: {
    '8': number;
    '12': number;
    '16': number;
  };
}

export interface FarmingChannelConfig {
  id: string;
  label: string;
  domainSetId: string;
  companionSetId?: string;
  targetSetProbability?: number;
  strongboxSetId?: string;
  elixirSchedule?: {
    everyRuns: number;
    slot: ArtifactSlot | 'auto-weakest';
    mainStat?: StatKey;
    selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  };
  strategy: EnhanceStrategyConfig;
}

export interface FarmingEvolutionRequest extends ProjectionEvaluationContext {
  actors: readonly ProjectionActorSpec[];
  startMode: FarmingStartMode;
  /** Solver algorithm: `'analytic'` (FORM exact distribution / order statistics, default) or `'monte-carlo'` (full nonlinear trajectory sim). */
  solver?: FarmingSolverMode;
  initialInventory?: readonly FastArtifactPiece[];
  channel: FarmingChannelConfig;
  maxRuns: number;
  checkpoints?: readonly number[];
  resinPerDay?: number;
  trials?: number;
  seed?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface FarmingCheckpointPoint {
  runs: number;
  resin: number;
  days: number;
  damage: QuantileSummary;
  expectedGain: number;
  expectedGainRatio: number;
  zeroGainProbability: number;
  slotReplaceRate: Readonly<Record<ArtifactSlot, number>>;
  cumulativeFodderExpGained: number;
  cumulativeExpSpent: number;
  netExpBalance: number;
  cumulativeMoraSpent: number;
}

export interface SlotWeaknessDiagnosis {
  slot: ArtifactSlot;
  currentPieceId: string | null;
  replaceProbabilityAtEnd: number;
  marginalSlotGain: number;
  weaknessShare: number;
  currentPercentile: number;
}

export interface ActorEvolutionBreakdown {
  actorId: string;
  actorName: string;
  expectedGain: number;
  expectedGainRatio: number;
  contributionShare: number;
  replaceProbabilityAtEnd: number;
  slotDiagnosis: SlotWeaknessDiagnosis[];
  weakestSlot: ArtifactSlot | null;
}

export interface FarmingEvolutionResult {
  solverUsed: FarmingSolverMode;
  baseDamage: number;
  trials: number;
  maxRuns: number;
  resinPerDay: number;
  points: FarmingCheckpointPoint[];
  finalGainHistogram: DistributionBin[];
  slotDiagnosis: SlotWeaknessDiagnosis[];
  offPieceSlotRate: Readonly<Record<ArtifactSlot, number>>;
  actorBreakdowns: ActorEvolutionBreakdown[];
  elapsedMs: number;
}

export interface FarmingRoiCompareRequest extends ProjectionEvaluationContext {
  actors: readonly ProjectionActorSpec[];
  startMode: FarmingStartMode;
  solver?: FarmingSolverMode;
  initialInventory?: readonly FastArtifactPiece[];
  runs: number;
  resinPerDay?: number;
  channels: readonly FarmingChannelConfig[];
  trials?: number;
  seed?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface ActorRoiContribution {
  actorId: string;
  actorName: string;
  expectedGain: number;
  expectedGainRatio: number;
  contributionShare: number;
}

export interface FarmingRoiCompareEntry {
  channelId: string;
  label: string;
  runs: number;
  resin: number;
  days: number;
  baseDamage: number;
  damage: QuantileSummary;
  expectedGain: number;
  expectedGainRatio: number;
  gainPer1000Resin: number;
  gainRatioPer1000Resin: number;
  zeroGainProbability: number;
  probGainAtLeast2Pct: number;
  probGainAtLeast5Pct: number;
  netExpBalance: number;
  slotReplaceRate: Readonly<Record<ArtifactSlot, number>>;
  offPieceSlotRate: Readonly<Record<ArtifactSlot, number>>;
  actorContributions: ActorRoiContribution[];
  gainHistogram: DistributionBin[];
}

export interface FarmingRoiCompareResult {
  solverUsed: FarmingSolverMode;
  baseDamage: number;
  runs: number;
  resin: number;
  entries: FarmingRoiCompareEntry[];
  elapsedMs: number;
}

/* ===========================
 * 5. Artifact Generator (圣遗物生成)
 * =========================== */

export type GeneratorMode = 'budget-optimal' | 'farming-quantile' | 'random-sample';
export type GeneratorRollTierPolicy = 'average' | 'high' | 'max' | 'random';

export interface ArtifactGenerateRequest extends ProjectionEvaluationContext {
  actorId: string;
  recordId?: string;
  statConstraints?: OptimizerStatConstraints;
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

export interface GeneratedArtifactOutput {
  item: ArtifactItem;
  fastPiece: FastArtifactPiece;
  effectiveRolls: number;
}

export interface ArtifactGenerateResult {
  mode: GeneratorMode;
  baseDamage: number;
  generatedDamage: number | null;
  damageGainRatio: number | null;
  panel: PanelStats | null;
  pieces: GeneratedArtifactOutput[];
  totalEffectiveRolls: number;
  constraintsSatisfied: boolean;
  summary: string;
}
