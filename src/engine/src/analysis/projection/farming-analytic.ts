import type { Project } from '@leyline/schema';
import type { FastArtifactPiece } from '../fast-evaluator';
import {
  MAX_DAMAGE_KEEP,
  aggregateTeamSlotDiagnosis,
  averageOffPieceRates,
  buildCheckpoints,
  chooseWeakestSlotWithGap,
  evaluateTeamBaseline,
  maskForMainStat,
  pickWeakestSlot,
  prepareActorFarmingInit,
  resolveActorSetConstraint,
  resolveActorTargetSets,
  type SensitivityProfile,
} from './farming-projection';
import {
  ARTIFACT_SLOTS,
  averageSubstatRollValue,
  buildWeightedHistogram,
  computeSequentialGuaranteeDistribution,
  convolveGainPmfs,
  makeEmptySlotRecord,
  resolveActorName,
  slotToIndex,
  summarizeWeightedQuantiles,
  syncProjectWithActors,
} from './probability';
import type {
  ActorEvolutionBreakdown,
  FarmingChannelConfig,
  FarmingCheckpointPoint,
  FarmingEvolutionRequest,
  FarmingEvolutionResult,
  FarmingStartMode,
  ProjectionActorSpec,
  ProjectionEvaluationContext,
  SlotWeaknessDiagnosis,
  WeightedValue,
} from './types';

const GRID_BINS = 160;
const CONV_BINS = 220;
const INITIAL_MASK_CACHE = new Map<string, { masks3: Map<number, number>; masks4: Map<number, number> }>();

function interpolateCdf(cdf: Float64Array, maxScore: number, x: number): number {
  if (x <= 0) return cdf[0];
  if (x >= maxScore) return 1;
  const pos = (x / maxScore) * GRID_BINS, lo = Math.floor(pos), hi = Math.min(GRID_BINS, lo + 1), frac = pos - lo;
  return cdf[lo] * (1 - frac) + cdf[hi] * frac;
}

function depositScoreMass(grid: Float64Array, maxScore: number, mean: number, variance: number, prob: number): void {
  if (!(prob > 0)) return;
  const dx = maxScore / GRID_BINS;
  if (!(dx > 0)) { grid[0] += prob; return; }
  const centerPos = Math.max(0, Math.min(maxScore, mean)) / dx;
  if (variance <= (dx * 0.35) ** 2) {
    const lo = Math.min(GRID_BINS, Math.max(0, Math.floor(centerPos))), hi = Math.min(GRID_BINS, lo + 1), frac = centerPos - lo;
    grid[lo] += prob * (1 - frac); grid[hi] += prob * frac;
    return;
  }
  const varBins = variance / (dx * dx), radius = Math.min(10, Math.max(1, Math.ceil(2.6 * Math.sqrt(varBins))));
  const cIdx = Math.round(centerPos), start = Math.max(0, cIdx - radius), end = Math.min(GRID_BINS, cIdx + radius);
  let wSum = 0;
  for (let i = start; i <= end; i++) wSum += Math.exp((-0.5 * (i - centerPos) ** 2) / varBins);
  if (!(wSum > 0)) { grid[Math.min(GRID_BINS, Math.max(0, cIdx))] += prob; return; }
  for (let i = start; i <= end; i++) grid[i] += prob * (Math.exp((-0.5 * (i - centerPos) ** 2) / varBins) / wSum);
}

function computeSubstatRollVariances(ctx: ProjectionEvaluationContext, profile: SensitivityProfile, tables: ReturnType<typeof prepareActorFarmingInit>['tables']): Float64Array {
  const vars = new Float64Array(tables.substatKeys.length), tw = ctx.probability.tierWeights, twSum = tw[0] + tw[1] + tw[2] + tw[3];
  for (let i = 0; i < tables.substatKeys.length; i++) {
    const statIdx = tables.substatStatIndices[i];
    if (statIdx < 0 || !(profile.heuristicWeights[statIdx] > 0)) continue;
    const tiers = ctx.substatTiers[tables.substatKeys[i]], mean = averageSubstatRollValue(tiers, tw);
    let v = 0;
    for (let t = 0; t < 4; t++) v += (tiers[t] - mean) ** 2 * (tw[t] / twSum);
    vars[i] = profile.heuristicWeights[statIdx] ** 2 * v;
  }
  return vars;
}

function buildInitialMaskDistributions(mainMask: number, validIndices: readonly number[], subWeights: Float64Array): { masks3: Map<number, number>; masks4: Map<number, number> } {
  const key = `${mainMask}:${subWeights.join(',')}`;
  const cached = INITIAL_MASK_CACHE.get(key);
  if (cached) return cached;
  let curr = new Map<number, number>([[0, 1]]), masks3 = new Map<number, number>();
  for (let step = 0; step < 4; step++) {
    const next = new Map<number, number>();
    for (const [mask, prob] of curr.entries()) {
      let remW = 0;
      for (const s of validIndices) if ((mask & (1 << s)) === 0) remW += subWeights[s];
      if (!(remW > 0)) continue;
      for (const s of validIndices) if ((mask & (1 << s)) === 0) next.set(mask | (1 << s), (next.get(mask | (1 << s)) ?? 0) + prob * (subWeights[s] / remW));
    }
    curr = next;
    if (step === 2) masks3 = curr;
  }
  const result = { masks3, masks4: curr };
  INITIAL_MASK_CACHE.set(key, result);
  return result;
}

const packRolls = (r0: number, r1: number, r2: number, r3: number): number => r0 | (r1 << 3) | (r2 << 6) | (r3 << 9);
function unpackRolls(key: number, out: [number, number, number, number]): void {
  out[0] = key & 7; out[1] = (key >> 3) & 7; out[2] = (key >> 6) & 7; out[3] = (key >> 9) & 7;
}

