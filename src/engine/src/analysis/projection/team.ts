import type { ArtifactSetDefinition, Build, Project, SubstatStatKey } from '@leyline/schema';
import {
  createFastArtifactEvaluator, createFastTeamArtifactEvaluator, type FastArtifactPiece,
  type FastEvaluatorHandle, type FastTeamEvaluatorHandle, type TeamComboEvaluator,
} from '../fast-evaluator';
import type { OptimizerSetConstraint } from '../optimizer';
import { simulateFarmingEvolution } from './farming';
import {
  ARTIFACT_SLOTS, buildCheckpoints, buildPatternTemplates, buildPieceVec, collectRelevantSetIds,
  compileDropTables, computeScalarScores, computeSensitivityProfile, countActiveSets, dotProduct,
  evaluateComboArray, findBucketReplaceIndex, getReferenceComboEvaluator, insertIntoBucket,
  maskForMainStat, materializeCompactPiece, sampleCdfIndex, sampleSubstatFast, sampleTierRollValue,
  slotToIndex, tryUpdateBestFromNewPiece, type CompactPiece, type CompiledDropTables,
  type DropSimShared, type SensitivityProfile, type SetPatternTemplate, type TrajectoryBest, type TrialLedger,
} from './farming-projection';
import { buildHistogram, buildWeightedHistogram, createSeededRng, summarizeQuantiles, summarizeWeightedQuantiles } from './probability';
import { analyzeSanctifyingElixir, rankDustInventory } from './reroll';
import type {
  ArtifactSlot, FarmingChannelConfig, FarmingCheckpointPoint, FarmingSolverMode, ProjectionProgress, SeededRng,
  SlotWeaknessDiagnosis, TeamActorEvolutionBreakdown, TeamActorRoiContribution, TeamDustRankEntry, TeamDustRankRequest,
  TeamDustRankResult, TeamElixirAnalysisRequest, TeamElixirAnalysisResult, TeamElixirOptionResult,
  TeamFarmingEvolutionRequest, TeamFarmingEvolutionResult, TeamFarmingRoiCompareEntry, TeamFarmingRoiCompareRequest,
  TeamFarmingRoiCompareResult, TeamProjectionActorSpec, TeamProjectionContext, WeightedValue,
} from './types';

const DEFAULT_MC_TRIALS = 400;
const DEFAULT_TOP_N = 20;
const MAX_DAMAGE_KEEP = 2;
const CONV_MAX_STATES = 256;
const CONV_COMPRESSED_BINS = 180;

interface ActorTeamSimState {
  spec: TeamProjectionActorSpec;
  handle: FastEvaluatorHandle;
  profile: SensitivityProfile;
  tables: CompiledDropTables;
  relevantSetIds: Set<string>;
  templates: SetPatternTemplate[];
  baselineBySlot: (CompactPiece | null)[];
  seedPools: Map<string, CompactPiece[]>[];
  seedBest: TrajectoryBest;
  targetSets: Set<string>;
}

const makeEmptySlotRecord = (): Record<ArtifactSlot, number> => ({ flower: 0, plume: 0, sands: 0, goblet: 0, circlet: 0 });

function toBuildArtifacts(pieces: readonly FastArtifactPiece[]): Build['artifacts'] {
  return pieces.map(piece => ({
    id: piece.id, slot: piece.slot, setId: piece.setId, rarity: 5, level: 20, mainStat: piece.mainStat,
    substats: piece.substats.map(sub => ({ stat: sub.stat, value: sub.value })), inventory: null, sourceRefs: [],
  }));
}

function syncProjectWithActors(
  project: Project,
  actors: readonly TeamProjectionActorSpec[],
  candidateSets: readonly ArtifactSetDefinition[],
  useEmptyArtifacts = false,
): Project {
  const actorMap = new Map(actors.map(a => [a.actorId, a]));
  const setById = new Map<string, ArtifactSetDefinition>(candidateSets.map(s => [s.id, s]));
  const nextActors = project.candidate.actors.map(actor => {
    const spec = actorMap.get(actor.id);
    if (!spec || !actor.build) return actor;
    const pieces = useEmptyArtifacts ? [] : spec.currentPieces;
    const localSetMap = new Map<string, ArtifactSetDefinition>(setById);
    for (const set of actor.build.sets) localSetMap.set(set.id, set);
    const neededIds = new Set<string>();
    for (const p of pieces) if (p.setId && p.setId !== 'none' && p.setId !== '__off__') neededIds.add(p.setId);
    const resolvedSets: ArtifactSetDefinition[] = [];
    for (const setId of neededIds) { const def = localSetMap.get(setId); if (def) resolvedSets.push(def); }
    return {
      ...actor,
      build: { ...actor.build, artifacts: toBuildArtifacts(pieces), sets: resolvedSets, theoreticalSetSlots: undefined },
    };
  });
  return { ...project, candidate: { ...project.candidate, actors: nextActors } };
}

function evaluateTeamBaseline(ctx: TeamProjectionContext, fromScratch = false): {
  teamHandle: FastTeamEvaluatorHandle; baseDamage: number; noArtifactDamage: number;
} {
  if (ctx.actors.length === 0) throw new Error('Team projection requires at least one actor.');
  const teamHandle = createFastTeamArtifactEvaluator({
    project: ctx.project, actorIds: ctx.actors.map(a => a.actorId), recordIds: ctx.recordIds,
    candidateSets: ctx.candidateSets, forceCritMode: ctx.forceCritMode, panelConstraintMode: ctx.panelConstraintMode,
  });
  if (!teamHandle) throw new Error('Unable to initialize FastTeamArtifactEvaluator for team projection.');

  const emptyEval = teamHandle.prepareTeamSetCombos(Object.fromEntries(ctx.actors.map(a => [a.actorId, {}])));
  const emptyRes = emptyEval?.evaluateTeamPieces(ctx.actors.map(() => []));
  const noArtifactDamage = emptyRes?.pass ? emptyRes.score : 0;
  if (fromScratch) return { teamHandle, baseDamage: noArtifactDamage, noArtifactDamage };

  const setCountsByActor: Record<string, Record<string, number>> = {};
  for (const actor of ctx.actors) setCountsByActor[actor.actorId] = countActiveSets(actor.currentPieces);
  const baseEval = teamHandle.prepareTeamSetCombos(setCountsByActor) ?? emptyEval;
  if (!baseEval) throw new Error('Unable to prepare team baseline evaluator.');

  const piecesByActor = ctx.actors.map(a => a.currentPieces);
  const constrained = baseEval.evaluateTeamPieces(piecesByActor, ctx.actors.map(a => a.statConstraints));
  if (constrained.pass) return { teamHandle, baseDamage: constrained.score, noArtifactDamage };
  const unconstrained = baseEval.evaluateTeamPieces(piecesByActor);
  return { teamHandle, baseDamage: unconstrained.pass ? unconstrained.score : noArtifactDamage, noArtifactDamage };
}

function resolveActorTargetSets(constraint: OptimizerSetConstraint, domainSetId: string): Set<string> {
  const targets = new Set<string>();
  if (constraint.mode === 'set4' || constraint.mode === 'set2') targets.add(constraint.setId);
  else if (constraint.mode === 'set22') for (const [a, b] of constraint.pairs) { targets.add(a); targets.add(b); }
  else targets.add(domainSetId);
  return targets;
}

