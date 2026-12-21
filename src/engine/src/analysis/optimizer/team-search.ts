import { projectSchema, type Project, type StatKey } from '@leyline/schema';
import {
  createFastTeamArtifactEvaluator,
  type PanelConstraintMode,
} from '../fast-evaluator';
import { optimizeArtifacts } from './bnb-search';
import { buildPreparedPieces, canSatisfySetConstraint, hasAnyConstraint } from './constraints';
import {
  type TeamActorSpec,
  type TeamPoolPassContext,
  type TeamSearchCounters,
} from './team-candidate-pool';
import {
  collectReverseDisjointFallback,
  collectTeamCandidatePools,
} from './team-contention-yield';
import { runJointDisjointSearch } from './team-conflict-search';
import {
  inferFixedSetConstraint,
  TeamTopKMinHeap,
  type PooledActorCandidate,
} from './team-search-helpers';
import type {
  OptimizerProgress,
  OptimizerSetConstraint,
  TeamArtifactOptimizeRequest,
  TeamArtifactOptimizeResult,
  TeamOptimizerCandidate,
} from './types';

export { inferFixedSetConstraint };

const DEFAULT_TEAM_TOP_K = 5;
const DEFAULT_COORDINATE_ROUNDS = 2;

function resolveUniqueActorSpecs(
  request: TeamArtifactOptimizeRequest,
  baseProject: Project,
  resolvedConstraints: Record<string, OptimizerSetConstraint>,
): { specs: TeamActorSpec[] } | { error: string } {
  const setPreset = request.setPreset ?? 'fixed-existing-sets';
  const specs: TeamActorSpec[] = [];
  const seenActorIds = new Set<string>();

  for (const spec of request.actors) {
    if (seenActorIds.has(spec.actorId)) continue;
    seenActorIds.add(spec.actorId);
    const actor = baseProject.candidate.actors.find(entry => entry.id === spec.actorId);
    if (!actor?.build) {
      return { error: `角色 ${spec.actorId} 缺少有效配装，无法参与联合优化。` };
    }
    const setConstraint = spec.setConstraint
      ?? (setPreset === 'fixed-existing-sets' ? inferFixedSetConstraint(actor.build) : { mode: 'any' });
    resolvedConstraints[spec.actorId] = setConstraint;
    specs.push({
      actorId: spec.actorId,
      build: actor.build,
      setConstraint,
      statConstraints: hasAnyConstraint(spec.statConstraints) ? spec.statConstraints : undefined,
    });
  }
  return { specs };
}

function runSingleActorDelegation(
  request: TeamArtifactOptimizeRequest,
  baseProject: Project,
  single: TeamActorSpec,
  topK: number,
  forceCritMode: NonNullable<TeamArtifactOptimizeRequest['forceCritMode']>,
  panelConstraintMode: PanelConstraintMode,
): Omit<TeamArtifactOptimizeResult, 'resolvedConstraints' | 'stats'> & {
  evaluated: number;
  pruned: number;
} {
  const singleResult = optimizeArtifacts({
    project: baseProject,
    actorId: single.actorId,
    recordIds: request.recordIds,
    candidateSets: request.candidateSets,
    inventory: request.inventory,
    setConstraint: single.setConstraint,
    statConstraints: single.statConstraints,
    forceCritMode,
    panelConstraintMode,
    searchMode: request.searchMode,
    prefilterLimitPerBucket: request.prefilterLimitPerBucket,
    topK,
    onProgress: request.onProgress,
    shouldAbort: request.shouldAbort,
  });
  const candidates: TeamOptimizerCandidate[] = singleResult.candidates.map(cand => ({
    score: cand.score,
    actors: [{
      actorId: single.actorId,
      pieces: cand.pieces,
      setCounts: cand.setCounts,
      panel: cand.panel,
    }],
  }));
  return {
    status: singleResult.status,
    candidates,
    evaluated: singleResult.stats.evaluated,
    pruned: singleResult.stats.pruned,
    hasNonMonotonicWarning: singleResult.hasNonMonotonicWarning,
    ...(singleResult.message !== undefined ? { message: singleResult.message } : {}),
  };
}

