import {
  analyzeDustReroll,
  analyzeSanctifyingElixir,
  analyzeUpgradeDecision,
  compareFarmingRoi,
  generateArtifacts,
  rankDustInventory,
  simulateFarmingEvolution,
  type FastArtifactPiece,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
  type ProjectionActorSpec,
  type ProjectionArtifactInput,
  type ProjectionEvaluationContext,
  type SubstatBaseRollInfo,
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
import { forceExpectedCritProject } from '../analysis/optimization';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../calculator';
import { reconstructFiveStarDistributions, type ReconstructedSubstatDist } from './five-star-tiers';
import type {
  ProjectionProgressPayload,
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
  TeamActorInputOption,
} from './types';

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;

interface ProjectionTaskCallbacks {
  onProgress?: (progress: ProjectionProgressPayload) => void;
  shouldAbort?: () => boolean;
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
    if (rolls >= 1 && rolls <= 6) weightsByRoll.set(rolls, 1);
  }
  return weightsByRoll;
}

function computeInitialFourLinePosterior(
  artifact: ArtifactItem,
  distributions: readonly (ReconstructedSubstatDist | undefined)[],
  priorFourLine: number,
): number | undefined {
  if (artifact.level < 4) return artifact.substats.length >= 4 ? 1 : 0;
  if (artifact.substats.length !== 4) return undefined;
  const upgrades = Math.floor(Math.min(20, artifact.level) / 4);
  const target3 = 3 + upgrades;
  const target4 = 4 + upgrades;
  const rollOptions = artifact.substats.map((sub, idx) => buildSubstatRollWeights(sub, distributions[idx]));
  if (rollOptions.some(opt => opt.size === 0)) return undefined;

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
  const recordedTierRolls = sub.tiers ? sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3] : undefined;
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
      for (let t = 0; t < 4; t++) tierProbs[t] += candidate.probability * (candidate.tiers[t] / candidate.rolls);
    }
    const totalProb = tierProbs[0] + tierProbs[1] + tierProbs[2] + tierProbs[3];
    if (totalProb > 0) {
      const distEntries = tierProbs.flatMap((p, t) => (p > 0 ? [{ value: tierVals[t], probability: p / totalProb }] : []));
      if (distEntries.length > 0) baseRollDistribution = distEntries;
    }
  } else if (sub.tiers && recordedTierRolls !== undefined && recordedTierRolls >= 2) {
    const tierVals = substatTiers[sub.stat];
    const distEntries = sub.tiers.flatMap((c, t) => (c > 0 ? [{ value: tierVals[t], probability: c / recordedTierRolls }] : []));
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
function toFastArtifactPiece(item: AccountArtifact, artifactMain: ArtifactMainTable): FastArtifactPiece | null {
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
  const initialFourLineProbability = computeInitialFourLinePosterior(real, distributions, probability.initialFourLineProbability.domain);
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

/** Convert a 5-star `AccountArtifact` into a `ProjectionArtifactInput` with exact 口径 1 base-roll distributions. */
export function toProjectionArtifactInput(
  item: AccountArtifact,
  artifactMain: ArtifactMainTable,
  substatTiers: FiveStarSubstatTierTable = getFiveStarSubstatTiers(),
  probability: ArtifactProbabilityTable = getArtifactProbabilityTable(),
): ProjectionArtifactInput | null {
  if (item.mona?.setIdentityPending || !item.real) return null;
  return convertRealArtifactToProjectionInput(item.id, item.real, artifactMain, substatTiers, probability);
}

function buildCurrentFastPieces(artifacts: readonly ArtifactItem[], artifactMain: ArtifactMainTable): FastArtifactPiece[] {
  const out: FastArtifactPiece[] = [];
  for (const piece of artifacts) {
    const mainValue = artifactMain[piece.rarity]?.[piece.mainStat]?.[piece.level];
    if (mainValue === undefined || !Number.isFinite(mainValue)) continue;
    out.push({
      id: piece.id,
      setId: piece.setId,
      slot: piece.slot,
      mainStat: piece.mainStat,
      mainValue,
      substats: piece.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
    });
  }
  return out;
}

function convertInventoryFastPieces(inventory: readonly AccountArtifact[], artifactMain: ArtifactMainTable): FastArtifactPiece[] {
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

function resolveProjectionBase(payload: ProjectionTargetPayload, fallbackActorId?: string) {
  let project: Project;
  let recordIds: readonly string[];
  let recordId: string | undefined;
  let resolvedActorId: string | undefined;
  let panelConstraintMode: 'static' | undefined;

  if (payload.target?.source === 'timeline') {
    const uniqueIds = [...new Set(payload.target.recordIds)];
    if (!uniqueIds.length) throw new Error('缺少待推演的目标伤害记录。');
    project = forceExpectedCritProject(payload.target.project, uniqueIds);
    recordIds = uniqueIds;
    if (uniqueIds.length === 1) recordId = uniqueIds[0];
    resolvedActorId = payload.target.actorId;
    panelConstraintMode = 'static';
  } else {
    const sourceProject = payload.document?.project ?? payload.target?.project;
    const resolvedRecordId = payload.document ? (payload.document.recordId ?? payload.target?.recordIds[0]) : payload.target?.recordIds[0];
    if (!sourceProject) throw new Error('缺少待推演的目标伤害数据。');
    if (!resolvedRecordId) throw new Error('缺少待推演的目标伤害记录。');
    resolvedActorId = payload.actorId ?? payload.document?.actorId ?? payload.target?.actorId ?? fallbackActorId
      ?? sourceProject.candidate.actors.find(entry => Boolean(entry.build))?.id
      ?? sourceProject.candidate.actors[0]?.id;
    if (!resolvedActorId) throw new Error('缺少目标角色信息。');
    const expectedDoc = calculatorCritProject(sourceProject, resolvedRecordId, 'expected');
    const prepared = prepareCalculatorEvaluationProject(expectedDoc, resolvedActorId, resolvedRecordId);
    project = calculatorCritProject(prepared, resolvedRecordId, 'expected');
    recordIds = [resolvedRecordId];
    recordId = resolvedRecordId;
  }

  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const entry of project.candidate.actors) for (const set of entry.build?.sets ?? []) setMap.set(set.id, set);
  for (const set of payload.candidateSets) setMap.set(set.id, set);

  const probability = getArtifactProbabilityTable();
  const substatTiers = getFiveStarSubstatTiers();
  const defaultActorId = payload.actorId ?? resolvedActorId
    ?? project.candidate.actors.find(entry => Boolean(entry.build))?.id
    ?? project.candidate.actors[0]?.id;

  return { project, recordIds, recordId, defaultActorId, candidateSets: [...setMap.values()], probability, substatTiers, panelConstraintMode };
}

function buildActorSpecs(
  base: ReturnType<typeof resolveProjectionBase>,
  requestedActors: readonly {
    actorId: string;
    actorName?: string;
    setConstraint?: OptimizerSetConstraint;
    statConstraints?: OptimizerStatConstraints;
    targetSetId?: string;
    mainStatsBySlot?: ProjectionActorSpec['mainStatsBySlot'];
    selectedSubstats?: ProjectionActorSpec['selectedSubstats'];
  }[],
  dustInventory?: readonly AccountArtifact[],
  includeEquippedInDust = false,
): { evalCtx: ProjectionEvaluationContext; actors: ProjectionActorSpec[] } {
  if (!requestedActors.length) throw new Error('请至少选择一名参与推演的角色。');
  let primaryArtifactMain: ArtifactMainTable | undefined;
  const actors: ProjectionActorSpec[] = [];

  for (const req of requestedActors) {
    const projectActor = base.project.candidate.actors.find(entry => entry.id === req.actorId);
    const build = projectActor?.build;
    if (!build) throw new Error(`角色 ${req.actorName || req.actorId} 缺少可用配装数据。`);
    primaryArtifactMain ??= build.artifactMain;
    const currentPieces = buildCurrentFastPieces(build.artifacts, build.artifactMain);

    let dustCandidates: ProjectionArtifactInput[] | undefined;
    if (dustInventory !== undefined) {
      dustCandidates = [];
      const seen = new Set<string>();
      if (includeEquippedInDust) {
        for (const piece of build.artifacts) {
          if (piece.rarity !== 5 || piece.level !== 20 || piece.substats.length !== 4 || seen.has(piece.id)) continue;
          const converted = convertRealArtifactToProjectionInput(piece.id, piece, build.artifactMain, base.substatTiers, base.probability);
          if (converted) {
            seen.add(piece.id);
            dustCandidates.push(converted);
          }
        }
      }
      for (const item of dustInventory) {
        if (seen.has(item.id)) continue;
        if (includeEquippedInDust && (!item.real || item.real.rarity !== 5 || item.real.level !== 20 || item.real.substats.length !== 4)) continue;
        const converted = toProjectionArtifactInput(item, build.artifactMain, base.substatTiers, base.probability);
        if (converted) {
          seen.add(item.id);
          dustCandidates.push(converted);
        }
      }
    }

    actors.push({
      actorId: req.actorId,
      actorName: req.actorName ?? projectActor?.name ?? build.character.identity.name ?? req.actorId,
      currentPieces,
      ...(req.setConstraint ? { setConstraint: req.setConstraint } : {}),
      ...(req.statConstraints ? { statConstraints: req.statConstraints } : {}),
      ...(dustCandidates !== undefined ? { dustCandidates } : {}),
      ...(req.targetSetId ? { targetSetId: req.targetSetId } : {}),
      ...(req.mainStatsBySlot ? { mainStatsBySlot: req.mainStatsBySlot } : {}),
      ...(req.selectedSubstats ? { selectedSubstats: req.selectedSubstats } : {}),
    });
  }

  return {
    evalCtx: {
      project: base.project,
      recordIds: base.recordIds,
      candidateSets: base.candidateSets,
      artifactMain: primaryArtifactMain!,
      probability: base.probability,
      substatTiers: base.substatTiers,
      forceCritMode: 'expected',
      ...(base.panelConstraintMode ? { panelConstraintMode: base.panelConstraintMode } : {}),
    },
    actors,
  };
}

function singleActorSpecList(
  base: ReturnType<typeof resolveProjectionBase>,
  payload: ProjectionTargetPayload,
  extra?: Partial<Omit<ProjectionActorSpec, 'actorId' | 'currentPieces'>>,
) {
  if (!base.defaultActorId) throw new Error('缺少目标角色信息。');
  return [{
    actorId: base.defaultActorId,
    ...(payload.statConstraints ? { statConstraints: payload.statConstraints } : {}),
    ...extra,
  }];
}

/** Dispatch any single-character or team artifact projection subkind to the unified `@leyline/engine` kernel. */
export function runProjectionTask(
  payload: ProjectionTaskPayload,
  callbacks?: ProjectionTaskCallbacks,
): ProjectionTaskResult {
  const cb = {
    ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
    ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
  };

  if (payload.subkind === 'evolution' || payload.subkind === 'team-evolution') {
    const base = resolveProjectionBase(payload, payload.subkind === 'team-evolution' ? payload.actors[0]?.actorId : undefined);
    const list: readonly TeamActorInputOption[] | ReturnType<typeof singleActorSpecList> = payload.subkind === 'team-evolution'
      ? payload.actors
      : singleActorSpecList(base, payload, { setConstraint: payload.setConstraint });
    const { evalCtx, actors } = buildActorSpecs(base, list);
    const data = simulateFarmingEvolution({
      ...evalCtx,
      actors,
      startMode: payload.startMode,
      ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
      initialInventory: convertInventoryFastPieces(payload.inventory, evalCtx.artifactMain),
      channel: payload.channel,
      maxRuns: payload.maxRuns,
      resinPerDay: payload.resinPerDay,
      trials: payload.trials,
      ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      ...cb,
    });
    return { subkind: payload.subkind, data };
  }

  if (payload.subkind === 'roi' || payload.subkind === 'team-roi') {
    const base = resolveProjectionBase(payload, payload.subkind === 'team-roi' ? payload.actors[0]?.actorId : undefined);
    const list = payload.subkind === 'team-roi'
      ? payload.actors
      : singleActorSpecList(base, payload, { setConstraint: payload.setConstraint });
    const { evalCtx, actors } = buildActorSpecs(base, list);
    const data = compareFarmingRoi({
      ...evalCtx,
      actors,
      startMode: payload.startMode,
      ...(payload.solver !== undefined ? { solver: payload.solver } : {}),
      initialInventory: convertInventoryFastPieces(payload.inventory, evalCtx.artifactMain),
      runs: payload.runs,
      resinPerDay: payload.resinPerDay,
      channels: payload.channels,
      trials: payload.trials,
      ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
      ...cb,
    });
    return { subkind: payload.subkind, data };
  }

  if (payload.subkind === 'dust-rank' || payload.subkind === 'team-dust-rank') {
    const isTeam = payload.subkind === 'team-dust-rank';
    const base = resolveProjectionBase(payload, isTeam ? payload.actors[0]?.actorId : undefined);
    const list = isTeam
      ? payload.actors
      : singleActorSpecList(base, payload, payload.setConstraint ? { setConstraint: payload.setConstraint } : undefined);
    const { evalCtx, actors } = buildActorSpecs(base, list, payload.inventory, isTeam);
    const data = rankDustInventory({
      ...evalCtx,
      actors,
      guaranteeTier: payload.guaranteeTier,
      ...(payload.topN !== undefined ? { topN: payload.topN } : {}),
      ...cb,
    });
    return { subkind: payload.subkind, data };
  }

  if (payload.subkind === 'elixir' || payload.subkind === 'team-elixir') {
    const isTeam = payload.subkind === 'team-elixir';
    const base = resolveProjectionBase(payload, isTeam ? payload.actors[0]?.actorId : undefined);
    const list = isTeam
      ? payload.actors
      : singleActorSpecList(base, payload, {
          targetSetId: payload.targetSetId,
          ...(payload.mainStatsBySlot ? { mainStatsBySlot: payload.mainStatsBySlot } : {}),
          ...(payload.selectedSubstats ? { selectedSubstats: payload.selectedSubstats } : {}),
        });
    const { evalCtx, actors } = buildActorSpecs(base, list);
    const data = analyzeSanctifyingElixir({
      ...evalCtx,
      actors,
      ...(payload.slots !== undefined ? { slots: payload.slots } : {}),
      ...(isTeam && payload.topN !== undefined ? { topN: payload.topN } : {}),
      ...(!isTeam && payload.samples !== undefined ? { samples: payload.samples } : {}),
      ...(!isTeam && payload.seed !== undefined ? { seed: payload.seed } : {}),
      ...cb,
    });
    return { subkind: payload.subkind, data };
  }

  const base = resolveProjectionBase(payload);
  const { evalCtx, actors } = buildActorSpecs(base, singleActorSpecList(base, payload));
  const actor = actors[0];
  const singleCtx = {
    ...evalCtx,
    actorId: actor.actorId,
    ...(base.recordId !== undefined ? { recordId: base.recordId } : {}),
    ...(payload.statConstraints ? { statConstraints: payload.statConstraints } : {}),
  };

  if (payload.subkind === 'dust-single') {
    const targetPiece = toProjectionArtifactInput(payload.targetArtifact, evalCtx.artifactMain, evalCtx.substatTiers, evalCtx.probability);
    if (!targetPiece) throw new Error('启圣之尘推演仅支持有效的五星圣遗物。');
    const data = analyzeDustReroll({
      ...singleCtx,
      currentPieces: actor.currentPieces,
      targetPiece,
      guaranteeTier: payload.guaranteeTier,
      ...(payload.initialLinesOverride !== undefined ? { initialLinesOverride: payload.initialLinesOverride } : {}),
      ...(payload.selectedPair !== undefined ? { selectedPair: payload.selectedPair } : {}),
      ...(payload.tierPrecision !== undefined ? { tierPrecision: payload.tierPrecision } : {}),
    });
    return { subkind: 'dust-single', data };
  }

  if (payload.subkind === 'upgrade') {
    const candidatePiece = toProjectionArtifactInput(payload.candidateArtifact, evalCtx.artifactMain, evalCtx.substatTiers, evalCtx.probability);
    if (!candidatePiece) throw new Error('胚子强化推演仅支持有效的五星圣遗物。');
    const data = analyzeUpgradeDecision({
      ...singleCtx,
      currentPieces: actor.currentPieces,
      candidatePiece,
      ...(payload.targetDamage !== undefined ? { targetDamage: payload.targetDamage } : {}),
      ...(payload.targetGainRatio !== undefined ? { targetGainRatio: payload.targetGainRatio } : {}),
      ...(payload.samples !== undefined ? { samples: payload.samples } : {}),
      ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
    });
    return { subkind: 'upgrade', data };
  }

  const mainStats = payload.mainStats !== undefined ? { ...payload.mainStats } : undefined;
  const mergedMainStats = payload.sampleSource === 'elixir'
    && payload.elixirMainStat !== undefined
    && (payload.sampleSlot === 'sands' || payload.sampleSlot === 'goblet' || payload.sampleSlot === 'circlet')
    ? { ...(mainStats ?? {}), [payload.sampleSlot]: payload.elixirMainStat }
    : mainStats;
  const data = generateArtifacts({
    project: singleCtx.project,
    recordIds: singleCtx.recordIds,
    candidateSets: singleCtx.candidateSets,
    artifactMain: singleCtx.artifactMain,
    probability: singleCtx.probability,
    substatTiers: singleCtx.substatTiers,
    ...(singleCtx.panelConstraintMode !== undefined ? { panelConstraintMode: singleCtx.panelConstraintMode } : {}),
    actorId: singleCtx.actorId,
    ...(singleCtx.statConstraints ? { statConstraints: singleCtx.statConstraints } : {}),
    mode: payload.mode,
    setConstraint: payload.setConstraint,
    ...(mergedMainStats !== undefined ? { mainStats: mergedMainStats } : {}),
    ...(payload.totalEffectiveRolls !== undefined ? { totalEffectiveRolls: payload.totalEffectiveRolls } : {}),
    ...(payload.rollTierPolicy !== undefined ? { rollTierPolicy: payload.rollTierPolicy } : {}),
    ...(payload.initialLines !== undefined ? { initialLines: payload.initialLines } : {}),
    ...(payload.targetRuns !== undefined ? { targetRuns: payload.targetRuns } : {}),
    ...(payload.targetQuantile !== undefined ? { targetQuantile: payload.targetQuantile } : {}),
    ...(payload.sampleSource !== undefined ? { sampleSource: payload.sampleSource } : {}),
    ...(payload.sampleSlot !== undefined ? { sampleSlot: payload.sampleSlot } : {}),
    ...(payload.sampleCount !== undefined ? { sampleCount: payload.sampleCount } : {}),
    ...(payload.elixirSubstats !== undefined ? { elixirSubstats: payload.elixirSubstats } : {}),
    ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
  });
  return { subkind: 'generate', data };
}