function buildSingleSlotDropDist(
  slotIdx: number, fourLineProb: number, tables: ReturnType<typeof prepareActorFarmingInit>['tables'], profile: SensitivityProfile,
  ctx: ProjectionEvaluationContext, channel: FarmingChannelConfig, subGains: Float64Array, subVars: Float64Array, maxScore: number,
  groupDpCache: Map<string, { abandonRate: readonly [number, number, number]; states: readonly { subMean: number; varScore: number; prob: number }[] }>,
) {
  const { strategy } = channel, { probability } = ctx, needMinInit = strategy.minUsefulInitialSubstats;
  const cpMin = [strategy.checkpointMinUsefulRolls['8'], strategy.checkpointMinUsefulRolls['12'], strategy.checkpointMinUsefulRolls['16'], 0] as const;
  const isKept = new Uint8Array(10);
  for (let i = 0; i < 10; i++) isKept[i] = subGains[i] > 0 || tables.substatUseful[i] === 1 ? 1 : 0;

  const mainStats = tables.slotMainStats[slotIdx], mainCdf = tables.slotMainCdf[slotIdx], mainUseful = tables.slotMainUseful[slotIdx];
  const mainStatIndices = tables.slotMainStatIndices[slotIdx], mainValues = tables.slotMainValues[slotIdx];
  const pmfGrid = new Float64Array(GRID_BINS + 1);
  let rejectAt0Prob = 0, probEnter4 = 0, finishProb = 0;
  const abandonAt: [number, number, number, number] = [0, 0, 0, 0], rScratch: [number, number, number, number] = [0, 0, 0, 0];

  const keptListFromMask = (mask: number): number[] => { const res: number[] = []; for (let i = 0; i < 10; i++) if ((mask & (1 << i)) !== 0 && isKept[i] === 1) res.push(i); return res; };
  const countUsefulMask = (mask: number): number => { let c = 0; for (let i = 0; i < 10; i++) if ((mask & (1 << i)) !== 0 && tables.substatUseful[i] === 1) c += 1; return c; };

  const resolveGroupDp = (keptKey: string, kept: readonly number[], isFourLine: boolean) => {
    const cacheKey = `${keptKey}|${isFourLine ? 4 : 3}`;
    const cached = groupDpCache.get(cacheKey);
    if (cached) return cached;
    const k = kept.length, trashProb = (4 - k) * 0.25;
    const initKey = packRolls(k > 0 ? 1 : 0, k > 1 ? 1 : 0, k > 2 ? 1 : 0, k > 3 ? 1 : 0);
    let currStates = new Map<number, number>();
    if (!isFourLine) {
      currStates.set(initKey, 1);
    } else {
      if (trashProb > 0) currStates.set(initKey, trashProb);
      unpackRolls(initKey, rScratch);
      for (let j = 0; j < k; j++) {
        rScratch[j] += 1;
        const nk = packRolls(rScratch[0], rScratch[1], rScratch[2], rScratch[3]);
        currStates.set(nk, (currStates.get(nk) ?? 0) + 0.25);
        rScratch[j] -= 1;
      }
    }
    const ab: [number, number, number] = [0, 0, 0];
    for (let step = 0; step < 4; step++) {
      const nextStates = new Map<number, number>(), needU = cpMin[step];
      for (const [stKey, stProb] of currStates.entries()) {
        unpackRolls(stKey, rScratch);
        let uBase = 0;
        for (let j = 0; j < k; j++) if (tables.substatUseful[kept[j]] === 1) uBase += rScratch[j];
        if (trashProb > 0) {
          if (step < 3 && uBase < needU) ab[step] += stProb * trashProb;
          else nextStates.set(stKey, (nextStates.get(stKey) ?? 0) + stProb * trashProb);
        }
        for (let j = 0; j < k; j++) {
          if (step < 3 && uBase + tables.substatUseful[kept[j]] < needU) ab[step] += stProb * 0.25;
          else {
            rScratch[j] += 1;
            const nk = packRolls(rScratch[0], rScratch[1], rScratch[2], rScratch[3]);
            nextStates.set(nk, (nextStates.get(nk) ?? 0) + stProb * 0.25);
            rScratch[j] -= 1;
          }
        }
      }
      currStates = nextStates;
    }
    const states: { subMean: number; varScore: number; prob: number }[] = [];
    for (const [stKey, stProb] of currStates.entries()) {
      if (!(stProb > 0)) continue;
      unpackRolls(stKey, rScratch);
      let subMean = 0, varScore = 0;
      for (let j = 0; j < k; j++) { subMean += rScratch[j] * subGains[kept[j]]; varScore += rScratch[j] * subVars[kept[j]]; }
      states.push({ subMean, varScore, prob: stProb });
    }
    const built = { abandonRate: ab as readonly [number, number, number], states };
    groupDpCache.set(cacheKey, built);
    return built;
  };

  for (let mIdx = 0; mIdx < mainStats.length; mIdx++) {
    const pMain = mIdx === 0 ? mainCdf[0] : mainCdf[mIdx] - mainCdf[mIdx - 1];
    if (!(pMain > 0)) continue;
    if (mainUseful[mIdx] === 0) { rejectAt0Prob += pMain; continue; }

    const mainMask = maskForMainStat(mainStats[mIdx], tables.substatKeys), validIndices: number[] = [];
    for (let i = 0; i < 10; i++) if ((mainMask & (1 << i)) === 0 && tables.substatWeights[i] > 0) validIndices.push(i);
    const { masks3, masks4 } = buildInitialMaskDistributions(mainMask, validIndices, tables.substatWeights);
    const mainScore = mainStatIndices[mIdx] >= 0 ? profile.heuristicWeights[mainStatIndices[mIdx]] * mainValues[mIdx] : 0;

    const groups = new Map<string, { kept: number[]; prob4Line: number; prob3Line: number }>();
    const ensureGroup = (kept: number[]) => {
      const k = kept.join(','); let g = groups.get(k);
      if (!g) { g = { kept, prob4Line: 0, prob3Line: 0 }; groups.set(k, g); }
      return g;
    };

    if (fourLineProb > 0) for (const [mask, pMask] of masks4.entries()) {
      const prob = pMain * fourLineProb * pMask;
      if (countUsefulMask(mask) < needMinInit) rejectAt0Prob += prob; else { probEnter4 += prob; ensureGroup(keptListFromMask(mask)).prob4Line += prob; }
    }
    if (1 - fourLineProb > 0) for (const [mask3, pMask3] of masks3.entries()) {
      const prob3 = pMain * (1 - fourLineProb) * pMask3, initU3 = countUsefulMask(mask3);
      const shouldGamble = strategy.gambleThreeLineToPlus4 && initU3 === needMinInit - 1;
      if (initU3 < needMinInit && !shouldGamble) { rejectAt0Prob += prob3; continue; }
      probEnter4 += prob3;
      let remW = 0;
      for (const s of validIndices) if ((mask3 & (1 << s)) === 0) remW += tables.substatWeights[s];
      for (const fourth of validIndices) if ((mask3 & (1 << fourth)) === 0) {
        const p4 = prob3 * (tables.substatWeights[fourth] / remW);
        if (shouldGamble && initU3 + tables.substatUseful[fourth] < needMinInit) abandonAt[0] += p4;
        else ensureGroup(keptListFromMask(mask3 | (1 << fourth))).prob3Line += p4;
      }
    }

    const applyBranch = (keptKey: string, kept: readonly number[], isFour: boolean, weight: number): void => {
      if (!(weight > 0)) return;
      const dp = resolveGroupDp(keptKey, kept, isFour);
      abandonAt[1] += weight * dp.abandonRate[0];
      abandonAt[2] += weight * dp.abandonRate[1];
      abandonAt[3] += weight * dp.abandonRate[2];
      for (let i = 0; i < dp.states.length; i++) {
        const st = dp.states[i], p = weight * st.prob;
        finishProb += p;
        depositScoreMass(pmfGrid, maxScore, mainScore + st.subMean, st.varScore, p);
      }
    };

    for (const [keptKey, { kept, prob4Line, prob3Line }] of groups.entries()) {
      applyBranch(keptKey, kept, true, prob4Line);
      applyBranch(keptKey, kept, false, prob3Line);
    }
  }

  const s4 = probEnter4 - abandonAt[0], s8 = s4 - abandonAt[1], s12 = s8 - abandonAt[2], s16 = s12 - abandonAt[3];
  const expectedExpSpent = probEnter4 * tables.exp04 + s4 * tables.stepExps[0] + s8 * tables.stepExps[1] + s12 * tables.stepExps[2] + s16 * tables.stepExps[3];
  const baseFodder = probability.enhancementExp.fiveStarBaseFodderExp, recycle = probability.enhancementExp.fodderRecycleRatio;
  const cumExp = [tables.exp04, tables.exp04 + tables.stepExps[0], tables.exp04 + tables.stepExps[0] + tables.stepExps[1], tables.exp04 + tables.stepExps[0] + tables.stepExps[1] + tables.stepExps[2]];
  const expectedAbandonRecycle = abandonAt.reduce((acc, p, idx) => acc + p * (baseFodder + cumExp[idx] * recycle), 0);

  const uncondCdf = new Float64Array(GRID_BINS + 1), nonFinish = Math.max(0, 1 - finishProb);
  for (let i = 0, cum = 0; i <= GRID_BINS; i++) { cum += pmfGrid[i]; uncondCdf[i] = i === GRID_BINS ? 1 : Math.min(1, nonFinish + cum); }
  return { finishProb, rejectAt0Prob, abandonAt, expectedExpSpent, expectedAbandonRecycle, uncondCdf };
}