function computeSetSharersCount(actors: readonly TeamProjectionActorSpec[], domainSetId: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const actor of actors) for (const setId of resolveActorTargetSets(actor.setConstraint, domainSetId)) counts.set(setId, (counts.get(setId) ?? 0) + 1);
  return counts;
}

function pickWeakestSlot(slotDiagnosis: readonly SlotWeaknessDiagnosis[]): ArtifactSlot | null {
  let bestSlot: ArtifactSlot | null = null, bestScore = 0;
  for (const item of slotDiagnosis) if (item.weaknessShare > bestScore) { bestScore = item.weaknessShare; bestSlot = item.slot; }
  if (bestSlot) return bestSlot;
  for (const item of slotDiagnosis) if (item.replaceProbabilityAtEnd > bestScore) { bestScore = item.replaceProbabilityAtEnd; bestSlot = item.slot; }
  return bestSlot;
}

function buildEffectiveActorChannel(
  actor: TeamProjectionActorSpec, channel: FarmingChannelConfig, sharersCount: ReadonlyMap<string, number>,
  defaultTargetProb: number, includeElixir: boolean,
): { effectiveChannel: FarmingChannelConfig; strongboxShare: number } {
  const pDomain = channel.targetSetProbability ?? defaultTargetProb;
  const targets = resolveActorTargetSets(actor.setConstraint, channel.domainSetId);
  const domSharers = Math.max(1, sharersCount.get(channel.domainSetId) ?? 1);
  const compSet = channel.companionSetId;
  const compSharers = compSet ? Math.max(1, sharersCount.get(compSet) ?? 1) : 1;
  const wantsDom = targets.has(channel.domainSetId), wantsComp = Boolean(compSet && targets.has(compSet));
  const effDomProb = wantsDom ? pDomain / domSharers : 0, effCompProb = wantsComp ? (1 - pDomain) / compSharers : 0;

  let domainSetId = channel.domainSetId, companionSetId = compSet, targetSetProbability = effDomProb;
  if (wantsDom && !wantsComp) companionSetId = '__unclaimed__';
  else if (!wantsDom && wantsComp && compSet) { domainSetId = compSet; companionSetId = '__unclaimed__'; targetSetProbability = effCompProb; }
  else if (wantsDom && wantsComp) {
    const sum = effDomProb + effCompProb;
    targetSetProbability = sum > 0 ? Math.min(1, Math.max(0, effDomProb / sum)) : 0.5;
  }

  const wantsStrongbox = Boolean(channel.strongboxSetId && targets.has(channel.strongboxSetId));
  const sbSharers = channel.strongboxSetId ? Math.max(1, sharersCount.get(channel.strongboxSetId) ?? 1) : 1;
  return {
    effectiveChannel: {
      ...channel, domainSetId, companionSetId, targetSetProbability,
      strongboxSetId: wantsStrongbox ? channel.strongboxSetId : undefined,
      elixirSchedule: includeElixir ? channel.elixirSchedule : undefined,
    },
    strongboxShare: wantsStrongbox ? sbSharers : 0,
  };
}

function reconstructCheckpointGainPmf(point: FarmingCheckpointPoint, actorBaseDamage: number): WeightedValue[] {
  const zeroProb = Math.min(1, Math.max(0, point.zeroGainProbability)), posProb = 1 - zeroProb;
  const expectedGain = Math.max(0, point.expectedGain);
  if (posProb <= 1e-12 || expectedGain <= 1e-12) return [{ value: 0, probability: 1 }];

  const d = point.damage;
  const knots: readonly [number, number][] = [
    [0, Math.max(0, d.min - actorBaseDamage)], [0.1, Math.max(0, d.p10 - actorBaseDamage)],
    [0.25, Math.max(0, d.p25 - actorBaseDamage)], [0.5, Math.max(0, d.p50 - actorBaseDamage)],
    [0.75, Math.max(0, d.p75 - actorBaseDamage)], [0.9, Math.max(0, d.p90 - actorBaseDamage)], [1, Math.max(0, d.max - actorBaseDamage)],
  ];
  const interp = (q: number): number => {
    if (q <= knots[0][0]) return knots[0][1];
    for (let i = 1; i < knots.length; i++) {
      if (q <= knots[i][0]) {
        const [q0, v0] = knots[i - 1], [q1, v1] = knots[i];
        return q1 - q0 > 1e-12 ? v0 + ((q - q0) / (q1 - q0)) * (v1 - v0) : v1;
      }
    }
    return knots[knots.length - 1][1];
  };

  const result: WeightedValue[] = [];
  const buckets = zeroProb > 1e-12 ? 11 : 12;
  if (zeroProb > 1e-12) result.push({ value: 0, probability: zeroProb });
  const bucketProb = posProb / buckets, posVals: number[] = [];
  let rawPosSum = 0;
  for (let k = 0; k < buckets; k++) {
    const v = Math.max(0, interp(zeroProb + ((k + 0.5) / buckets) * posProb));
    posVals.push(v); rawPosSum += v * bucketProb;
  }
  if (rawPosSum <= 1e-12) { result.push({ value: expectedGain / posProb, probability: posProb }); return result; }
  const scale = expectedGain / rawPosSum;
  for (let k = 0; k < buckets; k++) result.push({ value: posVals[k] * scale, probability: bucketProb });
  return result;
}

function compressGainPmf(dist: readonly WeightedValue[], maxBins: number): WeightedValue[] {
  if (dist.length <= maxBins) return [...dist];
  let zeroProb = 0;
  const positive: WeightedValue[] = [];
  for (const item of dist) { if (item.value <= 1e-12) zeroProb += item.probability; else positive.push(item); }
  if (positive.length === 0) return [{ value: 0, probability: 1 }];

  let minPos = Infinity, maxPos = -Infinity;
  for (const item of positive) { if (item.value < minPos) minPos = item.value; if (item.value > maxPos) maxPos = item.value; }
  if (maxPos - minPos <= 1e-12) return [...(zeroProb > 1e-12 ? [{ value: 0, probability: zeroProb }] : []), { value: minPos, probability: 1 - zeroProb }];

  const bins = Math.max(10, zeroProb > 1e-12 ? maxBins - 1 : maxBins), width = (maxPos - minPos) / bins;
  const bucketProb = new Float64Array(bins), bucketSum = new Float64Array(bins);
  for (const item of positive) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((item.value - minPos) / width)));
    bucketProb[idx] += item.probability; bucketSum[idx] += item.value * item.probability;
  }
  const out: WeightedValue[] = zeroProb > 1e-12 ? [{ value: 0, probability: zeroProb }] : [];
  for (let i = 0; i < bins; i++) if (bucketProb[i] > 1e-15) out.push({ value: bucketSum[i] / bucketProb[i], probability: bucketProb[i] });
  return out;
}

