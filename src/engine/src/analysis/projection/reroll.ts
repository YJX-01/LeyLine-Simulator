import {
  type ArtifactProbabilityTable,
  type FiveStarSubstatTierTable,
  type StatKey,
  type SubstatStatKey,
  substatStatKeys,
  type ArtifactSetDefinition,
} from '@leyline/schema';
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
  ARTIFACT_SLOTS,
  computeSequentialGuaranteeDistribution,
  convolveWeightedValues,
  inferInitialFourLineProbability,
  matchesSetConstraint,
  resolveActorName,
  resolveConditionalBaseRollDistribution,
  syncProjectWithActors,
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
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankRequest,
  DustInventoryRankResult,
  DustRerollRequest,
  DustRerollResult,
  ElixirAnalysisRequest,
  ElixirAnalysisResult,
  ElixirOptionResult,
  UpgradeDecisionRequest,
  UpgradeDecisionResult,
} from './types';

const CHECKPOINT_LEVELS: readonly (4 | 8 | 12 | 16 | 20)[] = [4, 8, 12, 16, 20];
const IMPROVE_EPSILON = 1e-6;
const SENSITIVITY_EPSILON = 1e-12;
const EXACT_MAIN_OUTCOME_STATES = 18;
const EXACT_TAIL_OUTCOME_STATES = 4;
const EXACT_ELIXIR_MAIN_OUTCOME_STATES = 8;
const EXACT_ELIXIR_TAIL_OUTCOME_STATES = 2;
const EXACT_UPGRADE_OUTCOME_STATES = 16;
const EXACT_TAIL_PROB_THRESHOLD = 0.01;
const DEFAULT_HISTOGRAM_BINS = 20;
const DEFAULT_RANK_TOP_N = 15;
const DEFAULT_TEAM_TOP_N = 20;

interface ActorEvalState {
  handle: FastEvaluatorHandle;
  statIndexMap: ReadonlyMap<StatKey, number>;
  baseDamage: number;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  statConstraints?: OptimizerStatConstraints;
}

function createActorEvalState(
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

function evaluateTeamBaseDamage(ctx: ProjectionEvaluationContext, actors: readonly ProjectionActorSpec[]): number {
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

const evaluateComboStats = (combo: SetComboEvaluator, stats: Float64Array, constraints?: OptimizerStatConstraints): number => {
  const res = combo.evaluateStats(stats, constraints);
  return res.pass ? res.score : 0;
};

function computeWeightedMean(dist: readonly WeightedValue[]): number {
  let totalProb = 0, sum = 0;
  for (let i = 0; i < dist.length; i++) {
    totalProb += dist[i].probability;
    sum += dist[i].value * dist[i].probability;
  }
  return totalProb > 0 ? sum / totalProb : 0;
}

function compressDistribution(dist: readonly WeightedValue[], maxBuckets: number): readonly WeightedValue[] {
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
      bProb += take;
      bSum += take * dist[atomIdx].value;
      target -= take;
      atomRem -= take;
      if (atomRem <= 1e-15) {
        atomIdx++;
        if (atomIdx < dist.length) atomRem = dist[atomIdx].probability;
      }
    }
    if (bProb > 0) result.push({ value: bSum / bProb, probability: bProb / totalProb });
  }
  return result;
}

function chooseBucketLimits(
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
      if (limits[idx] > 2) {
        limits[idx] = Math.max(2, Math.floor(limits[idx] * 0.65));
        reduced = true;
        if (prod() <= maxStates) break;
      }
    }
    if (!reduced) {
      for (const idx of order) if (limits[idx] > 1) {
        limits[idx] = 1;
        if (prod() <= maxStates) break;
      }
      break;
    }
  }
  return limits;
}

/** Iterate compressed 4-substat cartesian product without intermediate allocations. */
function forEachCompressed4Tuple(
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

function buildPairChoices(piece: ProjectionArtifactInput, selectedPair?: readonly [SubstatStatKey, SubstatStatKey]): [number, number][] {
  if (selectedPair) {
    const a = piece.substats.findIndex(sub => sub.stat === selectedPair[0]);
    const b = piece.substats.findIndex(sub => sub.stat === selectedPair[1]);
    if (a < 0 || b < 0 || a === b) throw new Error(`Invalid selectedPair [${selectedPair[0]}, ${selectedPair[1]}] for artifact ${piece.id}.`);
    return [[a, b]];
  }
  return [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
}

function detectSensitiveSubstats(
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
    if (hasConstraintForStat(stat, constraints)) {
      sensitive[i] = true;
      continue;
    }
    const idx = subIndices[i];
    if (idx < 0) continue;
    const saved = probe[idx], minVal = baseDists[i][0].value, maxVal = baseDists[i][baseDists[i].length - 1].value + 5 * substatTiers[stat][3];
    probe[idx] = fixedBaseStats[idx] + minVal;
    const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + 0.5 * (minVal + maxVal);
    const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = fixedBaseStats[idx] + maxVal;
    const rMax = combo.evaluateStats(probe, constraints);
    probe[idx] = saved;
    sensitive[i] = rMin.pass !== rMax.pass || rMin.pass !== rMid.pass || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;
  }
  return sensitive;
}

function summarizeDamageOutcomes(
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
    expDmg += eff * probability;
    expGain += gain * probability;
    if (candidateDamage > baseDamage + IMPROVE_EPSILON) impProb += probability;
    if (candidateDamage >= targetDamage - IMPROVE_EPSILON && (candidateDamage > 0 || targetDamage <= 0)) reachProb += probability;
    if (baseDamage > 0 ? ratio >= 0.02 - 1e-12 : gain > IMPROVE_EPSILON) p2 += probability;
    if (baseDamage > 0 ? ratio >= 0.05 - 1e-12 : gain > IMPROVE_EPSILON) p5 += probability;
    effOut[i] = { value: eff, probability };
    gainOut[i] = { value: gain, probability };
  }
  if (totalProb > 0) {
    expDmg /= totalProb;
    expGain /= totalProb;
    impProb /= totalProb;
    reachProb /= totalProb;
    p2 /= totalProb;
    p5 /= totalProb;
  }
  return {
    expectedDamage: expDmg, expectedGain: expGain, expectedGainRatio: baseDamage > 0 ? expGain / baseDamage : 0,
    improveProbability: impProb, reachTargetProbability: reachProb, probGainAtLeast2Pct: p2, probGainAtLeast5Pct: p5,
    quantiles: summarizeWeightedQuantiles(effOut), gainHistogram: buildWeightedHistogram(gainOut, histogramBins),
  };
}

