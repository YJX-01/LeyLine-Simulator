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

/** Common evaluation context shared by all single-character artifact projection engines. */
export interface ProjectionEvaluationContext {
  project: Project;
  actorId: string;
  recordId?: string;
  recordIds?: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  artifactMain: ArtifactMainTable;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  forceCritMode?: AnalysisCritMode;
  panelConstraintMode?: PanelConstraintMode;
  statConstraints?: OptimizerStatConstraints;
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
  /** Recorded or reconstructed total roll count if unambiguous. */
  rolls?: number;
  /** Recorded or reconstructed 4-tier counts `[t7, t8, t9, t10]` when known. */
  tiers?: ArtifactRollTiers;
  /** Explicit discrete distribution of the original base roll (sums to 1). */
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
  /** Explicit probability of initial 4-line start (`0` = 3-line, `1` = 4-line, intermediate = posterior). */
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
  /** Current 5-slot (or partial) equipped build for the target actor. */
  currentPieces: readonly FastArtifactPiece[];
  /** Target +20 artifact to reshape (may be equipped or from inventory). */
  targetPiece: ProjectionArtifactInput;
  /** Guarantee tier: 2 (normal), 3 (advanced), 4 (decreed). */
  guaranteeTier: DustGuaranteeTier;
  /** Optional override for initial substat line count (`3` or `4`). */
  initialLinesOverride?: 3 | 4;
  /** Optional explicit selection of 2 substats; when omitted, evaluates all 6 pairs and ranks them. */
  selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
  /** Whether to evaluate all 4-tier roll convolutions (`'exact'`) or average upgrade tier (`'average'`). Default `'exact'`. */
  tierPrecision?: 'exact' | 'average';
  /** Number of histogram bins for gain distribution (default 20). */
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
  /** Optional estimate of equivalent domain runs if computed. */
  equivalentDomainRuns?: number;
}

