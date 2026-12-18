import type {
  ArtifactProbabilityTable,
  FiveStarSubstatTierTable,
  StatKey,
  SubstatStatKey,
} from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type OptimizerStatConstraints,
  type SetComboEvaluator,
} from '../fast-evaluator';
import type { OptimizerSetConstraint } from '../optimizer';
import {
  averageSubstatRollValue,
  buildWeightedHistogram,
  convolveTierRolls,
  enhancementExpBetween,
  summarizeWeightedQuantiles,
} from './probability';
import type {
  ArtifactSlot,
  DistributionBin,
  DustPairOptionResult,
  ProjectionArtifactInput,
  ProjectionEvaluationContext,
  QuantileSummary,
  UpgradeAllocationOutcome,
  UpgradeCheckpointAdvice,
  WeightedValue,
} from './types';

export const ALL_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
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

export interface BaseBuildContext {
  handle: FastEvaluatorHandle;
  statIndexMap: ReadonlyMap<StatKey, number>;
  baseDamage: number;
}

export function buildStatIndexMap(statKeys: readonly StatKey[]): Map<StatKey, number> {
  return new Map(statKeys.map((key, idx) => [key, idx]));
}

export function countSets(pieces: readonly { setId: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const setId = pieces[i].setId;
    if (!setId || setId === 'none') continue;
    counts[setId] = (counts[setId] ?? 0) + 1;
  }
  return counts;
}

export function accumulatePieces(
  pieces: readonly FastArtifactPiece[],
  statIndexMap: ReadonlyMap<StatKey, number>,
  statCount: number,
): Float64Array {
  const totals = new Float64Array(statCount);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const mainIdx = statIndexMap.get(piece.mainStat);
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) {
      totals[mainIdx] += piece.mainValue;
    }
    for (let j = 0; j < piece.substats.length; j++) {
      const sub = piece.substats[j];
      const subIdx = statIndexMap.get(sub.stat);
      if (subIdx !== undefined && Number.isFinite(sub.value)) {
        totals[subIdx] += sub.value;
      }
    }
  }
  return totals;
}

export function createProjectionEvaluatorContext(
  ctx: ProjectionEvaluationContext,
  currentPieces: readonly FastArtifactPiece[],
): BaseBuildContext {
  const handle = createFastArtifactEvaluator({
    project: ctx.project,
    actorId: ctx.actorId,
    recordId: ctx.recordId,
    recordIds: ctx.recordIds,
    candidateSets: ctx.candidateSets,
    forceCritMode: ctx.forceCritMode,
    panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!handle) {
    throw new Error('Unable to initialize fast artifact evaluator for projection.');
  }
  const statIndexMap = buildStatIndexMap(handle.statKeys);
  const baseCombo = handle.prepareSetCombo(countSets(currentPieces));
  if (!baseCombo) {
    throw new Error('Unable to prepare set combination for current equipped pieces.');
  }
  const baseStats = accumulatePieces(currentPieces, statIndexMap, handle.statKeys.length);
  const baseEval = baseCombo.evaluateStats(baseStats, ctx.statConstraints);
  let baseDamage = 0;
  if (baseEval.pass) {
    baseDamage = baseEval.score;
  } else {
    const unconstrainedEval = baseCombo.evaluateStats(baseStats);
    baseDamage = unconstrainedEval.pass ? unconstrainedEval.score : 0;
  }
  return { handle, statIndexMap, baseDamage };
}

export function evaluateComboStats(
  combo: SetComboEvaluator,
  stats: Float64Array,
  constraints: OptimizerStatConstraints | undefined,
): number {
  const result = combo.evaluateStats(stats, constraints);
  return result.pass ? result.score : 0;
}

export function computeWeightedMean(dist: readonly WeightedValue[]): number {
  let totalProb = 0;
  let sum = 0;
  for (let i = 0; i < dist.length; i++) {
    totalProb += dist[i].probability;
    sum += dist[i].value * dist[i].probability;
  }
  return totalProb > 0 ? sum / totalProb : 0;
}

export function convolveTwoDistributions(
  a: readonly WeightedValue[],
  b: readonly WeightedValue[],
): WeightedValue[] {
  const merged = new Map<number, { valueSum: number; prob: number }>();
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      const prob = a[i].probability * b[j].probability;
      if (!(prob > 0)) continue;
      const value = a[i].value + b[j].value;
      // Quantize key to merge floating-point near-identical sums cleanly.
      const key = Math.round(value * 1e9);
      const existing = merged.get(key);
      if (existing) {
        existing.valueSum += value * prob;
        existing.prob += prob;
      } else {
        merged.set(key, { valueSum: value * prob, prob });
      }
    }
  }
  return [...merged.values()]
    .map(entry => ({ value: entry.valueSum / entry.prob, probability: entry.prob }))
    .sort((x, y) => x.value - y.value);
}