function summarizePairOutcomes(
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

function detectStatSensitivityList(
  combo: SetComboEvaluator, probeBaseStats: Float64Array, stats: readonly SubstatStatKey[],
  statIndexMap: ReadonlyMap<StatKey, number>, substatTiers: FiveStarSubstatTierTable, constraints: OptimizerStatConstraints | undefined, maxRolls: number,
): boolean[] {
  const probe = new Float64Array(probeBaseStats);
  return stats.map(stat => {
    if (hasConstraintForStat(stat, constraints)) return true;
    const idx = statIndexMap.get(stat);
    if (idx === undefined) return false;
    const saved = probe[idx], maxVal = maxRolls * substatTiers[stat][3], midVal = 0.5 * maxVal;
    probe[idx] = saved;
    const rMin = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + midVal;
    const rMid = combo.evaluateStats(probe, constraints);
    probe[idx] = saved + maxVal;
    const rMax = combo.evaluateStats(probe, constraints);
    let changed = rMin.pass !== rMax.pass || rMin.pass !== rMid.pass || Math.abs(rMax.score - rMin.score) > SENSITIVITY_EPSILON || Math.abs(rMid.score - rMin.score) > SENSITIVITY_EPSILON;
    if (!changed && constraints && !rMin.pass && !rMid.pass && !rMax.pass) {
      probe[idx] = saved;
      const uMin = combo.evaluateStats(probe);
      probe[idx] = saved + midVal;
      const uMid = combo.evaluateStats(probe);
      probe[idx] = saved + maxVal;
      const uMax = combo.evaluateStats(probe);
      changed = Math.abs(uMax.score - uMin.score) > SENSITIVITY_EPSILON || Math.abs(uMid.score - uMin.score) > SENSITIVITY_EPSILON;
    }
    probe[idx] = saved;
    return changed;
  });
}

function buildRollValueDistribution(
  stat: SubstatStatKey, rolls: number, sensitive: boolean, substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number], offset = 0,
): readonly WeightedValue[] {
  if (rolls <= 0) return [{ value: offset, probability: 1 }];
  if (!sensitive) return [{ value: offset + rolls * averageSubstatRollValue(substatTiers[stat], tierWeights), probability: 1 }];
  const dist = convolveTierRolls(substatTiers[stat], rolls, tierWeights);
  return offset === 0 ? dist : dist.map(item => ({ value: offset + item.value, probability: item.probability }));
}

function enumerateSubstatPairs(pool: readonly { stat: SubstatStatKey; weight: number }[]): { pair: readonly [SubstatStatKey, SubstatStatKey]; probability: number }[] {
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

function buildElixirEvalGroups(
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

function collapseAllocationsByMask(
  allocations: readonly UpgradeAllocationOutcome[], activeMask: readonly [boolean, boolean, boolean, boolean],
): { counts: readonly [number, number, number, number]; probability: number; maxSourceProbability: number }[] {
  const merged = new Map<number, { counts: [number, number, number, number]; probability: number; maxSourceProbability: number }>();
  for (const alloc of allocations) {
    const c0 = activeMask[0] ? alloc.counts[0] : 0, c1 = activeMask[1] ? alloc.counts[1] : 0;
    const c2 = activeMask[2] ? alloc.counts[2] : 0, c3 = activeMask[3] ? alloc.counts[3] : 0;
    const key = (c0 << 9) | (c1 << 6) | (c2 << 3) | c3;
    const ex = merged.get(key);
    if (ex) {
      ex.probability += alloc.probability;
      if (alloc.probability > ex.maxSourceProbability) ex.maxSourceProbability = alloc.probability;
    }
    else merged.set(key, { counts: [c0, c1, c2, c3], probability: alloc.probability, maxSourceProbability: alloc.probability });
  }
  return [...merged.values()];
}

function buildUpgradeDpLayers(steps: number) {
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
        if (cIdx === undefined) {
          cIdx = next.length;
          idxByKey.set(key, cIdx);
          next.push({ counts: nc, probability: sp, children: [-1, -1, -1, -1] });
        }
        else next[cIdx].probability += sp;
        parent.children[dim] = cIdx;
      }
    }
    layers.push(next);
  }
  return layers;
}

function pickTopTwoStatIndices(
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

function evaluateUpgradeDpBranch(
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

function summarizeDpCheckpoints(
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
          viableMass += sp;
          viableBeatSum += sp * beatArr[sIdx];
          viableGainSum += sp * gainArr[sIdx];
        }
      }
    }
    return { targetLevel, additionalExpCost, expectedGainIfContinue: viableMass > 0 ? viableGainSum / viableMass : 0, beatBaselineProbability: viableBeatSum };
  });
}

function getSlotCombo(
  state: ActorEvalState, otherPieces: readonly FastArtifactPiece[], setId: string, comboBySet?: Map<string, SetComboEvaluator | null>,
): SetComboEvaluator | null {
  if (comboBySet && comboBySet.has(setId)) return comboBySet.get(setId)!;
  const combo = state.handle.prepareSetCombo(countSetIds([...otherPieces, { setId }]));
  comboBySet?.set(setId, combo);
  return combo;
}

function buildSlotPrepMap(state: ActorEvalState, currentPieces: readonly FastArtifactPiece[]) {
  const statCount = state.handle.statKeys.length;
  const scratchStats = new Float64Array(statCount), fixedBaseStats = new Float64Array(statCount);
  const map = new Map<ArtifactSlot, {
    otherPieces: FastArtifactPiece[];
    otherStatTotals: Float64Array;
    comboBySet: Map<string, SetComboEvaluator | null>;
    scratchStats: Float64Array;
    fixedBaseStats: Float64Array;
  }>();
  for (const slot of ARTIFACT_SLOTS) {
    const otherPieces = currentPieces.filter(p => p.slot !== slot);
    map.set(slot, {
      otherPieces, otherStatTotals: accumulatePiecesStats(otherPieces, state.statIndexMap, statCount),
      comboBySet: new Map(), scratchStats, fixedBaseStats,
    });
  }
  return map;
}