function buildElixirSlotCdf(
  slotIdx: number, schedule: NonNullable<FarmingChannelConfig['elixirSchedule']>, elixirFourProb: number, guaranteedRolls: number,
  tables: ReturnType<typeof prepareActorFarmingInit>['tables'], profile: SensitivityProfile, subGains: Float64Array, subVars: Float64Array, maxScore: number,
): Float64Array {
  const mainStat = schedule.mainStat ?? profile.bestMainStatBySlot[slotIdx];
  const mainPos = Math.max(0, tables.slotMainStats[slotIdx].indexOf(mainStat));
  const mainScore = tables.slotMainStatIndices[slotIdx][mainPos] >= 0 ? profile.heuristicWeights[tables.slotMainStatIndices[slotIdx][mainPos]] * tables.slotMainValues[slotIdx][mainPos] : 0;

  const selectedIdxs: number[] = [];
  for (const st of [...(schedule.selectedSubstats ?? []), ...profile.topSubstats]) {
    if (selectedIdxs.length >= 2) break;
    if (st !== mainStat) { const idx = tables.substatKeys.indexOf(st); if (idx >= 0 && !selectedIdxs.includes(idx)) selectedIdxs.push(idx); }
  }
  const usedFixed = new Set(selectedIdxs), mainMask = maskForMainStat(mainStat, tables.substatKeys), remPool: number[] = [];
  let remTotalW = 0;
  for (let i = 0; i < 10; i++) if ((mainMask & (1 << i)) === 0 && !usedFixed.has(i) && tables.substatWeights[i] > 0) { remPool.push(i); remTotalW += tables.substatWeights[i]; }

  const dist4 = computeSequentialGuaranteeDistribution(5, guaranteedRolls, 2), dist3 = computeSequentialGuaranteeDistribution(4, guaranteedRolls, 2);
  const pmfGrid = new Float64Array(GRID_BINS + 1);
  for (let a = 0; a < remPool.length; a++) for (let b = a + 1; b < remPool.length; b++) {
    const idxA = remPool[a], idxB = remPool[b], wA = tables.substatWeights[idxA], wB = tables.substatWeights[idxB];
    const pPair = (wA / remTotalW) * (wB / (remTotalW - wA)) + (wB / remTotalW) * (wA / (remTotalW - wB));
    if (!(pPair > 0)) continue;
    const [s0, s1] = selectedIdxs;
    for (const [bProb, outcomes] of [[pPair * elixirFourProb, dist4], [pPair * (1 - elixirFourProb), dist3]] as const) {
      if (!(bProb > 0)) continue;
      for (const out of outcomes) {
        const r0 = 1 + out.counts[0], r1 = 1 + out.counts[1], r2 = 1 + out.counts[2], r3 = 1 + out.counts[3];
        depositScoreMass(pmfGrid, maxScore, mainScore + r0 * subGains[s0] + r1 * subGains[s1] + r2 * subGains[idxA] + r3 * subGains[idxB],
          r0 * subVars[s0] + r1 * subVars[s1] + r2 * subVars[idxA] + r3 * subVars[idxB], bProb * out.probability);
      }
    }
  }
  const cdf = new Float64Array(GRID_BINS + 1);
  for (let i = 0, cum = 0; i <= GRID_BINS; i++) { cum += pmfGrid[i]; cdf[i] = i === GRID_BINS ? 1 : Math.min(1, cum); }
  return cdf;
}

function buildSingleRunCdf(domDist: ReturnType<typeof buildSingleSlotDropDist>, sbDist: ReturnType<typeof buildSingleSlotDropDist> | null, domRate: number, sbActive: boolean, sbPerRun: number, pDouble: number): Float64Array {
  const out = new Float64Array(GRID_BINS + 1), slotDom = 0.2 * domRate, slotSb = sbActive && sbDist ? 0.2 * sbPerRun : 0;
  for (let i = 0; i <= GRID_BINS; i++) {
    const f1 = 1 - slotDom * (1 - domDist.uncondCdf[i]);
    const fDom = (1 - pDouble) * f1 + pDouble * f1 * f1;
    out[i] = i === GRID_BINS ? 1 : Math.min(1, Math.max(0, fDom * (slotSb > 0 && sbDist ? Math.exp(-slotSb * (1 - sbDist.uncondCdf[i])) : 1)));
  }
  return out;
}

const getDomainSetRate = (channel: FarmingChannelConfig, targetSetId: string, pTarget: number): number =>
  Math.min(1, (channel.domainSetId === targetSetId ? pTarget : 0) + (channel.companionSetId === targetSetId ? 1 - pTarget : 0));

function expectedPositiveGainFromCdf(cdf: Float64Array, maxScore: number, threshold: number): number {
  const dx = maxScore / GRID_BINS;
  let expected = 0;
  for (let i = 1; i <= GRID_BINS; i++) {
    const prevX = (i - 1) * dx, currX = i * dx, p = Math.max(0, cdf[i] - cdf[i - 1]);
    if (!(p > 0) || currX <= threshold) continue;
    expected += p * (prevX < threshold ? (currX - threshold) / dx : 1) * (0.5 * (Math.max(prevX, threshold) + currX) - threshold);
  }
  return expected;
}

