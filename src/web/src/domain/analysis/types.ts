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
  CalculatorDamageGroup,
  DamageCalculatorDocument,
  DamageRequest,
  DamageResult,
  Element,
  HitRef,
  PartyInfusionElement,
  Project,
  ProjectReaction,
  StatKey,
  Value,
} from '@leyline/schema';
import type {
  ProjectionProgressPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
} from '../projection/types';
import type { CalculatorBuff, CalculatorHitChoice, CardTone } from '../calculator/worker';
import type { SingleContributorReaction } from '../workbench/real-project';

export type AnalysisSourceKind = 'calculator' | 'timeline';

/** Unified target for damage visualization analysis (static calculator is the 1-hit special case). */
export interface VisualizationTargetInput {
  source: AnalysisSourceKind;
  project: Project;
  recordIds: readonly string[];
  baseline?: Project;
  actorId?: string;
}

/** Per-actor substat marginal result measured against the entire target damage set. */
export interface ActorMarginalBreakdown {
  actorId: string;
  actorName: string;
  marginal: SubstatMarginalResult;
}

/** Options controlling substat marginal gain, attribution, and crit visualization evaluation. */
export interface VisualizationOptions {
  tier: RollTierMode;
  critMode: 'expected' | 'critical';
  maxSteps?: number;
  rollSteps?: Partial<Record<MarginalStatKey, number>>;
}

