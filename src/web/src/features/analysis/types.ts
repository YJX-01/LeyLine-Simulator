import type {
  AnalysisTargetSpec,
  ArtifactOptimizeResult,
  ArtifactPoolFilter,
  DamageAnalysisWorkflowResult,
  FastArtifactPiece,
  MarginalStatKey,
  OptimizationActorSpec,
  OptimizationWorkflowCandidate,
  OptimizerCandidate,
  OptimizerProgress,
  OptimizerSearchMode,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  RollTierMode,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
} from '@leyline/schema';

/** Options controlling substat marginal gain, attribution, and crit visualization evaluation. */
export interface VisualizationOptions {
  tier: RollTierMode;
  critMode: 'expected' | 'critical';
  maxSteps?: number;
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
}

/** Inventory pre-filter options applied before fast artifact optimization. */
export interface OptimizerInventoryFilter {
  minLevel?: number;
  fiveStarOnly?: boolean;
  excludeEquippedByOthers?: boolean;
  favoritesOnly?: boolean;
  mainStats?: ArtifactPoolFilter['mainStats'];
}

/** Options controlling expected-damage artifact loadout optimization (`teamActors` selects team joint mode). */
export interface ArtifactOptimizationOptions {
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  filter?: OptimizerInventoryFilter;
  teamActors?: readonly OptimizationActorSpec[];
  teamSetPreset?: 'fixed-existing-sets' | 'custom';
}

/** Per-actor loadout slice inside a single-actor or team optimization candidate. */
export interface OptimizationCandidateActorView {
  actorId: string;
  actorName: string;
  pieces: readonly AccountArtifact[];
  fastPieces: readonly FastArtifactPiece[];
  setCounts: Record<string, number>;
  panel: OptimizerCandidate['panel'];
}

/** Re-evaluated canonical optimization candidate ready for presentation and actions. */
export interface OptimizationCandidateView extends Omit<OptimizationWorkflowCandidate, 'pieceIds' | 'actors'> {
  pieces: readonly AccountArtifact[];
  actors?: readonly OptimizationCandidateActorView[];
}

/** Complete optimization result returned by the domain pipeline and worker. */
export interface ArtifactOptimizationResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  baselineDamage: number | null;
  candidates: OptimizationCandidateView[];
  stats: ArtifactOptimizeResult['stats'];
  candidatePieceCount: number;
  hasNonMonotonicWarning: boolean;
  mode?: 'single' | 'team';
  recordCount?: number;
  resolvedConstraints?: Readonly<Record<string, OptimizerSetConstraint>>;
  message?: string;
}

export type AnalysisFeatureWorkerRequest =
  | {
      taskId: number;
      kind: 'visualize';
      document?: DamageCalculatorDocument;
      target?: AnalysisTargetSpec;
      options: VisualizationOptions;
    }
  | {
      taskId: number;
      kind: 'optimize';
      document?: DamageCalculatorDocument;
      target?: AnalysisTargetSpec;
      inventory: readonly AccountArtifact[];
      candidateSets: readonly ArtifactSetDefinition[];
      actorId?: string;
      equippedByOthersIds?: readonly string[];
      favoriteIds?: readonly string[];
      options: ArtifactOptimizationOptions;
    };

export type AnalysisFeatureWorkerResponse =
  | { taskId: number; kind: 'visualize'; result?: DamageAnalysisWorkflowResult; error?: string }
  | { taskId: number; kind: 'optimize-progress'; progress: OptimizerProgress }
  | { taskId: number; kind: 'optimize-result'; result?: ArtifactOptimizationResult; error?: string };