function createResultBuilder(
  startMs: number,
  resolvedConstraints: Record<string, OptimizerSetConstraint>,
) {
  return (
    status: TeamArtifactOptimizeResult['status'],
    candidates: TeamOptimizerCandidate[],
    counters: TeamSearchCounters,
    hasNonMonotonicWarning: boolean,
    message?: string,
  ): TeamArtifactOptimizeResult => {
    const elapsedMs = Math.max(0, Date.now() - startMs);
    const usPerEval = counters.evaluated > 0 && elapsedMs > 0 ? (elapsedMs * 1000) / counters.evaluated : 0;
    return {
      status,
      candidates,
      resolvedConstraints,
      stats: {
        evaluated: counters.evaluated,
        pruned: counters.pruned,
        elapsedMs,
        usPerEval,
        rounds: counters.roundsCompleted,
      },
      hasNonMonotonicWarning,
      ...(message !== undefined ? { message } : {}),
    };
  };
}

function checkTeamInventoryFeasibility(
  inventory: TeamArtifactOptimizeRequest['inventory'],
  statKeys: readonly StatKey[],
  specs: readonly TeamActorSpec[],
): string | null {
  const preparedBySlot = buildPreparedPieces(inventory, statKeys);
  for (let s = 0; s < 5; s++) {
    if (preparedBySlot[s].length < specs.length) {
      return '库存圣遗物数量不足以同时为所选队员分配不冲突的完整五件套。';
    }
  }
  for (const spec of specs) {
    if (!canSatisfySetConstraint(preparedBySlot, spec.setConstraint)) {
      return `角色 ${spec.actorId} 的可用圣遗物不足以满足指定套装要求。`;
    }
  }
  return null;
}

function resolvePoolBudget(actorCount: number, topK: number, request: TeamArtifactOptimizeRequest) {
  const defaultPoolSize = actorCount === 2 ? 24 : actorCount === 3 ? 16 : 12;
  const perActorPoolSize = Math.max(
    Math.min(Math.max(topK, 8), 32),
    Math.min(48, Math.floor(Number.isFinite(request.perActorPoolSize) ? (request.perActorPoolSize as number) : defaultPoolSize)),
  );
  const maxRounds = Math.max(
    1,
    Math.min(4, Math.floor(Number.isFinite(request.maxCoordinateRounds) ? (request.maxCoordinateRounds as number) : DEFAULT_COORDINATE_ROUNDS)),
  );
  const maxPoolPerCombo = actorCount >= 4
    ? Math.min(Math.max(perActorPoolSize * 2, 20), 24)
    : Math.max(perActorPoolSize * 2, 32);
  return { perActorPoolSize, maxRounds, maxPoolPerCombo };
}

/**
 * Jointly optimize non-overlapping 5-piece artifact loadouts across multiple team members
 * for a shared set of timeline damage records.
 *
 * - Default preset `'fixed-existing-sets'` locks each member's current 2pc/4pc set bonuses.
 * - Single-actor requests delegate directly to `optimizeArtifacts` for exact parity.
 * - Multi-actor requests run iterative coordinate ascent with conflict-free fallbacks,
 *   followed by exact disjoint team-level branch-and-bound on a shared multi-actor runtime.
 */