function evaluateDustRerollCore(
  state: ActorEvalState,
  currentPieces: readonly FastArtifactPiece[],
  targetPiece: ProjectionArtifactInput,
  config: {
    guaranteeTier: DustGuaranteeTier;
    initialLinesOverride?: 3 | 4;
    selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
    tierPrecision: 'exact' | 'average';
    histogramBins: number;
    includeDistributions: boolean;
  },
  slotPrep?: ReturnType<typeof buildSlotPrepMap> extends Map<ArtifactSlot, infer V> ? V : never,
) {
  if (targetPiece.substats.length !== 4) throw new Error(`Dust reroll requires 4 substats on artifact ${targetPiece.id}.`);
  const { probability, substatTiers, statConstraints, baseDamage } = state;
  const otherPieces = slotPrep ? slotPrep.otherPieces : currentPieces.filter(p => p.slot !== targetPiece.slot);
  const combo = getSlotCombo(state, otherPieces, targetPiece.setId, slotPrep?.comboBySet);
  if (!combo) throw new Error(`Unable to prepare set combo for rerolled artifact ${targetPiece.id} (${targetPiece.setId}).`);

  const statCount = state.handle.statKeys.length;
  const fixedBaseStats = slotPrep
    ? (slotPrep.fixedBaseStats.set(slotPrep.otherStatTotals), slotPrep.fixedBaseStats)
    : accumulatePiecesStats(otherPieces, state.statIndexMap, statCount);
  const mainIdx = state.statIndexMap.get(targetPiece.mainStat);
  if (mainIdx !== undefined && Number.isFinite(targetPiece.mainValue)) fixedBaseStats[mainIdx] += targetPiece.mainValue;

  const subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [
    targetPiece.substats[0].stat, targetPiece.substats[1].stat, targetPiece.substats[2].stat, targetPiece.substats[3].stat,
  ];
  const subIndices: readonly [number, number, number, number] = [
    state.statIndexMap.get(subs[0]) ?? -1, state.statIndexMap.get(subs[1]) ?? -1,
    state.statIndexMap.get(subs[2]) ?? -1, state.statIndexMap.get(subs[3]) ?? -1,
  ];
  const baseDists = targetPiece.substats.map(sub => resolveConditionalBaseRollDistribution(sub, substatTiers, probability.tierWeights));
  const baseMeans = baseDists.map(computeWeightedMean);
  const avgRolls = subs.map(stat => averageSubstatRollValue(substatTiers[stat], probability.tierWeights));
  const initialFourLineProbability = config.initialLinesOverride === 3 ? 0
    : config.initialLinesOverride === 4 ? 1 : inferInitialFourLineProbability(targetPiece, probability);

  const sensitive = detectSensitiveSubstats(combo, fixedBaseStats, targetPiece.substats, subIndices, baseDists, substatTiers, statConstraints);
  const exactMode = config.tierPrecision === 'exact';
  const totalDist: (readonly WeightedValue[])[][] = subs.map((stat, pos) =>
    Array.from({ length: 6 }, (_, c) =>
      (!exactMode || !sensitive[pos])
        ? [{ value: baseMeans[pos] + c * avgRolls[pos], probability: 1 }]
        : convolveWeightedValues(baseDists[pos], convolveTierRolls(substatTiers[stat], c, probability.tierWeights)),
    ),
  );

  const dustCost = probability.dustOfEnlightenment.costBySlot[targetPiece.slot];
  const pairChoices = buildPairChoices(targetPiece, config.selectedPair);
  const scratchStats = slotPrep ? slotPrep.scratchStats : new Float64Array(statCount);
  const branches: { rolls: 4 | 5; weight: number }[] = [];
  if (1 - initialFourLineProbability > 1e-12) branches.push({ rolls: 4, weight: 1 - initialFourLineProbability });
  if (initialFourLineProbability > 1e-12) branches.push({ rolls: 5, weight: initialFourLineProbability });

  let sharedPref: readonly [number, number] | null = null;
  if (pairChoices.length > 1) {
    scratchStats.set(fixedBaseStats);
    for (let i = 0; i < 4; i++) if (subIndices[i] >= 0) scratchStats[subIndices[i]] += baseMeans[i];
    sharedPref = pickTopTwoStatIndices(combo, scratchStats, subs, subIndices, substatTiers, probability.tierWeights, statConstraints);
  }

  const scalarCache = new Map<number, { expDmg: number; expGain: number; impProb: number }>();
  const outcomeCache = new Map<number, readonly { candidateDamage: number; probability: number }[]>();
  const allOptions: DustPairOptionResult[] = [];
  let bestScalar: {
    dustCost: number; initialFourLineProbability: number; bestSelectedStats: readonly [SubstatStatKey, SubstatStatKey];
    expectedDamage: number; expectedGain: number; expectedGainRatio: number; gainPerDust: number; gainRatioPerDust: number; improveProbability: number;
  } | null = null;

  for (const [idxA, idxB] of pairChoices) {
    const rem = [0, 1, 2, 3].filter(i => i !== idxA && i !== idxB);
    const slotOrder: readonly [number, number, number, number] = [idxA, idxB, rem[0], rem[1]];
    const activeInOrder: readonly [boolean, boolean, boolean, boolean] = [
      sensitive[slotOrder[0]], sensitive[slotOrder[1]], sensitive[slotOrder[2]], sensitive[slotOrder[3]],
    ];
    const pref = sharedPref ?? [idxA, idxB];

    let totalProb = 0, expDmg = 0, expGain = 0, impProb = 0;
    const outcomes: { candidateDamage: number; probability: number }[] | null = config.includeDistributions ? [] : null;

    for (const branch of branches) {
      const collapsed = collapseAllocationsByMask(computeSequentialGuaranteeDistribution(branch.rolls, config.guaranteeTier, 2), activeInOrder);
      for (const alloc of collapsed) {
        const baseProb = branch.weight * alloc.probability;
        if (!(baseProb > 0)) continue;
        const c = [0, 0, 0, 0];
        c[slotOrder[0]] = alloc.counts[0];
        c[slotOrder[1]] = alloc.counts[1];
        c[slotOrder[2]] = alloc.counts[2];
        c[slotOrder[3]] = alloc.counts[3];
        const isMain = alloc.maxSourceProbability >= EXACT_TAIL_PROB_THRESHOLD;
        const cacheKey = ((c[0] << 9) | (c[1] << 6) | (c[2] << 3) | c[3]) | (exactMode && isMain ? 4096 : 0);
        const maxStates = isMain ? EXACT_MAIN_OUTCOME_STATES : EXACT_TAIL_OUTCOME_STATES;

        if (!outcomes) {
          let cached = scalarCache.get(cacheKey);
          if (!cached) {
            let td = 0, tg = 0, ti = 0;
            forEachCompressed4Tuple(
              [totalDist[0][c[0]], totalDist[1][c[1]], totalDist[2][c[2]], totalDist[3][c[3]]],
              pref, maxStates, fixedBaseStats, subIndices, scratchStats, combo, statConstraints,
              (dmg, p) => {
                td += p * Math.max(baseDamage, dmg);
                tg += p * Math.max(0, dmg - baseDamage);
                if (dmg > baseDamage + IMPROVE_EPSILON) ti += p;
              },
            );
            cached = { expDmg: td, expGain: tg, impProb: ti };
            scalarCache.set(cacheKey, cached);
          }
          totalProb += baseProb;
          expDmg += baseProb * cached.expDmg;
          expGain += baseProb * cached.expGain;
          impProb += baseProb * cached.impProb;
        } else {
          let list = outcomeCache.get(cacheKey);
          if (!list) {
            const built: { candidateDamage: number; probability: number }[] = [];
            forEachCompressed4Tuple(
              [totalDist[0][c[0]], totalDist[1][c[1]], totalDist[2][c[2]], totalDist[3][c[3]]],
              pref, maxStates, fixedBaseStats, subIndices, scratchStats, combo, statConstraints,
              (candidateDamage, probability) => built.push({ candidateDamage, probability }),
            );
            list = built;
            outcomeCache.set(cacheKey, list);
          }
          for (let k = 0; k < list.length; k++) outcomes.push({ candidateDamage: list[k].candidateDamage, probability: baseProb * list[k].probability });
        }
      }
    }

    if (outcomes) {
      allOptions.push(summarizePairOutcomes([subs[idxA], subs[idxB]], outcomes, baseDamage, dustCost, config.histogramBins));
    } else {
      if (totalProb > 0) {
        expDmg /= totalProb;
        expGain /= totalProb;
        impProb /= totalProb;
      }
      const expectedGainRatio = baseDamage > 0 ? expGain / baseDamage : 0;
      const cand = {
        dustCost, initialFourLineProbability, bestSelectedStats: [subs[idxA], subs[idxB]] as readonly [SubstatStatKey, SubstatStatKey],
        expectedDamage: expDmg, expectedGain: expGain, expectedGainRatio,
        gainPerDust: dustCost > 0 ? expGain / dustCost : 0, gainRatioPerDust: dustCost > 0 ? expectedGainRatio / dustCost : 0,
        improveProbability: impProb,
      };
      if (!bestScalar
        || cand.expectedGain > bestScalar.expectedGain
        || (cand.expectedGain === bestScalar.expectedGain && (cand.improveProbability > bestScalar.improveProbability
          || (cand.improveProbability === bestScalar.improveProbability && cand.expectedDamage > bestScalar.expectedDamage)))) {
        bestScalar = cand;
      }
    }
  }

  if (!config.includeDistributions) return { scalar: bestScalar! };
  allOptions.sort((a, b) => b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability || b.expectedDamage - a.expectedDamage);
  const best = allOptions[0];
  return {
    full: { pieceId: targetPiece.id, slot: targetPiece.slot, setId: targetPiece.setId, dustCost, guaranteeTier: config.guaranteeTier, initialFourLineProbability, baseDamage, bestOption: best, allOptions },
    scalar: {
      dustCost, initialFourLineProbability, bestSelectedStats: best.selectedStats, expectedDamage: best.expectedDamage,
      expectedGain: best.expectedGain, expectedGainRatio: best.expectedGainRatio, gainPerDust: best.gainPerDust,
      gainRatioPerDust: best.gainRatioPerDust, improveProbability: best.improveProbability,
    },
  };
}