function convolveActorGainPmfs(pmfs: readonly (readonly WeightedValue[])[]): WeightedValue[] {
  if (pmfs.length === 0) return [{ value: 0, probability: 1 }];
  let acc: WeightedValue[] = [...pmfs[0]];
  for (let a = 1; a < pmfs.length; a++) {
    const cur = pmfs[a], merged = new Map<number, { valueSum: number; prob: number }>();
    for (let i = 0; i < acc.length; i++) {
      const pi = acc[i].probability;
      if (!(pi > 1e-15)) continue;
      for (let j = 0; j < cur.length; j++) {
        const prob = pi * cur[j].probability;
        if (!(prob > 1e-15)) continue;
        const val = acc[i].value + cur[j].value, key = val <= 1e-12 ? 0 : Math.round(val * 1e6);
        const existing = merged.get(key);
        if (existing) { existing.valueSum += val * prob; existing.prob += prob; } else merged.set(key, { valueSum: val * prob, prob });
      }
    }
    const next = [...merged.values()].map(e => ({ value: e.valueSum / e.prob, probability: e.prob })).sort((x, y) => x.value - y.value);
    acc = next.length > CONV_MAX_STATES ? compressGainPmf(next, CONV_COMPRESSED_BINS) : next;
  }
  return acc.length > 0 ? acc : [{ value: 0, probability: 1 }];
}

function runTeamAnalyticEvolution(
  request: TeamFarmingEvolutionRequest,
): { result: TeamFarmingEvolutionResult; finalGainValues: WeightedValue[] } {
  const tStart = performance.now();
  const maxRuns = Math.max(0, Math.floor(request.maxRuns));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const checkpoints = buildCheckpoints(maxRuns, request.checkpoints);
  const { baseDamage } = evaluateTeamBaseline(request, request.startMode === 'scratch');

  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets, request.startMode === 'scratch');
  const sharersCount = computeSetSharersCount(request.actors, request.channel.domainSetId);
  const equippedByActor = new Map(request.actors.map(a => [a.actorId, new Set(a.currentPieces.map(p => p.id))]));

  const runSingleActor = (actorIdx: number, includeElixir: boolean) => {
    const actor = request.actors[actorIdx];
    const { effectiveChannel, strongboxShare } = buildEffectiveActorChannel(
      actor, request.channel, sharersCount, request.probability.domainDrop.targetSetProbability, includeElixir,
    );
    const effectiveProbability = strongboxShare > 1
      ? { ...request.probability, strongbox: { ...request.probability.strongbox, inputCount: request.probability.strongbox.inputCount * strongboxShare } }
      : request.probability;
    const otherEquipped = new Set<string>();
    for (const [id, set] of equippedByActor.entries()) if (id !== actor.actorId) for (const pid of set) otherEquipped.add(pid);

    return simulateFarmingEvolution({
      project: syncedProject, actorId: actor.actorId, recordIds: request.recordIds, candidateSets: request.candidateSets,
      artifactMain: request.artifactMain, probability: effectiveProbability, substatTiers: request.substatTiers,
      forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode, statConstraints: actor.statConstraints,
      startMode: request.startMode, solver: 'analytic', currentPieces: request.startMode === 'scratch' ? [] : actor.currentPieces,
      initialInventory: request.initialInventory?.filter(p => !otherEquipped.has(p.id)), setConstraint: actor.setConstraint,
      channel: effectiveChannel, maxRuns, checkpoints, resinPerDay,
    });
  };

  const actorResults = request.actors.map((_, idx) => runSingleActor(idx, false));
  if (request.channel.elixirSchedule && request.channel.elixirSchedule.everyRuns > 0 && request.actors.length > 0) {
    let bestIdx = 0, bestMetric = -Infinity;
    for (let a = 0; a < actorResults.length; a++) {
      const diagSum = actorResults[a].slotDiagnosis.reduce((acc, s) => acc + s.marginalSlotGain, 0);
      const lastGain = actorResults[a].points[actorResults[a].points.length - 1]?.expectedGain ?? 0;
      const metric = Math.max(diagSum, lastGain);
      if (metric > bestMetric) { bestMetric = metric; bestIdx = a; }
    }
    actorResults[bestIdx] = runSingleActor(bestIdx, true);
  }
  request.onProgress?.({ phase: 'analytic', completed: 1, total: 1, ratio: 1 });

  const { fodderExpPerRun: fodderPerRun, resinPerRun } = request.probability.domainDrop;
  const actorCount = request.actors.length;
  const points: FarmingCheckpointPoint[] = [];
  let finalGainValues: WeightedValue[] = [{ value: 0, probability: 1 }];

  for (let cpIdx = 0; cpIdx < checkpoints.length; cpIdx++) {
    const r = checkpoints[cpIdx];
    const convolvedGains = convolveActorGainPmfs(actorResults.map(res => reconstructCheckpointGainPmf(res.points[cpIdx], res.baseDamage)));
    if (cpIdx === checkpoints.length - 1) finalGainValues = convolvedGains;

    const damageSummary = summarizeWeightedQuantiles(convolvedGains.map(item => ({ value: baseDamage + item.value, probability: item.probability })));
    const expectedGain = Math.max(0, damageSummary.mean - baseDamage);
    let zeroGainProbability = 1, recycledExpSum = 0, cumulativeExpSpent = 0, cumulativeMoraSpent = 0;
    const slotReplaceRate = makeEmptySlotRecord(), domainFodderOnce = r * fodderPerRun;

    for (let a = 0; a < actorCount; a++) {
      const ap = actorResults[a].points[cpIdx];
      zeroGainProbability *= ap.zeroGainProbability;
      for (const slot of ARTIFACT_SLOTS) slotReplaceRate[slot] += ap.slotReplaceRate[slot] / actorCount;
      recycledExpSum += Math.max(0, ap.cumulativeFodderExpGained - domainFodderOnce);
      cumulativeExpSpent += ap.cumulativeExpSpent;
      cumulativeMoraSpent += ap.cumulativeMoraSpent;
    }

    const cumulativeFodderExpGained = domainFodderOnce + recycledExpSum, resin = r * resinPerRun;
    points.push({
      runs: r, resin, days: resin / resinPerDay, damage: damageSummary, expectedGain,
      expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      zeroGainProbability: Math.min(1, Math.max(0, zeroGainProbability)), slotReplaceRate,
      cumulativeFodderExpGained, cumulativeExpSpent, netExpBalance: cumulativeFodderExpGained - cumulativeExpSpent, cumulativeMoraSpent,
    });
  }

  const rawActorGains = actorResults.map(res => Math.max(0, res.points[res.points.length - 1]?.expectedGain ?? 0));
  const totalActorGain = rawActorGains.reduce((acc, v) => acc + v, 0);
  const actorBreakdowns: TeamActorEvolutionBreakdown[] = request.actors.map((actor, aIdx) => {
    const res = actorResults[aIdx], last = res.points[res.points.length - 1], expectedGain = rawActorGains[aIdx];
    return {
      actorId: actor.actorId, actorName: actor.actorName, expectedGain,
      expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      contributionShare: totalActorGain > 0 ? expectedGain / totalActorGain : 1 / actorCount,
      replaceProbabilityAtEnd: last ? Math.min(1, Math.max(0, 1 - last.zeroGainProbability)) : 0,
      slotDiagnosis: res.slotDiagnosis, weakestSlot: pickWeakestSlot(res.slotDiagnosis),
    };
  });

  return {
    result: {
      solverUsed: 'analytic', baseDamage, trials: 0, maxRuns, resinPerDay, points,
      finalGainHistogram: buildWeightedHistogram(finalGainValues, 18), actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    finalGainValues,
  };
}

