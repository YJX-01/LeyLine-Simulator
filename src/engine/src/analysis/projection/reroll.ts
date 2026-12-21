import {
  substatStatKeys,
  type ArtifactProbabilityTable,
  type FiveStarSubstatTierTable,
  type StatKey,
  type SubstatStatKey,
} from '@leyline/schema';
import type {
  FastArtifactPiece,
  OptimizerStatConstraints,
  SetComboEvaluator,
} from '../fast-evaluator';
import {
  averageSubstatRollValue,
  computeSequentialGuaranteeDistribution,
  convolveTierRolls,
  enhancementExpBetween,
  inferInitialFourLineProbability,
  resolveConditionalBaseRollDistribution,
} from './probability';
import {
  ALL_SLOTS,
  CHECKPOINT_LEVELS,
  DEFAULT_HISTOGRAM_BINS,
  DEFAULT_RANK_TOP_N,
  EXACT_ELIXIR_MAIN_OUTCOME_STATES,
  EXACT_ELIXIR_TAIL_OUTCOME_STATES,
  EXACT_MAIN_OUTCOME_STATES,
  EXACT_TAIL_OUTCOME_STATES,
  EXACT_TAIL_PROB_THRESHOLD,
  accumulatePieces,
  buildElixirEvalGroups,
  buildPairChoices,
  buildRollValueDistribution,
  buildUpgradeDpLayers,
  chooseBucketLimits,
  collapseAllocationsByMask,
  compressDistribution,
  computeWeightedMean,
  convolveTwoDistributions,
  countSets,
  createProjectionEvaluatorContext,
  detectSensitiveSubstats,
  detectStatSensitivityList,
  enumerateSubstatPairs,
  evaluateComboStats,
  evaluateUpgradeDpBranch,
  pickTopTwoStatIndices,
  satisfiesSetConstraint,
  summarizeDamageOutcomes,
  summarizeDpCheckpoints,
  summarizePairOutcomes,
  type BaseBuildContext,
  type UpgradeBranchDpResult,
} from './reroll-projection';
import type {
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankRequest,
  DustInventoryRankResult,
  DustPairOptionResult,
  DustRerollRequest,
  DustRerollResult,
  ElixirAnalysisRequest,
  ElixirAnalysisResult,
  ElixirOptionResult,
  ProjectionArtifactInput,
  UpgradeDecisionRequest,
  UpgradeDecisionResult,
  WeightedValue,
} from './types';

interface DustRerollInternalParams {
  currentPieces: readonly FastArtifactPiece[];
  targetPiece: ProjectionArtifactInput;
  guaranteeTier: DustGuaranteeTier;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  statConstraints?: OptimizerStatConstraints;
  initialLinesOverride?: 3 | 4;
  selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
  tierPrecision: 'exact' | 'average';
  histogramBins: number;
}

