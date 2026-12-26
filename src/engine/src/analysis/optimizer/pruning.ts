import type { StatKey } from '@leyline/schema';
import {
  type BoundSearchState,
  type PreparedPiece,
  type SearchPattern,
  type SlotBucket,
  type TightSubPattern,
  PANEL_CONSTRAINT_MAPPING,
  WARM_START_COOLDOWN_DEPTH,
  type LeafMatchFn,
  type OptimizerSearchMode,
  type PanelKey,
  type PhysicalCombo,
  type RankedPiece,
  type SearchScratch,
  type TopKHeapSink,
} from './types';
import { STANDARD_FIVE_STAR_ROLL_STEPS, type MarginalStatKey } from '../damage/metrics';
import type { FastEvaluatorHandle, OptimizerStatConstraints } from '../fast-evaluator';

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

const MARGINAL_STAT_SET = new Set<string>(Object.keys(STANDARD_FIVE_STAR_ROLL_STEPS.average));

const PROBE_STAT_DELTAS: Readonly<Record<StatKey, number>> = {
  hp: STANDARD_FIVE_STAR_ROLL_STEPS.average.hp * 10,
  hpPercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.hpPercent * 10,
  attack: STANDARD_FIVE_STAR_ROLL_STEPS.average.attack * 10,
  attackPercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.attackPercent * 10,
  defense: STANDARD_FIVE_STAR_ROLL_STEPS.average.defense * 10,
  defensePercent: STANDARD_FIVE_STAR_ROLL_STEPS.average.defensePercent * 10,
  critRate: STANDARD_FIVE_STAR_ROLL_STEPS.average.critRate * 10,
  critDamage: STANDARD_FIVE_STAR_ROLL_STEPS.average.critDamage * 10,
  energyRecharge: STANDARD_FIVE_STAR_ROLL_STEPS.average.energyRecharge * 10,
  elementalMastery: STANDARD_FIVE_STAR_ROLL_STEPS.average.elementalMastery * 10,
  physicalBonus: 0.583,
  anemoBonus: 0.466,
  geoBonus: 0.466,
  electroBonus: 0.466,
  hydroBonus: 0.466,
  pyroBonus: 0.466,
  cryoBonus: 0.466,
  dendroBonus: 0.466,
  healingBonus: 0.359,
};

function dotProduct(vec: Float64Array, weights: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    sum += vec[i] * weights[i];
  }
  return sum;
}

export function computePhysicalCombo(
  handle: FastEvaluatorHandle,
  comboCounts: Readonly<Record<string, number>>,
  comboKey: string,
  statConstraints: OptimizerStatConstraints | undefined,
  matchesLeaf?: LeafMatchFn,
): PhysicalCombo | null {
  const evaluator = handle.prepareSetCombo(comboCounts);
  if (!evaluator) return null;

  const statCount = handle.statKeys.length;
  const zeroVec = new Float64Array(statCount);
  const baseEval = evaluator.evaluateStats(zeroVec);
  const baseScore = baseEval.pass ? baseEval.score : 0;
  const basePanel = evaluator.readPanel(zeroVec);

  const weights = new Float64Array(statCount);
  const probeVec = new Float64Array(statCount);
  const panelSensitivities: Partial<Record<PanelKey, Float64Array>> = {};
  const unmetConstraints: { panelKey: PanelKey; deficit: number }[] = [];

  if (statConstraints) {
    for (const { panelKey, constraintKey } of PANEL_CONSTRAINT_MAPPING) {
      const minVal = statConstraints[constraintKey];
      if (minVal !== undefined) {
        panelSensitivities[panelKey] = new Float64Array(statCount);
        const baseVal = basePanel[panelKey];
        if (Number.isFinite(baseVal) && baseVal < minVal) {
          unmetConstraints.push({ panelKey, deficit: minVal - baseVal });
        }
      }
    }
  }

  let maxTenRollGain = 0;
  const rawGains = new Float64Array(statCount);

  for (let s = 0; s < statCount; s++) {
    const stat = handle.statKeys[s];
    const delta = MARGINAL_STAT_SET.has(stat)
      ? STANDARD_FIVE_STAR_ROLL_STEPS.average[stat as MarginalStatKey] * 10
      : PROBE_STAT_DELTAS[stat];
    if (!Number.isFinite(delta) || delta <= 0) continue;

    probeVec.fill(0);
    probeVec[s] = delta;
    const probeEval = evaluator.evaluateStats(probeVec);
    const gain = probeEval.pass ? Math.max(0, probeEval.score - baseScore) : 0;
    rawGains[s] = gain;
    if (gain > maxTenRollGain) maxTenRollGain = gain;
    weights[s] = gain / delta;

    if (statConstraints) {
      const probePanel = evaluator.readPanel(probeVec);
      for (const { panelKey } of PANEL_CONSTRAINT_MAPPING) {
        const sens = panelSensitivities[panelKey];
        if (!sens) continue;
        const diff = probePanel[panelKey] - basePanel[panelKey];
        if (Number.isFinite(diff) && diff > 0) {
          sens[s] = diff / delta;
        }
      }
    }
  }

  if (unmetConstraints.length > 0) {
    const refGain = maxTenRollGain > 0 ? maxTenRollGain : 1;
    for (const { panelKey, deficit } of unmetConstraints) {
      const sens = panelSensitivities[panelKey];
      if (!sens) continue;
      const targetPerPiece = Math.max(1e-9, deficit / 5);
      for (let s = 0; s < statCount; s++) {
        if (sens[s] > 0) {
          weights[s] += refGain * 0.5 * (sens[s] / targetPerPiece);
        }
      }
    }
  }

  return {
    key: comboKey,
    evaluator,
    weights,
    panelSensitivities,
    unmetConstraints,
    ...(matchesLeaf ? { matchesLeaf } : {}),
  };
}

