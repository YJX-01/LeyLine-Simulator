import {
  analyzeDustReroll,
  analyzeSanctifyingElixir,
  analyzeTeamSanctifyingElixir,
  analyzeUpgradeDecision,
  compareFarmingRoi,
  compareTeamFarmingRoi,
  generateArtifacts,
  rankDustInventory,
  rankTeamDustInventory,
  simulateFarmingEvolution,
  simulateTeamFarmingEvolution,
  type FastArtifactPiece,
  type OptimizerStatConstraints,
  type ProjectionArtifactInput,
  type ProjectionEvaluationContext,
  type SubstatBaseRollInfo,
  type TeamProjectionActorSpec,
  type TeamProjectionContext,
  type WeightedValue,
} from '@leyline/engine';
import { getArtifactProbabilityTable, getFiveStarSubstatTiers } from '@leyline/game-data/artifact-probability';
import {
  isSubstatStatKey,
  type AccountArtifact,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type FiveStarSubstatTierTable,
  type Project,
} from '@leyline/schema';
import { reconstructFiveStarDistributions, type ReconstructedSubstatDist } from './five-star-tiers';
import { forceExpectedCritProject } from '../analysis/optimization';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../calculator/worker';
import type {
  ProjectionProgressPayload,
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
  TeamActorInputOption,
} from './types';

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;

export interface ProjectionTaskCallbacks {
  onProgress?: (progress: ProjectionProgressPayload) => void;
  shouldAbort?: () => boolean;
}

export interface ResolvedProjectionContext extends ProjectionEvaluationContext {
  currentPieces: FastArtifactPiece[];
}

function buildSubstatRollWeights(
  sub: ArtifactItem['substats'][number],
  dist: ReconstructedSubstatDist | undefined,
): Map<number, number> {
  const weightsByRoll = new Map<number, number>();
  if (dist && dist.candidates.length > 0) {
    for (const candidate of dist.candidates) {
      if (sub.rolls !== undefined && candidate.rolls !== sub.rolls) continue;
      const weight = candidate.multiplicity / (4 ** candidate.rolls);
      weightsByRoll.set(candidate.rolls, (weightsByRoll.get(candidate.rolls) ?? 0) + weight);
    }
    if (weightsByRoll.size > 0) return weightsByRoll;
  }
  if (sub.rolls !== undefined) {
    weightsByRoll.set(sub.rolls, 1);
    return weightsByRoll;
  }
  if (sub.tiers) {
    const rolls = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
    if (rolls >= 1 && rolls <= 6) {
      weightsByRoll.set(rolls, 1);
    }
  }
  return weightsByRoll;
}

function computeInitialFourLinePosterior(
  artifact: ArtifactItem,
  distributions: readonly (ReconstructedSubstatDist | undefined)[],
  priorFourLine: number,
): number | undefined {
  if (artifact.level < 4) {
    return artifact.substats.length >= 4 ? 1 : 0;
  }
  if (artifact.substats.length !== 4) {
    return undefined;
  }

  const upgrades = Math.floor(Math.min(20, artifact.level) / 4);
  const target3 = 3 + upgrades;
  const target4 = 4 + upgrades;

  const rollOptions = artifact.substats.map((sub, idx) => buildSubstatRollWeights(sub, distributions[idx]));
  if (rollOptions.some(opt => opt.size === 0)) {
    return undefined;
  }

  const entries = rollOptions.map(opt => [...opt.entries()]);
  let likelihood3 = 0;
  let likelihood4 = 0;

  for (const [r0, w0] of entries[0]) {
    for (const [r1, w1] of entries[1]) {
      for (const [r2, w2] of entries[2]) {
        for (const [r3, w3] of entries[3]) {
          const total = r0 + r1 + r2 + r3;
          if (total !== target3 && total !== target4) continue;
          const u = total - 4;
          if (u < 0 || u >= FACTORIAL.length) continue;
          const allocProb =
            (FACTORIAL[u] / (FACTORIAL[r0 - 1] * FACTORIAL[r1 - 1] * FACTORIAL[r2 - 1] * FACTORIAL[r3 - 1]))
            / (4 ** u);
          const jointWeight = allocProb * w0 * w1 * w2 * w3;
          if (total === target3) likelihood3 += jointWeight;
          else likelihood4 += jointWeight;
        }
      }
    }
  }

  const weight3 = (1 - priorFourLine) * likelihood3;
  const weight4 = priorFourLine * likelihood4;
  const totalWeight = weight3 + weight4;
  if (!(totalWeight > 0)) return undefined;
  if (weight3 <= 0) return 1;
  if (weight4 <= 0) return 0;
  return weight4 / totalWeight;
}