/** Analyze Dust of Enlightenment (启圣之尘) reroll expectation and gain distribution for a single +20 5-star artifact. */
export function analyzeDustReroll(request: DustRerollRequest): DustRerollResult {
  const state = createActorEvalState(request, request.actorId, request.currentPieces, request.statConstraints, request.recordId);
  return evaluateDustRerollCore(state, request.currentPieces, request.targetPiece, {
    guaranteeTier: request.guaranteeTier, initialLinesOverride: request.initialLinesOverride, selectedPair: request.selectedPair,
    tierPrecision: request.tierPrecision ?? 'exact', histogramBins: request.histogramBins ?? DEFAULT_HISTOGRAM_BINS, includeDistributions: true,
  }).full!;
}

const toRankEntry = (
  actorId: string, actorName: string, c: ProjectionArtifactInput, s: ReturnType<typeof evaluateDustRerollCore>['scalar'], isEquipped: boolean,
): DustInventoryRankEntry => ({
  actorId, actorName, pieceId: c.id, slot: c.slot, setId: c.setId, mainStat: c.mainStat, isEquipped,
  dustCost: s.dustCost, initialFourLineProbability: s.initialFourLineProbability, bestSelectedStats: s.bestSelectedStats,
  expectedGain: s.expectedGain, expectedGainRatio: s.expectedGainRatio, gainPerDust: s.gainPerDust,
  gainRatioPerDust: s.gainRatioPerDust, improveProbability: s.improveProbability,
});