function buildActorSimStates(request: TeamFarmingEvolutionRequest, syncedProject: Project): ActorTeamSimState[] {
  const actorStates: ActorTeamSimState[] = [];
  for (const actor of request.actors) {
    const handle = createFastArtifactEvaluator({
      project: syncedProject, actorId: actor.actorId, recordIds: request.recordIds, candidateSets: request.candidateSets,
      forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode,
    });
    if (!handle) throw new Error(`Unable to initialize FastArtifactEvaluator for actor ${actor.actorId}.`);

    const otherEquipped = new Set<string>();
    for (const other of request.actors) if (other.actorId !== actor.actorId) for (const p of other.currentPieces) otherEquipped.add(p.id);
    const actorInventory = request.initialInventory?.filter(p => !otherEquipped.has(p.id));
    const singleReq = {
      project: syncedProject, actorId: actor.actorId, recordIds: request.recordIds, candidateSets: request.candidateSets,
      artifactMain: request.artifactMain, probability: request.probability, substatTiers: request.substatTiers,
      forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode, statConstraints: actor.statConstraints,
      startMode: request.startMode, currentPieces: request.startMode === 'scratch' ? [] : actor.currentPieces,
      initialInventory: actorInventory, setConstraint: actor.setConstraint, channel: request.channel, maxRuns: request.maxRuns,
    };

    const refEvaluator = getReferenceComboEvaluator(handle, actor.setConstraint);
    const profile = computeSensitivityProfile(singleReq, handle, refEvaluator);
    const tables = compileDropTables(singleReq, profile);
    const relevantSetIds = collectRelevantSetIds(singleReq, handle);
    const templates = buildPatternTemplates(handle, actor.setConstraint, relevantSetIds);
    const reusableStats = new Float64Array(profile.statCount);
    const noArtScore = handle.prepareSetCombo({})?.evaluateStats(reusableStats).score ?? 0;

    const toCompact = (p: FastArtifactPiece, isBaseline: boolean): CompactPiece => {
      const sIdx = slotToIndex(p.slot), vec = buildPieceVec(p, profile.statIndexMap, profile.statCount);
      return {
        piece: p, setKey: relevantSetIds.has(p.setId) ? p.setId : '__off__', slotIdx: sIdx, vec,
        heuristic: dotProduct(vec, profile.heuristicWeights),
        constraintScore: profile.hasConstraints ? dotProduct(vec, profile.constraintWeights) : 0, isBaseline,
      };
    };

    const baselineBySlot: (CompactPiece | null)[] = [null, null, null, null, null];
    if (request.startMode !== 'scratch') for (const p of actor.currentPieces) { const cp = toCompact(p, true); baselineBySlot[cp.slotIdx] = cp; }
    const seedPools: Map<string, CompactPiece[]>[] = Array.from({ length: 5 }, () => new Map());
    const seedBest: TrajectoryBest = { tier: 0, score: noArtScore, pieces: [null, null, null, null, null], offPieceSlot: -1 };

    if (request.startMode === 'current-build') {
      for (let s = 0; s < 5; s++) { const bp = baselineBySlot[s]; if (bp) { seedPools[s].set(bp.setKey, [bp]); seedBest.pieces[s] = bp; } }
      if (actor.currentPieces.length > 0) {
        const ev = evaluateComboArray(seedBest.pieces, handle, actor.statConstraints, reusableStats, actor.setConstraint);
        seedBest.tier = ev.tier; seedBest.score = ev.score;
      }
    } else if (request.startMode === 'current-inventory') {
      const combined = [...actor.currentPieces];
      const seen = new Set(combined.map(p => p.id));
      for (const p of actorInventory ?? []) if (!seen.has(p.id)) { seen.add(p.id); combined.push(p); }
      for (const p of combined) {
        const sIdx = slotToIndex(p.slot);
        const compact = baselineBySlot[sIdx]?.piece.id === p.id ? baselineBySlot[sIdx]! : toCompact(p, false);
        let bucket = seedPools[sIdx].get(compact.setKey);
        if (!bucket) { bucket = []; seedPools[sIdx].set(compact.setKey, bucket); }
        if (insertIntoBucket(bucket, compact, MAX_DAMAGE_KEEP, profile.hasConstraints)) {
          tryUpdateBestFromNewPiece(seedPools, compact, templates, handle, actor.setConstraint, actor.statConstraints, seedBest, reusableStats, profile.hasConstraints);
        }
      }
    }

    actorStates.push({
      spec: actor, handle, profile, tables, relevantSetIds, templates, baselineBySlot, seedPools, seedBest,
      targetSets: resolveActorTargetSets(actor.setConstraint, request.channel.domainSetId),
    });
  }
  return actorStates;
}

function evaluateJointTeamPieces(
  teamHandle: FastTeamEvaluatorHandle, actors: readonly TeamProjectionActorSpec[],
  bests: readonly TrajectoryBest[], fallbackEval: TeamComboEvaluator | null,
): number {
  const setCountsByActor: Record<string, Record<string, number>> = {};
  const piecesByActor: FastArtifactPiece[][] = [];
  for (let a = 0; a < actors.length; a++) {
    const pieces: FastArtifactPiece[] = [];
    for (let s = 0; s < 5; s++) { const cp = bests[a].pieces[s]; if (cp) pieces.push(cp.piece); }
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

function levelPieceForActor(
  pieceId: string, setId: string, fourLineProb: number, slotIdx: number, mainIdx: number,
  st: ActorTeamSimState, shared: DropSimShared, ledger: TrialLedger,
  actorPools: Map<string, CompactPiece[]>[], bestFarmed: number[],
): CompactPiece | null {
  const { tables, profile, strategy, rng, subIdxs, subVals } = shared;
  if (tables.slotMainUseful[slotIdx][mainIdx] === 0) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1; else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }
  const isFourLine = rng.next() < fourLineProb, mainStat = tables.slotMainStats[slotIdx][mainIdx];
  let usedMask = maskForMainStat(mainStat, tables.substatKeys), usefulRolls = 0;
  for (let i = 0; i < (isFourLine ? 4 : 3); i++) {
    const picked = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << picked; subIdxs[i] = picked; subVals[i] = sampleTierRollValue(tables, picked, rng); usefulRolls += tables.substatUseful[picked];
  }
  const needMinInit = strategy.minUsefulInitialSubstats;
  const shouldGamble = !isFourLine && strategy.gambleThreeLineToPlus4 && usefulRolls === needMinInit - 1;
  if (usefulRolls < needMinInit && !shouldGamble) {
    if (shared.canStrongbox) ledger.strongboxBuffer += 1; else ledger.fodderExpGained += shared.fiveStarBaseFodderExp;
    return null;
  }

  let investedExp = tables.exp04;
  ledger.expSpent += tables.exp04; ledger.moraSpent += tables.exp04 * shared.moraPerExp;
  if (!isFourLine) {
    const fourth = sampleSubstatFast(tables, usedMask, rng);
    subIdxs[3] = fourth; subVals[3] = sampleTierRollValue(tables, fourth, rng); usefulRolls += tables.substatUseful[fourth];
    if (shouldGamble && usefulRolls < needMinInit) {
      ledger.fodderExpGained += shared.fiveStarBaseFodderExp + investedExp * shared.fodderRecycleRatio;
      return null;
    }
  } else {
    const upIdx = rng.nextInt(4);
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng); usefulRolls += tables.substatUseful[subIdxs[upIdx]];
  }

  const cpMin = [strategy.checkpointMinUsefulRolls['8'], strategy.checkpointMinUsefulRolls['12'], strategy.checkpointMinUsefulRolls['16'], 0];
  for (let step = 0; step < 4; step++) {
    const stepExp = tables.stepExps[step];
    ledger.expSpent += stepExp; ledger.moraSpent += stepExp * shared.moraPerExp; investedExp += stepExp;
    const upIdx = rng.nextInt(4);
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng); usefulRolls += tables.substatUseful[subIdxs[upIdx]];
    if (step < 3 && usefulRolls < cpMin[step]) {
      ledger.fodderExpGained += shared.fiveStarBaseFodderExp + investedExp * shared.fodderRecycleRatio;
      return null;
    }
  }

  const mainValue = tables.slotMainValues[slotIdx][mainIdx];
  const { heuristic, constraintScore } = computeScalarScores(tables.slotMainStatIndices[slotIdx][mainIdx], mainValue, subIdxs, subVals, tables, profile);
  if (heuristic > bestFarmed[slotIdx]) bestFarmed[slotIdx] = heuristic;
  const setKey = st.relevantSetIds.has(setId) ? setId : '__off__';
  if (findBucketReplaceIndex(actorPools[slotIdx].get(setKey), heuristic, constraintScore, MAX_DAMAGE_KEEP, profile.hasConstraints) < 0) {
    ledger.fodderExpGained += shared.fiveStarBaseFodderExp + tables.exp020 * shared.fodderRecycleRatio;
    return null;
  }
  return materializeCompactPiece(pieceId, setId, setKey, slotIdx, mainStat, mainValue, heuristic, constraintScore, shared);
}