function resolveSubstatBaseRollInfo(
  sub: ArtifactItem['substats'][number],
  dist: ReconstructedSubstatDist | undefined,
  substatTiers: FiveStarSubstatTierTable,
): SubstatBaseRollInfo | null {
  if (!isSubstatStatKey(sub.stat)) return null;

  const recordedTierRolls = sub.tiers
    ? sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3]
    : undefined;
  const singleRoll =
    sub.rolls === 1
    || recordedTierRolls === 1
    || (dist !== undefined && dist.rolls.length === 1 && dist.rolls[0] === 1);

  let baseRollDistribution: WeightedValue[] | undefined;
  if (singleRoll) {
    baseRollDistribution = [{ value: sub.value, probability: 1 }];
  } else if (dist && dist.candidates.length > 0) {
    const tierVals = substatTiers[sub.stat];
    const tierProbs = [0, 0, 0, 0];
    for (const candidate of dist.candidates) {
      if (!(candidate.rolls > 0) || !(candidate.probability > 0)) continue;
      for (let t = 0; t < 4; t++) {
        tierProbs[t] += candidate.probability * (candidate.tiers[t] / candidate.rolls);
      }
    }
    const totalProb = tierProbs[0] + tierProbs[1] + tierProbs[2] + tierProbs[3];
    if (totalProb > 0) {
      const distEntries: WeightedValue[] = [];
      for (let t = 0; t < 4; t++) {
        if (tierProbs[t] > 0) {
          distEntries.push({ value: tierVals[t], probability: tierProbs[t] / totalProb });
        }
      }
      if (distEntries.length > 0) baseRollDistribution = distEntries;
    }
  } else if (sub.tiers && recordedTierRolls !== undefined && recordedTierRolls >= 2) {
    const tierVals = substatTiers[sub.stat];
    const distEntries: WeightedValue[] = [];
    for (let t = 0; t < 4; t++) {
      if (sub.tiers[t] > 0) {
        distEntries.push({ value: tierVals[t], probability: sub.tiers[t] / recordedTierRolls });
      }
    }
    if (distEntries.length > 0) baseRollDistribution = distEntries;
  }

  const resolvedRolls = sub.rolls ?? (dist && dist.rolls.length === 1 ? dist.rolls[0] : undefined);
  const resolvedTiers = sub.tiers ?? (dist && dist.candidates.length === 1 ? dist.candidates[0].tiers : undefined);

  return {
    stat: sub.stat,
    observedValue: sub.value,
    ...(resolvedRolls !== undefined ? { rolls: resolvedRolls } : {}),
    ...(resolvedTiers !== undefined ? { tiers: resolvedTiers } : {}),
    ...(baseRollDistribution !== undefined ? { baseRollDistribution } : {}),
  };
}

/** Convert an `AccountArtifact` into a numeric `FastArtifactPiece` for 5-star pieces. */
export function toFastArtifactPiece(
  item: AccountArtifact,
  artifactMain: ArtifactMainTable,
): FastArtifactPiece | null {
  if (item.mona?.setIdentityPending) return null;
  const real = item.real;
  if (!real || real.rarity !== 5) return null;
  const mainValue = artifactMain[5]?.[real.mainStat]?.[real.level];
  if (mainValue === undefined || !Number.isFinite(mainValue)) return null;

  return {
    id: item.id,
    setId: real.setId,
    slot: real.slot,
    mainStat: real.mainStat,
    mainValue,
    substats: real.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
  };
}