function evaluateDustRerollWithContext(
  ctx: BaseBuildContext,
  params: DustRerollInternalParams,
): DustRerollResult {
  const { targetPiece, currentPieces, probability, substatTiers } = params;
  if (targetPiece.substats.length !== 4) {
    throw new Error(`Dust reroll requires 4 substats on artifact ${targetPiece.id}.`);
  }

  const otherPieces = currentPieces.filter(piece => piece.slot !== targetPiece.slot);
  const rerollSetCounts = countSets([...otherPieces, { setId: targetPiece.setId }]);
  const combo = ctx.handle.prepareSetCombo(rerollSetCounts);
  if (!combo) {
    throw new Error(`Unable to prepare set combo for rerolled artifact ${targetPiece.id} (${targetPiece.setId}).`);
  }

  const statCount = ctx.handle.statKeys.length;
  const fixedBaseStats = accumulatePieces(otherPieces, ctx.statIndexMap, statCount);
  const mainIdx = ctx.statIndexMap.get(targetPiece.mainStat);
  if (mainIdx !== undefined && Number.isFinite(targetPiece.mainValue)) {
    fixedBaseStats[mainIdx] += targetPiece.mainValue;
  }

  const subIndices = targetPiece.substats.map(sub => ctx.statIndexMap.get(sub.stat) ?? -1);
  const baseDists = targetPiece.substats.map(sub =>
    resolveConditionalBaseRollDistribution(sub, substatTiers, probability.tierWeights),
  );
  const baseMeans = baseDists.map(d => computeWeightedMean(d));
  const avgRolls = targetPiece.substats.map(sub =>
    averageSubstatRollValue(substatTiers[sub.stat], probability.tierWeights),
  );

  const initialFourLineProbability =
    params.initialLinesOverride === 3
      ? 0
      : params.initialLinesOverride === 4
        ? 1
        : inferInitialFourLineProbability(targetPiece, probability);

  // Precompute per-substat total (base + c upgrade rolls) distributions when tierPrecision === 'exact'.
  const sensitive = params.tierPrecision === 'exact'
    ? detectSensitiveSubstats(
      combo,
      fixedBaseStats,
      targetPiece.substats,
      subIndices,
      baseDists,
      substatTiers,
      params.statConstraints,
    )
    : ([false, false, false, false] as const);

  const totalDistByStatAndCount: (readonly WeightedValue[])[][] = targetPiece.substats.map((sub, statPos) => {
    const arr: (readonly WeightedValue[])[] = [];
    for (let c = 0; c <= 5; c++) {
      if (params.tierPrecision === 'average' || !sensitive[statPos]) {
        arr.push([{ value: baseMeans[statPos] + c * avgRolls[statPos], probability: 1 }]);
      } else {
        const upgDist = convolveTierRolls(substatTiers[sub.stat], c, probability.tierWeights);
        arr.push(convolveTwoDistributions(baseDists[statPos], upgDist));
      }
    }
    return arr;
  });

  const dustCost = probability.dustOfEnlightenment.costBySlot[targetPiece.slot];
  const pairChoices = buildPairChoices(targetPiece, params.selectedPair);
  const scratchStats = new Float64Array(statCount);
  const branches: { rolls: 4 | 5; weight: number }[] = [];
  if (1 - initialFourLineProbability > 1e-12) {
    branches.push({ rolls: 4, weight: 1 - initialFourLineProbability });
  }
  if (initialFourLineProbability > 1e-12) {
    branches.push({ rolls: 5, weight: initialFourLineProbability });
  }

  const allOptions: DustPairOptionResult[] = [];

  for (let pIdx = 0; pIdx < pairChoices.length; pIdx++) {
    const [idxA, idxB] = pairChoices[pIdx];
    const remainingIndices = [0, 1, 2, 3].filter(i => i !== idxA && i !== idxB);
    const [idxC, idxD] = remainingIndices;
    const slotOrder: readonly [number, number, number, number] = [idxA, idxB, idxC, idxD];
    const outcomes: { candidateDamage: number; probability: number }[] = [];

    for (let bIdx = 0; bIdx < branches.length; bIdx++) {
      const branch = branches[bIdx];
      const allocations = computeSequentialGuaranteeDistribution(branch.rolls, params.guaranteeTier, 2);

      for (let aIdx = 0; aIdx < allocations.length; aIdx++) {
        const alloc = allocations[aIdx];
        const baseProb = branch.weight * alloc.probability;
        if (!(baseProb > 0)) continue;

        const countsByStatPos = [0, 0, 0, 0];
        countsByStatPos[slotOrder[0]] = alloc.counts[0];
        countsByStatPos[slotOrder[1]] = alloc.counts[1];
        countsByStatPos[slotOrder[2]] = alloc.counts[2];
        countsByStatPos[slotOrder[3]] = alloc.counts[3];

        const rawDists: readonly (readonly WeightedValue[])[] = [
          totalDistByStatAndCount[0][countsByStatPos[0]],
          totalDistByStatAndCount[1][countsByStatPos[1]],
          totalDistByStatAndCount[2][countsByStatPos[2]],
          totalDistByStatAndCount[3][countsByStatPos[3]],
        ];

        const maxStates = alloc.probability >= EXACT_TAIL_PROB_THRESHOLD
          ? EXACT_MAIN_OUTCOME_STATES
          : EXACT_TAIL_OUTCOME_STATES;
        const limits = chooseBucketLimits(rawDists, [idxA, idxB], maxStates);
        const d0 = compressDistribution(rawDists[0], limits[0]);
        const d1 = compressDistribution(rawDists[1], limits[1]);
        const d2 = compressDistribution(rawDists[2], limits[2]);
        const d3 = compressDistribution(rawDists[3], limits[3]);

        for (let i0 = 0; i0 < d0.length; i0++) {
          const p0 = d0[i0].probability;
          for (let i1 = 0; i1 < d1.length; i1++) {
            const p01 = p0 * d1[i1].probability;
            for (let i2 = 0; i2 < d2.length; i2++) {
              const p012 = p01 * d2[i2].probability;
              for (let i3 = 0; i3 < d3.length; i3++) {
                const prob = baseProb * p012 * d3[i3].probability;
                if (!(prob > 0)) continue;

                scratchStats.set(fixedBaseStats);
                if (subIndices[0] >= 0) scratchStats[subIndices[0]] += d0[i0].value;
                if (subIndices[1] >= 0) scratchStats[subIndices[1]] += d1[i1].value;
                if (subIndices[2] >= 0) scratchStats[subIndices[2]] += d2[i2].value;
                if (subIndices[3] >= 0) scratchStats[subIndices[3]] += d3[i3].value;

                const candidateDamage = evaluateComboStats(combo, scratchStats, params.statConstraints);
                outcomes.push({ candidateDamage, probability: prob });
              }
            }
          }
        }
      }
    }

    const selectedStats: readonly [SubstatStatKey, SubstatStatKey] = [
      targetPiece.substats[idxA].stat,
      targetPiece.substats[idxB].stat,
    ];
    allOptions.push(
      summarizePairOutcomes(selectedStats, outcomes, ctx.baseDamage, dustCost, params.histogramBins),
    );
  }

  allOptions.sort((a, b) =>
    b.expectedGain - a.expectedGain
    || b.improveProbability - a.improveProbability
    || b.expectedDamage - a.expectedDamage,
  );

  return {
    pieceId: targetPiece.id,
    slot: targetPiece.slot,
    setId: targetPiece.setId,
    dustCost,
    guaranteeTier: params.guaranteeTier,
    initialFourLineProbability,
    baseDamage: ctx.baseDamage,
    bestOption: allOptions[0],
    allOptions,
  };
}

