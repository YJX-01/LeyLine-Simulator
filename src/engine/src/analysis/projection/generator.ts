import {
  substatStatKeys,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactRollTiers,
  type ArtifactSetDefinition,
  type FiveStarSubstatTierTable,
  type Project,
  type StatKey,
  type SubstatStatKey,
} from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type OptimizerStatConstraints,
  type PanelStats,
  type SetComboEvaluator,
} from '../fast-evaluator';
import type { OptimizerSetConstraint } from '../optimizer';
import {
  averageSubstatRollValue,
  createSeededRng,
  sampleDistinctSubstats,
  sampleMainStat,
  sampleSubstatTierRoll,
} from './probability';
import type {
  ArtifactGenerateRequest,
  ArtifactGenerateResult,
  ArtifactSlot,
  GeneratedArtifactOutput,
  GeneratorRollTierPolicy,
  SeededRng,
} from './types';

const SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const SLOT_INDEX: Readonly<Record<ArtifactSlot, number>> = { flower: 0, plume: 1, sands: 2, goblet: 3, circlet: 4 };
const FLAT_SUBSTATS = new Set<SubstatStatKey>(['hp', 'attack', 'defense']);

const CANONICAL_FILLER_ORDER: readonly SubstatStatKey[] = [
  'defense', 'hp', 'defensePercent', 'hpPercent', 'attack',
  'energyRecharge', 'elementalMastery', 'attackPercent', 'critRate', 'critDamage',
];

const PANEL_CONSTRAINTS: readonly {
  panelKey: keyof PanelStats;
  constraintKey: keyof OptimizerStatConstraints;
  substats: readonly SubstatStatKey[];
}[] = [
  { panelKey: 'hp', constraintKey: 'minHp', substats: ['hpPercent', 'hp'] },
  { panelKey: 'attack', constraintKey: 'minAttack', substats: ['attackPercent', 'attack'] },
  { panelKey: 'defense', constraintKey: 'minDefense', substats: ['defensePercent', 'defense'] },
  { panelKey: 'elementalMastery', constraintKey: 'minElementalMastery', substats: ['elementalMastery'] },
  { panelKey: 'energyRecharge', constraintKey: 'minEnergyRecharge', substats: ['energyRecharge'] },
  { panelKey: 'critRate', constraintKey: 'minCritRate', substats: ['critRate'] },
  { panelKey: 'critDamage', constraintKey: 'minCritDamage', substats: ['critDamage'] },
];

const GOBLET_ELEMENTAL_STATS: readonly StatKey[] = [
  'pyroBonus', 'hydroBonus', 'electroBonus', 'cryoBonus',
  'anemoBonus', 'geoBonus', 'dendroBonus', 'physicalBonus',
];

interface SetAssignment {
  slotSetIds: [string, string, string, string, string];
  setCounts: Record<string, number>;
  primarySetId: string;
  secondarySetId?: string;
}

interface UsefulStatsProfile {
  usefulStats: SubstatStatKey[];
  usefulSet: ReadonlySet<SubstatStatKey>;
  fillerOrder: SubstatStatKey[];
  marginalGains: Readonly<Record<SubstatStatKey, number>>;
}

interface BudgetPieceState {
  slot: ArtifactSlot;
  slotIndex: number;
  setId: string;
  mainStat: StatKey;
  mainValue: number;
  rollsByStat: Map<SubstatStatKey, number>;
  effectiveRolls: number;
}

interface TierLookupTables {
  cumTiers: Map<SubstatStatKey, ArtifactRollTiers[]>[];
  cumValues: Map<SubstatStatKey, number[]>[];
}

interface BudgetOptCtx {
  request: ArtifactGenerateRequest;
  evaluator: SetComboEvaluator;
  statKeys: readonly StatKey[];
  statIndexMap: Map<StatKey, number>;
  profile: UsefulStatsProfile;
  tierTables: TierLookupTables;
  totalRollsPerPiece: number;
  targetBudget: number;
}

interface SimPiece {
  slotIndex: number;
  setId: string;
  mainStat: StatKey;
  mainValue: number;
  stats: [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey];
  rolls: [number, number, number, number];
  tiers: [ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers];
  heuristic: number;
  constraintScore: number;
}

function roundStatValue(value: number): number {
  return Math.round(value * 1e10) / 1e10;
}

function computeTiersValue(stat: SubstatStatKey, tiers: ArtifactRollTiers, substatTiers: FiveStarSubstatTierTable): number {
  const t = substatTiers[stat];
  return roundStatValue(tiers[0] * t[0] + tiers[1] * t[1] + tiers[2] * t[2] + tiers[3] * t[3]);
}

function getMainStatValue(artifactMain: ArtifactMainTable, stat: StatKey, rarity: 4 | 5 = 5, level = 20): number {
  return artifactMain[String(rarity) as '4' | '5']?.[stat]?.[level] ?? 0;
}

function getRequestedMainStat(request: ArtifactGenerateRequest, slot: ArtifactSlot): StatKey | undefined {
  if (slot === 'flower') return 'hp';
  if (slot === 'plume') return 'attack';
  return request.mainStats?.[slot];
}

