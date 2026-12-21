import type { ArtifactProbabilityTable, FiveStarSubstatTierTable, StatKey, SubstatStatKey } from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  createFastTeamArtifactEvaluator,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type OptimizerStatConstraints,
  type SetComboEvaluator,
} from '../fast-evaluator';
import {
  accumulatePiecesStats,
  averageSubstatRollValue,
  buildWeightedHistogram,
  convolveTierRolls,
  countActiveSets,
  countSetIds,
  enhancementExpBetween,
  hasConstraintForStat,
  summarizeWeightedQuantiles,
} from './probability';
import type {
  DistributionBin,
  DustPairOptionResult,
  ProjectionActorSpec,
  ProjectionArtifactInput,
  ProjectionEvaluationContext,
  QuantileSummary,
  UpgradeAllocationOutcome,
  UpgradeCheckpointAdvice,
  WeightedValue,
} from './types';

export const CHECKPOINT_LEVELS: readonly (4 | 8 | 12 | 16 | 20)[] = [4, 8, 12, 16, 20];
export const IMPROVE_EPSILON = 1e-6;
export const SENSITIVITY_EPSILON = 1e-12;
export const EXACT_MAIN_OUTCOME_STATES = 18;
export const EXACT_TAIL_OUTCOME_STATES = 4;
export const EXACT_ELIXIR_MAIN_OUTCOME_STATES = 8;
export const EXACT_ELIXIR_TAIL_OUTCOME_STATES = 2;
export const EXACT_UPGRADE_OUTCOME_STATES = 16;
export const EXACT_TAIL_PROB_THRESHOLD = 0.01;
export const DEFAULT_HISTOGRAM_BINS = 20;
export const DEFAULT_RANK_TOP_N = 15;
export const DEFAULT_TEAM_TOP_N = 20;

export interface ActorEvalState {
  handle: FastEvaluatorHandle;
  statIndexMap: ReadonlyMap<StatKey, number>;
  baseDamage: number;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  statConstraints?: OptimizerStatConstraints;
}

export function createActorEvalState(
  ctx: ProjectionEvaluationContext,
  actorId: string,
  currentPieces: readonly FastArtifactPiece[],
  statConstraints?: OptimizerStatConstraints,
  recordId?: string,
): ActorEvalState {
  const handle = createFastArtifactEvaluator({
    project: ctx.project, actorId, recordId, recordIds: ctx.recordIds,
    candidateSets: ctx.candidateSets, forceCritMode: ctx.forceCritMode, panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!handle) throw new Error('Unable to initialize fast artifact evaluator for projection.');
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((key, idx) => [key, idx]));
  const baseCombo = handle.prepareSetCombo(countSetIds(currentPieces));
  if (!baseCombo) throw new Error('Unable to prepare set combination for current equipped pieces.');
  const baseStats = accumulatePiecesStats(currentPieces, statIndexMap, handle.statKeys.length);
  const baseEval = baseCombo.evaluateStats(baseStats, statConstraints);
  const unc = baseEval.pass ? baseEval : baseCombo.evaluateStats(baseStats);
  return {
    handle, statIndexMap, baseDamage: unc.pass ? unc.score : 0,
    probability: ctx.probability, substatTiers: ctx.substatTiers, statConstraints,
  };
}

