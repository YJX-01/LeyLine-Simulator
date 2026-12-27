import {
  isSubstatStatKey,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type FiveStarSubstatTierTable,
  type Project,
  type StatKey,
  type SubstatStatKey,
} from '@leyline/schema';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../../calculation/snapshot';
import type { ArtifactRollAnalyzer, SubstatRollDistribution } from '../artifact-rolls';
import type { FastArtifactPiece, OptimizerStatConstraints } from '../fast-evaluator';
import {
  buildArtifactSetMap,
  convertArtifactsToFastPieces,
  forceExpectedCritProject,
  toFastArtifactPiece,
  type AnalysisTargetSpec,
  type ArtifactPoolEntry,
  type OptimizerSetConstraint,
} from '../fast-evaluator/hit-evaluator';
import { compareFarmingRoi, simulateFarmingEvolution } from './farming';
import { generateArtifacts } from './generator';
import { analyzeDustReroll, analyzeSanctifyingElixir, analyzeUpgradeDecision, rankDustInventory } from './reroll';
import type {
  ArtifactGenerateResult,
  ArtifactSlot,
  DustGuaranteeTier,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  ProjectionActorSpec,
  ProjectionArtifactInput,
  ProjectionEvaluationContext,
  ProjectionProgress,
  SubstatBaseRollInfo,
  UpgradeDecisionResult,
  WeightedValue,
} from './types';

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;

export type ProjectionWorkflowErrorCode =
  | 'MISSING_TARGET_RECORDS'
  | 'MISSING_TARGET_DATA'
  | 'MISSING_ACTOR'
  | 'NO_ACTORS'
  | 'MISSING_ACTOR_BUILD'
  | 'INVALID_DUST_PIECE'
  | 'INVALID_UPGRADE_PIECE';

export class ProjectionWorkflowError extends Error {
  readonly code: ProjectionWorkflowErrorCode;
  readonly actorLabel?: string;

  constructor(code: ProjectionWorkflowErrorCode, message: string, actorLabel?: string) {
    super(message);
    this.name = 'ProjectionWorkflowError';
    this.code = code;
    this.actorLabel = actorLabel;
  }
}

export interface ProjectionWorkflowTables {
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  rollAnalyzer: ArtifactRollAnalyzer;
}

interface ProjectionWorkflowBase {
  target: AnalysisTargetSpec;
  actorId?: string;
  candidateSets: readonly ArtifactSetDefinition[];
  statConstraints?: OptimizerStatConstraints;
}

interface ProjectionWorkflowActorInput {
  actorId: string;
  actorName?: string;
  setConstraint?: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
  targetSetId?: string;
  mainStatsBySlot?: ProjectionActorSpec['mainStatsBySlot'];
  selectedSubstats?: ProjectionActorSpec['selectedSubstats'];
}

export type ProjectionWorkflowRequest<
  TArtifact = ArtifactPoolEntry,
  TBase = ProjectionWorkflowBase,
  TActor = ProjectionWorkflowActorInput,
