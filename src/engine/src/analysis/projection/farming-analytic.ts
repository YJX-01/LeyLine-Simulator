import { createFastArtifactEvaluator, type FastArtifactPiece, type FastEvaluatorHandle } from '../fast-evaluator';
import {
  ARTIFACT_SLOTS, buildCheckpoints, buildPatternTemplates, buildPieceVec, collectRelevantSetIds, compileDropTables,
  computeSensitivityProfile, countActiveSets, dotProduct, evaluateComboArray, getReferenceComboEvaluator,
  insertIntoBucket, maskForMainStat, slotToIndex, tryUpdateBestFromNewPiece,
  type CompactPiece, type CompiledDropTables, type SensitivityProfile, type TrajectoryBest,
} from './farming-projection';
import { averageSubstatRollValue, buildWeightedHistogram, computeSequentialGuaranteeDistribution, summarizeWeightedQuantiles } from './probability';
import type {
  ArtifactSlot, FarmingChannelConfig, FarmingCheckpointPoint, FarmingEvolutionRequest, FarmingEvolutionResult,
  FarmingRoiCompareEntry, FarmingRoiCompareRequest, FarmingRoiCompareResult, SlotWeaknessDiagnosis, WeightedValue,
} from './types';

const GRID_BINS = 160;
const CONV_BINS = 220;
const MAX_DAMAGE_KEEP = 2;

interface SlotDropDist {
  finishProb: number;
  rejectAt0Prob: number;
  abandonAt: readonly [number, number, number, number];
  expectedExpSpent: number;
  expectedAbandonRecycle: number;
  uncondCdf: Float64Array;
}

interface SlotPmf {
  zeroProb: number;
  minVal: number;
  maxVal: number;
  entries: WeightedValue[];
}

const makeEmptySlotRecord = (): Record<ArtifactSlot, number> => ({ flower: 0, plume: 0, sands: 0, goblet: 0, circlet: 0 });

function interpolateCdf(cdf: Float64Array, maxScore: number, x: number): number {
  if (x <= 0) return cdf[0];
  if (x >= maxScore) return 1;
  const pos = (x / maxScore) * GRID_BINS;
  const lo = Math.floor(pos);
  const hi = Math.min(GRID_BINS, lo + 1);
  const frac = pos - lo;
  return cdf[lo] * (1 - frac) + cdf[hi] * frac;
}

function depositScoreMass(grid: Float64Array, maxScore: number, mean: number, variance: number, prob: number): void {
  if (!(prob > 0)) return;
  const clampedMean = Math.max(0, Math.min(maxScore, mean));
  const dx = maxScore / GRID_BINS;
  if (!(dx > 0)) { grid[0] += prob; return; }
  const centerPos = clampedMean / dx;
  if (variance <= (dx * 0.35) * (dx * 0.35)) {
    const lo = Math.min(GRID_BINS, Math.max(0, Math.floor(centerPos)));
    const hi = Math.min(GRID_BINS, lo + 1);
    const frac = centerPos - lo;
    grid[lo] += prob * (1 - frac);
    grid[hi] += prob * frac;
    return;
  }
  const varBins = variance / (dx * dx);
  const radius = Math.min(10, Math.max(1, Math.ceil(2.6 * Math.sqrt(varBins))));
  const centerIdx = Math.round(centerPos);
  const start = Math.max(0, centerIdx - radius);
  const end = Math.min(GRID_BINS, centerIdx + radius);
  let wSum = 0;
  for (let i = start; i <= end; i++) wSum += Math.exp((-0.5 * (i - centerPos) * (i - centerPos)) / varBins);
  if (!(wSum > 0)) { grid[Math.min(GRID_BINS, Math.max(0, centerIdx))] += prob; return; }
  for (let i = start; i <= end; i++) {
    grid[i] += prob * (Math.exp((-0.5 * (i - centerPos) * (i - centerPos)) / varBins) / wSum);
  }
}

function computeSubstatRollVariances(request: FarmingEvolutionRequest, profile: SensitivityProfile, tables: CompiledDropTables): Float64Array {
  const vars = new Float64Array(tables.substatKeys.length);
  const tw = request.probability.tierWeights;
  const twSum = tw[0] + tw[1] + tw[2] + tw[3];
  for (let i = 0; i < tables.substatKeys.length; i++) {
    const stat = tables.substatKeys[i];
    const statIdx = tables.substatStatIndices[i];
    if (statIdx < 0 || !(profile.heuristicWeights[statIdx] > 0)) continue;
    const tiers = request.substatTiers[stat];
    const mean = averageSubstatRollValue(tiers, tw);
    let v = 0;
    for (let t = 0; t < 4; t++) v += (tiers[t] - mean) * (tiers[t] - mean) * (tw[t] / twSum);
    vars[i] = profile.heuristicWeights[statIdx] * profile.heuristicWeights[statIdx] * v;
  }
  return vars;
}

function buildInitialMaskDistributions(validIndices: readonly number[], subWeights: Float64Array): { masks3: Map<number, number>; masks4: Map<number, number> } {
  let curr = new Map<number, number>([[0, 1]]);
  let masks3 = new Map<number, number>();
  for (let step = 0; step < 4; step++) {
    const next = new Map<number, number>();
    for (const [mask, prob] of curr.entries()) {
      let remWeight = 0;
      for (const s of validIndices) if ((mask & (1 << s)) === 0) remWeight += subWeights[s];
      if (!(remWeight > 0)) continue;
      for (const s of validIndices) {
        if ((mask & (1 << s)) !== 0) continue;
        const nm = mask | (1 << s);
        next.set(nm, (next.get(nm) ?? 0) + prob * (subWeights[s] / remWeight));
      }
    }
    curr = next;
    if (step === 2) masks3 = curr;
  }
  return { masks3, masks4: curr };
}

const packRolls = (r0: number, r1: number, r2: number, r3: number): number => r0 | (r1 << 3) | (r2 << 6) | (r3 << 9);
function unpackRolls(key: number, out: [number, number, number, number]): void {
  out[0] = key & 7; out[1] = (key >> 3) & 7; out[2] = (key >> 6) & 7; out[3] = (key >> 9) & 7;
}