export function evaluateTeamBaseDamage(ctx: ProjectionEvaluationContext, actors: readonly ProjectionActorSpec[]): number {
  const teamHandle = createFastTeamArtifactEvaluator({
    project: ctx.project, actorIds: actors.map(a => a.actorId), recordIds: ctx.recordIds ?? [],
    candidateSets: ctx.candidateSets, forceCritMode: ctx.forceCritMode, panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!teamHandle) throw new Error('Unable to initialize FastTeamArtifactEvaluator for team projection.');
  const setCountsByActor: Record<string, Record<string, number>> = {};
  for (const actor of actors) setCountsByActor[actor.actorId] = countActiveSets(actor.currentPieces);
  const emptyEval = teamHandle.prepareTeamSetCombos(Object.fromEntries(actors.map(a => [a.actorId, {}])));
  const baseEval = teamHandle.prepareTeamSetCombos(setCountsByActor) ?? emptyEval;
  if (!baseEval) throw new Error('Unable to prepare team baseline evaluator.');
  const piecesByActor = actors.map(a => a.currentPieces);
  const con = baseEval.evaluateTeamPieces(piecesByActor, actors.map(a => a.statConstraints));
  if (con.pass) return con.score;
  const unc = baseEval.evaluateTeamPieces(piecesByActor);
  return unc.pass ? unc.score : 0;
}

export const evaluateComboStats = (combo: SetComboEvaluator, stats: Float64Array, constraints?: OptimizerStatConstraints): number => {
  const res = combo.evaluateStats(stats, constraints);
  return res.pass ? res.score : 0;
};

export function computeWeightedMean(dist: readonly WeightedValue[]): number {
  let totalProb = 0, sum = 0;
  for (let i = 0; i < dist.length; i++) { totalProb += dist[i].probability; sum += dist[i].value * dist[i].probability; }
  return totalProb > 0 ? sum / totalProb : 0;
}

export function compressDistribution(dist: readonly WeightedValue[], maxBuckets: number): readonly WeightedValue[] {
  if (dist.length <= maxBuckets) return dist;
  if (maxBuckets <= 1) return [{ value: computeWeightedMean(dist), probability: 1 }];
  const totalProb = dist.reduce((acc, item) => acc + item.probability, 0);
  if (!(totalProb > 0)) return [{ value: dist[0].value, probability: 1 }];

  const bucketWidth = totalProb / maxBuckets;
  const result: WeightedValue[] = [];
  let atomIdx = 0, atomRem = dist[0].probability;
  for (let b = 0; b < maxBuckets; b++) {
    let target = b === maxBuckets - 1 ? totalProb : bucketWidth, bProb = 0, bSum = 0;
    while (target > 1e-15 && atomIdx < dist.length) {
      const take = Math.min(target, atomRem);
      bProb += take; bSum += take * dist[atomIdx].value; target -= take; atomRem -= take;
      if (atomRem <= 1e-15) { atomIdx++; if (atomIdx < dist.length) atomRem = dist[atomIdx].probability; }
    }
    if (bProb > 0) result.push({ value: bSum / bProb, probability: bProb / totalProb });
  }
  return result;
}

export function chooseBucketLimits(
  dists: readonly (readonly WeightedValue[])[], preferredIndices: readonly [number, number], maxStates: number,
): [number, number, number, number] {
  const limits: [number, number, number, number] = [dists[0].length, dists[1].length, dists[2].length, dists[3].length];
  const prod = (): number => limits[0] * limits[1] * limits[2] * limits[3];
  if (prod() <= maxStates) return limits;
  const isPref = (i: number): boolean => i === preferredIndices[0] || i === preferredIndices[1];
  const order = [0, 1, 2, 3].filter(i => limits[i] > 1).sort((a, b) => (Number(isPref(a)) - Number(isPref(b))) || (limits[b] - limits[a]));
  while (prod() > maxStates) {
    let reduced = false;
    for (const idx of order) {
      if (limits[idx] > 2) { limits[idx] = Math.max(2, Math.floor(limits[idx] * 0.65)); reduced = true; if (prod() <= maxStates) break; }
    }
    if (!reduced) {
      for (const idx of order) if (limits[idx] > 1) { limits[idx] = 1; if (prod() <= maxStates) break; }
      break;
    }
  }
  return limits;
}

/** Iterate compressed 4-substat cartesian product without intermediate allocations. */
export function forEachCompressed4Tuple(
  rawDists: readonly (readonly WeightedValue[])[],
  preferredIndices: readonly [number, number],
  maxStates: number,
  fixedBaseStats: Float64Array,
  subIndices: readonly [number, number, number, number],
  scratchStats: Float64Array,
  combo: SetComboEvaluator,
  constraints: OptimizerStatConstraints | undefined,
  onOutcome: (candidateDamage: number, prob: number) => void,
): void {
  const limits = chooseBucketLimits(rawDists, preferredIndices, maxStates);
  const d0 = compressDistribution(rawDists[0], limits[0]);
  const d1 = compressDistribution(rawDists[1], limits[1]);
  const d2 = compressDistribution(rawDists[2], limits[2]);
  const d3 = compressDistribution(rawDists[3], limits[3]);
  const [i0Idx, i1Idx, i2Idx, i3Idx] = subIndices;

  for (let i0 = 0; i0 < d0.length; i0++) {
    const p0 = d0[i0].probability;
    for (let i1 = 0; i1 < d1.length; i1++) {
      const p01 = p0 * d1[i1].probability;
      for (let i2 = 0; i2 < d2.length; i2++) {
        const p012 = p01 * d2[i2].probability;
        for (let i3 = 0; i3 < d3.length; i3++) {
          const p = p012 * d3[i3].probability;
          if (!(p > 0)) continue;
          scratchStats.set(fixedBaseStats);
          if (i0Idx >= 0) scratchStats[i0Idx] += d0[i0].value;
          if (i1Idx >= 0) scratchStats[i1Idx] += d1[i1].value;
          if (i2Idx >= 0) scratchStats[i2Idx] += d2[i2].value;
          if (i3Idx >= 0) scratchStats[i3Idx] += d3[i3].value;
          onOutcome(evaluateComboStats(combo, scratchStats, constraints), p);
        }
      }
    }
  }
}

export function buildPairChoices(piece: ProjectionArtifactInput, selectedPair?: readonly [SubstatStatKey, SubstatStatKey]): [number, number][] {
  if (selectedPair) {
    const a = piece.substats.findIndex(sub => sub.stat === selectedPair[0]);
    const b = piece.substats.findIndex(sub => sub.stat === selectedPair[1]);
    if (a < 0 || b < 0 || a === b) throw new Error(`Invalid selectedPair [${selectedPair[0]}, ${selectedPair[1]}] for artifact ${piece.id}.`);
    return [[a, b]];
  }
  return [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
}

export function detectSensitiveSubstats(
  combo: SetComboEvaluator,
  fixedBaseStats: Float64Array,
  substats: readonly ProjectionArtifactInput['substats'][number][],
  subIndices: readonly number[],
  baseDists: readonly (readonly WeightedValue[])[],
  substatTiers: FiveStarSubstatTierTable,
  constraints: OptimizerStatConstraints | undefined,
): [boolean, boolean, boolean, boolean] {
  const probe = new Float64Array(fixedBaseStats);
  for (let i = 0; i < 4; i++) if (subIndices[i] >= 0) probe[subIndices[i]] += computeWeightedMean(baseDists[i]);
  const sensitive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  for (let i = 0; i < 4; i++) {
    const stat = substats[i].stat;
    if (hasConstraintForStat(stat, constraints)) { sensitive[i] = true; continue; }
    const idx = subIndices[i];
    if (idx < 0) continue;
    const saved = probe[idx], minVal = baseDists[i][0].value, maxVal = baseDists[i][baseDists[i].length - 1].value + 5 * substatTiers[stat][3];
    probe[idx] = fixedBaseStats[idx] + minVal; const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + 0.5 * (minVal + maxVal); const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + maxVal; const rMax = combo.evaluateStats(probe, constraints);
    probe[idx] = saved;
    sensitive[i] = rMin.pass !== rMax.pass || rMin.pass !== rMid.pass || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;
  }
  return sensitive;
}

export function summarizeDamageOutcomes(
  outcomes: readonly { candidateDamage: number; probability: number }[],
  baseDamage: number,
  histogramBins: number,
  targetDamage = baseDamage,
) {
  let expDmg = 0, expGain = 0, impProb = 0, reachProb = 0, p2 = 0, p5 = 0, totalProb = 0;
  const effOut: WeightedValue[] = new Array(outcomes.length), gainOut: WeightedValue[] = new Array(outcomes.length);
  for (let i = 0; i < outcomes.length; i++) {
    const { candidateDamage, probability } = outcomes[i];
    totalProb += probability;
    const eff = Math.max(baseDamage, candidateDamage), gain = Math.max(0, candidateDamage - baseDamage);
    const ratio = baseDamage > 0 ? gain / baseDamage : 0;
    expDmg += eff * probability; expGain += gain * probability;
    if (candidateDamage > baseDamage + IMPROVE_EPSILON) impProb += probability;
    if (candidateDamage >= targetDamage - IMPROVE_EPSILON && (candidateDamage > 0 || targetDamage <= 0)) reachProb += probability;
    if (baseDamage > 0 ? ratio >= 0.02 - 1e-12 : gain > IMPROVE_EPSILON) p2 += probability;
    if (baseDamage > 0 ? ratio >= 0.05 - 1e-12 : gain > IMPROVE_EPSILON) p5 += probability;
    effOut[i] = { value: eff, probability }; gainOut[i] = { value: gain, probability };
  }
  if (totalProb > 0) { expDmg /= totalProb; expGain /= totalProb; impProb /= totalProb; reachProb /= totalProb; p2 /= totalProb; p5 /= totalProb; }
  return {
    expectedDamage: expDmg, expectedGain: expGain, expectedGainRatio: baseDamage > 0 ? expGain / baseDamage : 0,
    improveProbability: impProb, reachTargetProbability: reachProb, probGainAtLeast2Pct: p2, probGainAtLeast5Pct: p5,
    quantiles: summarizeWeightedQuantiles(effOut), gainHistogram: buildWeightedHistogram(gainOut, histogramBins),
  };
}

export function summarizePairOutcomes(
  selectedStats: readonly [SubstatStatKey, SubstatStatKey],
  outcomes: readonly { candidateDamage: number; probability: number }[],
  baseDamage: number, dustCost: number, histogramBins: number,
): DustPairOptionResult {
  const s = summarizeDamageOutcomes(outcomes, baseDamage, histogramBins);
  return {
    selectedStats, expectedDamage: s.expectedDamage, expectedGain: s.expectedGain, expectedGainRatio: s.expectedGainRatio,
    gainPerDust: dustCost > 0 ? s.expectedGain / dustCost : 0, gainRatioPerDust: dustCost > 0 ? s.expectedGainRatio / dustCost : 0,
    improveProbability: s.improveProbability, probGainAtLeast2Pct: s.probGainAtLeast2Pct, probGainAtLeast5Pct: s.probGainAtLeast5Pct,
    quantiles: s.quantiles, gainHistogram: s.gainHistogram,
  };
}

export function detectStatSensitivityList(
  combo: SetComboEvaluator, probeBaseStats: Float64Array, stats: readonly SubstatStatKey[],
  statIndexMap: ReadonlyMap<StatKey, number>, substatTiers: FiveStarSubstatTierTable, constraints: OptimizerStatConstraints | undefined, maxRolls: number,
): boolean[] {
  const probe = new Float64Array(probeBaseStats);
  return stats.map(stat => {
    if (hasConstraintForStat(stat, constraints)) return true;
    const idx = statIndexMap.get(stat);
    if (idx === undefined) return false;
    const saved = probe[idx], maxVal = maxRolls * substatTiers[stat][3], midVal = 0.5 * maxVal;
    probe[idx] = saved; const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + midVal; const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + maxVal; const rMax = combo.evaluateStats(probe, constraints);
    let changed = rMin.pass !== rMax.pass || rMin.pass !== rMid.pass || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;
    if (!changed && constraints && !rMin.pass && !rMid.pass && !rMax.pass) {
      probe[idx] = saved; const uMin = combo.evaluateStats(probe);
      probe[idx] = saved + midVal; const uMid = combo.evaluateStats(probe);
      probe[idx] = saved + maxVal; const uMax = combo.evaluateStats(probe);
      changed = Math.abs(uMax.score - uMin.score) > SENSITIVITY_EPSILON || Math.abs(uMid.score - uMin.score) > SENSITIVITY_EPSILON;
    }
    probe[idx] = saved;
    return changed;
  });
}

export function buildRollValueDistribution(
  stat: SubstatStatKey, rolls: number, sensitive: boolean, substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number], offset = 0,
): readonly WeightedValue[] {
  if (rolls <= 0) return [{ value: offset, probability: 1 }];
  if (!sensitive) return [{ value: offset + rolls * averageSubstatRollValue(substatTiers[stat], tierWeights), probability: 1 }];
  const dist = convolveTierRolls(substatTiers[stat], rolls, tierWeights);
  return offset === 0 ? dist : dist.map(item => ({ value: offset + item.value, probability: item.probability }));
}

export function enumerateSubstatPairs(pool: readonly { stat: SubstatStatKey; weight: number }[]): { pair: readonly [SubstatStatKey, SubstatStatKey]; probability: number }[] {
  const totalW = pool.reduce((acc, e) => acc + e.weight, 0);
  if (!(totalW > 0) || pool.length < 2) return [];
  const pairs: { pair: readonly [SubstatStatKey, SubstatStatKey]; probability: number }[] = [];
  let probSum = 0;
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
    const a = pool[i], b = pool[j];
    const p = (a.weight / totalW) * (b.weight / (totalW - a.weight)) + (b.weight / totalW) * (a.weight / (totalW - b.weight));
    pairs.push({ pair: [a.stat, b.stat], probability: p });
    probSum += p;
  }
  if (probSum > 0 && Math.abs(probSum - 1) > 1e-12) for (const item of pairs) item.probability /= probSum;
  return pairs;
}

