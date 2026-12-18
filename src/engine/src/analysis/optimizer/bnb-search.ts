import {
  createFastArtifactEvaluator,
  type FastArtifactPiece,
  type OptimizerStatConstraints,
  type SetComboEvaluator,
} from '../fast-evaluator';
import {
  buildCandidatePatterns,
  buildPreparedPieces,
  countSets,
  hasAnyConstraint,
  relaxConstraintsForBound,
} from './constraints';
import { runWarmStart } from './heuristic';
import {
  DEFAULT_PREFILTER_LIMIT,
  DEFAULT_TOP_K,
  PROGRESS_INTERVAL_MASK,
  type ArtifactOptimizeRequest,
  type ArtifactOptimizeResult,
  type BoundSearchState,
  type HeapEntry,
  type OptimizerCandidate,
  type OptimizerSearchMode,
  type PreparedPiece,
  type SearchScratch,
  type TightSubPattern,
} from './types';
import {
  collectTightSubPatterns,
  precheckPatternUpperBounds,
  pruneComboMainStatTuples,
} from './upper-bound';

class TopKMinHeap {
  private readonly capacity: number;
  private readonly items: HeapEntry[] = [];
  private readonly keySet = new Set<string>();
  public bestScore = -Infinity;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get size(): number {
    return this.items.length;
  }

  get minScore(): number {
    return this.items.length > 0 ? this.items[0].score : -Infinity;
  }

  has(key: string): boolean {
    return this.keySet.has(key);
  }

  tryPush(
    key: string,
    pieces: readonly FastArtifactPiece[],
    score: number,
    evaluator: SetComboEvaluator,
    statTotals: Float64Array,
  ): boolean {
    if (!Number.isFinite(score) || this.keySet.has(key)) return false;

    if (this.items.length < this.capacity) {
      const entry: HeapEntry = {
        key,
        pieces: pieces.slice(),
        score,
        setCounts: countSets(pieces),
        evaluator,
        statTotals: new Float64Array(statTotals),
      };
      this.items.push(entry);
      this.keySet.add(key);
      this.siftUp(this.items.length - 1);
      if (score > this.bestScore) this.bestScore = score;
      return true;
    }

    if (score <= this.items[0].score) return false;

    this.keySet.delete(this.items[0].key);
    this.keySet.add(key);
    this.items[0] = {
      key,
      pieces: pieces.slice(),
      score,
      setCounts: countSets(pieces),
      evaluator,
      statTotals: new Float64Array(statTotals),
    };
    this.siftDown(0);
    if (score > this.bestScore) this.bestScore = score;
    return true;
  }

  toSortedDescending(): OptimizerCandidate[] {
    const sorted = this.items.slice().sort((a, b) =>
      b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    return sorted.map(entry => ({
      pieces: entry.pieces,
      score: entry.score,
      setCounts: entry.setCounts,
      panel: entry.evaluator.readPanel(entry.statTotals),
    }));
  }

  private siftUp(index: number): void {
    let idx = index;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[idx].score >= this.items[parent].score) break;
      const tmp = this.items[idx];
      this.items[idx] = this.items[parent];
      this.items[parent] = tmp;
      idx = parent;
    }
  }

  private siftDown(index: number): void {
    let idx = index;
    const len = this.items.length;
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.items[left].score < this.items[smallest].score) smallest = left;
      if (right < len && this.items[right].score < this.items[smallest].score) smallest = right;
      if (smallest === idx) break;
      const tmp = this.items[idx];
      this.items[idx] = this.items[smallest];
      this.items[smallest] = tmp;
      idx = smallest;
    }
  }
}