function rankActorDustCandidates(
  ctx: ProjectionEvaluationContext, actor: ProjectionActorSpec, actorName: string, guaranteeTier: DustGuaranteeTier, topN: number,
  onProgress?: (phase: string, completed: number, total: number) => void, shouldAbort?: () => boolean,
): { baseDamage: number; scannedCount: number; entries: DustInventoryRankEntry[] } {
  const state = createActorEvalState(ctx, actor.actorId, actor.currentPieces, actor.statConstraints);
  const equippedIds = new Set(actor.currentPieces.map(p => p.id));
  const slotPrepMap = buildSlotPrepMap(state, actor.currentPieces);

  const eligible = (actor.dustCandidates ?? []).filter(c => {
    if (c.level < 20 || c.substats.length !== 4) return false;
    const prep = slotPrepMap.get(c.slot)!;
    return matchesSetConstraint([...prep.otherPieces, { setId: c.setId }], actor.setConstraint)
      && getSlotCombo(state, prep.otherPieces, c.setId, prep.comboBySet) !== null;
  });

  const evalCandidate = (c: ProjectionArtifactInput, tierPrecision: 'exact' | 'average') =>
    evaluateDustRerollCore(state, actor.currentPieces, c, {
      guaranteeTier, tierPrecision, histogramBins: DEFAULT_HISTOGRAM_BINS, includeDistributions: false,
    }, slotPrepMap.get(c.slot)).scalar;

  const cmp = (a: ReturnType<typeof evaluateDustRerollCore>['scalar'], b: ReturnType<typeof evaluateDustRerollCore>['scalar']) =>
    b.gainPerDust - a.gainPerDust || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability;

  const refineLimit = Math.max(topN, 15);
  if (eligible.length <= refineLimit) {
    const entries: DustInventoryRankEntry[] = [];
    for (let i = 0; i < eligible.length; i++) {
      if (shouldAbort?.()) break;
      const c = eligible[i];
      entries.push(toRankEntry(actor.actorId, actorName, c, evalCandidate(c, 'exact'), equippedIds.has(c.id)));
      onProgress?.('refine', i + 1, eligible.length);
    }
    entries.sort((a, b) => b.gainPerDust - a.gainPerDust || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
    return { baseDamage: state.baseDamage, scannedCount: entries.length, entries: entries.slice(0, topN) };
  }

  const scanned: { candidate: ProjectionArtifactInput; summary: ReturnType<typeof evaluateDustRerollCore>['scalar'] }[] = [];
  for (let i = 0; i < eligible.length; i++) {
    if (shouldAbort?.()) break;
    scanned.push({ candidate: eligible[i], summary: evalCandidate(eligible[i], 'average') });
    onProgress?.('scan', i + 1, eligible.length);
  }
  scanned.sort((a, b) => cmp(a.summary, b.summary));

  const refineCount = Math.min(scanned.length, refineLimit);
  const refined: DustInventoryRankEntry[] = [];
  for (let i = 0; i < refineCount; i++) {
    const item = scanned[i];
    const summary = shouldAbort?.() ? item.summary : evalCandidate(item.candidate, 'exact');
    refined.push(toRankEntry(actor.actorId, actorName, item.candidate, summary, equippedIds.has(item.candidate.id)));
    if (!shouldAbort?.()) onProgress?.('refine', i + 1, refineCount);
  }
  refined.sort((a, b) => b.gainPerDust - a.gainPerDust || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
  return { baseDamage: state.baseDamage, scannedCount: scanned.length, entries: refined.slice(0, topN) };
}

/** Scan equipped and inventory +20 artifacts across one or more actors, ranked by gain per Dust descending. */
export function rankDustInventory(request: DustInventoryRankRequest): DustInventoryRankResult {
  if (request.actors.length === 0) throw new Error('Dust inventory ranking requires at least one actor.');
  if (request.actors.length === 1) {
    const actor = request.actors[0], topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_RANK_TOP_N));
    const res = rankActorDustCandidates(
      request, actor, resolveActorName(request.project, actor), request.guaranteeTier, topN,
      request.onProgress ? (phase, completed, total) => request.onProgress?.({ phase, completed, total, ratio: total > 0 ? completed / total : 1 }) : undefined,
      request.shouldAbort,
    );
    return { baseDamage: res.baseDamage, guaranteeTier: request.guaranteeTier, scannedCount: res.scannedCount, entries: res.entries };
  }

  const baseDamage = evaluateTeamBaseDamage(request, request.actors);
  const syncedCtx: ProjectionEvaluationContext = { ...request, project: syncProjectWithActors(request.project, request.actors, request.candidateSets) };
  const topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_TEAM_TOP_N));
  const actorsWithCand = request.actors.filter(a => a.dustCandidates && a.dustCandidates.length > 0);
  let scannedCount = 0;
  const deduped = new Map<string, DustInventoryRankEntry>();

  for (let i = 0; i < actorsWithCand.length; i++) {
    if (request.shouldAbort?.()) break;
    const actor = actorsWithCand[i];
    const actorRes = rankActorDustCandidates(
      syncedCtx, actor, resolveActorName(request.project, actor), request.guaranteeTier, topN,
      request.onProgress ? (phase, completed, total) => {
        const subRatio = total > 0 ? completed / total : 1;
        request.onProgress?.({ phase: `dust:${actor.actorId}:${phase}`, completed: i + subRatio, total: actorsWithCand.length, ratio: (i + subRatio) / actorsWithCand.length });
      } : undefined,
      request.shouldAbort,
    );
    scannedCount += actorRes.scannedCount;
    for (const entry of actorRes.entries) {
      const key = `${actor.actorId}\0${entry.pieceId}`;
      if (!deduped.has(key)) deduped.set(key, entry);
    }
  }

  const entries = [...deduped.values()].sort((a, b) => b.gainPerDust - a.gainPerDust || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
  return { baseDamage, guaranteeTier: request.guaranteeTier, scannedCount, entries: entries.slice(0, topN) };
}

function resolveActorElixirSetId(actor: ProjectionActorSpec, candidateSets: readonly ArtifactSetDefinition[]): string | null {
  if (actor.targetSetId) return actor.targetSetId;
  const c = actor.setConstraint;
  if (c?.mode === 'set4' || c?.mode === 'set2') return c.setId;
  if (c?.mode === 'set22' && c.pairs.length > 0) return c.pairs[0][0];
  let bestSet: string | null = null, bestCount = 0;
  for (const [id, count] of Object.entries(countSetIds(actor.currentPieces))) {
    if (count > bestCount) {
      bestCount = count;
      bestSet = id;
    }
  }
  return bestSet ?? candidateSets[0]?.id ?? null;
}

function selectElixirCandidateMainStats(
  slot: ArtifactSlot, ctx: ProjectionEvaluationContext, actor: ProjectionActorSpec,
  combo: SetComboEvaluator, otherStatTotals: Float64Array, statIndexMap: ReadonlyMap<StatKey, number>,
): StatKey[] {
  const weights = ctx.probability.mainStatWeights[slot], main20 = ctx.artifactMain[5];
  const legal = (Object.keys(weights) as StatKey[]).filter(st => (weights[st] ?? 0) > 0 && main20[st]?.[20] !== undefined);
  const explicit = actor.mainStatsBySlot?.[slot];
  if (explicit && explicit.length > 0) return explicit.filter(st => main20[st]?.[20] !== undefined);
  if (slot === 'flower') return legal.includes('hp') ? ['hp'] : legal.slice(0, 1);
  if (slot === 'plume') return legal.includes('attack') ? ['attack'] : legal.slice(0, 1);

  const probe = new Float64Array(otherStatTotals.length);
  return legal.map(mainStat => {
    probe.set(otherStatTotals);
    const idx = statIndexMap.get(mainStat);
    if (idx !== undefined) probe[idx] += main20[mainStat]![20];
    return { mainStat, pass: combo.evaluateStats(probe, actor.statConstraints).pass, score: combo.evaluateStats(probe).score };
  }).sort((a, b) => Number(b.pass) - Number(a.pass) || b.score - a.score).slice(0, 3).map(i => i.mainStat);
}

