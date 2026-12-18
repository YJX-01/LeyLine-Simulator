import { substatStatKeys, type StatKey, type SubstatStatKey } from '@leyline/schema';
import type { FastArtifactPiece, FastEvaluatorHandle, OptimizerStatConstraints, PanelStats, SetComboEvaluator } from '../fast-evaluator';
import type { OptimizerSetConstraint } from '../optimizer';
import { averageSubstatRollValue, enhancementExpBetween } from './probability';
import type { ArtifactSlot, EnhanceStrategyConfig, FarmingEvolutionRequest, SeededRng } from './types';

export const ARTIFACT_SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const FLAT_SUBSTATS = new Set<SubstatStatKey>(['hp', 'attack', 'defense']);
const CONSTRAINT_SPECS: readonly {
  key: keyof OptimizerStatConstraints;
  panelKey: keyof PanelStats;
  substat: SubstatStatKey;
  mainStats: readonly StatKey[];
}[] = [
  { key: 'minHp', panelKey: 'hp', substat: 'hpPercent', mainStats: ['hp', 'hpPercent'] },
  { key: 'minAttack', panelKey: 'attack', substat: 'attackPercent', mainStats: ['attack', 'attackPercent'] },
  { key: 'minDefense', panelKey: 'defense', substat: 'defensePercent', mainStats: ['defense', 'defensePercent'] },
  { key: 'minElementalMastery', panelKey: 'elementalMastery', substat: 'elementalMastery', mainStats: ['elementalMastery'] },
  { key: 'minEnergyRecharge', panelKey: 'energyRecharge', substat: 'energyRecharge', mainStats: ['energyRecharge'] },
  { key: 'minCritRate', panelKey: 'critRate', substat: 'critRate', mainStats: ['critRate'] },
  { key: 'minCritDamage', panelKey: 'critDamage', substat: 'critDamage', mainStats: ['critDamage'] },
];

export interface CompactPiece {
  piece: FastArtifactPiece;
  setKey: string;
  slotIdx: number;
  vec: Float64Array;
  heuristic: number;
  constraintScore: number;
  isBaseline: boolean;
}

export interface SensitivityProfile {
  statCount: number;
  statIndexMap: Map<StatKey, number>;
  heuristicWeights: Float64Array;
  constraintWeights: Float64Array;
  hasConstraints: boolean;
  usefulSubstats: Set<SubstatStatKey>;
  topSubstats: SubstatStatKey[];
  usefulMainStatsBySlot: Set<StatKey>[];
  bestMainStatBySlot: StatKey[];
  substatRollGains: Map<SubstatStatKey, number>;
}

export interface CompiledDropTables {
  slotMainStats: StatKey[][];
  slotMainStatIndices: Int32Array[];
  slotMainValues: Float64Array[];
  slotMainCdf: Float64Array[];
  slotMainUseful: Uint8Array[];
  substatKeys: readonly SubstatStatKey[];
  substatStatIndices: Int32Array;
  substatWeights: Float64Array;
  substatUseful: Uint8Array;
  substatTiersFlat: Float64Array;
  tierCdf: Float64Array;
  exp04: number;
  stepExps: readonly [number, number, number, number];
  exp020: number;
}

export interface SetPatternTemplate {
  buckets: [string, string, string, string, string];
  evaluator: SetComboEvaluator;
}

export interface TrajectoryBest {
  tier: number;
  score: number;
  pieces: (CompactPiece | null)[];
  offPieceSlot: number;
}

export interface DropSimShared {
  tables: CompiledDropTables;
  profile: SensitivityProfile;
  relevantSetIds: ReadonlySet<string>;
  strategy: EnhanceStrategyConfig;
  domainSetId: string;
  fiveStarBaseFodderExp: number;
  fodderRecycleRatio: number;
  moraPerExp: number;
  canStrongbox: boolean;
  rng: SeededRng;
  subIdxs: Int32Array;
  subVals: Float64Array;
}

export interface TrialLedger {
  fodderExpGained: number;
  expSpent: number;
  moraSpent: number;
  strongboxBuffer: number;
}

export const slotToIndex = (slot: ArtifactSlot): number => {
  for (let i = 0; i < 5; i++) if (ARTIFACT_SLOTS[i] === slot) return i;
  return 0;
};