function convertRealArtifactToProjectionInput(
  id: string,
  real: ArtifactItem,
  artifactMain: ArtifactMainTable,
  substatTiers: FiveStarSubstatTierTable,
  probability: ArtifactProbabilityTable,
): ProjectionArtifactInput | null {
  if (real.rarity !== 5) return null;
  const mainValue = artifactMain[5]?.[real.mainStat]?.[real.level];
  if (mainValue === undefined || !Number.isFinite(mainValue)) return null;

  const distributions = reconstructFiveStarDistributions(real, substatTiers);
  const substats: SubstatBaseRollInfo[] = [];
  for (let i = 0; i < real.substats.length; i++) {
    const info = resolveSubstatBaseRollInfo(real.substats[i], distributions[i], substatTiers);
    if (info) substats.push(info);
  }

  const initialFourLineProbability = computeInitialFourLinePosterior(
    real,
    distributions,
    probability.initialFourLineProbability.domain,
  );

  return {
    id,
    setId: real.setId,
    slot: real.slot,
    level: real.level,
    mainStat: real.mainStat,
    mainValue,
    substats,
    ...(initialFourLineProbability !== undefined ? { initialFourLineProbability } : {}),
  };
}

/**
 * Convert a 5-star `AccountArtifact` into a `ProjectionArtifactInput` with exact 口径 1
 * conditional base-roll distributions and posterior `initialFourLineProbability`.
 */
export function toProjectionArtifactInput(
  item: AccountArtifact,
  artifactMain: ArtifactMainTable,
  substatTiers: FiveStarSubstatTierTable = getFiveStarSubstatTiers(),
  probability: ArtifactProbabilityTable = getArtifactProbabilityTable(),
): ProjectionArtifactInput | null {
  if (item.mona?.setIdentityPending) return null;
  const real = item.real;
  if (!real) return null;
  return convertRealArtifactToProjectionInput(item.id, real, artifactMain, substatTiers, probability);
}

interface ExpectedProjectResolution {
  project: Project;
  recordIds: readonly string[];
  recordId?: string;
  resolvedActorId?: string;
  panelConstraintMode?: 'static';
  isTimeline: boolean;
}

function resolveExpectedProjectAndRecords(
  payload: ProjectionTargetPayload,
  fallbackActorId?: string,
): ExpectedProjectResolution {
  if (payload.target?.source === 'timeline') {
    const uniqueIds = [...new Set(payload.target.recordIds)];
    if (!uniqueIds.length) {
      throw new Error('缺少待推演的目标伤害记录。');
    }
    return {
      project: forceExpectedCritProject(payload.target.project, uniqueIds),
      recordIds: uniqueIds,
      ...(uniqueIds.length === 1 ? { recordId: uniqueIds[0] } : {}),
      ...(payload.target.actorId ? { resolvedActorId: payload.target.actorId } : {}),
      panelConstraintMode: 'static',
      isTimeline: true,
    };
  }

  const sourceProject = payload.document?.project ?? payload.target?.project;
  const resolvedRecordId = payload.document
    ? (payload.document.recordId ?? payload.target?.recordIds[0])
    : payload.target?.recordIds[0];

  if (!sourceProject) {
    throw new Error('缺少待推演的目标伤害数据。');
  }
  if (!resolvedRecordId) {
    throw new Error('缺少待推演的目标伤害记录。');
  }

  const resolvedActorId = payload.actorId
    ?? payload.document?.actorId
    ?? payload.target?.actorId
    ?? fallbackActorId
    ?? sourceProject.candidate.actors.find(entry => Boolean(entry.build))?.id
    ?? sourceProject.candidate.actors[0]?.id;
  if (!resolvedActorId) {
    throw new Error('缺少目标角色信息。');
  }

  const expectedDoc = calculatorCritProject(sourceProject, resolvedRecordId, 'expected');
  const prepared = prepareCalculatorEvaluationProject(expectedDoc, resolvedActorId, resolvedRecordId);
  const project = calculatorCritProject(prepared, resolvedRecordId, 'expected');

  return {
    project,
    recordIds: [resolvedRecordId],
    recordId: resolvedRecordId,
    resolvedActorId,
    isTimeline: false,
  };
}

