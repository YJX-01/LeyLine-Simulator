import { projectSchema, type Project, type StatKey } from '@leyline/schema';
import {
  createFastTeamArtifactEvaluator,
  type FastActorStatOverride,
  type PanelConstraintMode,
} from '../fast-evaluator';
import {
  buildPreparedPieces,
  canSatisfySetConstraint,
  hasAnyConstraint,
  optimizeArtifacts,
} from './bnb-search';
import {
  countDisjointInPool,
  runJointDisjointSearch,
} from './team-conflict-search';
import {
  TeamTopKMinHeap,
  buildActorOverridesFrom,
  hasAllFiveSlots,
  hasPieceCollision,
  inferFixedSetConstraint,
  mergePoolCandidates,
  type PooledActorCandidate,
  type SingleActorPassParams,
  type SingleActorPassResult,
  type TeamActorSpec,
  type TeamPoolPassContext,
  type TeamSearchCounters,
} from './team-pool';
import {
  DEFAULT_TOP_K,
  type OptimizerProgress,
  type OptimizerSetConstraint,
  type TeamArtifactOptimizeRequest,
  type TeamArtifactOptimizeResult,
  type TeamOptimizerCandidate,
} from './types';

function runSingleActorPoolPass(
  ctx: TeamPoolPassContext,
  params: SingleActorPassParams,
): SingleActorPassResult {
  const { dataset, options, callbacks, state } = ctx;
  const spec = dataset.specs[params.actorIdx];
  const { stepStartRatio, stepSpanRatio, phaseLabel } = params.timing;
  const res = optimizeArtifacts({
    project: dataset.baseProject,
    actorId: spec.actorId,
    recordIds: dataset.recordIds,
    candidateSets: dataset.candidateSets,
    inventory: params.inventory,
    setConstraint: spec.setConstraint,
    statConstraints: spec.statConstraints,
    forceCritMode: options.forceCritMode,
    panelConstraintMode: options.panelConstraintMode,
    actorOverrides: params.overrides,
    searchMode: options.searchMode,
    prefilterLimitPerBucket: options.prefilterLimitPerBucket,
    topK: params.actorTopK,
    shouldAbort: callbacks.shouldAbort,
    onProgress: callbacks.hasProgressListener
      ? progress => {
          callbacks.emitProgress({
            evaluated: state.counters.evaluated + progress.evaluated,
            pruned: state.counters.pruned + progress.pruned,
            estimatedTotal: Math.max(1, state.counters.evaluated + progress.estimatedTotal),
            ratio: Math.min(0.75, stepStartRatio + progress.ratio * stepSpanRatio),
            bestScore: progress.bestScore,
            phase: phaseLabel,
          });
        }
      : undefined,
  });
  state.counters.evaluated += res.stats.evaluated;
  state.counters.pruned += res.stats.pruned;
  if (res.status === 'aborted') {
    state.counters.aborted = true;
    return { status: 'aborted', candidates: [], message: res.message };
  }
  if (res.status === 'unsupported') {
    return { status: 'unsupported', candidates: [], message: res.message };
  }
  return {
    status: res.status,
    candidates: mergePoolCandidates(
      state.pools[params.actorIdx],
      res.candidates,
      state.availableSetIds,
      state.statIndexByKey,
      state.statCount,
      params.protectionLevel ?? 0,
    ),
    message: res.message,
  };
}

function runYieldPassIfShort(
  ctx: TeamPoolPassContext,
  actorIdx: number,
  forbiddenIds: ReadonlySet<string>,
  minCount: number,
  actorTopK: number,
  overrides: Record<string, FastActorStatOverride> | undefined,
  stepStartRatio: number,
  stepSpanRatio: number,
  requireFiveSlots: boolean,
): void {
  if (countDisjointInPool(ctx.state.pools[actorIdx], forbiddenIds) >= minCount) return;
  const filtered = ctx.dataset.inventory.filter(piece => !forbiddenIds.has(piece.id));
  if (requireFiveSlots ? !hasAllFiveSlots(filtered) : filtered.length < 5) return;
  runSingleActorPoolPass(ctx, {
    actorIdx,
    inventory: filtered,
    actorTopK,
    overrides,
    timing: { stepStartRatio, stepSpanRatio, phaseLabel: 'contention-yield' },
    protectionLevel: 1,
  });
}