> =
  | (TBase & {
    subkind: 'evolution';
    startMode: FarmingStartMode;
    solver?: FarmingSolverMode;
    inventory: readonly TArtifact[];
    setConstraint: OptimizerSetConstraint;
    channel: FarmingChannelConfig;
    maxRuns: number;
    resinPerDay: number;
    trials: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'team-evolution';
    actors: readonly TActor[];
    startMode: FarmingStartMode;
    solver?: FarmingSolverMode;
    inventory: readonly TArtifact[];
    channel: FarmingChannelConfig;
    maxRuns: number;
    resinPerDay: number;
    trials: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'roi';
    startMode: FarmingStartMode;
    solver?: FarmingSolverMode;
    inventory: readonly TArtifact[];
    setConstraint: OptimizerSetConstraint;
    runs: number;
    resinPerDay: number;
    channels: readonly FarmingChannelConfig[];
    trials: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'team-roi';
    actors: readonly TActor[];
    startMode: FarmingStartMode;
    solver?: FarmingSolverMode;
    inventory: readonly TArtifact[];
    runs: number;
    resinPerDay: number;
    channels: readonly FarmingChannelConfig[];
    trials: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'dust-single';
    targetArtifact: TArtifact | null;
    guaranteeTier: DustGuaranteeTier;
    initialLinesOverride?: 3 | 4;
    selectedPair?: readonly [SubstatStatKey, SubstatStatKey];
    tierPrecision?: 'exact' | 'average';
  })
  | (TBase & {
    subkind: 'dust-rank';
    inventory: readonly TArtifact[];
    guaranteeTier: DustGuaranteeTier;
    setConstraint?: OptimizerSetConstraint;
    topN?: number;
  })
  | (TBase & {
    subkind: 'team-dust-rank';
    actors: readonly TActor[];
    inventory: readonly TArtifact[];
    guaranteeTier: DustGuaranteeTier;
    topN?: number;
  })
  | (TBase & {
    subkind: 'elixir';
    targetSetId: string;
    slots?: readonly ArtifactSlot[];
    mainStatsBySlot?: Partial<Record<ArtifactSlot, readonly StatKey[]>>;
    selectedSubstats?: readonly [SubstatStatKey, SubstatStatKey];
    samples?: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'team-elixir';
    actors: readonly TActor[];
    slots?: readonly ArtifactSlot[];
    topN?: number;
  })
  | (TBase & {
    subkind: 'upgrade';
    candidateArtifact: TArtifact | null;
    targetDamage?: number;
    targetGainRatio?: number;
    samples?: number;
    seed?: number;
  })
  | (TBase & {
    subkind: 'generate';
    mode: GeneratorMode;
    setConstraint: OptimizerSetConstraint;
    mainStats?: Partial<Record<'sands' | 'goblet' | 'circlet', StatKey>>;
    totalEffectiveRolls?: number;
    rollTierPolicy?: GeneratorRollTierPolicy;
    initialLines?: 3 | 4;
    targetRuns?: number;
    targetQuantile?: number;
    sampleSource?: 'domain' | 'strongbox' | 'elixir';
    sampleSlot?: ArtifactSlot | 'all';
    sampleCount?: number;
    elixirMainStat?: StatKey;
    elixirSubstats?: readonly [SubstatStatKey, SubstatStatKey];
    seed?: number;
  });

export type ProjectionWorkflowResult =
  | { subkind: 'evolution'; data: FarmingEvolutionResult }
  | { subkind: 'roi'; data: FarmingRoiCompareResult }
  | { subkind: 'dust-single'; data: DustRerollResult }
  | { subkind: 'dust-rank'; data: DustInventoryRankResult }
  | { subkind: 'elixir'; data: ElixirAnalysisResult }
  | { subkind: 'upgrade'; data: UpgradeDecisionResult }
  | { subkind: 'generate'; data: ArtifactGenerateResult }
  | { subkind: 'team-evolution'; data: FarmingEvolutionResult }
  | { subkind: 'team-roi'; data: FarmingRoiCompareResult }
  | { subkind: 'team-dust-rank'; data: DustInventoryRankResult }
  | { subkind: 'team-elixir'; data: ElixirAnalysisResult };

function buildSubstatRollWeights(
  sub: ArtifactItem['substats'][number],
  dist: SubstatRollDistribution | undefined,
): Map<number, number> {
  const weightsByRoll = new Map<number, number>();
  if (dist?.candidates.length) {
    for (const c of dist.candidates) {
      if (sub.rolls !== undefined && c.rolls !== sub.rolls) continue;
      weightsByRoll.set(c.rolls, (weightsByRoll.get(c.rolls) ?? 0) + c.multiplicity / (4 ** c.rolls));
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

/** Bayesian posterior probability that an enhanced 5-star artifact started with 4 initial substat lines. */
export function computeInitialFourLinePosterior(
  artifact: ArtifactItem,
  distributions: readonly (SubstatRollDistribution | undefined)[],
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
          const u = total - 4;
          if ((total !== target3 && total !== target4) || u < 0 || u >= FACTORIAL.length) continue;
          const alloc = (FACTORIAL[u] / (FACTORIAL[r0 - 1] * FACTORIAL[r1 - 1] * FACTORIAL[r2 - 1] * FACTORIAL[r3 - 1])) / (4 ** u);
          const joint = alloc * w0 * w1 * w2 * w3;
          if (total === target3) likelihood3 += joint;
          else likelihood4 += joint;
        }
      }
    }
  }
  const weight3 = (1 - priorFourLine) * likelihood3;
  const weight4 = priorFourLine * likelihood4;
  const totalWeight = weight3 + weight4;
  if (!(totalWeight > 0)) return undefined;
  return weight3 <= 0 ? 1 : weight4 <= 0 ? 0 : weight4 / totalWeight;
}