function selectElixirSubstats(
  mainStat: StatKey, mainValue: number, explicit: readonly [SubstatStatKey, SubstatStatKey] | undefined,
  combo: SetComboEvaluator, otherStatTotals: Float64Array, statIndexMap: ReadonlyMap<StatKey, number>,
  substatTiers: FiveStarSubstatTierTable, tierWeights: readonly [number, number, number, number],
): readonly [SubstatStatKey, SubstatStatKey] {
  const probe = new Float64Array(otherStatTotals), mainIdx = statIndexMap.get(mainStat);
  if (mainIdx !== undefined) probe[mainIdx] += mainValue;
  const baseline = combo.evaluateStats(probe).score;
  const ranked = substatStatKeys.filter(st => st !== mainStat).map(stat => {
    const idx = statIndexMap.get(stat);
    let gain = 0;
    if (idx !== undefined) {
      const prev = probe[idx];
      probe[idx] += averageSubstatRollValue(substatTiers[stat], tierWeights);
      gain = combo.evaluateStats(probe).score - baseline;
      probe[idx] = prev;
    }
    return { stat, gain };
  }).sort((a, b) => b.gain - a.gain);

  if (explicit) {
    const valid = explicit.filter(st => st !== mainStat);
    if (valid.length === 2) return [valid[0], valid[1]];
    if (valid.length === 1) return [valid[0], ranked.find(i => i.stat !== valid[0])!.stat];
  }
  return [ranked[0].stat, ranked[1].stat];
}