/**
 * Compress a discrete sorted distribution to at most `maxBuckets` equal-probability buckets,
 * preserving total probability mass (1) and exact expected value.
 */
export function compressDistribution(
  dist: readonly WeightedValue[],
  maxBuckets: number,
): readonly WeightedValue[] {
  if (dist.length <= maxBuckets) return dist;
  if (maxBuckets <= 1) {
    return [{ value: computeWeightedMean(dist), probability: 1 }];
  }

  const totalProb = dist.reduce((acc, item) => acc + item.probability, 0);
  if (!(totalProb > 0)) return [{ value: dist[0].value, probability: 1 }];

  const bucketWidth = totalProb / maxBuckets;
  const result: WeightedValue[] = [];
  let atomIdx = 0;
  let atomRem = dist[0].probability;

  for (let b = 0; b < maxBuckets; b++) {
    let target = b === maxBuckets - 1 ? totalProb : bucketWidth;
    let bucketProb = 0;
    let bucketWeightedSum = 0;

    while (target > 1e-15 && atomIdx < dist.length) {
      const take = Math.min(target, atomRem);
      bucketProb += take;
      bucketWeightedSum += take * dist[atomIdx].value;
      target -= take;
      atomRem -= take;
      if (atomRem <= 1e-15) {
        atomIdx++;
        if (atomIdx < dist.length) atomRem = dist[atomIdx].probability;
      }
    }

    if (bucketProb > 0) {
      result.push({
        value: bucketWeightedSum / bucketProb,
        probability: bucketProb / totalProb,
      });
    }
  }

  return result;
}

export function chooseBucketLimits(
  dists: readonly (readonly WeightedValue[])[],
  preferredIndices: readonly [number, number],
  maxStates: number,
): [number, number, number, number] {
  const limits: [number, number, number, number] = [
    dists[0].length,
    dists[1].length,
    dists[2].length,
    dists[3].length,
  ];
  const product = (): number => limits[0] * limits[1] * limits[2] * limits[3];
  if (product() <= maxStates) return limits;

  const isPreferred = (idx: number): boolean => idx === preferredIndices[0] || idx === preferredIndices[1];
  const order = [0, 1, 2, 3]
    .filter(i => limits[i] > 1)
    .sort((a, b) => {
      const prefDiff = Number(isPreferred(a)) - Number(isPreferred(b));
      if (prefDiff !== 0) return prefDiff;
      return limits[b] - limits[a];
    });

  // Iteratively halve or step down the largest non-preferred (then preferred) bucket until within budget.
  while (product() > maxStates) {
    let reduced = false;
    for (let i = 0; i < order.length; i++) {
      const idx = order[i];
      if (limits[idx] > 2) {
        limits[idx] = Math.max(2, Math.floor(limits[idx] * 0.65));
        reduced = true;
        if (product() <= maxStates) break;
      }
    }
    if (!reduced) {
      for (let i = 0; i < order.length; i++) {
        const idx = order[i];
        if (limits[idx] > 1) {
          limits[idx] = 1;
          if (product() <= maxStates) break;
        }
      }
      break;
    }
  }

  return limits;
}

export function buildPairChoices(
  piece: ProjectionArtifactInput,
  selectedPair?: readonly [SubstatStatKey, SubstatStatKey],
): [number, number][] {
  if (selectedPair) {
    const idxA = piece.substats.findIndex(sub => sub.stat === selectedPair[0]);
    const idxB = piece.substats.findIndex(sub => sub.stat === selectedPair[1]);
    if (idxA < 0 || idxB < 0 || idxA === idxB) {
      throw new Error(`Invalid selectedPair [${selectedPair[0]}, ${selectedPair[1]}] for artifact ${piece.id}.`);
    }
    return [[idxA, idxB]];
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      pairs.push([i, j]);
    }
  }
  return pairs;
}