function craftTeamElixirPiece(
  pieceId: string, schedule: NonNullable<FarmingChannelConfig['elixirSchedule']>, actorStates: readonly ActorTeamSimState[],
  bests: readonly TrajectoryBest[], elixirFourProb: number, elixirGuarantee: number,
  sharedBase: Omit<DropSimShared, 'tables' | 'profile' | 'relevantSetIds' | 'domainSetId'>,
  ledger: TrialLedger, bestFarmedHeuristics: number[][],
): { actorIdx: number; piece: CompactPiece } {
  let bestActor = 0, bestSlot = 0, bestGap = -Infinity;
  for (let a = 0; a < actorStates.length; a++) {
    const st = actorStates[a];
    const refSub = (st.profile.substatRollGains.get(st.profile.topSubstats[0]) ?? 0) * 2.5 + (st.profile.substatRollGains.get(st.profile.topSubstats[1]) ?? 0) * 2.5;
    const slotsToCheck = schedule.slot === 'auto-weakest' ? [0, 1, 2, 3, 4] : [slotToIndex(schedule.slot)];
    for (const s of slotsToCheck) {
      const p = bests[a].pieces[s], mainIdx = p ? st.profile.statIndexMap.get(p.piece.mainStat) : undefined;
      const mainContrib = p && mainIdx !== undefined ? p.piece.mainValue * st.profile.heuristicWeights[mainIdx] : 0;
      const gap = p ? refSub - (p.heuristic - mainContrib) : refSub;
      if (gap > bestGap) { bestGap = gap; bestActor = a; bestSlot = s; }
    }
  }

  const st = actorStates[bestActor], { tables, profile } = st, { rng, subIdxs, subVals } = sharedBase;
  const mainStat = schedule.mainStat ?? profile.bestMainStatBySlot[bestSlot];
  const mainPos = Math.max(0, tables.slotMainStats[bestSlot].indexOf(mainStat)), mainValue = tables.slotMainValues[bestSlot][mainPos];
  const selected: SubstatStatKey[] = [];
  for (const sKey of [...(schedule.selectedSubstats ?? []), ...profile.topSubstats]) {
    if (selected.length >= 2) break;
    if (sKey !== mainStat && !selected.includes(sKey)) selected.push(sKey);
  }

  let usedMask = maskForMainStat(mainStat, tables.substatKeys);
  for (let i = 0; i < 2; i++) {
    const idx = tables.substatKeys.indexOf(selected[i]);
    usedMask |= 1 << idx; subIdxs[i] = idx; subVals[i] = sampleTierRollValue(tables, idx, rng);
  }
  const isFour = rng.next() < elixirFourProb;
  for (let i = 2; i < (isFour ? 4 : 3); i++) {
    const picked = sampleSubstatFast(tables, usedMask, rng);
    usedMask |= 1 << picked; subIdxs[i] = picked; subVals[i] = sampleTierRollValue(tables, picked, rng);
  }
  if (!isFour) { const fourth = sampleSubstatFast(tables, usedMask, rng); subIdxs[3] = fourth; subVals[3] = sampleTierRollValue(tables, fourth, rng); }
  const totalUp = isFour ? 5 : 4;
  for (let step = 0, gHits = 0; step < totalUp; step++) {
    const needed = Math.max(0, elixirGuarantee - gHits);
    const upIdx = needed > 0 && (totalUp - step) <= needed ? rng.nextInt(2) : rng.nextInt(4);
    if (upIdx < 2) gHits += 1;
    subVals[upIdx] += sampleTierRollValue(tables, subIdxs[upIdx], rng);
  }

  ledger.expSpent += tables.exp020; ledger.moraSpent += tables.exp020 * sharedBase.moraPerExp;
  const { heuristic, constraintScore } = computeScalarScores(tables.slotMainStatIndices[bestSlot][mainPos], mainValue, subIdxs, subVals, tables, profile);
  if (heuristic > bestFarmedHeuristics[bestActor][bestSlot]) bestFarmedHeuristics[bestActor][bestSlot] = heuristic;
  const craftSetId = [...st.targetSets][0] ?? schedule.slot, setKey = st.relevantSetIds.has(craftSetId) ? craftSetId : '__off__';
  const piece = materializeCompactPiece(pieceId, craftSetId, setKey, bestSlot, mainStat, mainValue, heuristic, constraintScore, {
    ...sharedBase, tables, profile, relevantSetIds: st.relevantSetIds, domainSetId: craftSetId,
  });
  return { actorIdx: bestActor, piece };
}

