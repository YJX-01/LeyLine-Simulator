import {
  substatStatKeys,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type Build,
  type FiveStarSubstatTierTable,
  type FiveStarSubstatTierTuple,
  type Project,
  type StatKey,
  type SubstatStatKey,
} from '@leyline/schema';
import type {
  FastArtifactPiece,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  PanelStats,
} from '../fast-evaluator';
import type {
  ArtifactSlot,
  DistributionBin,
  EnhanceStrategyConfig,
  EnhanceStrategyPreset,
  ProjectionActorSpec,
  ProjectionArtifactInput,
  QuantileSummary,
  SeededRng,
  SubstatBaseRollInfo,
  UpgradeAllocationOutcome,
  WeightedValue,
} from './types';

export const ARTIFACT_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;

export const PANEL_CONSTRAINT_SPECS: readonly {
  key: keyof OptimizerStatConstraints;
  panelKey: keyof PanelStats;
  substats: readonly SubstatStatKey[];
  mainStats: readonly StatKey[];
}[] = [
  { key: 'minHp', panelKey: 'hp', substats: ['hpPercent', 'hp'], mainStats: ['hp', 'hpPercent'] },
  { key: 'minAttack', panelKey: 'attack', substats: ['attackPercent', 'attack'], mainStats: ['attack', 'attackPercent'] },
  { key: 'minDefense', panelKey: 'defense', substats: ['defensePercent', 'defense'], mainStats: ['defense', 'defensePercent'] },
  { key: 'minElementalMastery', panelKey: 'elementalMastery', substats: ['elementalMastery'], mainStats: ['elementalMastery'] },
  { key: 'minEnergyRecharge', panelKey: 'energyRecharge', substats: ['energyRecharge'], mainStats: ['energyRecharge'] },
  { key: 'minCritRate', panelKey: 'critRate', substats: ['critRate'], mainStats: ['critRate'] },
  { key: 'minCritDamage', panelKey: 'critDamage', substats: ['critDamage'], mainStats: ['critDamage'] },
];

const TIER_UNITS = [7, 8, 9, 10] as const;
const DEFAULT_TIER_WEIGHTS: readonly [number, number, number, number] = [0.25, 0.25, 0.25, 0.25];
const GUARANTEE_DP_CACHE = new Map<string, readonly UpgradeAllocationOutcome[]>();
const TIER_ROLL_CACHE = new Map<string, readonly WeightedValue[]>();

export function slotToIndex(slot: ArtifactSlot): number {
  for (let i = 0; i < 5; i++) if (ARTIFACT_SLOTS[i] === slot) return i;
  return 0;
}

export const makeEmptySlotRecord = (): Record<ArtifactSlot, number> => ({ flower: 0, plume: 0, sands: 0, goblet: 0, circlet: 0 });

