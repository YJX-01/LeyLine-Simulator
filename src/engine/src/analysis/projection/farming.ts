import type { FastArtifactPiece, FastTeamEvaluatorHandle, SetComboEvaluator, TeamComboEvaluator } from '../fast-evaluator';
import {
  MAX_DAMAGE_KEEP,
  aggregateTeamSlotDiagnosis,
  buildCheckpoints,
  chooseWeakestSlotWithGap,
  craftElixirPieceForSlot,
  evaluateComboArray,
  evaluateTeamBaseline,
  insertIntoBucket,
  levelDroppedPieceForSlot,
  pickWeakestSlot,
  prepareActorFarmingInit,
  sampleCdfIndex,
  summarizeMcCheckpoints,
  tryUpdateBestFromNewPiece,
  type CompactPiece,
} from './farming-projection';
import { runFarmingEvolutionAnalyticInternal, simulateFarmingEvolutionAnalytic, type AnalyticSingleActorReuse } from './farming-analytic';
import {
  ARTIFACT_SLOTS,
  buildHistogram,
  countActiveSets,
  createSeededRng,
  makeEmptySlotRecord,
  matchesSetConstraint,
  resolveActorName,
  slotToIndex,
  summarizeQuantiles,
  syncProjectWithActors,
} from './probability';
import type {
  ActorEvolutionBreakdown,
  ActorRoiContribution,
  FarmingEvolutionRequest,
  FarmingEvolutionResult,
  FarmingRoiCompareEntry,
  FarmingRoiCompareRequest,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  ProjectionActorSpec,
  ProjectionProgress,
  SlotWeaknessDiagnosis,
  WeightedValue,
} from './types';

const DEFAULT_SINGLE_MC_TRIALS = 600;
const DEFAULT_TEAM_MC_TRIALS = 400;