function runTeamMonteCarloEvolution(
  request: TeamFarmingEvolutionRequest,
): { result: TeamFarmingEvolutionResult; finalDamages: number[]; baseDamage: number } {
  const tStart = performance.now();
  const maxRuns = Math.max(0, Math.floor(request.maxRuns)), trials = Math.max(1, Math.floor(request.trials ?? DEFAULT_MC_TRIALS));
  const resinPerDay = request.resinPerDay && request.resinPerDay > 0 ? request.resinPerDay : 180;
  const rng: SeededRng = createSeededRng(request.seed ?? 20260418), checkpoints = buildCheckpoints(maxRuns, request.checkpoints);

  const { teamHandle, baseDamage } = evaluateTeamBaseline(request, request.startMode === 'scratch');
  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets, request.startMode === 'scratch');
  const actorStates = buildActorSimStates(request, syncedProject), actorCount = actorStates.length;
  const fallbackTeamEval = teamHandle.prepareTeamSetCombos(Object.fromEntries(request.actors.map(a => [a.actorId, {}])));

  const { probability, channel } = request;
  const pDomain = channel.targetSetProbability ?? probability.domainDrop.targetSetProbability;
  const companionSetId = channel.companionSetId ?? '__other__', strongboxSetId = channel.strongboxSetId, canStrongbox = Boolean(strongboxSetId);
  const { doubleFiveStarProbability: doubleDropProb, fodderExpPerRun: fodderPerRun, resinPerRun } = probability.domainDrop;
  const { domain: domainFourProb, strongbox: strongboxFourProb, elixir: elixirFourProb } = probability.initialFourLineProbability;
  const { inputCount: strongboxInput, outputCount: strongboxOutput } = probability.strongbox;
  const { fiveStarBaseFodderExp, fodderRecycleRatio, moraPerExp } = probability.enhancementExp;
  const elixirGuarantee = probability.elixir.guaranteedRolls;

  const cpCount = checkpoints.length, cpDamages: number[][] = Array.from({ length: cpCount }, () => []);
  const cpSlotReplaceCounts: number[][] = Array.from({ length: cpCount }, () => [0, 0, 0, 0, 0]);
  const cpFodderExpSum = new Float64Array(cpCount), cpExpSpentSum = new Float64Array(cpCount), cpMoraSpentSum = new Float64Array(cpCount);
  const actorGainSums = new Float64Array(actorCount), actorEndAnyReplaced = new Float64Array(actorCount);
  const actorSlotReplaceCounts = Array.from({ length: actorCount }, () => new Float64Array(5));
  const actorSlotMarginalSums = Array.from({ length: actorCount }, () => new Float64Array(5));
  const actorBeatFarmedCounts = Array.from({ length: actorCount }, () => new Float64Array(5));

  const reusableActorStats = actorStates.map(st => new Float64Array(st.profile.statCount));
  const sharedBase = {
    strategy: channel.strategy, fiveStarBaseFodderExp, fodderRecycleRatio, moraPerExp,
    canStrongbox, rng, subIdxs: new Int32Array(4), subVals: new Float64Array(4),
  };
  let pieceSeq = 0, completedTrials = 0;

  for (let t = 0; t < trials; t++) {
    if (request.shouldAbort?.()) break;
    const poolsByActor = actorStates.map(st => st.seedPools.map(m => {
      const cloned = new Map<string, CompactPiece[]>();
      for (const [k, arr] of m.entries()) cloned.set(k, [...arr]);
      return cloned;
    }));
    const bests: TrajectoryBest[] = actorStates.map(st => ({ ...st.seedBest, pieces: [...st.seedBest.pieces] }));
    const bestFarmed = actorStates.map(() => [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity]);
    const ledger: TrialLedger = { fodderExpGained: 0, expSpent: 0, moraSpent: 0, strongboxBuffer: 0 };
    const actorTrialGain = new Float64Array(actorCount);

    let teamScore = request.startMode === 'current-build'
      ? baseDamage : evaluateJointTeamPieces(teamHandle, request.actors, bests, fallbackTeamEval);

    if (request.startMode === 'current-inventory' && teamScore > baseDamage) {
      const initDelta = teamScore - baseDamage;
      const weights = actorStates.map((st, a) => {
        let diff = 0;
        for (let s = 0; s < 5; s++) diff += Math.max(0, (bests[a].pieces[s]?.heuristic ?? 0) - (st.baselineBySlot[s]?.heuristic ?? 0));
        return diff;
      });
      const wSum = weights.reduce((acc, w) => acc + w, 0);
      for (let a = 0; a < actorCount; a++) actorTrialGain[a] += wSum > 0 ? initDelta * (weights[a] / wSum) : initDelta / actorCount;
    }

    let cpIdx = 0;
    const recordCheckpoint = (): void => {
      cpDamages[cpIdx].push(teamScore);
      for (let a = 0; a < actorCount; a++) {
        for (let s = 0; s < 5; s++) {
          const p = bests[a].pieces[s], baseP = actorStates[a].baselineBySlot[s];
          if (p && (!baseP || p.piece.id !== baseP.piece.id)) cpSlotReplaceCounts[cpIdx][s] += 1 / actorCount;
        }
      }
      cpFodderExpSum[cpIdx] += ledger.fodderExpGained; cpExpSpentSum[cpIdx] += ledger.expSpent; cpMoraSpentSum[cpIdx] += ledger.moraSpent;
      cpIdx += 1;
    };
    while (cpIdx < cpCount && checkpoints[cpIdx] === 0) recordCheckpoint();

    const absorbForActor = (actorIdx: number, cand: CompactPiece): void => {
      const st = actorStates[actorIdx];
      let bucket = poolsByActor[actorIdx][cand.slotIdx].get(cand.setKey);
      if (!bucket) { bucket = []; poolsByActor[actorIdx][cand.slotIdx].set(cand.setKey, bucket); }
      const prevTop = bucket[0]?.heuristic ?? -Infinity;
      if (!insertIntoBucket(bucket, cand, MAX_DAMAGE_KEEP, st.profile.hasConstraints)) return;
      if (st.profile.hasConstraints || cand.heuristic >= prevTop * 0.9 || bucket.length === 1) {
        const prevId = bests[actorIdx].pieces[cand.slotIdx]?.piece.id;
        tryUpdateBestFromNewPiece(
          poolsByActor[actorIdx], cand, st.templates, st.handle, st.spec.setConstraint,
          st.spec.statConstraints, bests[actorIdx], reusableActorStats[actorIdx], st.profile.hasConstraints,
        );
        if (bests[actorIdx].pieces[cand.slotIdx]?.piece.id !== prevId) {
          const nextScore = evaluateJointTeamPieces(teamHandle, request.actors, bests, fallbackTeamEval);
          if (nextScore > teamScore + 1e-12) { actorTrialGain[actorIdx] += nextScore - teamScore; teamScore = nextScore; }
        }
      }
    };

    const routeDrop = (pieceId: string, setId: string, fourLineProb: number): void => {
      const eligible: number[] = [];
      for (let a = 0; a < actorCount; a++) if (actorStates[a].targetSets.has(setId)) eligible.push(a);
      if (eligible.length === 0) {
        if (canStrongbox) { ledger.strongboxBuffer += 1; return; }
        for (let a = 0; a < actorCount; a++) eligible.push(a);
      }
      const slotIdx = rng.nextInt(5), mainIdx = sampleCdfIndex(actorStates[eligible[0]].tables.slotMainCdf[slotIdx], rng.next());
      let chosenActor = eligible[0];
      if (eligible.length > 1) {
        let bestProxy = -Infinity;
        for (const a of eligible) {
          const st = actorStates[a];
          if (st.tables.slotMainUseful[slotIdx][mainIdx] === 0) continue;
          const mStatIdx = st.tables.slotMainStatIndices[slotIdx][mainIdx];
          const mainH = mStatIdx >= 0 ? st.profile.heuristicWeights[mStatIdx] * st.tables.slotMainValues[slotIdx][mainIdx] : 0;
          const topSub = (st.profile.substatRollGains.get(st.profile.topSubstats[0]) ?? 0) * 3;
          const proxy = mainH + topSub - (bests[a].pieces[slotIdx]?.heuristic ?? 0);
          if (proxy > bestProxy) { bestProxy = proxy; chosenActor = a; }
        }
      }
      const st = actorStates[chosenActor];
      const finished = levelPieceForActor(
        pieceId, setId, fourLineProb, slotIdx, mainIdx, st,
        { ...sharedBase, tables: st.tables, profile: st.profile, relevantSetIds: st.relevantSetIds, domainSetId: channel.domainSetId },
        ledger, poolsByActor[chosenActor], bestFarmed[chosenActor],
      );
      if (finished) absorbForActor(chosenActor, finished);
    };

    for (let r = 1; r <= maxRuns; r++) {
      ledger.fodderExpGained += fodderPerRun;
      const dropCount = 1 + (rng.next() < doubleDropProb ? 1 : 0);
      for (let d = 0; d < dropCount; d++) routeDrop(`tsim-${t}-${pieceSeq++}`, rng.next() < pDomain ? channel.domainSetId : companionSetId, domainFourProb);
      while (strongboxSetId && ledger.strongboxBuffer >= strongboxInput) {
        ledger.strongboxBuffer -= strongboxInput;
        for (let o = 0; o < strongboxOutput; o++) routeDrop(`tsb-${t}-${pieceSeq++}`, strongboxSetId, strongboxFourProb);
      }
      if (channel.elixirSchedule && channel.elixirSchedule.everyRuns > 0 && r % channel.elixirSchedule.everyRuns === 0) {
        const crafted = craftTeamElixirPiece(`telx-${t}-${pieceSeq++}`, channel.elixirSchedule, actorStates, bests, elixirFourProb, elixirGuarantee, sharedBase, ledger, bestFarmed);
        absorbForActor(crafted.actorIdx, crafted.piece);
      }
      while (cpIdx < cpCount && checkpoints[cpIdx] === r) recordCheckpoint();
    }

    for (let a = 0; a < actorCount; a++) {
      actorGainSums[a] += actorTrialGain[a];
      const st = actorStates[a];
      let anyReplaced = false;
      for (let s = 0; s < 5; s++) {
        const basePiece = st.baselineBySlot[s];
        if (basePiece && basePiece.heuristic >= bestFarmed[a][s] - 1e-12) actorBeatFarmedCounts[a][s] += 1;
        const endPiece = bests[a].pieces[s];
        if (!endPiece || (basePiece && endPiece.piece.id === basePiece.piece.id)) continue;
        anyReplaced = true; actorSlotReplaceCounts[a][s] += 1;
        const baselineBests = actorStates.map((other, idx) => ({
          ...bests[idx], pieces: other.baselineBySlot.some(Boolean) ? [...other.baselineBySlot] : [...bests[idx].pieces],
        }));
        baselineBests[a].pieces[s] = endPiece;
        const swappedScore = evaluateJointTeamPieces(teamHandle, request.actors, baselineBests, fallbackTeamEval);
        if (swappedScore > baseDamage) actorSlotMarginalSums[a][s] += swappedScore - baseDamage;
      }
      if (anyReplaced) actorEndAnyReplaced[a] += 1;
    }

    completedTrials += 1;
    if (request.onProgress && (completedTrials % 40 === 0 || completedTrials === trials)) {
      request.onProgress({ phase: 'simulating-team', completed: completedTrials, total: trials, ratio: completedTrials / trials });
    }
  }

  const denom = Math.max(1, completedTrials);
  const points: FarmingCheckpointPoint[] = checkpoints.map((runs, idx) => {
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
      cumulativeFodderExpGained: cumFodder, cumulativeExpSpent: cumSpent, netExpBalance: cumFodder - cumSpent, cumulativeMoraSpent: cpMoraSpentSum[idx] / denom,
    };
  });

  const finalDamages = cpCount > 0 ? cpDamages[cpCount - 1] : [];
  const rawActorGains = actorStates.map((_, a) => Math.max(0, actorGainSums[a] / denom));
  const totalActorGain = rawActorGains.reduce((acc, v) => acc + v, 0);
  const actorBreakdowns: TeamActorEvolutionBreakdown[] = actorStates.map((st, a) => {
    const marginals = Array.from({ length: 5 }, (_, s) => actorSlotMarginalSums[a][s] / denom);
    const totalMarginal = marginals.reduce((acc, v) => acc + v, 0);
    const slotDiagnosis: SlotWeaknessDiagnosis[] = ARTIFACT_SLOTS.map((slot, s) => ({
      slot, currentPieceId: st.baselineBySlot[s]?.piece.id ?? null,
      replaceProbabilityAtEnd: actorSlotReplaceCounts[a][s] / denom, marginalSlotGain: marginals[s],
      weaknessShare: totalMarginal > 0 ? marginals[s] / totalMarginal : 0,
      currentPercentile: st.baselineBySlot[s] ? actorBeatFarmedCounts[a][s] / denom : 0,
    }));
    const expectedGain = rawActorGains[a];
    return {
      actorId: st.spec.actorId, actorName: st.spec.actorName, expectedGain,
      expectedGainRatio: baseDamage > 0 ? expectedGain / baseDamage : 0,
      contributionShare: totalActorGain > 0 ? expectedGain / totalActorGain : 1 / actorCount,
      replaceProbabilityAtEnd: actorEndAnyReplaced[a] / denom, slotDiagnosis, weakestSlot: pickWeakestSlot(slotDiagnosis),
    };
  });

  return {
    result: {
      solverUsed: 'monte-carlo', baseDamage, trials: completedTrials, maxRuns, resinPerDay, points,
      finalGainHistogram: buildHistogram(finalDamages.map(d => d - baseDamage), 18), actorBreakdowns, elapsedMs: performance.now() - tStart,
    },
    finalDamages,
    baseDamage,
  };
}

