import type { StatKey } from '@leyline/schema';
import { STANDARD_FIVE_STAR_ROLL_STEPS, type MarginalStatKey } from '../damage/substat-marginal';
import type { FastEvaluatorHandle, OptimizerStatConstraints } from '../fast-evaluator';
import {
  PANEL_CONSTRAINT_MAPPING,
  WARM_START_COOLDOWN_DEPTH,
  type BoundSearchState,
  type LeafMatchFn,
  type OptimizerSearchMode,
  type PanelKey,
  type PhysicalCombo,
  type PreparedPiece,
  type RankedPiece,
  type SearchPattern,
  type SearchScratch,
  type TopKHeapSink,
} from './types';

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