const hasAnyStatConstraint = (c: OptimizerStatConstraints | undefined): boolean =>
  Boolean(c && CONSTRAINT_SPECS.some(spec => c[spec.key] !== undefined));

export function buildPieceVec(piece: FastArtifactPiece, statIndexMap: ReadonlyMap<StatKey, number>, statCount: number): Float64Array {
  const vec = new Float64Array(statCount);
  const mainIdx = statIndexMap.get(piece.mainStat);
  if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) vec[mainIdx] += piece.mainValue;
  for (let i = 0; i < piece.substats.length; i++) {
    const subIdx = statIndexMap.get(piece.substats[i].stat);
    if (subIdx !== undefined && Number.isFinite(piece.substats[i].value)) vec[subIdx] += piece.substats[i].value;
  }
  return vec;
}

export function dotProduct(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export function countActiveSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const raw: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const id = pieces[i].setId;
    if (id && id !== '__other__' && id !== '__off__') raw[id] = (raw[id] ?? 0) + 1;
  }
  const active: Record<string, number> = {};
  for (const [id, count] of Object.entries(raw)) if (count >= 2) active[id] = count >= 4 ? 4 : 2;
  return active;
}

export function matchesSetConstraint(pieces: readonly FastArtifactPiece[], constraint: OptimizerSetConstraint): boolean {
  if (pieces.length < 5) return false;
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) counts[pieces[i].setId] = (counts[pieces[i].setId] ?? 0) + 1;
  if (constraint.mode === 'set4') return (counts[constraint.setId] ?? 0) >= 4;
  if (constraint.mode === 'set2') return (counts[constraint.setId] ?? 0) >= 2;
  if (constraint.mode === 'any') return true;
  return constraint.pairs.some(([a, b]) => (a === b ? (counts[a] ?? 0) >= 4 : (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2));
}

