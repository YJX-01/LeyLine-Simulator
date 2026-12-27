import { substatStatKeys, type Project, type StatKey, type SubstatStatKey } from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  createFastTeamArtifactEvaluator,
  type FastArtifactPiece,
  type FastEvaluatorHandle,
  type FastTeamEvaluatorHandle,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
  type SetComboEvaluator,
} from '../fast-evaluator';
import {
  ARTIFACT_SLOTS,
  PANEL_CONSTRAINT_SPECS,
  averageSubstatRollValue,
  countActiveSets,
  enhancementExpBetween,
  hasAnyStatConstraint,
  makeEmptySlotRecord,
  matchesSetConstraint,
  slotToIndex,
  summarizeQuantiles,
} from './probability';
import type {
  ActorEvolutionBreakdown,
  ArtifactSlot,
  EnhanceStrategyConfig,
  FarmingChannelConfig,
  FarmingCheckpointPoint,
  FarmingStartMode,
  ProjectionActorSpec,
  ProjectionEvaluationContext,
  SeededRng,
  SlotWeaknessDiagnosis,
} from './types';

export const MAX_DAMAGE_KEEP = 2;
const FLAT_SUBSTATS = new Set<SubstatStatKey>(['hp', 'attack', 'defense']);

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

export const resolveActorSetConstraint = (actor: ProjectionActorSpec): OptimizerSetConstraint => actor.setConstraint ?? { mode: 'any' };

export function resolveActorTargetSets(constraint: OptimizerSetConstraint, domainSetId: string): Set<string> {
  const targets = new Set<string>();
  if (constraint.mode === 'set4' || constraint.mode === 'set2') targets.add(constraint.setId);
  else if (constraint.mode === 'set22') {
    for (const [a, b] of constraint.pairs) {
      targets.add(a);
      targets.add(b);
    }
  }
  else targets.add(domainSetId);
  return targets;
}

export function pickWeakestSlot(slotDiagnosis: readonly SlotWeaknessDiagnosis[]): ArtifactSlot | null {
  let bestSlot: ArtifactSlot | null = null;
  let bestScore = 0;
  for (const item of slotDiagnosis) {
    if (item.weaknessShare > bestScore) {
      bestScore = item.weaknessShare;
      bestSlot = item.slot;
    }
  }
  if (bestSlot) return bestSlot;
  for (const item of slotDiagnosis) {
    if (item.replaceProbabilityAtEnd > bestScore) {
      bestScore = item.replaceProbabilityAtEnd;
      bestSlot = item.slot;
    }
  }
  return bestSlot;
}

export function aggregateTeamSlotDiagnosis(breakdowns: readonly ActorEvolutionBreakdown[]): SlotWeaknessDiagnosis[] {
  const n = Math.max(1, breakdowns.length);
  const marginals = [0, 0, 0, 0, 0];
  const replaces = [0, 0, 0, 0, 0];
  const percentiles = [0, 0, 0, 0, 0];
  for (const bd of breakdowns) {
    for (let s = 0; s < 5; s++) {
      const d = bd.slotDiagnosis[s];
      if (d) {
        marginals[s] += d.marginalSlotGain;
        replaces[s] += d.replaceProbabilityAtEnd / n;
        percentiles[s] += d.currentPercentile / n;
      }
    }
  }
  const totalMarginal = marginals.reduce((a, b) => a + b, 0);
  return ARTIFACT_SLOTS.map((slot, s) => ({
    slot, currentPieceId: null, replaceProbabilityAtEnd: replaces[s], marginalSlotGain: marginals[s],
    weaknessShare: totalMarginal > 0 ? marginals[s] / totalMarginal : 0, currentPercentile: percentiles[s],
  }));
}

export function summarizeMcCheckpoints(
  checkpoints: readonly number[],
  cpDamages: readonly (readonly number[])[],
  cpSlotReplaceCounts: readonly (readonly number[])[],
  cpFodderExpSum: Float64Array,
  cpExpSpentSum: Float64Array,
  cpMoraSpentSum: Float64Array,
  denom: number,
  baseDamage: number,
  resinPerRun: number,
  resinPerDay: number,
): FarmingCheckpointPoint[] {
  return checkpoints.map((runs, idx) => {
    const damages = cpDamages[idx], damageSummary = summarizeQuantiles(damages);
    const expectedGain = damages.length > 0 ? damageSummary.mean - baseDamage : 0;
    let zeroCount = 0;
    for (let i = 0; i < damages.length; i++) if (damages[i] <= baseDamage + 1e-9) zeroCount += 1;
    const resin = runs * resinPerRun, cumFodder = cpFodderExpSum[idx] / denom, cumSpent = cpExpSpentSum[idx] / denom;
    return {
      runs, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain,
      expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      zeroGainProbability: damages.length > 0 ? zeroCount / damages.length : 1,
      slotReplaceRate: {
        flower: cpSlotReplaceCounts[idx][0] / denom, plume: cpSlotReplaceCounts[idx][1] / denom,
        sands: cpSlotReplaceCounts[idx][2] / denom, goblet: cpSlotReplaceCounts[idx][3] / denom, circlet: cpSlotReplaceCounts[idx][4] / denom,
      },
      cumulativeFodderExpGained: cumFodder, cumulativeExpSpent: cumSpent, netExpBalance: cumFodder - cumSpent,
      cumulativeMoraSpent: cpMoraSpentSum[idx] / denom,
    };
  });
}

