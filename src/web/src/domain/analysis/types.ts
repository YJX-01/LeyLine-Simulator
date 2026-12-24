import type {
  AnalysisTargetSpec,
  ArtifactOptimizeResult,
  ArtifactPoolFilter,
  DamageAnalysisActorMarginal,
  DamageAnalysisWorkflowResult,
  FastArtifactPiece,
  MarginalStatKey,
  OptimizationActorSpec,
  OptimizationWorkflowCandidate,
  OptimizerCandidate,
  OptimizerSearchMode,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ReverseCritFilter,
  ReverseDamageGroupFilter,
  ReverseInfusionFilter,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchEstimate,
  ReverseSearchProgress,
  RollTierMode,
} from '@leyline/engine';
import type {
  AccountArtifact,
  DamageCalculatorDocument,
  DamageResult,
  Element,
  Project,
  Value,
} from '@leyline/schema';
import type { CalculatorBuff, CalculatorHitChoice, CardTone } from '../calculator';

export type {
  AnalysisTargetSpec as VisualizationTargetInput,
  DamageAnalysisActorMarginal as ActorMarginalBreakdown,
  DamageAnalysisWorkflowResult as VisualizationAnalysisResult,
  OptimizationActorSpec as TeamActorOptimizationOption,
  ReverseCritFilter,
  ReverseDamageGroupFilter,
  ReverseLockedHit,
  ReverseOrdinaryReaction,
  ReverseSearchEstimate,
  ReverseSearchProgress as ReverseDamageProgress,
};

export type AnalysisSourceKind = 'calculator' | 'timeline';
export type TimelineAnalysisScope = 'selection' | 'time-range' | 'objective' | 'all';

export interface TimelineAnalysisTimeRange {
  startMs: number;
  endMs: number;
}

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

/** Three-state lock applied by the user to a buff card before reverse searching. */
export type ReverseBuffLockState = 'unknown' | 'on' | 'off';

/** Per-card buff constraint provided by the user. */
export interface ReverseBuffConstraint {
  cardKey: string;
  state: ReverseBuffLockState;
  activeTierId?: string;
  factOverrides?: Record<string, Value>;
}

/** Core filter options controlling reverse damage inference (<= 8 fields). */
export interface ReverseDamageOptions {
  targetDamage: number;
  critFilter: ReverseCritFilter;
  includeStandaloneReactions: boolean;
  damageGroups?: readonly ReverseDamageGroupFilter[];
  reactions?: readonly ReverseOrdinaryReaction[];
  elements?: readonly Element[];
  buffConstraints: Readonly<Record<string, ReverseBuffConstraint>>;
  enableBinarySearchStacks: boolean;
}

/** Input payload for running reverse damage search. */
export interface ReverseDamageInput {
  project: Project;
  actorId: string;
  team?: { id: string; name: string };
  options: ReverseDamageOptions;
  lockedHit?: ReverseLockedHit;
  infusion?: ReverseInfusionFilter;
  maxResults?: number;
  maxEvaluations?: number;
}

/** Concise active buff summary attached to a reverse damage match. */
export interface ReverseActiveBuffSummary {
  cardKey: string;
  title: string;
  source: string;
  originTag?: string;
  icon: CalculatorBuff['icon'];
  tone: CardTone;
  valueText: string;
  tierLabel?: string;
  stackSummary?: string;
  lockedOn: boolean;
  inherent: boolean;
}

/** Single matched hit + buff combination produced by reverse damage search. */
export interface ReverseDamageMatch {
  id: string;
  hitChoice?: CalculatorHitChoice;
  label: string;
  element: Element;
  crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction;
  infusionLabel?: string;
  hitInputSummary?: string;
  predictedDamage: number;
  absDelta: number;
  activeBuffs: ReverseActiveBuffSummary[];
  real: DamageResult;
  buffs: CalculatorBuff[];
  document: DamageCalculatorDocument;
}

/** Final result returned by the reverse damage solver. */
export interface ReverseDamageResult {
  status: 'completed' | 'budget-reached' | 'aborted';
  matches: ReverseDamageMatch[];
  stats: {
    candidateHits: number;
    survivingHits: number;
    evaluated: number;
    pruned: number;
    elapsedMs: number;
    truncated: boolean;
  };
  message?: string;
}