export function findOffPieceSlot(pieces: readonly (CompactPiece | null)[], constraint: OptimizerSetConstraint): number {
  if (pieces.some(p => p === null)) return -1;
  if (constraint.mode === 'set4') return pieces.findIndex(p => p!.piece.setId !== constraint.setId);
  const counts: Record<string, number> = {};
  for (let s = 0; s < 5; s++) counts[pieces[s]!.piece.setId] = (counts[pieces[s]!.piece.setId] ?? 0) + 1;
  if (constraint.mode === 'set22') {
    for (const [a, b] of constraint.pairs) {
      if (a === b && (counts[a] ?? 0) >= 4) return pieces.findIndex(p => p!.piece.setId !== a);
      if (a !== b && (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2) {
        return pieces.findIndex(p => p!.piece.setId !== a && p!.piece.setId !== b);
      }
    }
    return -1;
  }
  if (constraint.mode === 'set2') return pieces.findIndex(p => p!.piece.setId !== constraint.setId && (counts[p!.piece.setId] ?? 0) < 2);
  return pieces.findIndex(p => (counts[p!.piece.setId] ?? 0) < 2);
}

export function getReferenceComboEvaluator(handle: FastEvaluatorHandle, constraint: OptimizerSetConstraint): SetComboEvaluator {
  if (constraint.mode === 'set4') {
    const ev = handle.prepareSetCombo({ [constraint.setId]: 4 });
    if (ev) return ev;
  } else if (constraint.mode === 'set2') {
    const ev = handle.prepareSetCombo({ [constraint.setId]: 2 });
    if (ev) return ev;
  } else if (constraint.mode === 'set22' && constraint.pairs.length > 0) {
    const [a, b] = constraint.pairs[0];
    const ev = handle.prepareSetCombo(a === b ? { [a]: 4 } : { [a]: 2, [b]: 2 });
    if (ev) return ev;
  }
  const fallback = handle.prepareSetCombo({});
  if (!fallback) throw new Error('Unable to prepare reference SetComboEvaluator for farming projection.');
  return fallback;
}

export function computeSensitivityProfile(
  request: FarmingEvolutionRequest,
  handle: FastEvaluatorHandle,
  refEvaluator: SetComboEvaluator,
): SensitivityProfile {
  const statCount = handle.statKeys.length;
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((key, idx) => [key, idx]));
  const hasConstraints = hasAnyStatConstraint(request.statConstraints);
  const baseVec = new Float64Array(statCount);

  if (request.currentPieces.length > 0) {
    for (const p of request.currentPieces) {
      const pVec = buildPieceVec(p, statIndexMap, statCount);
      for (let i = 0; i < statCount; i++) baseVec[i] += pVec[i];
    }
  } else {
    const hpIdx = statIndexMap.get('hp');
    const atkIdx = statIndexMap.get('attack');
    if (hpIdx !== undefined) baseVec[hpIdx] += request.artifactMain[5].hp[20];
    if (atkIdx !== undefined) baseVec[atkIdx] += request.artifactMain[5].attack[20];
  }

  const baseEval = refEvaluator.evaluateStats(baseVec);
  const baseScore = baseEval.pass ? baseEval.score : 0;
  const basePanel = refEvaluator.readPanel(baseVec);
  const heuristicWeights = new Float64Array(statCount);
  const constraintWeights = new Float64Array(statCount);
  const probeVec = new Float64Array(statCount);
  const substatRollGains = new Map<SubstatStatKey, number>();

  const probeGain = (idx: number, delta: number): number => {
    probeVec.set(baseVec);
    probeVec[idx] += delta;
    const res = refEvaluator.evaluateStats(probeVec);
    return res.pass ? Math.max(0, res.score - baseScore) : 0;
  };

  let maxSubstatGain = 0;
  for (const stat of substatStatKeys) {
    const idx = statIndexMap.get(stat);
    const rollStep = averageSubstatRollValue(request.substatTiers[stat], request.probability.tierWeights);
    if (idx === undefined || !(rollStep > 0)) continue;
    const gain = probeGain(idx, rollStep);
    substatRollGains.set(stat, gain);
    heuristicWeights[idx] = gain / rollStep;
    if (gain > maxSubstatGain) maxSubstatGain = gain;
    if (hasConstraints && request.statConstraints) {
      const probePanel = refEvaluator.readPanel(probeVec);
      for (const spec of CONSTRAINT_SPECS) {
        if (request.statConstraints[spec.key] === undefined) continue;
        const diff = probePanel[spec.panelKey] - basePanel[spec.panelKey];
        if (Number.isFinite(diff) && diff > 0) constraintWeights[idx] += (diff / rollStep) * (spec.substat === stat ? 1 : 0.5);
      }
    }
  }

  for (const stat of handle.statKeys) {
    const idx = statIndexMap.get(stat);
    const mainVal = request.artifactMain[5][stat]?.[20];
    if (idx === undefined || heuristicWeights[idx] > 0 || !mainVal || !(mainVal > 0)) continue;
    const gain = probeGain(idx, mainVal);
    if (gain > 0) heuristicWeights[idx] = gain / mainVal;
  }

  const usefulSubstats = new Set<SubstatStatKey>();
  for (const stat of substatStatKeys) {
    const gain = substatRollGains.get(stat) ?? 0;
    const rel = maxSubstatGain > 0 ? gain / maxSubstatGain : 0;
    if (gain > 0 && rel >= (FLAT_SUBSTATS.has(stat) ? 0.5 : 0.15) && (baseScore <= 0 || gain / baseScore > 1e-4)) {
      usefulSubstats.add(stat);
    }
  }
  if (request.statConstraints) {
    for (const spec of CONSTRAINT_SPECS) {
      if (request.statConstraints[spec.key] === undefined) continue;
      usefulSubstats.add(spec.substat);
      const idx = statIndexMap.get(spec.substat);
      if (idx !== undefined && constraintWeights[idx] <= 0) constraintWeights[idx] = 1;
    }
  }
  if (usefulSubstats.size === 0) {
    usefulSubstats.add('critRate');
    usefulSubstats.add('critDamage');
    usefulSubstats.add('attackPercent');
  }

  const topSubstats = [...substatStatKeys].sort((a, b) => (substatRollGains.get(b) ?? 0) - (substatRollGains.get(a) ?? 0));
  const usefulMainStatsBySlot: Set<StatKey>[] = [];
  const bestMainStatBySlot: StatKey[] = [];

  for (let s = 0; s < 5; s++) {
    const weights = request.probability.mainStatWeights[ARTIFACT_SLOTS[s]];
    const candidates = Object.keys(weights) as StatKey[];
    const gains = new Map<StatKey, number>();
    let maxGain = 0;
    let bestMain = candidates[0];
    for (const mainStat of candidates) {
      const idx = statIndexMap.get(mainStat);
      const val = request.artifactMain[5][mainStat]?.[20] ?? 0;
      const gain = idx !== undefined && val > 0 ? probeGain(idx, val) : 0;
      gains.set(mainStat, gain);
      if (gain > maxGain) {
        maxGain = gain;
        bestMain = mainStat;
      }
    }

    const usefulSet = new Set<StatKey>();
    if (s < 2) {
      for (const mainStat of candidates) usefulSet.add(mainStat);
    } else {
      for (const mainStat of candidates) if (maxGain > 0 && (gains.get(mainStat) ?? 0) >= maxGain * 0.45) usefulSet.add(mainStat);
      if (request.statConstraints) {
        for (const spec of CONSTRAINT_SPECS) {
          if (request.statConstraints[spec.key] === undefined) continue;
          for (const st of spec.mainStats) {
            if (weights[st] !== undefined) {
              usefulSet.add(st);
              const idx = statIndexMap.get(st);
              if (idx !== undefined && constraintWeights[idx] <= 0) constraintWeights[idx] = 1;
            }
          }
        }
      }
      if (usefulSet.size === 0) for (const mainStat of candidates) usefulSet.add(mainStat);
    }
    usefulMainStatsBySlot.push(usefulSet);
    bestMainStatBySlot.push(bestMain);
  }

  return { statCount, statIndexMap, heuristicWeights, constraintWeights, hasConstraints, usefulSubstats, topSubstats, usefulMainStatsBySlot, bestMainStatBySlot, substatRollGains };
}