function buildSingleSlotDropDist(
  slotIdx: number, fourLineProb: number, tables: CompiledDropTables, profile: SensitivityProfile,
  request: FarmingEvolutionRequest, subGains: Float64Array, subVars: Float64Array, maxScore: number,
): SlotDropDist {
  const { channel: { strategy }, probability } = request;
  const needMinInit = strategy.minUsefulInitialSubstats;
  const cpMin = [strategy.checkpointMinUsefulRolls['8'], strategy.checkpointMinUsefulRolls['12'], strategy.checkpointMinUsefulRolls['16'], 0] as const;
  const isKept = new Uint8Array(10);
  for (let i = 0; i < 10; i++) isKept[i] = subGains[i] > 0 || tables.substatUseful[i] === 1 ? 1 : 0;

  const mainStats = tables.slotMainStats[slotIdx], mainCdf = tables.slotMainCdf[slotIdx], mainUseful = tables.slotMainUseful[slotIdx];
  const mainStatIndices = tables.slotMainStatIndices[slotIdx], mainValues = tables.slotMainValues[slotIdx];
  const pmfGrid = new Float64Array(GRID_BINS + 1);
  let rejectAt0Prob = 0, probEnter4 = 0, finishProb = 0;
  const abandonAt: [number, number, number, number] = [0, 0, 0, 0];
  const rScratch: [number, number, number, number] = [0, 0, 0, 0];

  const keptListFromMask = (mask: number): number[] => {
    const res: number[] = [];
    for (let i = 0; i < 10; i++) if ((mask & (1 << i)) !== 0 && isKept[i] === 1) res.push(i);
    return res;
  };
  const countUsefulMask = (mask: number): number => {
    let c = 0;
    for (let i = 0; i < 10; i++) if ((mask & (1 << i)) !== 0 && tables.substatUseful[i] === 1) c += 1;
    return c;
  };

  for (let mIdx = 0; mIdx < mainStats.length; mIdx++) {
    const pMain = mIdx === 0 ? mainCdf[0] : mainCdf[mIdx] - mainCdf[mIdx - 1];
    if (!(pMain > 0)) continue;
    if (mainUseful[mIdx] === 0) { rejectAt0Prob += pMain; continue; }

    const mainMask = maskForMainStat(mainStats[mIdx], tables.substatKeys);
    const validIndices: number[] = [];
    for (let i = 0; i < 10; i++) if ((mainMask & (1 << i)) === 0 && tables.substatWeights[i] > 0) validIndices.push(i);
    const { masks3, masks4 } = buildInitialMaskDistributions(validIndices, tables.substatWeights);
    const mainStatIdx = mainStatIndices[mIdx];
    const mainScore = mainStatIdx >= 0 ? profile.heuristicWeights[mainStatIdx] * mainValues[mIdx] : 0;

    const groups = new Map<string, { kept: number[]; prob4Line: number; prob3Line: number }>();
    const ensureGroup = (kept: number[]) => {
      const key = kept.join(',');
      let g = groups.get(key);
      if (!g) { g = { kept, prob4Line: 0, prob3Line: 0 }; groups.set(key, g); }
      return g;
    };

    if (fourLineProb > 0) {
      for (const [mask, pMask] of masks4.entries()) {
        const prob = pMain * fourLineProb * pMask;
        if (countUsefulMask(mask) < needMinInit) rejectAt0Prob += prob;
        else { probEnter4 += prob; ensureGroup(keptListFromMask(mask)).prob4Line += prob; }
      }
    }
    if (1 - fourLineProb > 0) {
      for (const [mask3, pMask3] of masks3.entries()) {
        const prob3 = pMain * (1 - fourLineProb) * pMask3;
        const initUseful3 = countUsefulMask(mask3);
        const shouldGamble = strategy.gambleThreeLineToPlus4 && initUseful3 === needMinInit - 1;
        if (initUseful3 < needMinInit && !shouldGamble) { rejectAt0Prob += prob3; continue; }
        probEnter4 += prob3;
        let remWeight = 0;
        for (const s of validIndices) if ((mask3 & (1 << s)) === 0) remWeight += tables.substatWeights[s];
        for (const fourth of validIndices) {
          if ((mask3 & (1 << fourth)) !== 0) continue;
          const p4 = prob3 * (tables.substatWeights[fourth] / remWeight);
          if (shouldGamble && initUseful3 + tables.substatUseful[fourth] < needMinInit) abandonAt[0] += p4;
          else ensureGroup(keptListFromMask(mask3 | (1 << fourth))).prob3Line += p4;
        }
      }
    }

    for (const { kept, prob4Line, prob3Line } of groups.values()) {
      const k = kept.length, trashProb = (4 - k) * 0.25;
      const initKey = packRolls(k > 0 ? 1 : 0, k > 1 ? 1 : 0, k > 2 ? 1 : 0, k > 3 ? 1 : 0);
      let currStates = new Map<number, number>();
      if (prob3Line > 0) currStates.set(initKey, prob3Line);
      if (prob4Line > 0) {
        if (trashProb > 0) currStates.set(initKey, (currStates.get(initKey) ?? 0) + prob4Line * trashProb);
        unpackRolls(initKey, rScratch);
        for (let j = 0; j < k; j++) {
          rScratch[j] += 1;
          const nk = packRolls(rScratch[0], rScratch[1], rScratch[2], rScratch[3]);
          currStates.set(nk, (currStates.get(nk) ?? 0) + prob4Line * 0.25);
          rScratch[j] -= 1;
        }
      }

      for (let step = 0; step < 4; step++) {
        const nextStates = new Map<number, number>();
        const needUseful = cpMin[step];
        for (const [stateKey, stProb] of currStates.entries()) {
          unpackRolls(stateKey, rScratch);
          let usefulBase = 0;
          for (let j = 0; j < k; j++) if (tables.substatUseful[kept[j]] === 1) usefulBase += rScratch[j];
          if (trashProb > 0) {
            if (step < 3 && usefulBase < needUseful) abandonAt[step + 1] += stProb * trashProb;
            else nextStates.set(stateKey, (nextStates.get(stateKey) ?? 0) + stProb * trashProb);
          }
          for (let j = 0; j < k; j++) {
            if (step < 3 && usefulBase + tables.substatUseful[kept[j]] < needUseful) abandonAt[step + 1] += stProb * 0.25;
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

      for (const [stateKey, stProb] of currStates.entries()) {
        if (!(stProb > 0)) continue;
        finishProb += stProb;
        unpackRolls(stateKey, rScratch);
        let meanScore = mainScore, varScore = 0;
        for (let j = 0; j < k; j++) {
          meanScore += rScratch[j] * subGains[kept[j]];
          varScore += rScratch[j] * subVars[kept[j]];
        }
        depositScoreMass(pmfGrid, maxScore, meanScore, varScore, stProb);
      }
    }
  }

  const s4 = probEnter4 - abandonAt[0], s8 = s4 - abandonAt[1], s12 = s8 - abandonAt[2], s16 = s12 - abandonAt[3];
  const expectedExpSpent = probEnter4 * tables.exp04 + s4 * tables.stepExps[0] + s8 * tables.stepExps[1] + s12 * tables.stepExps[2] + s16 * tables.stepExps[3];
  const baseFodder = probability.enhancementExp.fiveStarBaseFodderExp, recycle = probability.enhancementExp.fodderRecycleRatio;
  const cumExp = [tables.exp04, tables.exp04 + tables.stepExps[0], tables.exp04 + tables.stepExps[0] + tables.stepExps[1], tables.exp04 + tables.stepExps[0] + tables.stepExps[1] + tables.stepExps[2]];
  const expectedAbandonRecycle = abandonAt.reduce((acc, p, idx) => acc + p * (baseFodder + cumExp[idx] * recycle), 0);

  const uncondCdf = new Float64Array(GRID_BINS + 1);
  const nonFinish = Math.max(0, 1 - finishProb);
  let cumFinish = 0;
  for (let i = 0; i <= GRID_BINS; i++) {
    cumFinish += pmfGrid[i];
    uncondCdf[i] = i === GRID_BINS ? 1 : Math.min(1, nonFinish + cumFinish);
  }
  return { finishProb, rejectAt0Prob, abandonAt, expectedExpSpent, expectedAbandonRecycle, uncondCdf };
}

function buildElixirSlotCdf(
  slotIdx: number, schedule: NonNullable<FarmingChannelConfig['elixirSchedule']>, elixirFourProb: number, guaranteedRolls: number,
  tables: CompiledDropTables, profile: SensitivityProfile, subGains: Float64Array, subVars: Float64Array, maxScore: number,
): Float64Array {
  const mainStat = schedule.mainStat ?? profile.bestMainStatBySlot[slotIdx];
  const mainPos = Math.max(0, tables.slotMainStats[slotIdx].indexOf(mainStat));
  const mainStatIdx = tables.slotMainStatIndices[slotIdx][mainPos];
  const mainScore = mainStatIdx >= 0 ? profile.heuristicWeights[mainStatIdx] * tables.slotMainValues[slotIdx][mainPos] : 0;

  const selectedIdxs: number[] = [];
  for (const st of [...(schedule.selectedSubstats ?? []), ...profile.topSubstats]) {
    if (selectedIdxs.length >= 2) break;
    if (st === mainStat) continue;
    const idx = tables.substatKeys.indexOf(st);
    if (idx >= 0 && !selectedIdxs.includes(idx)) selectedIdxs.push(idx);
  }
  const usedFixed = new Set(selectedIdxs), mainMask = maskForMainStat(mainStat, tables.substatKeys), remPool: number[] = [];
  let remTotalW = 0;
  for (let i = 0; i < 10; i++) {
    if ((mainMask & (1 << i)) === 0 && !usedFixed.has(i) && tables.substatWeights[i] > 0) { remPool.push(i); remTotalW += tables.substatWeights[i]; }
  }

  const dist4 = computeSequentialGuaranteeDistribution(5, guaranteedRolls, 2);
  const dist3 = computeSequentialGuaranteeDistribution(4, guaranteedRolls, 2);
  const pmfGrid = new Float64Array(GRID_BINS + 1);
  for (let a = 0; a < remPool.length; a++) {
    const idxA = remPool[a], wA = tables.substatWeights[idxA];
    for (let b = a + 1; b < remPool.length; b++) {
      const idxB = remPool[b], wB = tables.substatWeights[idxB];
      const pPair = (wA / remTotalW) * (wB / (remTotalW - wA)) + (wB / remTotalW) * (wA / (remTotalW - wB));
      if (!(pPair > 0)) continue;
      const s0 = selectedIdxs[0], s1 = selectedIdxs[1];
      const deposit = (branchProb: number, outcomes: typeof dist4) => {
        if (!(branchProb > 0)) return;
        for (const out of outcomes) {
          const r0 = 1 + out.counts[0], r1 = 1 + out.counts[1], r2 = 1 + out.counts[2], r3 = 1 + out.counts[3];
          const mean = mainScore + r0 * subGains[s0] + r1 * subGains[s1] + r2 * subGains[idxA] + r3 * subGains[idxB];
          const variance = r0 * subVars[s0] + r1 * subVars[s1] + r2 * subVars[idxA] + r3 * subVars[idxB];
          depositScoreMass(pmfGrid, maxScore, mean, variance, branchProb * out.probability);
        }
      };
      deposit(pPair * elixirFourProb, dist4);
      deposit(pPair * (1 - elixirFourProb), dist3);
    }
  }
  const cdf = new Float64Array(GRID_BINS + 1);
  let cum = 0;
  for (let i = 0; i <= GRID_BINS; i++) { cum += pmfGrid[i]; cdf[i] = i === GRID_BINS ? 1 : Math.min(1, cum); }
  return cdf;
}

function buildSingleRunCdf(
  domDist: SlotDropDist, sbDist: SlotDropDist | null, domRateForSet: number, sbActiveForSet: boolean, sbPerRun: number, pDouble: number,
): Float64Array {
  const out = new Float64Array(GRID_BINS + 1);
  const slotDomRate = 0.2 * domRateForSet, slotSbMean = sbActiveForSet && sbDist ? 0.2 * sbPerRun : 0;
  for (let i = 0; i <= GRID_BINS; i++) {
    const f1 = 1 - slotDomRate * (1 - domDist.uncondCdf[i]);
    const fDomRun = (1 - pDouble) * f1 + pDouble * f1 * f1;
    const fSbRun = slotSbMean > 0 && sbDist ? Math.exp(-slotSbMean * (1 - sbDist.uncondCdf[i])) : 1;
    out[i] = i === GRID_BINS ? 1 : Math.min(1, Math.max(0, fDomRun * fSbRun));
  }
  return out;
}

function getDomainSetRate(channel: FarmingChannelConfig, targetSetId: string, pTarget: number): number {
  let rate = 0;
  if (channel.domainSetId === targetSetId) rate += pTarget;
  if (channel.companionSetId === targetSetId) rate += 1 - pTarget;
  return Math.min(1, rate);
}

function expectedPositiveGainFromCdf(cdf: Float64Array, maxScore: number, threshold: number): number {
  const dx = maxScore / GRID_BINS;
  let expected = 0;
  for (let i = 1; i <= GRID_BINS; i++) {
    const prevX = (i - 1) * dx, currX = i * dx, p = Math.max(0, cdf[i] - cdf[i - 1]);
    if (!(p > 0) || currX <= threshold) continue;
    const mid = 0.5 * (Math.max(prevX, threshold) + currX);
    const frac = prevX < threshold ? (currX - threshold) / dx : 1;
    expected += p * frac * (mid - threshold);
  }
  return expected;
}

function buildSlotPmfFromCdf(cdf: Float64Array, maxScore: number, anchorV0: number, clampAtAnchor: boolean): SlotPmf {
  const dx = maxScore / GRID_BINS, entries: WeightedValue[] = [];
  if (clampAtAnchor) {
    const pAtAnchor = interpolateCdf(cdf, maxScore, anchorV0);
    if (pAtAnchor > 0) entries.push({ value: 0, probability: pAtAnchor });
    for (let i = 1; i <= GRID_BINS; i++) {
      const currX = i * dx, prevX = (i - 1) * dx;
      if (currX <= anchorV0 + 1e-12) continue;
      if (prevX < anchorV0) {
        const massAbove = Math.max(0, cdf[i] - pAtAnchor);
        if (massAbove > 0) entries.push({ value: 0.5 * (anchorV0 + currX) - anchorV0, probability: massAbove });
      } else {
        const p = Math.max(0, cdf[i] - cdf[i - 1]);
        if (p > 0) entries.push({ value: currX - anchorV0, probability: p });
      }
    }
    if (entries.length === 0) entries.push({ value: 0, probability: 1 });
    return { zeroProb: pAtAnchor, minVal: 0, maxVal: Math.max(0, maxScore - anchorV0), entries };
  }
  if (cdf[0] > 0) entries.push({ value: -anchorV0, probability: cdf[0] });
  for (let i = 1; i <= GRID_BINS; i++) {
    const p = Math.max(0, cdf[i] - cdf[i - 1]);
    if (p > 0) entries.push({ value: i * dx - anchorV0, probability: p });
  }
  if (entries.length === 0) entries.push({ value: -anchorV0, probability: 1 });
  return { zeroProb: 0, minVal: -anchorV0, maxVal: maxScore - anchorV0, entries };
}

function convolveFiveSlotPmfs(pmfs: readonly SlotPmf[]): WeightedValue[] {
  let minSum = 0, maxSum = 0;
  for (const pmf of pmfs) { minSum += pmf.minVal; maxSum += pmf.maxVal; }
  const totalSpan = maxSum - minSum;
  if (!(totalSpan > 1e-12)) return [{ value: minSum, probability: 1 }];
  const h = totalSpan / CONV_BINS;
  const discretize = (pmf: SlotPmf) => {
    const len = Math.max(1, Math.ceil((pmf.maxVal - pmf.minVal) / h) + 2), probs = new Float64Array(len);
    for (const item of pmf.entries) {
      if (!(item.probability > 0)) continue;
      const pos = Math.max(0, Math.min(len - 1, (item.value - pmf.minVal) / h));
      const lo = Math.floor(pos), hi = Math.min(len - 1, lo + 1), frac = pos - lo;
      probs[lo] += item.probability * (1 - frac);
      probs[hi] += item.probability * frac;
    }
    return { offset: pmf.minVal, probs };
  };
  let acc = discretize(pmfs[0]);
  for (let s = 1; s < 5; s++) {
    const cur = discretize(pmfs[s]), nextProbs = new Float64Array(acc.probs.length + cur.probs.length - 1);
    for (let i = 0; i < acc.probs.length; i++) {
      const pi = acc.probs[i];
      if (!(pi > 1e-16)) continue;
      for (let j = 0; j < cur.probs.length; j++) {
        const pj = cur.probs[j];
        if (pj > 1e-16) nextProbs[i + j] += pi * pj;
      }
    }
    acc = { offset: acc.offset + cur.offset, probs: nextProbs };
  }
  const result: WeightedValue[] = [];
  for (let i = 0; i < acc.probs.length; i++) if (acc.probs[i] > 1e-15) result.push({ value: acc.offset + i * h, probability: acc.probs[i] });
  return result.length > 0 ? result : [{ value: minSum, probability: 1 }];
}

function computeAtLeastKFilledProb(slotFilledProbs: readonly number[], k: number): number {
  if (k <= 0) return 1;
  const dp = new Float64Array(6);
  dp[0] = 1;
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
  const exps = scores.map(s => Math.exp(Math.max(-30, (s - maxS) * invScale)));
  const sum = exps.reduce((a, b) => a + b, 0);
  return sum > 0 ? exps.map(e => e / sum) : [0.2, 0.2, 0.2, 0.2, 0.2];
}

function resolveStartBuild(
  request: FarmingEvolutionRequest, handle: FastEvaluatorHandle, profile: SensitivityProfile, relevantSetIds: ReadonlySet<string>,
  baselineBySlot: readonly (CompactPiece | null)[], noArtifactDamage: number, reusableStats: Float64Array,
): { startPieces: (CompactPiece | null)[]; startDamage: number; startSatisfiesConstraint: boolean } {
  if (request.startMode === 'scratch') {
    return { startPieces: [null, null, null, null, null], startDamage: noArtifactDamage, startSatisfiesConstraint: request.setConstraint.mode === 'any' };
  }
  const templates = buildPatternTemplates(handle, request.setConstraint, relevantSetIds);
  if (request.startMode === 'current-build') {
    const pieces = [...baselineBySlot];
    const ev = evaluateComboArray(pieces, handle, request.statConstraints, reusableStats, request.setConstraint);
    const nonNull = pieces.filter((p): p is CompactPiece => p !== null);
    const activeOk = nonNull.length === 5 && (request.setConstraint.mode === 'any' || (templates.length > 0 && ev.tier >= 1));
    return { startPieces: pieces, startDamage: ev.score > 0 ? ev.score : noArtifactDamage, startSatisfiesConstraint: activeOk };
  }
  const pools: Map<string, CompactPiece[]>[] = Array.from({ length: 5 }, () => new Map());
  const seedBest: TrajectoryBest = { tier: 0, score: noArtifactDamage, pieces: [null, null, null, null, null], offPieceSlot: -1 };
  const combined: FastArtifactPiece[] = [...request.currentPieces];
  const seenIds = new Set(combined.map(p => p.id));
  for (const p of request.initialInventory ?? []) if (!seenIds.has(p.id)) { seenIds.add(p.id); combined.push(p); }
  for (const p of combined) {
    const sIdx = slotToIndex(p.slot);
    const baseMatch = baselineBySlot[sIdx]?.piece.id === p.id ? baselineBySlot[sIdx]! : null;
    const vec = baseMatch ? baseMatch.vec : buildPieceVec(p, profile.statIndexMap, profile.statCount);
    const compact: CompactPiece = baseMatch ?? {
      piece: p, setKey: relevantSetIds.has(p.setId) ? p.setId : '__off__', slotIdx: sIdx, vec,
      heuristic: dotProduct(vec, profile.heuristicWeights),
      constraintScore: profile.hasConstraints ? dotProduct(vec, profile.constraintWeights) : 0, isBaseline: false,
    };
    let bucket = pools[sIdx].get(compact.setKey);
    if (!bucket) { bucket = []; pools[sIdx].set(compact.setKey, bucket); }
    if (insertIntoBucket(bucket, compact, MAX_DAMAGE_KEEP, profile.hasConstraints)) {
      tryUpdateBestFromNewPiece(pools, compact, templates, handle, request.setConstraint, request.statConstraints, seedBest, reusableStats, profile.hasConstraints);
    }
  }
  return { startPieces: seedBest.pieces, startDamage: seedBest.score, startSatisfiesConstraint: seedBest.tier >= 1 };
}

function runFarmingEvolutionAnalyticInternal(request: FarmingEvolutionRequest): { result: FarmingEvolutionResult; finalGainValues: WeightedValue[] } {
  const tStart = performance.now();
  const maxRuns = Math.max(0, Math.floor(request.maxRuns));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const handle = createFastArtifactEvaluator({
    project: request.project, actorId: request.actorId, recordId: request.recordId, recordIds: request.recordIds,
    candidateSets: request.candidateSets, forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode,
  });
  if (!handle) throw new Error('Unable to initialize FastArtifactEvaluator for analytic farming projection.');

  const refEvaluator = getReferenceComboEvaluator(handle, request.setConstraint);
  const profile = computeSensitivityProfile(request, handle, refEvaluator);
  const tables = compileDropTables(request, profile);
  const relevantSetIds = collectRelevantSetIds(request, handle);
  const checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  const reusableStats = new Float64Array(profile.statCount);
  const noArtEval = handle.prepareSetCombo({})?.evaluateStats(reusableStats);
  const noArtifactDamage = noArtEval?.pass ? noArtEval.score : 0;
  const baselineBySlot: (CompactPiece | null)[] = [null, null, null, null, null];
  const baselineTotalVec = new Float64Array(profile.statCount);
  let baseDamage = noArtifactDamage;

  if (request.startMode !== 'scratch' && request.currentPieces.length > 0) {
    for (const p of request.currentPieces) {
      const sIdx = slotToIndex(p.slot), vec = buildPieceVec(p, profile.statIndexMap, profile.statCount);
      baselineBySlot[sIdx] = {
        piece: p, setKey: relevantSetIds.has(p.setId) ? p.setId : '__off__', slotIdx: sIdx, vec,
        heuristic: dotProduct(vec, profile.heuristicWeights),
        constraintScore: profile.hasConstraints ? dotProduct(vec, profile.constraintWeights) : 0, isBaseline: true,
      };
      for (let i = 0; i < profile.statCount; i++) baselineTotalVec[i] += vec[i];
    }
    const baseEvalObj = handle.prepareSetCombo(countActiveSets(request.currentPieces));
    if (baseEvalObj) {
      const c = baseEvalObj.evaluateStats(baselineTotalVec, request.statConstraints);
      baseDamage = c.pass ? c.score : (baseEvalObj.evaluateStats(baselineTotalVec).score || noArtifactDamage);
    }
  }

  const { startPieces, startDamage, startSatisfiesConstraint } = resolveStartBuild(
    request, handle, profile, relevantSetIds, baselineBySlot, noArtifactDamage, reusableStats,
  );
  const startTotalVec = new Float64Array(profile.statCount);
  for (const p of startPieces) if (p) for (let i = 0; i < profile.statCount; i++) startTotalVec[i] += p.vec[i];
  const refAtStart = refEvaluator.evaluateStats(startTotalVec, request.statConstraints);
  const setDelta = startSatisfiesConstraint ? 0 : ((refAtStart.pass ? refAtStart.score : refEvaluator.evaluateStats(startTotalVec).score) - startDamage);
  const v0Raw = startPieces.map(p => (p ? p.heuristic : 0));

  const subGains = new Float64Array(10);
  for (let i = 0; i < 10; i++) subGains[i] = profile.substatRollGains.get(tables.substatKeys[i]) ?? 0;
  const subVars = computeSubstatRollVariances(request, profile, tables);
  const maxTierSubs = Array.from({ length: 10 }, (_, i) => {
    const idx = tables.substatStatIndices[i];
    return idx >= 0 ? profile.heuristicWeights[idx] * request.substatTiers[tables.substatKeys[i]][3] : 0;
  }).sort((a, b) => b - a);
  const maxSubPart = 6 * maxTierSubs[0] + maxTierSubs[1] + maxTierSubs[2] + maxTierSubs[3];
  const maxScores = ARTIFACT_SLOTS.map((_, s) => {
    let maxMain = 0;
    for (let i = 0; i < tables.slotMainStats[s].length; i++) {
      const idx = tables.slotMainStatIndices[s][i];
      if (idx >= 0) maxMain = Math.max(maxMain, profile.heuristicWeights[idx] * tables.slotMainValues[s][i]);
    }
    return Math.max((maxMain + maxSubPart) * 1.02, v0Raw[s] * 1.05, 1e-6);
  });

  const { probability, channel } = request;
  const pTarget = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const { doubleFiveStarProbability: pDouble, fodderExpPerRun: fodderPerRun, resinPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const canStrongbox = Boolean(channel.strongboxSetId);
  const strongboxRatio = probability.strongbox.inputCount / Math.max(1, probability.strongbox.outputCount);

  const domDists: SlotDropDist[] = [], sbDists: SlotDropDist[] = [];
  let reject0DomSum = 0, reject0SbSum = 0, expDomAvg = 0, expSbAvg = 0, recycleDomAvg = 0, recycleSbAvg = 0, finishDomAvg = 0, finishSbAvg = 0;
  for (let s = 0; s < 5; s++) {
    const dom = buildSingleSlotDropDist(s, domainFourProb, tables, profile, request, subGains, subVars, maxScores[s]);
    domDists.push(dom); reject0DomSum += dom.rejectAt0Prob; expDomAvg += dom.expectedExpSpent; recycleDomAvg += dom.expectedAbandonRecycle; finishDomAvg += dom.finishProb;
    if (canStrongbox) {
      const sb = buildSingleSlotDropDist(s, strongboxFourProb, tables, profile, request, subGains, subVars, maxScores[s]);
      sbDists.push(sb); reject0SbSum += sb.rejectAt0Prob; expSbAvg += sb.expectedExpSpent; recycleSbAvg += sb.expectedAbandonRecycle; finishSbAvg += sb.finishProb;
    }
  }

  const rDom = reject0DomSum / 5, rSb = canStrongbox ? reject0SbSum / 5 : 0, dropsPerRun = 1 + pDouble;
  const sbPerRun = canStrongbox ? dropsPerRun * (rDom / (strongboxRatio - rSb)) : 0;
  const runCdfAll = Array.from({ length: 5 }, (_, s) => buildSingleRunCdf(domDists[s], sbDists[s] ?? null, 1, canStrongbox, sbPerRun, pDouble));
  const resolveSetRunCdfs = (setId: string): Float64Array[] => {
    const domRate = getDomainSetRate(channel, setId, pTarget), sbActive = canStrongbox && channel.strongboxSetId === setId;
    return Array.from({ length: 5 }, (_, s) => buildSingleRunCdf(domDists[s], sbDists[s] ?? null, domRate, sbActive, sbPerRun, pDouble));
  };

  let slotOnSetRunCdfs: Float64Array[], reqTargetSlots = 0, offPieceWeights = [0, 0, 0, 0, 0], setSlotMask = [true, true, true, true, true];
  const offPieceSlotRate = makeEmptySlotRecord();
  const softScale = Math.max(1e-6, 0.015 * Math.max(1, baseDamage));

  if (request.setConstraint.mode === 'set4') {
    reqTargetSlots = 4;
    const setId = request.setConstraint.setId;
    slotOnSetRunCdfs = resolveSetRunCdfs(setId);
    const endOn = slotOnSetRunCdfs.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], (startPieces[s]?.piece.setId === setId || !startSatisfiesConstraint) ? v0Raw[s] : 0));
    const endAll = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]));
    const totalIfOff = Array.from({ length: 5 }, (_, offIdx) =>
      ARTIFACT_SLOTS.reduce((sum, _, s) => sum + (s === offIdx ? endAll[s] : endOn[s] + ((startSatisfiesConstraint && startPieces[s]?.piece.setId !== setId) ? -v0Raw[s] : 0)), 0),
    );
    offPieceWeights = softmaxWeights(totalIfOff, softScale);
    let bestOff = 0;
    for (let s = 0; s < 5; s++) { offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s]; if (totalIfOff[s] > totalIfOff[bestOff]) bestOff = s; }
    setSlotMask[bestOff] = false;
  } else if (request.setConstraint.mode === 'set22') {
    reqTargetSlots = 4;
    const [rawA, rawB] = request.setConstraint.pairs[0] ?? [channel.domainSetId, channel.companionSetId ?? channel.domainSetId];
    if (rawA === rawB) {
      slotOnSetRunCdfs = resolveSetRunCdfs(rawA);
      const lifts = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]) - expectedPositiveGainFromCdf(slotOnSetRunCdfs[s].map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]));
      offPieceWeights = softmaxWeights(lifts, softScale);
      for (let s = 0; s < 5; s++) offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s];
    } else {
      const cdfsA = resolveSetRunCdfs(rawA), cdfsB = resolveSetRunCdfs(rawB);
      const gainA = cdfsA.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]));
      const gainB = cdfsB.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]));
      const gainAll = runCdfAll.map((c, s) => expectedPositiveGainFromCdf(c.map(p => Math.pow(p, maxRuns)), maxScores[s], v0Raw[s]));
      const lifts = gainAll.map((g, s) => g - Math.max(gainA[s], gainB[s]));
      offPieceWeights = softmaxWeights(lifts, softScale);
      let bestOff = 0;
      for (let s = 0; s < 5; s++) { offPieceSlotRate[ARTIFACT_SLOTS[s]] = offPieceWeights[s]; if (lifts[s] > lifts[bestOff]) bestOff = s; }
      const rem = [0, 1, 2, 3, 4].filter(s => s !== bestOff).sort((a, b) => (gainA[b] - gainB[b]) - (gainA[a] - gainB[a]));
      slotOnSetRunCdfs = [...runCdfAll];
      slotOnSetRunCdfs[rem[0]] = cdfsA[rem[0]]; slotOnSetRunCdfs[rem[1]] = cdfsA[rem[1]];
      slotOnSetRunCdfs[rem[2]] = cdfsB[rem[2]]; slotOnSetRunCdfs[rem[3]] = cdfsB[rem[3]];
      setSlotMask[bestOff] = false;
    }
  } else if (request.setConstraint.mode === 'set2') {
    reqTargetSlots = 2;
    const targetCdfs = resolveSetRunCdfs(request.setConstraint.setId);
    const order = [0, 1, 2, 3, 4].sort((a, b) =>
      (expectedPositiveGainFromCdf(runCdfAll[a].map(p => Math.pow(p, maxRuns)), maxScores[a], v0Raw[a]) - expectedPositiveGainFromCdf(targetCdfs[a].map(p => Math.pow(p, maxRuns)), maxScores[a], v0Raw[a]))
      - (expectedPositiveGainFromCdf(runCdfAll[b].map(p => Math.pow(p, maxRuns)), maxScores[b], v0Raw[b]) - expectedPositiveGainFromCdf(targetCdfs[b].map(p => Math.pow(p, maxRuns)), maxScores[b], v0Raw[b])),
    );
    slotOnSetRunCdfs = [...runCdfAll];
    slotOnSetRunCdfs[order[0]] = targetCdfs[order[0]]; slotOnSetRunCdfs[order[1]] = targetCdfs[order[1]];
    setSlotMask = [false, false, false, false, false]; setSlotMask[order[0]] = setSlotMask[order[1]] = true;
  } else {
    slotOnSetRunCdfs = runCdfAll;
  }

  const blendedRunCdfs = Array.from({ length: 5 }, (_, s) => {
    const w = offPieceWeights[s];
    if (!(w > 0) || request.setConstraint.mode === 'any' || request.setConstraint.mode === 'set2') return slotOnSetRunCdfs[s];
    const out = new Float64Array(GRID_BINS + 1);
    for (let i = 0; i <= GRID_BINS; i++) out[i] = (1 - w) * slotOnSetRunCdfs[s][i] + w * runCdfAll[s][i];
    return out;
  });

  let elixirSlotIdx = -1;
  let elixirCdf: Float64Array | null = null;
  const elixirEveryRuns = channel.elixirSchedule?.everyRuns ?? 0;
  if (channel.elixirSchedule && elixirEveryRuns > 0) {
    if (channel.elixirSchedule.slot === 'auto-weakest') {
      const refSub = (profile.substatRollGains.get(profile.topSubstats[0]) ?? 0) * 2.5 + (profile.substatRollGains.get(profile.topSubstats[1]) ?? 0) * 2.5;
      let maxGap = -Infinity;
      elixirSlotIdx = 0;
      for (let s = 0; s < 5; s++) {
        const p = startPieces[s], mainIdx = p ? profile.statIndexMap.get(p.piece.mainStat) : undefined;
        const mainContrib = p && mainIdx !== undefined ? p.piece.mainValue * profile.heuristicWeights[mainIdx] : 0;
        const gap = p ? refSub - (p.heuristic - mainContrib) : refSub;
        if (gap > maxGap) { maxGap = gap; elixirSlotIdx = s; }
      }
    } else elixirSlotIdx = slotToIndex(channel.elixirSchedule.slot);
    elixirCdf = buildElixirSlotCdf(elixirSlotIdx, channel.elixirSchedule, elixirFourProb, probability.elixir.guaranteedRolls, tables, profile, subGains, subVars, maxScores[elixirSlotIdx]);
  }

  const baseFodder = probability.enhancementExp.fiveStarBaseFodderExp, recycleRatio = probability.enhancementExp.fodderRecycleRatio, moraPerExp = probability.enhancementExp.moraPerExp;
  const fiveStarFullRecycle = baseFodder + tables.exp020 * recycleRatio;
  const expPerRun = dropsPerRun * (expDomAvg / 5) + sbPerRun * (expSbAvg / 5);
  const abandonRecyclePerRun = dropsPerRun * (recycleDomAvg / 5) + sbPerRun * (recycleSbAvg / 5);
  const zeroRejectFodderPerRun = canStrongbox ? 0 : dropsPerRun * rDom * baseFodder;
  const finishedPerRun = dropsPerRun * (finishDomAvg / 5) + sbPerRun * (finishSbAvg / 5);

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

  const points: FarmingCheckpointPoint[] = [];
  let finalGainValues: WeightedValue[] = [{ value: 0, probability: 1 }];
  let endSlotCdfs = slotCdfsAtRuns(maxRuns);

  for (let cpIdx = 0; cpIdx < checkpoints.length; cpIdx++) {
    const r = checkpoints[cpIdx], elxCount = elixirEveryRuns > 0 ? Math.floor(r / elixirEveryRuns) : 0;
    const cdfs = r === maxRuns ? endSlotCdfs : slotCdfsAtRuns(r);
    const slotReplaceRate = makeEmptySlotRecord();
    let gainDistribution: WeightedValue[], zeroGainProb = 1;

    if (r === 0) {
      const delta0 = startDamage - baseDamage;
      gainDistribution = [{ value: delta0, probability: 1 }];
      zeroGainProb = delta0 <= 1e-9 ? 1 : 0;
      for (let s = 0; s < 5; s++) slotReplaceRate[ARTIFACT_SLOTS[s]] = startPieces[s] && (!baselineBySlot[s] || startPieces[s]!.piece.id !== baselineBySlot[s]!.piece.id) ? 1 : 0;
    } else if (startSatisfiesConstraint) {
      const convolvedGains = convolveFiveSlotPmfs(cdfs.map((cdf, s) => buildSlotPmfFromCdf(cdf, maxScores[s], v0Raw[s], true)));
      const baseShift = startDamage - baseDamage;
      gainDistribution = baseShift !== 0 ? convolvedGains.map(item => ({ value: item.value + baseShift, probability: item.probability })) : convolvedGains;
      zeroGainProb = baseShift > 1e-9 ? 0 : 1;
      for (let s = 0; s < 5; s++) {
        const pKeepOld = interpolateCdf(cdfs[s], maxScores[s], v0Raw[s]);
        const alreadyReplaced = Boolean(startPieces[s] && (!baselineBySlot[s] || startPieces[s]!.piece.id !== baselineBySlot[s]!.piece.id));
        slotReplaceRate[ARTIFACT_SLOTS[s]] = alreadyReplaced ? 1 : Math.max(0, Math.min(1, 1 - pKeepOld));
        if (baseShift <= 1e-9) zeroGainProb *= pKeepOld;
      }
    } else {
      const pSetActive = computeAtLeastKFilledProb(cdfs.map((cdf, s) => (setSlotMask[s] ? Math.max(0, 1 - cdf[0]) : 1)), reqTargetSlots);
      const rawSwitchGains = convolveFiveSlotPmfs(cdfs.map((cdf, s) => buildSlotPmfFromCdf(cdf, maxScores[s], v0Raw[s], !setSlotMask[s])));
      const switchShift = (startDamage - baseDamage) + setDelta;
      let pPosSum = 0, zeroMass = 1 - pSetActive;
      const merged: WeightedValue[] = [];
      for (const item of rawSwitchGains) {
        const netGain = item.value + switchShift, p = pSetActive * item.probability;
        if (netGain <= 1e-9) zeroMass += p;
        else { pPosSum += p; merged.push({ value: netGain, probability: p }); }
      }
      if (zeroMass > 0) merged.unshift({ value: 0, probability: zeroMass });
      gainDistribution = merged.length > 0 ? merged : [{ value: 0, probability: 1 }];
      zeroGainProb = Math.min(1, Math.max(0, zeroMass));
      for (let s = 0; s < 5; s++) {
        const pDropAny = Math.max(0, 1 - cdfs[s][0]);
        slotReplaceRate[ARTIFACT_SLOTS[s]] = request.startMode === 'scratch' ? pDropAny : Math.min(1, pPosSum * pDropAny);
      }
    }

    if (cpIdx === checkpoints.length - 1) { finalGainValues = gainDistribution; endSlotCdfs = cdfs; }
    const damageSummary = summarizeWeightedQuantiles(gainDistribution.map(item => ({ value: baseDamage + item.value, probability: item.probability })));
    const expectedGain = damageSummary.mean - baseDamage, expectedGainRatio = baseDamage > 0 ? expectedGain / baseDamage : 0;
    const resin = r * resinPerRun, cumSpent = r * expPerRun + elxCount * tables.exp020, totalFinished = r * finishedPerRun;
    const keptLimit = MAX_DAMAGE_KEEP * 5 * (canStrongbox ? 2 : 1);
    const evictedFinished = Math.max(0, totalFinished - keptLimit * (1 - Math.exp(-totalFinished / Math.max(1, keptLimit))));
    const cumFodder = r * (fodderPerRun + zeroRejectFodderPerRun + abandonRecyclePerRun) + evictedFinished * fiveStarFullRecycle;

    points.push({
      runs: r, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain, expectedGainRatio,
      zeroGainProbability: zeroGainProb, slotReplaceRate, cumulativeFodderExpGained: cumFodder,
      cumulativeExpSpent: cumSpent, netExpBalance: cumFodder - cumSpent, cumulativeMoraSpent: cumSpent * moraPerExp,
    });
  }

  const lastPoint = points[points.length - 1];
  const slotMarginalGains = ARTIFACT_SLOTS.map((_, s) =>
    expectedPositiveGainFromCdf(endSlotCdfs[s], maxScores[s], startSatisfiesConstraint ? v0Raw[s] : Math.max(0, v0Raw[s] - Math.max(0, setDelta) / Math.max(1, reqTargetSlots))),
  );
  const totalMarginal = slotMarginalGains.reduce((a, b) => a + b, 0);
  const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
    slot, currentPieceId: baselineBySlot[s]?.piece.id ?? null,
    replaceProbabilityAtEnd: lastPoint ? lastPoint.slotReplaceRate[slot] : 0,
    marginalSlotGain: slotMarginalGains[s], weaknessShare: totalMarginal > 0 ? slotMarginalGains[s] / totalMarginal : 0,
    currentPercentile: baselineBySlot[s] ? interpolateCdf(endSlotCdfs[s], maxScores[s], v0Raw[s]) : 0,
  }));

  return {
    result: {
      solverUsed: 'analytic', baseDamage, trials: 0, maxRuns, resinPerDay, points,
      finalGainHistogram: buildWeightedHistogram(finalGainValues, 18), slotDiagnosis, offPieceSlotRate,
      elapsedMs: performance.now() - tStart,
    },
    finalGainValues,
  };
}