/** Extract single-roll conditional base-roll distribution (口径 1) for a 5-star substat. */
function resolveSubstatBaseRollInfo(
  sub: ArtifactItem['substats'][number],
  dist: SubstatRollDistribution | undefined,
  substatTiers: FiveStarSubstatTierTable,
): SubstatBaseRollInfo | null {
  if (!isSubstatStatKey(sub.stat)) return null;
  const recordedTierRolls = sub.tiers ? sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3] : undefined;
  const singleRoll = sub.rolls === 1 || recordedTierRolls === 1 || (dist?.rolls.length === 1 && dist.rolls[0] === 1);

  let baseRollDistribution: WeightedValue[] | undefined;
  if (singleRoll) {
    baseRollDistribution = [{ value: sub.value, probability: 1 }];
  } else if (dist?.candidates.length) {
    const tierVals = substatTiers[sub.stat];
    const tierProbs = [0, 0, 0, 0];
    for (const c of dist.candidates) {
      if (!(c.rolls > 0) || !(c.probability > 0)) continue;
      for (let t = 0; t < 4; t++) tierProbs[t] += c.probability * (c.tiers[t] / c.rolls);
    }
    const totalProb = tierProbs[0] + tierProbs[1] + tierProbs[2] + tierProbs[3];
    if (totalProb > 0) {
      const distEntries = tierProbs.flatMap((p, t) => (p > 0 ? [{ value: tierVals[t], probability: p / totalProb }] : []));
      if (distEntries.length) baseRollDistribution = distEntries;
    }
  } else if (sub.tiers && recordedTierRolls !== undefined && recordedTierRolls >= 2) {
    const tierVals = substatTiers[sub.stat];
    const distEntries = sub.tiers.flatMap((c, t) => (c > 0 ? [{ value: tierVals[t], probability: c / recordedTierRolls }] : []));
    if (distEntries.length) baseRollDistribution = distEntries;
  }

  const resolvedRolls = sub.rolls ?? (dist?.rolls.length === 1 ? dist.rolls[0] : undefined);
  const resolvedTiers = sub.tiers ?? (dist?.candidates.length === 1 ? dist.candidates[0].tiers : undefined);
  return {
    stat: sub.stat,
    observedValue: sub.value,
    ...(resolvedRolls !== undefined ? { rolls: resolvedRolls } : {}),
    ...(resolvedTiers !== undefined ? { tiers: resolvedTiers } : {}),
    ...(baseRollDistribution !== undefined ? { baseRollDistribution } : {}),
  };
}