function runPieceLevelBnb(
  allTightSubPatterns: readonly TightSubPattern[],
  heap: TopKMinHeap,
  statConstraints: OptimizerStatConstraints | undefined,
  totalSpace: number,
  scratch: SearchScratch,
  state: BoundSearchState,
): void {
  const { statCount, topK, canPruneByBounds, boundConstraints } = state;
  const {
    leafVec,
    boundVec,
    accBuffers,
    stage2SuffixSuper,
    stage2SuffixLeaves,
    chosenCanonical,
    canonicalPieceBuffer,
    globalEvaluatedKeys,
  } = scratch;

  for (let tIdx = 0; tIdx < allTightSubPatterns.length; tIdx++) {
    const sub = allTightSubPatterns[tIdx];
    const combo = sub.combo;
    if (canPruneByBounds && heap.size >= topK && sub.upperBound <= heap.minScore) {
      state.pruned += allTightSubPatterns.length - tIdx;
      state.completedSpace = totalSpace;
      break;
    }

    const stage2Order = [0, 1, 2, 3, 4].sort((a, b) =>
      sub.groups[a].pieces.length - sub.groups[b].pieces.length || a - b,
    );

    stage2SuffixSuper[5].fill(0);
    stage2SuffixLeaves[5] = 1;
    for (let d = 4; d >= 0; d--) {
      const slot = stage2Order[d];
      const grp = sub.groups[slot];
      const gSup = grp.superVec;
      const nextSup = stage2SuffixSuper[d + 1];
      const curSup = stage2SuffixSuper[d];
      for (let s = 0; s < statCount; s++) {
        curSup[s] = gSup[s] + nextSup[s];
      }
      stage2SuffixLeaves[d] = grp.pieces.length * stage2SuffixLeaves[d + 1];
    }

    const runStage2 = (depth: number): void => {
      if (state.aborted) return;
      const slot = stage2Order[depth];
      const pieces = sub.groups[slot].pieces;
      const len = pieces.length;

      if (depth === 4) {
        const p0 = canonicalPieceBuffer[0];
        const p1 = canonicalPieceBuffer[1];
        const p2 = canonicalPieceBuffer[2];
        const p3 = canonicalPieceBuffer[3];
        const p4 = canonicalPieceBuffer[4];
        const lastGroup = sub.groups[slot];
        const curAcc = accBuffers[4];

        const evalLeafList = (list: PreparedPiece[]): void => {
          for (let i = 0; i < list.length; i++) {
            if (state.aborted) return;
            const lastItem = list[i];
            canonicalPieceBuffer[slot] = lastItem;

            const c0 = slot === 0 ? lastItem : p0;
            const c1 = slot === 1 ? lastItem : p1;
            const c2 = slot === 2 ? lastItem : p2;
            const c3 = slot === 3 ? lastItem : p3;
            const c4 = slot === 4 ? lastItem : p4;

            const f0 = c0.piece;
            const f1 = c1.piece;
            const f2 = c2.piece;
            const f3 = c3.piece;
            const f4 = c4.piece;
            const key = `${f0.id}\0${f1.id}\0${f2.id}\0${f3.id}\0${f4.id}`;

            state.completedSpace += 1;
            if (combo.matchesLeaf && !combo.matchesLeaf(f0, f1, f2, f3, f4)) {
              state.pruned++;
              continue;
            }
            if (globalEvaluatedKeys.has(key) || heap.has(key)) {
              continue;
            }

            const v0 = c0.vec;
            const v1 = c1.vec;
            const v2 = c2.vec;
            const v3 = c3.vec;
            const v4 = c4.vec;
            for (let s = 0; s < statCount; s++) {
              leafVec[s] = v0[s] + v1[s] + v2[s] + v3[s] + v4[s];
            }

            const leafEval = combo.evaluator.evaluateStats(leafVec, statConstraints);
            state.evaluated++;

            if (!leafEval.pass || (heap.size >= topK && leafEval.score <= heap.minScore)) {
              state.pruned++;
            } else {
              chosenCanonical[0] = f0;
              chosenCanonical[1] = f1;
              chosenCanonical[2] = f2;
              chosenCanonical[3] = f3;
              chosenCanonical[4] = f4;
              heap.tryPush(key, chosenCanonical, leafEval.score, combo.evaluator, leafVec);
            }
            state.reportProgress('searching');
          }
        };

        if (canPruneByBounds && lastGroup.chunks) {
          const chunks = lastGroup.chunks;
          for (let ci = 0; ci < chunks.length; ci++) {
            if (state.aborted) return;
            const chunk = chunks[ci];
            const cSup = chunk.superVec;
            for (let s = 0; s < statCount; s++) {
              boundVec[s] = curAcc[s] + cSup[s];
            }
            const chunkEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
            state.evaluated++;
            state.reportProgress('searching');
            if (state.aborted) return;
            if (!chunkEval.pass || (heap.size >= topK && chunkEval.score <= heap.minScore)) {
              state.pruned++;
              state.completedSpace += chunk.pieces.length;
              continue;
            }
            evalLeafList(chunk.pieces);
          }
        } else {
          evalLeafList(pieces);
        }
        return;
      }

      const curAcc = accBuffers[depth];
      const nextAcc = accBuffers[depth + 1];
      const nextSuffix = stage2SuffixSuper[depth + 1];
      const singlePiece = len === 1;

      for (let i = 0; i < len; i++) {
        if (state.aborted) return;
        const item = pieces[i];
        const pVec = item.vec;

        if (canPruneByBounds && !singlePiece) {
          for (let s = 0; s < statCount; s++) {
            const nextVal = curAcc[s] + pVec[s];
            nextAcc[s] = nextVal;
            boundVec[s] = nextVal + nextSuffix[s];
          }
          const boundEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
          state.evaluated++;
          state.reportProgress('searching');
          if (state.aborted) return;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            state.pruned++;
            state.completedSpace += stage2SuffixLeaves[depth + 1];
            continue;
          }
        } else {
          for (let s = 0; s < statCount; s++) {
            nextAcc[s] = curAcc[s] + pVec[s];
          }
        }

        canonicalPieceBuffer[slot] = item;
        runStage2(depth + 1);
      }
    };

    accBuffers[0].fill(0);
    runStage2(0);
    if (state.aborted) break;
  }
}