export function countSetIds(pieces: readonly { setId: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const id = pieces[i].setId;
    if (id && id !== 'none' && id !== '__other__' && id !== '__off__') counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

export function countActiveSets(pieces: readonly { setId: string }[]): Record<string, number> {
  const active: Record<string, number> = {};
  for (const [id, count] of Object.entries(countSetIds(pieces))) if (count >= 2) active[id] = count >= 4 ? 4 : 2;
  return active;
}

export function matchesSetConstraint(pieces: readonly { setId: string }[], constraint: OptimizerSetConstraint | undefined): boolean {
  if (!constraint || constraint.mode === 'any') return true;
  const counts = countSetIds(pieces);
  if (constraint.mode === 'set4') return (counts[constraint.setId] ?? 0) >= 4;
  if (constraint.mode === 'set2') return (counts[constraint.setId] ?? 0) >= 2;
  return constraint.pairs.some(([a, b]) => (a === b ? (counts[a] ?? 0) >= 4 : (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2));
}

export const hasAnyStatConstraint = (constraints: OptimizerStatConstraints | undefined): boolean =>
  Boolean(constraints && PANEL_CONSTRAINT_SPECS.some(spec => constraints[spec.key] !== undefined));

export function hasConstraintForStat(stat: SubstatStatKey, constraints: OptimizerStatConstraints | undefined): boolean {
  if (!constraints) return false;
  return PANEL_CONSTRAINT_SPECS.some(spec => constraints[spec.key] !== undefined && spec.substats.includes(stat));
}

export function accumulatePiecesStats(
  pieces: readonly FastArtifactPiece[],
  statIndexMap: ReadonlyMap<StatKey, number>,
  statCount: number,
): Float64Array {
  const totals = new Float64Array(statCount);
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    const mainIdx = statIndexMap.get(piece.mainStat);
    if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) totals[mainIdx] += piece.mainValue;
    for (let j = 0; j < piece.substats.length; j++) {
      const subIdx = statIndexMap.get(piece.substats[j].stat);
      if (subIdx !== undefined && Number.isFinite(piece.substats[j].value)) totals[subIdx] += piece.substats[j].value;
    }
  }
  return totals;
}

export function resolveActorName(project: Project, actor: ProjectionActorSpec): string {
  return actor.actorName ?? project.candidate.actors.find(item => item.id === actor.actorId)?.name ?? actor.actorId;
}

function toBuildArtifacts(pieces: readonly FastArtifactPiece[]): Build['artifacts'] {
  return pieces.map(p => ({
    id: p.id, slot: p.slot, setId: p.setId, rarity: 5, level: 20, mainStat: p.mainStat,
    substats: p.substats.map(s => ({ stat: s.stat, value: s.value })), inventory: null, sourceRefs: [],
  }));
}

/** Return a shallow-updated Project with each specified actor's equipped artifacts synced. */
export function syncProjectWithActors(
  project: Project,
  actors: readonly ProjectionActorSpec[],
  candidateSets: readonly ArtifactSetDefinition[],
  useEmptyArtifacts = false,
): Project {
  const actorMap = new Map(actors.map(a => [a.actorId, a]));
  const setById = new Map<string, ArtifactSetDefinition>(candidateSets.map(s => [s.id, s]));
  const nextActors = project.candidate.actors.map(actor => {
    const spec = actorMap.get(actor.id);
    if (!spec || !actor.build) return actor;
    const pieces = useEmptyArtifacts ? [] : spec.currentPieces;
    const localSets = new Map<string, ArtifactSetDefinition>(setById);
    for (const set of actor.build.sets) localSets.set(set.id, set);
    const needed = new Set<string>();
    for (const p of pieces) if (p.setId && p.setId !== 'none' && p.setId !== '__off__') needed.add(p.setId);
    const resolvedSets = [...needed].map(id => localSets.get(id)).filter((s): s is ArtifactSetDefinition => s !== undefined);
    return { ...actor, build: { ...actor.build, artifacts: toBuildArtifacts(pieces), sets: resolvedSets, theoreticalSetSlots: undefined } };
  });
  return { ...project, candidate: { ...project.candidate, actors: nextActors } };
}

/** Create a deterministic Mulberry32 PRNG seeded with a 32-bit integer. */
export function createSeededRng(seed = 20260418): SeededRng {
  let state = seed >>> 0;
  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { nextFloat, nextInt: (max: number) => (max > 0 ? Math.min(max - 1, Math.floor(nextFloat() * max)) : 0) };
}

/** Exact joint distribution over upgrade counts `[c0, c1, c2, c3]` under sequential guarantee. */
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

  let current = new Map<string, { counts: [number, number, number, number]; prob: number }>([['0,0,0,0', { counts: [0, 0, 0, 0], prob: 1 }]]);
  for (let step = 0; step < rolls; step++) {
    const remaining = rolls - step;
    const nextMap = new Map<string, { counts: [number, number, number, number]; prob: number }>();
    for (const entry of current.values()) {
      let hits = 0;
      for (let i = 0; i < selected; i++) hits += entry.counts[i];
      const branchCount = Math.max(0, guarantee - hits) > 0 && remaining <= Math.max(0, guarantee - hits) ? selected : 4;
      const stepProb = entry.prob / branchCount;
      for (let idx = 0; idx < branchCount; idx++) {
        const nc: [number, number, number, number] = [entry.counts[0], entry.counts[1], entry.counts[2], entry.counts[3]];
        nc[idx] += 1;
        const key = `${nc[0]},${nc[1]},${nc[2]},${nc[3]}`;
        const existing = nextMap.get(key);
        if (existing) existing.prob += stepProb; else nextMap.set(key, { counts: nc, prob: stepProb });
      }
    }
    current = nextMap;
  }
  const outcomes: UpgradeAllocationOutcome[] = [...current.values()]
    .map(e => ({ counts: [e.counts[0], e.counts[1], e.counts[2], e.counts[3]] as const, probability: e.prob }))
    .sort((a, b) => b.probability - a.probability);
  GUARANTEE_DP_CACHE.set(cacheKey, outcomes);
  return outcomes;
}