export interface DustInventoryRankRequest extends ProjectionEvaluationContext {
  currentPieces: readonly FastArtifactPiece[];
  candidates: readonly ProjectionArtifactInput[];
  guaranteeTier: DustGuaranteeTier;
  setConstraint?: OptimizerSetConstraint;
  topN?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface DustInventoryRankEntry {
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
  currentPieces: readonly FastArtifactPiece[];
  /** Target set ID to craft (defaults to the actor's primary set). */
  targetSetId: string;
  /** Optional slot filter (defaults to all 5 slots). */
  slots?: readonly ArtifactSlot[];
  /** Optional explicit main stats per variable slot; when omitted, auto-selects top relevant main stats. */
  mainStatsBySlot?: Partial<Record<ArtifactSlot, readonly StatKey[]>>;
  /** Optional fixed 2 substats per slot; when omitted, auto-picks top marginal substats. */
  selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  /** Number of Monte Carlo samples per candidate recipe (default 1500, seeded). */
  samples?: number;
  seed?: number;
}

export interface ElixirOptionResult {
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
  targetSetId: string;
  entries: ElixirOptionResult[];
}

/* ===========================
 * 3. Unfinished Artifact Upgrade Decision (up-model)
 * =========================== */

export interface UpgradeDecisionRequest extends ProjectionEvaluationContext {
  currentPieces: readonly FastArtifactPiece[];
  /** Unfinished 5-star artifact (+0..+16). */
  candidatePiece: ProjectionArtifactInput;
  /** Target damage threshold; defaults to `baseDamage` (i.e. beating current equipped build). */
  targetDamage?: number;
  /** Optional custom target gain ratio (e.g. `0.02` for +2% over baseline). */
  targetGainRatio?: number;
  /** Monte Carlo samples when missing 4th substat or >=4 remaining rolls (default 2000, seeded). */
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
  /** Minimum effective substats required on a +0 piece to test/level it. */
  minUsefulInitialSubstats: number;
  /** Whether a 3-line piece with (minUsefulInitialSubstats - 1) useful lines is leveled to +4 to check the 4th line. */
  gambleThreeLineToPlus4: boolean;
  /** Minimum total useful rolls required at +8 / +12 / +16 to continue leveling. */
  checkpointMinUsefulRolls: {
    '8': number;
    '12': number;
    '16': number;
  };
}

export interface FarmingChannelConfig {
  id: string;
  label: string;
  /** Target set being farmed in domain (or primary 4pc set). */
  domainSetId: string;
  /** Secondary set dropped in the same domain (optional; useful for 2+2). */
  companionSetId?: string;
  /** Probability that a 5-star drop belongs to `domainSetId` (default 0.5). */
  targetSetProbability?: number;
  /** Feed rejected 5-star drops into Strongbox (3 -> 1) for this set ID. */
  strongboxSetId?: string;
  /** Optional Sanctifying Elixir crafts applied periodically during farming. */
  elixirSchedule?: {
    everyRuns: number;
    slot: ArtifactSlot | 'auto-weakest';
    mainStat?: StatKey;
    selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
  };
  strategy: EnhanceStrategyConfig;
}

export interface FarmingEvolutionRequest extends ProjectionEvaluationContext {
  startMode: FarmingStartMode;
  /** Solver algorithm: `'analytic'` (FORM exact distribution / order statistics, default) or `'monte-carlo'` (full nonlinear trajectory sim). */
  solver?: FarmingSolverMode;
  currentPieces: readonly FastArtifactPiece[];
  initialInventory?: readonly FastArtifactPiece[];
  setConstraint: OptimizerSetConstraint;
  channel: FarmingChannelConfig;
  /** Maximum domain runs to simulate (20 resin/run). */
  maxRuns: number;
  /** Explicit checkpoint run numbers (auto-generated if omitted). */
  checkpoints?: readonly number[];
  /** Daily resin used to convert runs -> days (default 180). */
  resinPerDay?: number;
  /** Parallel seeded trajectories (default 800). */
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
  /** Expected damage gain if this single slot were replaced by an end-of-horizon farmed piece. */
  marginalSlotGain: number;
  /** Share of total single-slot improvement potential (`0..1`). */
  weaknessShare: number;
  /** Approximate percentile of current piece among end-of-horizon farmed pieces (`0..1`). */
  currentPercentile: number;
}

export interface FarmingEvolutionResult {
  solverUsed?: FarmingSolverMode;
  baseDamage: number;
  trials: number;
  maxRuns: number;
  resinPerDay: number;
  points: FarmingCheckpointPoint[];
  finalGainHistogram: DistributionBin[];
  slotDiagnosis: SlotWeaknessDiagnosis[];
  offPieceSlotRate: Readonly<Record<ArtifactSlot, number>>;
  elapsedMs: number;
}

export interface FarmingRoiCompareRequest extends ProjectionEvaluationContext {
  startMode: FarmingStartMode;
  /** Solver algorithm: `'analytic'` (FORM exact distribution, default) or `'monte-carlo'` (full nonlinear trajectory sim). */
  solver?: FarmingSolverMode;
  currentPieces: readonly FastArtifactPiece[];
  initialInventory?: readonly FastArtifactPiece[];
  setConstraint: OptimizerSetConstraint;
  runs: number;
  resinPerDay?: number;
  channels: readonly FarmingChannelConfig[];
  trials?: number;
  seed?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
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
  gainHistogram: DistributionBin[];
}

export interface FarmingRoiCompareResult {
  solverUsed?: FarmingSolverMode;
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
  mode: GeneratorMode;
  setConstraint: OptimizerSetConstraint;
  /** Explicit main stats for sands/goblet/circlet (auto-chosen for max damage if omitted). */
  mainStats?: Partial<Record<'sands' | 'goblet' | 'circlet', StatKey>>;
  /** Budget mode: total effective substat rolls across all 5 pieces (e.g. 20, 24, 28, 32). */
  totalEffectiveRolls?: number;
  /** Budget mode: roll tier quality policy. */
  rollTierPolicy?: GeneratorRollTierPolicy;
  /** Budget mode: initial substat line count per piece (`3` or `4`, default `4`). */
  initialLines?: 3 | 4;
  /** Farming quantile mode: target domain runs & percentile (`0.25` | `0.5` | `0.75` | `0.9`). */
  targetRuns?: number;
  targetQuantile?: number;
  /** Random sample mode: source channel, target slot (or `'all'` for 5-piece set), count, and optional elixir choices. */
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

/* ===========================
 * 6. Team Joint Projection (全队联合推演)
 * =========================== */

export interface TeamProjectionActorSpec {
  actorId: string;
  actorName: string;
  currentPieces: readonly FastArtifactPiece[];
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  /** Optional +20 candidates (equipped + inventory) for cross-actor Dust ranking. */
  dustCandidates?: readonly ProjectionArtifactInput[];
}

export interface TeamProjectionContext {
  project: Project;
  recordIds: readonly string[];
  actors: readonly TeamProjectionActorSpec[];
  candidateSets: readonly ArtifactSetDefinition[];
  artifactMain: ArtifactMainTable;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  forceCritMode?: AnalysisCritMode;
  panelConstraintMode?: PanelConstraintMode;
}

export interface TeamFarmingEvolutionRequest extends TeamProjectionContext {
  startMode: FarmingStartMode;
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

export interface TeamActorEvolutionBreakdown {
  actorId: string;
  actorName: string;
  expectedGain: number;
  expectedGainRatio: number;
  /** Share of total summed team gain potential across actors (`0..1`). */
  contributionShare: number;
  replaceProbabilityAtEnd: number;
  slotDiagnosis: SlotWeaknessDiagnosis[];
  weakestSlot: ArtifactSlot | null;
}

export interface TeamFarmingEvolutionResult {
  solverUsed: FarmingSolverMode;
  baseDamage: number;
  trials: number;
  maxRuns: number;
  resinPerDay: number;
  points: FarmingCheckpointPoint[];
  finalGainHistogram: DistributionBin[];
  actorBreakdowns: TeamActorEvolutionBreakdown[];
  elapsedMs: number;
}

export interface TeamFarmingRoiCompareRequest extends TeamProjectionContext {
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

export interface TeamActorRoiContribution {
  actorId: string;
  actorName: string;
  expectedGain: number;
  expectedGainRatio: number;
  contributionShare: number;
}

export interface TeamFarmingRoiCompareEntry {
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
  actorContributions: TeamActorRoiContribution[];
  gainHistogram: DistributionBin[];
}

export interface TeamFarmingRoiCompareResult {
  solverUsed: FarmingSolverMode;
  baseDamage: number;
  runs: number;
  resin: number;
  entries: TeamFarmingRoiCompareEntry[];
  elapsedMs: number;
}

export interface TeamDustRankRequest extends TeamProjectionContext {
  guaranteeTier: DustGuaranteeTier;
  topN?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface TeamDustRankEntry extends DustInventoryRankEntry {
  actorId: string;
  actorName: string;
}

export interface TeamDustRankResult {
  baseDamage: number;
  guaranteeTier: DustGuaranteeTier;
  scannedCount: number;
  entries: TeamDustRankEntry[];
}

export interface TeamElixirAnalysisRequest extends TeamProjectionContext {
  slots?: readonly ArtifactSlot[];
  topN?: number;
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

export interface TeamElixirOptionResult extends ElixirOptionResult {
  actorId: string;
  actorName: string;
}

export interface TeamElixirAnalysisResult {
  baseDamage: number;
  entries: TeamElixirOptionResult[];
}
