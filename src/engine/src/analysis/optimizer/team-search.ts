import {
  projectSchema,
  type Build,
  type StatKey,
} from '@leyline/schema';
import {
  createFastTeamArtifactEvaluator,
  type FastActorStatOverride,
  type FastArtifactPiece,
  type OptimizerStatConstraints,
  type PanelConstraintMode,
} from '../fast-evaluator';
import { optimizeArtifacts } from './bnb-search';
import { buildPreparedPieces, canSatisfySetConstraint, countSets, hasAnyConstraint } from './constraints';
import {
  TeamTopKMinHeap,
  accumulatePiecesVec,
  canonicalPiecesKey,
  comboCountsKey,
  computePoolSuperVector,
  hasPieceCollision,
  inferFixedSetConstraint,
  resolveActiveComboCounts,
  selectBoundedPoolItems,
  type CandidateProtectionLevel,
  type PooledActorCandidate,
} from './team-search-helpers';
import {
  BOUND_TOLERANCE,
  DEFAULT_TOP_K,
  PROGRESS_INTERVAL_MASK,
  SLOT_INDEX_MAP,
  type OptimizerCandidate,
  type OptimizerProgress,
  type OptimizerSetConstraint,
  type TeamArtifactOptimizeRequest,
  type TeamArtifactOptimizeResult,
  type TeamOptimizerCandidate,
} from './types';

export { inferFixedSetConstraint };

const DEFAULT_TEAM_TOP_K = 5;
const DEFAULT_COORDINATE_ROUNDS = 2;

