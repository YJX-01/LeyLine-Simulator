import {
  substatStatKeys,
  type ArtifactProbabilityTable,
  type ArtifactRollTiers,
  type FiveStarSubstatTierTable,
  type FiveStarSubstatTierTuple,
  type StatKey,
  type SubstatStatKey,
} from '@leyline/schema';
import type {
  ArtifactSlot,
  DistributionBin,
  EnhanceStrategyConfig,
  EnhanceStrategyPreset,
  ProjectionArtifactInput,
  QuantileSummary,
  SeededRng,
  SubstatBaseRollInfo,
  UpgradeAllocationOutcome,
  WeightedValue,
} from './types';

const TIER_UNITS = [7, 8, 9, 10] as const;
const DEFAULT_TIER_WEIGHTS: readonly [number, number, number, number] = [0.25, 0.25, 0.25, 0.25];
const GUARANTEE_DP_CACHE = new Map<string, readonly UpgradeAllocationOutcome[]>();

/** Create a deterministic Mulberry32 PRNG seeded with a 32-bit integer. */
export function createSeededRng(seed = 20260418): SeededRng {
  let state = seed >>> 0;
  function next(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function nextInt(maxExclusive: number): number {
    if (!(maxExclusive > 0)) return 0;
    return Math.min(maxExclusive - 1, Math.floor(next() * maxExclusive));
  }
  return { next, nextInt };
}

/**
 * Exact joint probability distribution over upgrade counts `[c0, c1, c2, c3]` across 4 substats
 * under Genshin's sequential guarantee rule (indices `0..selectedCount-1` are the chosen substats).
 */
export function computeSequentialGuaranteeDistribution(
  totalUpgradeRolls: number,
  guaranteeCount: number,
  selectedCount = 2,
): readonly UpgradeAllocationOutcome[] {
  const rolls = Math.max(0, Math.floor(totalUpgradeRolls));
  const selected = Math.max(1, Math.min(4, Math.floor(selectedCount)));
  const guarantee = Math.max(0, Math.min(rolls, Math.floor(guaranteeCount)));
  const cacheKey = `${rolls}:${guarantee}:${selected}`;
  const cached = GUARANTEE_DP_CACHE.get(cacheKey);
  if (cached) return cached;

  let current = new Map<string, { counts: [number, number, number, number]; prob: number }>();
  current.set('0,0,0,0', { counts: [0, 0, 0, 0], prob: 1 });

  for (let step = 0; step < rolls; step++) {
    const remaining = rolls - step;
    const nextMap = new Map<string, { counts: [number, number, number, number]; prob: number }>();
    for (const entry of current.values()) {
      let guaranteedHits = 0;
      for (let i = 0; i < selected; i++) guaranteedHits += entry.counts[i];
      const needed = Math.max(0, guarantee - guaranteedHits);
      const forced = needed > 0 && remaining <= needed;
      const branchCount = forced ? selected : 4;
      const stepProb = entry.prob / branchCount;
      for (let idx = 0; idx < branchCount; idx++) {
        const nextCounts: [number, number, number, number] = [
          entry.counts[0],
          entry.counts[1],
          entry.counts[2],
          entry.counts[3],
        ];
        nextCounts[idx] += 1;
        const key = `${nextCounts[0]},${nextCounts[1]},${nextCounts[2]},${nextCounts[3]}`;
        const existing = nextMap.get(key);
        if (existing) existing.prob += stepProb;
        else nextMap.set(key, { counts: nextCounts, prob: stepProb });
      }
    }
    current = nextMap;
  }

  const outcomes: UpgradeAllocationOutcome[] = [...current.values()]
    .map(entry => ({
      counts: [entry.counts[0], entry.counts[1], entry.counts[2], entry.counts[3]] as const,
      probability: entry.prob,
    }))
    .sort((a, b) => b.probability - a.probability);

  GUARANTEE_DP_CACHE.set(cacheKey, outcomes);
  return outcomes;
}

/** Exact discrete value distribution for `rolls` independent 4-tier substat rolls. */
export function convolveTierRolls(
  tiers: FiveStarSubstatTierTuple,
  rolls: number,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): WeightedValue[] {
  const count = Math.max(0, Math.floor(rolls));
  if (count === 0) return [{ value: 0, probability: 1 }];

  const weightSum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  const probs: readonly [number, number, number, number] = [
    tierWeights[0] / weightSum,
    tierWeights[1] / weightSum,
    tierWeights[2] / weightSum,
    tierWeights[3] / weightSum,
  ];

  // Track exact tier-unit sums (7..10) so identical roll totals merge cleanly.
  let states = new Map<number, { valueSum: number; prob: number }>();
  states.set(0, { valueSum: 0, prob: 1 });

  for (let r = 0; r < count; r++) {
    const next = new Map<number, { valueSum: number; prob: number }>();
    for (const [units, entry] of states.entries()) {
      for (let t = 0; t < 4; t++) {
        const nextUnits = units + TIER_UNITS[t];
        const nextProb = entry.prob * probs[t];
        const nextVal = entry.valueSum / entry.prob + tiers[t];
        const existing = next.get(nextUnits);
        if (existing) {
          existing.valueSum += nextVal * nextProb;
          existing.prob += nextProb;
        } else {
          next.set(nextUnits, { valueSum: nextVal * nextProb, prob: nextProb });
        }
      }
    }
    states = next;
  }

  return [...states.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, entry]) => ({
      value: entry.valueSum / entry.prob,
      probability: entry.prob,
    }));
}