function buildSlotPmfFromCdf(cdf: Float64Array, maxScore: number, anchorV0: number, clampAtAnchor: boolean) {
  const dx = maxScore / GRID_BINS, entries: WeightedValue[] = [];
  if (clampAtAnchor) {
    const pAt = interpolateCdf(cdf, maxScore, anchorV0);
    if (pAt > 0) entries.push({ value: 0, probability: pAt });
    for (let i = 1; i <= GRID_BINS; i++) {
      const currX = i * dx, prevX = (i - 1) * dx;
      if (currX <= anchorV0 + 1e-12) continue;
      const p = prevX < anchorV0 ? Math.max(0, cdf[i] - pAt) : Math.max(0, cdf[i] - cdf[i - 1]);
      if (p > 0) entries.push({ value: (prevX < anchorV0 ? 0.5 * (anchorV0 + currX) : currX) - anchorV0, probability: p });
    }
    return { zeroProb: pAt, minVal: 0, maxVal: Math.max(0, maxScore - anchorV0), entries: entries.length > 0 ? entries : [{ value: 0, probability: 1 }] };
  }
  if (cdf[0] > 0) entries.push({ value: -anchorV0, probability: cdf[0] });
  for (let i = 1; i <= GRID_BINS; i++) { const p = Math.max(0, cdf[i] - cdf[i - 1]); if (p > 0) entries.push({ value: i * dx - anchorV0, probability: p }); }
  return { zeroProb: 0, minVal: -anchorV0, maxVal: maxScore - anchorV0, entries: entries.length > 0 ? entries : [{ value: -anchorV0, probability: 1 }] };
}

function convolveFiveSlotPmfs(pmfs: readonly ReturnType<typeof buildSlotPmfFromCdf>[]): WeightedValue[] {
  let minSum = 0, maxSum = 0;
  for (const pmf of pmfs) { minSum += pmf.minVal; maxSum += pmf.maxVal; }
  if (!(maxSum - minSum > 1e-12)) return [{ value: minSum, probability: 1 }];
  const h = (maxSum - minSum) / CONV_BINS;
  const discretize = (pmf: ReturnType<typeof buildSlotPmfFromCdf>) => {
    const len = Math.max(1, Math.ceil((pmf.maxVal - pmf.minVal) / h) + 2), probs = new Float64Array(len);
    for (const item of pmf.entries) if (item.probability > 0) {
      const pos = Math.max(0, Math.min(len - 1, (item.value - pmf.minVal) / h)), lo = Math.floor(pos), hi = Math.min(len - 1, lo + 1);
      probs[lo] += item.probability * (1 - (pos - lo)); probs[hi] += item.probability * (pos - lo);
    }
    return { offset: pmf.minVal, probs };
  };
  let acc = discretize(pmfs[0]);
  for (let s = 1; s < 5; s++) {
    const cur = discretize(pmfs[s]), nextProbs = new Float64Array(acc.probs.length + cur.probs.length - 1);
    for (let i = 0; i < acc.probs.length; i++) if (acc.probs[i] > 1e-16) {
      for (let j = 0; j < cur.probs.length; j++) if (cur.probs[j] > 1e-16) nextProbs[i + j] += acc.probs[i] * cur.probs[j];
    }
    acc = { offset: acc.offset + cur.offset, probs: nextProbs };
  }
  const result: WeightedValue[] = [];
  for (let i = 0; i < acc.probs.length; i++) if (acc.probs[i] > 1e-15) result.push({ value: acc.offset + i * h, probability: acc.probs[i] });
  return result.length > 0 ? result : [{ value: minSum, probability: 1 }];
}

function computeAtLeastKFilledProb(slotFilledProbs: readonly number[], k: number): number {
  if (k <= 0) return 1;
  const dp = new Float64Array(6); dp[0] = 1;
  for (let s = 0; s < 5; s++) {
    const p = slotFilledProbs[s];
    for (let c = s + 1; c >= 1; c--) dp[c] = dp[c] * (1 - p) + dp[c - 1] * p;
    dp[0] *= 1 - p;
  }
  let sum = 0;
  for (let c = k; c <= 5; c++) sum += dp[c];
  return Math.min(1, Math.max(0, sum));
}

function softmaxWeights(scores: readonly number[], scale: number): number[] {
  const maxS = Math.max(...scores), invScale = 1 / Math.max(1e-6, scale);
  const exps = scores.map(s => Math.exp(Math.max(-30, (s - maxS) * invScale))), sum = exps.reduce((a, b) => a + b, 0);
  return sum > 0 ? exps.map(e => e / sum) : [0.2, 0.2, 0.2, 0.2, 0.2];
}

export interface AnalyticSingleActorReuse {
  init: ReturnType<typeof prepareActorFarmingInit>;
  subGains: Float64Array;
  subVars: Float64Array;
  maxScores: number[];
  slotDistCache: Map<string, ReturnType<typeof buildSingleSlotDropDist>>;
}

