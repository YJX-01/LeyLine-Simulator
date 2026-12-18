import type {
  ArtifactSetDefinition,
  Build,
  Project,
  StatKey,
} from '@leyline/schema';
import type { AnalysisCritMode } from '../damage';
import type {
  FastActorStatOverride,
  FastArtifactPiece,
  OptimizerStatConstraints,
  PanelConstraintMode,
  SetComboEvaluator,
} from '../fast-evaluator';

export type ArtifactSlot = Build['artifacts'][number]['slot'];
export type PanelStats = ReturnType<SetComboEvaluator['readPanel']>;
export type PanelKey = keyof PanelStats;

export type OptimizerSetConstraint =
  | { mode: 'set4'; setId: string }
  | { mode: 'set22'; pairs: readonly (readonly [string, string])[] }
  | { mode: 'set2'; setId: string }
  | { mode: 'any' };

export type OptimizerSearchMode = 'exact-bnb' | 'heuristic-prefilter';

export interface OptimizerProgress {
  evaluated: number;
  pruned: number;
  estimatedTotal: number;
  ratio: number;
  bestScore: number;
  phase: string;
}

export interface OptimizerCandidate {
  pieces: readonly FastArtifactPiece[];
  score: number;
  setCounts: Record<string, number>;
  panel: PanelStats;
}

export interface ArtifactOptimizeRequest {
  project: Project;
  actorId: string;
  /** Single target damage record ID (kept for backwards compatibility). */
  recordId?: string;
  /** Target damage record IDs evaluated and summed on a shared runtime. */
  recordIds?: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  inventory: readonly FastArtifactPiece[];
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  /** Override crit mode across all target hits (e.g. 'expected' for dynamic timeline optimization). */
  forceCritMode?: AnalysisCritMode;
  /** Panel evaluation mode for constraints and output panels: 'hit' (default) or 'static'. */
  panelConstraintMode?: PanelConstraintMode;
  /** Optional stat/set overrides for other actors in the team (used during joint optimization). */
  actorOverrides?: Readonly<Record<string, FastActorStatOverride>>;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

export interface ArtifactOptimizeResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  candidates: OptimizerCandidate[];
  stats: {
    evaluated: number;
    pruned: number;
    elapsedMs: number;
    usPerEval: number;
    patternCount: number;
  };
  hasNonMonotonicWarning: boolean;
  message?: string;
}

export interface TeamActorOptimizeSpec {
  actorId: string;
  /** Optional explicit set constraint; when omitted under fixed-existing-sets preset, derived from current build. */
  setConstraint?: OptimizerSetConstraint;
  /** Panel lower-bound constraints for this actor. */
  statConstraints?: OptimizerStatConstraints;
}