/** Exact discrete value distribution for `rolls` independent 4-tier substat rolls (memoized). */
export function convolveTierRolls(
  tiers: FiveStarSubstatTierTuple,
  rolls: number,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): readonly WeightedValue[] {
  const count = Math.max(0, Math.floor(rolls));
  if (count === 0) return [{ value: 0, probability: 1 }];
  const cacheKey = `${tiers[0]},${tiers[1]},${tiers[2]},${tiers[3]}:${count}:${tierWeights[0]},${tierWeights[1]},${tierWeights[2]},${tierWeights[3]}`;
  const cached = TIER_ROLL_CACHE.get(cacheKey);
  if (cached) return cached;

  const wSum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  const probs = [tierWeights[0] / wSum, tierWeights[1] / wSum, tierWeights[2] / wSum, tierWeights[3] / wSum];
  let states = new Map<number, { valueSum: number; prob: number }>([[0, { valueSum: 0, prob: 1 }]]);

  for (let r = 0; r < count; r++) {
    const next = new Map<number, { valueSum: number; prob: number }>();
    for (const [units, entry] of states.entries()) {
      const meanVal = entry.valueSum / entry.prob;
      for (let t = 0; t < 4; t++) {
        const nu = units + TIER_UNITS[t], np = entry.prob * probs[t], nv = meanVal + tiers[t];
        const ex = next.get(nu);
        if (ex) {
          ex.valueSum += nv * np;
          ex.prob += np;
        } else {
          next.set(nu, { valueSum: nv * np, prob: np });
        }
      }
    }
    states = next;
  }
  const result = [...states.entries()].sort(([a], [b]) => a - b).map(([, e]) => ({ value: e.valueSum / e.prob, probability: e.prob }));
  TIER_ROLL_CACHE.set(cacheKey, result);
  return result;
}

/** Convolve two discrete weighted distributions with fast-paths for single-point inputs. */
export function convolveWeightedValues(a: readonly WeightedValue[], b: readonly WeightedValue[], quantScale = 1e9): WeightedValue[] {
  if (a.length === 1) return b.map(item => ({ value: a[0].value + item.value, probability: a[0].probability * item.probability }));
  if (b.length === 1) return a.map(item => ({ value: item.value + b[0].value, probability: item.probability * b[0].probability }));
  const merged = new Map<number, { valueSum: number; prob: number }>();
  for (let i = 0; i < a.length; i++) {
    const pi = a[i].probability;
    if (!(pi > 0)) continue;
    for (let j = 0; j < b.length; j++) {
      const prob = pi * b[j].probability;
      if (!(prob > 0)) continue;
      const value = a[i].value + b[j].value, key = Math.round(value * quantScale);
      const ex = merged.get(key);
      if (ex) {
        ex.valueSum += value * prob;
        ex.prob += prob;
      } else {
        merged.set(key, { valueSum: value * prob, prob });
      }
    }
  }
  return [...merged.values()].map(e => ({ value: e.valueSum / e.prob, probability: e.prob })).sort((x, y) => x.value - y.value);
}

