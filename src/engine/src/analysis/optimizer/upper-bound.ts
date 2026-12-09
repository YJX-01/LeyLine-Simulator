import type { StatKey } from '@leyline/schema';
import type {
  BoundSearchState,
  PreparedPiece,
  SearchPattern,
  SlotBucket,
  TightSubPattern,
} from './types';

export function computeSuperVector(pieces: readonly PreparedPiece[], statCount: number): Float64Array {
  const superVec = new Float64Array(pieces[0].vec);
  for (let i = 1; i < pieces.length; i++) {
    const vec = pieces[i].vec;
    for (let s = 0; s < statCount; s++) {
      if (vec[s] > superVec[s]) superVec[s] = vec[s];
    }
  }
  return superVec;
}

/**
 * Pre-evaluate global super-artifact upper bound for each pattern and sort surviving patterns descending.
 */
export function precheckPatternUpperBounds(
  candidatePatterns: readonly SearchPattern[],
  state: BoundSearchState,
): SearchPattern[] {
  const survivingPatterns: SearchPattern[] = [];
  const { statCount, canPruneByBounds, boundConstraints } = state;
  const patternSuperVec = new Float64Array(statCount);

  for (let pIdx = 0; pIdx < candidatePatterns.length; pIdx++) {
    const pattern = candidatePatterns[pIdx];
    const b0 = pattern.buckets[0].superVec;
    const b1 = pattern.buckets[1].superVec;
    const b2 = pattern.buckets[2].superVec;
    const b3 = pattern.buckets[3].superVec;
    const b4 = pattern.buckets[4].superVec;
    for (let s = 0; s < statCount; s++) {
      patternSuperVec[s] = b0[s] + b1[s] + b2[s] + b3[s] + b4[s];
    }

    if (canPruneByBounds) {
      const boundEval = pattern.combo.evaluator.evaluateStats(patternSuperVec, boundConstraints);
      state.evaluated++;
      if (!boundEval.pass) {
        state.pruned++;
        state.completedSpace += pattern.totalLeaves;
        state.reportProgress('pre-check');
        if (state.aborted) break;
        continue;
      }
      pattern.upperBound = boundEval.score;
    } else {
      const est = pattern.combo.evaluator.evaluateStats(patternSuperVec, boundConstraints);
      state.evaluated++;
      pattern.upperBound = est.pass ? est.score : Infinity;
    }

    survivingPatterns.push(pattern);
    state.reportProgress('pre-check');
    if (state.aborted) break;
  }

  if (!state.aborted) {
    survivingPatterns.sort((a, b) => b.upperBound - a.upperBound);
  }
  return survivingPatterns;
}

/**
 * Combo-level mainStat pre-pruning (runs once per PhysicalCombo after warm-start raises heap.minScore).
 */
