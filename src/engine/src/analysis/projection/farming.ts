import type { SubstatStatKey } from '@leyline/schema';
import { createFastArtifactEvaluator, type FastArtifactPiece, type SetComboEvaluator } from '../fast-evaluator';
import {
  ARTIFACT_SLOTS,
  buildCheckpoints,
  buildPatternTemplates,
  buildPieceVec,
  collectRelevantSetIds,
  compileDropTables,
  computeScalarScores,
  computeSensitivityProfile,
  countActiveSets,
  dotProduct,
  evaluateComboArray,
  findBucketReplaceIndex,
  findOffPieceSlot,
  getReferenceComboEvaluator,
  insertIntoBucket,
  maskForMainStat,
  matchesSetConstraint,
  materializeCompactPiece,
  sampleCdfIndex,
  sampleSubstatFast,
  sampleTierRollValue,
  slotToIndex,
  tryUpdateBestFromNewPiece,
  type CompactPiece,
  type DropSimShared,
  type SensitivityProfile,
  type TrajectoryBest,
  type TrialLedger,
} from './farming-projection';
import { compareFarmingRoiAnalytic, simulateFarmingEvolutionAnalytic } from './farming-analytic';
import { buildHistogram, createSeededRng, summarizeQuantiles } from './probability';
import type {
  ArtifactSlot, FarmingChannelConfig, FarmingCheckpointPoint, FarmingEvolutionRequest, FarmingEvolutionResult,
  FarmingRoiCompareEntry, FarmingRoiCompareRequest, FarmingRoiCompareResult, SlotWeaknessDiagnosis,
} from './types';

function simulateDroppedPiece(
  pieceId: string,
  setId: string,
  fourLineProb: number,
  shared: DropSimShared,
  ledger: TrialLedger,
  pools: Map<string, CompactPiece[]>[],
  bestFarmedHeuristic: number[],
  maxDamageKeep: number,
): CompactPiece | null {
  const { tables, profile, strategy, rng, subIdxs, subVals } = shared;
  const slotIdx = rng.nextInt(5);
  const mainIdx = sampleCdfIndex(tables.slotMainCdf[slotIdx], rng.next());

  if (tables.slotMainUseful[slotIdx][mainIdx] === 0) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1;
    else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }

  const isFourLine = rng.next() < fourLineProb;
  const initCount = isFourLine ? 4 : 3;
  const mainStat = tables.slotMainStats[slotIdx][mainIdx];
  let usedMask = maskForMainStat(mainStat, tables.substatKeys);
  let usefulRolls = 0;

  for (let i = 0; i < initCount; i++) {
    const picked = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << picked;
    subIdxs[i] = picked;
    subVals[i] = sampleTierRollValue(tables, picked, rng);
    usefulRolls += tables.substatUseful[picked];
  }
  const needMinInit = strategy.minUsefulInitialSubstats;
  const shouldGamble = !isFourLine && strategy.gambleThreeLineToPlus4 && usefulRolls === needMinInit - 1;
  if (usefulRolls < needMinInit && !shouldGamble) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1;
    else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }

  let investedExp = tables.exp04;
  ledger.expSpent += tables.exp04;
  ledger.moraSpent += tables.exp04 * shared.moraPerExp;
  if (!isFourLine) {
    const fourth = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << fourth;
    subIdxs[3] = fourth;
    subVals[3] = sampleTierRollValue(tables, fourth, rng);
    usefulRolls += tables.substatUseful[fourth];
    if (shouldGamble && usefulRolls < needMinInit) {
      ledger.fodderExpGained += shared.fiveStarBaseFodderExp + investedExp * shared.fodderRecycleRatio;
      return null;
    }
  } else {
    const upIdx = rng.nextInt(4);
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng);
    usefulRolls += tables.substatUseful[subIdxs[upIdx]];
  }

  const cpMin = [strategy.checkpointMinUsefulRolls['8'], strategy.checkpointMinUsefulRolls['12'], strategy.checkpointMinUsefulRolls['16'], 0];
  for (let step = 0; step < 4; step++) {
    const stepExp = tables.stepExps[step];
    ledger.expSpent += stepExp;
    ledger.moraSpent += stepExp * shared.moraPerExp;
    investedExp += stepExp;
    const upIdx = rng.nextInt(4);
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng);
    usefulRolls += tables.substatUseful[subIdxs[upIdx]];
    if (step < 3 && usefulRolls < cpMin[step]) {
      ledger.fodderExpGained += shared.fiveStarBaseFodderExp + investedExp * shared.fodderRecycleRatio;
      return null;
    }
  }

  const mainValue = tables.slotMainValues[slotIdx][mainIdx];
  const { heuristic, constraintScore } = computeScalarScores(tables.slotMainStatIndices[slotIdx][mainIdx], mainValue, subIdxs, subVals, tables, profile);
  if (heuristic > bestFarmedHeuristic[slotIdx]) bestFarmedHeuristic[slotIdx] = heuristic;
  const setKey = shared.relevantSetIds.has(setId) ? setId : '__off__';
  if (findBucketReplaceIndex(pools[slotIdx].get(setKey), heuristic, constraintScore, maxDamageKeep, profile.hasConstraints) < 0) {
    ledger.fodderExpGained += shared.fiveStarBaseFodderExp + tables.exp020 * shared.fodderRecycleRatio;
    return null;
  }
  return materializeCompactPiece(pieceId, setId, setKey, slotIdx, mainStat, mainValue, heuristic, constraintScore, shared);
}