function analyzeActorElixir(
  ctx: ProjectionEvaluationContext, actor: ProjectionActorSpec, actorName: string, targetSetId: string, slots: readonly ArtifactSlot[],
): { baseDamage: number; entries: ElixirOptionResult[] } {
  const state = createActorEvalState(ctx, actor.actorId, actor.currentPieces, actor.statConstraints);
  const tierWeights = ctx.probability.tierWeights, p4 = ctx.probability.initialFourLineProbability.elixir;
  const guaranteedRolls = ctx.probability.elixir.guaranteedRolls, statCount = state.handle.statKeys.length;
  const scratchStats = new Float64Array(statCount), fixedBaseStats = new Float64Array(statCount);
  const entries: ElixirOptionResult[] = [];
  const branches: { weight: number; allocations: ReturnType<typeof computeSequentialGuaranteeDistribution> }[] = [];
  if (1 - p4 > 1e-12) branches.push({ weight: 1 - p4, allocations: computeSequentialGuaranteeDistribution(4, guaranteedRolls, 2) });
  if (p4 > 1e-12) branches.push({ weight: p4, allocations: computeSequentialGuaranteeDistribution(5, guaranteedRolls, 2) });

  for (const slot of slots) {
    const otherPieces = actor.currentPieces.filter(p => p.slot !== slot);
    const combo = state.handle.prepareSetCombo(countSetIds([...otherPieces, { setId: targetSetId }]));
    if (!combo) continue;
    const otherStatTotals = accumulatePiecesStats(otherPieces, state.statIndexMap, statCount);
    const mainStats = selectElixirCandidateMainStats(slot, ctx, actor, combo, otherStatTotals, state.statIndexMap);
    const elixirCost = ctx.probability.elixir.costBySlot[slot];

    for (const mainStat of mainStats) {
      const mainValue = ctx.artifactMain[5][mainStat]?.[20];
      if (mainValue === undefined) continue;
      const selectedSubstats = selectElixirSubstats(mainStat, mainValue, actor.selectedSubstats, combo, otherStatTotals, state.statIndexMap, ctx.substatTiers, tierWeights);
      fixedBaseStats.set(otherStatTotals);
      const mainIdx = state.statIndexMap.get(mainStat);
      if (mainIdx !== undefined) fixedBaseStats[mainIdx] += mainValue;

      const pool = substatStatKeys
        .filter(st => st !== mainStat && st !== selectedSubstats[0] && st !== selectedSubstats[1])
        .map(stat => ({ stat, weight: ctx.probability.substatWeights[stat] ?? 0 }))
        .filter(e => e.weight > 0);
      const pairs = enumerateSubstatPairs(pool);
      if (pairs.length === 0) continue;

      const candStats: SubstatStatKey[] = [selectedSubstats[0], selectedSubstats[1], ...pool.map(e => e.stat)];
      const sens = detectStatSensitivityList(combo, fixedBaseStats, candStats, state.statIndexMap, ctx.substatTiers, actor.statConstraints, 6);
      const sensitiveSet = new Set<SubstatStatKey>();
      const distByStat = new Map<SubstatStatKey, (readonly WeightedValue[])[]>();
      for (let i = 0; i < candStats.length; i++) {
        if (sens[i]) sensitiveSet.add(candStats[i]);
        distByStat.set(candStats[i], Array.from({ length: 7 }, (_, r) => (r === 0 ? [] : buildRollValueDistribution(candStats[i], r, sens[i], ctx.substatTiers, tierWeights))));
      }

      const zeroDist: readonly WeightedValue[] = [{ value: 0, probability: 1 }];
      const idx0 = state.statIndexMap.get(selectedSubstats[0]) ?? -1, idx1 = state.statIndexMap.get(selectedSubstats[1]) ?? -1;
      const sens0 = sensitiveSet.has(selectedSubstats[0]), sens1 = sensitiveSet.has(selectedSubstats[1]);
      const dm0 = distByStat.get(selectedSubstats[0])!, dm1 = distByStat.get(selectedSubstats[1])!;
      const outcomes: { candidateDamage: number; probability: number }[] = [];

      for (const { extraStats: [s2, s3], probability: groupProb } of buildElixirEvalGroups(pairs, sensitiveSet)) {
        if (!(groupProb > 0)) continue;
        const subIdxs: readonly [number, number, number, number] = [idx0, idx1, s2 ? (state.statIndexMap.get(s2) ?? -1) : -1, s3 ? (state.statIndexMap.get(s3) ?? -1) : -1];
        const dm2 = s2 ? distByStat.get(s2)! : null, dm3 = s3 ? distByStat.get(s3)! : null;
        const mask: readonly [boolean, boolean, boolean, boolean] = [sens0, sens1, Boolean(s2 && sensitiveSet.has(s2)), Boolean(s3 && sensitiveSet.has(s3))];

        // Merge 4-line & 5-line collapsed allocations per group so identical active-count tuples evaluate once.
        const mergedAllocs = new Map<number, { counts: readonly [number, number, number, number]; prob: number; maxSrc: number }>();
        for (const branch of branches) {
          for (const alloc of collapseAllocationsByMask(branch.allocations, mask)) {
            const p = groupProb * branch.weight * alloc.probability;
            if (!(p > 0)) continue;
            const k = (alloc.counts[0] << 9) | (alloc.counts[1] << 6) | (alloc.counts[2] << 3) | alloc.counts[3];
            const ex = mergedAllocs.get(k);
            if (ex) {
              ex.prob += p;
              if (alloc.maxSourceProbability > ex.maxSrc) ex.maxSrc = alloc.maxSourceProbability;
            }
            else mergedAllocs.set(k, { counts: alloc.counts, prob: p, maxSrc: alloc.maxSourceProbability });
          }
        }
        for (const alloc of mergedAllocs.values()) {
          const maxStates = alloc.prob >= 0.002 && alloc.maxSrc >= EXACT_TAIL_PROB_THRESHOLD
            ? EXACT_ELIXIR_MAIN_OUTCOME_STATES
            : EXACT_ELIXIR_TAIL_OUTCOME_STATES;
          forEachCompressed4Tuple(
            [dm0[1 + alloc.counts[0]], dm1[1 + alloc.counts[1]], dm2 ? dm2[1 + alloc.counts[2]] : zeroDist, dm3 ? dm3[1 + alloc.counts[3]] : zeroDist],
            [0, 1], maxStates, fixedBaseStats, subIdxs, scratchStats, combo, actor.statConstraints,
            (candidateDamage, p) => outcomes.push({ candidateDamage, probability: alloc.prob * p }),
          );
        }
      }

      const summary = summarizeDamageOutcomes(outcomes, state.baseDamage, DEFAULT_HISTOGRAM_BINS);
      entries.push({
        actorId: actor.actorId, actorName, slot, setId: targetSetId, mainStat, selectedSubstats, elixirCost,
        baseDamage: state.baseDamage, expectedGain: summary.expectedGain,
        expectedGainRatio: summary.expectedGainRatio, gainPerElixir: elixirCost > 0 ? summary.expectedGain / elixirCost : 0,
        gainRatioPerElixir: elixirCost > 0 ? summary.expectedGainRatio / elixirCost : 0,
        improveProbability: summary.improveProbability, quantiles: summary.quantiles, gainHistogram: summary.gainHistogram,
      });
    }
  }
  entries.sort((a, b) => b.gainPerElixir - a.gainPerElixir || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
  return { baseDamage: state.baseDamage, entries };
}

/** Evaluate exact analytic Sanctifying Elixir (祝圣之霜) craft ROI across one or more actors. */
export function analyzeSanctifyingElixir(request: ElixirAnalysisRequest): ElixirAnalysisResult {
  if (request.actors.length === 0) throw new Error('Sanctifying Elixir analysis requires at least one actor.');
  const slots = request.slots ?? ARTIFACT_SLOTS;

  if (request.actors.length === 1) {
    const actor = request.actors[0], targetSetId = resolveActorElixirSetId(actor, request.candidateSets);
    if (!targetSetId) return { baseDamage: createActorEvalState(request, actor.actorId, actor.currentPieces, actor.statConstraints).baseDamage, entries: [] };
    const res = analyzeActorElixir(request, actor, resolveActorName(request.project, actor), targetSetId, slots);
    const entries = request.topN != null ? res.entries.slice(0, Math.max(1, Math.floor(request.topN))) : res.entries;
    request.onProgress?.({ phase: `elixir:${actor.actorId}`, completed: 1, total: 1, ratio: 1 });
    return { baseDamage: res.baseDamage, targetSetId, entries };
  }

  const baseDamage = evaluateTeamBaseDamage(request, request.actors);
  const syncedCtx: ProjectionEvaluationContext = { ...request, project: syncProjectWithActors(request.project, request.actors, request.candidateSets) };
  const topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_TEAM_TOP_N));
  const merged: ElixirOptionResult[] = [];
  for (let i = 0; i < request.actors.length; i++) {
    if (request.shouldAbort?.()) break;
    const actor = request.actors[i], targetSetId = resolveActorElixirSetId(actor, request.candidateSets);
    if (!targetSetId) continue;
    merged.push(...analyzeActorElixir(syncedCtx, actor, resolveActorName(request.project, actor), targetSetId, slots).entries);
    request.onProgress?.({ phase: `elixir:${actor.actorId}`, completed: i + 1, total: request.actors.length, ratio: (i + 1) / request.actors.length });
  }
  merged.sort((a, b) => b.gainPerElixir - a.gainPerElixir || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
  return { baseDamage, entries: merged.slice(0, topN) };
}

const classifyUpgradeRecommendation = (beatProb: number, gainRatio: number): 'continue' | 'gamble-next' | 'stop' =>
  (beatProb >= 0.35 || gainRatio >= 0.01 ? 'continue' : beatProb >= 0.12 ? 'gamble-next' : 'stop');

