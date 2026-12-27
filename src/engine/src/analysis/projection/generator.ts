import {
  substatStatKeys,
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
import {
  ARTIFACT_SLOTS,
  PANEL_CONSTRAINT_SPECS,
  accumulatePiecesStats,
  averageSubstatRollValue,
  countSetIds,
  createSeededRng,
  hasAnyStatConstraint,
  matchesSetConstraint,
  sampleDistinctSubstats,
  sampleMainStat,
  sampleSubstatTierRoll,
  slotToIndex,
} from './probability';
import type {
  ArtifactGenerateRequest,
  ArtifactGenerateResult,
  ArtifactSlot,
  GeneratedArtifactOutput,
  GeneratorRollTierPolicy,
  SeededRng,
} from './types';

const FLAT_SUBSTATS = new Set<SubstatStatKey>(['hp', 'attack', 'defense']);
const CANONICAL_FILLER_ORDER: readonly SubstatStatKey[] = [
  'defense', 'hp', 'defensePercent', 'hpPercent', 'attack',
  'energyRecharge', 'elementalMastery', 'attackPercent', 'critRate', 'critDamage',
];
const GOBLET_ELEMENTAL_STATS: readonly StatKey[] = [
  'pyroBonus', 'hydroBonus', 'electroBonus', 'cryoBonus', 'anemoBonus', 'geoBonus', 'dendroBonus', 'physicalBonus',
];

const computeTiersValue = (stat: SubstatStatKey, tiers: ArtifactRollTiers, table: FiveStarSubstatTierTable): number => {
  const t = table[stat];
  return Math.round((tiers[0] * t[0] + tiers[1] * t[1] + tiers[2] * t[2] + tiers[3] * t[3]) * 1e10) / 1e10;
};
const getMainStatValue = (mainTable: ArtifactMainTable, stat: StatKey, rarity: 4 | 5 = 5, level = 20): number =>
  mainTable[String(rarity) as '4' | '5']?.[stat]?.[level] ?? 0;
const getRequestedMainStat = (req: ArtifactGenerateRequest, slot: ArtifactSlot): StatKey | undefined =>
  (slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : req.mainStats?.[slot]);

function buildAvailableSetMap(project: Project, candidateSets: readonly ArtifactSetDefinition[]): Map<string, ArtifactSetDefinition> {
  const map = new Map<string, ArtifactSetDefinition>();
  for (const actor of project.candidate.actors) if (actor.build) for (const s of actor.build.sets) map.set(s.id, s);
  for (const s of candidateSets) map.set(s.id, s);
  return map;
}

function assignSlotsForCounts(
  desired: readonly { setId: string; count: number }[], availableSets: ReadonlyMap<string, ArtifactSetDefinition>, preferGobletOff: boolean,
): [string, string, string, string, string] | null {
  const order = preferGobletOff ? [0, 1, 2, 4, 3] : [0, 1, 2, 3, 4];
  const res: (string | null)[] = [null, null, null, null, null];
  for (const { setId, count } of [...desired].sort((a, b) => b.count - a.count)) {
    const def = availableSets.get(setId);
    if (!def) return null;
    let rem = count;
    for (const sIdx of order) {
      if (rem > 0 && res[sIdx] === null && def.slots.includes(ARTIFACT_SLOTS[sIdx])) {
        res[sIdx] = setId;
        rem--;
      }
    }
    if (rem > 0) return null;
  }
  return res.some(id => id === null) ? null : (res as [string, string, string, string, string]);
}

function pickOffSetId(exclude: readonly string[], sets: ReadonlyMap<string, ArtifactSetDefinition>): string {
  const all = [...sets.keys()];
  return all.find(id => !exclude.includes(id) && sets.get(id)!.slots.includes('goblet')) ?? all.find(id => !exclude.includes(id)) ?? exclude[0];
}

function buildFourPieceAssignment(setId: string, sets: ReadonlyMap<string, ArtifactSetDefinition>) {
  const offId = pickOffSetId([setId], sets);
  const slotSetIds = offId !== setId
    ? (assignSlotsForCounts([{ setId, count: 4 }, { setId: offId, count: 1 }], sets, true) ?? assignSlotsForCounts([{ setId, count: 5 }], sets, false))
    : assignSlotsForCounts([{ setId, count: 5 }], sets, false);
  return slotSetIds ? { slotSetIds, setCounts: countSetIds(slotSetIds.map(id => ({ setId: id }))), primarySetId: setId, secondarySetId: undefined as string | undefined } : null;
}

function resolveSetAssignments(req: ArtifactGenerateRequest, sets: ReadonlyMap<string, ArtifactSetDefinition>) {
  const { setConstraint } = req;
  if (setConstraint.mode === 'set4') {
    const b = buildFourPieceAssignment(setConstraint.setId, sets);
    return b ? [b] : [];
  }
  if (setConstraint.mode === 'set22') {
    const out: NonNullable<ReturnType<typeof buildFourPieceAssignment>>[] = [], seen = new Set<string>();
    for (const [a, b] of setConstraint.pairs) {
      if (!sets.has(a) || !sets.has(b)) continue;
      if (a === b) {
        const built = buildFourPieceAssignment(a, sets);
        if (built && !seen.has(built.slotSetIds.join(','))) {
          seen.add(built.slotSetIds.join(','));
          out.push(built);
        }
        continue;
      }
      const offId = pickOffSetId([a, b], sets);
      const desired = offId !== a && offId !== b ? [{ setId: a, count: 2 }, { setId: b, count: 2 }, { setId: offId, count: 1 }] : [{ setId: a, count: 3 }, { setId: b, count: 2 }];
      const slotSetIds = assignSlotsForCounts(desired, sets, true);
      if (slotSetIds && !seen.has(slotSetIds.join(','))) {
        seen.add(slotSetIds.join(','));
        out.push({ slotSetIds, setCounts: countSetIds(slotSetIds.map(id => ({ setId: id }))), primarySetId: a, secondarySetId: b });
      }
    }
    return out;
  }
  if (setConstraint.mode === 'set2') {
    const id = setConstraint.setId;
    if (!sets.has(id)) return [];
    const o = [...sets.keys()].filter(k => k !== id);
    const desired = o.length >= 3 ? [{ setId: id, count: 2 }, { setId: o[0], count: 1 }, { setId: o[1], count: 1 }, { setId: o[2], count: 1 }]
      : o.length === 2 ? [{ setId: id, count: 3 }, { setId: o[0], count: 1 }, { setId: o[1], count: 1 }]
        : o.length === 1 ? [{ setId: id, count: 3 }, { setId: o[0], count: 2 }] : [{ setId: id, count: 5 }];
    const slotSetIds = assignSlotsForCounts(desired, sets, true);
    return slotSetIds ? [{ slotSetIds, setCounts: countSetIds(slotSetIds.map(s => ({ setId: s }))), primarySetId: id, secondarySetId: undefined as string | undefined }] : [];
  }
  const actor = req.project.candidate.actors.find(a => a.id === req.actorId);
  const fallbackId = req.candidateSets[0]?.id ?? actor?.build?.sets[0]?.id ?? [...sets.keys()][0];
  const built = fallbackId ? buildFourPieceAssignment(fallbackId, sets) : null;
  return built ? [built] : [];
}

function computeBaselineDamage(req: ArtifactGenerateRequest, handle: FastEvaluatorHandle): number {
  const actor = req.project.candidate.actors.find(a => a.id === req.actorId);
  const pieces: FastArtifactPiece[] = (actor?.build?.artifacts ?? []).map(item => ({
    id: item.id, setId: item.setId, slot: item.slot, mainStat: item.mainStat,
    mainValue: getMainStatValue(req.artifactMain, item.mainStat, item.rarity, item.level),
    substats: item.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
  }));
  const res = (handle.prepareSetCombo(countSetIds(pieces)) ?? handle.prepareSetCombo({}))?.evaluatePieces(pieces);
  return res?.pass ? res.score : 0;
}

function analyzeUsefulStats(
  evaluator: SetComboEvaluator, statKeys: readonly StatKey[], substatTiers: FiveStarSubstatTierTable, statConstraints?: OptimizerStatConstraints,
) {
  const idxMap = new Map<StatKey, number>(statKeys.map((k, i) => [k, i]));
  const baseEval = evaluator.evaluateStats(new Float64Array(statKeys.length)), baseScore = baseEval.pass ? baseEval.score : 0;
  const threshold = Math.max(1e-9, Math.abs(baseScore) * 1e-9), probe = new Float64Array(statKeys.length);
  const marginalGains = {} as Record<SubstatStatKey, number>, usefulSet = new Set<SubstatStatKey>();
  let bestGain = 0;

  for (const stat of substatStatKeys) {
    const idx = idxMap.get(stat);
    if (idx === undefined) {
      marginalGains[stat] = 0;
      continue;
    }
    const avg = averageSubstatRollValue(substatTiers[stat]);
    probe.fill(0);
    probe[idx] = avg;
    const e1 = evaluator.evaluateStats(probe);
    probe[idx] = avg * 4;
    const e4 = evaluator.evaluateStats(probe);
    const gain = Math.max(e1.pass ? e1.score - baseScore : 0, e4.pass ? (e4.score - baseScore) / 4 : 0);
    marginalGains[stat] = gain;
    if (gain > bestGain) bestGain = gain;
  }
  for (const stat of substatStatKeys) {
    if (marginalGains[stat] > threshold && !(FLAT_SUBSTATS.has(stat) && bestGain > 0 && marginalGains[stat] < 0.5 * bestGain)) usefulSet.add(stat);
  }
  if (statConstraints) for (const spec of PANEL_CONSTRAINT_SPECS) if (statConstraints[spec.key] !== undefined) for (const s of spec.substats) usefulSet.add(s);
  if (usefulSet.size === 0) for (const s of ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'] as const) usefulSet.add(s);

  const usefulStats = [...usefulSet].sort((a, b) => marginalGains[b] - marginalGains[a]);
  const rank = new Map<SubstatStatKey, number>(CANONICAL_FILLER_ORDER.map((s, i) => [s, i]));
  const fillerOrder = [...substatStatKeys].sort((a, b) =>
    ((usefulSet.has(a) ? 1 : 0) - (usefulSet.has(b) ? 1 : 0))
    || (Math.abs(marginalGains[a] - marginalGains[b]) > 1e-12
      ? marginalGains[a] - marginalGains[b]
      : (rank.get(a) ?? 99) - (rank.get(b) ?? 99)),
  );
  return { usefulStats, usefulSet, fillerOrder, marginalGains };
}

function buildPieceOutput(
  id: string, setId: string, slot: ArtifactSlot, mainStat: StatKey, mainValue: number,
  substats: readonly { stat: SubstatStatKey; value: number; rolls: number; tiers: ArtifactRollTiers }[], usefulSet: ReadonlySet<SubstatStatKey>,
): GeneratedArtifactOutput {
  return {
    item: { id, setId, slot, rarity: 5, level: 20, mainStat, substats: substats.map(s => ({ stat: s.stat, value: s.value, rolls: s.rolls, tiers: [...s.tiers] as ArtifactRollTiers })) },
    fastPiece: { id, setId, slot, mainStat, mainValue, substats: substats.map(s => ({ stat: s.stat, value: s.value })) },
    effectiveRolls: substats.reduce((acc, s) => acc + (usefulSet.has(s.stat) ? s.rolls : 0), 0),
  };
}

/* =========================== Mode 1: Budget-Optimal =========================== */

function buildBudgetTierTables(policy: GeneratorRollTierPolicy, tiers: FiveStarSubstatTierTable, prob: ArtifactProbabilityTable, rng: SeededRng) {
  const cumTiers: Map<SubstatStatKey, ArtifactRollTiers[]>[] = [], cumValues: Map<SubstatStatKey, number[]>[] = [];
  for (let sIdx = 0; sIdx < 5; sIdx++) {
    const tMap = new Map<SubstatStatKey, ArtifactRollTiers[]>(), vMap = new Map<SubstatStatKey, number[]>();
    for (let stIdx = 0; stIdx < substatStatKeys.length; stIdx++) {
      const stat = substatStatKeys[stIdx], tSeq: ArtifactRollTiers[] = [[0, 0, 0, 0]], vSeq: number[] = [0], run: [number, number, number, number] = [0, 0, 0, 0];
      for (let r = 0; r < 6; r++) {
        const ti: 0 | 1 | 2 | 3 = policy === 'max' ? 3 : policy === 'high' ? 2 : policy === 'random' ? sampleSubstatTierRoll(stat, tiers, prob.tierWeights, rng).tierIndex : ((sIdx + stIdx + r) % 2 === 0 ? 2 : 1);
        run[ti] += 1;
        const snap: ArtifactRollTiers = [run[0], run[1], run[2], run[3]];
        tSeq.push(snap);
        vSeq.push(computeTiersValue(stat, snap, tiers));
      }
      tMap.set(stat, tSeq);
      vMap.set(stat, vSeq);
    }
    cumTiers.push(tMap);
    cumValues.push(vMap);
  }
  return { cumTiers, cumValues };
}

function pickTopMainStatTuples(state: {
  request: ArtifactGenerateRequest; evaluator: SetComboEvaluator; statKeys: readonly StatKey[];
  statIndexMap: Map<StatKey, number>; profile: ReturnType<typeof analyzeUsefulStats>;
}): readonly [StatKey, StatKey, StatKey][] {
  const { request: req, evaluator, statKeys, statIndexMap, profile } = state;
  const sands = req.mainStats?.sands ? [req.mainStats.sands] : (Object.keys(req.probability.mainStatWeights.sands) as StatKey[]);
  const circlet = req.mainStats?.circlet ? [req.mainStats.circlet] : (Object.keys(req.probability.mainStatWeights.circlet) as StatKey[]);
  const goblet = req.mainStats?.goblet ? [req.mainStats.goblet] : (() => {
    const gw = req.probability.mainStatWeights.goblet, baseScore = evaluator.evaluateStats(new Float64Array(statKeys.length)).score, probe = new Float64Array(statKeys.length);
    const elem = GOBLET_ELEMENTAL_STATS.filter(st => Object.hasOwn(gw, st)).map(st => {
      probe.fill(0);
      const idx = statIndexMap.get(st);
      if (idx !== undefined) probe[idx] = getMainStatValue(req.artifactMain, st);
      const r = evaluator.evaluateStats(probe);
      return { st, gain: r.pass ? r.score - baseScore : -Infinity };
    }).sort((a, b) => b.gain - a.gain).slice(0, 2).map(e => e.st);
    return [...(['hpPercent', 'attackPercent', 'defensePercent', 'elementalMastery'] as StatKey[]).filter(st => Object.hasOwn(gw, st)), ...elem];
  })();

  const baseSubVec = new Float64Array(statKeys.length);
  for (const stat of profile.usefulStats.slice(0, 4)) {
    const idx = statIndexMap.get(stat);
    if (idx !== undefined) baseSubVec[idx] += averageSubstatRollValue(req.substatTiers[stat]) * 3;
  }
  const hasC = hasAnyStatConstraint(req.statConstraints), fIdx = statIndexMap.get('hp'), pIdx = statIndexMap.get('attack');
  const fVal = getMainStatValue(req.artifactMain, 'hp'), pVal = getMainStatValue(req.artifactMain, 'attack'), vec = new Float64Array(statKeys.length);
  const allEntries: { tuple: [StatKey, StatKey, StatKey]; score: number; panel?: PanelStats }[] = [];

  for (const sSt of sands) for (const gSt of goblet) for (const cSt of circlet) {
    vec.set(baseSubVec);
    if (fIdx !== undefined) vec[fIdx] += fVal;
    if (pIdx !== undefined) vec[pIdx] += pVal;
    for (const st of [sSt, gSt, cSt]) {
      const idx = statIndexMap.get(st);
      if (idx !== undefined) vec[idx] += getMainStatValue(req.artifactMain, st);
    }
    const res = evaluator.evaluateStats(vec);
    allEntries.push({ tuple: [sSt, gSt, cSt], score: res.pass ? res.score : 0, panel: hasC ? evaluator.readPanel(vec) : undefined });
  }

  const selected: [StatKey, StatKey, StatKey][] = [], seen = new Set<string>();
  const push = (t: [StatKey, StatKey, StatKey]) => {
    const k = t.join('|');
    if (!seen.has(k)) {
      seen.add(k);
      selected.push(t);
    }
  };
  for (const e of [...allEntries].sort((a, b) => b.score - a.score).slice(0, 4)) push(e.tuple);
  if (req.statConstraints) for (const spec of PANEL_CONSTRAINT_SPECS) if (req.statConstraints[spec.key] !== undefined) {
    for (const item of [...allEntries].sort((a, b) => ((b.panel?.[spec.panelKey] ?? 0) - (a.panel?.[spec.panelKey] ?? 0)) || (b.score - a.score)).slice(0, 2)) push(item.tuple);
  }
  return selected;
}

const committedPieceCost = (p: { rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number }, maxPerPiece: number): number => (p.rollsByStat.size >= 4 ? maxPerPiece : p.effectiveRolls);
const totalCommittedCost = (pieces: readonly { rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number }[], maxPerPiece: number): number => pieces.reduce((s, p) => s + committedPieceCost(p, maxPerPiece), 0);

function canAddEffectiveRoll(p: { mainStat: StatKey; rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number }, stat: SubstatStatKey, maxPerPiece: number, budget: number, committed: number): boolean {
  if (stat === p.mainStat) return false;
  const cur = p.rollsByStat.get(stat) ?? 0;
  if (cur >= 6) return false;
  const nextDist = p.rollsByStat.size + (cur === 0 ? 1 : 0);
  if (nextDist > 4 || p.effectiveRolls + 1 + (4 - nextDist) > maxPerPiece) return false;
  return committed - committedPieceCost(p, maxPerPiece) + (nextDist >= 4 ? maxPerPiece : p.effectiveRolls + 1) <= budget;
}

function canRemoveEffectiveRoll(p: { rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number }, stat: SubstatStatKey, maxPerPiece: number): boolean {
  const cur = p.rollsByStat.get(stat) ?? 0;
  if (cur <= 0) return false;
  const fillers = 4 - (p.rollsByStat.size - (cur === 1 ? 1 : 0)), rem = maxPerPiece - (p.effectiveRolls - 1);
  return rem >= fillers && rem <= fillers * 6;
}

function applyRollDelta(
  p: { slotIndex: number; rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number },
  stat: SubstatStatKey,
  delta: 1 | -1,
  vec: Float64Array,
  idxMap: ReadonlyMap<StatKey, number>,
  tables: ReturnType<typeof buildBudgetTierTables>,
): void {
  const prev = p.rollsByStat.get(stat) ?? 0, next = prev + delta;
  if (next <= 0) p.rollsByStat.delete(stat); else p.rollsByStat.set(stat, next);
  p.effectiveRolls += delta;
  const idx = idxMap.get(stat);
  if (idx !== undefined) {
    const vals = tables.cumValues[p.slotIndex].get(stat)!;
    vec[idx] += vals[next] - vals[prev];
  }
}

function findBestSlotForAdd(
  pieces: readonly { mainStat: StatKey; rollsByStat: Map<SubstatStatKey, number>; effectiveRolls: number }[],
  stat: SubstatStatKey,
  maxPerPiece: number,
  budget: number,
  committed: number,
  tables: ReturnType<typeof buildBudgetTierTables>,
): number {
  let bestSlot = -1, bestDelta = -Infinity, bestEff = Infinity;
  for (let s = 0; s < 5; s++) {
    const p = pieces[s];
    if (!canAddEffectiveRoll(p, stat, maxPerPiece, budget, committed)) continue;
    const prev = p.rollsByStat.get(stat) ?? 0, vals = tables.cumValues[s].get(stat)!, delta = vals[prev + 1] - vals[prev];
    if (delta > bestDelta + 1e-12 || (Math.abs(delta - bestDelta) <= 1e-12 && p.effectiveRolls < bestEff)) {
      bestDelta = delta;
      bestSlot = s;
      bestEff = p.effectiveRolls;
    }
  }
  return bestSlot;
}

function computeConstraintDeficit(panel: PanelStats, constraints: OptimizerStatConstraints | undefined, tiers: FiveStarSubstatTierTable): number {
  if (!constraints) return 0;
  let deficit = 0;
  for (const spec of PANEL_CONSTRAINT_SPECS) {
    const minVal = constraints[spec.key];
    if (minVal !== undefined && (!Number.isFinite(panel[spec.panelKey]) || panel[spec.panelKey] < minVal)) {
      deficit += (Number.isFinite(panel[spec.panelKey]) ? minVal - panel[spec.panelKey] : minVal) / Math.max(1e-6, averageSubstatRollValue(tiers[spec.substats[0]]));
    }
  }
  return deficit;
}

function optimizeBudgetForMainStats(
  mainTuple: readonly [StatKey, StatKey, StatKey],
  setAssignment: ReturnType<typeof resolveSetAssignments>[number],
  state: {
    request: ArtifactGenerateRequest; evaluator: SetComboEvaluator; statKeys: readonly StatKey[]; statIndexMap: Map<StatKey, number>;
    profile: ReturnType<typeof analyzeUsefulStats>; tierTables: ReturnType<typeof buildBudgetTierTables>; totalRollsPerPiece: number; targetBudget: number;
  },
) {
  const { request: req, evaluator, statKeys, statIndexMap, profile, tierTables, totalRollsPerPiece: maxPerPiece, targetBudget } = state;
  const mains: [StatKey, StatKey, StatKey, StatKey, StatKey] = ['hp', 'attack', mainTuple[0], mainTuple[1], mainTuple[2]];
  const pieceStates = ARTIFACT_SLOTS.map((slot, slotIndex) => ({
    slot, slotIndex, setId: setAssignment.slotSetIds[slotIndex], mainStat: mains[slotIndex],
    mainValue: getMainStatValue(req.artifactMain, mains[slotIndex]), rollsByStat: new Map<SubstatStatKey, number>(), effectiveRolls: 0,
  }));
  const vec = new Float64Array(statKeys.length);
  for (const p of pieceStates) {
    const idx = statIndexMap.get(p.mainStat);
    if (idx !== undefined) vec[idx] += p.mainValue;
  }

  // Phase 1: Satisfy lower-bound panel constraints.
  if (hasAnyStatConstraint(req.statConstraints)) {
    while (totalCommittedCost(pieceStates, maxPerPiece) < targetBudget && !evaluator.evaluateStats(vec, req.statConstraints).pass) {
      const curDef = computeConstraintDeficit(evaluator.readPanel(vec), req.statConstraints, req.substatTiers);
      if (curDef <= 0) break;
      const committed = totalCommittedCost(pieceStates, maxPerPiece);
      let best: { s: number; stat: SubstatStatKey; def: number; score: number } | null = null;
      for (const stat of profile.usefulStats) {
        const s = findBestSlotForAdd(pieceStates, stat, maxPerPiece, targetBudget, committed, tierTables);
        if (s < 0) continue;
        applyRollDelta(pieceStates[s], stat, 1, vec, statIndexMap, tierTables);
        const def = computeConstraintDeficit(evaluator.readPanel(vec), req.statConstraints, req.substatTiers), score = evaluator.evaluateStats(vec).score;
        applyRollDelta(pieceStates[s], stat, -1, vec, statIndexMap, tierTables);
        if (def < curDef - 1e-9 && (!best || def < best.def - 1e-9 || (Math.abs(def - best.def) <= 1e-9 && score > best.score))) best = { s, stat, def, score };
      }
      if (!best) break;
      applyRollDelta(pieceStates[best.s], best.stat, 1, vec, statIndexMap, tierTables);
    }
  }

  // Phase 2: Greedily allocate remaining budget for maximum damage.
  const activeC = evaluator.evaluateStats(vec, req.statConstraints).pass ? req.statConstraints : undefined;
  while (totalCommittedCost(pieceStates, maxPerPiece) < targetBudget) {
    const committed = totalCommittedCost(pieceStates, maxPerPiece);
    let best: { s: number; stat: SubstatStatKey; score: number } | null = null;
    for (const stat of profile.usefulStats) {
      const s = findBestSlotForAdd(pieceStates, stat, maxPerPiece, targetBudget, committed, tierTables);
      if (s < 0) continue;
      applyRollDelta(pieceStates[s], stat, 1, vec, statIndexMap, tierTables);
      const res = evaluator.evaluateStats(vec, activeC);
      applyRollDelta(pieceStates[s], stat, -1, vec, statIndexMap, tierTables);
      if (res.pass && (!best || res.score > best.score)) best = { s, stat, score: res.score };
    }
    if (!best) break;
    applyRollDelta(pieceStates[best.s], best.stat, 1, vec, statIndexMap, tierTables);
  }

  // Phase 2b: Complete any 4-useful-line pieces up to maxPerPiece.
  for (const piece of pieceStates) if (piece.rollsByStat.size >= 4) {
    while (piece.effectiveRolls < maxPerPiece) {
      let bestStat: SubstatStatKey | null = null, bestScore = -Infinity;
      for (const stat of piece.rollsByStat.keys()) if ((piece.rollsByStat.get(stat) ?? 0) < 6) {
        applyRollDelta(piece, stat, 1, vec, statIndexMap, tierTables);
        let res = evaluator.evaluateStats(vec, activeC);
        if (!res.pass && activeC) res = evaluator.evaluateStats(vec);
        applyRollDelta(piece, stat, -1, vec, statIndexMap, tierTables);
        if (res.pass && res.score > bestScore) {
          bestScore = res.score;
          bestStat = stat;
        }
      }
      if (!bestStat) break;
      applyRollDelta(piece, bestStat, 1, vec, statIndexMap, tierTables);
    }
  }

  // Phase 3: 1-step swap refinement.
  for (let iter = 0; iter < 12; iter++) {
    const curRes = evaluator.evaluateStats(vec, activeC);
    if (!curRes.pass) break;
    let bestSwap: { fs: number; fSt: SubstatStatKey; ts: number; tSt: SubstatStatKey; score: number } | null = null;
    for (const fSt of profile.usefulStats) {
      let bestFrom = -1, minLoss = Infinity;
      for (let s = 0; s < 5; s++) if (canRemoveEffectiveRoll(pieceStates[s], fSt, maxPerPiece)) {
        const prev = pieceStates[s].rollsByStat.get(fSt) ?? 0, vals = tierTables.cumValues[s].get(fSt)!, loss = vals[prev] - vals[prev - 1];
        if (loss < minLoss) {
          minLoss = loss;
          bestFrom = s;
        }
      }
      if (bestFrom < 0) continue;
      applyRollDelta(pieceStates[bestFrom], fSt, -1, vec, statIndexMap, tierTables);
      const commAfter = totalCommittedCost(pieceStates, maxPerPiece);
      for (const tSt of profile.usefulStats) if (tSt !== fSt) {
        const toSlot = findBestSlotForAdd(pieceStates, tSt, maxPerPiece, targetBudget, commAfter, tierTables);
        if (toSlot < 0) continue;
        applyRollDelta(pieceStates[toSlot], tSt, 1, vec, statIndexMap, tierTables);
        const nextRes = evaluator.evaluateStats(vec, activeC);
        applyRollDelta(pieceStates[toSlot], tSt, -1, vec, statIndexMap, tierTables);
        if (nextRes.pass && nextRes.score > curRes.score + 1e-9 && (!bestSwap || nextRes.score > bestSwap.score)) bestSwap = { fs: bestFrom, fSt, ts: toSlot, tSt, score: nextRes.score };
      }
      applyRollDelta(pieceStates[bestFrom], fSt, 1, vec, statIndexMap, tierTables);
    }
    if (!bestSwap) break;
    applyRollDelta(pieceStates[bestSwap.fs], bestSwap.fSt, -1, vec, statIndexMap, tierTables);
    applyRollDelta(pieceStates[bestSwap.ts], bestSwap.tSt, 1, vec, statIndexMap, tierTables);
  }

  // Phase 4: Fill remaining rolls with filler substats.
  const outputs: GeneratedArtifactOutput[] = pieceStates.map((piece, sIdx) => {
    const subs = [...piece.rollsByStat.entries()].map(([stat, rolls]) => ({ stat, value: tierTables.cumValues[sIdx].get(stat)![rolls], rolls, tiers: tierTables.cumTiers[sIdx].get(stat)![rolls] }));
    const empty = 4 - subs.length;
    if (empty > 0) {
      const fillers = profile.fillerOrder.filter(c => c !== piece.mainStat && !piece.rollsByStat.has(c)).slice(0, empty);
      const counts = new Array<number>(fillers.length).fill(1);
      for (let rem = maxPerPiece - piece.effectiveRolls - fillers.length, cur = 0; rem > 0 && fillers.length > 0; cur = (cur + 1) % fillers.length) {
        if (counts[cur] < 6) {
          counts[cur] += 1;
          rem -= 1;
        }
      }
      fillers.forEach((stat, i) => subs.push({ stat, value: tierTables.cumValues[sIdx].get(stat)![counts[i]], rolls: counts[i], tiers: tierTables.cumTiers[sIdx].get(stat)![counts[i]] }));
    }
    return buildPieceOutput(`gen-budget-${piece.slot}`, piece.setId, piece.slot, piece.mainStat, piece.mainValue, subs, profile.usefulSet);
  });

  const fast = outputs.map(o => o.fastPiece), unc = evaluator.evaluatePieces(fast), con = evaluator.evaluatePieces(fast, req.statConstraints);
  return { pieces: outputs, score: unc.pass ? unc.score : 0, constraintsSatisfied: con.pass, panel: evaluator.readPanel(accumulatePiecesStats(fast, statIndexMap, statKeys.length)) };
}

function generateBudgetOptimal(req: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: ReturnType<typeof resolveSetAssignments>): ArtifactGenerateResult {
  const initialLines = req.initialLines ?? 4, maxPerPiece = initialLines + 5;
  const targetBudget = Math.max(5, Math.min(5 * maxPerPiece, Math.round(req.totalEffectiveRolls ?? 24)));
  const policy: GeneratorRollTierPolicy = req.rollTierPolicy ?? 'average';
  const tierTables = buildBudgetTierTables(policy, req.substatTiers, req.probability, createSeededRng(req.seed ?? 20260418));
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));

  let best: ReturnType<typeof optimizeBudgetForMainStats> | null = null;
  for (const assignment of assignments) {
    const evaluator = handle.prepareSetCombo(assignment.setCounts);
    if (!evaluator) continue;
    const profile = analyzeUsefulStats(evaluator, handle.statKeys, req.substatTiers, req.statConstraints);
    const state = { request: req, evaluator, statKeys: handle.statKeys, statIndexMap, profile, tierTables, totalRollsPerPiece: maxPerPiece, targetBudget };
    for (const tuple of pickTopMainStatTuples(state)) {
      const cand = optimizeBudgetForMainStats(tuple, assignment, state);
      if (!best || (cand.constraintsSatisfied && !best.constraintsSatisfied) || (cand.constraintsSatisfied === best.constraintsSatisfied && cand.score > best.score)) best = cand;
    }
  }
  if (!best) throw new Error('Unable to generate budget-optimal artifacts for the given set constraint.');
  const totalEffectiveRolls = best.pieces.reduce((s, p) => s + p.effectiveRolls, 0);
  return {
    mode: 'budget-optimal', baseDamage, generatedDamage: best.score,
    damageGainRatio: baseDamage > 0 ? (best.score - baseDamage) / baseDamage : null,
    panel: best.panel, pieces: best.pieces, totalEffectiveRolls, constraintsSatisfied: best.constraintsSatisfied,
    summary: `Budget-optimal 5pc (${totalEffectiveRolls}/${targetBudget} effective rolls, ${policy}, ${initialLines}-line start).`,
  };
}