function runSingleActorMcInternal(
  request: FarmingEvolutionRequest,
  progressTransform?: (p: { completed: number; total: number }) => ProjectionProgress,
): { result: FarmingEvolutionResult; finalGainValues: WeightedValue[] } {
  const tStart = performance.now(), actor = request.actors[0];
  const maxRuns = Math.max(0, Math.floor(request.maxRuns)), trials = Math.max(1, Math.floor(request.trials ?? DEFAULT_SINGLE_MC_TRIALS));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const rng = createSeededRng(request.seed ?? 20260418), checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  const init = prepareActorFarmingInit(request, request.project, actor, request.startMode, request.channel, request.initialInventory);
  const { setConstraint, handle, profile, tables, relevantSetIds, templates, baselineBySlot, baselineTotalVec, baseDamage, seedPools, seedBest } = init;
  const reusableStats = new Float64Array(profile.statCount);
  const baselineActiveEval = request.startMode !== 'scratch' && actor.currentPieces.length > 0 ? handle.prepareSetCombo(countActiveSets(actor.currentPieces)) : null;
  const marginalEvalCache = new Map<string, SetComboEvaluator | null>();

  const cpCount = checkpoints.length, cpDamages: number[][] = Array.from({ length: cpCount }, () => []);
  const cpSlotReplaceCounts: number[][] = Array.from({ length: cpCount }, () => [0, 0, 0, 0, 0]);
  const cpFodderExpSum = new Float64Array(cpCount), cpExpSpentSum = new Float64Array(cpCount), cpMoraSpentSum = new Float64Array(cpCount);
  const finalOffCounts = [0, 0, 0, 0, 0], marginalSums = new Float64Array(5), beatFarmedCounts = new Float64Array(5);

  const { probability, channel } = request;
  const targetSetProb = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const companionSetId = channel.companionSetId ?? '__other__', strongboxSetId = channel.strongboxSetId;
  const { doubleFiveStarProbability: doubleDropProb, fodderExpPerRun: fodderPerRun, resinPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const { inputCount: strongboxInput, outputCount: strongboxOutput } = probability.strongbox;
  const elixirGuarantee = probability.elixir.guaranteedRolls, allBaselinePresent = baselineBySlot.every(p => p !== null);
  const swappedFast: FastArtifactPiece[] = allBaselinePresent ? baselineBySlot.map(p => p!.piece) : [];

  const cpMin: readonly [number, number, number, number] = [
    channel.strategy.checkpointMinUsefulRolls['8'],
    channel.strategy.checkpointMinUsefulRolls['12'],
    channel.strategy.checkpointMinUsefulRolls['16'],
    0,
  ];
  const shared: Parameters<typeof levelDroppedPieceForSlot>[5] = {
    tables, profile, relevantSetIds, strategy: channel.strategy, cpMin, domainSetId: channel.domainSetId,
    fiveStarBaseFodderExp: probability.enhancementExp.fiveStarBaseFodderExp,
    fodderRecycleRatio: probability.enhancementExp.fodderRecycleRatio,
    moraPerExp: probability.enhancementExp.moraPerExp,
    canStrongbox: Boolean(strongboxSetId), rng, subIdxs: new Int32Array(4), subVals: new Float64Array(4),
  };

  let pieceSeq = 0, completedTrials = 0;
  for (let t = 0; t < trials; t++) {
    if (request.shouldAbort?.()) break;
    const pools = seedPools.map(slotMap => {
      const c = new Map<string, CompactPiece[]>();
      for (const [k, arr] of slotMap.entries()) c.set(k, [...arr]);
      return c;
    });
    const best = { tier: seedBest.tier, score: seedBest.score, pieces: [...seedBest.pieces], offPieceSlot: seedBest.offPieceSlot };
    const bestFarmed = [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity];
    const ledger = { fodderExpGained: 0, expSpent: 0, moraSpent: 0, strongboxBuffer: 0 };

    let cpIdx = 0;
    const recordCp = (): void => {
      cpDamages[cpIdx].push(best.score);
      for (let s = 0; s < 5; s++) if (best.pieces[s] && (!baselineBySlot[s] || best.pieces[s]!.piece.id !== baselineBySlot[s]!.piece.id)) cpSlotReplaceCounts[cpIdx][s] += 1;
      cpFodderExpSum[cpIdx] += ledger.fodderExpGained;
      cpExpSpentSum[cpIdx] += ledger.expSpent;
      cpMoraSpentSum[cpIdx] += ledger.moraSpent;
      cpIdx += 1;
    };
    while (cpIdx < cpCount && checkpoints[cpIdx] === 0) recordCp();

    const absorb = (cand: CompactPiece | null): void => {
      if (!cand) return;
      let bucket = pools[cand.slotIdx].get(cand.setKey);
      if (!bucket) {
        bucket = [];
        pools[cand.slotIdx].set(cand.setKey, bucket);
      }
      const prevTop = bucket[0]?.heuristic ?? -Infinity;
      if (insertIntoBucket(bucket, cand, MAX_DAMAGE_KEEP, profile.hasConstraints) && (profile.hasConstraints || cand.heuristic >= prevTop * 0.99 || bucket.length === 1)) {
        tryUpdateBestFromNewPiece(pools, cand, templates, handle, setConstraint, actor.statConstraints, best, reusableStats, profile.hasConstraints);
      }
    };
    const nextSimId = (): string => `sim-${t}-${pieceSeq++}`;
    const nextSbId = (): string => `sb-${t}-${pieceSeq++}`;
    const drop = (nextId: () => string, setId: string, p4: number): void => {
      const sIdx = rng.nextInt(5), mIdx = sampleCdfIndex(tables.slotMainCdf[sIdx], rng.nextFloat());
      absorb(levelDroppedPieceForSlot(nextId, setId, p4, sIdx, mIdx, shared, ledger, pools, bestFarmed));
    };

    for (let r = 1; r <= maxRuns; r++) {
      ledger.fodderExpGained += fodderPerRun;
      const dropCount = 1 + (rng.nextFloat() < doubleDropProb ? 1 : 0);
      for (let d = 0; d < dropCount; d++) drop(nextSimId, rng.nextFloat() < targetSetProb ? channel.domainSetId : companionSetId, domainFourProb);
      while (strongboxSetId && ledger.strongboxBuffer >= strongboxInput) {
        ledger.strongboxBuffer -= strongboxInput;
        for (let o = 0; o < strongboxOutput; o++) drop(nextSbId, strongboxSetId, strongboxFourProb);
      }
      if (channel.elixirSchedule && channel.elixirSchedule.everyRuns > 0 && r % channel.elixirSchedule.everyRuns === 0) {
        const sIdx = channel.elixirSchedule.slot === 'auto-weakest' ? chooseWeakestSlotWithGap(best.pieces, profile).slotIdx : slotToIndex(channel.elixirSchedule.slot);
        absorb(craftElixirPieceForSlot(`elx-${t}-${pieceSeq++}`, sIdx, channel.domainSetId, channel.elixirSchedule, elixirFourProb, elixirGuarantee, shared, ledger, bestFarmed));
      }
      while (cpIdx < cpCount && checkpoints[cpIdx] === r) recordCp();
    }

    if (best.offPieceSlot >= 0 && best.offPieceSlot < 5) finalOffCounts[best.offPieceSlot] += 1;
    for (let s = 0; s < 5; s++) {
      const basePiece = baselineBySlot[s], endPiece = best.pieces[s];
      if (basePiece && basePiece.heuristic >= bestFarmed[s] - 1e-12) beatFarmedCounts[s] += 1;
      if (!endPiece || (basePiece && endPiece.piece.id === basePiece.piece.id)) continue;
      if (allBaselinePresent && basePiece) {
        let cand: CompactPiece | null = endPiece, evalObj = baselineActiveEval;
        if (endPiece.piece.setId !== basePiece.piece.setId) {
          swappedFast[s] = endPiece.piece;
          if (!matchesSetConstraint(swappedFast, setConstraint)) {
            cand = null;
            let bestScore = -Infinity;
            for (const bucket of pools[s].values()) for (const item of bucket) {
              if (item.piece.id === basePiece.piece.id) continue;
              swappedFast[s] = item.piece;
              if (matchesSetConstraint(swappedFast, setConstraint) && item.heuristic > bestScore) {
                bestScore = item.heuristic;
                cand = item;
              }
            }
            if (!cand) cand = endPiece;
          }
          swappedFast[s] = cand.piece;
          const activeSets = countActiveSets(swappedFast);
          const activeKey = Object.entries(activeSets).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}:${v}`).join('|');
          if (marginalEvalCache.has(activeKey)) {
            evalObj = marginalEvalCache.get(activeKey)!;
          } else {
            evalObj = handle.prepareSetCombo(activeSets);
            marginalEvalCache.set(activeKey, evalObj);
          }
          swappedFast[s] = basePiece.piece;
        }
        if (cand && evalObj) {
          for (let i = 0; i < profile.statCount; i++) reusableStats[i] = baselineTotalVec[i] - basePiece.vec[i] + cand.vec[i];
          const res = evalObj.evaluateStats(reusableStats);
          if (res.pass && res.score > baseDamage) marginalSums[s] += res.score - baseDamage;
        }
      } else {
        const swapped: (CompactPiece | null)[] = [...baselineBySlot];
        swapped[s] = endPiece;
        const ev = evaluateComboArray(swapped, handle, undefined, reusableStats, { mode: 'any' });
        if (ev.score > baseDamage) marginalSums[s] += ev.score - baseDamage;
      }
    }
    completedTrials += 1;
    if (request.onProgress && (completedTrials % 50 === 0 || completedTrials === trials)) {
      request.onProgress(progressTransform ? progressTransform({ completed: completedTrials, total: trials }) : { phase: 'simulating', completed: completedTrials, total: trials, ratio: completedTrials / trials });
    }
  }

  const denom = Math.max(1, completedTrials);
  const points = summarizeMcCheckpoints(checkpoints, cpDamages, cpSlotReplaceCounts, cpFodderExpSum, cpExpSpentSum, cpMoraSpentSum, denom, baseDamage, resinPerRun, resinPerDay);
  const finalDamages = cpCount > 0 ? cpDamages[cpCount - 1] : [], lastPoint = points[points.length - 1];
  const slotMarginals = Array.from({ length: 5 }, (_, s) => marginalSums[s] / denom), totalMarginal = slotMarginals.reduce((a, b) => a + b, 0);
  const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
    slot, currentPieceId: baselineBySlot[s]?.piece.id ?? null, replaceProbabilityAtEnd: lastPoint ? lastPoint.slotReplaceRate[slot] : 0,
    marginalSlotGain: slotMarginals[s], weaknessShare: totalMarginal > 0 ? slotMarginals[s] / totalMarginal : 0,
    currentPercentile: baselineBySlot[s] ? beatFarmedCounts[s] / denom : 0,
  }));
  const offPieceSlotRate = makeEmptySlotRecord();
  for (let s = 0; s < 5; s++) offPieceSlotRate[ARTIFACT_SLOTS[s]] = finalOffCounts[s] / denom;
  const actorBreakdowns: ActorEvolutionBreakdown[] = [{
    actorId: actor.actorId, actorName: resolveActorName(request.project, actor),
    expectedGain: lastPoint ? Math.max(0, lastPoint.expectedGain) : 0, expectedGainRatio: lastPoint ? lastPoint.expectedGainRatio : 0,
    contributionShare: 1, replaceProbabilityAtEnd: lastPoint ? Math.min(1, Math.max(0, 1 - lastPoint.zeroGainProbability)) : 0,
    slotDiagnosis, weakestSlot: pickWeakestSlot(slotDiagnosis),
  }];
  const invN = finalDamages.length > 0 ? 1 / finalDamages.length : 1;
  return {
    result: {
      solverUsed: 'monte-carlo', baseDamage, trials: completedTrials, maxRuns, resinPerDay, points,
      finalGainHistogram: buildHistogram(finalDamages.map(d => d - baseDamage), 18),
      slotDiagnosis, offPieceSlotRate, actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    finalGainValues: finalDamages.length > 0 ? finalDamages.map(d => ({ value: d - baseDamage, probability: invN })) : [{ value: 0, probability: 1 }],
  };
}

function evaluateJointTeamPieces(
  teamHandle: FastTeamEvaluatorHandle,
  actors: readonly ProjectionActorSpec[],
  bests: readonly { tier: number; score: number; pieces: (CompactPiece | null)[]; offPieceSlot: number }[],
  fallbackEval: TeamComboEvaluator | null,
): number {
  const setCountsByActor: Record<string, Record<string, number>> = {}, piecesByActor: FastArtifactPiece[][] = [];
  for (let a = 0; a < actors.length; a++) {
    const pieces: FastArtifactPiece[] = [];
    for (let s = 0; s < 5; s++) if (bests[a].pieces[s]) pieces.push(bests[a].pieces[s]!.piece);
    piecesByActor.push(pieces);
    setCountsByActor[actors[a].actorId] = countActiveSets(pieces);
  }
  const combo = teamHandle.prepareTeamSetCombos(setCountsByActor) ?? fallbackEval;
  if (!combo) return 0;
  const res = combo.evaluateTeamPieces(piecesByActor, actors.map(a => a.statConstraints));
  if (res.pass) return res.score;
  const raw = combo.evaluateTeamPieces(piecesByActor);
  return raw.pass ? raw.score : 0;
}

function runTeamMcInternal(
  request: FarmingEvolutionRequest,
  progressTransform?: (p: { completed: number; total: number }) => ProjectionProgress,
): { result: FarmingEvolutionResult; finalGainValues: WeightedValue[] } {
  const tStart = performance.now(), maxRuns = Math.max(0, Math.floor(request.maxRuns));
  const trials = Math.max(1, Math.floor(request.trials ?? DEFAULT_TEAM_MC_TRIALS));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const rng = createSeededRng(request.seed ?? 20260418), checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  const { teamHandle, baseDamage } = evaluateTeamBaseline(request, request.actors, request.startMode === 'scratch');
  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets, request.startMode === 'scratch');
  const actorStates = request.actors.map(actor => {
    const otherEq = new Set<string>();
    for (const o of request.actors) if (o.actorId !== actor.actorId) for (const p of o.currentPieces) otherEq.add(p.id);
    return prepareActorFarmingInit(request, syncedProject, actor, request.startMode, request.channel, request.initialInventory?.filter(p => !otherEq.has(p.id)));
  });
  const actorCount = actorStates.length;
  const fallbackTeamEval = teamHandle.prepareTeamSetCombos(Object.fromEntries(request.actors.map(a => [a.actorId, {}])));

  const { probability, channel } = request, pDomain = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const companionSetId = channel.companionSetId ?? '__other__', strongboxSetId = channel.strongboxSetId, canStrongbox = Boolean(strongboxSetId);
  const { doubleFiveStarProbability: doubleDropProb, fodderExpPerRun: fodderPerRun, resinPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const { inputCount: strongboxInput, outputCount: strongboxOutput } = probability.strongbox;
  const { fiveStarBaseFodderExp, fodderRecycleRatio, moraPerExp } = probability.enhancementExp, elixirGuarantee = probability.elixir.guaranteedRolls;

  const cpCount = checkpoints.length, cpDamages: number[][] = Array.from({ length: cpCount }, () => []);
  const cpSlotReplaceCounts: number[][] = Array.from({ length: cpCount }, () => [0, 0, 0, 0, 0]);
  const cpFodderExpSum = new Float64Array(cpCount), cpExpSpentSum = new Float64Array(cpCount), cpMoraSpentSum = new Float64Array(cpCount);
  const actorGainSums = new Float64Array(actorCount), actorEndAnyReplaced = new Float64Array(actorCount);
  const actorSlotReplaceCounts = Array.from({ length: actorCount }, () => new Float64Array(5));
  const actorSlotMarginalSums = Array.from({ length: actorCount }, () => new Float64Array(5));
  const actorBeatFarmedCounts = Array.from({ length: actorCount }, () => new Float64Array(5));
  const finalOffCounts = [0, 0, 0, 0, 0];

  const reusableActorStats = actorStates.map(st => new Float64Array(st.profile.statCount));
  const subIdxs = new Int32Array(4), subVals = new Float64Array(4);
  const cpMin: readonly [number, number, number, number] = [
    channel.strategy.checkpointMinUsefulRolls['8'],
    channel.strategy.checkpointMinUsefulRolls['12'],
    channel.strategy.checkpointMinUsefulRolls['16'],
    0,
  ];
  const sharedByActor: Parameters<typeof levelDroppedPieceForSlot>[5][] = actorStates.map(st => ({
    tables: st.tables, profile: st.profile, relevantSetIds: st.relevantSetIds, strategy: channel.strategy, cpMin,
    domainSetId: channel.domainSetId, fiveStarBaseFodderExp, fodderRecycleRatio, moraPerExp, canStrongbox, rng, subIdxs, subVals,
  }));

  let pieceSeq = 0, completedTrials = 0;
  for (let t = 0; t < trials; t++) {
    if (request.shouldAbort?.()) break;
    const poolsByActor = actorStates.map(st => st.seedPools.map(m => {
      const c = new Map<string, CompactPiece[]>();
      for (const [k, arr] of m.entries()) c.set(k, [...arr]);
      return c;
    }));
    const bests = actorStates.map(st => ({ ...st.seedBest, pieces: [...st.seedBest.pieces] }));
    const bestFarmed = actorStates.map(() => [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity]);
    const ledger = { fodderExpGained: 0, expSpent: 0, moraSpent: 0, strongboxBuffer: 0 };
    const actorTrialGain = new Float64Array(actorCount);

    let teamScore = request.startMode === 'current-build' ? baseDamage : evaluateJointTeamPieces(teamHandle, request.actors, bests, fallbackTeamEval);
    if (request.startMode === 'current-inventory' && teamScore > baseDamage) {
      const initDelta = teamScore - baseDamage;
      const weights = actorStates.map((st, a) => ARTIFACT_SLOTS.reduce((acc, _, s) => acc + Math.max(0, (bests[a].pieces[s]?.heuristic ?? 0) - (st.baselineBySlot[s]?.heuristic ?? 0)), 0));
      const wSum = weights.reduce((a, b) => a + b, 0);
      for (let a = 0; a < actorCount; a++) actorTrialGain[a] += wSum > 0 ? initDelta * (weights[a] / wSum) : initDelta / actorCount;
    }

    let cpIdx = 0;
    const recordCp = (): void => {
      cpDamages[cpIdx].push(teamScore);
      for (let a = 0; a < actorCount; a++) for (let s = 0; s < 5; s++) {
        const p = bests[a].pieces[s], baseP = actorStates[a].baselineBySlot[s];
        if (p && (!baseP || p.piece.id !== baseP.piece.id)) cpSlotReplaceCounts[cpIdx][s] += 1 / actorCount;
      }
      cpFodderExpSum[cpIdx] += ledger.fodderExpGained;
      cpExpSpentSum[cpIdx] += ledger.expSpent;
      cpMoraSpentSum[cpIdx] += ledger.moraSpent;
      cpIdx += 1;
    };
    while (cpIdx < cpCount && checkpoints[cpIdx] === 0) recordCp();

    const absorbForActor = (actorIdx: number, cand: CompactPiece): void => {
      const st = actorStates[actorIdx];
      let bucket = poolsByActor[actorIdx][cand.slotIdx].get(cand.setKey);
      if (!bucket) {
        bucket = [];
        poolsByActor[actorIdx][cand.slotIdx].set(cand.setKey, bucket);
      }
      const prevTop = bucket[0]?.heuristic ?? -Infinity;
      if (!insertIntoBucket(bucket, cand, MAX_DAMAGE_KEEP, st.profile.hasConstraints)) return;
      if (st.profile.hasConstraints || cand.heuristic >= prevTop * 0.9 || bucket.length === 1) {
        const prevId = bests[actorIdx].pieces[cand.slotIdx]?.piece.id;
        tryUpdateBestFromNewPiece(poolsByActor[actorIdx], cand, st.templates, st.handle, st.setConstraint, st.spec.statConstraints, bests[actorIdx], reusableActorStats[actorIdx], st.profile.hasConstraints);
        if (bests[actorIdx].pieces[cand.slotIdx]?.piece.id !== prevId) {
          const nextScore = evaluateJointTeamPieces(teamHandle, request.actors, bests, fallbackTeamEval);
          if (nextScore > teamScore + 1e-12) {
            actorTrialGain[actorIdx] += nextScore - teamScore;
            teamScore = nextScore;
          }
        }
      }
    };

    const nextTeamSimId = (): string => `tsim-${t}-${pieceSeq++}`;
    const nextTeamSbId = (): string => `tsb-${t}-${pieceSeq++}`;
    const routeDrop = (nextId: () => string, setId: string, p4: number): void => {
      const eligible: number[] = [];
      for (let a = 0; a < actorCount; a++) if (actorStates[a].targetSets.has(setId)) eligible.push(a);
      if (eligible.length === 0) {
        if (canStrongbox) {
          ledger.strongboxBuffer += 1;
          return;
        }
        for (let a = 0; a < actorCount; a++) eligible.push(a);
      }
      const slotIdx = rng.nextInt(5), mainIdx = sampleCdfIndex(actorStates[eligible[0]].tables.slotMainCdf[slotIdx], rng.nextFloat());
      let chosen = eligible[0];
      if (eligible.length > 1) {
        let bestProxy = -Infinity;
        for (const a of eligible) {
          const st = actorStates[a];
          if (st.tables.slotMainUseful[slotIdx][mainIdx] === 0) continue;
          const mIdx = st.tables.slotMainStatIndices[slotIdx][mainIdx];
          const mainH = mIdx >= 0 ? st.profile.heuristicWeights[mIdx] * st.tables.slotMainValues[slotIdx][mainIdx] : 0;
          const proxy = mainH + (st.profile.substatRollGains.get(st.profile.topSubstats[0]) ?? 0) * 3 - (bests[a].pieces[slotIdx]?.heuristic ?? 0);
          if (proxy > bestProxy) {
            bestProxy = proxy;
            chosen = a;
          }
        }
      }
      const fin = levelDroppedPieceForSlot(nextId, setId, p4, slotIdx, mainIdx, sharedByActor[chosen], ledger, poolsByActor[chosen], bestFarmed[chosen]);
      if (fin) absorbForActor(chosen, fin);
    };

    for (let r = 1; r <= maxRuns; r++) {
      ledger.fodderExpGained += fodderPerRun;
      const dropCount = 1 + (rng.nextFloat() < doubleDropProb ? 1 : 0);
      for (let d = 0; d < dropCount; d++) routeDrop(nextTeamSimId, rng.nextFloat() < pDomain ? channel.domainSetId : companionSetId, domainFourProb);
      while (strongboxSetId && ledger.strongboxBuffer >= strongboxInput) {
        ledger.strongboxBuffer -= strongboxInput;
        for (let o = 0; o < strongboxOutput; o++) routeDrop(nextTeamSbId, strongboxSetId, strongboxFourProb);
      }
      if (channel.elixirSchedule && channel.elixirSchedule.everyRuns > 0 && r % channel.elixirSchedule.everyRuns === 0) {
        const allowed = channel.elixirSchedule.slot === 'auto-weakest' ? undefined : [slotToIndex(channel.elixirSchedule.slot)];
        let bestA = 0, bestS = 0, bestG = -Infinity;
        for (let a = 0; a < actorCount; a++) {
          const picked = chooseWeakestSlotWithGap(bests[a].pieces, actorStates[a].profile, allowed);
          if (picked.gap > bestG) {
            bestG = picked.gap;
            bestA = a;
            bestS = picked.slotIdx;
          }
        }
        const setId = [...actorStates[bestA].targetSets][0] ?? channel.domainSetId;
        absorbForActor(bestA, craftElixirPieceForSlot(`telx-${t}-${pieceSeq++}`, bestS, setId, channel.elixirSchedule, elixirFourProb, elixirGuarantee, sharedByActor[bestA], ledger, bestFarmed[bestA]));
      }
      while (cpIdx < cpCount && checkpoints[cpIdx] === r) recordCp();
    }

    for (let a = 0; a < actorCount; a++) {
      actorGainSums[a] += actorTrialGain[a];
      if (bests[a].offPieceSlot >= 0 && bests[a].offPieceSlot < 5) finalOffCounts[bests[a].offPieceSlot] += 1 / actorCount;
      let anyRep = false;
      for (let s = 0; s < 5; s++) {
        const basePiece = actorStates[a].baselineBySlot[s], endPiece = bests[a].pieces[s];
        if (basePiece && basePiece.heuristic >= bestFarmed[a][s] - 1e-12) actorBeatFarmedCounts[a][s] += 1;
        if (!endPiece || (basePiece && endPiece.piece.id === basePiece.piece.id)) continue;
        anyRep = true;
        actorSlotReplaceCounts[a][s] += 1;
        const baseBests = actorStates.map((other, idx) => ({ ...bests[idx], pieces: other.baselineBySlot.some(Boolean) ? [...other.baselineBySlot] : [...bests[idx].pieces] }));
        baseBests[a].pieces[s] = endPiece;
        const sw = evaluateJointTeamPieces(teamHandle, request.actors, baseBests, fallbackTeamEval);
        if (sw > baseDamage) actorSlotMarginalSums[a][s] += sw - baseDamage;
      }
      if (anyRep) actorEndAnyReplaced[a] += 1;
    }
    completedTrials += 1;
    if (request.onProgress && (completedTrials % 40 === 0 || completedTrials === trials)) {
      request.onProgress(progressTransform ? progressTransform({ completed: completedTrials, total: trials }) : { phase: 'simulating-team', completed: completedTrials, total: trials, ratio: completedTrials / trials });
    }
  }

  const denom = Math.max(1, completedTrials);
  const points = summarizeMcCheckpoints(checkpoints, cpDamages, cpSlotReplaceCounts, cpFodderExpSum, cpExpSpentSum, cpMoraSpentSum, denom, baseDamage, resinPerRun, resinPerDay);
  const finalDamages = cpCount > 0 ? cpDamages[cpCount - 1] : [];
  const rawGains = actorStates.map((_, a) => Math.max(0, actorGainSums[a] / denom)), totalGain = rawGains.reduce((a, b) => a + b, 0);
  const actorBreakdowns: ActorEvolutionBreakdown[] = actorStates.map((st, a) => {
    const marginals = Array.from({ length: 5 }, (_, s) => actorSlotMarginalSums[a][s] / denom), totalM = marginals.reduce((x, y) => x + y, 0);
    const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
      slot, currentPieceId: st.baselineBySlot[s]?.piece.id ?? null, replaceProbabilityAtEnd: actorSlotReplaceCounts[a][s] / denom,
      marginalSlotGain: marginals[s], weaknessShare: totalM > 0 ? marginals[s] / totalM : 0,
      currentPercentile: st.baselineBySlot[s] ? actorBeatFarmedCounts[a][s] / denom : 0,
    }));
    return {
      actorId: st.spec.actorId, actorName: resolveActorName(request.project, st.spec), expectedGain: rawGains[a],
      expectedGainRatio: baseDamage > 0 ? rawGains[a] / baseDamage : 0, contributionShare: totalGain > 0 ? rawGains[a] / totalGain : 1 / actorCount,
      replaceProbabilityAtEnd: actorEndAnyReplaced[a] / denom, slotDiagnosis, weakestSlot: pickWeakestSlot(slotDiagnosis),
    };
  });
  const offPieceSlotRate = makeEmptySlotRecord();
  for (let s = 0; s < 5; s++) offPieceSlotRate[ARTIFACT_SLOTS[s]] = finalOffCounts[s] / denom;
  const invN = finalDamages.length > 0 ? 1 / finalDamages.length : 1;
  return {
    result: {
      solverUsed: 'monte-carlo', baseDamage, trials: completedTrials, maxRuns, resinPerDay, points,
      finalGainHistogram: buildHistogram(finalDamages.map(d => d - baseDamage), 18),
      slotDiagnosis: aggregateTeamSlotDiagnosis(actorBreakdowns), offPieceSlotRate, actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    finalGainValues: finalDamages.length > 0 ? finalDamages.map(d => ({ value: d - baseDamage, probability: invN })) : [{ value: 0, probability: 1 }],
  };
}

export { simulateFarmingEvolutionAnalytic };

/** Simulate N-run artifact farming progression (single-actor or multi-actor team) using analytic FORM or Monte Carlo solver. */
export function simulateFarmingEvolution(request: FarmingEvolutionRequest): FarmingEvolutionResult {
  if (request.actors.length === 0) throw new Error('Farming evolution requires at least one actor.');
  if ((request.solver ?? 'analytic') === 'analytic') return simulateFarmingEvolutionAnalytic(request);
  return request.actors.length === 1 ? runSingleActorMcInternal(request).result : runTeamMcInternal(request).result;
}

/** Compare multiple farming/strongbox/elixir channels (single-actor or team) sorted by gain per 1000 resin descending. */
export function compareFarmingRoi(request: FarmingRoiCompareRequest): FarmingRoiCompareResult {
  if (request.actors.length === 0) throw new Error('Farming ROI comparison requires at least one actor.');
  const tStart = performance.now(), solver: FarmingSolverMode = request.solver ?? 'analytic';
  const runs = Math.max(0, Math.floor(request.runs)), resin = runs * request.probability.domainDrop.resinPerRun;
  const totalChannels = request.channels.length, trials = Math.max(1, Math.floor(request.trials ?? (request.actors.length === 1 ? DEFAULT_SINGLE_MC_TRIALS : DEFAULT_TEAM_MC_TRIALS)));
  const sharedSeed = request.seed ?? 20260418, entries: FarmingRoiCompareEntry[] = [];
  let baseDamage = 0;
  let analyticReuse: AnalyticSingleActorReuse | undefined;

  for (let cIdx = 0; cIdx < totalChannels; cIdx++) {
    if (request.shouldAbort?.()) break;
    const channel = request.channels[cIdx];
    const evoReq: FarmingEvolutionRequest = { ...request, channel, maxRuns: runs, checkpoints: runs > 0 ? [0, runs] : [0], trials, seed: sharedSeed };
    const progressFn = request.onProgress ? ({ completed, total }: { completed: number; total: number }): ProjectionProgress => ({
      phase: `comparing:${channel.id}`, completed: cIdx * total + completed, total: totalChannels * total,
      ratio: totalChannels * total > 0 ? (cIdx * total + completed) / (totalChannels * total) : 1,
    }) : undefined;

    let result: FarmingEvolutionResult, finalGainValues: WeightedValue[];
    if (solver === 'analytic') {
      const out = runFarmingEvolutionAnalyticInternal(evoReq, analyticReuse);
      result = out.result;
      finalGainValues = out.finalGainValues;
      analyticReuse = out.singleActorReuse;
      request.onProgress?.({ phase: `comparing:${channel.id}`, completed: cIdx + 1, total: totalChannels, ratio: (cIdx + 1) / totalChannels });
    } else {
      const out = request.actors.length === 1 ? runSingleActorMcInternal(evoReq, progressFn) : runTeamMcInternal(evoReq, progressFn);
      result = out.result;
      finalGainValues = out.finalGainValues;
    }
    if (cIdx === 0) baseDamage = result.baseDamage;

    const finalPoint = result.points[result.points.length - 1];
    const thresh2 = result.baseDamage > 0 ? result.baseDamage * 0.02 : 1e-9, thresh5 = result.baseDamage > 0 ? result.baseDamage * 0.05 : 1e-9;
    let prob2 = 0, prob5 = 0;
    for (const item of finalGainValues) {
      if (item.value >= thresh2 - 1e-12) prob2 += item.probability;
      if (item.value >= thresh5 - 1e-12) prob5 += item.probability;
    }
    const expectedGain = finalPoint ? finalPoint.expectedGain : 0, expectedGainRatio = finalPoint ? finalPoint.expectedGainRatio : 0;
    const actorContributions: ActorRoiContribution[] = result.actorBreakdowns.map(b => ({
      actorId: b.actorId, actorName: b.actorName, expectedGain: b.expectedGain, expectedGainRatio: b.expectedGainRatio, contributionShare: b.contributionShare,
    }));

    entries.push({
      channelId: channel.id, label: channel.label,
      damage: finalPoint ? finalPoint.damage : summarizeQuantiles([]), expectedGain, expectedGainRatio,
      gainPer1000Resin: resin > 0 ? (expectedGain / resin) * 1000 : 0, gainRatioPer1000Resin: resin > 0 ? (expectedGainRatio / resin) * 1000 : 0,
      zeroGainProbability: finalPoint ? finalPoint.zeroGainProbability : 1,
      probGainAtLeast2Pct: Math.min(1, Math.max(0, prob2)), probGainAtLeast5Pct: Math.min(1, Math.max(0, prob5)),
      netExpBalance: finalPoint ? finalPoint.netExpBalance : 0,
      slotReplaceRate: finalPoint ? finalPoint.slotReplaceRate : makeEmptySlotRecord(),
      offPieceSlotRate: result.offPieceSlotRate, actorContributions, gainHistogram: result.finalGainHistogram,
    });
  }
  entries.sort((a, b) => b.gainPer1000Resin - a.gainPer1000Resin || b.expectedGain - a.expectedGain);
  return { solverUsed: solver, baseDamage, runs, resin, entries, elapsedMs: performance.now() - tStart };
}
