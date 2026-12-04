import {
  computeMultiplierDiff,
  evaluateTimeline,
  optimizeArtifacts,
  type ArtifactOptimizeResult,
  type FastArtifactPiece,
  type OptimizerCandidate,
  type OptimizerProgress,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactItem,
  ArtifactSetDefinition,
  Build,
  DamageCalculatorDocument,
  DamageResult,
  Project,
  StatKey,
} from '@leyline/schema';
import { calculatorCritProject, prepareCalculatorEvaluationProject } from '../calculator/evaluation-project';

function readArtifactMainValue(item: AccountArtifact, main: Build['artifactMain']): number | undefined {
  return item.real ? main?.[item.real.rarity]?.[item.real.mainStat]?.[item.real.level] : item.attack;
}

function toCalculationArtifact(item: ArtifactItem): Build['artifacts'][number] {
  return { ...item, inventory: null, sourceRefs: [] };
}
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
} from './types';

const MAX_TOP_K = 10;

export interface FilterOptimizationCandidatesParams {
  inventory: readonly AccountArtifact[];
  artifactMain: Build['artifactMain'];
  filter?: OptimizerInventoryFilter;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
}

export interface FilteredOptimizationCandidate {
  fastPiece: FastArtifactPiece;
  item: AccountArtifact;
}

export interface RunArtifactOptimizationParams {
  document: DamageCalculatorDocument;
  inventory: readonly AccountArtifact[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  artifactMain?: Build['artifactMain'];
  options: ArtifactOptimizationOptions;
}

export interface ArtifactOptimizationCallbacks {
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

function emptyStats(): ArtifactOptimizeResult['stats'] {
  return {
    evaluated: 0,
    pruned: 0,
    elapsedMs: 0,
    usPerEval: 0,
    patternCount: 0,
  };
}

function resolveCandidatePanel(
  real: DamageResult | undefined,
  fallback: OptimizerCandidate['panel'],
): OptimizerCandidate['panel'] {
  const stats = real?.panel.stats;
  if (!stats) return { ...fallback };
  const read = (value: number | null | undefined, defaultValue: number) =>
    value != null && Number.isFinite(value) ? value : defaultValue;
  return {
    hp: read(stats.hp, fallback.hp),
    attack: read(stats.attack, fallback.attack),
    defense: read(stats.defense, fallback.defense),
    elementalMastery: read(stats.elementalMastery, fallback.elementalMastery),
    energyRecharge: read(stats.energyRecharge, fallback.energyRecharge),
    critRate: read(stats.critRate, fallback.critRate),
    critDamage: read(stats.critDamage, fallback.critDamage),
  };
}

/**
 * Filter account artifacts against inventory criteria and convert each eligible piece
 * into a numeric `FastArtifactPiece` using the canonical main-stat lookup table.
 */
export function filterOptimizationCandidates(
  params: FilterOptimizationCandidatesParams,
): FilteredOptimizationCandidate[] {
  const { inventory, artifactMain, filter } = params;
  const equippedByOthersSet = new Set(params.equippedByOthersIds ?? []);
  const favoriteSet = new Set(params.favoriteIds ?? []);
  const seenIds = new Set<string>();
  const mainStats = filter?.mainStats;

  const candidates: FilteredOptimizationCandidate[] = [];

  for (const item of inventory) {
    if (seenIds.has(item.id)) continue;
    if (item.mona?.setIdentityPending) continue;
    const real = item.real;
    if (!real) continue;

    if (filter?.minLevel !== undefined && real.level < filter.minLevel) continue;
    if (filter?.fiveStarOnly && real.rarity < 5) continue;
    if (filter?.excludeEquippedByOthers && equippedByOthersSet.has(item.id)) continue;
    if (filter?.favoritesOnly && !favoriteSet.has(item.id)) continue;

    if (mainStats) {
      let allowedMains: readonly StatKey[] | undefined;
      if (real.slot === 'sands') allowedMains = mainStats.sands;
      else if (real.slot === 'goblet') allowedMains = mainStats.goblet;
      else if (real.slot === 'circlet') allowedMains = mainStats.circlet;

      if (allowedMains && allowedMains.length > 0 && !allowedMains.includes(real.mainStat)) {
        continue;
      }
    }

    const mainValue = artifactMain[real.rarity] ? readArtifactMainValue(item, artifactMain) : undefined;
    if (mainValue === undefined || !Number.isFinite(mainValue)) continue;

    seenIds.add(item.id);
    candidates.push({
      item,
      fastPiece: {
        id: item.id,
        setId: real.setId,
        slot: real.slot,
        mainStat: real.mainStat,
        mainValue,
        substats: real.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
      },
    });
  }

  return candidates;
}

/**
 * Run expected-damage artifact optimization on a calculator document, then canonically
 * re-evaluate the Top-K candidates via `evaluateTimeline` and compute `multiplierDiff`.
 */
export function runArtifactOptimization(
  params: RunArtifactOptimizationParams,
  callbacks?: ArtifactOptimizationCallbacks,
): ArtifactOptimizationResult {
  const recordId = params.document.recordId;
  if (!recordId) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '缺少待优化的伤害记录。',
    };
  }

