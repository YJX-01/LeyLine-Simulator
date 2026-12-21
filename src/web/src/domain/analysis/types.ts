import type {
  ArtifactOptimizeResult,
  CritBalanceSummary,
  EffectAttributionResult,
  FastArtifactPiece,
  MarginalStatKey,
  MultiplierDiffResult,
  OptimizerCandidate,
  OptimizerSearchMode,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ReverseSearchProgress,
  RollTierMode,
  SubstatMarginalResult,
} from '@leyline/engine';
import type {
  AccountArtifact,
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
import type { CalculatorBuff, CalculatorHitChoice, CardTone } from '../calculator/worker';
import type { SingleContributorReaction } from '../workbench/real-project';

export type AnalysisSourceKind = 'calculator' | 'timeline';
export type TimelineAnalysisScope = 'selection' | 'time-range' | 'objective' | 'all';

export interface TimelineAnalysisTimeRange {
  startMs: number;
  endMs: number;
}

export interface VisualizationTargetInput {
  source: AnalysisSourceKind;
  project: Project;
  recordIds: readonly string[];
  actorId?: string;
  baseline?: Project;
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

/** Options controlling expected-damage artifact loadout optimization (P-07: untouched). */
export interface ArtifactOptimizationOptions {
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  filter?: OptimizerInventoryFilter;
  mode?: 'single' | 'team';
  teamActors?: readonly TeamActorOptimizationOption[];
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
  | { kind: 'hit'; hitRef: HitRef; hitId: string; damage?: DamageRequest }
  | { kind: 'reaction'; family: SingleContributorReaction; element?: ProjectReaction['element']; coefficient?: number };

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
  infusion?: {
    party?: 'any' | 'none' | PartyInfusionElement;
    personal?: 'any' | 'true' | 'false';
    absorbed?: 'any' | 'none' | Element;
  };
  maxResults?: number;
  maxEvaluations?: number;
}

/** Live progress event emitted during reverse damage search. */
export type ReverseDamageProgress = ReverseSearchProgress;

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