function runContentionYieldPass(
  ctx: TeamPoolPassContext,
  currentBest: readonly (PooledActorCandidate | null)[],
  unconstrainedBest: readonly (PooledActorCandidate | null)[],
): void {
  const { dataset, options, state } = ctx;
  const actorCount = dataset.specs.length;
  const yieldMinCount = Math.min(options.topK, 4);
  const primaryTopK = Math.max(2, Math.min(Math.max(options.topK, 4), options.perActorPoolSize, 8));
  const extraTopK = Math.max(2, Math.min(options.topK, 4));

  for (let i = 0; i < actorCount; i++) {
    const selfBest = unconstrainedBest[i];
    if (!selfBest) continue;
    const collidingTeammates: number[] = [];
    const allOtherBestIds = new Set<string>();
    for (let j = 0; j < actorCount; j++) {
      if (j === i || !unconstrainedBest[j]) continue;
      const otherIds = new Set(unconstrainedBest[j]!.pieceIds);
      if (hasPieceCollision(selfBest.pieces, otherIds)) collidingTeammates.push(j);
      for (const id of otherIds) allOtherBestIds.add(id);
    }
    if (collidingTeammates.length === 0) continue;

    const yieldOverrides = buildActorOverridesFrom(dataset.specs, unconstrainedBest, currentBest, i);
    runYieldPassIfShort(ctx, i, allOtherBestIds, yieldMinCount, primaryTopK, yieldOverrides, 0.36, 0.04, false);
    if (state.counters.aborted) break;
    if (actorCount < 3) continue;

    const allOtherCurrentIds = new Set<string>();
    for (let j = 0; j < actorCount; j++) {
      if (j === i || !currentBest[j]) continue;
      for (const id of currentBest[j]!.pieceIds) allOtherCurrentIds.add(id);
    }
    if (allOtherCurrentIds.size > 0) {
      const currentOverrides = buildActorOverridesFrom(dataset.specs, currentBest, unconstrainedBest, i);
      runYieldPassIfShort(ctx, i, allOtherCurrentIds, yieldMinCount, extraTopK, currentOverrides, 0.37, 0.02, true);
      if (state.counters.aborted) break;
    }

    const peelForbidden = new Set<string>(allOtherBestIds);
    for (let tier = 1; tier < actorCount - 1 && !state.counters.aborted; tier++) {
      let tierChoice: PooledActorCandidate | undefined;
      for (const cand of state.pools[i].values()) {
        if (!hasPieceCollision(cand.pieces, peelForbidden)) {
          if (!tierChoice || cand.phase1Score > tierChoice.phase1Score) tierChoice = cand;
        }
      }
      if (!tierChoice) break;
      for (const id of tierChoice.pieceIds) peelForbidden.add(id);
      runYieldPassIfShort(ctx, i, peelForbidden, yieldMinCount, extraTopK, yieldOverrides, 0.38, 0.02, true);
    }
    if (state.counters.aborted) break;

    for (const j of collidingTeammates) {
      runYieldPassIfShort(ctx, i, new Set(unconstrainedBest[j]!.pieceIds), yieldMinCount, extraTopK, yieldOverrides, 0.38, 0.02, false);
      if (state.counters.aborted) break;
    }
  }
}