/**
 * Analyze Dust of Enlightenment (启圣之尘) reroll expectation and gain distribution
 * for a single +20 5-star artifact under 口径 1 (conditional exact base-roll distribution).
 */
export function analyzeDustReroll(request: DustRerollRequest): DustRerollResult {
  const ctx = createProjectionEvaluatorContext(request, request.currentPieces);
  return evaluateDustRerollWithContext(ctx, {
    currentPieces: request.currentPieces,
    targetPiece: request.targetPiece,
    guaranteeTier: request.guaranteeTier,
    probability: request.probability,
    substatTiers: request.substatTiers,
    statConstraints: request.statConstraints,
    initialLinesOverride: request.initialLinesOverride,
    selectedPair: request.selectedPair,
    tierPrecision: request.tierPrecision ?? 'exact',
    histogramBins: request.histogramBins ?? DEFAULT_HISTOGRAM_BINS,
  });
}

function toRankEntry(
  candidate: ProjectionArtifactInput,
  reroll: DustRerollResult,
  isEquipped: boolean,
): DustInventoryRankEntry {
  return {
    pieceId: candidate.id,
    slot: candidate.slot,
    setId: candidate.setId,
    mainStat: candidate.mainStat,
    isEquipped,
    dustCost: reroll.dustCost,
    initialFourLineProbability: reroll.initialFourLineProbability,
    bestSelectedStats: reroll.bestOption.selectedStats,
    expectedGain: reroll.bestOption.expectedGain,
    expectedGainRatio: reroll.bestOption.expectedGainRatio,
    gainPerDust: reroll.bestOption.gainPerDust,
    gainRatioPerDust: reroll.bestOption.gainRatioPerDust,
    improveProbability: reroll.bestOption.improveProbability,
  };
}

/**
 * Scan equipped and inventory +20 artifacts, rank reroll candidates by gain per Dust,
 * and refine the top candidates with exact 4-tier evaluation.
 */
export function rankDustInventory(request: DustInventoryRankRequest): DustInventoryRankResult {
  const ctx = createProjectionEvaluatorContext(request, request.currentPieces);
  const topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_RANK_TOP_N));
  const equippedIds = new Set(request.currentPieces.map(piece => piece.id));

  const eligible = request.candidates.filter(candidate => {
    if (candidate.level < 20 || candidate.substats.length !== 4) return false;
    const nextPieces = [
      ...request.currentPieces.filter(piece => piece.slot !== candidate.slot),
      { setId: candidate.setId },
    ];
    if (!satisfiesSetConstraint(nextPieces, request.setConstraint)) return false;
    return ctx.handle.prepareSetCombo(countSets(nextPieces)) !== null;
  });

  const scanned: { candidate: ProjectionArtifactInput; result: DustRerollResult }[] = [];
  const totalScan = eligible.length;

  for (let i = 0; i < totalScan; i++) {
    if (request.shouldAbort?.()) break;
    const candidate = eligible[i];
    const result = evaluateDustRerollWithContext(ctx, {
      currentPieces: request.currentPieces,
      targetPiece: candidate,
      guaranteeTier: request.guaranteeTier,
      probability: request.probability,
      substatTiers: request.substatTiers,
      statConstraints: request.statConstraints,
      tierPrecision: 'average',
      histogramBins: DEFAULT_HISTOGRAM_BINS,
    });
    scanned.push({ candidate, result });
    request.onProgress?.({
      phase: 'scan',
      completed: i + 1,
      total: totalScan,
      ratio: totalScan > 0 ? (i + 1) / totalScan : 1,
    });
  }

  scanned.sort((a, b) =>
    b.result.bestOption.gainPerDust - a.result.bestOption.gainPerDust
    || b.result.bestOption.expectedGain - a.result.bestOption.expectedGain
    || b.result.bestOption.improveProbability - a.result.bestOption.improveProbability,
  );

  const refineCount = Math.min(scanned.length, Math.max(topN, 15));
  const refinedEntries: DustInventoryRankEntry[] = [];

  for (let i = 0; i < refineCount; i++) {
    const item = scanned[i];
    if (request.shouldAbort?.()) {
      refinedEntries.push(toRankEntry(item.candidate, item.result, equippedIds.has(item.candidate.id)));
      continue;
    }
    const exactResult = evaluateDustRerollWithContext(ctx, {
      currentPieces: request.currentPieces,
      targetPiece: item.candidate,
      guaranteeTier: request.guaranteeTier,
      probability: request.probability,
      substatTiers: request.substatTiers,
      statConstraints: request.statConstraints,
      tierPrecision: 'exact',
      histogramBins: DEFAULT_HISTOGRAM_BINS,
    });
    refinedEntries.push(toRankEntry(item.candidate, exactResult, equippedIds.has(item.candidate.id)));
    request.onProgress?.({
      phase: 'refine',
      completed: i + 1,
      total: refineCount,
      ratio: refineCount > 0 ? (i + 1) / refineCount : 1,
    });
  }

  refinedEntries.sort((a, b) =>
    b.gainPerDust - a.gainPerDust
    || b.expectedGain - a.expectedGain
    || b.improveProbability - a.improveProbability,
  );

  return {
    baseDamage: ctx.baseDamage,
    guaranteeTier: request.guaranteeTier,
    scannedCount: scanned.length,
    entries: refinedEntries.slice(0, topN),
  };
}