export function pruneComboMainStatTuples(
  survivingPatterns: readonly SearchPattern[],
  state: BoundSearchState,
): Map<string, readonly [StatKey, StatKey, StatKey, StatKey, StatKey][]> {
  const comboAllowedMainTuples = new Map<string, readonly [StatKey, StatKey, StatKey, StatKey, StatKey][]>();
  if (!state.canPruneByBounds) return comboAllowedMainTuples;

  const { statCount, topK, boundConstraints, heap } = state;
  const patternsByCombo = new Map<string, SearchPattern[]>();
  for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
    const pattern = survivingPatterns[pIdx];
    let list = patternsByCombo.get(pattern.combo.key);
    if (!list) {
      list = [];
      patternsByCombo.set(pattern.combo.key, list);
    }
    list.push(pattern);
  }

  const comboMainTupleVec = new Float64Array(statCount);
  const otherFourComboSuper = new Float64Array(statCount);
  const comboSlotSuper = Array.from({ length: 5 }, () => new Float64Array(statCount));
  const comboStage1Acc = Array.from({ length: 6 }, () => new Float64Array(statCount));
  const comboStage1Suffix = Array.from({ length: 6 }, () => new Float64Array(statCount));
  const chosenComboGroups: { mainStat: StatKey; superVec: Float64Array }[] = new Array(5);

  for (const [comboKey, comboPatterns] of patternsByCombo.entries()) {
    const combo = comboPatterns[0].combo;
    const comboGroups: { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }[][] = [[], [], [], [], []];

    for (let s = 0; s < 5; s++) {
      const seenBuckets = new Set<SlotBucket>();
      const byMain = new Map<StatKey, { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }>();
      for (let pi = 0; pi < comboPatterns.length; pi++) {
        const bucket = comboPatterns[pi].buckets[s];
        if (seenBuckets.has(bucket)) continue;
        seenBuckets.add(bucket);
        for (let gi = 0; gi < bucket.groups.length; gi++) {
          const grp = bucket.groups[gi];
          const existing = byMain.get(grp.mainStat);
          if (!existing) {
            byMain.set(grp.mainStat, {
              mainStat: grp.mainStat,
              superVec: new Float64Array(grp.superVec),
              bestHeuristic: grp.bestHeuristic,
            });
          } else {
            for (let st = 0; st < statCount; st++) {
              if (grp.superVec[st] > existing.superVec[st]) existing.superVec[st] = grp.superVec[st];
            }
            if (grp.bestHeuristic > existing.bestHeuristic) existing.bestHeuristic = grp.bestHeuristic;
          }
        }
      }
      const list = [...byMain.values()].sort((a, b) =>
        b.bestHeuristic - a.bestHeuristic || (a.mainStat < b.mainStat ? -1 : a.mainStat > b.mainStat ? 1 : 0),
      );
      comboGroups[s] = list;
      if (list.length > 0) {
        comboSlotSuper[s].set(list[0].superVec);
        for (let i = 1; i < list.length; i++) {
          const gv = list[i].superVec;
          for (let st = 0; st < statCount; st++) {
            if (gv[st] > comboSlotSuper[s][st]) comboSlotSuper[s][st] = gv[st];
          }
        }
      } else {
        comboSlotSuper[s].fill(0);
      }
    }

    // Single-slot tightening on combo union groups (largest group count first: goblet -> circlet -> sands)
    const pruneOrder = [0, 1, 2, 3, 4]
      .filter(s => comboGroups[s].length > 1)
      .sort((a, b) => comboGroups[b].length - comboGroups[a].length || a - b);

    let comboEliminated = false;
    for (let oi = 0; oi < pruneOrder.length; oi++) {
      const s = pruneOrder[oi];
      otherFourComboSuper.fill(0);
      for (let k = 0; k < 5; k++) {
        if (k === s) continue;
        const kSup = comboSlotSuper[k];
        for (let st = 0; st < statCount; st++) {
          otherFourComboSuper[st] += kSup[st];
        }
      }
      const kept: { mainStat: StatKey; superVec: Float64Array; bestHeuristic: number }[] = [];
      for (let gi = 0; gi < comboGroups[s].length; gi++) {
        const grp = comboGroups[s][gi];
        for (let st = 0; st < statCount; st++) {
          comboMainTupleVec[st] = otherFourComboSuper[st] + grp.superVec[st];
        }
        const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
        state.evaluated++;
        state.reportProgress('searching');
        if (state.aborted) break;
        if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
          state.pruned++;
          continue;
        }
        kept.push(grp);
      }
      if (state.aborted) break;
      if (kept.length === 0) {
        comboEliminated = true;
        break;
      }
      if (kept.length < comboGroups[s].length) {
        comboGroups[s] = kept;
        comboSlotSuper[s].set(kept[0].superVec);
        for (let i = 1; i < kept.length; i++) {
          const gv = kept[i].superVec;
          for (let st = 0; st < statCount; st++) {
            if (gv[st] > comboSlotSuper[s][st]) comboSlotSuper[s][st] = gv[st];
          }
        }
      }
    }
    if (state.aborted) break;
    if (comboEliminated) {
      comboAllowedMainTuples.set(comboKey, []);
      continue;
    }

    const comboOrder = [0, 1, 2, 3, 4].sort((a, b) => comboGroups[a].length - comboGroups[b].length || a - b);
    comboStage1Suffix[5].fill(0);
    for (let d = 4; d >= 0; d--) {
      const slot = comboOrder[d];
      const sup = comboSlotSuper[slot];
      const nxt = comboStage1Suffix[d + 1];
      const cur = comboStage1Suffix[d];
      for (let st = 0; st < statCount; st++) {
        cur[st] = sup[st] + nxt[st];
      }
    }

    const allowedTuples: [StatKey, StatKey, StatKey, StatKey, StatKey][] = [];
    const runComboStage1 = (depth: number): void => {
      if (state.aborted) return;
      const slot = comboOrder[depth];
      const groups = comboGroups[slot];
      const curAcc = comboStage1Acc[depth];
      const nextAcc = comboStage1Acc[depth + 1];
      const nextSuffix = comboStage1Suffix[depth + 1];
      const singleGroup = groups.length === 1;

      for (let gi = 0; gi < groups.length; gi++) {
        if (state.aborted) return;
        const group = groups[gi];
        const gVec = group.superVec;

        if (depth === 4) {
          for (let st = 0; st < statCount; st++) {
            comboMainTupleVec[st] = curAcc[st] + gVec[st];
          }
          const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
          state.evaluated++;
          state.reportProgress('searching');
          if (state.aborted) return;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            state.pruned++;
            continue;
          }
          chosenComboGroups[slot] = group;
          allowedTuples.push([
            chosenComboGroups[0].mainStat,
            chosenComboGroups[1].mainStat,
            chosenComboGroups[2].mainStat,
            chosenComboGroups[3].mainStat,
            chosenComboGroups[4].mainStat,
          ]);
          continue;
        }

        if (!singleGroup) {
          for (let st = 0; st < statCount; st++) {
            const nextVal = curAcc[st] + gVec[st];
            nextAcc[st] = nextVal;
            comboMainTupleVec[st] = nextVal + nextSuffix[st];
          }
          const boundEval = combo.evaluator.evaluateStats(comboMainTupleVec, boundConstraints);
          state.evaluated++;
          state.reportProgress('searching');
          if (state.aborted) return;
          if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
            state.pruned++;
            continue;
          }
        } else {
          for (let st = 0; st < statCount; st++) {
            nextAcc[st] = curAcc[st] + gVec[st];
          }
        }

        chosenComboGroups[slot] = group;
        runComboStage1(depth + 1);
      }
    };

    comboStage1Acc[0].fill(0);
    runComboStage1(0);
    if (state.aborted) break;
    comboAllowedMainTuples.set(comboKey, allowedTuples);
  }

  return comboAllowedMainTuples;
}