function collectTeamCandidatePools(
  ctx: TeamPoolPassContext,
): { status: TeamArtifactOptimizeResult['status']; message?: string } {
  const { dataset, options, callbacks, state, maxRounds } = ctx;
  const actorCount = dataset.specs.length;
  const phase1StepSpan = 0.72 / Math.max(1, maxRounds * actorCount);
  const currentBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);
  const unconstrainedBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);

  for (let round = 0; round < maxRounds; round++) {
    state.counters.roundsCompleted = round + 1;
    let roundChanged = false;
    const roundReserved = round === 0 ? new Set<string>() : null;

    for (let i = 0; i < actorCount; i++) {
      if (callbacks.shouldAbort?.()) {
        state.counters.aborted = true;
        break;
      }
      const stepStart = (round * actorCount + i) * phase1StepSpan;
      const overrides = buildActorOverridesFrom(dataset.specs, currentBest, currentBest, i);
      const pass = runSingleActorPoolPass(ctx, {
        actorIdx: i,
        inventory: dataset.inventory,
        actorTopK: options.perActorPoolSize,
        overrides,
        timing: { stepStartRatio: stepStart, stepSpanRatio: phase1StepSpan * 0.75, phaseLabel: `coordinate-round-${round + 1}` },
      });
      if (state.counters.aborted) break;
      if (pass.status === 'unsupported') return { status: 'unsupported', message: pass.message };
      if (round === 0 && state.pools[i].size === 0) {
        return {
          status: 'infeasible',
          message: pass.message ?? `角色 ${dataset.specs[i].actorId} 无法找到满足套装与面板约束的圣遗物组合。`,
        };
      }
      if (round === 0 && pass.candidates[0]) unconstrainedBest[i] = pass.candidates[0];

      const forbiddenIds = new Set<string>(roundReserved ?? []);
      if (!roundReserved) {
        for (let j = 0; j < actorCount; j++) {
          if (j === i || !currentBest[j]) continue;
          for (const id of currentBest[j]!.pieceIds) forbiddenIds.add(id);
        }
      }

      let bestDisjoint = pass.candidates.find(cand => !hasPieceCollision(cand.pieces, forbiddenIds));
      if (!bestDisjoint && forbiddenIds.size > 0) {
        const filteredInventory = dataset.inventory.filter(piece => !forbiddenIds.has(piece.id));
        if (filteredInventory.length >= 5) {
          const fallback = runSingleActorPoolPass(ctx, {
            actorIdx: i,
            inventory: filteredInventory,
            actorTopK: Math.max(options.topK, Math.min(options.perActorPoolSize, DEFAULT_TOP_K)),
            overrides,
            timing: { stepStartRatio: stepStart + phase1StepSpan * 0.75, stepSpanRatio: phase1StepSpan * 0.25, phaseLabel: `coordinate-fallback-${round + 1}` },
            protectionLevel: 1,
          });
          if (state.counters.aborted) break;
          bestDisjoint = fallback.candidates[0];
        }
      }

      const nextChoice = bestDisjoint ?? pass.candidates[0] ?? currentBest[i];
      if (nextChoice && nextChoice.key !== currentBest[i]?.key) {
        currentBest[i] = nextChoice;
        roundChanged = true;
      }
      if (roundReserved && nextChoice) {
        for (const id of nextChoice.pieceIds) roundReserved.add(id);
      }
    }

    // Symmetric yield pass after Round 1 keeps Phase 2 independent of actor input order.
    if (round === 0 && !state.counters.aborted) {
      runContentionYieldPass(ctx, currentBest, unconstrainedBest);
    }
    if (state.counters.aborted) return { status: 'aborted', message: '优化已取消。' };
    if (round > 0 && !roundChanged) break;
  }

  return { status: 'completed' };
}

function collectReverseDisjointFallback(
  ctx: TeamPoolPassContext,
  actorIds: readonly string[],
): void {
  const { dataset, options, callbacks, state } = ctx;
  const actorCount = dataset.specs.length;
  const reverseReserved = new Set<string>();
  const reverseBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);
  for (let i = actorCount - 1; i >= 0; i--) {
    if (callbacks.shouldAbort?.()) {
      state.counters.aborted = true;
      break;
    }
    const filteredInventory = dataset.inventory.filter(piece => !reverseReserved.has(piece.id));
    if (filteredInventory.length < 5) break;
    const overrides: Record<string, FastActorStatOverride> = {};
    let overrideCount = 0;
    for (let j = actorCount - 1; j > i; j--) {
      const picked = reverseBest[j];
      if (!picked) continue;
      overrides[actorIds[j]] = { setCounts: picked.comboCounts, statTotals: picked.vec };
      overrideCount++;
    }
    const pass = runSingleActorPoolPass(ctx, {
      actorIdx: i,
      inventory: filteredInventory,
      actorTopK: Math.max(options.topK, 8),
      overrides: overrideCount > 0 ? overrides : undefined,
      timing: { stepStartRatio: 0.75, stepSpanRatio: 0.1, phaseLabel: 'reverse-disjoint-fallback' },
      protectionLevel: 2,
    });
    if (state.counters.aborted || pass.candidates.length === 0) break;
    reverseBest[i] = pass.candidates[0];
    for (const id of pass.candidates[0].pieceIds) reverseReserved.add(id);
  }
}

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