function countSetIds(pieces: readonly { setId: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let i = 0; i < pieces.length; i++) {
    const id = pieces[i].setId;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

function matchesSetConstraint(pieces: readonly { setId: string }[], constraint: OptimizerSetConstraint): boolean {
  if (pieces.length < 5) return false;
  const counts = countSetIds(pieces);
  if (constraint.mode === 'set4') return (counts[constraint.setId] ?? 0) >= 4;
  if (constraint.mode === 'set2') return (counts[constraint.setId] ?? 0) >= 2;
  if (constraint.mode === 'any') return true;
  return constraint.pairs.some(([a, b]) => (a === b ? (counts[a] ?? 0) >= 4 : (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2));
}

function buildAvailableSetMap(project: Project, candidateSets: readonly ArtifactSetDefinition[]): Map<string, ArtifactSetDefinition> {
  const map = new Map<string, ArtifactSetDefinition>();
  for (const actor of project.candidate.actors) {
    if (actor.build) for (const set of actor.build.sets) map.set(set.id, set);
  }
  for (const set of candidateSets) map.set(set.id, set);
  return map;
}

function assignSlotsForCounts(
  desired: readonly { setId: string; count: number }[],
  availableSets: ReadonlyMap<string, ArtifactSetDefinition>,
  preferGobletOffPiece: boolean,
): [string, string, string, string, string] | null {
  const slotOrder = preferGobletOffPiece ? [0, 1, 2, 4, 3] : [0, 1, 2, 3, 4];
  const result: (string | null)[] = [null, null, null, null, null];
  for (const { setId, count } of [...desired].sort((a, b) => b.count - a.count)) {
    const setDef = availableSets.get(setId);
    if (!setDef) return null;
    let remaining = count;
    for (const slotIdx of slotOrder) {
      if (remaining <= 0) break;
      if (result[slotIdx] === null && setDef.slots.includes(SLOTS[slotIdx])) {
        result[slotIdx] = setId;
        remaining--;
      }
    }
    if (remaining > 0) return null;
  }
  return result.some(id => id === null) ? null : (result as [string, string, string, string, string]);
}

function buildFourPieceAssignment(setId: string, availableSets: ReadonlyMap<string, ArtifactSetDefinition>): SetAssignment | null {
  const offId = [...availableSets.keys()].find(id => id !== setId && availableSets.get(id)!.slots.includes('goblet'))
    ?? [...availableSets.keys()].find(id => id !== setId)
    ?? setId;
  const slotSetIds = offId !== setId
    ? (assignSlotsForCounts([{ setId, count: 4 }, { setId: offId, count: 1 }], availableSets, true)
      ?? assignSlotsForCounts([{ setId, count: 5 }], availableSets, false))
    : assignSlotsForCounts([{ setId, count: 5 }], availableSets, false);
  if (!slotSetIds) return null;
  return { slotSetIds, setCounts: countSetIds(slotSetIds.map(id => ({ setId: id }))), primarySetId: setId };
}

function resolveSetAssignments(request: ArtifactGenerateRequest, availableSets: ReadonlyMap<string, ArtifactSetDefinition>): SetAssignment[] {
  const { setConstraint } = request;
  const actor = request.project.candidate.actors.find(a => a.id === request.actorId);
  const allSetIds = [...availableSets.keys()];

  if (setConstraint.mode === 'set4') {
    const built = buildFourPieceAssignment(setConstraint.setId, availableSets);
    return built ? [built] : [];
  }
  if (setConstraint.mode === 'set22') {
    const assignments: SetAssignment[] = [];
    const seen = new Set<string>();
    for (const [setA, setB] of setConstraint.pairs) {
      if (!availableSets.has(setA) || !availableSets.has(setB)) continue;
      if (setA === setB) {
        const built = buildFourPieceAssignment(setA, availableSets);
        if (built && !seen.has(built.slotSetIds.join(','))) {
          seen.add(built.slotSetIds.join(','));
          assignments.push(built);
        }
        continue;
      }
      const offId = allSetIds.find(id => id !== setA && id !== setB && availableSets.get(id)!.slots.includes('goblet'))
        ?? allSetIds.find(id => id !== setA && id !== setB)
        ?? setA;
      const desired = offId !== setA && offId !== setB
        ? [{ setId: setA, count: 2 }, { setId: setB, count: 2 }, { setId: offId, count: 1 }]
        : [{ setId: setA, count: 3 }, { setId: setB, count: 2 }];
      const slotSetIds = assignSlotsForCounts(desired, availableSets, true);
      if (!slotSetIds) continue;
      const key = slotSetIds.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      assignments.push({ slotSetIds, setCounts: countSetIds(slotSetIds.map(id => ({ setId: id }))), primarySetId: setA, secondarySetId: setB });
    }
    return assignments;
  }
  if (setConstraint.mode === 'set2') {
    const setId = setConstraint.setId;
    if (!availableSets.has(setId)) return [];
    const others = allSetIds.filter(id => id !== setId);
    const desired = others.length >= 3
      ? [{ setId, count: 2 }, { setId: others[0], count: 1 }, { setId: others[1], count: 1 }, { setId: others[2], count: 1 }]
      : others.length === 2
        ? [{ setId, count: 3 }, { setId: others[0], count: 1 }, { setId: others[1], count: 1 }]
        : others.length === 1
          ? [{ setId, count: 3 }, { setId: others[0], count: 2 }]
          : [{ setId, count: 5 }];
    const slotSetIds = assignSlotsForCounts(desired, availableSets, true);
    return slotSetIds ? [{ slotSetIds, setCounts: countSetIds(slotSetIds.map(id => ({ setId: id }))), primarySetId: setId }] : [];
  }
  const fallbackSetId = request.candidateSets[0]?.id ?? actor?.build?.sets[0]?.id ?? allSetIds[0];
  if (!fallbackSetId) return [];
  const built = buildFourPieceAssignment(fallbackSetId, availableSets);
  return built ? [built] : [];
}

function computeBaselineDamage(request: ArtifactGenerateRequest, handle: FastEvaluatorHandle): number {
  const actor = request.project.candidate.actors.find(a => a.id === request.actorId);
  const currentPieces: FastArtifactPiece[] = (actor?.build?.artifacts ?? []).map(item => ({
    id: item.id,
    setId: item.setId,
    slot: item.slot,
    mainStat: item.mainStat,
    mainValue: getMainStatValue(request.artifactMain, item.mainStat, item.rarity, item.level),
    substats: item.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
  }));
  const evaluator = handle.prepareSetCombo(countSetIds(currentPieces)) ?? handle.prepareSetCombo({});
  if (!evaluator) return 0;
  const res = evaluator.evaluatePieces(currentPieces);
  return res.pass ? res.score : 0;
}

function hasAnyConstraint(constraints?: OptimizerStatConstraints): boolean {
  return Boolean(constraints && PANEL_CONSTRAINTS.some(entry => constraints[entry.constraintKey] !== undefined));
}

function analyzeUsefulStats(
  evaluator: SetComboEvaluator,
  statKeys: readonly StatKey[],
  substatTiers: FiveStarSubstatTierTable,
  statConstraints?: OptimizerStatConstraints,
): UsefulStatsProfile {
  const statIndexMap = new Map<StatKey, number>(statKeys.map((k, i) => [k, i]));
  const baseEval = evaluator.evaluateStats(new Float64Array(statKeys.length));
  const baseScore = baseEval.pass ? baseEval.score : 0;
  const threshold = Math.max(1e-9, Math.abs(baseScore) * 1e-9);
  const probeVec = new Float64Array(statKeys.length);
  const marginalGains = {} as Record<SubstatStatKey, number>;
  const usefulSet = new Set<SubstatStatKey>();

  let bestSingleRollGain = 0;
  for (const stat of substatStatKeys) {
    const idx = statIndexMap.get(stat);
    if (idx === undefined) { marginalGains[stat] = 0; continue; }
    const avgRoll = averageSubstatRollValue(substatTiers[stat]);
    probeVec.fill(0);
    probeVec[idx] = avgRoll;
    const eval1 = evaluator.evaluateStats(probeVec);
    probeVec[idx] = avgRoll * 4;
    const eval4 = evaluator.evaluateStats(probeVec);
    const gain = Math.max(eval1.pass ? eval1.score - baseScore : 0, eval4.pass ? (eval4.score - baseScore) / 4 : 0);
    marginalGains[stat] = gain;
    if (gain > bestSingleRollGain) bestSingleRollGain = gain;
  }

  for (const stat of substatStatKeys) {
    const gain = marginalGains[stat];
    if (!(gain > threshold)) continue;
    if (FLAT_SUBSTATS.has(stat) && bestSingleRollGain > 0 && gain < 0.5 * bestSingleRollGain) continue;
    usefulSet.add(stat);
  }

  if (statConstraints) {
    for (const entry of PANEL_CONSTRAINTS) {
      if (statConstraints[entry.constraintKey] !== undefined) for (const sub of entry.substats) usefulSet.add(sub);
    }
  }
  if (usefulSet.size === 0) {
    usefulSet.add('critRate'); usefulSet.add('critDamage'); usefulSet.add('attackPercent'); usefulSet.add('energyRecharge');
  }

  const usefulStats = [...usefulSet].sort((a, b) => marginalGains[b] - marginalGains[a]);
  const canonicalRank = new Map<SubstatStatKey, number>(CANONICAL_FILLER_ORDER.map((s, idx) => [s, idx]));
  const fillerOrder = [...substatStatKeys].sort((a, b) => {
    const uDiff = (usefulSet.has(a) ? 1 : 0) - (usefulSet.has(b) ? 1 : 0);
    if (uDiff !== 0) return uDiff;
    const gDiff = marginalGains[a] - marginalGains[b];
    return Math.abs(gDiff) > 1e-12 ? gDiff : (canonicalRank.get(a) ?? 99) - (canonicalRank.get(b) ?? 99);
  });
  return { usefulStats, usefulSet, fillerOrder, marginalGains };
}

function buildPieceOutput(
  id: string, setId: string, slot: ArtifactSlot, mainStat: StatKey, mainValue: number,
  substats: readonly { stat: SubstatStatKey; value: number; rolls: number; tiers: ArtifactRollTiers }[],
  usefulSet: ReadonlySet<SubstatStatKey>,
): GeneratedArtifactOutput {
  const item: ArtifactItem = {
    id, setId, slot, rarity: 5, level: 20, mainStat,
    substats: substats.map(sub => ({ stat: sub.stat, value: sub.value, rolls: sub.rolls, tiers: [...sub.tiers] as ArtifactRollTiers })),
  };
  const fastPiece: FastArtifactPiece = {
    id, setId, slot, mainStat, mainValue,
    substats: substats.map(sub => ({ stat: sub.stat, value: sub.value })),
  };
  let effectiveRolls = 0;
  for (const sub of substats) if (usefulSet.has(sub.stat)) effectiveRolls += sub.rolls;
  return { item, fastPiece, effectiveRolls };
}

function accumulatePiecesVector(pieces: readonly FastArtifactPiece[], statIndexMap: ReadonlyMap<StatKey, number>, statCount: number): Float64Array {
  const vec = new Float64Array(statCount);
  for (const p of pieces) {
    const mainIdx = statIndexMap.get(p.mainStat);
    if (mainIdx !== undefined) vec[mainIdx] += p.mainValue;
    for (const sub of p.substats) {
      const subIdx = statIndexMap.get(sub.stat);
      if (subIdx !== undefined) vec[subIdx] += sub.value;
    }
  }
  return vec;
}

/* ============================================================================
 * Mode 1: Budget-Optimal (KQM Effective-Roll Distribution)
 * ============================================================================ */

function buildBudgetTierTables(
  policy: GeneratorRollTierPolicy, substatTiers: FiveStarSubstatTierTable, probability: ArtifactProbabilityTable, rng: SeededRng,
): TierLookupTables {
  const cumTiers: Map<SubstatStatKey, ArtifactRollTiers[]>[] = [];
  const cumValues: Map<SubstatStatKey, number[]>[] = [];
  for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
    const slotTierMap = new Map<SubstatStatKey, ArtifactRollTiers[]>();
    const slotValMap = new Map<SubstatStatKey, number[]>();
    for (let statIdx = 0; statIdx < substatStatKeys.length; statIdx++) {
      const stat = substatStatKeys[statIdx];
      const tierSeq: ArtifactRollTiers[] = [[0, 0, 0, 0]];
      const valSeq: number[] = [0];
      const running: [number, number, number, number] = [0, 0, 0, 0];
      for (let r = 0; r < 6; r++) {
        const tierIndex: 0 | 1 | 2 | 3 = policy === 'max' ? 3 : policy === 'high' ? 2
          : policy === 'random' ? sampleSubstatTierRoll(stat, substatTiers, probability.tierWeights, rng).tierIndex
            : ((slotIdx + statIdx + r) % 2 === 0 ? 2 : 1); // Alternating t8/t9 -> exact 0.85x mean.
        running[tierIndex] += 1;
        const snapshot: ArtifactRollTiers = [running[0], running[1], running[2], running[3]];
        tierSeq.push(snapshot);
        valSeq.push(computeTiersValue(stat, snapshot, substatTiers));
      }
      slotTierMap.set(stat, tierSeq);
      slotValMap.set(stat, valSeq);
    }
    cumTiers.push(slotTierMap);
    cumValues.push(slotValMap);
  }
  return { cumTiers, cumValues };
}

function selectCandidateMains(
  request: ArtifactGenerateRequest, evaluator: SetComboEvaluator, statKeys: readonly StatKey[],
): { sands: StatKey[]; goblet: StatKey[]; circlet: StatKey[] } {
  const statIndexMap = new Map<StatKey, number>(statKeys.map((k, i) => [k, i]));
  const sands = request.mainStats?.sands ? [request.mainStats.sands] : (Object.keys(request.probability.mainStatWeights.sands) as StatKey[]);
  let goblet: StatKey[];
  if (request.mainStats?.goblet) {
    goblet = [request.mainStats.goblet];
  } else {
    const gobletWeights = request.probability.mainStatWeights.goblet;
    const baseScore = evaluator.evaluateStats(new Float64Array(statKeys.length)).score;
    const probeVec = new Float64Array(statKeys.length);
    const elemScored = GOBLET_ELEMENTAL_STATS
      .filter(stat => Object.hasOwn(gobletWeights, stat))
      .map(stat => {
        probeVec.fill(0);
        const idx = statIndexMap.get(stat);
        if (idx !== undefined) probeVec[idx] = getMainStatValue(request.artifactMain, stat);
        const res = evaluator.evaluateStats(probeVec);
        return { stat, gain: res.pass ? res.score - baseScore : -Infinity };
      })
      .sort((a, b) => b.gain - a.gain);
    const nonElem = (['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery'] as StatKey[])
      .filter(stat => Object.hasOwn(gobletWeights, stat));
    goblet = [...nonElem, ...elemScored.slice(0, 2).map(e => e.stat)];
  }
  const circlet = request.mainStats?.circlet ? [request.mainStats.circlet] : (Object.keys(request.probability.mainStatWeights.circlet) as StatKey[]);
  return { sands, goblet, circlet };
}

function pickTopMainStatTuples(
  candidates: { sands: StatKey[]; goblet: StatKey[]; circlet: StatKey[] }, ctx: BudgetOptCtx,
): readonly [StatKey, StatKey, StatKey][] {
  const { request, evaluator, statKeys, statIndexMap, profile } = ctx;
  const flowerVal = getMainStatValue(request.artifactMain, 'hp');
  const plumeVal = getMainStatValue(request.artifactMain, 'attack');
  const baseSubVec = new Float64Array(statKeys.length);
  for (const stat of profile.usefulStats.slice(0, 4)) {
    const idx = statIndexMap.get(stat);
    if (idx !== undefined) baseSubVec[idx] += averageSubstatRollValue(request.substatTiers[stat]) * 3;
  }

  const hasConstraints = hasAnyConstraint(request.statConstraints);
  const allEntries: { tuple: [StatKey, StatKey, StatKey]; score: number; panel?: PanelStats }[] = [];
  const vec = new Float64Array(statKeys.length);
  const fIdx = statIndexMap.get('hp');
  const pIdx = statIndexMap.get('attack');

  for (const sandsStat of candidates.sands) {
    const sandsVal = getMainStatValue(request.artifactMain, sandsStat);
    const sIdx = statIndexMap.get(sandsStat);
    for (const gobletStat of candidates.goblet) {
      const gobletVal = getMainStatValue(request.artifactMain, gobletStat);
      const gIdx = statIndexMap.get(gobletStat);
      for (const circletStat of candidates.circlet) {
        const circletVal = getMainStatValue(request.artifactMain, circletStat);
        const cIdx = statIndexMap.get(circletStat);
        vec.set(baseSubVec);
        if (fIdx !== undefined) vec[fIdx] += flowerVal;
        if (pIdx !== undefined) vec[pIdx] += plumeVal;
        if (sIdx !== undefined) vec[sIdx] += sandsVal;
        if (gIdx !== undefined) vec[gIdx] += gobletVal;
        if (cIdx !== undefined) vec[cIdx] += circletVal;
        const res = evaluator.evaluateStats(vec);
        allEntries.push({
          tuple: [sandsStat, gobletStat, circletStat],
          score: res.pass ? res.score : 0,
          panel: hasConstraints ? evaluator.readPanel(vec) : undefined,
        });
      }
    }
  }

  const selected: [StatKey, StatKey, StatKey][] = [];
  const seen = new Set<string>();
  const pushEntry = (tuple: [StatKey, StatKey, StatKey]) => {
    const key = tuple.join('|');
    if (!seen.has(key)) { seen.add(key); selected.push(tuple); }
  };
  for (const entry of [...allEntries].sort((a, b) => b.score - a.score).slice(0, 4)) pushEntry(entry.tuple);
  if (request.statConstraints) {
    for (const entry of PANEL_CONSTRAINTS) {
      if (request.statConstraints[entry.constraintKey] === undefined) continue;
      const byConstraint = [...allEntries].sort((a, b) => {
        const diff = (b.panel?.[entry.panelKey] ?? 0) - (a.panel?.[entry.panelKey] ?? 0);
        return Math.abs(diff) > 1e-9 ? diff : b.score - a.score;
      });
      for (const item of byConstraint.slice(0, 2)) pushEntry(item.tuple);
    }
  }
  return selected;
}

const committedPieceCost = (p: BudgetPieceState, totalRollsPerPiece: number): number =>
  (p.rollsByStat.size >= 4 ? totalRollsPerPiece : p.effectiveRolls);

function totalCommittedCost(pieces: readonly BudgetPieceState[], totalRollsPerPiece: number): number {
  let sum = 0;
  for (let i = 0; i < pieces.length; i++) sum += committedPieceCost(pieces[i], totalRollsPerPiece);
  return sum;
}

function canAddEffectiveRoll(
  piece: BudgetPieceState, stat: SubstatStatKey, totalRollsPerPiece: number, targetBudget: number, currentTotalCommitted: number,
): boolean {
  if (stat === piece.mainStat) return false;
  const curRolls = piece.rollsByStat.get(stat) ?? 0;
  if (curRolls >= 6) return false;
  const nextDistinct = piece.rollsByStat.size + (curRolls === 0 ? 1 : 0);
  if (nextDistinct > 4) return false;
  const nextEffective = piece.effectiveRolls + 1;
  if (nextEffective + (4 - nextDistinct) > totalRollsPerPiece) return false;
  const nextCost = nextDistinct >= 4 ? totalRollsPerPiece : nextEffective;
  return currentTotalCommitted - committedPieceCost(piece, totalRollsPerPiece) + nextCost <= targetBudget;
}

function canRemoveEffectiveRoll(piece: BudgetPieceState, stat: SubstatStatKey, totalRollsPerPiece: number): boolean {
  const curRolls = piece.rollsByStat.get(stat) ?? 0;
  if (curRolls <= 0) return false;
  const fillerSlots = 4 - (piece.rollsByStat.size - (curRolls === 1 ? 1 : 0));
  const rem = totalRollsPerPiece - (piece.effectiveRolls - 1);
  return rem >= fillerSlots && rem <= fillerSlots * 6;
}

function applyEffectiveRollDelta(
  piece: BudgetPieceState, stat: SubstatStatKey, delta: 1 | -1, vec: Float64Array,
  statIndexMap: ReadonlyMap<StatKey, number>, tierTables: TierLookupTables,
): void {
  const prevRolls = piece.rollsByStat.get(stat) ?? 0;
  const nextRolls = prevRolls + delta;
  if (nextRolls <= 0) piece.rollsByStat.delete(stat); else piece.rollsByStat.set(stat, nextRolls);
  piece.effectiveRolls += delta;
  const valMap = tierTables.cumValues[piece.slotIndex].get(stat)!;
  const idx = statIndexMap.get(stat);
  if (idx !== undefined) vec[idx] += valMap[nextRolls] - valMap[prevRolls];
}

function findBestSlotForAdd(
  pieceStates: readonly BudgetPieceState[], stat: SubstatStatKey, totalRollsPerPiece: number,
  targetBudget: number, committed: number, tierTables: TierLookupTables,
): number {
  let bestSlotIdx = -1;
  let bestDeltaVal = -Infinity;
  let bestEffective = Infinity;
  for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
    const piece = pieceStates[slotIdx];
    if (!canAddEffectiveRoll(piece, stat, totalRollsPerPiece, targetBudget, committed)) continue;
    const prevRolls = piece.rollsByStat.get(stat) ?? 0;
    const valMap = tierTables.cumValues[slotIdx].get(stat)!;
    const deltaVal = valMap[prevRolls + 1] - valMap[prevRolls];
    if (deltaVal > bestDeltaVal + 1e-12 || (Math.abs(deltaVal - bestDeltaVal) <= 1e-12 && piece.effectiveRolls < bestEffective)) {
      bestDeltaVal = deltaVal;
      bestSlotIdx = slotIdx;
      bestEffective = piece.effectiveRolls;
    }
  }
  return bestSlotIdx;
}

function computeConstraintDeficit(panel: PanelStats, constraints: OptimizerStatConstraints | undefined, substatTiers: FiveStarSubstatTierTable): number {
  if (!constraints) return 0;
  let deficit = 0;
  for (const entry of PANEL_CONSTRAINTS) {
    const minVal = constraints[entry.constraintKey];
    if (minVal === undefined) continue;
    const val = panel[entry.panelKey];
    if (!Number.isFinite(val) || val < minVal) {
      const gap = Number.isFinite(val) ? minVal - val : minVal;
      deficit += gap / Math.max(1e-6, averageSubstatRollValue(substatTiers[entry.substats[0]]));
    }
  }
  return deficit;
}

function optimizeBudgetForMainStats(
  mainTuple: readonly [StatKey, StatKey, StatKey], setAssignment: SetAssignment, ctx: BudgetOptCtx,
): { pieces: GeneratedArtifactOutput[]; score: number; constraintsSatisfied: boolean; panel: PanelStats } {
  const { request, evaluator, statKeys, statIndexMap, profile, tierTables, totalRollsPerPiece, targetBudget } = ctx;
  const slotMainStats: [StatKey, StatKey, StatKey, StatKey, StatKey] = ['hp', 'attack', mainTuple[0], mainTuple[1], mainTuple[2]];
  const pieceStates: BudgetPieceState[] = SLOTS.map((slot, slotIndex) => ({
    slot, slotIndex, setId: setAssignment.slotSetIds[slotIndex], mainStat: slotMainStats[slotIndex],
    mainValue: getMainStatValue(request.artifactMain, slotMainStats[slotIndex]), rollsByStat: new Map(), effectiveRolls: 0,
  }));

  const vec = new Float64Array(statKeys.length);
  for (const p of pieceStates) {
    const idx = statIndexMap.get(p.mainStat);
    if (idx !== undefined) vec[idx] += p.mainValue;
  }

  // Phase 1: Satisfy lower-bound panel constraints first.
  if (hasAnyConstraint(request.statConstraints)) {
    while (totalCommittedCost(pieceStates, totalRollsPerPiece) < targetBudget) {
      if (evaluator.evaluateStats(vec, request.statConstraints).pass) break;
      const curDeficit = computeConstraintDeficit(evaluator.readPanel(vec), request.statConstraints, request.substatTiers);
      if (curDeficit <= 0) break;
      const committed = totalCommittedCost(pieceStates, totalRollsPerPiece);
      let bestMove: { slotIdx: number; stat: SubstatStatKey; nextDeficit: number; score: number } | null = null;
      for (const stat of profile.usefulStats) {
        const slotIdx = findBestSlotForAdd(pieceStates, stat, totalRollsPerPiece, targetBudget, committed, tierTables);
        if (slotIdx < 0) continue;
        applyEffectiveRollDelta(pieceStates[slotIdx], stat, 1, vec, statIndexMap, tierTables);
        const nextDeficit = computeConstraintDeficit(evaluator.readPanel(vec), request.statConstraints, request.substatTiers);
        const nextScore = evaluator.evaluateStats(vec).score;
        applyEffectiveRollDelta(pieceStates[slotIdx], stat, -1, vec, statIndexMap, tierTables);
        if (nextDeficit < curDeficit - 1e-9 && (!bestMove || nextDeficit < bestMove.nextDeficit - 1e-9
          || (Math.abs(nextDeficit - bestMove.nextDeficit) <= 1e-9 && nextScore > bestMove.score))) {
          bestMove = { slotIdx, stat, nextDeficit, score: nextScore };
        }
      }
      if (!bestMove) break;
      applyEffectiveRollDelta(pieceStates[bestMove.slotIdx], bestMove.stat, 1, vec, statIndexMap, tierTables);
    }
  }

  // Phase 2: Greedily allocate remaining effective rolls for max damage.
  const activeConstraints = evaluator.evaluateStats(vec, request.statConstraints).pass ? request.statConstraints : undefined;
  while (totalCommittedCost(pieceStates, totalRollsPerPiece) < targetBudget) {
    const committed = totalCommittedCost(pieceStates, totalRollsPerPiece);
    let bestMove: { slotIdx: number; stat: SubstatStatKey; score: number } | null = null;
    for (const stat of profile.usefulStats) {
      const slotIdx = findBestSlotForAdd(pieceStates, stat, totalRollsPerPiece, targetBudget, committed, tierTables);
      if (slotIdx < 0) continue;
      applyEffectiveRollDelta(pieceStates[slotIdx], stat, 1, vec, statIndexMap, tierTables);
      const res = evaluator.evaluateStats(vec, activeConstraints);
      applyEffectiveRollDelta(pieceStates[slotIdx], stat, -1, vec, statIndexMap, tierTables);
      if (res.pass && (!bestMove || res.score > bestMove.score)) bestMove = { slotIdx, stat, score: res.score };
    }
    if (!bestMove) break;
    applyEffectiveRollDelta(pieceStates[bestMove.slotIdx], bestMove.stat, 1, vec, statIndexMap, tierTables);
  }

  // Phase 2b: Complete any 4-useful-line pieces up to totalRollsPerPiece.
  for (const piece of pieceStates) {
    if (piece.rollsByStat.size < 4) continue;
    while (piece.effectiveRolls < totalRollsPerPiece) {
      let bestStat: SubstatStatKey | null = null;
      let bestScore = -Infinity;
      for (const stat of piece.rollsByStat.keys()) {
        if ((piece.rollsByStat.get(stat) ?? 0) >= 6) continue;
        applyEffectiveRollDelta(piece, stat, 1, vec, statIndexMap, tierTables);
        let res = evaluator.evaluateStats(vec, activeConstraints);
        if (!res.pass && activeConstraints) res = evaluator.evaluateStats(vec);
        applyEffectiveRollDelta(piece, stat, -1, vec, statIndexMap, tierTables);
        if (res.pass && res.score > bestScore) { bestScore = res.score; bestStat = stat; }
      }
      if (!bestStat) break;
      applyEffectiveRollDelta(piece, bestStat, 1, vec, statIndexMap, tierTables);
    }
  }

  // Phase 3: 1-step swap refinement.
  for (let iter = 0; iter < 12; iter++) {
    const currentRes = evaluator.evaluateStats(vec, activeConstraints);
    if (!currentRes.pass) break;
    let bestSwap: { fromSlot: number; fromStat: SubstatStatKey; toSlot: number; toStat: SubstatStatKey; score: number } | null = null;
    for (const fromStat of profile.usefulStats) {
      let bestFromSlot = -1;
      let smallestLoss = Infinity;
      for (let slotIdx = 0; slotIdx < 5; slotIdx++) {
        if (!canRemoveEffectiveRoll(pieceStates[slotIdx], fromStat, totalRollsPerPiece)) continue;
        const prevRolls = pieceStates[slotIdx].rollsByStat.get(fromStat) ?? 0;
        const valMap = tierTables.cumValues[slotIdx].get(fromStat)!;
        const loss = valMap[prevRolls] - valMap[prevRolls - 1];
        if (loss < smallestLoss) { smallestLoss = loss; bestFromSlot = slotIdx; }
      }
      if (bestFromSlot < 0) continue;

      const fromPiece = pieceStates[bestFromSlot];
      applyEffectiveRollDelta(fromPiece, fromStat, -1, vec, statIndexMap, tierTables);
      const committedAfterRemove = totalCommittedCost(pieceStates, totalRollsPerPiece);
      for (const toStat of profile.usefulStats) {
        if (fromStat === toStat) continue;
        const bestToSlot = findBestSlotForAdd(pieceStates, toStat, totalRollsPerPiece, targetBudget, committedAfterRemove, tierTables);
        if (bestToSlot < 0) continue;
        applyEffectiveRollDelta(pieceStates[bestToSlot], toStat, 1, vec, statIndexMap, tierTables);
        const nextRes = evaluator.evaluateStats(vec, activeConstraints);
        applyEffectiveRollDelta(pieceStates[bestToSlot], toStat, -1, vec, statIndexMap, tierTables);
        if (nextRes.pass && nextRes.score > currentRes.score + 1e-9 && (!bestSwap || nextRes.score > bestSwap.score)) {
          bestSwap = { fromSlot: bestFromSlot, fromStat, toSlot: bestToSlot, toStat, score: nextRes.score };
        }
      }
      applyEffectiveRollDelta(fromPiece, fromStat, 1, vec, statIndexMap, tierTables);
    }
    if (!bestSwap) break;
    applyEffectiveRollDelta(pieceStates[bestSwap.fromSlot], bestSwap.fromStat, -1, vec, statIndexMap, tierTables);
    applyEffectiveRollDelta(pieceStates[bestSwap.toSlot], bestSwap.toStat, 1, vec, statIndexMap, tierTables);
  }

  // Phase 4: Fill remaining rolls with non-effective filler substats.
  const outputs: GeneratedArtifactOutput[] = pieceStates.map((piece, slotIdx) => {
    const subs: { stat: SubstatStatKey; value: number; rolls: number; tiers: ArtifactRollTiers }[] = [];
    for (const [stat, rolls] of piece.rollsByStat.entries()) {
      subs.push({ stat, value: tierTables.cumValues[slotIdx].get(stat)![rolls], rolls, tiers: tierTables.cumTiers[slotIdx].get(stat)![rolls] });
    }
    const emptySlots = 4 - subs.length;
    let remainingRolls = totalRollsPerPiece - piece.effectiveRolls;
    if (emptySlots > 0) {
      const chosenFillers: SubstatStatKey[] = [];
      for (const candidate of profile.fillerOrder) {
        if (candidate === piece.mainStat || piece.rollsByStat.has(candidate)) continue;
        chosenFillers.push(candidate);
        if (chosenFillers.length >= emptySlots) break;
      }
      const fillerCounts = new Array<number>(chosenFillers.length).fill(1);
      remainingRolls -= chosenFillers.length;
      let cursor = 0;
      while (remainingRolls > 0 && chosenFillers.length > 0) {
        if (fillerCounts[cursor] < 6) { fillerCounts[cursor] += 1; remainingRolls -= 1; }
        cursor = (cursor + 1) % chosenFillers.length;
      }
      for (let i = 0; i < chosenFillers.length; i++) {
        const stat = chosenFillers[i];
        const rolls = fillerCounts[i];
        subs.push({ stat, value: tierTables.cumValues[slotIdx].get(stat)![rolls], rolls, tiers: tierTables.cumTiers[slotIdx].get(stat)![rolls] });
      }
    }
    return buildPieceOutput(`gen-budget-${piece.slot}`, piece.setId, piece.slot, piece.mainStat, piece.mainValue, subs, profile.usefulSet);
  });

  const fastPieces = outputs.map(o => o.fastPiece);
  const finalVec = accumulatePiecesVector(fastPieces, statIndexMap, statKeys.length);
  const unconstrained = evaluator.evaluatePieces(fastPieces);
  const constrained = evaluator.evaluatePieces(fastPieces, request.statConstraints);
  return {
    pieces: outputs,
    score: unconstrained.pass ? unconstrained.score : 0,
    constraintsSatisfied: constrained.pass,
    panel: evaluator.readPanel(finalVec),
  };
}

function generateBudgetOptimal(
  request: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: readonly SetAssignment[],
): ArtifactGenerateResult {
  const initialLines = request.initialLines ?? 4;
  const totalRollsPerPiece = initialLines + 5;
  const targetBudget = Math.max(5, Math.min(5 * totalRollsPerPiece, Math.round(request.totalEffectiveRolls ?? 24)));
  const policy: GeneratorRollTierPolicy = request.rollTierPolicy ?? 'average';
  const tierTables = buildBudgetTierTables(policy, request.substatTiers, request.probability, createSeededRng(request.seed ?? 20260418));
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));

  let bestSolution: ReturnType<typeof optimizeBudgetForMainStats> | null = null;
  for (const assignment of assignments) {
    const evaluator = handle.prepareSetCombo(assignment.setCounts);
    if (!evaluator) continue;
    const profile = analyzeUsefulStats(evaluator, handle.statKeys, request.substatTiers, request.statConstraints);
    const ctx: BudgetOptCtx = {
      request, evaluator, statKeys: handle.statKeys, statIndexMap, profile, tierTables, totalRollsPerPiece, targetBudget,
    };
    const mainCandidates = selectCandidateMains(request, evaluator, handle.statKeys);
    for (const tuple of pickTopMainStatTuples(mainCandidates, ctx)) {
      const candidate = optimizeBudgetForMainStats(tuple, assignment, ctx);
      if (
        !bestSolution
        || (candidate.constraintsSatisfied && !bestSolution.constraintsSatisfied)
        || (candidate.constraintsSatisfied === bestSolution.constraintsSatisfied && candidate.score > bestSolution.score)
      ) {
        bestSolution = candidate;
      }
    }
  }

  if (!bestSolution) throw new Error('Unable to generate budget-optimal artifacts for the given set constraint.');
  const totalEffectiveRolls = bestSolution.pieces.reduce((sum, p) => sum + p.effectiveRolls, 0);
  return {
    mode: 'budget-optimal',
    baseDamage,
    generatedDamage: bestSolution.score,
    damageGainRatio: baseDamage > 0 ? (bestSolution.score - baseDamage) / baseDamage : null,
    panel: bestSolution.panel,
    pieces: bestSolution.pieces,
    totalEffectiveRolls,
    constraintsSatisfied: bestSolution.constraintsSatisfied,
    summary: `Budget-optimal 5pc (${totalEffectiveRolls}/${targetBudget} effective rolls, ${policy}, ${initialLines}-line start).`,
  };
}