function hasConstraintForStat(
  stat: SubstatStatKey,
  constraints: OptimizerStatConstraints | undefined,
): boolean {
  if (!constraints) return false;
  switch (stat) {
    case 'hp':
    case 'hpPercent':
      return constraints.minHp !== undefined;
    case 'attack':
    case 'attackPercent':
      return constraints.minAttack !== undefined;
    case 'defense':
    case 'defensePercent':
      return constraints.minDefense !== undefined;
    case 'elementalMastery':
      return constraints.minElementalMastery !== undefined;
    case 'energyRecharge':
      return constraints.minEnergyRecharge !== undefined;
    case 'critRate':
      return constraints.minCritRate !== undefined;
    case 'critDamage':
      return constraints.minCritDamage !== undefined;
    default:
      return false;
  }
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
  const baseMeans = baseDists.map(d => computeWeightedMean(d));
  for (let i = 0; i < 4; i++) {
    const idx = subIndices[i];
    if (idx >= 0) probe[idx] += baseMeans[i];
  }

  const sensitive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  for (let i = 0; i < 4; i++) {
    const stat = substats[i].stat;
    if (hasConstraintForStat(stat, constraints)) {
      sensitive[i] = true;
      continue;
    }
    const idx = subIndices[i];
    if (idx < 0) continue;
    const saved = probe[idx];
    const minVal = baseDists[i][0].value;
    const maxVal = baseDists[i][baseDists[i].length - 1].value + 5 * substatTiers[stat][3];
    const midVal = 0.5 * (minVal + maxVal);

    probe[idx] = fixedBaseStats[idx] + minVal;
    const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + midVal;
    const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + maxVal;
    const rMax = combo.evaluateStats(probe, constraints);
    probe[idx] = saved;

    const changed =
      rMin.pass !== rMax.pass
      || rMin.pass !== rMid.pass
      || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON
      || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;
    sensitive[i] = changed;
  }
  return sensitive;
}

export interface DamageOutcomeSummary {
  expectedDamage: number;
  expectedGain: number;
  expectedGainRatio: number;
  improveProbability: number;
  reachTargetProbability: number;
  probGainAtLeast2Pct: number;
  probGainAtLeast5Pct: number;
  quantiles: QuantileSummary;
  gainHistogram: DistributionBin[];
}

/** Aggregate weighted candidate damage outcomes against `baseDamage` and optional `targetDamage`. */
export function summarizeDamageOutcomes(
  outcomes: readonly { candidateDamage: number; probability: number }[],
  baseDamage: number,
  histogramBins: number,
  targetDamage = baseDamage,
): DamageOutcomeSummary {
  let expectedDamage = 0;
  let expectedGain = 0;
  let improveProbability = 0;
  let reachTargetProbability = 0;
  let probGainAtLeast2Pct = 0;
  let probGainAtLeast5Pct = 0;
  let totalProb = 0;

  const effectiveOutcomes: WeightedValue[] = new Array(outcomes.length);
  const gainOutcomes: WeightedValue[] = new Array(outcomes.length);

  for (let i = 0; i < outcomes.length; i++) {
    const { candidateDamage, probability } = outcomes[i];
    totalProb += probability;
    const effectiveDamage = Math.max(baseDamage, candidateDamage);
    const gain = Math.max(0, candidateDamage - baseDamage);
    const gainRatio = baseDamage > 0 ? gain / baseDamage : 0;

    expectedDamage += effectiveDamage * probability;
    expectedGain += gain * probability;
    if (candidateDamage > baseDamage + IMPROVE_EPSILON) {
      improveProbability += probability;
    }
    if (candidateDamage >= targetDamage - IMPROVE_EPSILON && (candidateDamage > 0 || targetDamage <= 0)) {
      reachTargetProbability += probability;
    }
    if (baseDamage > 0 ? gainRatio >= 0.02 - 1e-12 : gain > IMPROVE_EPSILON) {
      probGainAtLeast2Pct += probability;
    }
    if (baseDamage > 0 ? gainRatio >= 0.05 - 1e-12 : gain > IMPROVE_EPSILON) {
      probGainAtLeast5Pct += probability;
    }

    effectiveOutcomes[i] = { value: effectiveDamage, probability };
    gainOutcomes[i] = { value: gain, probability };
  }

  if (totalProb > 0) {
    expectedDamage /= totalProb;
    expectedGain /= totalProb;
    improveProbability /= totalProb;
    reachTargetProbability /= totalProb;
    probGainAtLeast2Pct /= totalProb;
    probGainAtLeast5Pct /= totalProb;
  }

  const expectedGainRatio = baseDamage > 0 ? expectedGain / baseDamage : 0;

  return {
    expectedDamage,
    expectedGain,
    expectedGainRatio,
    improveProbability,
    reachTargetProbability,
    probGainAtLeast2Pct,
    probGainAtLeast5Pct,
    quantiles: summarizeWeightedQuantiles(effectiveOutcomes),
    gainHistogram: buildWeightedHistogram(gainOutcomes, histogramBins),
  };
}

