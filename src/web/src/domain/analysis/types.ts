import type {
  ArtifactOptimizeResult,
  CritBalanceSummary,
  EffectAttributionResult,
  FastArtifactPiece,
  MarginalStatKey,
  MultiplierDiffResult,
  OptimizerCandidate,
  OptimizerProgress,
  OptimizerSearchMode,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  RollTierMode,
  SubstatMarginalResult,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
  StatKey,
} from '@leyline/schema';

/** Options controlling substat marginal gain, attribution, and crit visualization evaluation. */
export interface VisualizationOptions {
  tier: RollTierMode;
  critMode: 'expected' | 'critical';
  maxSteps?: number;
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
}

/** Aggregated visualization payload produced for a single calculator damage record. */
export interface VisualizationAnalysisResult {
  marginal: SubstatMarginalResult | null;
  attributions: EffectAttributionResult | null;
  multiplierDiff: MultiplierDiffResult | null;
  critBalance: CritBalanceSummary;
}

/** Allowed main stats per variable artifact slot. */
export interface MainStatFilterMap {
  sands?: readonly StatKey[];
  goblet?: readonly StatKey[];
  circlet?: readonly StatKey[];
}

/** Inventory pre-filter options applied before fast artifact optimization. */
export interface OptimizerInventoryFilter {
  minLevel?: number;
  fiveStarOnly?: boolean;
  excludeEquippedByOthers?: boolean;
  favoritesOnly?: boolean;
  mainStats?: MainStatFilterMap;
}

/** Options controlling expected-damage artifact loadout optimization. */
export interface ArtifactOptimizationOptions {
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  filter?: OptimizerInventoryFilter;
}

/** Re-evaluated canonical optimization candidate ready for presentation and actions. */
export interface OptimizationCandidateView {
  rank: number;
  key: string;
  pieces: readonly AccountArtifact[];
  fastPieces: readonly FastArtifactPiece[];
  setCounts: Record<string, number>;
  expectedDamage: number;
  baselineDamage: number | null;
  delta: number | null;
  deltaPercent: number | null;
  panel: OptimizerCandidate['panel'];
  multiplierDiff: MultiplierDiffResult | null;
}

/** Complete optimization result returned by the domain pipeline and worker. */
export interface ArtifactOptimizationResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  baselineDamage: number | null;
  candidates: OptimizationCandidateView[];
  stats: ArtifactOptimizeResult['stats'];
  candidatePieceCount: number;
  hasNonMonotonicWarning: boolean;
  message?: string;
}

/** Worker request for damage visualization analysis. */
export interface VisualizeWorkerRequest {
  taskId: number;
  kind: 'visualize';
  document: DamageCalculatorDocument;
  options: VisualizationOptions;
}

/** Worker request for streaming artifact optimization. */
export interface OptimizeWorkerRequest {
  taskId: number;
  kind: 'optimize';
  document: DamageCalculatorDocument;
  inventory: readonly AccountArtifact[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  options: ArtifactOptimizationOptions;
}

/** Request payload posted to `analysis.worker.ts`. */
export type AnalysisWorkerRequest = VisualizeWorkerRequest | OptimizeWorkerRequest;

/** Worker response carrying damage visualization results. */
export interface VisualizeWorkerResponse {
  taskId: number;
  kind: 'visualize';
  result?: VisualizationAnalysisResult;
  error?: string;
}

/** Streaming worker progress event emitted during artifact optimization. */
export interface OptimizeProgressWorkerResponse {
  taskId: number;
  kind: 'optimize-progress';
  progress: OptimizerProgress;
}

/** Final worker response carrying artifact optimization results or error. */
export interface OptimizeResultWorkerResponse {
  taskId: number;
  kind: 'optimize-result';
  result?: ArtifactOptimizationResult;
  error?: string;
}

/** Response payload returned from `analysis.worker.ts`. */
export type AnalysisWorkerResponse =
  | VisualizeWorkerResponse
  | OptimizeProgressWorkerResponse
  | OptimizeResultWorkerResponse;