/* ============================================================================
 * Mode 2: Farming Quantile & Mode 3: Random Sample
 * ============================================================================ */

function computeStatWeightsForFarming(
  evaluator: SetComboEvaluator, statKeys: readonly StatKey[], substatTiers: FiveStarSubstatTierTable, statConstraints?: OptimizerStatConstraints,
): { weights: Float64Array; constraintWeights: Float64Array } {
  const zeroVec = new Float64Array(statKeys.length);
  const baseEval = evaluator.evaluateStats(zeroVec);
  const baseScore = baseEval.pass ? baseEval.score : 0;
  const weights = new Float64Array(statKeys.length);
  const constraintWeights = new Float64Array(statKeys.length);
  const probeVec = new Float64Array(statKeys.length);
  let maxGain = 0;

  for (let i = 0; i < statKeys.length; i++) {
    const stat = statKeys[i];
    const delta = (substatStatKeys as readonly string[]).includes(stat)
      ? averageSubstatRollValue(substatTiers[stat as SubstatStatKey]) * 10
      : 0.466;
    if (!(delta > 0)) continue;
    probeVec.fill(0);
    probeVec[i] = delta;
    const res = evaluator.evaluateStats(probeVec);
    const gain = res.pass ? Math.max(0, res.score - baseScore) : 0;
    if (gain > maxGain) maxGain = gain;
    weights[i] = gain / delta;
  }

  if (statConstraints) {
    const basePanel = evaluator.readPanel(zeroVec);
    const refGain = maxGain > 0 ? maxGain : 1;
    for (const entry of PANEL_CONSTRAINTS) {
      const minVal = statConstraints[entry.constraintKey];
      if (minVal === undefined) continue;
      const deficit = Math.max(0, minVal - basePanel[entry.panelKey]);
      if (deficit <= 0) continue;
      for (let i = 0; i < statKeys.length; i++) {
        probeVec.fill(0);
        const stat = statKeys[i];
        const delta = (substatStatKeys as readonly string[]).includes(stat)
          ? averageSubstatRollValue(substatTiers[stat as SubstatStatKey]) * 5
          : 0.466;
        probeVec[i] = delta;
        const diff = evaluator.readPanel(probeVec)[entry.panelKey] - basePanel[entry.panelKey];
        if (diff > 0) constraintWeights[i] += refGain * (diff / (delta * Math.max(1e-6, deficit)));
      }
    }
  }
  return { weights, constraintWeights };
}