function collectCandidateSets(
  project: Project,
  extraSets: readonly ArtifactSetDefinition[],
): ArtifactSetDefinition[] {
  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const entry of project.candidate.actors) {
    for (const set of entry.build?.sets ?? []) {
      setMap.set(set.id, set);
    }
  }
  for (const set of extraSets) {
    setMap.set(set.id, set);
  }
  return [...setMap.values()];
}

function buildCurrentFastPieces(
  artifacts: readonly ArtifactItem[],
  artifactMain: ArtifactMainTable,
): FastArtifactPiece[] {
  const currentPieces: FastArtifactPiece[] = [];
  for (const piece of artifacts) {
    const mainValue = artifactMain[piece.rarity]?.[piece.mainStat]?.[piece.level];
    if (mainValue === undefined || !Number.isFinite(mainValue)) continue;
    currentPieces.push({
      id: piece.id,
      setId: piece.setId,
      slot: piece.slot,
      mainStat: piece.mainStat,
      mainValue,
      substats: piece.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
    });
  }
  return currentPieces;
}

/**
 * Resolve unified evaluation context (static calculator document or timeline target)
 * in strict expected-damage mode for artifact projection engines.
 */
export function resolveEvaluationContext(payload: ProjectionTargetPayload): ResolvedProjectionContext {
  const resolved = resolveExpectedProjectAndRecords(payload);
  const actorId = payload.actorId
    ?? resolved.resolvedActorId
    ?? resolved.project.candidate.actors.find(entry => Boolean(entry.build))?.id
    ?? resolved.project.candidate.actors[0]?.id;

  if (!actorId) {
    throw new Error('缺少目标角色信息。');
  }

  const actor = resolved.project.candidate.actors.find(entry => entry.id === actorId);
  const actorBuild = actor?.build;
  if (!actorBuild) {
    throw new Error('目标角色缺少可用配装数据。');
  }

  const artifactMain = actorBuild.artifactMain;
  const candidateSets = collectCandidateSets(resolved.project, payload.candidateSets);
  const currentPieces = buildCurrentFastPieces(actorBuild.artifacts, artifactMain);

  return {
    project: resolved.project,
    actorId,
    ...(resolved.recordId !== undefined ? { recordId: resolved.recordId } : {}),
    ...(resolved.isTimeline ? { recordIds: resolved.recordIds } : {}),
    candidateSets,
    artifactMain,
    probability: getArtifactProbabilityTable(),
    substatTiers: getFiveStarSubstatTiers(),
    currentPieces,
    forceCritMode: 'expected',
    ...(resolved.panelConstraintMode ? { panelConstraintMode: resolved.panelConstraintMode } : {}),
    ...(payload.statConstraints ? { statConstraints: payload.statConstraints } : {}),
  };
}

/**
 * Resolve multi-actor team evaluation context (timeline target or calculator document)
 * in strict expected-damage mode, including optional 口径 1 +20 dust candidates per actor.
 */