export function summarizePairOutcomes(
  selectedStats: readonly [SubstatStatKey, SubstatStatKey],
  outcomes: readonly { candidateDamage: number; probability: number }[],
  baseDamage: number,
  dustCost: number,
  histogramBins: number,
): DustPairOptionResult {
  const summary = summarizeDamageOutcomes(outcomes, baseDamage, histogramBins);
  const gainPerDust = dustCost > 0 ? summary.expectedGain / dustCost : 0;
  const gainRatioPerDust = dustCost > 0 ? summary.expectedGainRatio / dustCost : 0;

  return {
    selectedStats,
    expectedDamage: summary.expectedDamage,
    expectedGain: summary.expectedGain,
    expectedGainRatio: summary.expectedGainRatio,
    gainPerDust,
    gainRatioPerDust,
    improveProbability: summary.improveProbability,
    probGainAtLeast2Pct: summary.probGainAtLeast2Pct,
    probGainAtLeast5Pct: summary.probGainAtLeast5Pct,
    quantiles: summary.quantiles,
    gainHistogram: summary.gainHistogram,
  };
}

export function satisfiesSetConstraint(
  pieces: readonly { setId: string }[],
  constraint: OptimizerSetConstraint | undefined,
): boolean {
  if (!constraint || constraint.mode === 'any') return true;
  const counts = countSets(pieces);
  if (constraint.mode === 'set4') {
    return (counts[constraint.setId] ?? 0) >= 4;
  }
  if (constraint.mode === 'set2') {
    return (counts[constraint.setId] ?? 0) >= 2;
  }
  for (let i = 0; i < constraint.pairs.length; i++) {
    const [setA, setB] = constraint.pairs[i];
    if (setA === setB) {
      if ((counts[setA] ?? 0) >= 4) return true;
    } else if ((counts[setA] ?? 0) >= 2 && (counts[setB] ?? 0) >= 2) {
      return true;
    }
  }
  return false;
}

/** Detect which substats have non-zero damage or constraint sensitivity over `0..maxRolls` rolls. */
export function detectStatSensitivityList(
  combo: SetComboEvaluator,
  probeBaseStats: Float64Array,
  stats: readonly SubstatStatKey[],
  statIndexMap: ReadonlyMap<StatKey, number>,
  substatTiers: FiveStarSubstatTierTable,
  constraints: OptimizerStatConstraints | undefined,
  maxRolls: number,
): boolean[] {
  const probe = new Float64Array(probeBaseStats);
  return stats.map(stat => {
    if (hasConstraintForStat(stat, constraints)) return true;
    const idx = statIndexMap.get(stat);
    if (idx === undefined) return false;
    const saved = probe[idx];
    const maxVal = maxRolls * substatTiers[stat][3];
    const midVal = 0.5 * maxVal;

    probe[idx] = saved;
    const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + midVal;
    const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + maxVal;
    const rMax = combo.evaluateStats(probe, constraints);

    let changed =
      rMin.pass !== rMax.pass
      || rMin.pass !== rMid.pass
      || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON
      || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;

    if (!changed && constraints && !rMin.pass && !rMid.pass && !rMax.pass) {
      probe[idx] = saved;
      const uMin = combo.evaluateStats(probe);
      probe[idx] = saved + midVal;
      const uMid = combo.evaluateStats(probe);
      probe[idx] = saved + maxVal;
      const uMax = combo.evaluateStats(probe);
      changed =
        Math.abs(uMax.score - uMin.score) > SENSITIVITY_EPSILON
        || Math.abs(uMid.score - uMin.score) > SENSITIVITY_EPSILON;
    }

    probe[idx] = saved;
    return changed;
  });
}