/* =================== Mode 2: Farming Quantile & Mode 3: Random Sample =================== */

function computeStatWeightsForFarming(
  evaluator: SetComboEvaluator, statKeys: readonly StatKey[], substatTiers: FiveStarSubstatTierTable, statConstraints?: OptimizerStatConstraints,
): { weights: Float64Array; constraintWeights: Float64Array } {
  const zeroVec = new Float64Array(statKeys.length), baseScore = evaluator.evaluateStats(zeroVec).score;
  const weights = new Float64Array(statKeys.length), constraintWeights = new Float64Array(statKeys.length), probe = new Float64Array(statKeys.length);
  let maxGain = 0;

  for (let i = 0; i < statKeys.length; i++) {
    const st = statKeys[i], delta = (substatStatKeys as readonly string[]).includes(st) ? averageSubstatRollValue(substatTiers[st as SubstatStatKey]) * 10 : 0.466;
    if (!(delta > 0)) continue;
    probe.fill(0);
    probe[i] = delta;
    const res = evaluator.evaluateStats(probe), gain = res.pass ? Math.max(0, res.score - baseScore) : 0;
    if (gain > maxGain) maxGain = gain;
    weights[i] = gain / delta;
  }
  if (statConstraints) {
    const basePanel = evaluator.readPanel(zeroVec), refGain = maxGain > 0 ? maxGain : 1;
    for (const spec of PANEL_CONSTRAINT_SPECS) {
      const minVal = statConstraints[spec.key];
      if (minVal === undefined) continue;
      const deficit = Math.max(0, minVal - basePanel[spec.panelKey]);
      if (deficit <= 0) continue;
      for (let i = 0; i < statKeys.length; i++) {
        probe.fill(0);
        const st = statKeys[i], delta = (substatStatKeys as readonly string[]).includes(st) ? averageSubstatRollValue(substatTiers[st as SubstatStatKey]) * 5 : 0.466;
        probe[i] = delta;
        const diff = evaluator.readPanel(probe)[spec.panelKey] - basePanel[spec.panelKey];
        if (diff > 0) constraintWeights[i] += refGain * (diff / (delta * Math.max(1e-6, deficit)));
      }
    }
  }
  return { weights, constraintWeights };
}