export function rankAndPrefilterPieces(
  rawPieces: readonly PreparedPiece[],
  combo: PhysicalCombo,
  searchMode: OptimizerSearchMode,
  prefilterLimit: number,
): RankedPiece[] {
  const ranked: RankedPiece[] = new Array(rawPieces.length);
  for (let i = 0; i < rawPieces.length; i++) {
    const item = rawPieces[i];
    ranked[i] = { item, heuristic: dotProduct(item.vec, combo.weights) };
  }
  ranked.sort((a, b) =>
    b.heuristic - a.heuristic || (a.item.piece.id < b.item.piece.id ? -1 : a.item.piece.id > b.item.piece.id ? 1 : 0),
  );

  if (searchMode !== 'heuristic-prefilter' || ranked.length <= prefilterLimit) {
    return ranked;
  }

  if (combo.unmetConstraints.length === 0) {
    return ranked.slice(0, prefilterLimit);
  }

  const pickedIndices = new Set<number>();
  const perConstraint = Math.max(1, Math.floor(prefilterLimit / (combo.unmetConstraints.length + 1)));

  for (const { panelKey } of combo.unmetConstraints) {
    const sens = combo.panelSensitivities[panelKey];
    if (!sens) continue;
    const byConstraint = ranked
      .map((entry, idx) => ({ idx, contrib: dotProduct(entry.item.vec, sens), heuristic: entry.heuristic }))
      .filter(entry => entry.contrib > 0)
      .sort((a, b) => b.contrib - a.contrib || b.heuristic - a.heuristic);

    let added = 0;
    for (let i = 0; i < byConstraint.length && added < perConstraint && pickedIndices.size < prefilterLimit; i++) {
      const idx = byConstraint[i].idx;
      if (!pickedIndices.has(idx)) {
        pickedIndices.add(idx);
        added++;
      }
    }
  }

  for (let i = 0; i < ranked.length && pickedIndices.size < prefilterLimit; i++) {
    pickedIndices.add(i);
  }

  return [...pickedIndices]
    .sort((a, b) => a - b)
    .map(idx => ranked[idx]);
}

/**
 * Global heuristic warm-start: seed all surviving patterns quickly, then coordinate-refine
 * the top patterns to raise heap.minScore early before exact branch-and-bound.
 */