/** Build exact (or mean-collapsed when insensitive) total roll value distribution with optional initial offset. */
export function buildRollValueDistribution(
  stat: SubstatStatKey,
  rolls: number,
  sensitive: boolean,
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number],
  offset = 0,
): WeightedValue[] {
  if (rolls <= 0) {
    return [{ value: offset, probability: 1 }];
  }
  if (!sensitive) {
    const avg = averageSubstatRollValue(substatTiers[stat], tierWeights);
    return [{ value: offset + rolls * avg, probability: 1 }];
  }
  const dist = convolveTierRolls(substatTiers[stat], rolls, tierWeights);
  if (offset === 0) return dist;
  return dist.map(item => ({ value: offset + item.value, probability: item.probability }));
}

export interface WeightedSubstatPair {
  pair: readonly [SubstatStatKey, SubstatStatKey];
  probability: number;
}

/** Enumerate all unordered substat pairs `{s2, s3}` with exact without-replacement probability. */
export function enumerateSubstatPairs(
  pool: readonly { stat: SubstatStatKey; weight: number }[],
): WeightedSubstatPair[] {
  let totalWeight = 0;
  for (let i = 0; i < pool.length; i++) totalWeight += pool[i].weight;
  if (!(totalWeight > 0) || pool.length < 2) return [];

  const pairs: WeightedSubstatPair[] = [];
  let probSum = 0;
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i];
    for (let j = i + 1; j < pool.length; j++) {
      const b = pool[j];
      const p =
        (a.weight / totalWeight) * (b.weight / (totalWeight - a.weight))
        + (b.weight / totalWeight) * (a.weight / (totalWeight - b.weight));
      pairs.push({ pair: [a.stat, b.stat], probability: p });
      probSum += p;
    }
  }
  if (probSum > 0 && Math.abs(probSum - 1) > 1e-12) {
    for (let i = 0; i < pairs.length; i++) {
      pairs[i].probability /= probSum;
    }
  }
  return pairs;
}

export interface ElixirEvalGroup {
  extraStats: readonly [SubstatStatKey | null, SubstatStatKey | null];
  probability: number;
}

/**
 * Group unordered `{s2, s3}` pairs by sensitivity so all zero-sensitivity pairs share a single
 * exact evaluation and all `(sensitive, zero)` pairs merge across the zero-sensitivity pool.
 */
export function buildElixirEvalGroups(
  pairs: readonly WeightedSubstatPair[],
  sensitiveSet: ReadonlySet<SubstatStatKey>,
): ElixirEvalGroup[] {
  let zzProb = 0;
  const szProb = new Map<SubstatStatKey, number>();
  const groups: ElixirEvalGroup[] = [];

  for (let i = 0; i < pairs.length; i++) {
    const { pair, probability } = pairs[i];
    if (!(probability > 0)) continue;
    const s2 = pair[0];
    const s3 = pair[1];
    const sens2 = sensitiveSet.has(s2);
    const sens3 = sensitiveSet.has(s3);

    if (!sens2 && !sens3) {
      zzProb += probability;
    } else if (sens2 && !sens3) {
      szProb.set(s2, (szProb.get(s2) ?? 0) + probability);
    } else if (!sens2 && sens3) {
      szProb.set(s3, (szProb.get(s3) ?? 0) + probability);
    } else {
      groups.push({ extraStats: [s2, s3], probability });
    }
  }

  if (zzProb > 0) {
    groups.push({ extraStats: [null, null], probability: zzProb });
  }
  for (const [stat, probability] of szProb.entries()) {
    if (probability > 0) {
      groups.push({ extraStats: [stat, null], probability });
    }
  }
  return groups;
}