export function buildElixirEvalGroups(
  pairs: readonly { pair: readonly [SubstatStatKey, SubstatStatKey]; probability: number }[], sensitiveSet: ReadonlySet<SubstatStatKey>,
): { extraStats: readonly [SubstatStatKey | null, SubstatStatKey | null]; probability: number }[] {
  let zzProb = 0;
  const szProb = new Map<SubstatStatKey, number>();
  const groups: { extraStats: readonly [SubstatStatKey | null, SubstatStatKey | null]; probability: number }[] = [];
  for (const { pair: [s2, s3], probability } of pairs) {
    if (!(probability > 0)) continue;
    const sens2 = sensitiveSet.has(s2), sens3 = sensitiveSet.has(s3);
    if (!sens2 && !sens3) zzProb += probability;
    else if (sens2 && !sens3) szProb.set(s2, (szProb.get(s2) ?? 0) + probability);
    else if (!sens2 && sens3) szProb.set(s3, (szProb.get(s3) ?? 0) + probability);
    else groups.push({ extraStats: [s2, s3], probability });
  }
  if (zzProb > 0) groups.push({ extraStats: [null, null], probability: zzProb });
  for (const [stat, probability] of szProb.entries()) if (probability > 0) groups.push({ extraStats: [stat, null], probability });
  return groups;
}