function chooseAutoWeakestSlot(currentBest: TrajectoryBest, profile: SensitivityProfile): number {
  let weakestIdx = 0;
  let maxGap = -Infinity;
  const refSub = (profile.substatRollGains.get(profile.topSubstats[0]) ?? 0) * 2.5 + (profile.substatRollGains.get(profile.topSubstats[1]) ?? 0) * 2.5;
  for (let s = 0; s < 5; s++) {
    const p = currentBest.pieces[s];
    if (!p) return s;
    const mainIdx = profile.statIndexMap.get(p.piece.mainStat);
    const mainContrib = mainIdx !== undefined ? p.piece.mainValue * profile.heuristicWeights[mainIdx] : 0;
    const gap = refSub - (p.heuristic - mainContrib);
    if (gap > maxGap) { maxGap = gap; weakestIdx = s; }
  }
  return weakestIdx;
}

function simulateElixirCraft(
  pieceId: string,
  schedule: NonNullable<FarmingChannelConfig['elixirSchedule']>,
  currentBest: TrajectoryBest,
  fourLineProb: number,
  guaranteedRolls: number,
  shared: DropSimShared,
  ledger: TrialLedger,
  bestFarmedHeuristic: number[],
): CompactPiece {
  const { tables, profile, rng, subIdxs, subVals } = shared;
  const slotIdx = schedule.slot === 'auto-weakest' ? chooseAutoWeakestSlot(currentBest, profile) : slotToIndex(schedule.slot);
  const mainStat = schedule.mainStat ?? profile.bestMainStatBySlot[slotIdx];
  const mainPos = tables.slotMainStats[slotIdx].indexOf(mainStat);
  const mainValue = mainPos >= 0 ? tables.slotMainValues[slotIdx][mainPos] : tables.slotMainValues[slotIdx][0];
  const mainStatIdx = mainPos >= 0 ? tables.slotMainStatIndices[slotIdx][mainPos] : tables.slotMainStatIndices[slotIdx][0];

  const selected: SubstatStatKey[] = [];
  for (const st of [...(schedule.selectedSubstats ?? []), ...profile.topSubstats]) {
    if (selected.length >= 2) break;
    if (st !== mainStat && !selected.includes(st)) selected.push(st);
  }

  let usedMask = maskForMainStat(mainStat, tables.substatKeys);
  for (let i = 0; i < 2; i++) {
    const subIdx = tables.substatKeys.indexOf(selected[i]);
    usedMask |= 1 << subIdx;
    subIdxs[i] = subIdx;
    subVals[i] = sampleTierRollValue(tables, subIdx, rng);
  }
  const isFourLine = rng.next() < fourLineProb;
  const initCount = isFourLine ? 4 : 3;
  for (let i = 2; i < initCount; i++) {
    const picked = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << picked;
    subIdxs[i] = picked;
    subVals[i] = sampleTierRollValue(tables, picked, rng);
  }
  if (!isFourLine) {
    const fourth = sampleSubstatFast(tables, usedMask, rng);
    subIdxs[3] = fourth;
    subVals[3] = sampleTierRollValue(tables, fourth, rng);
  }
  const totalUpgradeRolls = isFourLine ? 5 : 4;
  let guaranteedHits = 0;
  for (let step = 0; step < totalUpgradeRolls; step++) {
    const needed = Math.max(0, guaranteedRolls - guaranteedHits);
    const upIdx = needed > 0 && (totalUpgradeRolls - step) <= needed ? rng.nextInt(2) : rng.nextInt(4);
    if (upIdx < 2) guaranteedHits += 1;
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng);
  }

  ledger.expSpent += tables.exp020;
  ledger.moraSpent += tables.exp020 * shared.moraPerExp;
  const { heuristic, constraintScore } = computeScalarScores(mainStatIdx, mainValue, subIdxs, subVals, tables, profile);
  if (heuristic > bestFarmedHeuristic[slotIdx]) bestFarmedHeuristic[slotIdx] = heuristic;
  const setKey = shared.relevantSetIds.has(shared.domainSetId) ? shared.domainSetId : '__off__';
  return materializeCompactPiece(pieceId, shared.domainSetId, setKey, slotIdx, mainStat, mainValue, heuristic, constraintScore, shared);
}