function selectElixirCandidateMainStats(
  slot: ArtifactSlot,
  request: ElixirAnalysisRequest,
  combo: SetComboEvaluator,
  otherStatTotals: Float64Array,
  statIndexMap: ReadonlyMap<StatKey, number>,
): StatKey[] {
  const weights = request.probability.mainStatWeights[slot];
  const mainLevel20 = request.artifactMain[5];
  const legalMainStats = (Object.keys(weights) as StatKey[]).filter(
    stat => (weights[stat] ?? 0) > 0 && mainLevel20[stat]?.[20] !== undefined,
  );

  const explicit = request.mainStatsBySlot?.[slot];
  if (explicit && explicit.length > 0) {
    return explicit.filter(stat => mainLevel20[stat]?.[20] !== undefined);
  }
  if (slot === 'flower') {
    return legalMainStats.includes('hp') ? ['hp'] : legalMainStats.slice(0, 1);
  }
  if (slot === 'plume') {
    return legalMainStats.includes('attack') ? ['attack'] : legalMainStats.slice(0, 1);
  }

  const probe = new Float64Array(otherStatTotals.length);
  const scored = legalMainStats.map(mainStat => {
    probe.set(otherStatTotals);
    const idx = statIndexMap.get(mainStat);
    if (idx !== undefined) probe[idx] += mainLevel20[mainStat]![20];
    const constrained = combo.evaluateStats(probe, request.statConstraints);
    const unconstrained = combo.evaluateStats(probe);
    return { mainStat, pass: constrained.pass, score: unconstrained.score };
  });

  scored.sort((a, b) => Number(b.pass) - Number(a.pass) || b.score - a.score);
  return scored.slice(0, 3).map(item => item.mainStat);
}

function selectElixirSubstats(
  mainStat: StatKey,
  mainValue: number,
  explicit: readonly [SubstatStatKey, SubstatStatKey] | undefined,
  combo: SetComboEvaluator,
  otherStatTotals: Float64Array,
  statIndexMap: ReadonlyMap<StatKey, number>,
  substatTiers: FiveStarSubstatTierTable,
  tierWeights: readonly [number, number, number, number],
): readonly [SubstatStatKey, SubstatStatKey] {
  const probe = new Float64Array(otherStatTotals);
  const mainIdx = statIndexMap.get(mainStat);
  if (mainIdx !== undefined) probe[mainIdx] += mainValue;
  const baseline = combo.evaluateStats(probe).score;

  const ranked = substatStatKeys
    .filter(stat => stat !== mainStat)
    .map(stat => {
      const idx = statIndexMap.get(stat);
      let gain = 0;
      if (idx !== undefined) {
        const roll = averageSubstatRollValue(substatTiers[stat], tierWeights);
        const prev = probe[idx];
        probe[idx] += roll;
        gain = combo.evaluateStats(probe).score - baseline;
        probe[idx] = prev;
      }
      return { stat, gain };
    })
    .sort((a, b) => b.gain - a.gain);

  if (explicit) {
    const valid = explicit.filter(stat => stat !== mainStat);
    if (valid.length === 2) return [valid[0], valid[1]];
    if (valid.length === 1) {
      const fallback = ranked.find(item => item.stat !== valid[0])!.stat;
      return [valid[0], fallback];
    }
  }

  return [ranked[0].stat, ranked[1].stat];
}

/**
 * Evaluate Sanctifying Elixir (祝圣之霜) craft ROI across candidate slots and main stats
 * using exact discrete probability (without-replacement pair weights, sequential guarantee G = 2,
 * initial 4-line weight 0.20, and exact/compressed 4-tier roll convolutions).
 */