/** Exact FORM analytic N-run artifact farming progression, EXP ledger, and slot weakness diagnosis. */
export function simulateFarmingEvolutionAnalytic(request: FarmingEvolutionRequest): FarmingEvolutionResult {
  const output = runFarmingEvolutionAnalyticInternal(request);
  request.onProgress?.({ phase: 'analytic', completed: 1, total: 1, ratio: 1 });
  return output.result;
}

/** Exact FORM analytic comparison across multiple farming/strongbox/elixir channels sorted by gain per 1000 resin. */
export function compareFarmingRoiAnalytic(request: FarmingRoiCompareRequest): FarmingRoiCompareResult {
  const tStart = performance.now();
  const runs = Math.max(0, Math.floor(request.runs));
  const resin = runs * request.probability.domainDrop.resinPerRun;
  const totalChannels = request.channels.length;
  const entries: FarmingRoiCompareEntry[] = [];
  let baseDamage = 0;

  for (let cIdx = 0; cIdx < totalChannels; cIdx++) {
    if (request.shouldAbort?.()) break;
    const channel = request.channels[cIdx];
    const { result, finalGainValues } = runFarmingEvolutionAnalyticInternal({
      ...request, channel, maxRuns: runs, checkpoints: runs > 0 ? [0, runs] : [0],
    });
    if (cIdx === 0) baseDamage = result.baseDamage;
    const finalPoint = result.points[result.points.length - 1];
    const thresh2 = result.baseDamage > 0 ? result.baseDamage * 0.02 : 1e-9;
    const thresh5 = result.baseDamage > 0 ? result.baseDamage * 0.05 : 1e-9;
    let prob2 = 0, prob5 = 0;
    for (const item of finalGainValues) {
      if (item.value >= thresh2 - 1e-12) prob2 += item.probability;
      if (item.value >= thresh5 - 1e-12) prob5 += item.probability;
    }
    const expectedGain = finalPoint ? finalPoint.expectedGain : 0;
    const expectedGainRatio = finalPoint ? finalPoint.expectedGainRatio : 0;
    entries.push({
      channelId: channel.id, label: channel.label, runs, resin, days: finalPoint ? finalPoint.days : 0,
      baseDamage: result.baseDamage, damage: finalPoint ? finalPoint.damage : summarizeWeightedQuantiles([]),
      expectedGain, expectedGainRatio,
      gainPer1000Resin: resin > 0 ? (expectedGain / resin) * 1000 : 0,
      gainRatioPer1000Resin: resin > 0 ? (expectedGainRatio / resin) * 1000 : 0,
      zeroGainProbability: finalPoint ? finalPoint.zeroGainProbability : 1,
      probGainAtLeast2Pct: Math.min(1, Math.max(0, prob2)), probGainAtLeast5Pct: Math.min(1, Math.max(0, prob5)),
      netExpBalance: finalPoint ? finalPoint.netExpBalance : 0,
      slotReplaceRate: finalPoint ? finalPoint.slotReplaceRate : makeEmptySlotRecord(),
      offPieceSlotRate: result.offPieceSlotRate, gainHistogram: result.finalGainHistogram,
    });
    request.onProgress?.({
      phase: `comparing:${channel.id}`, completed: cIdx + 1, total: totalChannels,
      ratio: totalChannels > 0 ? (cIdx + 1) / totalChannels : 1,
    });
  }

  entries.sort((a, b) => b.gainPer1000Resin - a.gainPer1000Resin);
  return { solverUsed: 'analytic', baseDamage, runs, resin, entries, elapsedMs: performance.now() - tStart };
}