/** Compress a non-negative gain PMF to at most `maxBins` bins while preserving exact zero mass and mean. */
function compressGainPmf(dist: readonly WeightedValue[], maxBins: number): WeightedValue[] {
  if (dist.length <= maxBins) return [...dist];
  let zeroProb = 0;
  const positive: WeightedValue[] = [];
  for (const item of dist) if (item.value <= 1e-12) zeroProb += item.probability; else positive.push(item);
  if (positive.length === 0) return [{ value: 0, probability: 1 }];
  let minPos = Infinity, maxPos = -Infinity;
  for (const item of positive) {
    if (item.value < minPos) minPos = item.value;
    if (item.value > maxPos) maxPos = item.value;
  }
  if (maxPos - minPos <= 1e-12) return [...(zeroProb > 1e-12 ? [{ value: 0, probability: zeroProb }] : []), { value: minPos, probability: 1 - zeroProb }];

  const bins = Math.max(10, zeroProb > 1e-12 ? maxBins - 1 : maxBins), width = (maxPos - minPos) / bins;
  const bProb = new Float64Array(bins), bSum = new Float64Array(bins);
  for (const item of positive) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((item.value - minPos) / width)));
    bProb[idx] += item.probability;
    bSum[idx] += item.value * item.probability;
  }
  const out: WeightedValue[] = zeroProb > 1e-12 ? [{ value: 0, probability: zeroProb }] : [];
  for (let i = 0; i < bins; i++) if (bProb[i] > 1e-15) out.push({ value: bSum[i] / bProb[i], probability: bProb[i] });
  return out;
}

/** Convolve multiple independent gain PMFs with bounded state compression. */
export function convolveGainPmfs(pmfs: readonly (readonly WeightedValue[])[], maxStates = 256, compressedBins = 180): WeightedValue[] {
  if (pmfs.length === 0) return [{ value: 0, probability: 1 }];
  let acc: WeightedValue[] = [...pmfs[0]];
  for (let a = 1; a < pmfs.length; a++) {
    const next = convolveWeightedValues(acc, pmfs[a], 1e6);
    acc = next.length > maxStates ? compressGainPmf(next, compressedBins) : next;
  }
  return acc.length > 0 ? acc : [{ value: 0, probability: 1 }];
}

/** Expected value of a single 4-tier substat roll. */
export function averageSubstatRollValue(
  tiers: FiveStarSubstatTierTuple,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): number {
  const sum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  return (tiers[0] * tierWeights[0] + tiers[1] * tierWeights[1] + tiers[2] * tierWeights[2] + tiers[3] * tierWeights[3]) / sum;
}

/** Conditional base-roll distribution for a single substat under 口径 1 (conditional exact). */
export function resolveConditionalBaseRollDistribution(
  sub: SubstatBaseRollInfo,
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number] = DEFAULT_TIER_WEIGHTS,
): WeightedValue[] {
  if (sub.baseRollDistribution && sub.baseRollDistribution.length > 0) {
    const total = sub.baseRollDistribution.reduce((acc, item) => acc + Math.max(0, item.probability), 0);
    if (total > 0) return sub.baseRollDistribution.filter(i => i.probability > 0).map(i => ({ value: i.value, probability: i.probability / total }));
  }
  const tiers = substatTiers[sub.stat];
  if (sub.rolls === 1) return [{ value: sub.observedValue, probability: 1 }];
  if (sub.tiers) {
    const total = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
    if (total === 1) return [{ value: sub.observedValue, probability: 1 }];
    if (total >= 2) {
      const res: WeightedValue[] = [];
      for (let i = 0; i < 4; i++) if (sub.tiers[i] > 0) res.push({ value: tiers[i], probability: sub.tiers[i] / total });
      if (res.length > 0) return res;
    }
  }
  if (sub.observedValue > 0 && sub.observedValue <= tiers[3] * 1.03) return [{ value: sub.observedValue, probability: 1 }];
  const wSum = tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3];
  return [0, 1, 2, 3].map(i => ({ value: tiers[i], probability: tierWeights[i] / wSum }));
}