export function analyzeSanctifyingElixir(request: ElixirAnalysisRequest): ElixirAnalysisResult {
  const ctx = createProjectionEvaluatorContext(request, request.currentPieces);
  const slots = request.slots ?? ALL_SLOTS;
  const tierWeights = request.probability.tierWeights;
  const p4 = request.probability.initialFourLineProbability.elixir;
  const guaranteedRolls = request.probability.elixir.guaranteedRolls;
  const statCount = ctx.handle.statKeys.length;
  const scratchStats = new Float64Array(statCount);
  const fixedBaseStats = new Float64Array(statCount);
  const entries: ElixirOptionResult[] = [];

  const branches: {
    weight: number;
    allocations: ReturnType<typeof computeSequentialGuaranteeDistribution>;
  }[] = [];
  if (1 - p4 > 1e-12) {
    branches.push({
      weight: 1 - p4,
      allocations: computeSequentialGuaranteeDistribution(4, guaranteedRolls, 2),
    });
  }
  if (p4 > 1e-12) {
    branches.push({
      weight: p4,
      allocations: computeSequentialGuaranteeDistribution(5, guaranteedRolls, 2),
    });
  }

  for (let sIdx = 0; sIdx < slots.length; sIdx++) {
    const slot = slots[sIdx];
    const otherPieces = request.currentPieces.filter(piece => piece.slot !== slot);
    const nextSetCounts = countSets([...otherPieces, { setId: request.targetSetId }]);
    const combo = ctx.handle.prepareSetCombo(nextSetCounts);
    if (!combo) continue;

    const otherStatTotals = accumulatePieces(otherPieces, ctx.statIndexMap, statCount);
    const mainStats = selectElixirCandidateMainStats(slot, request, combo, otherStatTotals, ctx.statIndexMap);
    const elixirCost = request.probability.elixir.costBySlot[slot];

    for (let mIdx = 0; mIdx < mainStats.length; mIdx++) {
      const mainStat = mainStats[mIdx];
      const mainValue = request.artifactMain[5][mainStat]?.[20];
      if (mainValue === undefined) continue;

      const selectedSubstats = selectElixirSubstats(
        mainStat,
        mainValue,
        request.selectedSubstats,
        combo,
        otherStatTotals,
        ctx.statIndexMap,
        request.substatTiers,
        tierWeights,
      );

      fixedBaseStats.set(otherStatTotals);
      const mainIdx = ctx.statIndexMap.get(mainStat);
      if (mainIdx !== undefined) fixedBaseStats[mainIdx] += mainValue;

      const pool = substatStatKeys
        .filter(stat => stat !== mainStat && stat !== selectedSubstats[0] && stat !== selectedSubstats[1])
        .map(stat => ({ stat, weight: request.probability.substatWeights[stat] ?? 0 }))
        .filter(entry => entry.weight > 0);
      const pairs = enumerateSubstatPairs(pool);
      if (pairs.length === 0) continue;

      const candidateStats: SubstatStatKey[] = [
        selectedSubstats[0],
        selectedSubstats[1],
        ...pool.map(entry => entry.stat),
      ];
      const sensitivities = detectStatSensitivityList(
        combo,
        fixedBaseStats,
        candidateStats,
        ctx.statIndexMap,
        request.substatTiers,
        request.statConstraints,
        6,
      );

      const sensitiveSet = new Set<SubstatStatKey>();
      const distByStat = new Map<SubstatStatKey, (readonly WeightedValue[])[]>();
      for (let i = 0; i < candidateStats.length; i++) {
        const stat = candidateStats[i];
        const isSensitive = sensitivities[i];
        if (isSensitive) sensitiveSet.add(stat);
        const arr: (readonly WeightedValue[])[] = [[]];
        for (let rolls = 1; rolls <= 6; rolls++) {
          arr.push(buildRollValueDistribution(stat, rolls, isSensitive, request.substatTiers, tierWeights));
        }
        distByStat.set(stat, arr);
      }

      const evalGroups = buildElixirEvalGroups(pairs, sensitiveSet);
      const zeroUnitDist: readonly WeightedValue[] = [{ value: 0, probability: 1 }];
      const idx0 = ctx.statIndexMap.get(selectedSubstats[0]) ?? -1;
      const idx1 = ctx.statIndexMap.get(selectedSubstats[1]) ?? -1;
      const sens0 = sensitiveSet.has(selectedSubstats[0]);
      const sens1 = sensitiveSet.has(selectedSubstats[1]);
      const distMap0 = distByStat.get(selectedSubstats[0])!;
      const distMap1 = distByStat.get(selectedSubstats[1])!;
      const outcomes: { candidateDamage: number; probability: number }[] = [];

      for (let gIdx = 0; gIdx < evalGroups.length; gIdx++) {
        const group = evalGroups[gIdx];
        const [s2, s3] = group.extraStats;
        const groupProb = group.probability;
        if (!(groupProb > 0)) continue;

        const idx2 = s2 !== null ? (ctx.statIndexMap.get(s2) ?? -1) : -1;
        const idx3 = s3 !== null ? (ctx.statIndexMap.get(s3) ?? -1) : -1;
        const sens2 = s2 !== null && sensitiveSet.has(s2);
        const sens3 = s3 !== null && sensitiveSet.has(s3);
        const distMap2 = s2 !== null ? distByStat.get(s2)! : null;
        const distMap3 = s3 !== null ? distByStat.get(s3)! : null;
        const activeMask: readonly [boolean, boolean, boolean, boolean] = [sens0, sens1, sens2, sens3];

        for (let bIdx = 0; bIdx < branches.length; bIdx++) {
          const branch = branches[bIdx];
          const collapsedAllocs = collapseAllocationsByMask(branch.allocations, activeMask);
          for (let aIdx = 0; aIdx < collapsedAllocs.length; aIdx++) {
            const alloc = collapsedAllocs[aIdx];
            const baseProb = groupProb * branch.weight * alloc.probability;
            if (!(baseProb > 0)) continue;

            const rawDists: readonly (readonly WeightedValue[])[] = [
              distMap0[1 + alloc.counts[0]],
              distMap1[1 + alloc.counts[1]],
              distMap2 !== null ? distMap2[1 + alloc.counts[2]] : zeroUnitDist,
              distMap3 !== null ? distMap3[1 + alloc.counts[3]] : zeroUnitDist,
            ];
            const maxStates = alloc.maxSourceProbability >= EXACT_TAIL_PROB_THRESHOLD
              ? EXACT_ELIXIR_MAIN_OUTCOME_STATES
              : EXACT_ELIXIR_TAIL_OUTCOME_STATES;
            const limits = chooseBucketLimits(rawDists, [0, 1], maxStates);
            const d0 = compressDistribution(rawDists[0], limits[0]);
            const d1 = compressDistribution(rawDists[1], limits[1]);
            const d2 = compressDistribution(rawDists[2], limits[2]);
            const d3 = compressDistribution(rawDists[3], limits[3]);

            for (let i0 = 0; i0 < d0.length; i0++) {
              const p0 = d0[i0].probability;
              for (let i1 = 0; i1 < d1.length; i1++) {
                const p01 = p0 * d1[i1].probability;
                for (let i2 = 0; i2 < d2.length; i2++) {
                  const p012 = p01 * d2[i2].probability;
                  for (let i3 = 0; i3 < d3.length; i3++) {
                    const prob = baseProb * p012 * d3[i3].probability;
                    if (!(prob > 0)) continue;

                    scratchStats.set(fixedBaseStats);
                    if (idx0 >= 0) scratchStats[idx0] += d0[i0].value;
                    if (idx1 >= 0) scratchStats[idx1] += d1[i1].value;
                    if (idx2 >= 0) scratchStats[idx2] += d2[i2].value;
                    if (idx3 >= 0) scratchStats[idx3] += d3[i3].value;

                    const candidateDamage = evaluateComboStats(combo, scratchStats, request.statConstraints);
                    outcomes.push({ candidateDamage, probability: prob });
                  }
                }
              }
            }
          }
        }
      }

      const summary = summarizeDamageOutcomes(outcomes, ctx.baseDamage, DEFAULT_HISTOGRAM_BINS);
      const gainPerElixir = elixirCost > 0 ? summary.expectedGain / elixirCost : 0;
      const gainRatioPerElixir = elixirCost > 0 ? summary.expectedGainRatio / elixirCost : 0;

      entries.push({
        slot,
        setId: request.targetSetId,
        mainStat,
        selectedSubstats,
        elixirCost,
        baseDamage: ctx.baseDamage,
        expectedDamage: summary.expectedDamage,
        expectedGain: summary.expectedGain,
        expectedGainRatio: summary.expectedGainRatio,
        gainPerElixir,
        gainRatioPerElixir,
        improveProbability: summary.improveProbability,
        quantiles: summary.quantiles,
        gainHistogram: summary.gainHistogram,
      });
    }
  }

  entries.sort((a, b) =>
    b.gainPerElixir - a.gainPerElixir
    || b.expectedGain - a.expectedGain
    || b.improveProbability - a.improveProbability,
  );

  return {
    baseDamage: ctx.baseDamage,
    targetSetId: request.targetSetId,
    entries,
  };
}