/** Aggregated visualization payload produced for one or more target damage records. */
export interface VisualizationAnalysisResult {
  marginal: SubstatMarginalResult | null;
  marginalsByActor?: ActorMarginalBreakdown[];
  attributions: EffectAttributionResult | null;
  multiplierDiff: MultiplierDiffResult | null;
  critBalance: CritBalanceSummary | null;
  recordCount?: number;
  totalExpectedDamage?: number | null;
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

/** Per-actor configuration in team joint artifact optimization. */
export interface TeamActorOptimizationOption {
  actorId: string;
  setConstraint?: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

/** Options controlling expected-damage artifact loadout optimization. */
export interface ArtifactOptimizationOptions {
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  filter?: OptimizerInventoryFilter;
  /** Single-actor (default) or multi-actor disjoint team joint optimization. */
  mode?: 'single' | 'team';
  /** Participating team actors when `mode === 'team'`. */
  teamActors?: readonly TeamActorOptimizationOption[];
  /** Team set preset (default `'fixed-existing-sets'`). */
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
  /** Present when optimizing one or more actors against a timeline target (or team joint mode). */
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

/** Allowed critical hit filter for reverse searching. */
export type ReverseCritFilter = 'any' | 'critical' | 'noncritical';

/** Damage group filter buckets aligned with CalculatorDamagePicker. */
export type ReverseDamageGroupFilter =
  | CalculatorDamageGroup
  | 'reaction'
  | 'lunar-reaction'
  | 'stellar-reaction';

/** Ordinary amplifying or catalyzing reaction choices. */
export type ReverseOrdinaryReaction = 'none' | 'vaporize' | 'melt' | 'aggravate' | 'spread';

/** Optional user-locked specific hit or standalone reaction. */
export type ReverseLockedHit =
  | { kind: 'hit'; hitRef: HitRef; hitId: string }
  | { kind: 'reaction'; family: SingleContributorReaction; element?: ProjectReaction['element']; coefficient?: number };

/** Input options controlling reverse damage inference. */
export interface ReverseDamageOptions {
  targetDamage: number;
  critFilter: ReverseCritFilter;
  includeStandaloneReactions: boolean;
  damageGroups?: readonly ReverseDamageGroupFilter[];
  lockedHit?: ReverseLockedHit;
  lockedHitDamage?: DamageRequest;
  reactions?: readonly ReverseOrdinaryReaction[];
  elements?: readonly Element[];
  partyInfusion?: 'any' | 'none' | PartyInfusionElement;
  personalInfusion?: 'any' | 'true' | 'false';
  absorbedElement?: 'any' | 'none' | Element;
  buffConstraints: Readonly<Record<string, ReverseBuffConstraint>>;
  enableBinarySearchStacks: boolean;
  stellarSwirlCoefficients?: Readonly<Record<string, number>>;
  maxResults?: number;
  maxEvaluations?: number;
}

/** Input payload for running reverse damage search. */
export interface ReverseDamageInput {
  project: Project;
  actorId: string;
  team?: { id: string; name: string };
  options: ReverseDamageOptions;
}

/** Live progress event emitted during reverse damage search. */
export interface ReverseDamageProgress {
  phase: 'preparing' | 'scanning-hits' | 'searching-buffs' | 'refining-matches' | 'completed';
  hitsTotal: number;
  hitsScanned: number;
  hitsPruned: number;
  stageDone: number;
  stageTotal: number;
  currentLabel?: string;
  evaluated: number;
  pruned: number;
  matchesFound: number;
  bestAbsDelta?: number;
  ratio: number;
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
  actorId: string;
  hitKind: 'hit' | 'reaction';
  hitChoice?: CalculatorHitChoice;
  standalone?: ProjectReaction;
  label: string;
  code?: string;
  sourceLabel: string;
  element: Element;
  crit: 'critical' | 'noncritical';
  reaction: ReverseOrdinaryReaction;
  reactionLabel?: string;
  infusionLabel?: string;
  hitInputSummary?: string;
  predictedDamage: number;
  roundedDamage: number;
  delta: number;
  absDelta: number;
  activeBuffs: ReverseActiveBuffSummary[];
  activeBuffCount: number;
  real: DamageResult;
  damage: DamageRequest;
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

/** Live estimate of the search space size shown as the user locks conditions. */
export interface ReverseSearchEstimate {
  candidateHits: number;
  scenarioCount: number;
  unknownBuffCount: number;
  lockedOnCount: number;
  lockedOffCount: number;
  estimatedCombinations: number;
}

/** Worker request for damage visualization analysis. */
export interface VisualizeWorkerRequest {
  taskId: number;
  kind: 'visualize';
  document?: DamageCalculatorDocument;
  target?: VisualizationTargetInput;
  options: VisualizationOptions;
}

/** Worker request for streaming artifact optimization. */
export interface OptimizeWorkerRequest {
  taskId: number;
  kind: 'optimize';
  document?: DamageCalculatorDocument;
  target?: VisualizationTargetInput;
  inventory: readonly AccountArtifact[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  options: ArtifactOptimizationOptions;
}

/** Worker request for streaming reverse damage inference. */
export interface ReverseWorkerRequest {
  taskId: number;
  kind: 'reverse';
  input: ReverseDamageInput;
}

/** Worker request for streaming artifact projection analysis. */
export interface ProjectionWorkerRequest {
  taskId: number;
  kind: 'projection';
  payload: ProjectionTaskPayload;
}

/** Request payload posted to `analysis.worker.ts`. */
export type AnalysisWorkerRequest =
  | VisualizeWorkerRequest
  | OptimizeWorkerRequest
  | ReverseWorkerRequest
  | ProjectionWorkerRequest;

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

/** Streaming worker progress event emitted during reverse damage inference. */
export interface ReverseProgressWorkerResponse {
  taskId: number;
  kind: 'reverse-progress';
  progress: ReverseDamageProgress;
}

/** Final worker response carrying reverse damage inference results or error. */
export interface ReverseResultWorkerResponse {
  taskId: number;
  kind: 'reverse-result';
  result?: ReverseDamageResult;
  error?: string;
}

/** Streaming worker progress event emitted during artifact projection. */
export interface ProjectionProgressWorkerResponse {
  taskId: number;
  kind: 'projection-progress';
  progress: ProjectionProgressPayload;
}

/** Final worker response carrying artifact projection result or error. */
export interface ProjectionResultWorkerResponse {
  taskId: number;
  kind: 'projection-result';
  result?: ProjectionTaskResult;
  error?: string;
}

/** Response payload returned from `analysis.worker.ts`. */
export type AnalysisWorkerResponse =
  | VisualizeWorkerResponse
  | OptimizeProgressWorkerResponse
  | OptimizeResultWorkerResponse
  | ReverseProgressWorkerResponse
  | ReverseResultWorkerResponse
  | ProjectionProgressWorkerResponse
  | ProjectionResultWorkerResponse;