export function collapseAllocationsByMask(
  allocations: readonly UpgradeAllocationOutcome[], activeMask: readonly [boolean, boolean, boolean, boolean],
): { counts: readonly [number, number, number, number]; probability: number; maxSourceProbability: number }[] {
  const merged = new Map<number, { counts: [number, number, number, number]; probability: number; maxSourceProbability: number }>();
  for (const alloc of allocations) {
    const c0 = activeMask[0] ? alloc.counts[0] : 0, c1 = activeMask[1] ? alloc.counts[1] : 0;
    const c2 = activeMask[2] ? alloc.counts[2] : 0, c3 = activeMask[3] ? alloc.counts[3] : 0;
    const key = (c0 << 9) | (c1 << 6) | (c2 << 3) | c3;
    const ex = merged.get(key);
    if (ex) { ex.probability += alloc.probability; if (alloc.probability > ex.maxSourceProbability) ex.maxSourceProbability = alloc.probability; }
    else merged.set(key, { counts: [c0, c1, c2, c3], probability: alloc.probability, maxSourceProbability: alloc.probability });
  }
  return [...merged.values()];
}

export function buildUpgradeDpLayers(steps: number) {
  type DpNode = { counts: readonly [number, number, number, number]; probability: number; children: [number, number, number, number] };
  const layers: DpNode[][] = [[{ counts: [0, 0, 0, 0], probability: 1, children: [-1, -1, -1, -1] }]];
  for (let step = 0; step < steps; step++) {
    const prev = layers[step], next: DpNode[] = [], idxByKey = new Map<number, number>();
    for (const parent of prev) {
      const sp = parent.probability * 0.25;
      for (let dim = 0; dim < 4; dim++) {
        const nc: [number, number, number, number] = [parent.counts[0], parent.counts[1], parent.counts[2], parent.counts[3]];
        nc[dim] += 1;
        const key = (nc[0] << 9) | (nc[1] << 6) | (nc[2] << 3) | nc[3];
        let cIdx = idxByKey.get(key);
        if (cIdx === undefined) { cIdx = next.length; idxByKey.set(key, cIdx); next.push({ counts: nc, probability: sp, children: [-1, -1, -1, -1] }); }
        else next[cIdx].probability += sp;
        parent.children[dim] = cIdx;
      }
    }
    layers.push(next);
  }
  return layers;
}