const makeEmptySlotRecord = (): Record<ArtifactSlot, number> => ({ flower: 0, plume: 0, sands: 0, goblet: 0, circlet: 0 });

function runFarmingEvolutionInternal(
  request: FarmingEvolutionRequest,
  progressTransform?: (p: { completed: number; total: number }) => { phase: string; completed: number; total: number; ratio: number },
): { result: FarmingEvolutionResult; finalDamages: number[] } {
  const tStart = performance.now();
  const maxRuns = Math.max(0, Math.floor(request.maxRuns));
  const trials = Math.max(1, Math.floor(request.trials ?? 600));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const rng = createSeededRng(request.seed ?? 20260418);

  const handle = createFastArtifactEvaluator({
    project: request.project, actorId: request.actorId, recordId: request.recordId, recordIds: request.recordIds,
    candidateSets: request.candidateSets, forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode,
  });
  if (!handle) throw new Error('Unable to initialize FastArtifactEvaluator for farming evolution.');

  const refEvaluator = getReferenceComboEvaluator(handle, request.setConstraint);
  const profile = computeSensitivityProfile(request, handle, refEvaluator);
  const tables = compileDropTables(request, profile);
  const relevantSetIds = collectRelevantSetIds(request, handle);
  const templates = buildPatternTemplates(handle, request.setConstraint, relevantSetIds);
  const checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  const reusableStats = new Float64Array(profile.statCount);
  const noArtEval = handle.prepareSetCombo({})?.evaluateStats(reusableStats);
  const noArtifactDamage = noArtEval?.pass ? noArtEval.score : 0;
  const baselineBySlot: (CompactPiece | null)[] = [null, null, null, null, null];
  const baselineTotalVec = new Float64Array(profile.statCount);
  let baselineActiveEvaluator: SetComboEvaluator | null = null;
  let baseDamage = noArtifactDamage;

  const toCompact = (p: FastArtifactPiece, isBaseline: boolean): CompactPiece => {
    const sIdx = slotToIndex(p.slot);
    const vec = buildPieceVec(p, profile.statIndexMap, profile.statCount);
    return {
      piece: p,
      setKey: relevantSetIds.has(p.setId) ? p.setId : '__off__',
      slotIdx: sIdx,
      vec,
      heuristic: dotProduct(vec, profile.heuristicWeights),
      constraintScore: profile.hasConstraints ? dotProduct(vec, profile.constraintWeights) : 0,
      isBaseline,
    };
  };

  if (request.startMode !== 'scratch' && request.currentPieces.length > 0) {
    for (const p of request.currentPieces) {
      const cp = toCompact(p, true);
      baselineBySlot[cp.slotIdx] = cp;
      for (let i = 0; i < profile.statCount; i++) baselineTotalVec[i] += cp.vec[i];
    }
    baselineActiveEvaluator = handle.prepareSetCombo(countActiveSets(request.currentPieces));
    if (baselineActiveEvaluator) {
      const c = baselineActiveEvaluator.evaluateStats(baselineTotalVec, request.statConstraints);
      if (c.pass) baseDamage = c.score;
      else {
        const u = baselineActiveEvaluator.evaluateStats(baselineTotalVec);
        baseDamage = u.pass ? u.score : noArtifactDamage;
      }
    }
  }

  const maxDamageKeep = 2;
  const seedPools: Map<string, CompactPiece[]>[] = Array.from({ length: 5 }, () => new Map());
  const seedBest: TrajectoryBest = { tier: 0, score: noArtifactDamage, pieces: [null, null, null, null, null], offPieceSlot: -1 };
  if (request.startMode === 'current-build') {
    for (let s = 0; s < 5; s++) {
      const bp = baselineBySlot[s];
      if (bp) { seedPools[s].set(bp.setKey, [bp]); seedBest.pieces[s] = bp; }
    }
    if (request.currentPieces.length > 0) {
      const evRes = evaluateComboArray(seedBest.pieces, handle, request.statConstraints, reusableStats, request.setConstraint);
      seedBest.tier = evRes.tier; seedBest.score = evRes.score;
      seedBest.offPieceSlot = findOffPieceSlot(seedBest.pieces, request.setConstraint);
    }
  } else if (request.startMode === 'current-inventory') {
    const combined: FastArtifactPiece[] = [...request.currentPieces];
    const seenIds = new Set(combined.map(p => p.id));
    for (const p of request.initialInventory ?? []) if (!seenIds.has(p.id)) { seenIds.add(p.id); combined.push(p); }
    for (const p of combined) {
      const sIdx = slotToIndex(p.slot);
      const compact = baselineBySlot[sIdx]?.piece.id === p.id ? baselineBySlot[sIdx]! : toCompact(p, false);
      let bucket = seedPools[sIdx].get(compact.setKey);
      if (!bucket) { bucket = []; seedPools[sIdx].set(compact.setKey, bucket); }
      if (insertIntoBucket(bucket, compact, maxDamageKeep, profile.hasConstraints)) {
        tryUpdateBestFromNewPiece(seedPools, compact, templates, handle, request.setConstraint, request.statConstraints, seedBest, reusableStats, profile.hasConstraints);
      }
    }
  }

  const cpCount = checkpoints.length, cpDamages: number[][] = Array.from({ length: cpCount }, () => []);
  const cpSlotReplaceCounts: number[][] = Array.from({ length: cpCount }, () => [0, 0, 0, 0, 0]);
  const cpFodderExpSum = new Float64Array(cpCount), cpExpSpentSum = new Float64Array(cpCount), cpMoraSpentSum = new Float64Array(cpCount);
  const finalOffPieceCounts = [0, 0, 0, 0, 0], marginalSlotGainSums = new Float64Array(5), currentBeatFarmedCounts = new Float64Array(5);

  const { probability, channel } = request;
  const targetSetProb = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const companionSetId = channel.companionSetId ?? '__other__', strongboxSetId = channel.strongboxSetId;
  const { doubleFiveStarProbability: doubleDropProb, fodderExpPerRun: fodderPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const { inputCount: strongboxInput, outputCount: strongboxOutput } = probability.strongbox;
  const elixirGuarantee = probability.elixir.guaranteedRolls;
  const allBaselinePresent = baselineBySlot.every(p => p !== null);
  const swappedFastScratch: FastArtifactPiece[] = allBaselinePresent ? baselineBySlot.map(p => p!.piece) : [];

  const shared: DropSimShared = {
    tables, profile, relevantSetIds, strategy: channel.strategy, domainSetId: channel.domainSetId,
    fiveStarBaseFodderExp: probability.enhancementExp.fiveStarBaseFodderExp,
    fodderRecycleRatio: probability.enhancementExp.fodderRecycleRatio,
    moraPerExp: probability.enhancementExp.moraPerExp,
    canStrongbox: Boolean(strongboxSetId), rng, subIdxs: new Int32Array(4), subVals: new Float64Array(4),
  };

  let pieceSeq = 0;
  let completedTrials = 0;

  for (let t = 0; t < trials; t++) {
    if (request.shouldAbort?.()) break;

    const pools: Map<string, CompactPiece[]>[] = seedPools.map(slotMap => {
      const cloned = new Map<string, CompactPiece[]>();
      for (const [k, arr] of slotMap.entries()) cloned.set(k, [...arr]);
      return cloned;
    });
    const best: TrajectoryBest = { tier: seedBest.tier, score: seedBest.score, pieces: [...seedBest.pieces], offPieceSlot: seedBest.offPieceSlot };
    const bestFarmedHeuristic = [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity];
    const ledger: TrialLedger = { fodderExpGained: 0, expSpent: 0, moraSpent: 0, strongboxBuffer: 0 };

    let cpIdx = 0;
    const recordCheckpoint = (): void => {
      cpDamages[cpIdx].push(best.score);
      for (let s = 0; s < 5; s++) {
        const p = best.pieces[s];
        const baseP = baselineBySlot[s];
        if (p && (!baseP || p.piece.id !== baseP.piece.id)) cpSlotReplaceCounts[cpIdx][s] += 1;
      }
      cpFodderExpSum[cpIdx] += ledger.fodderExpGained;
      cpExpSpentSum[cpIdx] += ledger.expSpent;
      cpMoraSpentSum[cpIdx] += ledger.moraSpent;
      cpIdx += 1;
    };
    while (cpIdx < cpCount && checkpoints[cpIdx] === 0) recordCheckpoint();

    const absorbFinishedPiece = (cand: CompactPiece | null): void => {
      if (!cand) return;
      let bucket = pools[cand.slotIdx].get(cand.setKey);
      if (!bucket) { bucket = []; pools[cand.slotIdx].set(cand.setKey, bucket); }
      const prevTop = bucket[0]?.heuristic ?? -Infinity;
      if (insertIntoBucket(bucket, cand, maxDamageKeep, profile.hasConstraints)) {
        if (profile.hasConstraints || cand.heuristic >= prevTop * 0.9 || bucket.length === 1) {
          tryUpdateBestFromNewPiece(pools, cand, templates, handle, request.setConstraint, request.statConstraints, best, reusableStats, profile.hasConstraints);
        }
      }
    };

    for (let r = 1; r <= maxRuns; r++) {
      ledger.fodderExpGained += fodderPerRun;
      const dropCount = 1 + (rng.next() < doubleDropProb ? 1 : 0);
      for (let d = 0; d < dropCount; d++) {
        const setId = rng.next() < targetSetProb ? channel.domainSetId : companionSetId;
        absorbFinishedPiece(simulateDroppedPiece(`sim-${t}-${pieceSeq++}`, setId, domainFourProb, shared, ledger, pools, bestFarmedHeuristic, maxDamageKeep));
      }
      while (strongboxSetId && ledger.strongboxBuffer >= strongboxInput) {
        ledger.strongboxBuffer -= strongboxInput;
        for (let o = 0; o < strongboxOutput; o++) {
          absorbFinishedPiece(simulateDroppedPiece(`sb-${t}-${pieceSeq++}`, strongboxSetId, strongboxFourProb, shared, ledger, pools, bestFarmedHeuristic, maxDamageKeep));
        }
      }
      if (channel.elixirSchedule && channel.elixirSchedule.everyRuns > 0 && r % channel.elixirSchedule.everyRuns === 0) {
        absorbFinishedPiece(simulateElixirCraft(`elx-${t}-${pieceSeq++}`, channel.elixirSchedule, best, elixirFourProb, elixirGuarantee, shared, ledger, bestFarmedHeuristic));
      }
      while (cpIdx < cpCount && checkpoints[cpIdx] === r) recordCheckpoint();
    }

    if (best.offPieceSlot >= 0 && best.offPieceSlot < 5) finalOffPieceCounts[best.offPieceSlot] += 1;

    for (let s = 0; s < 5; s++) {
      const basePiece = baselineBySlot[s];
      if (basePiece && basePiece.heuristic >= bestFarmedHeuristic[s] - 1e-12) currentBeatFarmedCounts[s] += 1;
      const endPiece = best.pieces[s];
      if (!endPiece || (basePiece && endPiece.piece.id === basePiece.piece.id)) continue;

      if (allBaselinePresent && basePiece) {
        let cand: CompactPiece | null = endPiece;
        let evalObj = baselineActiveEvaluator;
        if (endPiece.piece.setId !== basePiece.piece.setId) {
          swappedFastScratch[s] = endPiece.piece;
          if (!matchesSetConstraint(swappedFastScratch, request.setConstraint)) {
            cand = null;
            let bestCompScore = -Infinity;
            for (const bucket of pools[s].values()) {
              for (const item of bucket) {
                if (item.piece.id === basePiece.piece.id) continue;
                swappedFastScratch[s] = item.piece;
                if (matchesSetConstraint(swappedFastScratch, request.setConstraint) && item.heuristic > bestCompScore) {
                  bestCompScore = item.heuristic;
                  cand = item;
                }
              }
            }
            if (!cand) cand = endPiece;
          }
          swappedFastScratch[s] = cand.piece;
          evalObj = handle.prepareSetCombo(countActiveSets(swappedFastScratch));
          swappedFastScratch[s] = basePiece.piece;
        }
        if (cand && evalObj) {
          for (let i = 0; i < profile.statCount; i++) reusableStats[i] = baselineTotalVec[i] - basePiece.vec[i] + cand.vec[i];
          const evalRes = evalObj.evaluateStats(reusableStats);
          if (evalRes.pass && evalRes.score > baseDamage) marginalSlotGainSums[s] += evalRes.score - baseDamage;
        }
      } else {
        const swapped: (CompactPiece | null)[] = [...baselineBySlot];
        swapped[s] = endPiece;
        const evRes = evaluateComboArray(swapped, handle, undefined, reusableStats, { mode: 'any' });
        if (evRes.score > baseDamage) marginalSlotGainSums[s] += evRes.score - baseDamage;
      }
    }

    completedTrials += 1;
    if (request.onProgress && (completedTrials % 50 === 0 || completedTrials === trials)) {
      request.onProgress(
        progressTransform
          ? progressTransform({ completed: completedTrials, total: trials })
          : { phase: 'simulating', completed: completedTrials, total: trials, ratio: completedTrials / trials },
      );
    }
  }

  const denom = Math.max(1, completedTrials);
  const points: FarmingCheckpointPoint[] = checkpoints.map((runs, idx) => {
    const damages = cpDamages[idx], damageSummary = summarizeQuantiles(damages);
    const expectedGain = damages.length > 0 ? damageSummary.mean - baseDamage : 0;
    const expectedGainRatio = baseDamage > 0 ? expectedGain / baseDamage : 0;
    let zeroCount = 0;
    for (let i = 0; i < damages.length; i++) if (damages[i] <= baseDamage + 1e-9) zeroCount += 1;
    const resin = runs * probability.domainDrop.resinPerRun, cumFodder = cpFodderExpSum[idx] / denom, cumSpent = cpExpSpentSum[idx] / denom;
    return {
      runs, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain, expectedGainRatio,
      zeroGainProbability: damages.length > 0 ? zeroCount / damages.length : 1,
      slotReplaceRate: {
        flower: cpSlotReplaceCounts[idx][0] / denom, plume: cpSlotReplaceCounts[idx][1] / denom,
        sands: cpSlotReplaceCounts[idx][2] / denom, goblet: cpSlotReplaceCounts[idx][3] / denom, circlet: cpSlotReplaceCounts[idx][4] / denom,
      },
      cumulativeFodderExpGained: cumFodder, cumulativeExpSpent: cumSpent, netExpBalance: cumFodder - cumSpent,
      cumulativeMoraSpent: cpMoraSpentSum[idx] / denom,
    };
  });

  const finalDamages = cpCount > 0 ? cpDamages[cpCount - 1] : [];
  const finalGainHistogram = buildHistogram(finalDamages.map(d => d - baseDamage), 18);
  const lastPoint = points[points.length - 1];
  const slotMarginalGains = Array.from({ length: 5 }, (_, s) => marginalSlotGainSums[s] / denom);
  const totalMarginalGain = slotMarginalGains.reduce((acc, v) => acc + v, 0);
  const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
    slot, currentPieceId: baselineBySlot[s]?.piece.id ?? null,
    replaceProbabilityAtEnd: lastPoint ? lastPoint.slotReplaceRate[slot] : 0,
    marginalSlotGain: slotMarginalGains[s], weaknessShare: totalMarginalGain > 0 ? slotMarginalGains[s] / totalMarginalGain : 0,
    currentPercentile: baselineBySlot[s] ? currentBeatFarmedCounts[s] / denom : 0,
  }));
  const offPieceSlotRate = makeEmptySlotRecord();
  for (let s = 0; s < 5; s++) offPieceSlotRate[ARTIFACT_SLOTS[s]] = finalOffPieceCounts[s] / denom;
  return { result: { solverUsed: 'monte-carlo', baseDamage, trials: completedTrials, maxRuns, resinPerDay, points, finalGainHistogram, slotDiagnosis, offPieceSlotRate, elapsedMs: performance.now() - tStart }, finalDamages };
}