export function optimizeTeamArtifacts(request: TeamArtifactOptimizeRequest): TeamArtifactOptimizeResult {
  const startMs = Date.now();
  const topK = Math.max(1, Math.floor(Number.isFinite(request.topK) ? (request.topK as number) : DEFAULT_TEAM_TOP_K));
  const forceCritMode = request.forceCritMode ?? 'expected';
  const panelConstraintMode: PanelConstraintMode = request.panelConstraintMode ?? 'static';
  const resolvedConstraints: Record<string, OptimizerSetConstraint> = {};
  const makeResult = createResultBuilder(startMs, resolvedConstraints);
  const counters: TeamSearchCounters = { evaluated: 0, pruned: 0, roundsCompleted: 0, aborted: false };

  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], counters, false, '优化已取消。');
  }
  const parsed = projectSchema.safeParse(request.project);
  if (!parsed.success) {
    return makeResult('unsupported', [], counters, false, '当前项目数据无效，无法执行联合优化。');
  }
  const baseProject = parsed.data;

  const specRes = resolveUniqueActorSpecs(request, baseProject, resolvedConstraints);
  if ('error' in specRes) {
    return makeResult('unsupported', [], counters, false, specRes.error);
  }
  const uniqueSpecs = specRes.specs;
  if (uniqueSpecs.length === 0) {
    return makeResult('infeasible', [], counters, false, '请至少选择一名参与优化的角色。');
  }
  if (request.recordIds.length === 0) {
    return makeResult('infeasible', [], counters, false, '请至少选择一条目标伤害记录。');
  }

  if (uniqueSpecs.length === 1) {
    const res = runSingleActorDelegation(request, baseProject, uniqueSpecs[0], topK, forceCritMode, panelConstraintMode);
    return makeResult(
      res.status,
      res.candidates,
      { evaluated: res.evaluated, pruned: res.pruned, roundsCompleted: 1, aborted: false },
      res.hasNonMonotonicWarning,
      res.message,
    );
  }

  const actorCount = uniqueSpecs.length;
  const actorIds = uniqueSpecs.map(spec => spec.actorId);
  const teamHandle = createFastTeamArtifactEvaluator({
    project: baseProject,
    actorIds,
    recordIds: request.recordIds,
    candidateSets: request.candidateSets,
    forceCritMode,
    panelConstraintMode,
  });
  if (!teamHandle) {
    return makeResult('unsupported', [], counters, false, '当前目标伤害集暂不支持队伍联合快速优化。');
  }

  const statKeys = teamHandle.statKeys;
  const statCount = statKeys.length;
  const statIndexByKey = new Map<StatKey, number>(statKeys.map((key, idx) => [key, idx]));
  const hasNonMonotonicWarning = teamHandle.hasNonMonotonicWarning;

  const feasibilityError = checkTeamInventoryFeasibility(request.inventory, statKeys, uniqueSpecs);
  if (feasibilityError) {
    return makeResult('infeasible', [], counters, hasNonMonotonicWarning, feasibilityError);
  }

  let maxProgressRatio = 0;
  const emitProgress = (progress: OptimizerProgress): void => {
    if (!request.onProgress) return;
    const nextRatio = Number.isFinite(progress.ratio) ? Math.min(1, progress.ratio) : maxProgressRatio;
    maxProgressRatio = Math.max(maxProgressRatio, nextRatio);
    request.onProgress({ ...progress, ratio: maxProgressRatio });
  };

  const { perActorPoolSize, maxRounds, maxPoolPerCombo } = resolvePoolBudget(actorCount, topK, request);
  const pools: Map<string, PooledActorCandidate>[] = Array.from({ length: actorCount }, () => new Map());
  const poolCtx: TeamPoolPassContext = {
    dataset: { baseProject, recordIds: request.recordIds, candidateSets: request.candidateSets, inventory: request.inventory, specs: uniqueSpecs },
    options: {
      forceCritMode,
      panelConstraintMode,
      searchMode: request.searchMode,
      prefilterLimitPerBucket: request.prefilterLimitPerBucket,
      topK,
      perActorPoolSize,
    },
    callbacks: { hasProgressListener: Boolean(request.onProgress), emitProgress, shouldAbort: request.shouldAbort },
    state: { pools, statIndexByKey, statCount, availableSetIds: teamHandle.availableSetIds, counters },
    maxRounds,
  };

  const phase1 = collectTeamCandidatePools(poolCtx);
  if (phase1.status !== 'completed') {
    return makeResult(phase1.status, [], counters, hasNonMonotonicWarning, phase1.message);
  }

  const searchInput = {
    pools,
    maxPoolPerCombo,
    target: {
      teamHandle,
      actorIds,
      statCount,
      topK,
      leafConstraints: panelConstraintMode === 'hit' ? uniqueSpecs.map(spec => spec.statConstraints) : undefined,
    },
    controls: {
      canPruneByBounds: !hasNonMonotonicWarning,
      counters,
      emitProgress: request.onProgress ? emitProgress : undefined,
      shouldAbort: request.shouldAbort,
    },
  };

  const heap = new TeamTopKMinHeap(topK);
  let found = runJointDisjointSearch(searchInput, heap);
  if (!found && !counters.aborted) {
    collectReverseDisjointFallback(poolCtx, actorIds);
    if (!counters.aborted) {
      found = runJointDisjointSearch(searchInput, heap);
    }
  }
  if (counters.aborted) {
    return makeResult('aborted', heap.toSortedDescending(actorIds), counters, hasNonMonotonicWarning, '优化已取消。');
  }

  const candidates = heap.toSortedDescending(actorIds);
  emitProgress({
    evaluated: counters.evaluated,
    pruned: counters.pruned,
    estimatedTotal: Math.max(1, counters.evaluated),
    ratio: 1,
    bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
    phase: 'completed',
  });
  if (candidates.length === 0) {
    return makeResult('infeasible', [], counters, hasNonMonotonicWarning, '库存圣遗物不足以同时为所选队员分配不冲突的完整五件套。');
  }
  const warningMessage = hasNonMonotonicWarning
    ? '检测到非单调效果，队伍联合搜索已自动关闭上界剪枝以保证精确结果。'
    : undefined;
  return makeResult('completed', candidates, counters, hasNonMonotonicWarning, warningMessage);
}