/** Expected value of a single 4-tier substat roll. */
export function averageSubstatRollValue(
  tiers: FiveStarSubstatTierTuple,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): number {
  const sum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  return (
    tiers[0] * tierWeights[0]
    + tiers[1] * tierWeights[1]
    + tiers[2] * tierWeights[2]
    + tiers[3] * tierWeights[3]
  ) / sum;
}

/**
 * Conditional base-roll distribution for a single substat under 口径 1:
 * - Explicit `baseRollDistribution` is normalized and returned verbatim.
 * - Un-upgraded substats (`rolls === 1` or single-tier sum) lock to their exact observed value.
 * - Upgraded substats with known `tiers` use exchangeability (`tiers[t] / totalRolls`).
 * - Fallback locks if observed value fits 1 roll, otherwise uses standard uniform 4-tier distribution.
 */
export function resolveConditionalBaseRollDistribution(
  sub: SubstatBaseRollInfo,
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): WeightedValue[] {
  if (sub.baseRollDistribution && sub.baseRollDistribution.length > 0) {
    const total = sub.baseRollDistribution.reduce((acc, item) => acc + Math.max(0, item.probability), 0);
    if (total > 0) {
      return sub.baseRollDistribution
        .filter(item => item.probability > 0)
        .map(item => ({ value: item.value, probability: item.probability / total }));
    }
  }

  const tiers = substatTiers[sub.stat];
  if (sub.rolls === 1) {
    return [{ value: sub.observedValue, probability: 1 }];
  }

  if (sub.tiers) {
    const total = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
    if (total === 1) {
      return [{ value: sub.observedValue, probability: 1 }];
    }
    if (total >= 2) {
      const result: WeightedValue[] = [];
      for (let i = 0; i < 4; i++) {
        if (sub.tiers[i] > 0) {
          result.push({ value: tiers[i], probability: sub.tiers[i] / total });
        }
      }
      if (result.length > 0) return result;
    }
  }

  // If observed value fits within a single 5-star roll, it was never upgraded.
  if (sub.observedValue > 0 && sub.observedValue <= tiers[3] * 1.03) {
    return [{ value: sub.observedValue, probability: 1 }];
  }

  const weightSum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  return [
    { value: tiers[0], probability: tierWeights[0] / weightSum },
    { value: tiers[1], probability: tierWeights[1] / weightSum },
    { value: tiers[2], probability: tierWeights[2] / weightSum },
    { value: tiers[3], probability: tierWeights[3] / weightSum },
  ];
}

/** Infer probability that an artifact started with 4 initial substat lines (`0..1`). */
export function inferInitialFourLineProbability(
  piece: ProjectionArtifactInput,
  probability: ArtifactProbabilityTable,
): number {
  if (piece.initialFourLineProbability != null && Number.isFinite(piece.initialFourLineProbability)) {
    return Math.max(0, Math.min(1, piece.initialFourLineProbability));
  }
  if (piece.level < 4) {
    return piece.substats.length >= 4 ? 1 : 0;
  }
  const upgradeMilestones = Math.floor(Math.max(0, Math.min(20, piece.level)) / 4);
  const allHaveRolls = piece.substats.length === 4 && piece.substats.every(s => {
    if (s.rolls != null && s.rolls >= 1) return true;
    if (s.tiers) return (s.tiers[0] + s.tiers[1] + s.tiers[2] + s.tiers[3]) >= 1;
    return false;
  });
  if (allHaveRolls) {
    const totalRolls = piece.substats.reduce((acc, s) => {
      if (s.rolls != null && s.rolls >= 1) return acc + s.rolls;
      const t = s.tiers!;
      return acc + t[0] + t[1] + t[2] + t[3];
    }, 0);
    const initialLines = totalRolls - upgradeMilestones;
    if (initialLines >= 4) return 1;
    if (initialLines <= 3) return 0;
  }
  return probability.initialFourLineProbability.domain;
}