/**
 * Optimize a 5-piece artifact loadout for expected damage using an improved branch-and-bound solver.
 * Enforces strict set constraints (target 4-piece or multi-pair 2+2-piece) without cross-pattern duplication.
 */
export function optimizeArtifacts(request: ArtifactOptimizeRequest): ArtifactOptimizeResult {
  const startMs = Date.now();
  const topK = Math.max(1, Math.floor(Number.isFinite(request.topK) ? (request.topK as number) : DEFAULT_TOP_K));
  const searchMode: OptimizerSearchMode = request.searchMode ?? 'exact-bnb';
  const prefilterLimit = Math.max(
    1,
    Math.floor(Number.isFinite(request.prefilterLimitPerBucket) ? (request.prefilterLimitPerBucket as number) : DEFAULT_PREFILTER_LIMIT),
  );

  const makeResult = (
    status: ArtifactOptimizeResult['status'],
    candidates: OptimizerCandidate[],
    evaluated: number,
    pruned: number,
    patternCount: number,
    hasNonMonotonicWarning: boolean,
    message?: string,
  ): ArtifactOptimizeResult => {
    const elapsedMs = Math.max(0, Date.now() - startMs);
    const usPerEval = evaluated > 0 && elapsedMs > 0 ? (elapsedMs * 1000) / evaluated : 0;
    return {
      status,
      candidates,
      stats: {
        evaluated,
        pruned,
        elapsedMs,
        usPerEval,
        patternCount,
      },
      hasNonMonotonicWarning,
      ...(message !== undefined ? { message } : {}),
    };
  };

  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], 0, 0, 0, false, '优化已取消。');
  }

  const handle = createFastArtifactEvaluator({
    project: request.project,
    actorId: request.actorId,
    recordId: request.recordId,
    recordIds: request.recordIds,
    candidateSets: request.candidateSets,
    forceCritMode: request.forceCritMode,
    panelConstraintMode: request.panelConstraintMode,
    actorOverrides: request.actorOverrides,
  });
  if (!handle) {
    return makeResult('unsupported', [], 0, 0, 0, false, '当前目标伤害记录暂不支持快速圣遗物优化。');
  }
  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], 0, 0, 0, handle.hasNonMonotonicWarning, '优化已取消。');
  }

  const hasNonMonotonicWarning = handle.hasNonMonotonicWarning;
  const canPruneByBounds = !hasNonMonotonicWarning || searchMode === 'heuristic-prefilter';
  const statCount = handle.statKeys.length;
  const statConstraints = hasAnyConstraint(request.statConstraints) ? request.statConstraints : undefined;
  const boundConstraints = relaxConstraintsForBound(statConstraints);
  const bySlot = buildPreparedPieces(request.inventory, handle.statKeys);

  for (let s = 0; s < 5; s++) {
    if (bySlot[s].length === 0) {
      return makeResult('infeasible', [], 0, 0, 0, hasNonMonotonicWarning, '库存缺少必要部位圣遗物，无法组成完整五件套。');
    }
  }

  const patternResult = buildCandidatePatterns(
    handle,
    bySlot,
    request.setConstraint,
    statConstraints,
    searchMode,
    prefilterLimit,
    request.shouldAbort,
  );
  if (!patternResult.ok) {
    return makeResult(patternResult.status, [], 0, 0, 0, hasNonMonotonicWarning, patternResult.message);
  }

  const candidatePatterns = patternResult.patterns;
  const patternCount = candidatePatterns.length;
  const heap = new TopKMinHeap(topK);
  let totalSpace = 0;
  for (let i = 0; i < candidatePatterns.length; i++) {
    totalSpace += candidatePatterns[i].totalLeaves;
  }

  const state: BoundSearchState = {
    topK,
    statCount,
    canPruneByBounds,
    boundConstraints,
    heap,
    evaluated: 0,
    pruned: 0,
    aborted: false,
    completedSpace: 0,
    reportProgress(phase: string, force = false): void {
      if (!force && (this.evaluated & PROGRESS_INTERVAL_MASK) !== 0) return;
      if (request.onProgress) {
        const ratio = totalSpace > 0 ? Math.min(1, this.completedSpace / totalSpace) : 1;
        request.onProgress({
          evaluated: this.evaluated,
          pruned: this.pruned,
          estimatedTotal: totalSpace,
          ratio,
          bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
          phase,
        });
      }
      if (!force && request.shouldAbort?.()) {
        this.aborted = true;
      }
    },
  };

  const survivingPatterns = precheckPatternUpperBounds(candidatePatterns, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }
  if (survivingPatterns.length === 0) {
    return makeResult('infeasible', [], state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '没有任何套装组合满足面板下限约束。');
  }

  const scratch: SearchScratch = {
    leafVec: new Float64Array(statCount),
    boundVec: new Float64Array(statCount),
    accBuffers: Array.from({ length: 6 }, () => new Float64Array(statCount)),
    stage2SuffixSuper: Array.from({ length: 6 }, () => new Float64Array(statCount)),
    stage2SuffixLeaves: new Float64Array(6),
    chosenCanonical: new Array(5),
    canonicalPieceBuffer: new Array(5),
    globalEvaluatedKeys: new Set<string>(),
  };

  runWarmStart(survivingPatterns, heap, statConstraints, scratch, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const comboAllowedMainTuples = pruneComboMainStatTuples(survivingPatterns, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const allTightSubPatterns = collectTightSubPatterns(survivingPatterns, comboAllowedMainTuples, scratch.boundVec, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  runPieceLevelBnb(allTightSubPatterns, heap, statConstraints, totalSpace, scratch, state);
  if (state.aborted) {
    return makeResult('aborted', heap.toSortedDescending(), state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '优化已取消。');
  }

  const candidates = heap.toSortedDescending();
  state.reportProgress('completed', true);

  if (candidates.length === 0) {
    return makeResult('infeasible', [], state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, '未找到满足全部条件的有效圣遗物组合。');
  }

  const warningMessage = hasNonMonotonicWarning
    ? searchMode === 'exact-bnb'
      ? '检测到非单调效果，已自动关闭上界剪枝以保证精确搜索结果。'
      : '检测到非单调效果，当前使用启发式预筛模式运行。'
    : undefined;

  return makeResult('completed', candidates, state.evaluated, state.pruned, patternCount, hasNonMonotonicWarning, warningMessage);
}