export interface CollapsedAllocationOutcome {
  counts: readonly [number, number, number, number];
  probability: number;
  maxSourceProbability: number;
}

/** Collapse sequential-guarantee allocations over zero-sensitivity substat indices with zero accuracy loss. */
export function collapseAllocationsByMask(
  allocations: readonly UpgradeAllocationOutcome[],
  activeMask: readonly [boolean, boolean, boolean, boolean],
): CollapsedAllocationOutcome[] {
  const merged = new Map<number, { counts: [number, number, number, number]; probability: number; maxSourceProbability: number }>();
  for (let i = 0; i < allocations.length; i++) {
    const alloc = allocations[i];
    const c0 = activeMask[0] ? alloc.counts[0] : 0;
    const c1 = activeMask[1] ? alloc.counts[1] : 0;
    const c2 = activeMask[2] ? alloc.counts[2] : 0;
    const c3 = activeMask[3] ? alloc.counts[3] : 0;
    const key = (c0 << 9) | (c1 << 6) | (c2 << 3) | c3;
    const existing = merged.get(key);
    if (existing) {
      existing.probability += alloc.probability;
      if (alloc.probability > existing.maxSourceProbability) {
        existing.maxSourceProbability = alloc.probability;
      }
    } else {
      merged.set(key, {
        counts: [c0, c1, c2, c3],
        probability: alloc.probability,
        maxSourceProbability: alloc.probability,
      });
    }
  }
  return [...merged.values()];
}

export interface UpgradeDpNode {
  counts: readonly [number, number, number, number];
  probability: number;
  children: [number, number, number, number];
}

/** Build the exact multinomial transition DAG for `steps` uniform 4-way upgrade rolls. */
export function buildUpgradeDpLayers(steps: number): UpgradeDpNode[][] {
  const layers: UpgradeDpNode[][] = [
    [{ counts: [0, 0, 0, 0], probability: 1, children: [-1, -1, -1, -1] }],
  ];
  for (let step = 0; step < steps; step++) {
    const prev = layers[step];
    const next: UpgradeDpNode[] = [];
    const indexByKey = new Map<number, number>();
    for (let pIdx = 0; pIdx < prev.length; pIdx++) {
      const parent = prev[pIdx];
      const stepProb = parent.probability * 0.25;
      for (let dim = 0; dim < 4; dim++) {
        const nextCounts: [number, number, number, number] = [
          parent.counts[0],
          parent.counts[1],
          parent.counts[2],
          parent.counts[3],
        ];
        nextCounts[dim] += 1;
        const key =
          (nextCounts[0] << 9)
          | (nextCounts[1] << 6)
          | (nextCounts[2] << 3)
          | nextCounts[3];
        let childIdx = indexByKey.get(key);
        if (childIdx === undefined) {
          childIdx = next.length;
          indexByKey.set(key, childIdx);
          next.push({
            counts: nextCounts,
            probability: stepProb,
            children: [-1, -1, -1, -1],
          });
        } else {
          next[childIdx].probability += stepProb;
        }
        parent.children[dim] = childIdx;
      }
    }
    layers.push(next);
  }
  return layers;
}

/** Rank 4 substats by 1-roll marginal impact so distribution compression preserves top contributors. */
export function pickTopTwoStatIndices(
  combo: SetComboEvaluator,
  probeBaseStats: Float64Array,
  subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey],
  subIndices: readonly [number, number, number, number],
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number],
  constraints: OptimizerStatConstraints | undefined,
): readonly [number, number] {
  const probe = new Float64Array(probeBaseStats);
  const baseEval = combo.evaluateStats(probe, constraints);
  const useUnconstrained = Boolean(constraints && !baseEval.pass);
  const baseScore = useUnconstrained ? combo.evaluateStats(probe).score : baseEval.score;

  const impacts = [0, 1, 2, 3].map(i => {
    const idx = subIndices[i];
    if (idx < 0) return { i, delta: 0 };
    const saved = probe[idx];
    probe[idx] = saved + averageSubstatRollValue(substatTiers[subs[i]], tierWeights);
    const res = useUnconstrained ? combo.evaluateStats(probe) : combo.evaluateStats(probe, constraints);
    probe[idx] = saved;
    const score = res.pass ? res.score : 0;
    return { i, delta: Math.abs(score - baseScore) };
  });
  impacts.sort((a, b) => b.delta - a.delta || a.i - b.i);
  return [impacts[0].i, impacts[1].i];
}