function sampleRawFiveStarPiece(
  slotIndex: number, setId: string, source: 'domain' | 'strongbox' | 'elixir', req: ArtifactGenerateRequest,
  statIndexMap: ReadonlyMap<StatKey, number>, weights: Float64Array, constraintWeights: Float64Array,
  rng: SeededRng, forcedMainStat?: StatKey, elixirSubstats?: readonly SubstatStatKey[],
) {
  const slot = ARTIFACT_SLOTS[slotIndex], mainStat = forcedMainStat ?? sampleMainStat(slot, req.probability, rng);
  const mainValue = getMainStatValue(req.artifactMain, mainStat), isFourLine = rng.nextFloat() < req.probability.initialFourLineProbability[source];
  const validElx = source === 'elixir' && elixirSubstats?.length ? elixirSubstats.filter(s => s !== mainStat).slice(0, 2) : [];
  const picked = validElx.length > 0 ? [...validElx, ...sampleDistinctSubstats(4 - validElx.length, mainStat, validElx, req.probability, rng)] : sampleDistinctSubstats(4, mainStat, [], req.probability, rng);

  const stats: [SubstatStatKey, SubstatStatKey, SubstatStatKey, SubstatStatKey] = [picked[0], picked[1], picked[2], picked[3]];
  const rolls: [number, number, number, number] = [1, 1, 1, 1];
  const tiers: [ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers, ArtifactRollTiers] = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let i = 0; i < 4; i++) (tiers[i] as [number, number, number, number])[sampleSubstatTierRoll(stats[i], req.substatTiers, req.probability.tierWeights, rng).tierIndex] += 1;

  const upgRolls = isFourLine ? 5 : 4, guarantee = source === 'elixir' ? req.probability.elixir.guaranteedRolls : 0;
  for (let step = 0, hits = 0; step < upgRolls; step++) {
    const needed = Math.max(0, guarantee - hits);
    const idx = validElx.length > 0 && needed > 0 && (upgRolls - step) <= needed ? rng.nextInt(validElx.length) : rng.nextInt(4);
    rolls[idx] += 1;
    if (idx < validElx.length) hits += 1;
    (tiers[idx] as [number, number, number, number])[sampleSubstatTierRoll(stats[idx], req.substatTiers, req.probability.tierWeights, rng).tierIndex] += 1;
  }

  let heuristic = getRequestedMainStat(req, slot) === mainStat ? 1e9 : 0, constraintScore = 0;
  const mainIdx = statIndexMap.get(mainStat);
  if (mainIdx !== undefined) {
    heuristic += mainValue * weights[mainIdx];
    constraintScore += mainValue * constraintWeights[mainIdx];
  }
  for (let i = 0; i < 4; i++) {
    const subIdx = statIndexMap.get(stats[i]);
    if (subIdx !== undefined) {
      const val = computeTiersValue(stats[i], tiers[i], req.substatTiers);
      heuristic += val * weights[subIdx];
      constraintScore += val * constraintWeights[subIdx];
    }
  }
  return { slotIndex, setId, mainStat, mainValue, stats, rolls, tiers, heuristic, constraintScore: constraintScore + heuristic * 0.1 };
}