function sampleRawFiveStarPiece(
  slotIndex: number, setId: string, source: 'domain' | 'strongbox' | 'elixir', request: ArtifactGenerateRequest,
  statIndexMap: ReadonlyMap<StatKey, number>, weights: Float64Array, constraintWeights: Float64Array,
  rng: SeededRng, forcedMainStat?: StatKey, elixirSubstats?: readonly SubstatStatKey[],
): SimPiece {
  const slot = SLOTS[slotIndex];
  const mainStat = forcedMainStat ?? sampleMainStat(slot, request.probability, rng);
  const mainValue = getMainStatValue(request.artifactMain, mainStat);
  const isFourLine = rng.next() < request.probability.initialFourLineProbability[source];

  const validElixir = source === 'elixir' && elixirSubstats?.length ? elixirSubstats.filter(s => s !== mainStat).slice(0, 2) : [];
  const picked = validElixir.length > 0
    ? [...validElixir, ...sampleDistinctSubstats(4 - validElixir.length, mainStat, validElixir, request.probability, rng)]
    : sampleDistinctSubstats(4, mainStat, [], request.probability, rng);

  const stats: [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [picked[0], picked[1], picked[2], picked[3]];
  const rolls: [number, number, number, number] = [1, 1, 1, 1];
  const tiers: [ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers] = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < 4; i++) {
    const t = sampleSubstatTierRoll(stats[i], request.substatTiers, request.probability.tierWeights, rng);
    (tiers[i] as [number, number, number, number])[t.tierIndex] += 1;
  }

  const upgradeRolls = isFourLine ? 5 : 4;
  const guarantee = source === 'elixir' ? request.probability.elixir.guaranteedRolls : 0;
  let hits = 0;
  for (let step = 0; step < upgradeRolls; step++) {
    const needed = Math.max(0, guarantee - hits);
    const forced = validElixir.length > 0 && needed > 0 && (upgradeRolls - step) <= needed;
    const idx = forced ? rng.nextInt(validElixir.length) : rng.nextInt(4);
    rolls[idx] += 1;
    if (idx < validElixir.length) hits += 1;
    const t = sampleSubstatTierRoll(stats[idx], request.substatTiers, request.probability.tierWeights, rng);
    (tiers[idx] as [number, number, number, number])[t.tierIndex] += 1;
  }

  let heuristic = getRequestedMainStat(request, slot) === mainStat ? 1e9 : 0;
  let constraintScore = 0;
  const mainIdx = statIndexMap.get(mainStat);
  if (mainIdx !== undefined) { heuristic += mainValue * weights[mainIdx]; constraintScore += mainValue * constraintWeights[mainIdx]; }
  for (let i = 0; i < 4; i++) {
    const subIdx = statIndexMap.get(stats[i]);
    if (subIdx !== undefined) {
      const val = computeTiersValue(stats[i], tiers[i], request.substatTiers);
      heuristic += val * weights[subIdx];
      constraintScore += val * constraintWeights[subIdx];
    }
  }
  return { slotIndex, setId, mainStat, mainValue, stats, rolls, tiers, heuristic, constraintScore: constraintScore + heuristic * 0.1 };
}