export function compileDropTables(request: FarmingEvolutionRequest, profile: SensitivityProfile): CompiledDropTables {
  const { probability, artifactMain, substatTiers } = request;
  const slotMainStats: StatKey[][] = [], slotMainStatIndices: Int32Array[] = [], slotMainValues: Float64Array[] = [], slotMainCdf: Float64Array[] = [], slotMainUseful: Uint8Array[] = [];
  for (let s = 0; s < 5; s++) {
    const entries = (Object.entries(probability.mainStatWeights[ARTIFACT_SLOTS[s]]) as [StatKey, number | undefined][])
      .filter((e): e is [StatKey, number] => e[1] != null && e[1] > 0);
    const totalW = entries.reduce((acc, [, w]) => acc + w, 0);
    const n = entries.length, keys: StatKey[] = new Array(n), indices = new Int32Array(n), values = new Float64Array(n), cdf = new Float64Array(n), useful = new Uint8Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const [st, w] = entries[i];
      keys[i] = st; indices[i] = profile.statIndexMap.get(st) ?? -1; values[i] = artifactMain[5][st][20];
      acc += w / totalW; cdf[i] = i === n - 1 ? 1 : acc; useful[i] = profile.usefulMainStatsBySlot[s].has(st) ? 1 : 0;
    }
    slotMainStats.push(keys); slotMainStatIndices.push(indices); slotMainValues.push(values); slotMainCdf.push(cdf); slotMainUseful.push(useful);
  }
  const subCount = substatStatKeys.length, substatStatIndices = new Int32Array(subCount), substatWeights = new Float64Array(subCount), substatUseful = new Uint8Array(subCount), substatTiersFlat = new Float64Array(subCount * 4);
  for (let i = 0; i < subCount; i++) {
    const stat = substatStatKeys[i];
    substatStatIndices[i] = profile.statIndexMap.get(stat) ?? -1; substatWeights[i] = probability.substatWeights[stat];
    substatUseful[i] = profile.usefulSubstats.has(stat) ? 1 : 0; substatTiersFlat.set(substatTiers[stat], i * 4);
  }
  const tw = probability.tierWeights, twSum = tw[0] + tw[1] + tw[2] + tw[3];
  return {
    slotMainStats, slotMainStatIndices, slotMainValues, slotMainCdf, slotMainUseful, substatKeys: substatStatKeys, substatStatIndices, substatWeights, substatUseful, substatTiersFlat,
    tierCdf: new Float64Array([tw[0] / twSum, (tw[0] + tw[1]) / twSum, (tw[0] + tw[1] + tw[2]) / twSum, 1]),
    exp04: enhancementExpBetween(0, 4, probability),
    stepExps: [enhancementExpBetween(4, 8, probability), enhancementExpBetween(8, 12, probability), enhancementExpBetween(12, 16, probability), enhancementExpBetween(16, 20, probability)],
    exp020: enhancementExpBetween(0, 20, probability),
  };
}

