import type {
  FastTeamEvaluatorHandle,
  OptimizerStatConstraints,
} from '../fast-evaluator';
import {
  computePoolSuperVector,
  hasPieceCollision,
  selectBoundedPoolItems,
  type PooledActorCandidate,
  type TeamSearchCounters,
  type TeamTopKMinHeap,
} from './team-pool';
import {
  BOUND_TOLERANCE,
  PROGRESS_INTERVAL_MASK,
  type OptimizerProgress,
} from './types';

interface ComboGroup {
  comboCounts: Record<string, number>;
  items: PooledActorCandidate[];
}

interface ComboTuple {
  groups: ComboGroup[];
  heuristicScore: number;
}

interface JointSearchTarget {
  teamHandle: FastTeamEvaluatorHandle;
  actorIds: readonly string[];
  statCount: number;
  topK: number;
  leafConstraints?: (OptimizerStatConstraints | undefined)[];
}

interface JointSearchControls {
  canPruneByBounds: boolean;
  counters: TeamSearchCounters;
  emitProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

interface JointSearchInput {
  pools: readonly ReadonlyMap<string, PooledActorCandidate>[];
  maxPoolPerCombo: number;
  target: JointSearchTarget;
  controls: JointSearchControls;
}

export function hasPieceIdCollision(
  pieceIds: readonly string[],
  usedIds: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < pieceIds.length; i++) {
    if (usedIds.has(pieceIds[i])) return true;
  }
  return false;
}

export function buildComboTuples(
  pools: readonly ReadonlyMap<string, PooledActorCandidate>[],
  maxPoolPerCombo: number,
): ComboTuple[] | null {
  const actorCount = pools.length;
  const groupsByActor: Map<string, ComboGroup>[] = [];
  for (let i = 0; i < actorCount; i++) {
    const byCombo = new Map<string, ComboGroup>();
    for (const cand of pools[i].values()) {
      let grp = byCombo.get(cand.comboKey);
      if (!grp) {
        grp = { comboCounts: cand.comboCounts, items: [] };
        byCombo.set(cand.comboKey, grp);
      }
      grp.items.push(cand);
    }
    for (const grp of byCombo.values()) {
      grp.items = selectBoundedPoolItems(grp.items, maxPoolPerCombo);
    }
    if (byCombo.size === 0) return null;
    groupsByActor.push(byCombo);
  }

  const comboTuples: ComboTuple[] = [];
  const curTuple: ComboGroup[] = new Array(actorCount);
  const collectTuples = (depth: number, accScore: number): void => {
    if (depth === actorCount) {
      comboTuples.push({ groups: curTuple.slice(), heuristicScore: accScore });
      return;
    }
    for (const grp of groupsByActor[depth].values()) {
      curTuple[depth] = grp;
      collectTuples(depth + 1, accScore + (grp.items[0]?.phase1Score ?? 0));
    }
  };
  collectTuples(0, 0);
  comboTuples.sort((a, b) => b.heuristicScore - a.heuristicScore);
  return comboTuples;
}

function computeTotalSearchSpace(comboTuples: readonly ComboTuple[], actorCount: number): number {
  let totalSpace = 0;
  for (const tuple of comboTuples) {
    let leaves = 1;
    for (let i = 0; i < actorCount; i++) leaves *= tuple.groups[i].items.length;
    totalSpace += leaves;
  }
  return totalSpace;
}