function runSingleActorAnalytic(
  ctx: ProjectionEvaluationContext, project: Project, actor: ProjectionActorSpec, startMode: FarmingStartMode,
  channel: FarmingChannelConfig, maxRuns: number, checkpoints: readonly number[], resinPerDay: number, initialInventory?: readonly FastArtifactPiece[],
  reuse?: AnalyticSingleActorReuse,
): { result: FarmingEvolutionResult; checkpointGainPmfs: WeightedValue[][]; reuse: AnalyticSingleActorReuse } {
  const tStart = performance.now();
  const init = reuse?.init ?? prepareActorFarmingInit(ctx, project, actor, startMode, channel, initialInventory, startMode === 'current-inventory');
  const { setConstraint, refEvaluator, profile, tables, baselineBySlot, baseDamage, seedBest } = init;
  const startPieces = seedBest.pieces, startDamage = seedBest.score > 0 ? seedBest.score : baseDamage;
  const startSatisfiesConstraint = startMode === 'scratch' ? setConstraint.mode === 'any' : seedBest.tier >= 1;
  const startTotalVec = new Float64Array(profile.statCount);
  for (const p of startPieces) if (p) for (let i = 0; i < profile.statCount; i++) startTotalVec[i] += p.vec[i];
  const refAtStart = refEvaluator.evaluateStats(startTotalVec, actor.statConstraints);
  const setDelta = startSatisfiesConstraint ? 0 : ((refAtStart.pass ? refAtStart.score : refEvaluator.evaluateStats(startTotalVec).score) - startDamage);
  const v0Raw = startPieces.map(p => (p ? p.heuristic : 0));

  let subGains: Float64Array;
  let subVars: Float64Array;
  let maxScores: number[];
  if (reuse) {
    subGains = reuse.subGains;
    subVars = reuse.subVars;
    maxScores = reuse.maxScores;
  } else {
    subGains = new Float64Array(10);
    for (let i = 0; i < 10; i++) subGains[i] = profile.substatRollGains.get(tables.substatKeys[i]) ?? 0;
    subVars = computeSubstatRollVariances(ctx, profile, tables);
    const maxTierSubs = Array.from({ length: 10 }, (_, i) => (tables.substatStatIndices[i] >= 0 ? profile.heuristicWeights[tables.substatStatIndices[i]] * ctx.substatTiers[tables.substatKeys[i]][3] : 0)).sort((a, b) => b - a);
    const maxSubPart = 6 * maxTierSubs[0] + maxTierSubs[1] + maxTierSubs[2] + maxTierSubs[3];
    maxScores = ARTIFACT_SLOTS.map((_, s) => {
      let maxMain = 0;
      for (let i = 0; i < tables.slotMainStats[s].length; i++) if (tables.slotMainStatIndices[s][i] >= 0) maxMain = Math.max(maxMain, profile.heuristicWeights[tables.slotMainStatIndices[s][i]] * tables.slotMainValues[s][i]);
      return Math.max((maxMain + maxSubPart) * 1.02, v0Raw[s] * 1.05, 1e-6);
    });
  }
  const slotDistCache = reuse?.slotDistCache ?? new Map<string, ReturnType<typeof buildSingleSlotDropDist>>();
  const resolvedReuse: AnalyticSingleActorReuse = { init, subGains, subVars, maxScores, slotDistCache };

  const { probability } = ctx, pTarget = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const { doubleFiveStarProbability: pDouble, fodderExpPerRun: fodderPerRun, resinPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const canStrongbox = Boolean(channel.strongboxSetId), strongboxRatio = probability.strongbox.inputCount / Math.max(1, probability.strongbox.outputCount);

  const stratKey = `${channel.strategy.minUsefulInitialSubstats}:${channel.strategy.gambleThreeLineToPlus4 ? 1 : 0}:${channel.strategy.checkpointMinUsefulRolls['8']},${channel.strategy.checkpointMinUsefulRolls['12']},${channel.strategy.checkpointMinUsefulRolls['16']}`;
  const domDists: ReturnType<typeof buildSingleSlotDropDist>[] = [], sbDists: ReturnType<typeof buildSingleSlotDropDist>[] = [];
  const groupDpCache = new Map<string, { abandonRate: readonly [number, number, number]; states: readonly { subMean: number; varScore: number; prob: number }[] }>();
  let rDomSum = 0, rSbSum = 0, expDomSum = 0, expSbSum = 0, recDomSum = 0, recSbSum = 0, finDomSum = 0, finSbSum = 0;
  const getSlotDist = (s: number, fourProb: number) => {
    const k = `${s}|${fourProb}|${stratKey}`;
    let d = slotDistCache.get(k);
    if (!d) {
      d = buildSingleSlotDropDist(s, fourProb, tables, profile, ctx, channel, subGains!, subVars!, maxScores![s], groupDpCache);
      slotDistCache.set(k, d);
    }
    return d;
  };
  for (let s = 0; s < 5; s++) {
    const dom = getSlotDist(s, domainFourProb);
    domDists.push(dom); rDomSum += dom.rejectAt0Prob; expDomSum += dom.expectedExpSpent; recDomSum += dom.expectedAbandonRecycle; finDomSum += dom.finishProb;
    if (canStrongbox) {
      const sb = getSlotDist(s, strongboxFourProb);
      sbDists.push(sb); rSbSum += sb.rejectAt0Prob; expSbSum += sb.expectedExpSpent; recSbSum += sb.expectedAbandonRecycle; finSbSum += sb.finishProb;
    }
  }

  const rDom = rDomSum / 5, rSb = canStrongbox ? rSbSum / 5 : 0, dropsPerRun = 1 + pDouble;
  const sbPerRun = canStrongbox ? dropsPerRun * (rDom / (strongboxRatio - rSb)) : 0;
  const runCdfAll = Array.from({ length: 5 }, (_, s) => buildSingleRunCdf(domDists[s], sbDists[s] ?? null, 1, canStrongbox, sbPerRun, pDouble));
  const resolveSetCdfs = (setId: string): Float64Array[] => {
    const domRate = getDomainSetRate(channel, setId, pTarget), sbActive = canStrongbox && channel.strongboxSetId === setId;
    return Array.from({ length: 5 }, (_, s) => buildSingleRunCdf(domDists[s], sbDists[s] ?? null, domRate, sbActive, sbPerRun, pDouble));
  };

  let slotOnSetRunCdfs: Float64Array[], reqTargetSlots = 0, offPieceWeights = [0, 0, 0, 0, 0], setSlotMask = [true, true, true, true, true];
  const offPieceSlotRate = makeEmptySlotRecord(), softScale = Math.max(1e-6, 0.015 * Math.max(1, baseDamage));
  const powCdf = (c: Float64Array) => c.map(p => Math.pow(p, maxRuns));

  if (setConstraint.mode === 'set4') {
    reqTargetSlots = 4;
    const setId = setConstraint.setId;
    slotOnSetRunCdfs = resolveSetCdfs(setId);
    const endOn = slotOnSetRunCdfs.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], (startPieces[s]?.piece.setId === setId || !startSatisfiesConstraint) ? v0Raw[s] : 0));
    const endAll = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], v0Raw[s]));
    const totalIfOff = Array.from({ length: 5 }, (_, offIdx) =>
      ARTIFACT_SLOTS.reduce((sum, _, s) => sum + (s === offIdx ? endAll[s] : endOn[s] + ((startSatisfiesConstraint && startPieces[s]?.piece.setId !== setId) ? -v0Raw[s] : 0)), 0),
    );
    offPieceWeights = softmaxWeights(totalIfOff, softScale);
    let bestOff = 0;
    for (let s = 0; s < 5; s++) { offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s]; if (totalIfOff[s] > totalIfOff[bestOff]) bestOff = s; }
    setSlotMask[bestOff] = false;
  } else if (setConstraint.mode === 'set22') {
    reqTargetSlots = 4;
    const [rawA, rawB] = setConstraint.pairs[0] ?? [channel.domainSetId, channel.companionSetId ?? channel.domainSetId];
    if (rawA === rawB) {
      slotOnSetRunCdfs = resolveSetCdfs(rawA);
      const lifts = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], v0Raw[s]) - expectedPositiveGainFromCdf(powCdf(slotOnSetRunCdfs[s]), maxScores[s], v0Raw[s]));
      offPieceWeights = softmaxWeights(lifts, softScale);
      for (let s = 0; s < 5; s++) offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s];
    } else {
      const cdfsA = resolveSetCdfs(rawA), cdfsB = resolveSetCdfs(rawB);
      const gainA = cdfsA.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], v0Raw[s]));
      const gainB = cdfsB.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], v0Raw[s]));
      const lifts = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(powCdf(c), maxScores[s], v0Raw[s]) - Math.max(gainA[s], gainB[s]));
      offPieceWeights = softmaxWeights(lifts, softScale);
      let bestOff = 0;
      for (let s = 0; s < 5; s++) { offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s]; if (lifts[s] > lifts[bestOff]) bestOff = s; }
      const rem = [0, 1, 2, 3, 4].filter(s => s !== bestOff).sort((a, b) => (gainA[b] - gainB[b]) - (gainA[a] - gainB[a]));
      slotOnSetRunCdfs = [...runCdfAll];
      slotOnSetRunCdfs[rem[0]] = cdfsA[rem[0]]; slotOnSetRunCdfs[rem[1]] = cdfsA[rem[1]];
      slotOnSetRunCdfs[rem[2]] = cdfsB[rem[2]]; slotOnSetRunCdfs[rem[3]] = cdfsB[rem[3]];
      setSlotMask[bestOff] = false;
    }
  } else if (setConstraint.mode === 'set2') {
    reqTargetSlots = 2;
    const targetCdfs = resolveSetCdfs(setConstraint.setId);
    const lift = (s: number) => expectedPositiveGainFromCdf(powCdf(runCdfAll[s]), maxScores[s], v0Raw[s]) - expectedPositiveGainFromCdf(powCdf(targetCdfs[s]), maxScores[s], v0Raw[s]);
    const order = [0, 1, 2, 3, 4].sort((a, b) => lift(a) - lift(b));
    slotOnSetRunCdfs = [...runCdfAll];
    slotOnSetRunCdfs[order[0]] = targetCdfs[order[0]]; slotOnSetRunCdfs[order[1]] = targetCdfs[order[1]];
    setSlotMask = [false, false, false, false, false]; setSlotMask[order[0]] = setSlotMask[order[1]] = true;
  } else {
    slotOnSetRunCdfs = runCdfAll;
  }

  const blendedRunCdfs = Array.from({ length: 5 }, (_, s) => {
    const w = offPieceWeights[s];
    if (!(w > 0) || setConstraint.mode === 'any' || setConstraint.mode === 'set2') return slotOnSetRunCdfs[s];
    const out = new Float64Array(GRID_BINS + 1);
    for (let i = 0; i <= GRID_BINS; i++) out[i] = (1 - w) * slotOnSetRunCdfs[s][i] + w * runCdfAll[s][i];
    return out;
  });

  let elixirSlotIdx = -1, elixirCdf: Float64Array | null = null;
  const elixirEveryRuns = channel.elixirSchedule?.everyRuns ?? 0;
  if (channel.elixirSchedule && elixirEveryRuns > 0) {
    elixirSlotIdx = channel.elixirSchedule.slot === 'auto-weakest' ? chooseWeakestSlotWithGap(startPieces, profile).slotIdx : slotToIndex(channel.elixirSchedule.slot);
    elixirCdf = buildElixirSlotCdf(elixirSlotIdx, channel.elixirSchedule, elixirFourProb, probability.elixir.guaranteedRolls, tables, profile, subGains, subVars, maxScores[elixirSlotIdx]);
  }

  const { fiveStarBaseFodderExp: baseFodder, fodderRecycleRatio: recycleRatio, moraPerExp } = probability.enhancementExp;
  const fiveStarFullRecycle = baseFodder + tables.exp020 * recycleRatio;
  const expPerRun = dropsPerRun * (expDomSum / 5) + sbPerRun * (expSbSum / 5);
  const abandonRecyclePerRun = dropsPerRun * (recDomSum / 5) + sbPerRun * (recSbSum / 5);
  const zeroRejectFodderPerRun = canStrongbox ? 0 : dropsPerRun * rDom * baseFodder;
  const finishedPerRun = dropsPerRun * (finDomSum / 5) + sbPerRun * (finSbSum / 5);

  const slotCdfsAtRuns = (r: number): Float64Array[] => {
    const elxCount = elixirEveryRuns > 0 ? Math.floor(r / elixirEveryRuns) : 0;
    return blendedRunCdfs.map((runCdf, s) => {
      const out = new Float64Array(GRID_BINS + 1);
      for (let i = 0; i <= GRID_BINS; i++) {
        let p = r === 0 ? 1 : Math.pow(runCdf[i], r);
        if (elxCount > 0 && s === elixirSlotIdx && elixirCdf) p *= Math.pow(elixirCdf[i], elxCount);
        out[i] = i === GRID_BINS ? 1 : Math.min(1, Math.max(0, p));
      }
      return out;
    });
  };

  const points: FarmingCheckpointPoint[] = [], checkpointGainPmfs: WeightedValue[][] = [];
  let endSlotCdfs = slotCdfsAtRuns(maxRuns);

  for (let cpIdx = 0; cpIdx < checkpoints.length; cpIdx++) {
    const r = checkpoints[cpIdx], elxCount = elixirEveryRuns > 0 ? Math.floor(r / elixirEveryRuns) : 0;
    const cdfs = r === maxRuns ? endSlotCdfs : slotCdfsAtRuns(r), slotReplaceRate = makeEmptySlotRecord();
    let gainDistribution: WeightedValue[], zeroGainProb = 1;

    if (r === 0) {
      const delta0 = startDamage - baseDamage;
      gainDistribution = [{ value: delta0, probability: 1 }];
      zeroGainProb = delta0 <= 1e-9 ? 1 : 0;
      for (let s = 0; s < 5; s++) slotReplaceRate[ARTIFACT_SLOTS[s]] = startPieces[s] && (!baselineBySlot[s] || startPieces[s]!.piece.id !== baselineBySlot[s]!.piece.id) ? 1 : 0;
    } else if (startSatisfiesConstraint) {
      const conv = convolveFiveSlotPmfs(cdfs.map((cdf, s) => buildSlotPmfFromCdf(cdf, maxScores[s], v0Raw[s], true)));
      const baseShift = startDamage - baseDamage;
      gainDistribution = baseShift !== 0 ? conv.map(item => ({ value: item.value + baseShift, probability: item.probability })) : conv;
      zeroGainProb = baseShift > 1e-9 ? 0 : 1;
      for (let s = 0; s < 5; s++) {
        const pKeepOld = interpolateCdf(cdfs[s], maxScores[s], v0Raw[s]);
        slotReplaceRate[ARTIFACT_SLOTS[s]] = Boolean(startPieces[s] && (!baselineBySlot[s] || startPieces[s]!.piece.id !== baselineBySlot[s]!.piece.id)) ? 1 : Math.max(0, Math.min(1, 1 - pKeepOld));
        if (baseShift <= 1e-9) zeroGainProb *= pKeepOld;
      }
    } else {
      const pSetActive = computeAtLeastKFilledProb(cdfs.map((cdf, s) => (setSlotMask[s] ? Math.max(0, 1 - cdf[0]) : 1)), reqTargetSlots);
      const rawSwitch = convolveFiveSlotPmfs(cdfs.map((cdf, s) => buildSlotPmfFromCdf(cdf, maxScores[s], v0Raw[s], !setSlotMask[s])));
      const switchShift = (startDamage - baseDamage) + setDelta;
      let pPosSum = 0, zeroMass = 1 - pSetActive;
      const merged: WeightedValue[] = [];
      for (const item of rawSwitch) {
        const net = item.value + switchShift, p = pSetActive * item.probability;
        if (net <= 1e-9) zeroMass += p; else { pPosSum += p; merged.push({ value: net, probability: p }); }
      }
      if (zeroMass > 0) merged.unshift({ value: 0, probability: zeroMass });
      gainDistribution = merged.length > 0 ? merged : [{ value: 0, probability: 1 }];
      zeroGainProb = Math.min(1, Math.max(0, zeroMass));
      for (let s = 0; s < 5; s++) slotReplaceRate[ARTIFACT_SLOTS[s]] = startMode === 'scratch' ? Math.max(0, 1 - cdfs[s][0]) : Math.min(1, pPosSum * Math.max(0, 1 - cdfs[s][0]));
    }

    checkpointGainPmfs.push(gainDistribution);
    if (cpIdx === checkpoints.length - 1) endSlotCdfs = cdfs;
    const damageSummary = summarizeWeightedQuantiles(gainDistribution.map(item => ({ value: baseDamage + item.value, probability: item.probability })));
    const expectedGain = damageSummary.mean - baseDamage, resin = r * resinPerRun;
    const cumSpent = r * expPerRun + elxCount * tables.exp020, totalFinished = r * finishedPerRun;
    const keptLimit = MAX_DAMAGE_KEEP * 5 * (canStrongbox ? 2 : 1);
    const evicted = Math.max(0, totalFinished - keptLimit * (1 - Math.exp(-totalFinished / Math.max(1, keptLimit))));
    const cumFodder = r * (fodderPerRun + zeroRejectFodderPerRun + abandonRecyclePerRun) + evicted * fiveStarFullRecycle;
    points.push({
      runs: r, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain, expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      zeroGainProbability: zeroGainProb, slotReplaceRate, cumulativeFodderExpGained: cumFodder, cumulativeExpSpent: cumSpent, netExpBalance: cumFodder - cumSpent, cumulativeMoraSpent: cumSpent * moraPerExp,
    });
  }

  const lastPoint = points[points.length - 1];
  const slotMarginalGains = ARTIFACT_SLOTS.map((_, s) =>
    expectedPositiveGainFromCdf(endSlotCdfs[s], maxScores[s], startSatisfiesConstraint ? v0Raw[s] : Math.max(0, v0Raw[s] - Math.max(0, setDelta) / Math.max(1, reqTargetSlots))),
  );
  const totalMarginal = slotMarginalGains.reduce((a, b) => a + b, 0);
  const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
    slot, currentPieceId: baselineBySlot[s]?.piece.id ?? null, replaceProbabilityAtEnd: lastPoint ? lastPoint.slotReplaceRate[slot] : 0,
    marginalSlotGain: slotMarginalGains[s], weaknessShare: totalMarginal > 0 ? slotMarginalGains[s] / totalMarginal : 0,
    currentPercentile: baselineBySlot[s] ? interpolateCdf(endSlotCdfs[s], maxScores[s], v0Raw[s]) : 0,
  }));
  const actorBreakdowns: ActorEvolutionBreakdown[] = [{
    actorId: actor.actorId, actorName: resolveActorName(project, actor),
    expectedGain: lastPoint ? Math.max(0, lastPoint.expectedGain) : 0, expectedGainRatio: lastPoint ? lastPoint.expectedGainRatio : 0,
    contributionShare: 1, replaceProbabilityAtEnd: lastPoint ? Math.min(1, Math.max(0, 1 - lastPoint.zeroGainProbability)) : 0,
    slotDiagnosis, weakestSlot: pickWeakestSlot(slotDiagnosis),
  }];
  return {
    result: {
      solverUsed: 'analytic', baseDamage, trials: 0, maxRuns, resinPerDay, points,
      finalGainHistogram: buildWeightedHistogram(checkpointGainPmfs[checkpointGainPmfs.length - 1] ?? [{ value: 0, probability: 1 }], 18),
      slotDiagnosis, offPieceSlotRate, actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    checkpointGainPmfs,
    reuse: resolvedReuse,
  };
}