export function collectRelevantSetIds(request: FarmingEvolutionRequest, handle: FastEvaluatorHandle): Set<string> {
  const relevant = new Set<string>();
  const { setConstraint, channel, currentPieces, initialInventory } = request;
  if (setConstraint.mode === 'set4' || setConstraint.mode === 'set2') relevant.add(setConstraint.setId);
  else if (setConstraint.mode === 'set22') for (const [a, b] of setConstraint.pairs) { relevant.add(a); relevant.add(b); }
  if (setConstraint.mode === 'set2' || setConstraint.mode === 'any') {
    for (const id of [channel.domainSetId, channel.companionSetId, channel.strongboxSetId]) {
      if (id && handle.availableSetIds.has(id)) relevant.add(id);
    }
    if (setConstraint.mode === 'any') {
      for (const p of currentPieces) if (handle.availableSetIds.has(p.setId)) relevant.add(p.setId);
      for (const p of initialInventory ?? []) if (handle.availableSetIds.has(p.setId)) relevant.add(p.setId);
    }
  }
  return relevant;
}

export function buildPatternTemplates(handle: FastEvaluatorHandle, constraint: OptimizerSetConstraint, relevantSetIds: ReadonlySet<string>): SetPatternTemplate[] {
  const templates: SetPatternTemplate[] = [];
  const push = (buckets: [string, string, string, string, string], counts: Record<string, number>): void => {
    const evaluator = handle.prepareSetCombo(counts);
    if (evaluator) templates.push({ buckets, evaluator });
  };
  const pushSet4 = (s: string): void => {
    push([s, s, s, s, s], { [s]: 4 });
    for (let off = 0; off < 5; off++) {
      const b: [string, string, string, string, string] = [s, s, s, s, s];
      b[off] = '__off__';
      push(b, { [s]: 4 });
    }
  };
  if (constraint.mode === 'set4') pushSet4(constraint.setId);
  else if (constraint.mode === 'set22') {
    const seen = new Set<string>();
    for (const [rawA, rawB] of constraint.pairs) {
      const [a, b] = rawA <= rawB ? [rawA, rawB] : [rawB, rawA];
      const key = `${a}\0${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (a === b) { pushSet4(a); continue; }
      const counts = { [a]: 2, [b]: 2 };
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
        for (let k = j + 1; k < 5; k++) {
          const t3: [string, string, string, string, string] = [b, b, b, b, b];
          t3[i] = t3[j] = t3[k] = a;
          push(t3, counts);
        }
        const t2: [string, string, string, string, string] = [b, b, b, b, b];
        t2[i] = t2[j] = a;
        push(t2, counts);
        for (let off = 0; off < 5; off++) if (off !== i && off !== j) {
          const tOff: [string, string, string, string, string] = [b, b, b, b, b];
          tOff[off] = '__off__';
          tOff[i] = tOff[j] = a;
          push(tOff, counts);
        }
      }
    }
  } else if (constraint.mode === 'set2') {
    const s = constraint.setId;
    push([s, s, s, s, s], { [s]: 4 });
    for (const o of [...[...relevantSetIds].filter(id => id !== s), '__off__']) {
      const counts = o === '__off__' ? { [s]: 2 } : { [s]: 2, [o]: 2 };
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
        const t: [string, string, string, string, string] = [o, o, o, o, o];
        t[i] = t[j] = s;
        push(t, counts);
      }
    }
  }
  return templates;
}

export function buildCheckpoints(maxRuns: number, explicit?: readonly number[]): number[] {
  const clampedMax = Math.max(0, Math.floor(maxRuns));
  if (explicit && explicit.length > 0) {
    const set = new Set<number>();
    for (const val of explicit) if (Number.isFinite(val)) set.add(Math.max(0, Math.min(clampedMax, Math.floor(val))));
    if (set.size > 0) return [...set].sort((a, b) => a - b);
  }
  if (clampedMax === 0) return [0];
  if (clampedMax <= 10) return Array.from({ length: clampedMax + 1 }, (_, i) => i);
  const set = new Set<number>([0, clampedMax]);
  for (const frac of [0, 0.03, 0.07, 0.12, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9, 1]) set.add(Math.round(frac * clampedMax));
  return [...set].sort((a, b) => a - b);
}

/** Return `-1` if rejected, `bucket.length` to push, or index `0..length-1` to replace. */
export function findBucketReplaceIndex(
  bucket: readonly CompactPiece[] | undefined,
  heuristic: number,
  constraintScore: number,
  maxDamageKeep: number,
  hasConstraints: boolean,
): number {
  const maxTotal = hasConstraints ? maxDamageKeep + 1 : maxDamageKeep;
  if (!bucket || bucket.length < maxTotal) return bucket ? bucket.length : 0;
  const lastIdx = bucket.length - 1;
  if (!hasConstraints) return heuristic > bucket[lastIdx].heuristic + 1e-12 ? lastIdx : -1;
  let constrIdx = 0;
  for (let i = 1; i < bucket.length; i++) if (bucket[i].constraintScore > bucket[constrIdx].constraintScore) constrIdx = i;
  for (let i = lastIdx; i >= 0; i--) {
    if (i !== constrIdx) {
      if (heuristic > bucket[i].heuristic + 1e-12) return i;
      break;
    }
  }
  return constraintScore > bucket[constrIdx].constraintScore + 1e-12 ? lastIdx : -1;
}

export function insertIntoBucket(bucket: CompactPiece[], candidate: CompactPiece, maxDamageKeep: number, hasConstraints: boolean): boolean {
  const idx = findBucketReplaceIndex(bucket, candidate.heuristic, candidate.constraintScore, maxDamageKeep, hasConstraints);
  if (idx < 0) return false;
  if (idx >= bucket.length) bucket.push(candidate);
  else bucket[idx] = candidate;
  if (bucket.length > 1) bucket.sort((a, b) => b.heuristic - a.heuristic);
  return true;
}

export function evaluateComboArray(
  pieces: readonly (CompactPiece | null)[],
  handle: FastEvaluatorHandle,
  statConstraints: OptimizerStatConstraints | undefined,
  reusableStats: Float64Array,
  constraint: OptimizerSetConstraint,
): { tier: number; score: number } {
  reusableStats.fill(0);
  const nonNull: FastArtifactPiece[] = [];
  for (let s = 0; s < 5; s++) {
    const p = pieces[s];
    if (!p) continue;
    nonNull.push(p.piece);
    for (let i = 0; i < reusableStats.length; i++) reusableStats[i] += p.vec[i];
  }
  const ev = handle.prepareSetCombo(countActiveSets(nonNull));
  if (!ev) return { tier: 0, score: 0 };
  const setMatch = matchesSetConstraint(nonNull, constraint);
  const constrained = ev.evaluateStats(reusableStats, statConstraints);
  if (constrained.pass) return { tier: setMatch ? 2 : 0, score: constrained.score };
  const unconstrained = ev.evaluateStats(reusableStats);
  return { tier: setMatch ? 1 : 0, score: unconstrained.pass ? unconstrained.score : 0 };
}

export function tryUpdateBestFromNewPiece(
  pools: Map<string, CompactPiece[]>[],
  newPiece: CompactPiece,
  templates: readonly SetPatternTemplate[],
  handle: FastEvaluatorHandle,
  constraint: OptimizerSetConstraint,
  statConstraints: OptimizerStatConstraints | undefined,
  currentBest: TrajectoryBest,
  reusableStats: Float64Array,
  hasConstraints: boolean,
): void {
  const targetSlot = newPiece.slotIdx;
  const statCount = reusableStats.length;
  const acceptIfBetter = (res: { tier: number; score: number }, chosen: readonly (CompactPiece | null)[]): void => {
    if (res.tier > currentBest.tier || (res.tier === currentBest.tier && res.score > currentBest.score + 1e-12)) {
      currentBest.tier = res.tier;
      currentBest.score = res.score;
      for (let s = 0; s < 5; s++) currentBest.pieces[s] = chosen[s];
      currentBest.offPieceSlot = findOffPieceSlot(currentBest.pieces, constraint);
    }
  };
  const refineSlotList = (
    chosen: (CompactPiece | null)[],
    slotLists: readonly (readonly CompactPiece[])[],
    evalFn: () => { tier: number; score: number },
    skipLowHeuristic: boolean,
  ): void => {
    let bestLocal = evalFn();
    acceptIfBetter(bestLocal, chosen);
    for (let s = 0; s < 5; s++) {
      const list = slotLists[s];
      if (s === targetSlot || list.length <= 1 || (skipLowHeuristic && list[1].heuristic < list[0].heuristic * 0.9)) continue;
      let bestChoice = chosen[s];
      for (let k = 1; k < list.length; k++) {
        chosen[s] = list[k];
        const candRes = evalFn();
        acceptIfBetter(candRes, chosen);
        if (candRes.tier > bestLocal.tier || (candRes.tier === bestLocal.tier && candRes.score > bestLocal.score + 1e-12)) {
          bestLocal = candRes;
          bestChoice = list[k];
        }
      }
      chosen[s] = bestChoice;
    }
  };

  if (templates.length > 0 && constraint.mode !== 'any') {
    const scored: { tpl: SetPatternTemplate; upper: number }[] = [];
    for (let t = 0; t < templates.length; t++) {
      const tpl = templates[t];
      if (tpl.buckets[targetSlot] !== newPiece.setKey) continue;
      let upper = newPiece.heuristic;
      let feasible = true;
      for (let s = 0; s < 5; s++) {
        if (s === targetSlot) continue;
        const list = pools[s].get(tpl.buckets[s]);
        if (!list || list.length === 0) { feasible = false; break; }
        upper += list[0].heuristic;
      }
      if (feasible) scored.push({ tpl, upper });
    }
    if (scored.length > 1) scored.sort((a, b) => b.upper - a.upper);
    const bestUpper = scored.length > 0 ? scored[0].upper : 0;
    const maxTemplates = Math.min(scored.length, hasConstraints ? 8 : 3);
    const chosen: CompactPiece[] = new Array(5);
    const slotLists: CompactPiece[][] = new Array(5);

    for (let t = 0; t < maxTemplates; t++) {
      if (!hasConstraints && t > 0 && scored[t].upper < bestUpper * 0.94) break;
      const tpl = scored[t].tpl;
      chosen[targetSlot] = newPiece;
      slotLists[targetSlot] = [];
      for (let s = 0; s < 5; s++) {
        if (s !== targetSlot) {
          const list = pools[s].get(tpl.buckets[s])!;
          slotLists[s] = list;
          chosen[s] = list[0];
        }
      }
      const evalChosen = (): { tier: number; score: number } => {
        reusableStats.fill(0);
        for (let s = 0; s < 5; s++) {
          const v = chosen[s].vec;
          for (let i = 0; i < statCount; i++) reusableStats[i] += v[i];
        }
        const passRes = tpl.evaluator.evaluateStats(reusableStats, statConstraints);
        if (passRes.pass) return { tier: 2, score: passRes.score };
        if (!statConstraints) return { tier: 0, score: 0 };
        const rawRes = tpl.evaluator.evaluateStats(reusableStats);
        return rawRes.pass ? { tier: 1, score: rawRes.score } : { tier: 0, score: 0 };
      };
      if (t === 0 || hasConstraints) refineSlotList(chosen, slotLists, evalChosen, !hasConstraints);
      else acceptIfBetter(evalChosen(), chosen);
    }
    if (currentBest.tier >= 1) return;
  }

  if (constraint.mode === 'any') {
    const chosen: (CompactPiece | null)[] = [null, null, null, null, null];
    chosen[targetSlot] = newPiece;
    const allBuckets: CompactPiece[][] = [[], [], [], [], []];
    for (let s = 0; s < 5; s++) {
      if (s === targetSlot) { allBuckets[s] = [newPiece]; continue; }
      const merged: CompactPiece[] = [];
      for (const list of pools[s].values()) merged.push(...list);
      merged.sort((a, b) => b.heuristic - a.heuristic);
      allBuckets[s] = merged.slice(0, 4);
      chosen[s] = allBuckets[s][0] ?? null;
    }
    refineSlotList(chosen, allBuckets, () => evaluateComboArray(chosen, handle, statConstraints, reusableStats, constraint), false);
    return;
  }

  if (currentBest.tier === 0) {
    const chosen: (CompactPiece | null)[] = [...currentBest.pieces];
    chosen[targetSlot] = newPiece;
    const res = evaluateComboArray(chosen, handle, statConstraints, reusableStats, constraint);
    if (res.score > currentBest.score + 1e-12 || currentBest.pieces[targetSlot] === null) {
      currentBest.score = Math.max(currentBest.score, res.score);
      currentBest.pieces[targetSlot] = newPiece;
      currentBest.offPieceSlot = -1;
    }
  }
}

export function sampleCdfIndex(cdf: Float64Array, r: number): number {
  for (let i = 0; i < cdf.length - 1; i++) if (r <= cdf[i]) return i;
  return cdf.length - 1;
}

export function sampleSubstatFast(tables: CompiledDropTables, usedMask: number, rng: SeededRng): number {
  const weights = tables.substatWeights;
  let total = 0;
  for (let i = 0; i < 10; i++) if ((usedMask & (1 << i)) === 0) total += weights[i];
  let target = rng.next() * total;
  let lastValid = 0;
  for (let i = 0; i < 10; i++) {
    if ((usedMask & (1 << i)) !== 0) continue;
    lastValid = i;
    target -= weights[i];
    if (target <= 0) return i;
  }
  return lastValid;
}

export function maskForMainStat(mainStat: StatKey, substatKeys: readonly SubstatStatKey[]): number {
  for (let i = 0; i < 10; i++) if (substatKeys[i] === mainStat) return 1 << i;
  return 0;
}

export function sampleTierRollValue(tables: CompiledDropTables, subIdx: number, rng: SeededRng): number {
  return tables.substatTiersFlat[subIdx * 4 + sampleCdfIndex(tables.tierCdf, rng.next())];
}

export function computeScalarScores(
  mainStatIdx: number,
  mainValue: number,
  subIdxs: Int32Array,
  subVals: Float64Array,
  tables: CompiledDropTables,
  profile: SensitivityProfile,
): { heuristic: number; constraintScore: number } {
  const hw = profile.heuristicWeights;
  let heuristic = mainStatIdx >= 0 ? hw[mainStatIdx] * mainValue : 0;
  let constraintScore = 0;
  for (let i = 0; i < 4; i++) {
    const mapped = tables.substatStatIndices[subIdxs[i]];
    if (mapped >= 0) heuristic += hw[mapped] * subVals[i];
  }
  if (profile.hasConstraints) {
    const cw = profile.constraintWeights;
    if (mainStatIdx >= 0) constraintScore += cw[mainStatIdx] * mainValue;
    for (let i = 0; i < 4; i++) {
      const mapped = tables.substatStatIndices[subIdxs[i]];
      if (mapped >= 0) constraintScore += cw[mapped] * subVals[i];
    }
  }
  return { heuristic, constraintScore };
}

export function materializeCompactPiece(
  id: string,
  setId: string,
  setKey: string,
  slotIdx: number,
  mainStat: StatKey,
  mainValue: number,
  heuristic: number,
  constraintScore: number,
  shared: DropSimShared,
): CompactPiece {
  const { tables, profile, subIdxs, subVals } = shared;
  const vec = new Float64Array(profile.statCount);
  const mainStatIdx = profile.statIndexMap.get(mainStat);
  if (mainStatIdx !== undefined) vec[mainStatIdx] += mainValue;
  const substats: { stat: StatKey; value: number }[] = new Array(4);
  for (let i = 0; i < 4; i++) {
    const subIdx = subIdxs[i];
    const val = subVals[i];
    substats[i] = { stat: tables.substatKeys[subIdx], value: val };
    const mapped = tables.substatStatIndices[subIdx];
    if (mapped >= 0) vec[mapped] += val;
  }
  return { piece: { id, setId, slot: ARTIFACT_SLOTS[slotIdx], mainStat, mainValue, substats }, setKey, slotIdx, vec, heuristic, constraintScore, isBaseline: false };
}