function hasAllFiveSlots(pieces: readonly FastArtifactPiece[]): boolean {
  let mask = 0;
  for (let i = 0; i < pieces.length; i++) {
    const slotIdx = SLOT_INDEX_MAP[pieces[i].slot];
    if (slotIdx !== undefined) mask |= 1 << slotIdx;
  }
  return mask === 0b11111;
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
  const setPreset = request.setPreset ?? 'fixed-existing-sets';

  const resolvedConstraints: Record<string, OptimizerSetConstraint> = {};

  const makeResult = (
    status: TeamArtifactOptimizeResult['status'],
    candidates: TeamOptimizerCandidate[],
    evaluated: number,
    pruned: number,
    rounds: number,
    hasNonMonotonicWarning: boolean,
    message?: string,
  ): TeamArtifactOptimizeResult => {
    const elapsedMs = Math.max(0, Date.now() - startMs);
    const usPerEval = evaluated > 0 && elapsedMs > 0 ? (elapsedMs * 1000) / evaluated : 0;
    return {
      status,
      candidates,
      resolvedConstraints,
      stats: { evaluated, pruned, elapsedMs, usPerEval, rounds },
      hasNonMonotonicWarning,
      ...(message !== undefined ? { message } : {}),
    };
  };

  if (request.shouldAbort?.()) {
    return makeResult('aborted', [], 0, 0, 0, false, '优化已取消。');
  }

  const parsed = projectSchema.safeParse(request.project);
  if (!parsed.success) {
    return makeResult('unsupported', [], 0, 0, 0, false, '当前项目数据无效，无法执行联合优化。');
  }
  const baseProject = parsed.data;

  const uniqueSpecs: {
    actorId: string;
    build: Build;
    setConstraint: OptimizerSetConstraint;
    statConstraints?: OptimizerStatConstraints;
  }[] = [];
  const seenActorIds = new Set<string>();

  for (const spec of request.actors) {
    if (seenActorIds.has(spec.actorId)) continue;
    seenActorIds.add(spec.actorId);
    const actor = baseProject.candidate.actors.find(entry => entry.id === spec.actorId);
    if (!actor?.build) {
      return makeResult('unsupported', [], 0, 0, 0, false, `角色 ${spec.actorId} 缺少有效配装，无法参与联合优化。`);
    }
    const setConstraint = spec.setConstraint ?? (setPreset === 'fixed-existing-sets' ? inferFixedSetConstraint(actor.build) : { mode: 'any' });
    resolvedConstraints[spec.actorId] = setConstraint;
    uniqueSpecs.push({
      actorId: spec.actorId,
      build: actor.build,
      setConstraint,
      statConstraints: hasAnyConstraint(spec.statConstraints) ? spec.statConstraints : undefined,
    });
  }

  if (uniqueSpecs.length === 0) {
    return makeResult('infeasible', [], 0, 0, 0, false, '请至少选择一名参与优化的角色。');
  }
  if (request.recordIds.length === 0) {
    return makeResult('infeasible', [], 0, 0, 0, false, '请至少选择一条目标伤害记录。');
  }

  // Degenerate single-actor case: delegate directly to optimizeArtifacts for 100% parity.
  if (uniqueSpecs.length === 1) {
    const single = uniqueSpecs[0];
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
    const wrapped: TeamOptimizerCandidate[] = singleResult.candidates.map(cand => ({
      score: cand.score,
      actors: [{
        actorId: single.actorId,
        pieces: cand.pieces,
        setCounts: cand.setCounts,
        panel: cand.panel,
      }],
    }));
    return makeResult(
      singleResult.status,
      wrapped,
      singleResult.stats.evaluated,
      singleResult.stats.pruned,
      1,
      singleResult.hasNonMonotonicWarning,
      singleResult.message,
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
    return makeResult('unsupported', [], 0, 0, 0, false, '当前目标伤害集暂不支持队伍联合快速优化。');
  }

  const statKeys = teamHandle.statKeys;
  const statCount = statKeys.length;
  const statIndexByKey = new Map<StatKey, number>(statKeys.map((key, idx) => [key, idx]));
  const availableSetIds = teamHandle.availableSetIds;
  const hasNonMonotonicWarning = teamHandle.hasNonMonotonicWarning;

  const preparedBySlot = buildPreparedPieces(request.inventory, statKeys);
  for (let s = 0; s < 5; s++) {
    if (preparedBySlot[s].length < actorCount) {
      return makeResult(
        'infeasible',
        [],
        0,
        0,
        0,
        hasNonMonotonicWarning,
        '库存圣遗物数量不足以同时为所选队员分配不冲突的完整五件套。',
      );
    }
  }
  for (const spec of uniqueSpecs) {
    if (!canSatisfySetConstraint(preparedBySlot, spec.setConstraint)) {
      return makeResult(
        'infeasible',
        [],
        0,
        0,
        0,
        hasNonMonotonicWarning,
        `角色 ${spec.actorId} 的可用圣遗物不足以满足指定套装要求。`,
      );
    }
  }

  let maxProgressRatio = 0;
  const emitProgress = (progress: OptimizerProgress): void => {
    if (!request.onProgress) return;
    const nextRatio = Number.isFinite(progress.ratio) ? Math.min(1, progress.ratio) : maxProgressRatio;
    maxProgressRatio = Math.max(maxProgressRatio, nextRatio);
    request.onProgress({ ...progress, ratio: maxProgressRatio });
  };

  const defaultPoolSize = actorCount === 2 ? 24 : actorCount === 3 ? 16 : 12;
  const perActorPoolSize = Math.max(
    Math.min(Math.max(topK, 8), 32),
    Math.min(48, Math.floor(Number.isFinite(request.perActorPoolSize) ? (request.perActorPoolSize as number) : defaultPoolSize)),
  );
  const maxRounds = Math.max(
    1,
    Math.min(4, Math.floor(Number.isFinite(request.maxCoordinateRounds) ? (request.maxCoordinateRounds as number) : DEFAULT_COORDINATE_ROUNDS)),
  );

  const pools: Map<string, PooledActorCandidate>[] = Array.from({ length: actorCount }, () => new Map());
  const currentBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);
  let totalEvaluated = 0;
  let totalPruned = 0;
  let roundsCompleted = 0;
  let aborted = false;

  const mergeCandidates = (
    actorIdx: number,
    candidates: readonly OptimizerCandidate[],
    protectionLevel: CandidateProtectionLevel = 0,
  ): PooledActorCandidate[] => {
    const pool = pools[actorIdx];
    const merged: PooledActorCandidate[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      const key = canonicalPiecesKey(cand.pieces);
      const existing = pool.get(key);
      if (existing) {
        if (cand.score > existing.phase1Score) existing.phase1Score = cand.score;
        if (protectionLevel > existing.protectionLevel) existing.protectionLevel = protectionLevel;
        merged.push(existing);
        continue;
      }
      const setCounts = countSets(cand.pieces);
      const comboCounts = resolveActiveComboCounts(setCounts, availableSetIds);
      const entry: PooledActorCandidate = {
        key,
        pieces: cand.pieces.slice(),
        pieceIds: cand.pieces.map(piece => piece.id),
        setCounts,
        comboCounts,
        comboKey: comboCountsKey(comboCounts),
        vec: accumulatePiecesVec(cand.pieces, statIndexByKey, statCount),
        phase1Score: cand.score,
        protectionLevel,
      };
      pool.set(key, entry);
      merged.push(entry);
    }
    return merged;
  };

  const buildOverridesFrom = (
    preferred: readonly (PooledActorCandidate | null)[],
    fallback: readonly (PooledActorCandidate | null)[],
    excludeIdx: number,
  ): Record<string, FastActorStatOverride> | undefined => {
    const overrides: Record<string, FastActorStatOverride> = {};
    let count = 0;
    for (let j = 0; j < actorCount; j++) {
      if (j === excludeIdx) continue;
      const picked = preferred[j] ?? fallback[j];
      if (!picked) continue;
      overrides[uniqueSpecs[j].actorId] = {
        setCounts: picked.comboCounts,
        statTotals: picked.vec,
      };
      count++;
    }
    return count > 0 ? overrides : undefined;
  };

  const runSingleActorPass = (
    actorIdx: number,
    inventory: readonly FastArtifactPiece[],
    actorTopK: number,
    overrides: Record<string, FastActorStatOverride> | undefined,
    stepStartRatio: number,
    stepSpanRatio: number,
    phaseLabel: string,
    protectionLevel: CandidateProtectionLevel = 0,
  ): { status: TeamArtifactOptimizeResult['status']; candidates: PooledActorCandidate[]; message?: string } => {
    const spec = uniqueSpecs[actorIdx];
    const res = optimizeArtifacts({
      project: baseProject,
      actorId: spec.actorId,
      recordIds: request.recordIds,
      candidateSets: request.candidateSets,
      inventory,
      setConstraint: spec.setConstraint,
      statConstraints: spec.statConstraints,
      forceCritMode,
      panelConstraintMode,
      actorOverrides: overrides,
      searchMode: request.searchMode,
      prefilterLimitPerBucket: request.prefilterLimitPerBucket,
      topK: actorTopK,
      shouldAbort: request.shouldAbort,
      onProgress: request.onProgress
        ? progress => {
            emitProgress({
              evaluated: totalEvaluated + progress.evaluated,
              pruned: totalPruned + progress.pruned,
              estimatedTotal: Math.max(1, totalEvaluated + progress.estimatedTotal),
              ratio: Math.min(0.75, stepStartRatio + progress.ratio * stepSpanRatio),
              bestScore: progress.bestScore,
              phase: phaseLabel,
            });
          }
        : undefined,
    });
    totalEvaluated += res.stats.evaluated;
    totalPruned += res.stats.pruned;
    if (res.status === 'aborted') {
      aborted = true;
      return { status: 'aborted', candidates: [], message: res.message };
    }
    if (res.status === 'unsupported') {
      return { status: 'unsupported', candidates: [], message: res.message };
    }
    return {
      status: res.status,
      candidates: mergeCandidates(actorIdx, res.candidates, protectionLevel),
      message: res.message,
    };
  };

  const totalPhase1Steps = maxRounds * actorCount;
  const phase1StepSpan = 0.72 / Math.max(1, totalPhase1Steps);
  const unconstrainedBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);

  // Phase 1: Coordinate ascent + conflict-resilient pool collection.
  for (let round = 0; round < maxRounds; round++) {
    roundsCompleted = round + 1;
    let roundChanged = false;
    const roundReserved = round === 0 ? new Set<string>() : null;

    for (let i = 0; i < actorCount; i++) {
      if (request.shouldAbort?.()) {
        aborted = true;
        break;
      }
      const stepIndex = round * actorCount + i;
      const stepStart = stepIndex * phase1StepSpan;
      const overrides = buildOverridesFrom(currentBest, currentBest, i);

      const pass = runSingleActorPass(
        i,
        request.inventory,
        perActorPoolSize,
        overrides,
        stepStart,
        phase1StepSpan * 0.75,
        `coordinate-round-${round + 1}`,
      );
      if (aborted) break;
      if (pass.status === 'unsupported') {
        return makeResult('unsupported', [], totalEvaluated, totalPruned, roundsCompleted, hasNonMonotonicWarning, pass.message);
      }
      if (round === 0 && pools[i].size === 0) {
        return makeResult(
          'infeasible',
          [],
          totalEvaluated,
          totalPruned,
          roundsCompleted,
          hasNonMonotonicWarning,
          pass.message ?? `角色 ${uniqueSpecs[i].actorId} 无法找到满足套装与面板约束的圣遗物组合。`,
        );
      }
      if (round === 0 && pass.candidates[0]) {
        unconstrainedBest[i] = pass.candidates[0];
      }

      const forbiddenIds = new Set<string>();
      if (roundReserved) {
        for (const id of roundReserved) forbiddenIds.add(id);
      } else {
        for (let j = 0; j < actorCount; j++) {
          if (j === i || !currentBest[j]) continue;
          for (const id of currentBest[j]!.pieceIds) forbiddenIds.add(id);
        }
      }

      let bestDisjoint = pass.candidates.find(cand => !hasPieceCollision(cand.pieces, forbiddenIds));
      if (!bestDisjoint && forbiddenIds.size > 0) {
        const filteredInventory = request.inventory.filter(piece => !forbiddenIds.has(piece.id));
        if (filteredInventory.length >= 5) {
          const fallback = runSingleActorPass(
            i,
            filteredInventory,
            Math.max(topK, Math.min(perActorPoolSize, DEFAULT_TOP_K)),
            overrides,
            stepStart + phase1StepSpan * 0.75,
            phase1StepSpan * 0.25,
            `coordinate-fallback-${round + 1}`,
            1,
          );
          if (aborted) break;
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

    // Symmetric yield pass after Round 1: whenever two actors' unconstrained best builds contend for pieces,
    // ensure EVERY contending actor's pool also includes protected top builds excluding teammates' contested best pieces,
    // evaluated against teammates' unconstrained best overrides so Phase 2 is order-independent.
    if (round === 0 && !aborted) {
      const yieldMinCount = Math.min(topK, 4);
      for (let i = 0; i < actorCount; i++) {
        const selfBest = unconstrainedBest[i];
        if (!selfBest) continue;
        const collidingTeammates: number[] = [];
        const allOtherBestIds = new Set<string>();
        for (let j = 0; j < actorCount; j++) {
          if (j === i || !unconstrainedBest[j]) continue;
          const otherIds = new Set(unconstrainedBest[j]!.pieceIds);
          if (hasPieceCollision(selfBest.pieces, otherIds)) {
            collidingTeammates.push(j);
          }
          for (const id of otherIds) allOtherBestIds.add(id);
        }
        if (collidingTeammates.length === 0) continue;

        const yieldOverrides = buildOverridesFrom(unconstrainedBest, currentBest, i);
        const primaryYieldTopK = Math.max(2, Math.min(Math.max(topK, 4), perActorPoolSize, 8));
        const supplementaryYieldTopK = Math.max(2, Math.min(topK, 4));
        let disjointAllCount = 0;
        for (const cand of pools[i].values()) {
          if (!hasPieceCollision(cand.pieces, allOtherBestIds)) disjointAllCount++;
        }
        if (disjointAllCount < yieldMinCount) {
          const filteredAll = request.inventory.filter(piece => !allOtherBestIds.has(piece.id));
          if (filteredAll.length >= 5) {
            runSingleActorPass(
              i,
              filteredAll,
              primaryYieldTopK,
              yieldOverrides,
              0.36,
              0.04,
              'contention-yield',
              1,
            );
            if (aborted) break;
          }
        }
        if (actorCount >= 3) {
          const allOtherCurrentIds = new Set<string>();
          for (let j = 0; j < actorCount; j++) {
            if (j === i || !currentBest[j]) continue;
            for (const id of currentBest[j]!.pieceIds) allOtherCurrentIds.add(id);
          }
          if (allOtherCurrentIds.size > 0) {
            let disjointCurrentCount = 0;
            for (const cand of pools[i].values()) {
              if (!hasPieceCollision(cand.pieces, allOtherCurrentIds)) disjointCurrentCount++;
            }
            if (disjointCurrentCount < yieldMinCount) {
              const filteredCurrent = request.inventory.filter(piece => !allOtherCurrentIds.has(piece.id));
              if (hasAllFiveSlots(filteredCurrent)) {
                runSingleActorPass(
                  i,
                  filteredCurrent,
                  supplementaryYieldTopK,
                  buildOverridesFrom(currentBest, unconstrainedBest, i),
                  0.37,
                  0.02,
                  'contention-yield',
                  1,
                );
                if (aborted) break;
              }
            }
          }

          const peelForbidden = new Set<string>(allOtherBestIds);
          for (let tier = 1; tier < actorCount - 1 && !aborted; tier++) {
            let tierChoice: PooledActorCandidate | undefined;
            for (const cand of pools[i].values()) {
              if (!hasPieceCollision(cand.pieces, peelForbidden)) {
                if (!tierChoice || cand.phase1Score > tierChoice.phase1Score) {
                  tierChoice = cand;
                }
              }
            }
            if (!tierChoice) break;
            for (const id of tierChoice.pieceIds) peelForbidden.add(id);
            let disjointTierCount = 0;
            for (const cand of pools[i].values()) {
              if (!hasPieceCollision(cand.pieces, peelForbidden)) disjointTierCount++;
            }
            if (disjointTierCount < yieldMinCount) {
              const filteredTier = request.inventory.filter(piece => !peelForbidden.has(piece.id));
              if (hasAllFiveSlots(filteredTier)) {
                runSingleActorPass(
                  i,
                  filteredTier,
                  supplementaryYieldTopK,
                  yieldOverrides,
                  0.38,
                  0.02,
                  'contention-yield',
                  1,
                );
              }
            }
          }
          if (aborted) break;

          for (const j of collidingTeammates) {
            const singleOtherIds = new Set(unconstrainedBest[j]!.pieceIds);
            let disjointSingleCount = 0;
            for (const cand of pools[i].values()) {
              if (!hasPieceCollision(cand.pieces, singleOtherIds)) disjointSingleCount++;
            }
            if (disjointSingleCount >= yieldMinCount) continue;
            const filteredSingle = request.inventory.filter(piece => !singleOtherIds.has(piece.id));
            if (filteredSingle.length >= 5) {
              runSingleActorPass(
                i,
                filteredSingle,
                supplementaryYieldTopK,
                yieldOverrides,
                0.38,
                0.02,
                'contention-yield',
                1,
              );
              if (aborted) break;
            }
          }
        }
      }
    }

    if (aborted) {
      return makeResult('aborted', [], totalEvaluated, totalPruned, roundsCompleted, hasNonMonotonicWarning, '优化已取消。');
    }
    if (round > 0 && !roundChanged) break;
  }

  // Phase 2 helper: Exact disjoint branch-and-bound over per-actor candidate pools.
  const maxPoolPerCombo = actorCount >= 4
    ? Math.min(Math.max(perActorPoolSize * 2, 20), 24)
    : Math.max(perActorPoolSize * 2, 32);
  const leafConstraints = panelConstraintMode === 'hit'
    ? uniqueSpecs.map(spec => spec.statConstraints)
    : undefined;

  const runJointDisjointSearch = (heap: TeamTopKMinHeap): boolean => {
    const groupsByActor: Map<string, { comboCounts: Record<string, number>; items: PooledActorCandidate[] }>[] = [];
    for (let i = 0; i < actorCount; i++) {
      const byCombo = new Map<string, { comboCounts: Record<string, number>; items: PooledActorCandidate[] }>();
      for (const cand of pools[i].values()) {
        let grp = byCombo.get(cand.comboKey);
        if (!grp) {
          grp = { comboCounts: cand.comboCounts, items: [] };
          byCombo.set(cand.comboKey, grp);
        }
        grp.items.push(cand);
      }
      for (const grp of byCombo.values()) {
        grp.items = selectBoundedPoolItems(grp.items, maxPoolPerCombo);
      }
      if (byCombo.size === 0) return false;
      groupsByActor.push(byCombo);
    }

    // Build cartesian product of per-actor set-combo groups sorted by combined top Phase 1 score descending.
    const comboTuples: {
      groups: { comboCounts: Record<string, number>; items: PooledActorCandidate[] }[];
      heuristicScore: number;
    }[] = [];
    const curTuple: { comboCounts: Record<string, number>; items: PooledActorCandidate[] }[] = new Array(actorCount);
    const collectTuples = (depth: number, accScore: number): void => {
      if (depth === actorCount) {
        comboTuples.push({ groups: curTuple.slice(), heuristicScore: accScore });
        return;
      }
      for (const grp of groupsByActor[depth].values()) {
        curTuple[depth] = grp;
        collectTuples(depth + 1, accScore + (grp.items[0]?.phase1Score ?? 0));
      }
    };
    collectTuples(0, 0);
    comboTuples.sort((a, b) => b.heuristicScore - a.heuristicScore);

    const canPruneByBounds = !hasNonMonotonicWarning;
    let totalSpace = 0;
    for (const tuple of comboTuples) {
      let leaves = 1;
      for (let i = 0; i < actorCount; i++) leaves *= tuple.groups[i].items.length;
      totalSpace += leaves;
    }
    let completedSpace = 0;
    let dfsSteps = 0;

    const chosen: PooledActorCandidate[] = new Array(actorCount);
    const chosenStats: Float64Array[] = new Array(actorCount);
    const boundStats: Float64Array[] = new Array(actorCount);
    const usedPieceIds = new Set<string>();

    const tickProgressAndAbort = (): void => {
      dfsSteps++;
      if ((dfsSteps & PROGRESS_INTERVAL_MASK) !== 0) return;
      if (request.onProgress) {
        const ratio = 0.75 + 0.25 * (totalSpace > 0 ? Math.min(1, completedSpace / totalSpace) : 1);
        emitProgress({
          evaluated: totalEvaluated,
          pruned: totalPruned,
          estimatedTotal: Math.max(1, totalEvaluated + Math.max(0, totalSpace - completedSpace)),
          ratio,
          bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
          phase: 'team-joint-search',
        });
      }
      if (request.shouldAbort?.()) aborted = true;
    };

    for (const { groups: tuple } of comboTuples) {
      if (aborted || request.shouldAbort?.()) {
        aborted = true;
        break;
      }
      const setCountsByActor: Record<string, Record<string, number>> = {};
      for (let i = 0; i < actorCount; i++) {
        setCountsByActor[actorIds[i]] = tuple[i].comboCounts;
      }
      const evaluator = teamHandle.prepareTeamSetCombos(setCountsByActor);
      if (!evaluator) continue;

      const superVecs = tuple.map(grp => computePoolSuperVector(grp.items, statCount));
      const order = Array.from({ length: actorCount }, (_, idx) => idx).sort(
        (a, b) => tuple[a].items.length - tuple[b].items.length || a - b,
      );
      const suffixLeaves = new Array<number>(actorCount + 1).fill(1);
      for (let d = actorCount - 1; d >= 0; d--) {
        suffixLeaves[d] = tuple[order[d]].items.length * suffixLeaves[d + 1];
      }

      const dfs = (depth: number): void => {
        if (aborted) return;
        if (depth === actorCount) {
          const evalRes = evaluator.evaluateTeamStats(chosenStats, leafConstraints);
          totalEvaluated++;
          completedSpace++;
          if (!evalRes.pass || (heap.size >= topK && evalRes.score <= heap.minScore)) {
            totalPruned++;
          } else {
            const teamKey = chosen.map(item => item.key).join('\u0001');
            heap.tryPush(teamKey, evalRes.score, chosen, evaluator);
          }
          tickProgressAndAbort();
          return;
        }

        if (canPruneByBounds && heap.size >= topK) {
          for (let k = 0; k < depth; k++) {
            const idx = order[k];
            boundStats[idx] = chosenStats[idx];
          }
          for (let k = depth; k < actorCount; k++) {
            const idx = order[k];
            boundStats[idx] = superVecs[idx];
          }
          const boundEval = evaluator.evaluateTeamStats(boundStats);
          totalEvaluated++;
          const tol = Math.max(BOUND_TOLERANCE, Math.abs(heap.minScore) * BOUND_TOLERANCE);
          if (!boundEval.pass || boundEval.score + tol <= heap.minScore) {
            totalPruned++;
            completedSpace += suffixLeaves[depth];
            tickProgressAndAbort();
            return;
          }
        }

        const actorIdx = order[depth];
        const items = tuple[actorIdx].items;
        for (let i = 0; i < items.length; i++) {
          if (aborted) return;
          const cand = items[i];
          const ids = cand.pieceIds;
          let collision = false;
          for (let p = 0; p < ids.length; p++) {
            if (usedPieceIds.has(ids[p])) {
              collision = true;
              break;
            }
          }
          if (collision) {
            completedSpace += suffixLeaves[depth + 1];
            tickProgressAndAbort();
            continue;
          }

          for (let p = 0; p < ids.length; p++) usedPieceIds.add(ids[p]);
          chosen[actorIdx] = cand;
          chosenStats[actorIdx] = cand.vec;

          dfs(depth + 1);

          for (let p = 0; p < ids.length; p++) usedPieceIds.delete(ids[p]);
        }
      };

      dfs(0);
    }

    return heap.size > 0;
  };

  const heap = new TeamTopKMinHeap(topK);
  let found = runJointDisjointSearch(heap);

  // If greedy forward order starved a later actor under extreme piece contention, try one reverse-order disjoint seed pass.
  if (!found && !aborted) {
    const reverseReserved = new Set<string>();
    const reverseBest: (PooledActorCandidate | null)[] = new Array(actorCount).fill(null);
    for (let i = actorCount - 1; i >= 0; i--) {
      if (request.shouldAbort?.()) {
        aborted = true;
        break;
      }
      const filteredInventory = request.inventory.filter(piece => !reverseReserved.has(piece.id));
      if (filteredInventory.length < 5) break;
      const overrides: Record<string, FastActorStatOverride> = {};
      let overrideCount = 0;
      for (let j = actorCount - 1; j > i; j--) {
        const picked = reverseBest[j];
        if (!picked) continue;
        overrides[actorIds[j]] = { setCounts: picked.comboCounts, statTotals: picked.vec };
        overrideCount++;
      }
      const pass = runSingleActorPass(
        i,
        filteredInventory,
        Math.max(topK, 8),
        overrideCount > 0 ? overrides : undefined,
        0.75,
        0.1,
        'reverse-disjoint-fallback',
        2,
      );
      if (aborted || pass.candidates.length === 0) break;
      reverseBest[i] = pass.candidates[0];
      for (const id of pass.candidates[0].pieceIds) reverseReserved.add(id);
    }
    if (!aborted) {
      found = runJointDisjointSearch(heap);
    }
  }

  if (aborted) {
    return makeResult(
      'aborted',
      heap.toSortedDescending(actorIds),
      totalEvaluated,
      totalPruned,
      roundsCompleted,
      hasNonMonotonicWarning,
      '优化已取消。',
    );
  }

  const candidates = heap.toSortedDescending(actorIds);
  emitProgress({
    evaluated: totalEvaluated,
    pruned: totalPruned,
    estimatedTotal: Math.max(1, totalEvaluated),
    ratio: 1,
    bestScore: heap.bestScore > -Infinity ? heap.bestScore : 0,
    phase: 'completed',
  });

  if (candidates.length === 0) {
    return makeResult(
      'infeasible',
      [],
      totalEvaluated,
      totalPruned,
      roundsCompleted,
      hasNonMonotonicWarning,
      '库存圣遗物不足以同时为所选队员分配不冲突的完整五件套。',
    );
  }

  const warningMessage = hasNonMonotonicWarning
    ? '检测到非单调效果，队伍联合搜索已自动关闭上界剪枝以保证精确结果。'
    : undefined;

  return makeResult(
    'completed',
    candidates,
    totalEvaluated,
    totalPruned,
    roundsCompleted,
    hasNonMonotonicWarning,
    warningMessage,
  );
}