export function pickTopTwoStatIndices(
  combo: SetComboEvaluator, probeBaseStats: Float64Array,
  subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey],
  subIndices: readonly [number, number, number, number],
  substatTiers: FiveStarSubstatTierTable, tierWeights: readonly [number, number, number, number], constraints?: OptimizerStatConstraints,
): readonly [number, number] {
  const probe = new Float64Array(probeBaseStats);
  const baseEval = combo.evaluateStats(probe, constraints);
  const useUnc = Boolean(constraints && !baseEval.pass);
  const baseScore = useUnc ? combo.evaluateStats(probe).score : baseEval.score;
  const impacts = [0, 1, 2, 3].map(i => {
    const idx = subIndices[i];
    if (idx < 0) return { i, delta: 0 };
    const saved = probe[idx];
    probe[idx] = saved + averageSubstatRollValue(substatTiers[subs[i]], tierWeights);
    const res = useUnc ? combo.evaluateStats(probe) : combo.evaluateStats(probe, constraints);
    probe[idx] = saved;
    return { i, delta: Math.abs((res.pass ? res.score : 0) - baseScore) };
  }).sort((a, b) => b.delta - a.delta || a.i - b.i);
  return [impacts[0].i, impacts[1].i];
}

export function evaluateUpgradeDpBranch(
  env: {
    layers: ReturnType<typeof buildUpgradeDpLayers>;
    combo: SetComboEvaluator;
    baseFixedWithoutSubs: Float64Array;
    substatTiers: FiveStarSubstatTierTable;
    tierWeights: readonly [number, number, number, number];
    baseDamage: number;
    constraints?: OptimizerStatConstraints;
  },
  branch: {
    branchProbability: number;
    subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey];
    subIndices: readonly [number, number, number, number];
    initialVals: readonly [number, number, number, number];
    fourthInitialRoll: 0 | 1;
    sensitive: readonly [boolean, boolean, boolean, boolean];
    preferredIndices: readonly [number, number];
  },
  scratchStats: Float64Array,
  finalOutcomes: { candidateDamage: number; probability: number }[],
) {
  const { layers, combo, baseFixedWithoutSubs, substatTiers, tierWeights, baseDamage, constraints } = env;
  const { branchProbability, subs, subIndices, initialVals, fourthInitialRoll, sensitive, preferredIndices } = branch;
  const maxStep = layers.length - 1;
  const dists = [0, 1, 2, 3].map(dim =>
    Array.from({ length: maxStep + 1 }, (_, c) =>
      buildRollValueDistribution(subs[dim], c + (dim === 3 ? fourthInitialRoll : 0), sensitive[dim], substatTiers, tierWeights, initialVals[dim]),
    ),
  );
  const beatProbsByLayer = layers.map(l => new Float64Array(l.length));
  const expectedGainsByLayer = layers.map(l => new Float64Array(l.length));
  const lastLayer = layers[maxStep];

  for (let sIdx = 0; sIdx < lastLayer.length; sIdx++) {
    const node = lastLayer[sIdx], baseWeight = branchProbability * node.probability;
    let stateBeat = 0, stateGain = 0;
    forEachCompressed4Tuple(
      [dists[0][node.counts[0]], dists[1][node.counts[1]], dists[2][node.counts[2]], dists[3][node.counts[3]]],
      preferredIndices, EXACT_UPGRADE_OUTCOME_STATES, baseFixedWithoutSubs, subIndices, scratchStats, combo, constraints,
      (candDmg, p) => {
        if (candDmg > baseDamage + IMPROVE_EPSILON) stateBeat += p;
        stateGain += p * Math.max(0, candDmg - baseDamage);
        finalOutcomes.push({ candidateDamage: candDmg, probability: baseWeight * p });
      },
    );
    beatProbsByLayer[maxStep][sIdx] = stateBeat;
    expectedGainsByLayer[maxStep][sIdx] = stateGain;
  }

  for (let k = maxStep - 1; k >= 0; k--) {
    const layer = layers[k], curB = beatProbsByLayer[k], curG = expectedGainsByLayer[k], nxtB = beatProbsByLayer[k + 1], nxtG = expectedGainsByLayer[k + 1];
    for (let sIdx = 0; sIdx < layer.length; sIdx++) {
      const [c0, c1, c2, c3] = layer[sIdx].children;
      curB[sIdx] = 0.25 * (nxtB[c0] + nxtB[c1] + nxtB[c2] + nxtB[c3]);
      curG[sIdx] = 0.25 * (nxtG[c0] + nxtG[c1] + nxtG[c2] + nxtG[c3]);
    }
  }
  return { branchProbability, beatProbsByLayer, expectedGainsByLayer };
}