/** Pick one key from a positive weight map using a seeded RNG. */
export function pickWeightedKey<K extends string>(
  weights: Readonly<Partial<Record<K, number>>>,
  rng: SeededRng,
): K {
  let total = 0;
  const entries: [K, number][] = [];
  for (const [key, w] of Object.entries(weights) as [K, number | undefined][]) {
    if (w != null && w > 0) {
      total += w;
      entries.push([key, w]);
    }
  }
  if (entries.length === 0) throw new Error('Weighted selection received empty weight map.');
  let target = rng.next() * total;
  for (let i = 0; i < entries.length - 1; i++) {
    target -= entries[i][1];
    if (target <= 0) return entries[i][0];
  }
  return entries[entries.length - 1][0];
}

/** Sample a 5-star main stat for a given slot. */
export function sampleMainStat(
  slot: ArtifactSlot,
  probability: ArtifactProbabilityTable,
  rng: SeededRng,
): StatKey {
  return pickWeightedKey(probability.mainStatWeights[slot], rng);
}

/** Sample `count` distinct substats without replacement, excluding `mainStat` and `excluded`. */
export function sampleDistinctSubstats(
  count: number,
  mainStat: StatKey,
  excluded: readonly SubstatStatKey[],
  probability: ArtifactProbabilityTable,
  rng: SeededRng,
): SubstatStatKey[] {
  const used = new Set<string>([mainStat, ...excluded]);
  const pool: { stat: SubstatStatKey; weight: number }[] = [];
  for (const stat of substatStatKeys) {
    if (!used.has(stat)) {
      const weight = probability.substatWeights[stat];
      if (weight > 0) pool.push({ stat, weight });
    }
  }
  const picked: SubstatStatKey[] = [];
  const targetCount = Math.min(count, pool.length);
  for (let i = 0; i < targetCount; i++) {
    let total = 0;
    for (const item of pool) total += item.weight;
    let r = rng.next() * total;
    let chosenIdx = pool.length - 1;
    for (let j = 0; j < pool.length; j++) {
      r -= pool[j].weight;
      if (r <= 0) {
        chosenIdx = j;
        break;
      }
    }
    picked.push(pool[chosenIdx].stat);
    pool.splice(chosenIdx, 1);
  }
  return picked;
}

/** Sample one tier index `0..3` and exact roll value for a substat. */
export function sampleSubstatTierRoll(
  stat: SubstatStatKey,
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number],
  rng: SeededRng,
): { tierIndex: 0 | 1 | 2 | 3; value: number } {
  const total = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  let r = rng.next() * total;
  let tierIndex: 0 | 1 | 2 | 3 = 3;
  for (let i = 0; i < 3; i++) {
    r -= tierWeights[i];
    if (r <= 0) {
      tierIndex = i as 0 | 1 | 2 | 3;
      break;
    }
  }
  return { tierIndex, value: substatTiers[stat][tierIndex] };
}

/** Compute cumulative 5-star enhancement EXP required to level from `fromLevel` to `toLevel`. */
export function enhancementExpBetween(
  fromLevel: number,
  toLevel: number,
  probability: ArtifactProbabilityTable,
): number {
  const cp = probability.enhancementExp.fiveStarCheckpoints;
  const expAt = (lvl: number): number => {
    const clamped = Math.max(0, Math.min(20, lvl));
    if (clamped <= 0) return 0;
    if (clamped <= 4) return (cp['4'] * clamped) / 4;
    if (clamped <= 8) return cp['4'] + ((cp['8'] - cp['4']) * (clamped - 4)) / 4;
    if (clamped <= 12) return cp['8'] + ((cp['12'] - cp['8']) * (clamped - 8)) / 4;
    if (clamped <= 16) return cp['12'] + ((cp['16'] - cp['12']) * (clamped - 12)) / 4;
    return cp['16'] + ((cp['20'] - cp['16']) * (clamped - 16)) / 4;
  };
  const rawDelta = Math.max(0, expAt(toLevel) - expAt(fromLevel));
  return rawDelta / probability.enhancementExp.expectedExpMultiplier;
}