function insertTopKeeper(bucket: ReturnType<typeof sampleRawFiveStarPiece>[], cand: ReturnType<typeof sampleRawFiveStarPiece>, maxSize: number, useConstraint: boolean): void {
  const score = (p: ReturnType<typeof sampleRawFiveStarPiece>) => (useConstraint ? p.constraintScore : p.heuristic);
  if (bucket.length < maxSize) {
    bucket.push(cand);
    bucket.sort((a, b) => score(b) - score(a));
    return;
  }
  if (score(cand) > score(bucket[bucket.length - 1])) {
    bucket[bucket.length - 1] = cand;
    bucket.sort((a, b) => score(b) - score(a));
  }
}

const simPieceToFast = (p: ReturnType<typeof sampleRawFiveStarPiece>, tiers: FiveStarSubstatTierTable, id: string): FastArtifactPiece => ({
  id, setId: p.setId, slot: ARTIFACT_SLOTS[p.slotIndex], mainStat: p.mainStat, mainValue: p.mainValue,
  substats: p.stats.map((stat, idx) => ({ stat, value: computeTiersValue(stat, p.tiers[idx], tiers) })),
});

const simPieceToOutput = (p: ReturnType<typeof sampleRawFiveStarPiece>, tiers: FiveStarSubstatTierTable, id: string, useful: ReadonlySet<SubstatStatKey>): GeneratedArtifactOutput =>
  buildPieceOutput(
    id,
    p.setId,
    ARTIFACT_SLOTS[p.slotIndex],
    p.mainStat,
    p.mainValue,
    p.stats.map((stat, idx) => ({ stat, value: computeTiersValue(stat, p.tiers[idx], tiers), rolls: p.rolls[idx], tiers: p.tiers[idx] })),
    useful,
  );