  const actorId = params.actorId ?? params.document.actorId;
  const origActor = params.document.project.candidate.actors.find(entry => entry.id === actorId);
  const origBuild = origActor?.build;
  if (!origActor || !origBuild) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '目标角色缺少配装数据。',
    };
  }

  if (callbacks?.shouldAbort?.()) {
    return {
      status: 'aborted',
      baselineDamage: null,
      candidates: [],
      stats: emptyStats(),
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      message: '优化已取消。',
    };
  }

  // Strictly enforce expected-damage mode regardless of the calculator's current crit toggle.
  const expectedProject = calculatorCritProject(params.document.project, recordId, 'expected');
  const expectedDocument: DamageCalculatorDocument = {
    ...params.document,
    project: expectedProject,
    ...(params.document.baseline
      ? { baseline: calculatorCritProject(params.document.baseline, recordId, 'expected') }
      : {}),
  };

  const preparedBaseline = prepareCalculatorEvaluationProject(expectedDocument.project, actorId, recordId);
  const baselineProject = calculatorCritProject(preparedBaseline, recordId, 'expected');
  const baselineEval = evaluateTimeline(baselineProject);
  const baselinePoint = baselineEval.points.find(point => point.id === recordId);
  const baselineReal = baselinePoint?.real;
  const baselineDamage = baselinePoint?.value != null && Number.isFinite(baselinePoint.value)
    ? baselinePoint.value
    : null;

  const artifactMain = params.artifactMain ?? origBuild.artifactMain;
  const filtered = filterOptimizationCandidates({
    inventory: params.inventory,
    artifactMain,
    filter: params.options.filter,
    equippedByOthersIds: params.equippedByOthersIds,
    favoriteIds: params.favoriteIds,
  });

  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const set of origBuild.sets) {
    setMap.set(set.id, set);
  }
  for (const set of params.candidateSets) {
    setMap.set(set.id, set);
  }
  const mergedSets = [...setMap.values()];

  const rawTopK = params.options.topK;
  const topK = Math.min(
    MAX_TOP_K,
    Math.max(1, Math.floor(Number.isFinite(rawTopK) ? (rawTopK as number) : MAX_TOP_K)),
  );

  const optimizeResult = optimizeArtifacts({
    project: baselineProject,
    actorId,
    recordId,
    candidateSets: mergedSets,
    inventory: filtered.map(entry => entry.fastPiece),
    setConstraint: params.options.setConstraint,
    ...(params.options.statConstraints ? { statConstraints: params.options.statConstraints } : {}),
    ...(params.options.searchMode ? { searchMode: params.options.searchMode } : {}),
    ...(params.options.prefilterLimitPerBucket !== undefined
      ? { prefilterLimitPerBucket: params.options.prefilterLimitPerBucket }
      : {}),
    topK,
    ...(callbacks?.onProgress ? { onProgress: callbacks.onProgress } : {}),
    ...(callbacks?.shouldAbort ? { shouldAbort: callbacks.shouldAbort } : {}),
  });

  if (optimizeResult.status !== 'completed') {
    return {
      status: optimizeResult.status,
      baselineDamage,
      candidates: [],
      stats: optimizeResult.stats,
      candidatePieceCount: filtered.length,
      hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
      ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
    };
  }

  const itemById = new Map<string, AccountArtifact>(filtered.map(entry => [entry.item.id, entry.item]));
  const candidateViews: OptimizationCandidateView[] = [];

  for (const candidate of optimizeResult.candidates.slice(0, topK)) {
    const pieces: AccountArtifact[] = [];
    let valid = true;
    for (const fastPiece of candidate.pieces) {
      const original = itemById.get(fastPiece.id);
      if (!original?.real) {
        valid = false;
        break;
      }
      pieces.push(original);
    }
    if (!valid) continue;

    const candidateArtifacts = pieces.map(item => toCalculationArtifact(item.real!));
    const candidateSetIds = [...new Set(candidate.pieces.map(piece => piece.setId).filter(id => id !== 'none'))];
    const candidateSets = candidateSetIds.flatMap(id => {
      const set = setMap.get(id);
      return set ? [set] : [];
    });

    const candidateActors = baselineProject.candidate.actors.map(entry => {
      if (entry.id !== actorId || !entry.build) return entry;
      const { theoreticalSetSlots: _omitted, ...cleanBuild } = entry.build;
      const nextBuild: Build = {
        ...cleanBuild,
        artifacts: candidateArtifacts,
        sets: candidateSets,
      };
      return {
        ...entry,
        build: nextBuild,
      };
    });

    const rawCandidateProject: Project = {
      ...baselineProject,
      candidate: {
        ...baselineProject.candidate,
        actors: candidateActors,
      },
    };
    const preparedCandidate = prepareCalculatorEvaluationProject(rawCandidateProject, actorId, recordId);
    const candidateProject = calculatorCritProject(preparedCandidate, recordId, 'expected');
    const candidateEval = evaluateTimeline(candidateProject);
    const candidatePoint = candidateEval.points.find(point => point.id === recordId);
    const candidateReal = candidatePoint?.real;
    const expectedDamage = candidatePoint?.value != null && Number.isFinite(candidatePoint.value)
      ? candidatePoint.value
      : candidate.score;

    const delta = baselineDamage !== null ? expectedDamage - baselineDamage : null;
    const deltaPercent = baselineDamage !== null && Math.abs(baselineDamage) > 1e-12
      ? (expectedDamage - baselineDamage) / baselineDamage
      : null;
    const multiplierDiff = computeMultiplierDiff(baselineReal, candidateReal);
    const key = candidate.pieces.map(piece => piece.id).join('|');

    candidateViews.push({
      rank: 0,
      key,
      pieces,
      fastPieces: candidate.pieces,
      setCounts: { ...candidate.setCounts },
      expectedDamage,
      baselineDamage,
      delta,
      deltaPercent,
      panel: resolveCandidatePanel(candidateReal, candidate.panel),
      multiplierDiff,
    });
  }

  candidateViews.sort((a, b) =>
    b.expectedDamage - a.expectedDamage
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (let i = 0; i < candidateViews.length; i++) {
    candidateViews[i].rank = i + 1;
  }

  return {
    status: candidateViews.length > 0 ? 'completed' : 'infeasible',
    baselineDamage,
    candidates: candidateViews,
    stats: optimizeResult.stats,
    candidatePieceCount: filtered.length,
    hasNonMonotonicWarning: optimizeResult.hasNonMonotonicWarning,
    ...(optimizeResult.message !== undefined ? { message: optimizeResult.message } : {}),
  };
}