export function resolveTeamContext(
  payload: ProjectionTargetPayload,
  actors: readonly TeamActorInputOption[],
  inventory?: readonly AccountArtifact[],
): TeamProjectionContext {
  if (!actors.length) {
    throw new Error('请至少选择一名参与全队推演的角色。');
  }

  const resolved = resolveExpectedProjectAndRecords(payload, actors[0].actorId);
  const probability = getArtifactProbabilityTable();
  const substatTiers = getFiveStarSubstatTiers();
  const candidateSets = collectCandidateSets(resolved.project, payload.candidateSets);

  const actorSpecs: TeamProjectionActorSpec[] = [];
  let primaryArtifactMain: ArtifactMainTable | undefined;

  for (const actorOpt of actors) {
    const projectActor = resolved.project.candidate.actors.find(entry => entry.id === actorOpt.actorId);
    const actorBuild = projectActor?.build;
    if (!actorBuild) {
      throw new Error(`角色 ${actorOpt.actorName || actorOpt.actorId} 缺少可用配装数据。`);
    }
    if (!primaryArtifactMain) {
      primaryArtifactMain = actorBuild.artifactMain;
    }

    const currentPieces = buildCurrentFastPieces(actorBuild.artifacts, actorBuild.artifactMain);
    let dustCandidates: ProjectionArtifactInput[] | undefined;

    if (inventory !== undefined) {
      dustCandidates = [];
      const seen = new Set<string>();
      for (const piece of actorBuild.artifacts) {
        if (piece.rarity !== 5 || piece.level !== 20 || piece.substats.length !== 4) continue;
        if (seen.has(piece.id)) continue;
        const converted = convertRealArtifactToProjectionInput(
          piece.id,
          piece,
          actorBuild.artifactMain,
          substatTiers,
          probability,
        );
        if (!converted) continue;
        seen.add(piece.id);
        dustCandidates.push(converted);
      }
      for (const item of inventory) {
        if (seen.has(item.id)) continue;
        if (!item.real || item.real.rarity !== 5 || item.real.level !== 20 || item.real.substats.length !== 4) {
          continue;
        }
        const converted = toProjectionArtifactInput(item, actorBuild.artifactMain, substatTiers, probability);
        if (!converted) continue;
        seen.add(item.id);
        dustCandidates.push(converted);
      }
    }

    actorSpecs.push({
      actorId: actorOpt.actorId,
      actorName: actorOpt.actorName,
      currentPieces,
      setConstraint: actorOpt.setConstraint,
      ...(actorOpt.statConstraints ? { statConstraints: actorOpt.statConstraints } : {}),
      ...(dustCandidates !== undefined ? { dustCandidates } : {}),
    });
  }

  if (!primaryArtifactMain) {
    throw new Error('目标角色缺少可用配装数据。');
  }

  return {
    project: resolved.project,
    recordIds: resolved.recordIds,
    actors: actorSpecs,
    candidateSets,
    artifactMain: primaryArtifactMain,
    probability,
    substatTiers,
    forceCritMode: 'expected',
    ...(resolved.panelConstraintMode ? { panelConstraintMode: resolved.panelConstraintMode } : {}),
  };
}

function toBaseEvaluationContext(
  ctx: ResolvedProjectionContext,
  statConstraints: OptimizerStatConstraints | undefined,
): ProjectionEvaluationContext {
  return {
    project: ctx.project,
    actorId: ctx.actorId,
    ...(ctx.recordId !== undefined ? { recordId: ctx.recordId } : {}),
    ...(ctx.recordIds !== undefined ? { recordIds: ctx.recordIds } : {}),
    candidateSets: ctx.candidateSets,
    artifactMain: ctx.artifactMain,
    probability: ctx.probability,
    substatTiers: ctx.substatTiers,
    forceCritMode: ctx.forceCritMode,
    ...(ctx.panelConstraintMode !== undefined ? { panelConstraintMode: ctx.panelConstraintMode } : {}),
    ...(statConstraints !== undefined ? { statConstraints } : {}),
  };
}

function convertInventoryFastPieces(
  inventory: readonly AccountArtifact[],
  artifactMain: ArtifactMainTable,
): FastArtifactPiece[] {
  const pieces: FastArtifactPiece[] = [];
  const seen = new Set<string>();
  for (const item of inventory) {
    if (seen.has(item.id)) continue;
    const fast = toFastArtifactPiece(item, artifactMain);
    if (!fast) continue;
    seen.add(item.id);
    pieces.push(fast);
  }
  return pieces;
}