export interface TeamArtifactOptimizeRequest {
  project: Project;
  actors: readonly TeamActorOptimizeSpec[];
  recordIds: readonly string[];
  candidateSets: readonly ArtifactSetDefinition[];
  inventory: readonly FastArtifactPiece[];
  /** Default 'fixed-existing-sets': derives fixed 2pc/4pc set constraints from each actor's current build. */
  setPreset?: 'fixed-existing-sets' | 'custom';
  /** Crit mode override across target hits (defaults to 'expected'). */
  forceCritMode?: AnalysisCritMode;
  /** Panel constraint mode (defaults to 'static'). */
  panelConstraintMode?: PanelConstraintMode;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK?: number;
  perActorPoolSize?: number;
  maxCoordinateRounds?: number;
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

export interface TeamActorLoadoutCandidate {
  actorId: string;
  pieces: readonly FastArtifactPiece[];
  setCounts: Record<string, number>;
  panel: PanelStats;
}

export interface TeamOptimizerCandidate {
  score: number;
  actors: readonly TeamActorLoadoutCandidate[];
}

export interface TeamArtifactOptimizeResult {
  status: 'completed' | 'aborted' | 'infeasible' | 'unsupported';
  candidates: TeamOptimizerCandidate[];
  resolvedConstraints: Readonly<Record<string, OptimizerSetConstraint>>;
  stats: {
    evaluated: number;
    pruned: number;
    elapsedMs: number;
    usPerEval: number;
    rounds: number;
  };
  hasNonMonotonicWarning: boolean;
  message?: string;
}

export const SLOT_INDEX_MAP: Readonly<Record<ArtifactSlot, number>> = {
  flower: 0,
  plume: 1,
  sands: 2,
  goblet: 3,
  circlet: 4,
};

export const PROGRESS_INTERVAL_MASK = 2047;
export const DEFAULT_PREFILTER_LIMIT = 10;
export const DEFAULT_TOP_K = 10;
export const BOUND_TOLERANCE = 1e-12;
export const WARM_START_COOLDOWN_DEPTH = 6;
export const LEAF_CHUNK_SIZE = 8;
export const LEAF_CHUNKING_THRESHOLD = 10;

export const PANEL_CONSTRAINT_MAPPING: readonly { panelKey: PanelKey; constraintKey: keyof OptimizerStatConstraints }[] = [
  { panelKey: 'hp', constraintKey: 'minHp' },
  { panelKey: 'attack', constraintKey: 'minAttack' },
  { panelKey: 'defense', constraintKey: 'minDefense' },
  { panelKey: 'elementalMastery', constraintKey: 'minElementalMastery' },
  { panelKey: 'energyRecharge', constraintKey: 'minEnergyRecharge' },
  { panelKey: 'critRate', constraintKey: 'minCritRate' },
  { panelKey: 'critDamage', constraintKey: 'minCritDamage' },
];

export interface PreparedPiece {
  piece: FastArtifactPiece;
  slotIndex: number;
  vec: Float64Array;
}

export interface RankedPiece {
  item: PreparedPiece;
  heuristic: number;
}

export interface LeafChunk {
  pieces: PreparedPiece[];
  superVec: Float64Array;
}

export interface MainStatGroup {
  mainStat: StatKey;
  pieces: PreparedPiece[];
  superVec: Float64Array;
  bestHeuristic: number;
  chunks?: LeafChunk[];
}

export interface SlotBucket {
  slotIndex: number;
  pieces: PreparedPiece[];
  superVec: Float64Array;
  groups: MainStatGroup[];
  groupByMainStat: Map<StatKey, MainStatGroup>;
}

export type LeafMatchFn = (
  f0: FastArtifactPiece,
  f1: FastArtifactPiece,
  f2: FastArtifactPiece,
  f3: FastArtifactPiece,
  f4: FastArtifactPiece,
) => boolean;

export interface PhysicalCombo {
  key: string;
  evaluator: SetComboEvaluator;
  weights: Float64Array;
  panelSensitivities: Partial<Record<PanelKey, Float64Array>>;
  unmetConstraints: { panelKey: PanelKey; deficit: number }[];
  matchesLeaf?: LeafMatchFn;
}

export interface SearchPattern {
  combo: PhysicalCombo;
  buckets: [SlotBucket, SlotBucket, SlotBucket, SlotBucket, SlotBucket];
  upperBound: number;
  totalLeaves: number;
}

export interface TightSubPattern {
  combo: PhysicalCombo;
  groups: [MainStatGroup, MainStatGroup, MainStatGroup, MainStatGroup, MainStatGroup];
  upperBound: number;
  totalLeaves: number;
}

export interface HeapEntry {
  key: string;
  pieces: readonly FastArtifactPiece[];
  score: number;
  setCounts: Record<string, number>;
  evaluator: SetComboEvaluator;
  statTotals: Float64Array;
}

export interface BoundSearchState {
  readonly topK: number;
  readonly statCount: number;
  readonly canPruneByBounds: boolean;
  readonly boundConstraints: OptimizerStatConstraints | undefined;
  readonly heap: { readonly size: number; readonly minScore: number };
  evaluated: number;
  pruned: number;
  aborted: boolean;
  completedSpace: number;
  reportProgress(phase: string, force?: boolean): void;
}

export interface TopKHeapSink {
  tryPush(
    key: string,
    pieces: readonly FastArtifactPiece[],
    score: number,
    evaluator: SetComboEvaluator,
    statTotals: Float64Array,
  ): boolean;
}

export interface SearchScratch {
  leafVec: Float64Array;
  boundVec: Float64Array;
  accBuffers: Float64Array[];
  stage2SuffixSuper: Float64Array[];
  stage2SuffixLeaves: Float64Array;
  chosenCanonical: FastArtifactPiece[];
  canonicalPieceBuffer: PreparedPiece[];
  globalEvaluatedKeys: Set<string>;
}