/**
 * Collect tight mainStat sub-patterns across all surviving patterns, ordered globally by upperBound descending.
 */
export function collectTightSubPatterns(
  survivingPatterns: readonly SearchPattern[],
  comboAllowedMainTuples: ReadonlyMap<string, readonly [StatKey, StatKey, StatKey, StatKey, StatKey][]>,
  boundVec: Float64Array,
  state: BoundSearchState,
): TightSubPattern[] {
  const { statCount, topK, canPruneByBounds, boundConstraints, heap } = state;
  const allTightSubPatterns: TightSubPattern[] = [];

  for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
    const pattern = survivingPatterns[pIdx];
    if (canPruneByBounds && heap.size >= topK && pattern.upperBound <= heap.minScore) {
      state.pruned += survivingPatterns.length - pIdx;
      for (let k = pIdx; k < survivingPatterns.length; k++) {
        state.completedSpace += survivingPatterns[k].totalLeaves;
      }
      break;
    }

    const combo = pattern.combo;
    const buckets = pattern.buckets;

    if (canPruneByBounds) {
      const allowedTuples = comboAllowedMainTuples.get(combo.key) ?? [];
      let survivedLeaves = 0;
      for (let ti = 0; ti < allowedTuples.length; ti++) {
        const tuple = allowedTuples[ti];
        const g0 = buckets[0].groupByMainStat.get(tuple[0]);
        const g1 = buckets[1].groupByMainStat.get(tuple[1]);
        const g2 = buckets[2].groupByMainStat.get(tuple[2]);
        const g3 = buckets[3].groupByMainStat.get(tuple[3]);
        const g4 = buckets[4].groupByMainStat.get(tuple[4]);
        if (!g0 || !g1 || !g2 || !g3 || !g4) continue;

        const v0 = g0.superVec;
        const v1 = g1.superVec;
        const v2 = g2.superVec;
        const v3 = g3.superVec;
        const v4 = g4.superVec;
        for (let st = 0; st < statCount; st++) {
          boundVec[st] = v0[st] + v1[st] + v2[st] + v3[st] + v4[st];
        }
        const boundEval = combo.evaluator.evaluateStats(boundVec, boundConstraints);
        state.evaluated++;
        state.reportProgress('searching');
        if (state.aborted) break;

        const subLeaves = g0.pieces.length * g1.pieces.length * g2.pieces.length * g3.pieces.length * g4.pieces.length;
        if (!boundEval.pass || (heap.size >= topK && boundEval.score <= heap.minScore)) {
          state.pruned++;
          continue;
        }
        survivedLeaves += subLeaves;
        allTightSubPatterns.push({
          combo,
          groups: [g0, g1, g2, g3, g4],
          upperBound: boundEval.score,
          totalLeaves: subLeaves,
        });
      }
      if (state.aborted) break;
      state.completedSpace += pattern.totalLeaves - survivedLeaves;
    } else {
      // Non-monotonic exact mode: enumerate all mainStat combinations without pruning
      for (const g0 of buckets[0].groups) {
        for (const g1 of buckets[1].groups) {
          for (const g2 of buckets[2].groups) {
            for (const g3 of buckets[3].groups) {
              for (const g4 of buckets[4].groups) {
                allTightSubPatterns.push({
                  combo,
                  groups: [g0, g1, g2, g3, g4],
                  upperBound: Infinity,
                  totalLeaves: g0.pieces.length * g1.pieces.length * g2.pieces.length * g3.pieces.length * g4.pieces.length,
                });
              }
            }
          }
        }
      }
    }
  }

  if (!state.aborted && canPruneByBounds) {
    allTightSubPatterns.sort((a, b) => b.upperBound - a.upperBound);
  }
  return allTightSubPatterns;
}