function generateFarmingQuantile(req: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: ReturnType<typeof resolveSetAssignments>): ArtifactGenerateResult {
  const primary = assignments[0], baseEval = primary ? handle.prepareSetCombo(primary.setCounts) : null;
  if (!primary || !baseEval) throw new Error('Unable to prepare evaluator for farming-quantile mode.');

  const runs = Math.max(1, Math.min(2000, Math.round(req.targetRuns ?? 90))), trials = 120, targetQ = Math.max(0, Math.min(1, req.targetQuantile ?? 0.5));
  const rng = createSeededRng(req.seed ?? 20260418), statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));
  const profile = analyzeUsefulStats(baseEval, handle.statKeys, req.substatTiers, req.statConstraints);
  const { weights, constraintWeights } = computeStatWeightsForFarming(baseEval, handle.statKeys, req.substatTiers, req.statConstraints);
  const hasC = hasAnyStatConstraint(req.statConstraints), primaryId = primary.primarySetId, secondaryId = primary.secondarySetId;
  const companionId = [...handle.availableSetIds].find(id => id !== primaryId && id !== secondaryId) ?? primaryId;
  const { targetSetProbability: targetProb, doubleFiveStarProbability: doubleProb } = req.probability.domainDrop;
  type SP = ReturnType<typeof sampleRawFiveStarPiece>;
  const results: { pieces: [SP, SP, SP, SP, SP]; damage: number; pass: boolean }[] = [];

  for (let t = 0; t < trials; t++) {
    const priB: SP[][] = [[], [], [], [], []], secB: SP[][] = [[], [], [], [], []], cmpB: SP[][] = [[], [], [], [], []], conB: SP[][] = [[], [], [], [], []];
    const sample = (sIdx: number, setId: string) => sampleRawFiveStarPiece(sIdx, setId, 'domain', req, statIndexMap, weights, constraintWeights, rng);

    for (let r = 0; r < runs; r++) for (let d = 0; d < 1 + (rng.nextFloat() < doubleProb ? 1 : 0); d++) {
      const setId = req.setConstraint.mode === 'set22' && secondaryId
        ? (rng.nextFloat() < targetProb ? (rng.nextFloat() < 0.5 ? primaryId : secondaryId) : companionId)
        : (rng.nextFloat() < targetProb ? primaryId : companionId);
      const sIdx = rng.nextInt(5), piece = sample(sIdx, setId);
      insertTopKeeper(setId === primaryId ? priB[sIdx] : (secondaryId && setId === secondaryId ? secB[sIdx] : cmpB[sIdx]), piece, 2, false);
      if (hasC) insertTopKeeper(conB[sIdx], piece, 1, true);
    }

    for (let s = 0; s < 5; s++) if (priB[s].length === 0 && secB[s].length === 0 && cmpB[s].length === 0) {
      const isSec = Boolean(secondaryId && primary.slotSetIds[s] === secondaryId);
      (isSec ? secB : priB)[s].push(sample(s, isSec ? secondaryId! : primaryId));
    }
    const minPri = (req.setConstraint.mode === 'set4' || (req.setConstraint.mode === 'set22' && !secondaryId)) ? 4 : (req.setConstraint.mode === 'set2' || (req.setConstraint.mode === 'set22' && secondaryId) ? 2 : 0);
    while (priB.filter(b => b.length > 0).length < minPri) {
      const idx = [0, 1, 2, 4, 3].find(s => priB[s].length === 0 && secB[s].length === 0) ?? [0, 1, 2, 4, 3].find(s => priB[s].length === 0)!;
      priB[idx].push(sample(idx, primaryId));
    }
    if (req.setConstraint.mode === 'set22' && secondaryId) {
      while (secB.filter(b => b.length > 0).length < 2 || ARTIFACT_SLOTS.filter((_, s) => priB[s].length > 0 || secB[s].length > 0).length < 4) {
        const idx = [0, 1, 2, 4, 3].find(s => secB[s].length === 0 && priB[s].length === 0) ?? [0, 1, 2, 4, 3].find(s => secB[s].length === 0)!;
        secB[idx].push(sample(idx, secondaryId));
      }
    }

    const baseBest = ARTIFACT_SLOTS.map((_, s) => priB[s][0] ?? secB[s][0] ?? cmpB[s][0]) as [SP, SP, SP, SP, SP];
    let bestTuple: [SP, SP, SP, SP, SP] | null = null, bestDmg = -Infinity, bestPass = false;
    const evalTuple = (tuple: [SP, SP, SP, SP, SP]) => {
      if (!matchesSetConstraint(tuple, req.setConstraint)) return;
      const fast = tuple.map((p, i) => simPieceToFast(p, req.substatTiers, `tr-${t}-${i}`));
      const ev = handle.prepareSetCombo(countSetIds(fast)), unc = ev?.evaluatePieces(fast);
      if (!ev || !unc?.pass) return;
      const con = hasC ? ev.evaluatePieces(fast, req.statConstraints) : unc;
      if (!bestTuple || (con.pass && !bestPass) || (con.pass === bestPass && unc.score > bestDmg)) {
        bestTuple = tuple;
        bestDmg = unc.score;
        bestPass = con.pass;
      }
    };

    evalTuple(baseBest);
    for (let off = 0; off < 5; off++) for (const alt of [cmpB[off][0], secB[off][0]]) if (alt && alt !== baseBest[off]) {
      const sw = [...baseBest] as [SP, SP, SP, SP, SP];
      sw[off] = alt;
      evalTuple(sw);
    }
    if (req.setConstraint.mode === 'set22' && secondaryId) {
      for (let i = 0; i < 5; i++) if (secB[i][0]) for (let j = i + 1; j < 5; j++) if (secB[j][0]) {
        const t22 = ARTIFACT_SLOTS.map((_, k) => (k === i ? secB[i][0] : k === j ? secB[j][0] : (priB[k][0] ?? cmpB[k][0] ?? secB[k][0]))) as [SP, SP, SP, SP, SP];
        evalTuple(t22);
        for (let off = 0; off < 5; off++) if (off !== i && off !== j && cmpB[off][0] && cmpB[off][0] !== t22[off]) {
          const sw = [...t22] as [SP, SP, SP, SP, SP];
          sw[off] = cmpB[off][0];
          evalTuple(sw);
        }
      }
    }
    if (hasC && !bestPass) {
      const cBase = [...(bestTuple ?? baseBest)] as [SP, SP, SP, SP, SP];
      for (let s = 0; s < 5; s++) if (conB[s][0] && conB[s][0] !== cBase[s]) {
        const next = [...cBase] as [SP, SP, SP, SP, SP];
        next[s] = conB[s][0];
        evalTuple(next);
        if (bestPass) break;
        cBase[s] = conB[s][0];
      }
    }
    if (bestTuple) results.push({ pieces: bestTuple, damage: bestDmg, pass: bestPass });
  }

  if (results.length === 0) throw new Error('Farming quantile simulation failed to produce a valid 5-piece set.');
  results.sort((a, b) => a.damage - b.damage);
  const chosen = results[Math.min(results.length - 1, Math.max(0, Math.round(targetQ * (results.length - 1))))];
  const outputs = chosen.pieces.map((p, i) => simPieceToOutput(p, req.substatTiers, `gen-quantile-${ARTIFACT_SLOTS[i]}`, profile.usefulSet));
  const fast = outputs.map(o => o.fastPiece), finalEval = handle.prepareSetCombo(countSetIds(fast)) ?? baseEval, finalScore = finalEval.evaluatePieces(fast);
  const generatedDamage = finalScore.pass ? finalScore.score : chosen.damage, totalEffectiveRolls = outputs.reduce((s, p) => s + p.effectiveRolls, 0);
  return {
    mode: 'farming-quantile', baseDamage, generatedDamage,
    damageGainRatio: baseDamage > 0 ? (generatedDamage - baseDamage) / baseDamage : null,
    panel: finalEval.readPanel(accumulatePiecesStats(fast, statIndexMap, handle.statKeys.length)),
    pieces: outputs, totalEffectiveRolls, constraintsSatisfied: chosen.pass,
    summary: `Farming P${Math.round(targetQ * 100)} at ${runs} domain runs (${trials} trials, ${totalEffectiveRolls} effective rolls).`,
  };
}