function insertTopKeeper(bucket: SimPiece[], candidate: SimPiece, maxSize: number, useConstraintScore: boolean): void {
  const scoreOf = (p: SimPiece) => (useConstraintScore ? p.constraintScore : p.heuristic);
  if (bucket.length < maxSize) { bucket.push(candidate); bucket.sort((a, b) => scoreOf(b) - scoreOf(a)); return; }
  if (scoreOf(candidate) <= scoreOf(bucket[bucket.length - 1])) return;
  bucket[bucket.length - 1] = candidate;
  bucket.sort((a, b) => scoreOf(b) - scoreOf(a));
}

function simPieceToFast(piece: SimPiece, substatTiers: FiveStarSubstatTierTable, id: string): FastArtifactPiece {
  return {
    id, setId: piece.setId, slot: SLOTS[piece.slotIndex], mainStat: piece.mainStat, mainValue: piece.mainValue,
    substats: piece.stats.map((stat, idx) => ({ stat, value: computeTiersValue(stat, piece.tiers[idx], substatTiers) })),
  };
}

function simPieceToOutput(
  piece: SimPiece, substatTiers: FiveStarSubstatTierTable, id: string, usefulSet: ReadonlySet<SubstatStatKey>,
): GeneratedArtifactOutput {
  return buildPieceOutput(
    id, piece.setId, SLOTS[piece.slotIndex], piece.mainStat, piece.mainValue,
    piece.stats.map((stat, idx) => ({ stat, value: computeTiersValue(stat, piece.tiers[idx], substatTiers), rolls: piece.rolls[idx], tiers: piece.tiers[idx] })),
    usefulSet,
  );
}