export interface UpgradeBranchDpResult {
  branchProbability: number;
  beatProbsByLayer: Float64Array[];
  expectedGainsByLayer: Float64Array[];
}

export interface EvaluateUpgradeBranchParams {
  layers: readonly (readonly UpgradeDpNode[])[];
  branchProbability: number;
  combo: SetComboEvaluator;
  baseFixedWithoutSubs: Float64Array;
  subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey];
  subIndices: readonly [number, number, number, number];
  initialVals: readonly [number, number, number, number];
  fourthInitialRoll: 0 | 1;
  sensitive: readonly [boolean, boolean, boolean, boolean];
  preferredIndices: readonly [number, number];
  substatTiers: FiveStarSubstatTierTable;
  tierWeights: readonly [number, number, number, number];
  baseDamage: number;
  constraints: OptimizerStatConstraints | undefined;
  scratchStats: Float64Array;
  finalOutcomes: { candidateDamage: number; probability: number }[];
}

/**
 * Evaluate all final +20 states of one 4-substat upgrade branch and run exact backward induction
 * to obtain exact conditional `beatBaselineProb` and `expectedGain` at every intermediate milestone.
 */
export function evaluateUpgradeDpBranch(params: EvaluateUpgradeBranchParams): UpgradeBranchDpResult {
  const {
    layers,
    branchProbability,
    combo,
    baseFixedWithoutSubs,
    subs,
    subIndices,
    initialVals,
    fourthInitialRoll,
    sensitive,
    preferredIndices,
    substatTiers,
    tierWeights,
    baseDamage,
    scratchStats,
    finalOutcomes,
  } = params;
  const maxStep = layers.length - 1;
  const distByStatAndCount: (readonly WeightedValue[])[][] = [0, 1, 2, 3].map(dim => {
    const list: (readonly WeightedValue[])[] = [];
    const extra = dim === 3 ? fourthInitialRoll : 0;
    for (let c = 0; c <= maxStep; c++) {
      list.push(
        buildRollValueDistribution(
          subs[dim],
          c + extra,
          sensitive[dim],
          substatTiers,
          tierWeights,
          initialVals[dim],
        ),
      );
    }
    return list;
  });

  const beatProbsByLayer = layers.map(layer => new Float64Array(layer.length));
  const expectedGainsByLayer = layers.map(layer => new Float64Array(layer.length));

  const lastLayer = layers[maxStep];
  const lastBeat = beatProbsByLayer[maxStep];
  const lastGain = expectedGainsByLayer[maxStep];

  for (let sIdx = 0; sIdx < lastLayer.length; sIdx++) {
    const node = lastLayer[sIdx];
    const rawDists: readonly (readonly WeightedValue[])[] = [
      distByStatAndCount[0][node.counts[0]],
      distByStatAndCount[1][node.counts[1]],
      distByStatAndCount[2][node.counts[2]],
      distByStatAndCount[3][node.counts[3]],
    ];
    const limits = chooseBucketLimits(rawDists, preferredIndices, EXACT_UPGRADE_OUTCOME_STATES);
    const d0 = compressDistribution(rawDists[0], limits[0]);
    const d1 = compressDistribution(rawDists[1], limits[1]);
    const d2 = compressDistribution(rawDists[2], limits[2]);
    const d3 = compressDistribution(rawDists[3], limits[3]);

    const baseWeight = branchProbability * node.probability;
    let stateBeatProb = 0;
    let stateGain = 0;

    for (let i0 = 0; i0 < d0.length; i0++) {
      const p0 = d0[i0].probability;
      for (let i1 = 0; i1 < d1.length; i1++) {
        const p01 = p0 * d1[i1].probability;
        for (let i2 = 0; i2 < d2.length; i2++) {
          const p012 = p01 * d2[i2].probability;
          for (let i3 = 0; i3 < d3.length; i3++) {
            const p = p012 * d3[i3].probability;
            if (!(p > 0)) continue;

            scratchStats.set(baseFixedWithoutSubs);
            if (subIndices[0] >= 0) scratchStats[subIndices[0]] += d0[i0].value;
            if (subIndices[1] >= 0) scratchStats[subIndices[1]] += d1[i1].value;
            if (subIndices[2] >= 0) scratchStats[subIndices[2]] += d2[i2].value;
            if (subIndices[3] >= 0) scratchStats[subIndices[3]] += d3[i3].value;

            const candidateDamage = evaluateComboStats(combo, scratchStats, params.constraints);
            const gain = Math.max(0, candidateDamage - baseDamage);
            if (candidateDamage > baseDamage + IMPROVE_EPSILON) {
              stateBeatProb += p;
            }
            stateGain += p * gain;
            finalOutcomes.push({ candidateDamage, probability: baseWeight * p });
          }
        }
      }
    }

    lastBeat[sIdx] = stateBeatProb;
    lastGain[sIdx] = stateGain;
  }

  for (let k = maxStep - 1; k >= 0; k--) {
    const layer = layers[k];
    const curBeat = beatProbsByLayer[k];
    const curGain = expectedGainsByLayer[k];
    const nextBeat = beatProbsByLayer[k + 1];
    const nextGain = expectedGainsByLayer[k + 1];
    for (let sIdx = 0; sIdx < layer.length; sIdx++) {
      const [c0, c1, c2, c3] = layer[sIdx].children;
      curBeat[sIdx] = 0.25 * (nextBeat[c0] + nextBeat[c1] + nextBeat[c2] + nextBeat[c3]);
      curGain[sIdx] = 0.25 * (nextGain[c0] + nextGain[c1] + nextGain[c2] + nextGain[c3]);
    }
  }

  return { branchProbability, beatProbsByLayer, expectedGainsByLayer };
}