export function summarizeDpCheckpoints(
  level: number, checkpointTargets: readonly (4 | 8 | 12 | 16 | 20)[], probability: ArtifactProbabilityTable,
  layers: ReturnType<typeof buildUpgradeDpLayers>, branchResults: readonly ReturnType<typeof evaluateUpgradeDpBranch>[],
  fourthInitialRoll: 0 | 1, overallExpectedGain: number, overallBeatProb: number,
): UpgradeCheckpointAdvice[] {
  return checkpointTargets.map((targetLevel, cpIdx) => {
    const additionalExpCost = enhancementExpBetween(cpIdx === 0 ? level : checkpointTargets[cpIdx - 1], targetLevel, probability);
    if (targetLevel === 20) return { targetLevel, additionalExpCost, expectedGainIfContinue: overallExpectedGain, beatBaselineProbability: overallBeatProb };
    const layerIdx = fourthInitialRoll === 0 ? cpIdx + 1 : cpIdx, layer = layers[layerIdx];
    let viableMass = 0, viableBeatSum = 0, viableGainSum = 0;
    for (const branch of branchResults) {
      const beatArr = branch.beatProbsByLayer[layerIdx], gainArr = branch.expectedGainsByLayer[layerIdx];
      for (let sIdx = 0; sIdx < layer.length; sIdx++) {
        if (beatArr[sIdx] > 1e-9) {
          const sp = branch.branchProbability * layer[sIdx].probability;
          viableMass += sp; viableBeatSum += sp * beatArr[sIdx]; viableGainSum += sp * gainArr[sIdx];
        }
      }
    }
    return { targetLevel, additionalExpCost, expectedGainIfContinue: viableMass > 0 ? viableGainSum / viableMass : 0, beatBaselineProbability: viableBeatSum };
  });
}