/**
 * Simulate multi-actor joint artifact farming progression for a team timeline objective.
 * Models simultaneous non-conflicting domain drops, shared-set contention, shared Strongbox,
 * shared domain fodder EXP, and per-actor contribution breakdowns.
 */
export function simulateTeamFarmingEvolution(request: TeamFarmingEvolutionRequest): TeamFarmingEvolutionResult {
  const solver: FarmingSolverMode = request.solver ?? 'analytic';
  return solver === 'monte-carlo' ? runTeamMonteCarloEvolution(request).result : runTeamAnalyticEvolution(request).result;
}

/**
 * Compare multiple farming/strongbox/elixir channels for a team objective at a fixed run budget,
 * sorted by team damage gain per 1000 resin descending.
 */
export function compareTeamFarmingRoi(request: TeamFarmingRoiCompareRequest): TeamFarmingRoiCompareResult {
  const tStart = performance.now(), solver: FarmingSolverMode = request.solver ?? 'analytic';
  const runs = Math.max(0, Math.floor(request.runs)), resin = runs * request.probability.domainDrop.resinPerRun;
  const totalChannels = request.channels.length, entries: TeamFarmingRoiCompareEntry[] = [];
  let baseDamage = 0;

  for (let cIdx = 0; cIdx < totalChannels; cIdx++) {
    if (request.shouldAbort?.()) break;
    const channel = request.channels[cIdx];
    const onProgress = request.onProgress
      ? (p: ProjectionProgress) => request.onProgress?.({
          phase: `comparing:${channel.id}`, completed: cIdx * p.total + p.completed, total: totalChannels * p.total,
          ratio: totalChannels * p.total > 0 ? (cIdx * p.total + p.completed) / (totalChannels * p.total) : 1,
        })
      : undefined;
    const evoReq: TeamFarmingEvolutionRequest = { ...request, channel, maxRuns: runs, checkpoints: runs > 0 ? [0, runs] : [0], onProgress };

    let result: TeamFarmingEvolutionResult, gainValues: WeightedValue[];
    if (solver === 'monte-carlo') {
      const mc = runTeamMonteCarloEvolution(evoReq);
      result = mc.result;
      gainValues = mc.finalDamages.map(d => ({ value: d - mc.baseDamage, probability: mc.finalDamages.length > 0 ? 1 / mc.finalDamages.length : 1 }));
    } else {
      const analytic = runTeamAnalyticEvolution(evoReq);
      result = analytic.result; gainValues = analytic.finalGainValues;
    }

    if (cIdx === 0) baseDamage = result.baseDamage;
    const finalPoint = result.points[result.points.length - 1];
    const thresh2 = result.baseDamage > 0 ? result.baseDamage * 0.02 : 1e-9, thresh5 = result.baseDamage > 0 ? result.baseDamage * 0.05 : 1e-9;
    let prob2 = 0, prob5 = 0;
    for (const item of gainValues) {
      if (item.value >= thresh2 - 1e-12) prob2 += item.probability;
      if (item.value >= thresh5 - 1e-12) prob5 += item.probability;
    }

    const expectedGain = finalPoint ? finalPoint.expectedGain : 0, expectedGainRatio = finalPoint ? finalPoint.expectedGainRatio : 0;
    const actorContributions: TeamActorRoiContribution[] = result.actorBreakdowns.map(b => ({
      actorId: b.actorId, actorName: b.actorName, expectedGain: b.expectedGain,
      expectedGainRatio: b.expectedGainRatio, contributionShare: b.contributionShare,
    }));

    entries.push({
      channelId: channel.id, label: channel.label, runs, resin, days: finalPoint ? finalPoint.days : 0,
      baseDamage: result.baseDamage, damage: finalPoint ? finalPoint.damage : summarizeWeightedQuantiles([]),
      expectedGain, expectedGainRatio, gainPer1000Resin: resin > 0 ? (expectedGain / resin) * 1000 : 0,
      gainRatioPer1000Resin: resin > 0 ? (expectedGainRatio / resin) * 1000 : 0,
      zeroGainProbability: finalPoint ? finalPoint.zeroGainProbability : 1,
      probGainAtLeast2Pct: Math.min(1, Math.max(0, prob2)), probGainAtLeast5Pct: Math.min(1, Math.max(0, prob5)),
      netExpBalance: finalPoint ? finalPoint.netExpBalance : 0, actorContributions, gainHistogram: result.finalGainHistogram,
    });
  }

  entries.sort((a, b) => b.gainPer1000Resin - a.gainPer1000Resin || b.expectedGain - a.expectedGain);
  return { solverUsed: solver, baseDamage, runs, resin, entries, elapsedMs: performance.now() - tStart };
}