function generateFarmingQuantile(
  request: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: readonly SetAssignment[],
): ArtifactGenerateResult {
  const primaryAssignment = assignments[0];
  if (!primaryAssignment) throw new Error('Unable to resolve target set for farming-quantile mode.');
  const baseEvaluator = handle.prepareSetCombo(primaryAssignment.setCounts);
  if (!baseEvaluator) throw new Error('Unable to prepare evaluator for farming-quantile mode.');

  const runs = Math.max(1, Math.min(2000, Math.round(request.targetRuns ?? 90)));
  const trials = 120;
  const targetQuantile = Math.max(0, Math.min(1, request.targetQuantile ?? 0.5));
  const rng = createSeededRng(request.seed ?? 20260418);
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));
  const profile = analyzeUsefulStats(baseEvaluator, handle.statKeys, request.substatTiers, request.statConstraints);
  const { weights, constraintWeights } = computeStatWeightsForFarming(baseEvaluator, handle.statKeys, request.substatTiers, request.statConstraints);
  const hasConstraints = hasAnyConstraint(request.statConstraints);

  const primarySetId = primaryAssignment.primarySetId;
  const secondarySetId = primaryAssignment.secondarySetId;
  const companionSetId = [...handle.availableSetIds].find(id => id !== primarySetId && id !== secondarySetId) ?? primarySetId;
  const targetProb = request.probability.domainDrop.targetSetProbability;
  const doubleProb = request.probability.domainDrop.doubleFiveStarProbability;
  const trajectoryResults: { pieces: [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece]; damage: number; constraintsSatisfied: boolean }[] = [];

  for (let t = 0; t < trials; t++) {
    const primaryBest: SimPiece[][] = [[], [], [], [], []];
    const secondaryBest: SimPiece[][] = [[], [], [], [], []];
    const companionBest: SimPiece[][] = [[], [], [], [], []];
    const constraintBest: SimPiece[][] = [[], [], [], [], []];

    for (let r = 0; r < runs; r++) {
      const drops = 1 + (rng.next() < doubleProb ? 1 : 0);
      for (let d = 0; d < drops; d++) {
        const dropSetId = request.setConstraint.mode === 'set22' && secondarySetId
          ? (rng.next() < targetProb ? (rng.next() < 0.5 ? primarySetId : secondarySetId) : companionSetId)
          : (rng.next() < targetProb ? primarySetId : companionSetId);
        const slotIndex = rng.nextInt(5);
        const piece = sampleRawFiveStarPiece(slotIndex, dropSetId, 'domain', request, statIndexMap, weights, constraintWeights, rng);
        const bucket = dropSetId === primarySetId
          ? primaryBest[slotIndex]
          : (secondarySetId && dropSetId === secondarySetId ? secondaryBest[slotIndex] : companionBest[slotIndex]);
        insertTopKeeper(bucket, piece, 2, false);
        if (hasConstraints) insertTopKeeper(constraintBest[slotIndex], piece, 1, true);
      }
    }

    const backfillSlot = (slotIndex: number, setId: string, bucket: SimPiece[][]): void => {
      bucket[slotIndex].push(sampleRawFiveStarPiece(slotIndex, setId, 'domain', request, statIndexMap, weights, constraintWeights, rng));
    };
    for (let slotIndex = 0; slotIndex < 5; slotIndex++) {
      if (primaryBest[slotIndex].length === 0 && secondaryBest[slotIndex].length === 0 && companionBest[slotIndex].length === 0) {
        const fallbackIsSec = Boolean(secondarySetId && primaryAssignment.slotSetIds[slotIndex] === secondarySetId);
        backfillSlot(slotIndex, fallbackIsSec ? secondarySetId! : primarySetId, fallbackIsSec ? secondaryBest : primaryBest);
      }
    }
    const countSlots = (buckets: SimPiece[][]): number => buckets.filter(b => b.length > 0).length;
    const minPrimary = (request.setConstraint.mode === 'set4' || (request.setConstraint.mode === 'set22' && !secondarySetId))
      ? 4 : (request.setConstraint.mode === 'set2' || (request.setConstraint.mode === 'set22' && secondarySetId) ? 2 : 0);
    while (countSlots(primaryBest) < minPrimary) {
      const idx = [0, 1, 2, 4, 3].find(s => primaryBest[s].length === 0 && secondaryBest[s].length === 0)
        ?? [0, 1, 2, 4, 3].find(s => primaryBest[s].length === 0)!;
      backfillSlot(idx, primarySetId, primaryBest);
    }
    if (request.setConstraint.mode === 'set22' && secondarySetId) {
      const unionCount = () => SLOTS.filter((_, s) => primaryBest[s].length > 0 || secondaryBest[s].length > 0).length;
      while (countSlots(secondaryBest) < 2 || unionCount() < 4) {
        const idx = [0, 1, 2, 4, 3].find(s => secondaryBest[s].length === 0 && primaryBest[s].length === 0)
          ?? [0, 1, 2, 4, 3].find(s => secondaryBest[s].length === 0)!;
        backfillSlot(idx, secondarySetId, secondaryBest);
      }
    }

    const baseBest = SLOTS.map((_, s) => primaryBest[s][0] ?? secondaryBest[s][0] ?? companionBest[s][0]) as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
    let bestTrialPieces: [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece] | null = null;
    let bestTrialDamage = -Infinity;
    let bestTrialPass = false;

    const evaluateTuple = (tuple: [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece]) => {
      if (!matchesSetConstraint(tuple, request.setConstraint)) return;
      const fastPieces = tuple.map((p, idx) => simPieceToFast(p, request.substatTiers, `trial-${t}-${idx}`));
      const comboEval = handle.prepareSetCombo(countSetIds(fastPieces));
      if (!comboEval) return;
      const unconstrained = comboEval.evaluatePieces(fastPieces);
      if (!unconstrained.pass) return;
      const constrained = hasConstraints ? comboEval.evaluatePieces(fastPieces, request.statConstraints) : unconstrained;
      if (!bestTrialPieces || (constrained.pass && !bestTrialPass) || (constrained.pass === bestTrialPass && unconstrained.score > bestTrialDamage)) {
        bestTrialPieces = tuple;
        bestTrialDamage = unconstrained.score;
        bestTrialPass = constrained.pass;
      }
    };

    evaluateTuple(baseBest);
    for (let offSlot = 0; offSlot < 5; offSlot++) {
      for (const alt of [companionBest[offSlot][0], secondaryBest[offSlot][0]]) {
        if (!alt || alt === baseBest[offSlot]) continue;
        const swapped = [...baseBest] as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
        swapped[offSlot] = alt;
        evaluateTuple(swapped);
      }
    }
    if (request.setConstraint.mode === 'set22' && secondarySetId) {
      for (let i = 0; i < 5; i++) {
        const altI = secondaryBest[i][0];
        if (!altI) continue;
        for (let j = i + 1; j < 5; j++) {
          const altJ = secondaryBest[j][0];
          if (!altJ) continue;
          const tuple22 = SLOTS.map((_, k) => (k === i ? altI : k === j ? altJ : (primaryBest[k][0] ?? companionBest[k][0] ?? secondaryBest[k][0]))) as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
          evaluateTuple(tuple22);
          for (let off = 0; off < 5; off++) {
            const altOff = companionBest[off][0];
            if (off === i || off === j || !altOff || altOff === tuple22[off]) continue;
            const swapped = [...tuple22] as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
            swapped[off] = altOff;
            evaluateTuple(swapped);
          }
        }
      }
    }
    if (hasConstraints && !bestTrialPass) {
      const constraintBase = [...(bestTrialPieces ?? baseBest)] as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
      for (let s = 0; s < 5; s++) {
        const cb = constraintBest[s][0];
        if (cb && cb !== constraintBase[s]) {
          const nextTuple = [...constraintBase] as [SimPiece, SimPiece, SimPiece, SimPiece, SimPiece];
          nextTuple[s] = cb;
          evaluateTuple(nextTuple);
          if (bestTrialPass) break;
          constraintBase[s] = cb;
        }
      }
    }
    if (bestTrialPieces) trajectoryResults.push({ pieces: bestTrialPieces, damage: bestTrialDamage, constraintsSatisfied: bestTrialPass });
  }

  if (trajectoryResults.length === 0) throw new Error('Farming quantile simulation failed to produce a valid 5-piece set.');
  trajectoryResults.sort((a, b) => a.damage - b.damage);
  const chosen = trajectoryResults[Math.min(trajectoryResults.length - 1, Math.max(0, Math.round(targetQuantile * (trajectoryResults.length - 1))))];
  const outputs = chosen.pieces.map((p, idx) => simPieceToOutput(p, request.substatTiers, `gen-quantile-${SLOTS[idx]}`, profile.usefulSet));
  const fastPieces = outputs.map(o => o.fastPiece);
  const finalEval = handle.prepareSetCombo(countSetIds(fastPieces)) ?? baseEvaluator;
  const finalVec = accumulatePiecesVector(fastPieces, statIndexMap, handle.statKeys.length);
  const finalScore = finalEval.evaluatePieces(fastPieces);
  const generatedDamage = finalScore.pass ? finalScore.score : chosen.damage;
  const totalEffectiveRolls = outputs.reduce((sum, p) => sum + p.effectiveRolls, 0);

  return {
    mode: 'farming-quantile',
    baseDamage,
    generatedDamage,
    damageGainRatio: baseDamage > 0 ? (generatedDamage - baseDamage) / baseDamage : null,
    panel: finalEval.readPanel(finalVec),
    pieces: outputs,
    totalEffectiveRolls,
    constraintsSatisfied: chosen.constraintsSatisfied,
    summary: `Farming P${Math.round(targetQuantile * 100)} at ${runs} domain runs (${trials} trials, ${totalEffectiveRolls} effective rolls).`,
  };
}