/** Infer probability that an artifact started with 4 initial substat lines (`0..1`). */
export function inferInitialFourLineProbability(piece: ProjectionArtifactInput, probability: ArtifactProbabilityTable): number {
  if (piece.initialFourLineProbability != null && Number.isFinite(piece.initialFourLineProbability)) {
    return Math.max(0, Math.min(1, piece.initialFourLineProbability));
  }
  if (piece.level < 4) return piece.substats.length >= 4 ? 1 : 0;
  const milestones = Math.floor(Math.max(0, Math.min(20, piece.level)) / 4);
  if (piece.substats.length === 4 && piece.substats.every(s => (s.rolls ?? 0) >= 1 || (s.tiers != null && s.tiers[0] + s.tiers[1] + s.tiers[2] + s.tiers[3] >= 1))) {
    const totalRolls = piece.substats.reduce((acc, s) => acc + ((s.rolls ?? 0) >= 1 ? s.rolls! : s.tiers![0] + s.tiers![1] + s.tiers![2] + s.tiers![3]), 0);
    if (totalRolls - milestones >= 4) return 1;
    if (totalRolls - milestones <= 3) return 0;
  }
  return probability.initialFourLineProbability.domain;
}

function pickWeightedKey<K extends string>(weights: Readonly<Partial<Record<K, number>>>, rng: SeededRng): K {
  let total = 0;
  const entries: [K, number][] = [];
  for (const [key, w] of Object.entries(weights) as [K, number | undefined][]) {
    if (w != null && w > 0) {
      total += w;
      entries.push([key, w]);
    }
  }
  if (entries.length === 0) throw new Error('Weighted selection received empty weight map.');
  let target = rng.nextFloat() * total;
  for (let i = 0; i < entries.length - 1; i++) {
    target -= entries[i][1];
    if (target <= 0) return entries[i][0];
  }
  return entries[entries.length - 1][0];
}

export const sampleMainStat = (slot: ArtifactSlot, probability: ArtifactProbabilityTable, rng: SeededRng): StatKey =>
  pickWeightedKey(probability.mainStatWeights[slot], rng);

