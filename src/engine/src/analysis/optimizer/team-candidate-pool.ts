import type { Build, StatKey } from '@leyline/schema';
import type {
  FastActorStatOverride,
  FastArtifactPiece,
  OptimizerStatConstraints,
  PanelConstraintMode,
} from '../fast-evaluator';
import { optimizeArtifacts } from './bnb-search';
import { countSets } from './constraints';
import {
  accumulatePiecesVec,
  canonicalPiecesKey,
  comboCountsKey,
  resolveActiveComboCounts,
  type CandidateProtectionLevel,
  type PooledActorCandidate,
} from './team-search-helpers';
import {
  SLOT_INDEX_MAP,
  type OptimizerCandidate,
  type OptimizerProgress,
  type OptimizerSearchMode,
  type OptimizerSetConstraint,
  type TeamArtifactOptimizeResult,
} from './types';

export interface TeamActorSpec {
  actorId: string;
  build: Build;
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

export interface TeamSearchDataset {
  baseProject: Parameters<typeof optimizeArtifacts>[0]['project'];
  recordIds: readonly string[];
  candidateSets: Parameters<typeof optimizeArtifacts>[0]['candidateSets'];
  inventory: readonly FastArtifactPiece[];
  specs: readonly TeamActorSpec[];
}

export interface TeamSearchExecutionOptions {
  forceCritMode: NonNullable<Parameters<typeof optimizeArtifacts>[0]['forceCritMode']>;
  panelConstraintMode: PanelConstraintMode;
  searchMode?: OptimizerSearchMode;
  prefilterLimitPerBucket?: number;
  topK: number;
  perActorPoolSize: number;
}

export interface TeamSearchCallbacks {
  hasProgressListener: boolean;
  emitProgress(progress: OptimizerProgress): void;
  shouldAbort?: () => boolean;
}

export interface TeamSearchCounters {
  evaluated: number;
  pruned: number;
  roundsCompleted: number;
  aborted: boolean;
}

export interface TeamPoolState {
  pools: Map<string, PooledActorCandidate>[];
  statIndexByKey: ReadonlyMap<StatKey, number>;
  statCount: number;
  availableSetIds: ReadonlySet<string>;
  counters: TeamSearchCounters;
}

export interface TeamPoolPassContext {
  dataset: TeamSearchDataset;
  options: TeamSearchExecutionOptions;
  callbacks: TeamSearchCallbacks;
  state: TeamPoolState;
  maxRounds: number;
}

export interface SingleActorPassParams {
  actorIdx: number;
  inventory: readonly FastArtifactPiece[];
  actorTopK: number;
  overrides: Record<string, FastActorStatOverride> | undefined;
  timing: { stepStartRatio: number; stepSpanRatio: number; phaseLabel: string };
  protectionLevel?: CandidateProtectionLevel;
}

export interface SingleActorPassResult {
  status: TeamArtifactOptimizeResult['status'];
  candidates: PooledActorCandidate[];
  message?: string;
}

export function hasAllFiveSlots(pieces: readonly FastArtifactPiece[]): boolean {
  let mask = 0;
  for (let i = 0; i < pieces.length; i++) {
    const slotIdx = SLOT_INDEX_MAP[pieces[i].slot];
    if (slotIdx !== undefined) mask |= 1 << slotIdx;
  }
  return mask === 0b11111;
}

export function mergePoolCandidates(
  pool: Map<string, PooledActorCandidate>,
  candidates: readonly OptimizerCandidate[],
  availableSetIds: ReadonlySet<string>,
  statIndexByKey: ReadonlyMap<StatKey, number>,
  statCount: number,
  protectionLevel: CandidateProtectionLevel = 0,
): PooledActorCandidate[] {
  const merged: PooledActorCandidate[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const key = canonicalPiecesKey(cand.pieces);
    const existing = pool.get(key);
    if (existing) {
      if (cand.score > existing.phase1Score) existing.phase1Score = cand.score;
      if (protectionLevel > existing.protectionLevel) existing.protectionLevel = protectionLevel;
      merged.push(existing);
      continue;
    }
    const setCounts = countSets(cand.pieces);
    const comboCounts = resolveActiveComboCounts(setCounts, availableSetIds);
    const entry: PooledActorCandidate = {
      key,
      pieces: cand.pieces.slice(),
      pieceIds: cand.pieces.map(piece => piece.id),
      setCounts,
      comboCounts,
      comboKey: comboCountsKey(comboCounts),
      vec: accumulatePiecesVec(cand.pieces, statIndexByKey, statCount),
      phase1Score: cand.score,
      protectionLevel,
    };
    pool.set(key, entry);
    merged.push(entry);
  }
  return merged;
}

export function buildActorOverridesFrom(
  specs: readonly TeamActorSpec[],
  preferred: readonly (PooledActorCandidate | null)[],
  fallback: readonly (PooledActorCandidate | null)[],
  excludeIdx: number,
): Record<string, FastActorStatOverride> | undefined {
  const overrides: Record<string, FastActorStatOverride> = {};
  let count = 0;
  for (let j = 0; j < specs.length; j++) {
    if (j === excludeIdx) continue;
    const picked = preferred[j] ?? fallback[j];
    if (!picked) continue;
    overrides[specs[j].actorId] = {
      setCounts: picked.comboCounts,
      statTotals: picked.vec,
    };
    count++;
  }
  return count > 0 ? overrides : undefined;
}

export function runSingleActorPoolPass(
  ctx: TeamPoolPassContext,
  params: SingleActorPassParams,
): SingleActorPassResult {
  const { dataset, options, callbacks, state } = ctx;
  const spec = dataset.specs[params.actorIdx];
  const { stepStartRatio, stepSpanRatio, phaseLabel } = params.timing;
  const res = optimizeArtifacts({
    project: dataset.baseProject,
    actorId: spec.actorId,
    recordIds: dataset.recordIds,
    candidateSets: dataset.candidateSets,
    inventory: params.inventory,
    setConstraint: spec.setConstraint,
    statConstraints: spec.statConstraints,
    forceCritMode: options.forceCritMode,
    panelConstraintMode: options.panelConstraintMode,
    actorOverrides: params.overrides,
    searchMode: options.searchMode,
    prefilterLimitPerBucket: options.prefilterLimitPerBucket,
    topK: params.actorTopK,
    shouldAbort: callbacks.shouldAbort,
    onProgress: callbacks.hasProgressListener
      ? progress => {
          callbacks.emitProgress({
            evaluated: state.counters.evaluated + progress.evaluated,
            pruned: state.counters.pruned + progress.pruned,
            estimatedTotal: Math.max(1, state.counters.evaluated + progress.estimatedTotal),
            ratio: Math.min(0.75, stepStartRatio + progress.ratio * stepSpanRatio),
            bestScore: progress.bestScore,
            phase: phaseLabel,
          });
        }
      : undefined,
  });
  state.counters.evaluated += res.stats.evaluated;
  state.counters.pruned += res.stats.pruned;
  if (res.status === 'aborted') {
    state.counters.aborted = true;
    return { status: 'aborted', candidates: [], message: res.message };
  }
  if (res.status === 'unsupported') {
    return { status: 'unsupported', candidates: [], message: res.message };
  }
  return {
    status: res.status,
    candidates: mergePoolCandidates(
      state.pools[params.actorIdx],
      res.candidates,
      state.availableSetIds,
      state.statIndexByKey,
      state.statCount,
      params.protectionLevel ?? 0,
    ),
    message: res.message,
  };
}