/** Build stop-loss checkpoint advice from exact backward-induction DP layer probabilities. */
export function summarizeDpCheckpoints(
  level: number,
  checkpointTargets: readonly (4 | 8 | 12 | 16 | 20)[],
  probability: ArtifactProbabilityTable,
  layers: readonly (readonly UpgradeDpNode[])[],
  branchResults: readonly UpgradeBranchDpResult[],
  fourthInitialRoll: 0 | 1,
  overallExpectedGain: number,
  overallBeatProb: number,
): UpgradeCheckpointAdvice[] {
  return checkpointTargets.map((targetLevel, cpIdx) => {
    const prevLevel = cpIdx === 0 ? level : checkpointTargets[cpIdx - 1];
    const additionalExpCost = enhancementExpBetween(prevLevel, targetLevel, probability);
    if (targetLevel === 20) {
      return {
        targetLevel,
        additionalExpCost,
        expectedGainIfContinue: overallExpectedGain,
        beatBaselineProbability: overallBeatProb,
      };
    }

    const layerIdx = fourthInitialRoll === 0 ? cpIdx + 1 : cpIdx;
    const layer = layers[layerIdx];
    let viableMass = 0;
    let viableBeatSum = 0;
    let viableGainSum = 0;

    for (let b = 0; b < branchResults.length; b++) {
      const branch = branchResults[b];
      const beatArr = branch.beatProbsByLayer[layerIdx];
      const gainArr = branch.expectedGainsByLayer[layerIdx];
      for (let sIdx = 0; sIdx < layer.length; sIdx++) {
        const bp = beatArr[sIdx];
        if (bp > 1e-9) {
          const stateProb = branch.branchProbability * layer[sIdx].probability;
          viableMass += stateProb;
          viableBeatSum += stateProb * bp;
          viableGainSum += stateProb * gainArr[sIdx];
        }
      }
    }

    return {
      targetLevel,
      additionalExpCost,
      expectedGainIfContinue: viableMass > 0 ? viableGainSum / viableMass : 0,
      beatBaselineProbability: viableBeatSum,
    };
  });
}