export function sampleDistinctSubstats(
  count: number, mainStat: StatKey, excluded: readonly SubstatStatKey[], probability: ArtifactProbabilityTable, rng: SeededRng,
): SubstatStatKey[] {
  const used = new Set<string>([mainStat, ...excluded]);
  const pool = substatStatKeys.filter(s => !used.has(s) && probability.substatWeights[s] > 0).map(stat => ({ stat, weight: probability.substatWeights[stat] }));
  const picked: SubstatStatKey[] = [];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    let total = 0;
    for (const item of pool) total += item.weight;
    let r = rng.nextFloat() * total, chosenIdx = pool.length - 1;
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

export function sampleSubstatTierRoll(
  stat: SubstatStatKey, substatTiers: FiveStarSubstatTierTable, tierWeights: readonly [number, number, number, number], rng: SeededRng,
): { tierIndex: 0 | 1 | 2 | 3; value: number } {
  let r = rng.nextFloat() * (tierWeights[0] + tierWeights[1] + tierWeights[2] + tierWeights[3]);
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

export function enhancementExpBetween(fromLevel: number, toLevel: number, probability: ArtifactProbabilityTable): number {
  const cp = probability.enhancementExp.fiveStarCheckpoints;
  const expAt = (lvl: number): number => {
    const c = Math.max(0, Math.min(20, lvl));
    if (c <= 0) return 0;
    if (c <= 4) return (cp['4'] * c) / 4;
    if (c <= 8) return cp['4'] + ((cp['8'] - cp['4']) * (c - 4)) / 4;
    if (c <= 12) return cp['8'] + ((cp['12'] - cp['8']) * (c - 8)) / 4;
    if (c <= 16) return cp['12'] + ((cp['16'] - cp['12']) * (c - 12)) / 4;
    return cp['16'] + ((cp['20'] - cp['16']) * (c - 16)) / 4;
  };
  return Math.max(0, expAt(toLevel) - expAt(fromLevel)) / probability.enhancementExp.expectedExpMultiplier;
}

export function presetEnhanceStrategy(preset: EnhanceStrategyPreset): EnhanceStrategyConfig {
  if (preset === 'strict') return { preset: 'strict', minUsefulInitialSubstats: 3, gambleThreeLineToPlus4: false, checkpointMinUsefulRolls: { '8': 3, '12': 4, '16': 5 } };
  if (preset === 'relaxed') return { preset: 'relaxed', minUsefulInitialSubstats: 1, gambleThreeLineToPlus4: true, checkpointMinUsefulRolls: { '8': 1, '12': 2, '16': 3 } };
  return { preset: 'standard', minUsefulInitialSubstats: 2, gambleThreeLineToPlus4: true, checkpointMinUsefulRolls: { '8': 2, '12': 3, '16': 4 } };
}

export function summarizeQuantiles(values: readonly number[]): QuantileSummary {
  if (values.length === 0) return { mean: 0, stdDev: 0, min: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  let sum = 0, variance = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  const mean = sum / n;
  for (let i = 0; i < n; i++) variance += (sorted[i] - mean) ** 2;
  const q = (p: number): number => {
    const idx = p * (n - 1), lo = Math.floor(idx), hi = Math.min(n - 1, Math.ceil(idx));
    return sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo);
  };
  return { mean, stdDev: Math.sqrt(variance / n), min: sorted[0], p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), max: sorted[n - 1] };
}

export function summarizeWeightedQuantiles(outcomes: readonly WeightedValue[]): QuantileSummary {
  const positive = outcomes.filter(o => o.probability > 0);
  if (positive.length === 0) return { mean: 0, stdDev: 0, min: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0, max: 0 };
  const sorted = [...positive].sort((a, b) => a.value - b.value);
  let totalProb = 0, mean = 0, variance = 0;
  for (const item of sorted) {
    totalProb += item.probability;
    mean += item.value * item.probability;
  }
  mean /= totalProb;
  for (const item of sorted) variance += (item.value - mean) ** 2 * (item.probability / totalProb);
  const q = (p: number): number => {
    const target = p * totalProb;
    let cum = 0;
    for (const item of sorted) {
      cum += item.probability;
      if (cum >= target - 1e-12) return item.value;
    }
    return sorted[sorted.length - 1].value;
  };
  return { mean, stdDev: Math.sqrt(Math.max(0, variance)), min: sorted[0].value, p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9), max: sorted[sorted.length - 1].value };
}

export function buildHistogram(values: readonly number[], bins = 16): DistributionBin[] {
  if (values.length === 0) return [];
  const inv = 1 / values.length;
  return buildWeightedHistogram(values.map(value => ({ value, probability: inv })), bins);
}

export function buildWeightedHistogram(outcomes: readonly WeightedValue[], bins = 16): DistributionBin[] {
  const positive = outcomes.filter(o => o.probability > 0);
  if (positive.length === 0) return [];
  let min = Infinity, max = -Infinity, totalProb = 0;
  for (const item of positive) {
    if (item.value < min) min = item.value;
    if (item.value > max) max = item.value;
    totalProb += item.probability;
  }
  if (!(totalProb > 0)) return [];
  if (max - min <= 1e-12) return [{ from: min, to: max, probability: 1 }];
  const count = Math.max(1, Math.min(40, Math.floor(bins))), width = (max - min) / count;
  const result: DistributionBin[] = Array.from({ length: count }, (_, i) => ({ from: min + i * width, to: i === count - 1 ? max : min + (i + 1) * width, probability: 0 }));
  for (const item of positive) result[Math.min(count - 1, Math.max(0, Math.floor((item.value - min) / width)))].probability += item.probability / totalProb;
  return result;
}