/** Dispatch any single-character or team artifact projection subkind to `@leyline/engine`. */
export function runProjectionTask(
  payload: ProjectionTaskPayload,
  callbacks?: ProjectionTaskCallbacks,
): ProjectionTaskResult {
  if (payload.subkind === 'team-evolution') {
    const teamCtx = resolveTeamContext(payload, payload.actors);
    const initialInventory = convertInventoryFastPieces(payload.inventory, teamCtx.artifactMain);
    const data = simulateTeamFarmingEvolution({
      ...teamCtx,
      startMode: payload.startMode,
      ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
      initialInventory,
      channel: payload.channel,
      maxRuns: payload.maxRuns,
      resinPerDay: payload.resinPerDay,
      trials: payload.trials,
      ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
      ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
    });
    return { subkind: 'team-evolution', data };
  }

  if (payload.subkind === 'team-roi') {
    const teamCtx = resolveTeamContext(payload, payload.actors);
    const initialInventory = convertInventoryFastPieces(payload.inventory, teamCtx.artifactMain);
    const data = compareTeamFarmingRoi({
      ...teamCtx,
      startMode: payload.startMode,
      ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
      initialInventory,
      runs: payload.runs,
      resinPerDay: payload.resinPerDay,
      channels: payload.channels,
      trials: payload.trials,
      ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
      ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
    });
    return { subkind: 'team-roi', data };
  }

  if (payload.subkind === 'team-dust-rank') {
    const teamCtx = resolveTeamContext(payload, payload.actors, payload.inventory);
    const data = rankTeamDustInventory({
      ...teamCtx,
      guaranteeTier: payload.guaranteeTier,
      ...(payload.topN !== undefined ? { topN: payload.topN } : {}),
      ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
      ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
    });
    return { subkind: 'team-dust-rank', data };
  }

  if (payload.subkind === 'team-elixir') {
    const teamCtx = resolveTeamContext(payload, payload.actors);
    const data = analyzeTeamSanctifyingElixir({
      ...teamCtx,
      ...(payload.slots !== undefined ? { slots: payload.slots } : {}),
      ...(payload.topN !== undefined ? { topN: payload.topN } : {}),
      ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
      ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
    });
    return { subkind: 'team-elixir', data };
  }

  const ctx = resolveEvaluationContext(payload);
  const baseEval = toBaseEvaluationContext(ctx, payload.statConstraints);

  switch (payload.subkind) {
    case 'evolution': {
      const initialInventory = convertInventoryFastPieces(payload.inventory, ctx.artifactMain);
      const data = simulateFarmingEvolution({
        ...baseEval,
        startMode: payload.startMode,
        ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
        currentPieces: ctx.currentPieces,
        initialInventory,
        setConstraint: payload.setConstraint,
        channel: payload.channel,
        maxRuns: payload.maxRuns,
        resinPerDay: payload.resinPerDay,
        trials: payload.trials,
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
        ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
        ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
      });
      return { subkind: 'evolution', data };
    }

    case 'roi': {
      const initialInventory = convertInventoryFastPieces(payload.inventory, ctx.artifactMain);
      const data = compareFarmingRoi({
        ...baseEval,
        startMode: payload.startMode,
        ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
        currentPieces: ctx.currentPieces,
        initialInventory,
        setConstraint: payload.setConstraint,
        runs: payload.runs,
        resinPerDay: payload.resinPerDay,
        channels: payload.channels,
        trials: payload.trials,
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
        ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
        ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
      });
      return { subkind: 'roi', data };
    }

    case 'dust-single': {
      const targetPiece = toProjectionArtifactInput(
        payload.targetArtifact,
        ctx.artifactMain,
        ctx.substatTiers,
        ctx.probability,
      );
      if (!targetPiece) {
        throw new Error('启圣之尘推演仅支持有效的五星圣遗物。');
      }
      const data = analyzeDustReroll({
        ...baseEval,
        currentPieces: ctx.currentPieces,
        targetPiece,
        guaranteeTier: payload.guaranteeTier,
        ...(payload.initialLinesOverride !== undefined
          ? { initialLinesOverride: payload.initialLinesOverride }
          : {}),
        ...(payload.selectedPair !== undefined ? { selectedPair: payload.selectedPair } : {}),
        ...(payload.tierPrecision !== undefined ? { tierPrecision: payload.tierPrecision } : {}),
      });
      return { subkind: 'dust-single', data };
    }

    case 'dust-rank': {
      const candidates: ProjectionArtifactInput[] = [];
      const seen = new Set<string>();
      for (const item of payload.inventory) {
        if (seen.has(item.id)) continue;
        const converted = toProjectionArtifactInput(item, ctx.artifactMain, ctx.substatTiers, ctx.probability);
        if (!converted) continue;
        seen.add(item.id);
        candidates.push(converted);
      }
      const data = rankDustInventory({
        ...baseEval,
        currentPieces: ctx.currentPieces,
        candidates,
        guaranteeTier: payload.guaranteeTier,
        ...(payload.setConstraint !== undefined ? { setConstraint: payload.setConstraint } : {}),
        ...(payload.topN !== undefined ? { topN: payload.topN } : {}),
        ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
        ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
      });
      return { subkind: 'dust-rank', data };
    }

    case 'elixir': {
      const data = analyzeSanctifyingElixir({
        ...baseEval,
        currentPieces: ctx.currentPieces,
        targetSetId: payload.targetSetId,
        ...(payload.slots !== undefined ? { slots: payload.slots } : {}),
        ...(payload.mainStatsBySlot !== undefined ? { mainStatsBySlot: payload.mainStatsBySlot } : {}),
        ...(payload.selectedSubstats !== undefined ? { selectedSubstats: payload.selectedSubstats } : {}),
        ...(payload.samples !== undefined ? { samples: payload.samples } : {}),
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      });
      return { subkind: 'elixir', data };
    }

    case 'upgrade': {
      const candidatePiece = toProjectionArtifactInput(
        payload.candidateArtifact,
        ctx.artifactMain,
        ctx.substatTiers,
        ctx.probability,
      );
      if (!candidatePiece) {
        throw new Error('胚子强化推演仅支持有效的五星圣遗物。');
      }
      const data = analyzeUpgradeDecision({
        ...baseEval,
        currentPieces: ctx.currentPieces,
        candidatePiece,
        ...(payload.targetDamage !== undefined ? { targetDamage: payload.targetDamage } : {}),
        ...(payload.targetGainRatio !== undefined ? { targetGainRatio: payload.targetGainRatio } : {}),
        ...(payload.samples !== undefined ? { samples: payload.samples } : {}),
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      });
      return { subkind: 'upgrade', data };
    }

    case 'generate': {
      const data = generateArtifacts({
        ...baseEval,
        mode: payload.mode,
        setConstraint: payload.setConstraint,
        ...(payload.mainStats !== undefined ? { mainStats: payload.mainStats } : {}),
        ...(payload.totalEffectiveRolls !== undefined ? { totalEffectiveRolls: payload.totalEffectiveRolls } : {}),
        ...(payload.rollTierPolicy !== undefined ? { rollTierPolicy: payload.rollTierPolicy } : {}),
        ...(payload.initialLines !== undefined ? { initialLines: payload.initialLines } : {}),
        ...(payload.targetRuns !== undefined ? { targetRuns: payload.targetRuns } : {}),
        ...(payload.targetQuantile !== undefined ? { targetQuantile: payload.targetQuantile } : {}),
        ...(payload.sampleSource !== undefined ? { sampleSource: payload.sampleSource } : {}),
        ...(payload.sampleSlot !== undefined ? { sampleSlot: payload.sampleSlot } : {}),
        ...(payload.sampleCount !== undefined ? { sampleCount: payload.sampleCount } : {}),
        ...(payload.elixirMainStat !== undefined ? { elixirMainStat: payload.elixirMainStat } : {}),
        ...(payload.elixirSubstats !== undefined ? { elixirSubstats: payload.elixirSubstats } : {}),
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      });
      return { subkind: 'generate', data };
    }
  }
}