export function runWarmStart(
  survivingPatterns: readonly SearchPattern[],
  heap: TopKHeapSink,
  statConstraints: OptimizerStatConstraints | undefined,
  scratch: SearchScratch,
  state: BoundSearchState,
): void {
  const { statCount } = state;
  const { leafVec, chosenCanonical, globalEvaluatedKeys } = scratch;

  const evalSeedAndCoordinateRefine = (
    pattern: SearchPattern,
    refineCoordinates: boolean,
  ): { pass: boolean; score: number } => {
    const combo = pattern.combo;
    const buckets = pattern.buckets;
    const current: PreparedPiece[] = [
      buckets[0].pieces[0],
      buckets[1].pieces[0],
      buckets[2].pieces[0],
      buckets[3].pieces[0],
      buckets[4].pieces[0],
    ];

    const evalCanonical = (pieces: readonly PreparedPiece[]): { pass: boolean; score: number } | null => {
      const f0 = pieces[0].piece;
      const f1 = pieces[1].piece;
      const f2 = pieces[2].piece;
      const f3 = pieces[3].piece;
      const f4 = pieces[4].piece;
      if (combo.matchesLeaf && !combo.matchesLeaf(f0, f1, f2, f3, f4)) return null;
      const key = `${f0.id}\0${f1.id}\0${f2.id}\0${f3.id}\0${f4.id}`;
      if (globalEvaluatedKeys.has(key)) return null;
      globalEvaluatedKeys.add(key);

      const v0 = pieces[0].vec;
      const v1 = pieces[1].vec;
      const v2 = pieces[2].vec;
      const v3 = pieces[3].vec;
      const v4 = pieces[4].vec;
      for (let s = 0; s < statCount; s++) {
        leafVec[s] = v0[s] + v1[s] + v2[s] + v3[s] + v4[s];
      }
      const res = combo.evaluator.evaluateStats(leafVec, statConstraints);
      state.evaluated++;
      if (res.pass) {
        chosenCanonical[0] = f0;
        chosenCanonical[1] = f1;
        chosenCanonical[2] = f2;
        chosenCanonical[3] = f3;
        chosenCanonical[4] = f4;
        heap.tryPush(key, chosenCanonical, res.score, combo.evaluator, leafVec);
      }
      state.reportProgress('searching');
      return res;
    };

    let curEval = evalCanonical(current) ?? { pass: false, score: 0 };
    if (state.aborted) return curEval;

    if (!curEval.pass && combo.unmetConstraints.length > 0) {
      for (let s = 0; s < 5; s++) {
        let bestPiece = buckets[s].pieces[0];
        let bestContrib = -Infinity;
        for (let i = 0; i < buckets[s].pieces.length; i++) {
          const candidate = buckets[s].pieces[i];
          let contrib = 0;
          for (let c = 0; c < combo.unmetConstraints.length; c++) {
            const { panelKey, deficit } = combo.unmetConstraints[c];
            const sens = combo.panelSensitivities[panelKey];
            if (sens) {
              contrib += dotProduct(candidate.vec, sens) / Math.max(1e-9, deficit);
            }
          }
          if (contrib > bestContrib) {
            bestContrib = contrib;
            bestPiece = candidate;
          }
        }
        current[s] = bestPiece;
      }
      const seedEval = evalCanonical(current);
      if (seedEval) curEval = seedEval;
      if (state.aborted) return curEval;
    }

    if (!refineCoordinates) return curEval;

    for (let round = 0; round < 2; round++) {
      let improved = false;
      for (let s = 0; s < 5; s++) {
        const slotPieces = buckets[s].pieces;
        const limit = Math.min(slotPieces.length, WARM_START_COOLDOWN_DEPTH);
        const orig = current[s];
        for (let i = 0; i < limit; i++) {
          const candidate = slotPieces[i];
          if (candidate === orig) continue;
          current[s] = candidate;
          const nextEval = evalCanonical(current);
          if (state.aborted) {
            current[s] = orig;
            return curEval;
          }
          if (nextEval && nextEval.pass && (!curEval.pass || nextEval.score > curEval.score)) {
            curEval = nextEval;
            improved = true;
            break;
          }
          current[s] = orig;
        }
      }
      if (!improved) break;
    }
    return curEval;
  };

  const seedRanked: { pattern: SearchPattern; score: number }[] = [];
  for (let pIdx = 0; pIdx < survivingPatterns.length; pIdx++) {
    const pattern = survivingPatterns[pIdx];
    const seedRes = evalSeedAndCoordinateRefine(pattern, false);
    if (state.aborted) return;
    seedRanked.push({ pattern, score: seedRes.pass ? seedRes.score : -Infinity });
  }

  seedRanked.sort((a, b) => b.score - a.score);
  const refineCount = Math.min(seedRanked.length, 6);
  for (let i = 0; i < refineCount; i++) {
    evalSeedAndCoordinateRefine(seedRanked[i].pattern, true);
    if (state.aborted) return;
  }
}