export function runJointDisjointSearch(
  input: JointSearchInput,
  heap: TeamTopKMinHeap,
): boolean {
  const { pools, maxPoolPerCombo, target, controls } = input;
  const { teamHandle, actorIds, statCount, topK, leafConstraints } = target;
  const { canPruneByBounds, counters, emitProgress, shouldAbort } = controls;
  const actorCount = actorIds.length;

  const comboTuples = buildComboTuples(pools, maxPoolPerCombo);
  if (!comboTuples) return false;

  const totalSpace = computeTotalSearchSpace(comboTuples, actorCount);
  let completedSpace = 0;
  let dfsSteps = 0;

  const chosen: PooledActorCandidate[] = new Array(actorCount);
  const chosenStats: Float64Array[] = new Array(actorCount);
  const boundStats: Float64Array[] = new Array(actorCount);
  const usedPieceIds = new Set<string>();

  const tickProgressAndAbort = (): void => {
    dfsSteps++;
    if ((dfsSteps & PROGRESS_INTERVAL_MASK) !== 0) return;
    if (emitProgress) {
      const ratio = 0.75 + 0.25 * (totalSpace > 0 ? Math.min(1, completedSpace / totalSpace) : 1);
      emitProgress({
        evaluated: counters.evaluated,
        pruned: counters.pruned,
        estimatedTotal: Math.max(1, counters.evaluated + Math.max(0, totalSpace - completedSpace)),
        ratio,
        bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
        phase: 'team-joint-search',
      });
    }
    if (shouldAbort?.()) counters.aborted = true;
  };

  for (const { groups: tuple } of comboTuples) {
    if (counters.aborted || shouldAbort?.()) {
      counters.aborted = true;
      break;
    }
    const setCountsByActor: Record<string, Record<string, number>> = {};
    for (let i = 0; i < actorCount; i++) {
      setCountsByActor[actorIds[i]] = tuple[i].comboCounts;
    }
    const evaluator = teamHandle.prepareTeamSetCombos(setCountsByActor);
    if (!evaluator) continue;

    const superVecs = tuple.map(grp => computePoolSuperVector(grp.items, statCount));
    const order = Array.from({ length: actorCount }, (_, idx) => idx).sort(
      (a, b) => tuple[a].items.length - tuple[b].items.length || a - b,
    );
    const suffixLeaves = new Array<number>(actorCount + 1).fill(1);
    for (let d = actorCount - 1; d >= 0; d--) {
      suffixLeaves[d] = tuple[order[d]].items.length * suffixLeaves[d + 1];
    }

    const dfs = (depth: number): void => {
      if (counters.aborted) return;
      if (depth === actorCount) {
        const evalRes = evaluator.evaluateTeamStats(chosenStats, leafConstraints);
        counters.evaluated++;
        completedSpace++;
        if (!evalRes.pass || (heap.size >= topK && evalRes.score <= heap.minScore)) {
          counters.pruned++;
        } else {
          const teamKey = chosen.map(item => item.key).join('\u0001');
          heap.tryPush(teamKey, evalRes.score, chosen, evaluator);
        }
        tickProgressAndAbort();
        return;
      }

      if (canPruneByBounds && heap.size >= topK) {
        for (let k = 0; k < depth; k++) {
          const idx = order[k];
          boundStats[idx] = chosenStats[idx];
        }
        for (let k = depth; k < actorCount; k++) {
          const idx = order[k];
          boundStats[idx] = superVecs[idx];
        }
        const boundEval = evaluator.evaluateTeamStats(boundStats);
        counters.evaluated++;
        const tol = Math.max(BOUND_TOLERANCE, Math.abs(heap.minScore) * BOUND_TOLERANCE);
        if (!boundEval.pass || boundEval.score + tol <= heap.minScore) {
          counters.pruned++;
          completedSpace += suffixLeaves[depth];
          tickProgressAndAbort();
          return;
        }
      }

      const actorIdx = order[depth];
      const items = tuple[actorIdx].items;
      for (let i = 0; i < items.length; i++) {
        if (counters.aborted) return;
        const cand = items[i];
        const ids = cand.pieceIds;
        if (hasPieceIdCollision(ids, usedPieceIds)) {
          completedSpace += suffixLeaves[depth + 1];
          tickProgressAndAbort();
          continue;
        }

        for (let p = 0; p < ids.length; p++) usedPieceIds.add(ids[p]);
        chosen[actorIdx] = cand;
        chosenStats[actorIdx] = cand.vec;

        dfs(depth + 1);

        for (let p = 0; p < ids.length; p++) usedPieceIds.delete(ids[p]);
      }
    };

    dfs(0);
  }

  return heap.size > 0;
}

export function countDisjointInPool(
  pool: ReadonlyMap<string, PooledActorCandidate>,
  forbiddenIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const cand of pool.values()) {
    if (!hasPieceCollision(cand.pieces, forbiddenIds)) count++;
  }
  return count;
}