function classifyUpgradeRecommendation(
  beatBaselineProbability: number,
  expectedGainRatio: number,
): 'continue' | 'gamble-next' | 'stop' {
  if (beatBaselineProbability >= 0.35 || expectedGainRatio >= 0.01) return 'continue';
  if (beatBaselineProbability >= 0.12) return 'gamble-next';
  return 'stop';
}

/**
 * Evaluate whether an unfinished 5-star artifact (+0..+19) should be leveled further,
 * using exact analytic DP and backward induction across milestones for +20 gain quantiles,
 * EXP/Mora efficiency, recommendation, and stop-loss checkpoint advice.
 */
export function analyzeUpgradeDecision(request: UpgradeDecisionRequest): UpgradeDecisionResult {
  const ctx = createProjectionEvaluatorContext(request, request.currentPieces);
  const { candidatePiece } = request;
  const level = Math.max(0, Math.min(20, Math.floor(candidatePiece.level)));
  const currentMilestones = Math.floor(level / 4);
  const remainingRolls = Math.max(0, 5 - currentMilestones);
  const hasFourSubstats = candidatePiece.substats.length >= 4;
  const targetDamage = request.targetDamage
    ?? (request.targetGainRatio != null ? ctx.baseDamage * (1 + request.targetGainRatio) : ctx.baseDamage);

  const otherPieces = request.currentPieces.filter(piece => piece.slot !== candidatePiece.slot);
  const combo = ctx.handle.prepareSetCombo(countSets([...otherPieces, { setId: candidatePiece.setId }]));
  if (!combo) {
    throw new Error(`Unable to prepare set combo for candidate piece ${candidatePiece.id} (${candidatePiece.setId}).`);
  }

  const statCount = ctx.handle.statKeys.length;
  const otherStatTotals = accumulatePieces(otherPieces, ctx.statIndexMap, statCount);
  const mainIdx = ctx.statIndexMap.get(candidatePiece.mainStat);
  const mainCurve = request.artifactMain[5][candidatePiece.mainStat];
  const mainValueAt = (lvl: number): number => mainCurve?.[lvl] ?? candidatePiece.mainValue;

  const remainingExpCost = enhancementExpBetween(level, 20, request.probability);
  const remainingMoraCost = remainingExpCost * request.probability.enhancementExp.moraPerExp;

  const checkpointTargets = CHECKPOINT_LEVELS.filter(cp => cp > level);
  const scratchStats = new Float64Array(statCount);
  const baseFixedWithoutSubs = new Float64Array(otherStatTotals);
  if (mainIdx !== undefined) baseFixedWithoutSubs[mainIdx] += mainValueAt(20);

  if (remainingRolls === 0) {
    scratchStats.set(baseFixedWithoutSubs);
    for (let i = 0; i < candidatePiece.substats.length; i++) {
      const sub = candidatePiece.substats[i];
      const subIdx = ctx.statIndexMap.get(sub.stat);
      if (subIdx !== undefined) scratchStats[subIdx] += sub.observedValue;
    }
    const finalDamage = evaluateComboStats(combo, scratchStats, request.statConstraints);
    const summary = summarizeDamageOutcomes(
      [{ candidateDamage: finalDamage, probability: 1 }],
      ctx.baseDamage,
      DEFAULT_HISTOGRAM_BINS,
      targetDamage,
    );

    return {
      pieceId: candidatePiece.id,
      slot: candidatePiece.slot,
      currentLevel: level,
      remainingRolls: 0,
      hasFourSubstats,
      baseDamage: ctx.baseDamage,
      targetDamage,
      beatBaselineProbability: summary.improveProbability,
      reachTargetProbability: summary.reachTargetProbability,
      expectedFinalDamage: summary.expectedDamage,
      expectedGain: summary.expectedGain,
      expectedGainRatio: summary.expectedGainRatio,
      remainingExpCost: 0,
      remainingMoraCost: 0,
      gainPer10kExp: 0,
      recommendation: classifyUpgradeRecommendation(summary.improveProbability, summary.expectedGainRatio),
      quantiles: summary.quantiles,
      gainHistogram: summary.gainHistogram,
      checkpoints: [],
    };
  }

  if (candidatePiece.substats.length < 3) {
    throw new Error(`Upgrade decision requires at least 3 substats on artifact ${candidatePiece.id}.`);
  }

  const tierWeights = request.probability.tierWeights;
  const finalOutcomes: { candidateDamage: number; probability: number }[] = [];
  let branchResults: UpgradeBranchDpResult[];
  let layers: ReturnType<typeof buildUpgradeDpLayers>;
  let fourthInitialRoll: 0 | 1;

  if (hasFourSubstats) {
    fourthInitialRoll = 0;
    const subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [
      candidatePiece.substats[0].stat,
      candidatePiece.substats[1].stat,
      candidatePiece.substats[2].stat,
      candidatePiece.substats[3].stat,
    ];
    const subIndices: readonly [number, number, number, number] = [
      ctx.statIndexMap.get(subs[0]) ?? -1,
      ctx.statIndexMap.get(subs[1]) ?? -1,
      ctx.statIndexMap.get(subs[2]) ?? -1,
      ctx.statIndexMap.get(subs[3]) ?? -1,
    ];
    const initialVals: readonly [number, number, number, number] = [
      candidatePiece.substats[0].observedValue,
      candidatePiece.substats[1].observedValue,
      candidatePiece.substats[2].observedValue,
      candidatePiece.substats[3].observedValue,
    ];
    const probeBase = new Float64Array(baseFixedWithoutSubs);
    for (let i = 0; i < 4; i++) {
      if (subIndices[i] >= 0) probeBase[subIndices[i]] += initialVals[i];
    }
    const sensArr = detectStatSensitivityList(
      combo,
      probeBase,
      subs,
      ctx.statIndexMap,
      request.substatTiers,
      request.statConstraints,
      remainingRolls,
    );
    const sensitive: readonly [boolean, boolean, boolean, boolean] = [
      sensArr[0],
      sensArr[1],
      sensArr[2],
      sensArr[3],
    ];
    const preferredIndices = pickTopTwoStatIndices(
      combo,
      probeBase,
      subs,
      subIndices,
      request.substatTiers,
      tierWeights,
      request.statConstraints,
    );
    layers = buildUpgradeDpLayers(remainingRolls);
    branchResults = [
      evaluateUpgradeDpBranch({
        layers,
        branchProbability: 1,
        combo,
        baseFixedWithoutSubs,
        subs,
        subIndices,
        initialVals,
        fourthInitialRoll: 0,
        sensitive,
        preferredIndices,
        substatTiers: request.substatTiers,
        tierWeights,
        baseDamage: ctx.baseDamage,
        constraints: request.statConstraints,
        scratchStats,
        finalOutcomes,
      }),
    ];
  } else {
    fourthInitialRoll = 1;
    const s0 = candidatePiece.substats[0].stat;
    const s1 = candidatePiece.substats[1].stat;
    const s2 = candidatePiece.substats[2].stat;
    const v0 = candidatePiece.substats[0].observedValue;
    const v1 = candidatePiece.substats[1].observedValue;
    const v2 = candidatePiece.substats[2].observedValue;
    const idx0 = ctx.statIndexMap.get(s0) ?? -1;
    const idx1 = ctx.statIndexMap.get(s1) ?? -1;
    const idx2 = ctx.statIndexMap.get(s2) ?? -1;

    const pool = substatStatKeys
      .filter(stat => stat !== candidatePiece.mainStat && stat !== s0 && stat !== s1 && stat !== s2)
      .map(stat => ({ stat, weight: request.probability.substatWeights[stat] ?? 0 }))
      .filter(entry => entry.weight > 0);
    let totalWeight = 0;
    for (let i = 0; i < pool.length; i++) totalWeight += pool[i].weight;
    if (!(totalWeight > 0) || pool.length === 0) {
      throw new Error(`No eligible 4th substat available for artifact ${candidatePiece.id}.`);
    }

    const probeBase = new Float64Array(baseFixedWithoutSubs);
    if (idx0 >= 0) probeBase[idx0] += v0;
    if (idx1 >= 0) probeBase[idx1] += v1;
    if (idx2 >= 0) probeBase[idx2] += v2;

    const probeStats = [s0, s1, s2, ...pool.map(entry => entry.stat)];
    const sensArr = detectStatSensitivityList(
      combo,
      probeBase,
      probeStats,
      ctx.statIndexMap,
      request.substatTiers,
      request.statConstraints,
      remainingRolls,
    );

    layers = buildUpgradeDpLayers(remainingRolls - 1);
    branchResults = [];
    for (let pIdx = 0; pIdx < pool.length; pIdx++) {
      const s3 = pool[pIdx].stat;
      const branchProbability = pool[pIdx].weight / totalWeight;
      const subs: readonly [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [s0, s1, s2, s3];
      const subIndices: readonly [number, number, number, number] = [
        idx0,
        idx1,
        idx2,
        ctx.statIndexMap.get(s3) ?? -1,
      ];
      const sensitive: readonly [boolean, boolean, boolean, boolean] = [
        sensArr[0],
        sensArr[1],
        sensArr[2],
        sensArr[3 + pIdx],
      ];
      const preferredIndices = pickTopTwoStatIndices(
        combo,
        probeBase,
        subs,
        subIndices,
        request.substatTiers,
        tierWeights,
        request.statConstraints,
      );
      branchResults.push(
        evaluateUpgradeDpBranch({
          layers,
          branchProbability,
          combo,
          baseFixedWithoutSubs,
          subs,
          subIndices,
          initialVals: [v0, v1, v2, 0],
          fourthInitialRoll: 1,
          sensitive,
          preferredIndices,
          substatTiers: request.substatTiers,
          tierWeights,
          baseDamage: ctx.baseDamage,
          constraints: request.statConstraints,
          scratchStats,
          finalOutcomes,
        }),
      );
    }
  }

  const summary = summarizeDamageOutcomes(
    finalOutcomes,
    ctx.baseDamage,
    DEFAULT_HISTOGRAM_BINS,
    targetDamage,
  );
  const gainPer10kExp = remainingExpCost > 0 ? (summary.expectedGain / remainingExpCost) * 10000 : 0;
  const checkpoints = summarizeDpCheckpoints(
    level,
    checkpointTargets,
    request.probability,
    layers,
    branchResults,
    fourthInitialRoll,
    summary.expectedGain,
    summary.improveProbability,
  );

  return {
    pieceId: candidatePiece.id,
    slot: candidatePiece.slot,
    currentLevel: level,
    remainingRolls,
    hasFourSubstats,
    baseDamage: ctx.baseDamage,
    targetDamage,
    beatBaselineProbability: summary.improveProbability,
    reachTargetProbability: summary.reachTargetProbability,
    expectedFinalDamage: summary.expectedDamage,
    expectedGain: summary.expectedGain,
    expectedGainRatio: summary.expectedGainRatio,
    remainingExpCost,
    remainingMoraCost,
    gainPer10kExp,
    recommendation: classifyUpgradeRecommendation(summary.improveProbability, summary.expectedGainRatio),
    quantiles: summary.quantiles,
    gainHistogram: summary.gainHistogram,
    checkpoints,
  };
}