function generateRandomSample(
  request: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: readonly SetAssignment[],
): ArtifactGenerateResult {
  const primaryAssignment = assignments[0];
  if (!primaryAssignment) throw new Error('Unable to resolve target set for random-sample mode.');
  const baseEvaluator = handle.prepareSetCombo(primaryAssignment.setCounts) ?? handle.prepareSetCombo({});
  if (!baseEvaluator) throw new Error('Unable to prepare evaluator for random-sample mode.');

  const source = request.sampleSource ?? 'domain';
  const sampleSlot = request.sampleSlot ?? 'all';
  const rng = createSeededRng(request.seed ?? 20260418);
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));
  const profile = analyzeUsefulStats(baseEvaluator, handle.statKeys, request.substatTiers, request.statConstraints);
  const zeroWeights = new Float64Array(handle.statKeys.length);
  const elixirSubs = source === 'elixir' ? (request.elixirSubstats ?? profile.usefulStats) : undefined;
  const resolveMainForSample = (slot: ArtifactSlot): StatKey | undefined => (
    source === 'elixir' && request.elixirMainStat
      ? (slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : request.elixirMainStat)
      : getRequestedMainStat(request, slot)
  );

  if (sampleSlot === 'all') {
    const outputs = SLOTS.map((slot, slotIdx) => simPieceToOutput(
      sampleRawFiveStarPiece(slotIdx, primaryAssignment.slotSetIds[slotIdx], source, request, statIndexMap, zeroWeights, zeroWeights, rng, resolveMainForSample(slot), elixirSubs),
      request.substatTiers, `gen-sample-${slot}`, profile.usefulSet,
    ));
    const fastPieces = outputs.map(o => o.fastPiece);
    const finalEval = handle.prepareSetCombo(countSetIds(fastPieces)) ?? baseEvaluator;
    const finalVec = accumulatePiecesVector(fastPieces, statIndexMap, handle.statKeys.length);
    const unconstrained = finalEval.evaluatePieces(fastPieces);
    const constrained = finalEval.evaluatePieces(fastPieces, request.statConstraints);
    const generatedDamage = unconstrained.pass ? unconstrained.score : null;
    const totalEffectiveRolls = outputs.reduce((sum, p) => sum + p.effectiveRolls, 0);
    return {
      mode: 'random-sample', baseDamage, generatedDamage,
      damageGainRatio: generatedDamage !== null && baseDamage > 0 ? (generatedDamage - baseDamage) / baseDamage : null,
      panel: finalEval.readPanel(finalVec), pieces: outputs, totalEffectiveRolls,
      constraintsSatisfied: constrained.pass,
      summary: `Random 5pc sample from ${source} (${totalEffectiveRolls} effective rolls).`,
    };
  }

  const slotIdx = SLOT_INDEX[sampleSlot];
  const sampleCount = Math.max(1, Math.min(20, Math.round(request.sampleCount ?? 5)));
  const setId = primaryAssignment.slotSetIds[slotIdx] ?? primaryAssignment.primarySetId;
  const forcedMain = resolveMainForSample(sampleSlot);
  const outputs: GeneratedArtifactOutput[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const sim = sampleRawFiveStarPiece(slotIdx, setId, source, request, statIndexMap, zeroWeights, zeroWeights, rng, forcedMain, elixirSubs);
    outputs.push(simPieceToOutput(sim, request.substatTiers, `gen-sample-${sampleSlot}-${i}`, profile.usefulSet));
  }
  return {
    mode: 'random-sample', baseDamage, generatedDamage: null, damageGainRatio: null, panel: null,
    pieces: outputs, totalEffectiveRolls: outputs.reduce((sum, p) => sum + p.effectiveRolls, 0),
    constraintsSatisfied: true, summary: `Sampled ${sampleCount} ${sampleSlot} piece(s) from ${source}.`,
  };
}

/**
 * Generate 5-star +20 artifact loadouts or sampled pieces via budget-optimal allocation,
 * farming-quantile simulation, or probabilistic domain/strongbox/elixir sampling.
 */
export function generateArtifacts(request: ArtifactGenerateRequest): ArtifactGenerateResult {
  const handle = createFastArtifactEvaluator({
    project: request.project, actorId: request.actorId, recordId: request.recordId, recordIds: request.recordIds,
    candidateSets: request.candidateSets, forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode,
  });
  if (!handle) throw new Error(`Unable to initialize fast artifact evaluator for actor "${request.actorId}".`);

  const availableSets = buildAvailableSetMap(request.project, request.candidateSets);
  const assignments = resolveSetAssignments(request, availableSets);
  if (assignments.length === 0) throw new Error('No valid artifact set assignment found for the requested setConstraint.');

  const baseDamage = computeBaselineDamage(request, handle);
  if (request.mode === 'budget-optimal') return generateBudgetOptimal(request, handle, baseDamage, assignments);
  if (request.mode === 'farming-quantile') return generateFarmingQuantile(request, handle, baseDamage, assignments);
  return generateRandomSample(request, handle, baseDamage, assignments);
}