/**
 * Scan +20 candidate artifacts across all participating team actors and rank Dust of Enlightenment
 * reroll opportunities against the whole-team objective, sorted by gainPerDust descending.
 */
export function rankTeamDustInventory(request: TeamDustRankRequest): TeamDustRankResult {
  const { baseDamage } = evaluateTeamBaseline(request, false);
  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets);
  const topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_TOP_N));
  const actorsWithCandidates = request.actors.filter(a => a.dustCandidates && a.dustCandidates.length > 0);
  const totalActors = actorsWithCandidates.length;
  let scannedCount = 0;
  const deduped = new Map<string, TeamDustRankEntry>();

  for (let i = 0; i < totalActors; i++) {
    if (request.shouldAbort?.()) break;
    const actor = actorsWithCandidates[i];
    const actorRes = rankDustInventory({
      project: syncedProject, actorId: actor.actorId, recordIds: request.recordIds, candidateSets: request.candidateSets,
      artifactMain: request.artifactMain, probability: request.probability, substatTiers: request.substatTiers,
      forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode, statConstraints: actor.statConstraints,
      currentPieces: actor.currentPieces, candidates: actor.dustCandidates!, guaranteeTier: request.guaranteeTier,
      setConstraint: actor.setConstraint, topN, shouldAbort: request.shouldAbort,
      onProgress: request.onProgress ? p => request.onProgress?.({
        phase: `dust:${actor.actorId}:${p.phase}`, completed: i + p.ratio, total: totalActors, ratio: totalActors > 0 ? (i + p.ratio) / totalActors : 1,
      }) : undefined,
    });
    scannedCount += actorRes.scannedCount;
    for (const entry of actorRes.entries) {
      const key = `${actor.actorId}\0${entry.pieceId}`;
      if (!deduped.has(key)) deduped.set(key, { ...entry, actorId: actor.actorId, actorName: actor.actorName });
    }
  }

  const entries = [...deduped.values()].sort((a, b) =>
    b.gainPerDust - a.gainPerDust || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability,
  );
  return { baseDamage, guaranteeTier: request.guaranteeTier, scannedCount, entries: entries.slice(0, topN) };
}

function resolveActorElixirSetId(actor: TeamProjectionActorSpec, candidateSets: readonly ArtifactSetDefinition[]): string | null {
  const c = actor.setConstraint;
  if (c.mode === 'set4' || c.mode === 'set2') return c.setId;
  if (c.mode === 'set22' && c.pairs.length > 0) return c.pairs[0][0];
  const counts = new Map<string, number>();
  for (const piece of actor.currentPieces) if (piece.setId && piece.setId !== 'none' && piece.setId !== '__off__') counts.set(piece.setId, (counts.get(piece.setId) ?? 0) + 1);
  let bestSet: string | null = null, bestCount = 0;
  for (const [id, count] of counts.entries()) if (count > bestCount) { bestCount = count; bestSet = id; }
  return bestSet ?? candidateSets[0]?.id ?? null;
}

/**
 * Evaluate exact analytic Sanctifying Elixir craft ROI across all participating team actors
 * against the whole-team objective, sorted by gainPerElixir descending.
 */
export function analyzeTeamSanctifyingElixir(request: TeamElixirAnalysisRequest): TeamElixirAnalysisResult {
  const { baseDamage } = evaluateTeamBaseline(request, false);
  const syncedProject = syncProjectWithActors(request.project, request.actors, request.candidateSets);
  const topN = Math.max(1, Math.floor(request.topN ?? DEFAULT_TOP_N));
  const totalActors = request.actors.length;
  const merged: TeamElixirOptionResult[] = [];

  for (let i = 0; i < totalActors; i++) {
    if (request.shouldAbort?.()) break;
    const actor = request.actors[i];
    const targetSetId = resolveActorElixirSetId(actor, request.candidateSets);
    if (!targetSetId) continue;
    const actorRes = analyzeSanctifyingElixir({
      project: syncedProject, actorId: actor.actorId, recordIds: request.recordIds, candidateSets: request.candidateSets,
      artifactMain: request.artifactMain, probability: request.probability, substatTiers: request.substatTiers,
      forceCritMode: request.forceCritMode, panelConstraintMode: request.panelConstraintMode, statConstraints: actor.statConstraints,
      currentPieces: actor.currentPieces, targetSetId, slots: request.slots,
    });
    for (const entry of actorRes.entries) merged.push({ ...entry, actorId: actor.actorId, actorName: actor.actorName });
    request.onProgress?.({ phase: `elixir:${actor.actorId}`, completed: i + 1, total: totalActors, ratio: totalActors > 0 ? (i + 1) / totalActors : 1 });
  }

  merged.sort((a, b) => b.gainPerElixir - a.gainPerElixir || b.expectedGain - a.expectedGain || b.improveProbability - a.improveProbability);
  return { baseDamage, entries: merged.slice(0, topN) };
}