export { compareFarmingRoiAnalytic, simulateFarmingEvolutionAnalytic };

/** Simulate N-run artifact farming progression, EXP ledger, and slot weakness diagnosis. */
export function simulateFarmingEvolution(request: FarmingEvolutionRequest): FarmingEvolutionResult {
  if ((request.solver ?? 'analytic') === 'analytic') {
    return simulateFarmingEvolutionAnalytic(request);
  }
  return runFarmingEvolutionInternal(request).result;
}

/** Compare multiple farming/strongbox/elixir channels at a fixed run budget sorted by gain per 1000 resin. */
export function compareFarmingRoi(request: FarmingRoiCompareRequest): FarmingRoiCompareResult {
  if ((request.solver ?? 'analytic') === 'analytic') {
    return compareFarmingRoiAnalytic(request);
  }
  const tStart = performance.now();
  const runs = Math.max(0, Math.floor(request.runs));
  const resin = runs * request.probability.domainDrop.resinPerRun;
  const totalChannels = request.channels.length;
  const trialsPerChannel = Math.max(1, Math.floor(request.trials ?? 600));
  const sharedSeed = request.seed ?? 20260418;
  const entries: FarmingRoiCompareEntry[] = [];
  let baseDamage = 0;

  for (let cIdx = 0; cIdx < totalChannels; cIdx++) {
    if (request.shouldAbort?.()) break;
    const channel = request.channels[cIdx];
    const { result, finalDamages } = runFarmingEvolutionInternal(
      { ...request, channel, maxRuns: runs, checkpoints: runs > 0 ? [0, runs] : [0], trials: trialsPerChannel, seed: sharedSeed },
      request.onProgress ? ({ completed, total }) => {
        const globalTotal = totalChannels * total, globalCompleted = cIdx * total + completed;
        return { phase: `comparing:${channel.id}`, completed: globalCompleted, total: globalTotal, ratio: globalTotal > 0 ? globalCompleted / globalTotal : 1 };
      } : undefined,
    );

    if (cIdx === 0) baseDamage = result.baseDamage;
    const finalPoint = result.points[result.points.length - 1], n = finalDamages.length;
    let count2 = 0, count5 = 0;
    const thresh2 = result.baseDamage > 0 ? result.baseDamage * 1.02 : 1e-9;
    const thresh5 = result.baseDamage > 0 ? result.baseDamage * 1.05 : 1e-9;
    for (let i = 0; i < n; i++) {
      if (finalDamages[i] >= thresh2) count2 += 1;
      if (finalDamages[i] >= thresh5) count5 += 1;
    }

    const expectedGain = finalPoint ? finalPoint.expectedGain : 0;
    const expectedGainRatio = finalPoint ? finalPoint.expectedGainRatio : 0;
    entries.push({
      channelId: channel.id, label: channel.label, runs, resin, days: finalPoint ? finalPoint.days : 0,
      baseDamage: result.baseDamage, damage: finalPoint ? finalPoint.damage : summarizeQuantiles([]),
      expectedGain, expectedGainRatio,
      gainPer1000Resin: resin > 0 ? (expectedGain / resin) * 1000 : 0,
      gainRatioPer1000Resin: resin > 0 ? (expectedGainRatio / resin) * 1000 : 0,
      zeroGainProbability: finalPoint ? finalPoint.zeroGainProbability : 1,
      probGainAtLeast2Pct: n > 0 ? count2 / n : 0, probGainAtLeast5Pct: n > 0 ? count5 / n : 0,
      netExpBalance: finalPoint ? finalPoint.netExpBalance : 0,
      slotReplaceRate: finalPoint ? finalPoint.slotReplaceRate : makeEmptySlotRecord(),
      offPieceSlotRate: result.offPieceSlotRate, gainHistogram: result.finalGainHistogram,
    });
  }

  entries.sort((a, b) => b.gainPer1000Resin - a.gainPer1000Resin);
  return { solverUsed: 'monte-carlo', baseDamage, runs, resin, entries, elapsedMs: performance.now() - tStart };
}