export function evaluateTeamBaseline(
  ctx: ProjectionEvaluationContext, actors: readonly ProjectionActorSpec[], fromScratch = false,
): { teamHandle: FastTeamEvaluatorHandle; baseDamage: number; noArtifactDamage: number } {
  if (actors.length === 0) throw new Error('Team projection requires at least one actor.');
  const teamHandle = createFastTeamArtifactEvaluator({
    project: ctx.project, actorIds: actors.map(a => a.actorId), recordIds: ctx.recordIds ?? [],
    candidateSets: ctx.candidateSets, forceCritMode: ctx.forceCritMode, panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!teamHandle) throw new Error('Unable to initialize FastTeamArtifactEvaluator for team projection.');

  const emptyEval = teamHandle.prepareTeamSetCombos(Object.fromEntries(actors.map(a => [a.actorId, {}])));
  const emptyRes = emptyEval?.evaluateTeamPieces(actors.map(() => []));
  const noArtifactDamage = emptyRes?.pass ? emptyRes.score : 0;
  if (fromScratch) return { teamHandle, baseDamage: noArtifactDamage, noArtifactDamage };

  const setCountsByActor: Record<string, Record<string, number>> = {};
  for (const actor of actors) setCountsByActor[actor.actorId] = countActiveSets(actor.currentPieces);
  const baseEval = teamHandle.prepareTeamSetCombos(setCountsByActor) ?? emptyEval;
  if (!baseEval) throw new Error('Unable to prepare team baseline evaluator.');

  const piecesByActor = actors.map(a => a.currentPieces);
  const con = baseEval.evaluateTeamPieces(piecesByActor, actors.map(a => a.statConstraints));
  if (con.pass) return { teamHandle, baseDamage: con.score, noArtifactDamage };
  const unc = baseEval.evaluateTeamPieces(piecesByActor);
  return { teamHandle, baseDamage: unc.pass ? unc.score : noArtifactDamage, noArtifactDamage };
}

function buildPieceVec(piece: FastArtifactPiece, statIndexMap: ReadonlyMap<StatKey, number>, statCount: number): Float64Array {
  const vec = new Float64Array(statCount);
  const mainIdx = statIndexMap.get(piece.mainStat);
  if (mainIdx !== undefined && Number.isFinite(piece.mainValue)) vec[mainIdx] += piece.mainValue;
  for (let i = 0; i < piece.substats.length; i++) {
    const subIdx = statIndexMap.get(piece.substats[i].stat);
    if (subIdx !== undefined && Number.isFinite(piece.substats[i].value)) vec[subIdx] += piece.substats[i].value;
  }
  return vec;
}

function dotProduct(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function findOffPieceSlot(pieces: readonly (CompactPiece | null)[], constraint: OptimizerSetConstraint): number {
  if (pieces.some(p => p === null)) return -1;
  if (constraint.mode === 'set4') return pieces.findIndex(p => p!.piece.setId !== constraint.setId);
  const counts: Record<string, number> = {};
  for (let s = 0; s < 5; s++) counts[pieces[s]!.piece.setId] = (counts[pieces[s]!.piece.setId] ?? 0) + 1;
  if (constraint.mode === 'set22') {
    for (const [a, b] of constraint.pairs) {
      if (a === b && (counts[a] ?? 0) >= 4) return pieces.findIndex(p => p!.piece.setId !== a);
      if (a !== b && (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2) return pieces.findIndex(p => p!.piece.setId !== a && p!.piece.setId !== b);
    }
    return -1;
  }
  if (constraint.mode === 'set2') return pieces.findIndex(p => p!.piece.setId !== constraint.setId && (counts[p!.piece.setId] ?? 0) < 2);
  return pieces.findIndex(p => (counts[p!.piece.setId] ?? 0) < 2);
}

function getReferenceComboEvaluator(handle: FastEvaluatorHandle, constraint: OptimizerSetConstraint): SetComboEvaluator {
  const counts = constraint.mode === 'set4' ? { [constraint.setId]: 4 }
    : constraint.mode === 'set2' ? { [constraint.setId]: 2 }
      : constraint.mode === 'set22' && constraint.pairs.length > 0
        ? (constraint.pairs[0][0] === constraint.pairs[0][1] ? { [constraint.pairs[0][0]]: 4 } : { [constraint.pairs[0][0]]: 2, [constraint.pairs[0][1]]: 2 })
        : {};
  const ev = handle.prepareSetCombo(counts) ?? handle.prepareSetCombo({});
  if (!ev) throw new Error('Unable to prepare reference SetComboEvaluator for farming projection.');
  return ev;
}

function computeSensitivityProfile(
  actor: ProjectionActorSpec, ctx: ProjectionEvaluationContext, handle: FastEvaluatorHandle, refEvaluator: SetComboEvaluator,
): SensitivityProfile {
  const statCount = handle.statKeys.length;
  const statIndexMap = new Map<StatKey, number>(handle.statKeys.map((key, idx) => [key, idx]));
  const hasConstraints = hasAnyStatConstraint(actor.statConstraints);
  const baseVec = new Float64Array(statCount);

  if (actor.currentPieces.length > 0) {
    for (const p of actor.currentPieces) {
      const pVec = buildPieceVec(p, statIndexMap, statCount);
      for (let i = 0; i < statCount; i++) baseVec[i] += pVec[i];
    }
  } else {
    const hpIdx = statIndexMap.get('hp'), atkIdx = statIndexMap.get('attack');
    if (hpIdx !== undefined) baseVec[hpIdx] += ctx.artifactMain[5].hp[20];
    if (atkIdx !== undefined) baseVec[atkIdx] += ctx.artifactMain[5].attack[20];
  }

  const baseEval = refEvaluator.evaluateStats(baseVec), baseScore = baseEval.pass ? baseEval.score : 0;
  const basePanel = refEvaluator.readPanel(baseVec);
  const heuristicWeights = new Float64Array(statCount), constraintWeights = new Float64Array(statCount), probeVec = new Float64Array(statCount);
  const substatRollGains = new Map<SubstatStatKey, number>();

  const probeGain = (idx: number, delta: number): number => {
    probeVec.set(baseVec);
    probeVec[idx] += delta;
    const res = refEvaluator.evaluateStats(probeVec);
    return res.pass ? Math.max(0, res.score - baseScore) : 0;
  };

  let maxSubstatGain = 0;
  for (const stat of substatStatKeys) {
    const idx = statIndexMap.get(stat), rollStep = averageSubstatRollValue(ctx.substatTiers[stat], ctx.probability.tierWeights);
    if (idx === undefined || !(rollStep > 0)) continue;
    const gain = probeGain(idx, rollStep);
    substatRollGains.set(stat, gain);
    heuristicWeights[idx] = gain / rollStep;
    if (gain > maxSubstatGain) maxSubstatGain = gain;
    if (hasConstraints && actor.statConstraints) {
      const probePanel = refEvaluator.readPanel(probeVec);
      for (const spec of PANEL_CONSTRAINT_SPECS) {
        if (actor.statConstraints[spec.key] === undefined) continue;
        const diff = probePanel[spec.panelKey] - basePanel[spec.panelKey];
        if (Number.isFinite(diff) && diff > 0) constraintWeights[idx] += (diff / rollStep) * (spec.substats[0] === stat ? 1 : 0.5);
      }
    }
  }

  for (const stat of handle.statKeys) {
    const idx = statIndexMap.get(stat), mainVal = ctx.artifactMain[5][stat]?.[20];
    if (idx === undefined || heuristicWeights[idx] > 0 || !mainVal || !(mainVal > 0)) continue;
    const gain = probeGain(idx, mainVal);
    if (gain > 0) heuristicWeights[idx] = gain / mainVal;
  }

  const usefulSubstats = new Set<SubstatStatKey>();
  for (const stat of substatStatKeys) {
    const gain = substatRollGains.get(stat) ?? 0, rel = maxSubstatGain > 0 ? gain / maxSubstatGain : 0;
    if (gain > 0 && rel >= (FLAT_SUBSTATS.has(stat) ? 0.5 : 0.15) && (baseScore <= 0 || gain / baseScore > 1e-4)) usefulSubstats.add(stat);
  }
  if (actor.statConstraints) {
    for (const spec of PANEL_CONSTRAINT_SPECS) {
      if (actor.statConstraints[spec.key] === undefined) continue;
      usefulSubstats.add(spec.substats[0]);
      const idx = statIndexMap.get(spec.substats[0]);
      if (idx !== undefined && constraintWeights[idx] <= 0) constraintWeights[idx] = 1;
    }
  }
  if (usefulSubstats.size === 0) for (const st of ['critRate', 'critDamage', 'attackPercent'] as const) usefulSubstats.add(st);

  const topSubstats = [...substatStatKeys].sort((a, b) => (substatRollGains.get(b) ?? 0) - (substatRollGains.get(a) ?? 0));
  const usefulMainStatsBySlot: Set<StatKey>[] = [], bestMainStatBySlot: StatKey[] = [];
  for (let s = 0; s < 5; s++) {
    const weights = ctx.probability.mainStatWeights[ARTIFACT_SLOTS[s]], candidates = Object.keys(weights) as StatKey[];
    const gains = new Map<StatKey, number>();
    let maxGain = 0, bestMain = candidates[0];
    for (const m of candidates) {
      const idx = statIndexMap.get(m), val = ctx.artifactMain[5][m]?.[20] ?? 0;
      const g = idx !== undefined && val > 0 ? probeGain(idx, val) : 0;
      gains.set(m, g);
      if (g > maxGain) {
        maxGain = g;
        bestMain = m;
      }
    }
    const usefulSet = new Set<StatKey>();
    if (s < 2) for (const m of candidates) usefulSet.add(m);
    else {
      for (const m of candidates) if (maxGain > 0 && (gains.get(m) ?? 0) >= maxGain * 0.45) usefulSet.add(m);
      if (actor.statConstraints) {
        for (const spec of PANEL_CONSTRAINT_SPECS) if (actor.statConstraints[spec.key] !== undefined) {
          for (const st of spec.mainStats) if (weights[st] !== undefined) {
            usefulSet.add(st);
            const idx = statIndexMap.get(st);
            if (idx !== undefined && constraintWeights[idx] <= 0) constraintWeights[idx] = 1;
          }
        }
      }
      if (usefulSet.size === 0) for (const m of candidates) usefulSet.add(m);
    }
    usefulMainStatsBySlot.push(usefulSet);
    bestMainStatBySlot.push(bestMain);
  }
  return { statCount, statIndexMap, heuristicWeights, constraintWeights, hasConstraints, usefulSubstats, topSubstats, usefulMainStatsBySlot, bestMainStatBySlot, substatRollGains };
}

function compileDropTables(ctx: ProjectionEvaluationContext, profile: SensitivityProfile) {
  const { probability, artifactMain, substatTiers } = ctx;
  const subCount = substatStatKeys.length;
  const substatStatIndices = new Int32Array(subCount);
  const substatWeights = new Float64Array(subCount);
  const substatUseful = new Uint8Array(subCount);
  const substatTiersFlat = new Float64Array(subCount * 4);
  let totalSubW = 0;
  for (let i = 0; i < subCount; i++) {
    const stat = substatStatKeys[i];
    substatStatIndices[i] = profile.statIndexMap.get(stat) ?? -1;
    substatWeights[i] = probability.substatWeights[stat];
    totalSubW += substatWeights[i];
    substatUseful[i] = profile.usefulSubstats.has(stat) ? 1 : 0;
    substatTiersFlat.set(substatTiers[stat], i * 4);
  }
  const slotMainStats: StatKey[][] = [];
  const slotMainStatIndices: Int32Array[] = [];
  const slotMainValues: Float64Array[] = [];
  const slotMainCdf: Float64Array[] = [];
  const slotMainUseful: Uint8Array[] = [];
  const slotMainSubMask: Int32Array[] = [];
  const slotMainSubRemWeight: Float64Array[] = [];
  for (let s = 0; s < 5; s++) {
    const entries = (Object.entries(probability.mainStatWeights[ARTIFACT_SLOTS[s]]) as [StatKey, number | undefined][])
      .filter((e): e is [StatKey, number] => e[1] != null && e[1] > 0);
    const totalW = entries.reduce((acc, [, w]) => acc + w, 0);
    const n = entries.length;
    const keys: StatKey[] = new Array(n);
    const indices = new Int32Array(n);
    const values = new Float64Array(n);
    const cdf = new Float64Array(n);
    const useful = new Uint8Array(n);
    const subMask = new Int32Array(n);
    const subRemW = new Float64Array(n);
    for (let i = 0, acc = 0; i < n; i++) {
      const [st, w] = entries[i];
      keys[i] = st;
      indices[i] = profile.statIndexMap.get(st) ?? -1;
      values[i] = artifactMain[5][st][20];
      acc += w / totalW;
      cdf[i] = i === n - 1 ? 1 : acc;
      useful[i] = profile.usefulMainStatsBySlot[s].has(st) ? 1 : 0;
      const mask = maskForMainStat(st, substatStatKeys);
      subMask[i] = mask;
      const exclIdx = mask > 0 ? Math.clz32(mask) ^ 31 : -1;
      subRemW[i] = exclIdx >= 0 ? totalSubW - substatWeights[exclIdx] : totalSubW;
    }
    slotMainStats.push(keys);
    slotMainStatIndices.push(indices);
    slotMainValues.push(values);
    slotMainCdf.push(cdf);
    slotMainUseful.push(useful);
    slotMainSubMask.push(subMask);
    slotMainSubRemWeight.push(subRemW);
  }
  const tw = probability.tierWeights;
  const twSum = tw[0] + tw[1] + tw[2] + tw[3];
  return {
    slotMainStats,
    slotMainStatIndices,
    slotMainValues,
    slotMainCdf,
    slotMainUseful,
    slotMainSubMask,
    slotMainSubRemWeight,
    substatKeys: substatStatKeys,
    substatStatIndices,
    substatWeights,
    substatUseful,
    substatTiersFlat,
    tierCdf: new Float64Array([tw[0] / twSum, (tw[0] + tw[1]) / twSum, (tw[0] + tw[1] + tw[2]) / twSum, 1]),
    exp04: enhancementExpBetween(0, 4, probability),
    stepExps: [
      enhancementExpBetween(4, 8, probability),
      enhancementExpBetween(8, 12, probability),
      enhancementExpBetween(12, 16, probability),
      enhancementExpBetween(16, 20, probability),
    ] as readonly [number, number, number, number],
    exp020: enhancementExpBetween(0, 20, probability),
  };
}

function collectRelevantSetIds(
  currentPieces: readonly FastArtifactPiece[], setConstraint: OptimizerSetConstraint, channel: FarmingChannelConfig,
  initialInventory: readonly FastArtifactPiece[] | undefined, handle: FastEvaluatorHandle,
): Set<string> {
  const relevant = new Set<string>();
  if (setConstraint.mode === 'set4' || setConstraint.mode === 'set2') relevant.add(setConstraint.setId);
  else if (setConstraint.mode === 'set22') {
    for (const [a, b] of setConstraint.pairs) {
      relevant.add(a);
      relevant.add(b);
    }
  }
  if (setConstraint.mode === 'set2' || setConstraint.mode === 'any') {
    for (const id of [channel.domainSetId, channel.companionSetId, channel.strongboxSetId]) if (id && handle.availableSetIds.has(id)) relevant.add(id);
    if (setConstraint.mode === 'any') {
      for (const p of currentPieces) if (handle.availableSetIds.has(p.setId)) relevant.add(p.setId);
      for (const p of initialInventory ?? []) if (handle.availableSetIds.has(p.setId)) relevant.add(p.setId);
    }
  }
  return relevant;
}

function buildPatternTemplates(
  handle: FastEvaluatorHandle,
  constraint: OptimizerSetConstraint,
  relevantSetIds: ReadonlySet<string>,
): { buckets: [string, string, string, string, string]; evaluator: SetComboEvaluator }[] {
  const templates: { buckets: [string, string, string, string, string]; evaluator: SetComboEvaluator }[] = [];
  const pushSet4 = (s: string): void => {
    const evaluator = handle.prepareSetCombo({ [s]: 4 });
    if (!evaluator) return;
    templates.push({ buckets: [s, s, s, s, s], evaluator });
    for (let off = 0; off < 5; off++) {
      const b: [string, string, string, string, string] = [s, s, s, s, s];
      b[off] = '__off__';
      templates.push({ buckets: b, evaluator });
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
      if (a === b) {
        pushSet4(a);
        continue;
      }
      const evaluator = handle.prepareSetCombo({ [a]: 2, [b]: 2 });
      if (!evaluator) continue;
      for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
        for (let k = j + 1; k < 5; k++) {
          const t3: [string, string, string, string, string] = [b, b, b, b, b];
          t3[i] = t3[j] = t3[k] = a;
          templates.push({ buckets: t3, evaluator });
        }
        const t2: [string, string, string, string, string] = [b, b, b, b, b];
        t2[i] = t2[j] = a;
        templates.push({ buckets: t2, evaluator });
        for (let off = 0; off < 5; off++) {
          if (off === i || off === j) continue;
          const tOff: [string, string, string, string, string] = [b, b, b, b, b];
          tOff[off] = '__off__';
          tOff[i] = tOff[j] = a;
          templates.push({ buckets: tOff, evaluator });
        }
      }
    }
  } else if (constraint.mode === 'set2') {
    const s = constraint.setId;
    const ev4 = handle.prepareSetCombo({ [s]: 4 });
    if (ev4) templates.push({ buckets: [s, s, s, s, s], evaluator: ev4 });
    for (const o of [...[...relevantSetIds].filter(id => id !== s), '__off__']) {
      const evaluator = handle.prepareSetCombo(o === '__off__' ? { [s]: 2 } : { [s]: 2, [o]: 2 });
      if (!evaluator) continue;
      for (let i = 0; i < 5; i++) {
        for (let j = i + 1; j < 5; j++) {
          const t: [string, string, string, string, string] = [o, o, o, o, o];
          t[i] = t[j] = s;
          templates.push({ buckets: t, evaluator });
        }
      }
    }
  }
  return templates;
}

export function prepareActorFarmingInit(
  ctx: ProjectionEvaluationContext, project: Project, actor: ProjectionActorSpec, startMode: FarmingStartMode,
  channel: FarmingChannelConfig, initialInventory?: readonly FastArtifactPiece[], needTemplates = true,
) {
  const handle = createFastArtifactEvaluator({
    project, actorId: actor.actorId, recordIds: ctx.recordIds, candidateSets: ctx.candidateSets,
    forceCritMode: ctx.forceCritMode, panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!handle) throw new Error(`Unable to initialize FastArtifactEvaluator for actor ${actor.actorId}.`);

  const setConstraint = resolveActorSetConstraint(actor);
  const activePieces = startMode === 'scratch' ? [] : actor.currentPieces;
  const refEvaluator = getReferenceComboEvaluator(handle, setConstraint);
  const profile = computeSensitivityProfile(startMode === 'scratch' ? { ...actor, currentPieces: [] } : actor, ctx, handle, refEvaluator);
  const tables = compileDropTables(ctx, profile);
  const relevantSetIds = collectRelevantSetIds(activePieces, setConstraint, channel, initialInventory, handle);
  const templates = needTemplates ? buildPatternTemplates(handle, setConstraint, relevantSetIds) : [];

  const reusableStats = new Float64Array(profile.statCount);
  const noArtEval = handle.prepareSetCombo({})?.evaluateStats(reusableStats);
  const noArtifactDamage = noArtEval?.pass ? noArtEval.score : 0;
  const baselineBySlot: (CompactPiece | null)[] = [null, null, null, null, null];
  const baselineTotalVec = new Float64Array(profile.statCount);
  let baseDamage = noArtifactDamage;

  const toCompact = (p: FastArtifactPiece, isBaseline: boolean): CompactPiece => {
    const sIdx = slotToIndex(p.slot), vec = buildPieceVec(p, profile.statIndexMap, profile.statCount);
    return {
      piece: p, setKey: relevantSetIds.has(p.setId) ? p.setId : '__off__', slotIdx: sIdx, vec,
      heuristic: dotProduct(vec, profile.heuristicWeights),
      constraintScore: profile.hasConstraints ? dotProduct(vec, profile.constraintWeights) : 0, isBaseline,
    };
  };

  if (startMode !== 'scratch' && activePieces.length > 0) {
    for (const p of activePieces) {
      const cp = toCompact(p, true);
      baselineBySlot[cp.slotIdx] = cp;
      for (let i = 0; i < profile.statCount; i++) baselineTotalVec[i] += cp.vec[i];
    }
    const baseEvalObj = handle.prepareSetCombo(countActiveSets(activePieces));
    if (baseEvalObj) {
      const c = baseEvalObj.evaluateStats(baselineTotalVec, actor.statConstraints);
      baseDamage = c.pass ? c.score : (baseEvalObj.evaluateStats(baselineTotalVec).pass ? baseEvalObj.evaluateStats(baselineTotalVec).score : noArtifactDamage);
    }
  }

  const seedPools: Map<string, CompactPiece[]>[] = Array.from({ length: 5 }, () => new Map());
  const seedBest = { tier: 0, score: noArtifactDamage, pieces: [null, null, null, null, null] as (CompactPiece | null)[], offPieceSlot: -1 };
  if (startMode === 'current-build') {
    for (let s = 0; s < 5; s++) {
      const bp = baselineBySlot[s];
      if (bp) {
        seedPools[s].set(bp.setKey, [bp]);
        seedBest.pieces[s] = bp;
      }
    }
    if (activePieces.length > 0) {
      const ev = evaluateComboArray(seedBest.pieces, handle, actor.statConstraints, reusableStats, setConstraint);
      seedBest.tier = ev.tier;
      seedBest.score = ev.score;
      seedBest.offPieceSlot = findOffPieceSlot(seedBest.pieces, setConstraint);
    }
  } else if (startMode === 'current-inventory') {
    const combined: FastArtifactPiece[] = [...activePieces];
    const seen = new Set(combined.map(p => p.id));
    for (const p of initialInventory ?? []) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        combined.push(p);
      }
    }
    for (const p of combined) {
      const sIdx = slotToIndex(p.slot);
      const compact = baselineBySlot[sIdx]?.piece.id === p.id ? baselineBySlot[sIdx]! : toCompact(p, false);
      let bucket = seedPools[sIdx].get(compact.setKey);
      if (!bucket) {
        bucket = [];
        seedPools[sIdx].set(compact.setKey, bucket);
      }
      if (insertIntoBucket(bucket, compact, MAX_DAMAGE_KEEP, profile.hasConstraints)) {
        tryUpdateBestFromNewPiece(seedPools, compact, templates, handle, setConstraint, actor.statConstraints, seedBest, reusableStats, profile.hasConstraints);
      }
    }
  }
  return {
    spec: actor,
    setConstraint,
    handle,
    refEvaluator,
    profile,
    tables,
    relevantSetIds,
    templates,
    baselineBySlot,
    baselineTotalVec,
    baseDamage,
    seedPools,
    seedBest,
    targetSets: resolveActorTargetSets(setConstraint, channel.domainSetId),
  };
}

export function buildCheckpoints(maxRuns: number, explicit?: readonly number[]): number[] {
  const clamped = Math.max(0, Math.floor(maxRuns));
  if (explicit && explicit.length > 0) {
    const set = new Set<number>();
    for (const v of explicit) if (Number.isFinite(v)) set.add(Math.max(0, Math.min(clamped, Math.floor(v))));
    if (set.size > 0) return [...set].sort((a, b) => a - b);
  }
  if (clamped === 0) return [0];
  if (clamped <= 10) return Array.from({ length: clamped + 1 }, (_, i) => i);
  const set = new Set<number>([0, clamped]);
  for (const frac of [0, 0.03, 0.07, 0.12, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9, 1]) set.add(Math.round(frac * clamped));
  return [...set].sort((a, b) => a - b);
}

function findBucketReplaceIndex(bucket: readonly CompactPiece[] | undefined, heuristic: number, constraintScore: number, maxDamageKeep: number, hasConstraints: boolean): number {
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
  if (idx >= bucket.length) bucket.push(candidate); else bucket[idx] = candidate;
  if (bucket.length > 1) bucket.sort((a, b) => b.heuristic - a.heuristic);
  return true;
}

export function evaluateComboArray(
  pieces: readonly (CompactPiece | null)[], handle: FastEvaluatorHandle, statConstraints: OptimizerStatConstraints | undefined, reusableStats: Float64Array, constraint: OptimizerSetConstraint,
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
  const setMatch = nonNull.length === 5 && matchesSetConstraint(nonNull, constraint);
  const con = ev.evaluateStats(reusableStats, statConstraints);
  if (con.pass) return { tier: setMatch ? 2 : 0, score: con.score };
  const unc = ev.evaluateStats(reusableStats);
  return { tier: setMatch ? 1 : 0, score: unc.pass ? unc.score : 0 };
}

const EMPTY_COMPACT_LIST: readonly CompactPiece[] = [];
const SCRATCH_CHOSEN: (CompactPiece | null)[] = [null, null, null, null, null];
const SCRATCH_LISTS: (readonly CompactPiece[])[] = [EMPTY_COMPACT_LIST, EMPTY_COMPACT_LIST, EMPTY_COMPACT_LIST, EMPTY_COMPACT_LIST, EMPTY_COMPACT_LIST];

function acceptCandidateBest(
  tier: number,
  score: number,
  chosen: readonly (CompactPiece | null)[],
  currentBest: { tier: number; score: number; pieces: (CompactPiece | null)[]; offPieceSlot: number },
  constraint: OptimizerSetConstraint,
): void {
  if (tier > currentBest.tier || (tier === currentBest.tier && score > currentBest.score + 1e-12)) {
    currentBest.tier = tier;
    currentBest.score = score;
    for (let s = 0; s < 5; s++) currentBest.pieces[s] = chosen[s];
    currentBest.offPieceSlot = findOffPieceSlot(currentBest.pieces, constraint);
  }
}

function evalTemplateChosen(
  chosen: readonly (CompactPiece | null)[],
  tpl: { buckets: [string, string, string, string, string]; evaluator: SetComboEvaluator },
  statConstraints: OptimizerStatConstraints | undefined,
  reusableStats: Float64Array,
): { tier: number; score: number } {
  const statCount = reusableStats.length;
  reusableStats.fill(0);
  for (let s = 0; s < 5; s++) {
    const v = chosen[s]!.vec;
    for (let i = 0; i < statCount; i++) reusableStats[i] += v[i];
  }
  const passRes = tpl.evaluator.evaluateStats(reusableStats, statConstraints);
  if (passRes.pass) return { tier: 2, score: passRes.score };
  if (!statConstraints) return { tier: 0, score: 0 };
  const rawRes = tpl.evaluator.evaluateStats(reusableStats);
  return rawRes.pass ? { tier: 1, score: rawRes.score } : { tier: 0, score: 0 };
}

export function tryUpdateBestFromNewPiece(
  pools: Map<string, CompactPiece[]>[],
  newPiece: CompactPiece,
  templates: readonly { buckets: [string, string, string, string, string]; evaluator: SetComboEvaluator }[],
  handle: FastEvaluatorHandle,
  constraint: OptimizerSetConstraint,
  statConstraints: OptimizerStatConstraints | undefined,
  currentBest: { tier: number; score: number; pieces: (CompactPiece | null)[]; offPieceSlot: number },
  reusableStats: Float64Array,
  hasConstraints: boolean,
): void {
  const targetSlot = newPiece.slotIdx;
  if (templates.length > 0 && constraint.mode !== 'any') {
    let curBestH = 0;
    const canPruneByH = !hasConstraints && constraint.mode === 'set4' && currentBest.tier === 2;
    if (canPruneByH) for (let s = 0; s < 5; s++) curBestH += currentBest.pieces[s]?.heuristic ?? 0;
    const hFloor = curBestH * 0.975;
    const scored: { tpl: (typeof templates)[number]; upper: number }[] = [];
    for (let ti = 0; ti < templates.length; ti++) {
      const tpl = templates[ti];
      if (tpl.buckets[targetSlot] !== newPiece.setKey) continue;
      let upper = newPiece.heuristic;
      let feasible = true;
      for (let s = 0; s < 5; s++) if (s !== targetSlot) {
        const list = pools[s].get(tpl.buckets[s]);
        if (!list || list.length === 0) {
          feasible = false;
          break;
        }
        upper += list[0].heuristic;
      }
      if (feasible && (!canPruneByH || upper >= hFloor)) scored.push({ tpl, upper });
    }
    if (scored.length === 0 && currentBest.tier >= 1) return;
    if (scored.length > 1) scored.sort((a, b) => b.upper - a.upper);
    const bestUpper = scored[0]?.upper ?? 0;
    const maxT = Math.min(scored.length, hasConstraints ? 8 : 2);
    for (let t = 0; t < maxT; t++) {
      if (!hasConstraints && t > 0 && scored[t].upper < bestUpper * 0.99) break;
      const tpl = scored[t].tpl;
      SCRATCH_CHOSEN[targetSlot] = newPiece;
      SCRATCH_LISTS[targetSlot] = EMPTY_COMPACT_LIST;
      for (let s = 0; s < 5; s++) {
        if (s === targetSlot) continue;
        const list = pools[s].get(tpl.buckets[s])!;
        SCRATCH_LISTS[s] = list;
        SCRATCH_CHOSEN[s] = list[0];
      }
      let bestLocal = evalTemplateChosen(SCRATCH_CHOSEN, tpl, statConstraints, reusableStats);
      acceptCandidateBest(bestLocal.tier, bestLocal.score, SCRATCH_CHOSEN, currentBest, constraint);
      if ((t === 0 || hasConstraints) && (hasConstraints || currentBest.tier < 2 || bestLocal.score >= currentBest.score * 0.995)) {
        for (let s = 0; s < 5; s++) {
          const list = SCRATCH_LISTS[s];
          if (s === targetSlot || list.length <= 1 || (!hasConstraints && list[1].heuristic < list[0].heuristic * 0.96)) continue;
          let bestChoice = SCRATCH_CHOSEN[s];
          for (let k = 1; k < list.length; k++) {
            SCRATCH_CHOSEN[s] = list[k];
            const candRes = evalTemplateChosen(SCRATCH_CHOSEN, tpl, statConstraints, reusableStats);
            acceptCandidateBest(candRes.tier, candRes.score, SCRATCH_CHOSEN, currentBest, constraint);
            if (candRes.tier > bestLocal.tier || (candRes.tier === bestLocal.tier && candRes.score > bestLocal.score + 1e-12)) {
              bestLocal = candRes;
              bestChoice = list[k];
            }
          }
          SCRATCH_CHOSEN[s] = bestChoice;
        }
      }
    }
    if (currentBest.tier >= 1) return;
  }

  if (constraint.mode === 'any') {
    SCRATCH_CHOSEN[targetSlot] = newPiece;
    SCRATCH_LISTS[targetSlot] = [newPiece];
    for (let s = 0; s < 5; s++) if (s !== targetSlot) {
      const merged: CompactPiece[] = [];
      for (const list of pools[s].values()) merged.push(...list);
      merged.sort((a, b) => b.heuristic - a.heuristic);
      const top = merged.slice(0, 4);
      SCRATCH_LISTS[s] = top;
      SCRATCH_CHOSEN[s] = top[0] ?? null;
    }
    let bestLocal = evaluateComboArray(SCRATCH_CHOSEN, handle, statConstraints, reusableStats, constraint);
    acceptCandidateBest(bestLocal.tier, bestLocal.score, SCRATCH_CHOSEN, currentBest, constraint);
    for (let s = 0; s < 5; s++) {
      const list = SCRATCH_LISTS[s];
      if (s === targetSlot || list.length <= 1) continue;
      let bestChoice = SCRATCH_CHOSEN[s];
      for (let k = 1; k < list.length; k++) {
        SCRATCH_CHOSEN[s] = list[k];
        const candRes = evaluateComboArray(SCRATCH_CHOSEN, handle, statConstraints, reusableStats, constraint);
        acceptCandidateBest(candRes.tier, candRes.score, SCRATCH_CHOSEN, currentBest, constraint);
        if (candRes.tier > bestLocal.tier || (candRes.tier === bestLocal.tier && candRes.score > bestLocal.score + 1e-12)) {
          bestLocal = candRes;
          bestChoice = list[k];
        }
      }
      SCRATCH_CHOSEN[s] = bestChoice;
    }
    return;
  }

  if (currentBest.tier === 0) {
    for (let s = 0; s < 5; s++) SCRATCH_CHOSEN[s] = s === targetSlot ? newPiece : currentBest.pieces[s];
    const res = evaluateComboArray(SCRATCH_CHOSEN, handle, statConstraints, reusableStats, constraint);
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

function sampleSubstatFast(tables: ReturnType<typeof compileDropTables>, usedMask: number, rng: SeededRng, knownTotal?: number): number {
  const weights = tables.substatWeights;
  let total = knownTotal ?? 0;
  if (knownTotal === undefined) for (let i = 0; i < 10; i++) if ((usedMask & (1 << i)) === 0) total += weights[i];
  let target = rng.nextFloat() * total;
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

const sampleTierRollValue = (tables: ReturnType<typeof compileDropTables>, subIdx: number, rng: SeededRng): number =>
  tables.substatTiersFlat[subIdx * 4 + sampleCdfIndex(tables.tierCdf, rng.nextFloat())];

function computeScalarScores(
  mainStatIdx: number, mainValue: number, subIdxs: Int32Array, subVals: Float64Array, tables: ReturnType<typeof compileDropTables>, profile: SensitivityProfile,
): { heuristic: number; constraintScore: number } {
  const hw = profile.heuristicWeights;
  let heuristic = mainStatIdx >= 0 ? hw[mainStatIdx] * mainValue : 0;
  let constraintScore = 0;
  for (let i = 0; i < 4; i++) {
    const m = tables.substatStatIndices[subIdxs[i]];
    if (m >= 0) heuristic += hw[m] * subVals[i];
  }
  if (profile.hasConstraints) {
    const cw = profile.constraintWeights;
    if (mainStatIdx >= 0) constraintScore += cw[mainStatIdx] * mainValue;
    for (let i = 0; i < 4; i++) {
      const m = tables.substatStatIndices[subIdxs[i]];
      if (m >= 0) constraintScore += cw[m] * subVals[i];
    }
  }
  return { heuristic, constraintScore };
}

function materializeCompactPiece(
  id: string, setId: string, setKey: string, slotIdx: number, mainStat: StatKey, mainValue: number, heuristic: number, constraintScore: number,
  shared: { tables: ReturnType<typeof compileDropTables>; profile: SensitivityProfile; subIdxs: Int32Array; subVals: Float64Array },
): CompactPiece {
  const { tables, profile, subIdxs, subVals } = shared;
  const vec = new Float64Array(profile.statCount), mainIdx = profile.statIndexMap.get(mainStat);
  if (mainIdx !== undefined) vec[mainIdx] += mainValue;
  const substats: { stat: StatKey; value: number }[] = new Array(4);
  for (let i = 0; i < 4; i++) {
    const sIdx = subIdxs[i], val = subVals[i];
    substats[i] = { stat: tables.substatKeys[sIdx], value: val };
    const mapped = tables.substatStatIndices[sIdx];
    if (mapped >= 0) vec[mapped] += val;
  }
  return { piece: { id, setId, slot: ARTIFACT_SLOTS[slotIdx], mainStat, mainValue, substats }, setKey, slotIdx, vec, heuristic, constraintScore, isBaseline: false };
}

/** Shared piece-leveling pipeline for single-actor and team Monte Carlo trajectories. */
export function levelDroppedPieceForSlot(
  nextId: () => string, setId: string, fourLineProb: number, slotIdx: number, mainIdx: number,
  shared: {
    tables: ReturnType<typeof compileDropTables>; profile: SensitivityProfile; relevantSetIds: ReadonlySet<string>;
    strategy: EnhanceStrategyConfig; cpMin: readonly [number, number, number, number]; domainSetId: string;
    fiveStarBaseFodderExp: number; fodderRecycleRatio: number; moraPerExp: number; canStrongbox: boolean;
    rng: SeededRng; subIdxs: Int32Array; subVals: Float64Array;
  },
  ledger: { fodderExpGained: number; expSpent: number; moraSpent: number; strongboxBuffer: number },
  pools: Map<string, CompactPiece[]>[], bestFarmedHeuristic: number[],
): CompactPiece | null {
  const { tables, profile, strategy, cpMin, rng, subIdxs, subVals } = shared;
  if (tables.slotMainUseful[slotIdx][mainIdx] === 0) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1; else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }
  const isFourLine = rng.nextFloat() < fourLineProb, subWeights = tables.substatWeights;
  let usedMask = tables.slotMainSubMask[slotIdx][mainIdx], remWeight = tables.slotMainSubRemWeight[slotIdx][mainIdx], usefulRolls = 0;
  const initLines = isFourLine ? 4 : 3;
  for (let i = 0; i < initLines; i++) {
    const picked = sampleSubstatFast(tables, usedMask, rng, remWeight);
    usedMask |= 1 << picked;
    remWeight -= subWeights[picked];
    subIdxs[i] = picked;
    subVals[i] = sampleTierRollValue(tables, picked, rng);
    usefulRolls += tables.substatUseful[picked];
  }
  const needMinInit = strategy.minUsefulInitialSubstats;
  const shouldGamble = !isFourLine && strategy.gambleThreeLineToPlus4 && usefulRolls === needMinInit - 1;
  if (usefulRolls < needMinInit && !shouldGamble) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1; else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }

  let investedExp = tables.exp04;
  ledger.expSpent += tables.exp04;
  ledger.moraSpent += tables.exp04 * shared.moraPerExp;
  if (!isFourLine) {
    const fourth = sampleSubstatFast(tables, usedMask, rng, remWeight);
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
  if (findBucketReplaceIndex(pools[slotIdx].get(setKey), heuristic, constraintScore, MAX_DAMAGE_KEEP, profile.hasConstraints) < 0) {
    ledger.fodderExpGained += shared.fiveStarBaseFodderExp + tables.exp020 * shared.fodderRecycleRatio;
    return null;
  }
  return materializeCompactPiece(nextId(), setId, setKey, slotIdx, tables.slotMainStats[slotIdx][mainIdx], mainValue, heuristic, constraintScore, shared);
}

export function chooseWeakestSlotWithGap(
  pieces: readonly (CompactPiece | null)[], profile: SensitivityProfile, allowedSlots?: readonly number[],
): { slotIdx: number; gap: number } {
  const refSub = (profile.substatRollGains.get(profile.topSubstats[0]) ?? 0) * 2.5 + (profile.substatRollGains.get(profile.topSubstats[1]) ?? 0) * 2.5;
  const slots = allowedSlots ?? [0, 1, 2, 3, 4];
  let bestSlot = slots[0], maxGap = -Infinity;
  for (const s of slots) {
    const p = pieces[s], mainIdx = p ? profile.statIndexMap.get(p.piece.mainStat) : undefined;
    const gap = p ? refSub - (p.heuristic - (mainIdx !== undefined ? p.piece.mainValue * profile.heuristicWeights[mainIdx] : 0)) : refSub;
    if (gap > maxGap) {
      maxGap = gap;
      bestSlot = s;
    }
  }
  return { slotIdx: bestSlot, gap: maxGap };
}

export function craftElixirPieceForSlot(
  pieceId: string, slotIdx: number, craftSetId: string, schedule: NonNullable<FarmingChannelConfig['elixirSchedule']>,
  fourLineProb: number, guaranteedRolls: number,
  shared: Parameters<typeof levelDroppedPieceForSlot>[5],
  ledger: Parameters<typeof levelDroppedPieceForSlot>[6],
  bestFarmedHeuristic: number[],
): CompactPiece {
  const { tables, profile, rng, subIdxs, subVals } = shared;
  const mainStat = schedule.mainStat ?? profile.bestMainStatBySlot[slotIdx];
  const mainPos = Math.max(0, tables.slotMainStats[slotIdx].indexOf(mainStat));
  const mainValue = tables.slotMainValues[slotIdx][mainPos];
  const selected: SubstatStatKey[] = [];
  for (const st of [...(schedule.selectedSubstats ?? []), ...profile.topSubstats]) {
    if (selected.length >= 2) break;
    if (st !== mainStat && !selected.includes(st)) selected.push(st);
  }
  let usedMask = maskForMainStat(mainStat, tables.substatKeys);
  for (let i = 0; i < 2; i++) {
    const idx = tables.substatKeys.indexOf(selected[i]);
    usedMask |= 1 << idx;
    subIdxs[i] = idx;
    subVals[i] = sampleTierRollValue(tables, idx, rng);
  }
  const isFour = rng.nextFloat() < fourLineProb;
  for (let i = 2; i < (isFour ? 4 : 3); i++) {
    const p = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << p;
    subIdxs[i] = p;
    subVals[i] = sampleTierRollValue(tables, p, rng);
  }
  if (!isFour) {
    const f = sampleSubstatFast(tables, usedMask, rng);
    subIdxs[3] = f;
    subVals[3] = sampleTierRollValue(tables, f, rng);
  }
  const totalUp = isFour ? 5 : 4;
  for (let step = 0, hits = 0; step < totalUp; step++) {
    const needed = Math.max(0, guaranteedRolls - hits);
    const upIdx = needed > 0 && (totalUp - step) <= needed ? rng.nextInt(2) : rng.nextInt(4);
    if (upIdx < 2) hits += 1;
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng);
  }
  ledger.expSpent += tables.exp020;
  ledger.moraSpent += tables.exp020 * shared.moraPerExp;
  const { heuristic, constraintScore } = computeScalarScores(tables.slotMainStatIndices[slotIdx][mainPos], mainValue, subIdxs, subVals, tables, profile);
  if (heuristic > bestFarmedHeuristic[slotIdx]) bestFarmedHeuristic[slotIdx] = heuristic;
  const setKey = shared.relevantSetIds.has(craftSetId) ? craftSetId : '__off__';
  return materializeCompactPiece(pieceId, craftSetId, setKey, slotIdx, mainStat, mainValue, heuristic, constraintScore, shared);
}

export function averageOffPieceRates(rates: readonly Readonly<Record<ArtifactSlot, number>>[]): Record<ArtifactSlot, number> {
  const out = makeEmptySlotRecord(), n = Math.max(1, rates.length);
  for (const rate of rates) for (const slot of ARTIFACT_SLOTS) out[slot] += rate[slot] / n;
  return out;
}