function generateRandomSample(req: ArtifactGenerateRequest, handle: FastEvaluatorHandle, baseDamage: number, assignments: ReturnType<typeof resolveSetAssignments>): ArtifactGenerateResult {
  const primary = assignments[0], baseEval = primary ? (handle.prepareSetCombo(primary.setCounts) ?? handle.prepareSetCombo({})) : null;
  if (!primary || !baseEval) throw new Error('Unable to prepare evaluator for random-sample mode.');

  const source = req.sampleSource ?? 'domain', sampleSlot = req.sampleSlot ?? 'all', rng = createSeededRng(req.seed ?? 20260418);
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((k, i) => [k, i]));
  const profile = analyzeUsefulStats(baseEval, handle.statKeys, req.substatTiers, req.statConstraints);
  const zero = new Float64Array(handle.statKeys.length), elixirSubs = source === 'elixir' ? (req.elixirSubstats ?? profile.usefulStats) : undefined;
  const resolveMain = (slot: ArtifactSlot): StatKey | undefined => getRequestedMainStat(req, slot);

  if (sampleSlot === 'all') {
    const outputs = ARTIFACT_SLOTS.map((slot, sIdx) => simPieceToOutput(
      sampleRawFiveStarPiece(sIdx, primary.slotSetIds[sIdx], source, req, statIndexMap, zero, zero, rng, resolveMain(slot), elixirSubs),
      req.substatTiers, `gen-sample-${slot}`, profile.usefulSet,
    ));
    const fast = outputs.map(o => o.fastPiece), finalEval = handle.prepareSetCombo(countSetIds(fast)) ?? baseEval;
    const unc = finalEval.evaluatePieces(fast), con = finalEval.evaluatePieces(fast, req.statConstraints);
    const generatedDamage = unc.pass ? unc.score : null, totalEffectiveRolls = outputs.reduce((s, p) => s + p.effectiveRolls, 0);
    return {
      mode: 'random-sample', baseDamage, generatedDamage,
      damageGainRatio: generatedDamage !== null && baseDamage > 0 ? (generatedDamage - baseDamage) / baseDamage : null,
      panel: finalEval.readPanel(accumulatePiecesStats(fast, statIndexMap, handle.statKeys.length)),
      pieces: outputs, totalEffectiveRolls, constraintsSatisfied: con.pass,
      summary: `Random 5pc sample from ${source} (${totalEffectiveRolls} effective rolls).`,
    };
  }

  const slotIdx = slotToIndex(sampleSlot), sampleCount = Math.max(1, Math.min(20, Math.round(req.sampleCount ?? 5)));
  const setId = primary.slotSetIds[slotIdx] ?? primary.primarySetId, forcedMain = resolveMain(sampleSlot);
  const outputs = Array.from({ length: sampleCount }, (_, i) => simPieceToOutput(
    sampleRawFiveStarPiece(slotIdx, setId, source, req, statIndexMap, zero, zero, rng, forcedMain, elixirSubs),
    req.substatTiers, `gen-sample-${sampleSlot}-${i}`, profile.usefulSet,
  ));
  return {
    mode: 'random-sample', baseDamage, generatedDamage: null, damageGainRatio: null, panel: null,
    pieces: outputs, totalEffectiveRolls: outputs.reduce((s, p) => s + p.effectiveRolls, 0),
    constraintsSatisfied: true, summary: `Sampled ${sampleCount} ${sampleSlot} piece(s) from ${source}.`,
  };
}

/** Generate 5-star +20 artifact loadouts or sampled pieces via budget-optimal, farming-quantile, or random-sample mode. */
export function generateArtifacts(request: ArtifactGenerateRequest): ArtifactGenerateResult {
  const handle = createFastArtifactEvaluator({
    project: request.project, actorId: request.actorId,
    recordId: request.recordIds?.length === 1 ? request.recordIds[0] : undefined, recordIds: request.recordIds,
    candidateSets: request.candidateSets, forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode,
  });
  if (!handle) throw new Error(`Unable to initialize fast artifact evaluator for actor "${request.actorId}".`);
  const assignments = resolveSetAssignments(request, buildAvailableSetMap(request.project, request.candidateSets));
  if (assignments.length === 0) throw new Error('No valid artifact set assignment found for the requested setConstraint.');
  const baseDamage = computeBaselineDamage(request, handle);
  if (request.mode === 'budget-optimal') return generateBudgetOptimal(request, handle, baseDamage, assignments);
  if (request.mode === 'farming-quantile') return generateFarmingQuantile(request, handle, baseDamage, assignments);
  return generateRandomSample(request, handle, baseDamage, assignments);
}