/** Convert a canonical 5-star `ArtifactItem` into a `ProjectionArtifactInput` with exact base-roll posteriors. */
export function convertArtifactToProjectionInput(
  id: string,
  real: ArtifactItem,
  artifactMain: ArtifactMainTable,
  tables: ProjectionWorkflowTables,
): ProjectionArtifactInput | null {
  if (real.rarity !== 5) return null;
  const mainValue = artifactMain[5]?.[real.mainStat]?.[real.level];
  if (mainValue === undefined || !Number.isFinite(mainValue)) return null;
  const distributions = tables.rollAnalyzer.reconstructArtifactDistributions(real, { tolerant: true });
  const substats: SubstatBaseRollInfo[] = [];
  for (let i = 0; i < real.substats.length; i++) {
    const info = resolveSubstatBaseRollInfo(real.substats[i], distributions[i], tables.substatTiers);
    if (info) substats.push(info);
  }
  const initialFourLineProbability = computeInitialFourLinePosterior(
    real,
    distributions,
    tables.probability.initialFourLineProbability.domain,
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

function resolveProjectionBase(
  request: { target: AnalysisTargetSpec; actorId?: string; candidateSets: readonly ArtifactSetDefinition[]; statConstraints?: OptimizerStatConstraints },
  tables: ProjectionWorkflowTables,
  fallbackActorId?: string,
) {
  let project: Project;
  let recordIds: readonly string[];
  let recordId: string | undefined;
  let resolvedActorId: string | undefined;
  let panelConstraintMode: 'static' | undefined;

  if (request.target.source === 'timeline') {
    const uniqueIds = [...new Set(request.target.recordIds)];
    if (!uniqueIds.length) throw new ProjectionWorkflowError('MISSING_TARGET_RECORDS', 'No target damage records specified for projection.');
    project = forceExpectedCritProject(request.target.project, uniqueIds);
    recordIds = uniqueIds;
    if (uniqueIds.length === 1) recordId = uniqueIds[0];
    resolvedActorId = request.target.actorId;
    panelConstraintMode = 'static';
  } else {
    const sourceProject = request.target.project;
    const resolvedRecordId = request.target.recordIds[0];
    if (!sourceProject) throw new ProjectionWorkflowError('MISSING_TARGET_DATA', 'Missing target project for projection.');
    if (!resolvedRecordId) throw new ProjectionWorkflowError('MISSING_TARGET_RECORDS', 'No target damage record specified for projection.');
    resolvedActorId = request.actorId ?? request.target.actorId ?? fallbackActorId
      ?? sourceProject.candidate.actors.find(entry => Boolean(entry.build))?.id
      ?? sourceProject.candidate.actors[0]?.id;
    if (!resolvedActorId) throw new ProjectionWorkflowError('MISSING_ACTOR', 'Missing target actor for projection.');
    project = calculatorCritProject(prepareCalculatorEvaluationProject(sourceProject, resolvedActorId, resolvedRecordId), resolvedRecordId, 'expected');
    recordIds = [resolvedRecordId];
    recordId = resolvedRecordId;
  }

  const candidateSets = [...buildArtifactSetMap(project.candidate.actors, request.candidateSets).values()];
  const defaultActorId = request.actorId ?? resolvedActorId
    ?? project.candidate.actors.find(entry => Boolean(entry.build))?.id
    ?? project.candidate.actors[0]?.id;
  return { project, recordIds, recordId, defaultActorId, candidateSets, tables, panelConstraintMode };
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
  dustInventory?: readonly ArtifactPoolEntry[],
  includeEquippedInDust = false,
): { evalCtx: ProjectionEvaluationContext; actors: ProjectionActorSpec[] } {
  if (!requestedActors.length) throw new ProjectionWorkflowError('NO_ACTORS', 'At least one actor is required for projection.');
  let primaryArtifactMain: ArtifactMainTable | undefined;
  const actors: ProjectionActorSpec[] = [];

  for (const req of requestedActors) {
    const projectActor = base.project.candidate.actors.find(entry => entry.id === req.actorId);
    const build = projectActor?.build;
    if (!build) {
      const actorLabel = req.actorName || req.actorId;
      throw new ProjectionWorkflowError('MISSING_ACTOR_BUILD', `Actor "${actorLabel}" has no build.`, actorLabel);
    }
    primaryArtifactMain ??= build.artifactMain;
    const currentPieces: FastArtifactPiece[] = [];
    for (const piece of build.artifacts) {
      const fast = toFastArtifactPiece(piece, build.artifactMain, piece.id);
      if (fast) currentPieces.push(fast);
    }

    let dustCandidates: ProjectionArtifactInput[] | undefined;
    if (dustInventory !== undefined) {
      dustCandidates = [];
      const seen = new Set<string>();
      const pushIfEligible = (id: string, piece: ArtifactItem, requireFull20: boolean) => {
        if (seen.has(id)) return;
        if (requireFull20 && (piece.rarity !== 5 || piece.level !== 20 || piece.substats.length !== 4)) return;
        const converted = convertArtifactToProjectionInput(id, piece, build.artifactMain, base.tables);
        if (converted) {
          seen.add(id);
          dustCandidates!.push(converted);
        }
      };
      if (includeEquippedInDust) for (const piece of build.artifacts) pushIfEligible(piece.id, piece, true);
      for (const item of dustInventory) pushIfEligible(item.id, item.artifact, includeEquippedInDust);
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
      probability: base.tables.probability,
      substatTiers: base.tables.substatTiers,
      forceCritMode: 'expected',
      ...(base.panelConstraintMode ? { panelConstraintMode: base.panelConstraintMode } : {}),
    },
    actors,
  };
}

function singleActorList(
  base: ReturnType<typeof resolveProjectionBase>,
  request: { statConstraints?: OptimizerStatConstraints },
  extra?: Partial<Omit<ProjectionActorSpec, 'actorId' | 'currentPieces'>>,
) {
  if (!base.defaultActorId) throw new ProjectionWorkflowError('MISSING_ACTOR', 'Missing target actor for projection.');
  return [{ actorId: base.defaultActorId, ...(request.statConstraints ? { statConstraints: request.statConstraints } : {}), ...extra }];
}

function resolveProjectionActorContext(
  request: { target: AnalysisTargetSpec; actorId?: string; candidateSets: readonly ArtifactSetDefinition[]; statConstraints?: OptimizerStatConstraints },
  tables: ProjectionWorkflowTables,
  options: {
    teamActors?: readonly ProjectionWorkflowActorInput[];
    singleExtra?: Partial<Omit<ProjectionActorSpec, 'actorId' | 'currentPieces'>>;
    dustInventory?: readonly ArtifactPoolEntry[];
    includeEquippedInDust?: boolean;
  } = {},
) {
  const isTeam = options.teamActors !== undefined;
  const base = resolveProjectionBase(request, tables, isTeam ? options.teamActors![0]?.actorId : undefined);
  const requestedActors = isTeam ? options.teamActors! : singleActorList(base, request, options.singleExtra);
  const { evalCtx, actors } = buildActorSpecs(base, requestedActors, options.dustInventory, options.includeEquippedInDust ?? false);
  return { base, evalCtx, actors };
}

/** Execute any of the 7 single-actor or team artifact projection workflows with pure injected data tables. */
export function runProjectionWorkflow(
  request: ProjectionWorkflowRequest,
  tables: ProjectionWorkflowTables,
  callbacks?: { onProgress?: (progress: ProjectionProgress) => void; shouldAbort?: () => boolean },
): ProjectionWorkflowResult {
  const cb = {
    ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
    ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
  };

  if (request.subkind === 'evolution' || request.subkind === 'team-evolution') {
    const isTeam = request.subkind === 'team-evolution';
    const { evalCtx, actors } = resolveProjectionActorContext(request, tables, {
      teamActors: isTeam ? request.actors : undefined,
      singleExtra: isTeam ? undefined : { setConstraint: request.setConstraint },
    });
    return {
      subkind: request.subkind,
      data: simulateFarmingEvolution({
        ...evalCtx,
        actors,
        startMode: request.startMode,
        ...(request.solver !== undefined ? { solver: request.solver } : {}),
        initialInventory: convertArtifactsToFastPieces(request.inventory, evalCtx.artifactMain, true),
        channel: request.channel,
        maxRuns: request.maxRuns,
        resinPerDay: request.resinPerDay,
        trials: request.trials,
        ...(request.seed !== undefined ? { seed: request.seed } : {}),
        ...cb,
      }),
    };
  }

  if (request.subkind === 'roi' || request.subkind === 'team-roi') {
    const isTeam = request.subkind === 'team-roi';
    const { evalCtx, actors } = resolveProjectionActorContext(request, tables, {
      teamActors: isTeam ? request.actors : undefined,
      singleExtra: isTeam ? undefined : { setConstraint: request.setConstraint },
    });
    return {
      subkind: request.subkind,
      data: compareFarmingRoi({
        ...evalCtx,
        actors,
        startMode: request.startMode,
        ...(request.solver !== undefined ? { solver: request.solver } : {}),
        initialInventory: convertArtifactsToFastPieces(request.inventory, evalCtx.artifactMain, true),
        runs: request.runs,
        resinPerDay: request.resinPerDay,
        channels: request.channels,
        trials: request.trials,
        ...(request.seed !== undefined ? { seed: request.seed } : {}),
        ...cb,
      }),
    };
  }

  if (request.subkind === 'dust-rank' || request.subkind === 'team-dust-rank') {
    const isTeam = request.subkind === 'team-dust-rank';
    const { evalCtx, actors } = resolveProjectionActorContext(request, tables, {
      teamActors: isTeam ? request.actors : undefined,
      singleExtra: isTeam ? undefined : (request.setConstraint ? { setConstraint: request.setConstraint } : undefined),
      dustInventory: request.inventory,
      includeEquippedInDust: isTeam,
    });
    return {
      subkind: request.subkind,
      data: rankDustInventory({ ...evalCtx, actors, guaranteeTier: request.guaranteeTier, ...(request.topN !== undefined ? { topN: request.topN } : {}), ...cb }),
    };
  }

  if (request.subkind === 'elixir' || request.subkind === 'team-elixir') {
    const isTeam = request.subkind === 'team-elixir';
    const { evalCtx, actors } = resolveProjectionActorContext(request, tables, {
      teamActors: isTeam ? request.actors : undefined,
      singleExtra: isTeam
        ? undefined
        : {
          targetSetId: request.targetSetId,
          ...(request.mainStatsBySlot ? { mainStatsBySlot: request.mainStatsBySlot } : {}),
          ...(request.selectedSubstats ? { selectedSubstats: request.selectedSubstats } : {}),
        },
    });
    return {
      subkind: request.subkind,
      data: analyzeSanctifyingElixir({
        ...evalCtx,
        actors,
        ...(request.slots !== undefined ? { slots: request.slots } : {}),
        ...(isTeam && request.topN !== undefined ? { topN: request.topN } : {}),
        ...(!isTeam && request.samples !== undefined ? { samples: request.samples } : {}),
        ...(!isTeam && request.seed !== undefined ? { seed: request.seed } : {}),
        ...cb,
      }),
    };
  }

  const { base, evalCtx, actors } = resolveProjectionActorContext(request, tables);
  const actor = actors[0];
  const singleCtx = {
    ...evalCtx,
    actorId: actor.actorId,
    ...(base.recordId !== undefined ? { recordId: base.recordId } : {}),
    ...(request.statConstraints ? { statConstraints: request.statConstraints } : {}),
  };

  if (request.subkind === 'dust-single') {
    const targetPiece = request.targetArtifact
      ? convertArtifactToProjectionInput(request.targetArtifact.id, request.targetArtifact.artifact, evalCtx.artifactMain, tables)
      : null;
    if (!targetPiece) throw new ProjectionWorkflowError('INVALID_DUST_PIECE', 'Dust reroll requires a valid 5-star artifact.');
    return {
      subkind: 'dust-single',
      data: analyzeDustReroll({
        ...singleCtx,
        currentPieces: actor.currentPieces,
        targetPiece,
        guaranteeTier: request.guaranteeTier,
        ...(request.initialLinesOverride !== undefined ? { initialLinesOverride: request.initialLinesOverride } : {}),
        ...(request.selectedPair !== undefined ? { selectedPair: request.selectedPair } : {}),
        ...(request.tierPrecision !== undefined ? { tierPrecision: request.tierPrecision } : {}),
      }),
    };
  }

  if (request.subkind === 'upgrade') {
    const candidatePiece = request.candidateArtifact
      ? convertArtifactToProjectionInput(request.candidateArtifact.id, request.candidateArtifact.artifact, evalCtx.artifactMain, tables)
      : null;
    if (!candidatePiece) throw new ProjectionWorkflowError('INVALID_UPGRADE_PIECE', 'Upgrade decision requires a valid 5-star artifact.');
    return {
      subkind: 'upgrade',
      data: analyzeUpgradeDecision({
        ...singleCtx,
        currentPieces: actor.currentPieces,
        candidatePiece,
        ...(request.targetDamage !== undefined ? { targetDamage: request.targetDamage } : {}),
        ...(request.targetGainRatio !== undefined ? { targetGainRatio: request.targetGainRatio } : {}),
        ...(request.samples !== undefined ? { samples: request.samples } : {}),
        ...(request.seed !== undefined ? { seed: request.seed } : {}),
      }),
    };
  }

  const {
    subkind: _s,
    target: _t,
    actorId: _a,
    candidateSets: _cs,
    statConstraints: _sc,
    sampleSource,
    elixirMainStat,
    sampleSlot,
    mainStats: rawMainStats,
    ...genRest
  } = request;
  const mainStats = rawMainStats !== undefined ? { ...rawMainStats } : undefined;
  const mergedMainStats = sampleSource === 'elixir'
    && elixirMainStat !== undefined
    && (sampleSlot === 'sands' || sampleSlot === 'goblet' || sampleSlot === 'circlet')
    ? { ...(mainStats ?? {}), [sampleSlot]: elixirMainStat }
    : mainStats;
  return {
    subkind: 'generate',
    data: generateArtifacts({
      project: singleCtx.project,
      recordIds: singleCtx.recordIds,
      candidateSets: singleCtx.candidateSets,
      artifactMain: singleCtx.artifactMain,
      probability: singleCtx.probability,
      substatTiers: singleCtx.substatTiers,
      ...(singleCtx.panelConstraintMode !== undefined ? { panelConstraintMode: singleCtx.panelConstraintMode } : {}),
      actorId: singleCtx.actorId,
      ...(singleCtx.statConstraints ? { statConstraints: singleCtx.statConstraints } : {}),
      ...genRest,
      ...(sampleSource !== undefined ? { sampleSource } : {}),
      ...(sampleSlot !== undefined ? { sampleSlot } : {}),
      ...(mergedMainStats !== undefined ? { mainStats: mergedMainStats } : {}),
    }),
  };
}

export {
  computeSequentialGuaranteeDistribution,
  convolveTierRolls,
  createSeededRng,
  enhancementExpBetween,
  presetEnhanceStrategy,
  resolveConditionalBaseRollDistribution,
} from './probability';
export {
  analyzeDustReroll,
  analyzeSanctifyingElixir,
  analyzeUpgradeDecision,
  rankDustInventory,
} from './reroll';
export {
  compareFarmingRoi,
  simulateFarmingEvolution,
} from './farming';
export { generateArtifacts } from './generator';
export type {
  ActorEvolutionBreakdown,
  ActorRoiContribution,
  ArtifactGenerateRequest,
  ArtifactGenerateResult,
  ArtifactSlot,
  DistributionBin,
  DustGuaranteeTier,
  DustInventoryRankEntry,
  DustInventoryRankRequest,
  DustInventoryRankResult,
  DustPairOptionResult,
  DustRerollRequest,
  DustRerollResult,
  ElixirAnalysisRequest,
  ElixirAnalysisResult,
  ElixirOptionResult,
  EnhanceStrategyConfig,
  EnhanceStrategyPreset,
  FarmingChannelConfig,
  FarmingCheckpointPoint,
  FarmingEvolutionRequest,
  FarmingEvolutionResult,
  FarmingRoiCompareEntry,
  FarmingRoiCompareRequest,
  FarmingRoiCompareResult,
  FarmingSolverMode,
  FarmingStartMode,
  GeneratorMode,
  GeneratorRollTierPolicy,
  GeneratedArtifactOutput,
  ProjectionActorSpec,
  ProjectionArtifactInput,
  ProjectionEvaluationContext,
  ProjectionProgress,
  QuantileSummary,
  SeededRng,
  SlotWeaknessDiagnosis,
  SubstatBaseRollInfo,
  UpgradeAllocationOutcome,
  UpgradeCheckpointAdvice,
  UpgradeDecisionRequest,
  UpgradeDecisionResult,
  WeightedValue,
} from './types';