function buildEffectiveActorChannel(
  actor: ProjectionActorSpec, channel: FarmingChannelConfig, sharersCount: ReadonlyMap<string, number>, defaultTargetProb: number, includeElixir: boolean,
): { effectiveChannel: FarmingChannelConfig; strongboxShare: number } {
  const pDomain = channel.targetSetProbability ?? defaultTargetProb, targets = resolveActorTargetSets(resolveActorSetConstraint(actor), channel.domainSetId);
  const domSharers = Math.max(1, sharersCount.get(channel.domainSetId) ?? 1), compSet = channel.companionSetId;
  const compSharers = compSet ? Math.max(1, sharersCount.get(compSet) ?? 1) : 1;
  const wantsDom = targets.has(channel.domainSetId), wantsComp = Boolean(compSet && targets.has(compSet));
  const effDomProb = wantsDom ? pDomain / domSharers : 0, effCompProb = wantsComp ? (1 - pDomain) / compSharers : 0;

  let domainSetId = channel.domainSetId, companionSetId = compSet, targetSetProbability = effDomProb;
  if (wantsDom && !wantsComp) companionSetId = '__unclaimed__';
  else if (!wantsDom && wantsComp && compSet) { domainSetId = compSet; companionSetId = '__unclaimed__'; targetSetProbability = effCompProb; }
  else if (wantsDom && wantsComp) { const sum = effDomProb + effCompProb; targetSetProbability = sum > 0 ? Math.min(1, Math.max(0, effDomProb / sum)) : 0.5; }

  const wantsSb = Boolean(channel.strongboxSetId && targets.has(channel.strongboxSetId));
  return {
    effectiveChannel: { ...channel, domainSetId, companionSetId, targetSetProbability, strongboxSetId: wantsSb ? channel.strongboxSetId : undefined, elixirSchedule: includeElixir ? channel.elixirSchedule : undefined },
    strongboxShare: wantsSb ? Math.max(1, sharersCount.get(channel.strongboxSetId!) ?? 1) : 0,
  };
}