/** Build standard enhance strategy presets aligned with FORM strategy T. */
export function presetEnhanceStrategy(preset: EnhanceStrategyPreset): EnhanceStrategyConfig {
  if (preset === 'strict') {
    return {
      preset: 'strict',
      minUsefulInitialSubstats: 3,
      gambleThreeLineToPlus4: false,
      checkpointMinUsefulRolls: { '8': 3, '12': 4, '16': 5 },
    };
  }
  if (preset === 'relaxed') {
    return {
      preset: 'relaxed',
      minUsefulInitialSubstats: 1,
      gambleThreeLineToPlus4: true,
      checkpointMinUsefulRolls: { '8': 1, '12': 2, '16': 3 },
    };
  }
  return {
    preset: 'standard',
    minUsefulInitialSubstats: 2,
    gambleThreeLineToPlus4: true,
    checkpointMinUsefulRolls: { '8': 2, '12': 3, '16': 4 },
  };
}

/** Summarize an unweighted sample array into mean, stdDev, and standard quantiles. */
export function summarizeQuantiles(values: readonly number[]): QuantileSummary {
  if (values.length === 0) {
    return { mean: 0, stdDev: 0, min: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  const mean = sum / n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const diff = sorted[i] - mean;
    variance += diff * diff;
  }
  const q = (p: number): number => {
    const idx = p * (n - 1);
    const lo = Math.floor(idx);
    const hi = Math.min(n - 1, Math.ceil(idx));
    const frac = idx - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  };
  return {
    mean,
    stdDev: Math.sqrt(variance / n),
    min: sorted[0],
    p10: q(0.1),
    p25: q(0.25),
    p50: q(0.5),
    p75: q(0.75),
    p90: q(0.9),
    max: sorted[n - 1],
  };
}

/** Summarize a weighted discrete distribution into mean, stdDev, and exact quantiles. */
export function summarizeWeightedQuantiles(outcomes: readonly WeightedValue[]): QuantileSummary {
  const positive = outcomes.filter(o => o.probability > 0);
  if (positive.length === 0) {
    return { mean: 0, stdDev: 0, min: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0, max: 0 };
  }
  const sorted = [...positive].sort((a, b) => a.value - b.value);
  let totalProb = 0;
  let mean = 0;
  for (const item of sorted) {
    totalProb += item.probability;
    mean += item.value * item.probability;
  }
  mean /= totalProb;
  let variance = 0;
  for (const item of sorted) {
    const diff = item.value - mean;
    variance += diff * diff * (item.probability / totalProb);
  }
  const q = (p: number): number => {
    const target = p * totalProb;
    let cum = 0;
    for (const item of sorted) {
      cum += item.probability;
      if (cum >= target - 1e-12) return item.value;
    }
    return sorted[sorted.length - 1].value;
  };
  return {
    mean,
    stdDev: Math.sqrt(Math.max(0, variance)),
    min: sorted[0].value,
    p10: q(0.1),
    p25: q(0.25),
    p50: q(0.5),
    p75: q(0.75),
    p90: q(0.9),
    max: sorted[sorted.length - 1].value,
  };
}

/** Build a fixed-bin histogram from unweighted samples. */
export function buildHistogram(values: readonly number[], bins = 16): DistributionBin[] {
  if (values.length === 0) return [];
  const weighted = values.map(value => ({ value, probability: 1 / values.length }));
  return buildWeightedHistogram(weighted, bins);
}

/** Build a fixed-bin histogram from weighted outcomes. */
export function buildWeightedHistogram(outcomes: readonly WeightedValue[], bins = 16): DistributionBin[] {
  const positive = outcomes.filter(o => o.probability > 0);
  if (positive.length === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  let totalProb = 0;
  for (const item of positive) {
    if (item.value < min) min = item.value;
    if (item.value > max) max = item.value;
    totalProb += item.probability;
  }
  if (!(totalProb > 0)) return [];
  if (max - min <= 1e-12) {
    return [{ from: min, to: max, probability: 1 }];
  }
  const count = Math.max(1, Math.min(40, Math.floor(bins)));
  const width = (max - min) / count;
  const result: DistributionBin[] = Array.from({ length: count }, (_, i) => ({
    from: min + i * width,
    to: i === count - 1 ? max : min + (i + 1) * width,
    probability: 0,
  }));
  for (const item of positive) {
    const idx = Math.min(count - 1, Math.max(0, Math.floor((item.value - min) / width)));
    result[idx].probability += item.probability / totalProb;
  }
  return result;
}

/** Create empty `[0, 0, 0, 0]` mutable tier counter. */
export function emptyTierCounts(): [number, number, number, number] {
  return [0, 0, 0, 0];
}

/** Convert mutable tier counter tuple to `ArtifactRollTiers`. */
export function toRollTiers(counts: readonly [number, number, number, number]): ArtifactRollTiers {
  return [counts[0], counts[1], counts[2], counts[3]];
}