/** Evaluate whether an unfinished 5-star artifact (+0..+19) should be leveled further via exact analytic DP. */
export function analyzeUpgradeDecision(request: UpgradeDecisionRequest): UpgradeDecisionResult {
  const state = createActorEvalState(request, request.actorId, request.currentPieces, request.statConstraints, request.recordId);
  const { candidatePiece } = request;
  const level = Math.max(0, Math.min(20, Math.floor(candidatePiece.level)));
  const remainingRolls = Math.max(0, 5 - Math.floor(level / 4)), hasFourSubstats = candidatePiece.substats.length >= 4;
  const targetDamage = request.targetDamage ?? (request.targetGainRatio != null ? state.baseDamage * (1 + request.targetGainRatio) : state.baseDamage);

  const otherPieces = request.currentPieces.filter(p => p.slot !== candidatePiece.slot);
  const combo = state.handle.prepareSetCombo(countSetIds([...otherPieces, { setId: candidatePiece.setId }]));
  if (!combo) throw new Error(`Unable to prepare set combo for candidate piece ${candidatePiece.id} (${candidatePiece.setId}).`);

  const statCount = state.handle.statKeys.length;
  const baseFixedWithoutSubs = accumulatePiecesStats(otherPieces, state.statIndexMap, statCount);
  const mainIdx = state.statIndexMap.get(candidatePiece.mainStat);
  if (mainIdx !== undefined) baseFixedWithoutSubs[mainIdx] += request.artifactMain[5][candidatePiece.mainStat]?.[20] ?? candidatePiece.mainValue;

  const remainingExpCost = enhancementExpBetween(level, 20, request.probability);
  const remainingMoraCost = remainingExpCost * request.probability.enhancementExp.moraPerExp;
  const checkpointTargets = CHECKPOINT_LEVELS.filter(cp => cp > level);
  const scratchStats = new Float64Array(statCount);

  if (remainingRolls === 0) {
    scratchStats.set(baseFixedWithoutSubs);
    for (const sub of candidatePiece.substats) {
      const idx = state.statIndexMap.get(sub.stat);
      if (idx !== undefined) scratchStats[idx] += sub.observedValue;
    }
    const s = summarizeDamageOutcomes([{ candidateDamage: evaluateComboStats(combo, scratchStats, request.statConstraints), probability: 1 }], state.baseDamage, DEFAULT_HISTOGRAM_BINS, targetDamage);
    return {
      currentLevel: level, remainingRolls: 0, hasFourSubstats,
      baseDamage: state.baseDamage, beatBaselineProbability: s.improveProbability, reachTargetProbability: s.reachTargetProbability,
      expectedFinalDamage: s.expectedDamage, expectedGainRatio: s.expectedGainRatio,
      remainingExpCost: 0, remainingMoraCost: 0, gainPer10kExp: 0, recommendation: classifyUpgradeRecommendation(s.improveProbability, s.expectedGainRatio),
      quantiles: s.quantiles, gainHistogram: s.gainHistogram, checkpoints: [],
    };
  }
  if (candidatePiece.substats.length < 3) throw new Error(`Upgrade decision requires at least 3 substats on artifact ${candidatePiece.id}.`);

  const tierWeights = request.probability.tierWeights, fourthInitialRoll: 0 | 1 = hasFourSubstats ? 0 : 1;
  const layers = buildUpgradeDpLayers(remainingRolls - fourthInitialRoll);
  const env = { layers, combo, baseFixedWithoutSubs, substatTiers: request.substatTiers, tierWeights, baseDamage: state.baseDamage, constraints: request.statConstraints };
  const finalOutcomes: { candidateDamage: number; probability: number }[] = [];

  const [s0, s1, s2] = [candidatePiece.substats[0].stat, candidatePiece.substats[1].stat, candidatePiece.substats[2].stat];
  const [v0, v1, v2] = [candidatePiece.substats[0].observedValue, candidatePiece.substats[1].observedValue, candidatePiece.substats[2].observedValue];
  const [idx0, idx1, idx2] = [state.statIndexMap.get(s0) ?? -1, state.statIndexMap.get(s1) ?? -1, state.statIndexMap.get(s2) ?? -1];

  const probeBase = new Float64Array(baseFixedWithoutSubs);
  if (idx0 >= 0) probeBase[idx0] += v0;
  if (idx1 >= 0) probeBase[idx1] += v1;
  if (idx2 >= 0) probeBase[idx2] += v2;

  const fourthSpecs: { stat: SubstatStatKey; val: number; prob: number }[] = hasFourSubstats
    ? [{ stat: candidatePiece.substats[3].stat, val: candidatePiece.substats[3].observedValue, prob: 1 }]
    : (() => {
        const pool = substatStatKeys.filter(st => st !== candidatePiece.mainStat && st !== s0 && st !== s1 && st !== s2)
          .map(stat => ({ stat, weight: request.probability.substatWeights[stat] ?? 0 })).filter(e => e.weight > 0);
        const totalW = pool.reduce((acc, e) => acc + e.weight, 0);
        if (!(totalW > 0)) throw new Error(`No eligible 4th substat available for artifact ${candidatePiece.id}.`);
        return pool.map(e => ({ stat: e.stat, val: 0, prob: e.weight / totalW }));
      })();
  if (hasFourSubstats) {
    const i3 = state.statIndexMap.get(fourthSpecs[0].stat) ?? -1;
    if (i3 >= 0) probeBase[i3] += fourthSpecs[0].val;
  }

  const sensArr = detectStatSensitivityList(
    combo, probeBase, [s0, s1, s2, ...fourthSpecs.map(f => f.stat)], state.statIndexMap, request.substatTiers, request.statConstraints, remainingRolls,
  );
  const branchResults = fourthSpecs.map((f, pIdx) => {
    const subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [s0, s1, s2, f.stat];
    const subIndices: readonly [number, number, number, number] = [idx0, idx1, idx2, state.statIndexMap.get(f.stat) ?? -1];
    const preferredIndices = pickTopTwoStatIndices(combo, probeBase, subs, subIndices, request.substatTiers, tierWeights, request.statConstraints);
    return evaluateUpgradeDpBranch(env, {
      branchProbability: f.prob, subs, subIndices, initialVals: [v0, v1, v2, f.val], fourthInitialRoll,
      sensitive: [sensArr[0], sensArr[1], sensArr[2], sensArr[3 + pIdx]], preferredIndices,
    }, scratchStats, finalOutcomes);
  });

  const s = summarizeDamageOutcomes(finalOutcomes, state.baseDamage, DEFAULT_HISTOGRAM_BINS, targetDamage);
  return {
    currentLevel: level, remainingRolls, hasFourSubstats,
    baseDamage: state.baseDamage, beatBaselineProbability: s.improveProbability, reachTargetProbability: s.reachTargetProbability,
    expectedFinalDamage: s.expectedDamage, expectedGainRatio: s.expectedGainRatio,
    remainingExpCost, remainingMoraCost, gainPer10kExp: remainingExpCost > 0 ? (s.expectedGain / remainingExpCost) * 10000 : 0,
    recommendation: classifyUpgradeRecommendation(s.improveProbability, s.expectedGainRatio),
    quantiles: s.quantiles, gainHistogram: s.gainHistogram,
    checkpoints: summarizeDpCheckpoints(level, checkpointTargets, request.probability, layers, branchResults, fourthInitialRoll, s.expectedGain, s.improveProbability),
  };
}