/** Unified FORM analytic runner supporting both single-actor and multi-actor joint farming. */
export function runFarmingEvolutionAnalyticInternal(
  request: FarmingEvolutionRequest,
  singleActorReuse?: AnalyticSingleActorReuse,
): { result: FarmingEvolutionResult; finalGainValues: WeightedValue[]; singleActorReuse?: AnalyticSingleActorReuse } {
  if (request.actors.length === 0) throw new Error('Farming evolution requires at least one actor.');
  const maxRuns = Math.max(0, Math.floor(request.maxRuns));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  if (request.actors.length === 1) {
    const out = runSingleActorAnalytic(request, request.project, request.actors[0], request.startMode, request.channel, maxRuns, checkpoints, resinPerDay, request.initialInventory, singleActorReuse);
    return { result: out.result, finalGainValues: out.checkpointGainPmfs[out.checkpointGainPmfs.length - 1] ?? [{ value: 0, probability: 1 }], singleActorReuse: out.reuse };
  }

  const tStart = performance.now();
  const { baseDamage } = evaluateTeamBaseline(request, request.actors, request.startMode === 'scratch');
  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets, request.startMode === 'scratch');
  const sharersCount = new Map<string, number>();
  for (const actor of request.actors) for (const id of resolveActorTargetSets(resolveActorSetConstraint(actor), request.channel.domainSetId)) sharersCount.set(id, (sharersCount.get(id) ?? 0) + 1);
  const equippedByActor = new Map(request.actors.map(a => [a.actorId, new Set(a.currentPieces.map(p => p.id))]));

  const runActor = (actorIdx: number, includeElixir: boolean) => {
    const actor = request.actors[actorIdx];
    const { effectiveChannel, strongboxShare } = buildEffectiveActorChannel(actor, request.channel, sharersCount, request.probability.domainDrop.targetSetProbability, includeElixir);
    const effectiveCtx: ProjectionEvaluationContext = strongboxShare > 1
      ? { ...request, probability: { ...request.probability, strongbox: { ...request.probability.strongbox, inputCount: request.probability.strongbox.inputCount * strongboxShare } } }
      : request;
    const otherEquipped = new Set<string>();
    for (const [id, set] of equippedByActor.entries()) if (id !== actor.actorId) for (const pid of set) otherEquipped.add(pid);
    return runSingleActorAnalytic(effectiveCtx, syncedProject, actor, request.startMode, effectiveChannel, maxRuns, checkpoints, resinPerDay, request.initialInventory?.filter(p => !otherEquipped.has(p.id)));
  };

  const actorRuns = request.actors.map((_, idx) => runActor(idx, false));
  if (request.channel.elixirSchedule && request.channel.elixirSchedule.everyRuns > 0) {
    let bestIdx = 0, bestMetric = -Infinity;
    for (let a = 0; a < actorRuns.length; a++) {
      const res = actorRuns[a].result;
      const metric = Math.max(res.slotDiagnosis.reduce((acc, s) => acc + s.marginalSlotGain, 0), res.points[res.points.length - 1]?.expectedGain ?? 0);
      if (metric > bestMetric) { bestMetric = metric; bestIdx = a; }
    }
    actorRuns[bestIdx] = runActor(bestIdx, true);
  }

  const { fodderExpPerRun: fodderPerRun, resinPerRun } = request.probability.domainDrop, actorCount = request.actors.length;
  const points: FarmingCheckpointPoint[] = [];
  let finalGainValues: WeightedValue[] = [{ value: 0, probability: 1 }];

  for (let cpIdx = 0; cpIdx < checkpoints.length; cpIdx++) {
    const r = checkpoints[cpIdx], convolvedGains = convolveGainPmfs(actorRuns.map(run => run.checkpointGainPmfs[cpIdx]));
    if (cpIdx === checkpoints.length - 1) finalGainValues = convolvedGains;
    const damageSummary = summarizeWeightedQuantiles(convolvedGains.map(item => ({ value: baseDamage + item.value, probability: item.probability })));
    const expectedGain = Math.max(0, damageSummary.mean - baseDamage);
    let zeroGainProb = 1, recycledExpSum = 0, cumulativeExpSpent = 0, cumulativeMoraSpent = 0;
    const slotReplaceRate = makeEmptySlotRecord(), domainFodderOnce = r * fodderPerRun;
    for (let a = 0; a < actorCount; a++) {
      const ap = actorRuns[a].result.points[cpIdx];
      zeroGainProb *= ap.zeroGainProbability;
      for (const slot of ARTIFACT_SLOTS) slotReplaceRate[slot] += ap.slotReplaceRate[slot] / actorCount;
      recycledExpSum += Math.max(0, ap.cumulativeFodderExpGained - domainFodderOnce);
      cumulativeExpSpent += ap.cumulativeExpSpent; cumulativeMoraSpent += ap.cumulativeMoraSpent;
    }
    const cumulativeFodderExpGained = domainFodderOnce + recycledExpSum, resin = r * resinPerRun;
    points.push({
      runs: r, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain, expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      zeroGainProbability: Math.min(1, Math.max(0, zeroGainProb)), slotReplaceRate, cumulativeFodderExpGained, cumulativeExpSpent,
      netExpBalance: cumulativeFodderExpGained - cumulativeExpSpent, cumulativeMoraSpent,
    });
  }

  const rawActorGains = actorRuns.map(run => Math.max(0, run.result.points[run.result.points.length - 1]?.expectedGain ?? 0));
  const totalActorGain = rawActorGains.reduce((acc, v) => acc + v, 0);
  const actorBreakdowns: ActorEvolutionBreakdown[] = request.actors.map((actor, aIdx) => {
    const res = actorRuns[aIdx].result, last = res.points[res.points.length - 1], expectedGain = rawActorGains[aIdx];
    return {
      actorId: actor.actorId, actorName: resolveActorName(request.project, actor), expectedGain,
      expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      contributionShare: totalActorGain > 0 ? expectedGain / totalActorGain : 1 / actorCount,
      replaceProbabilityAtEnd: last ? Math.min(1, Math.max(0, 1 - last.zeroGainProbability)) : 0,
      slotDiagnosis: res.slotDiagnosis, weakestSlot: pickWeakestSlot(res.slotDiagnosis),
    };
  });

  return {
    result: {
      solverUsed: 'analytic', baseDamage, trials: 0, maxRuns, resinPerDay, points,
      finalGainHistogram: buildWeightedHistogram(finalGainValues, 18),
      slotDiagnosis: aggregateTeamSlotDiagnosis(actorBreakdowns),
      offPieceSlotRate: averageOffPieceRates(actorRuns.map(run => run.result.offPieceSlotRate)),
      actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    finalGainValues,
  };
}

/** Exact FORM analytic N-run artifact farming progression, EXP ledger, and slot/actor breakdown. */
export function simulateFarmingEvolutionAnalytic(request: FarmingEvolutionRequest): FarmingEvolutionResult {
  const output = runFarmingEvolutionAnalyticInternal(request);
  request.onProgress?.({ phase: 'analytic', completed: 1, total: 1, ratio: 1 });
  return output.result;
}
