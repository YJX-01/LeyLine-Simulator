import type { FastActorStatOverride } from '../fast-evaluator';
import {
  buildActorOverridesFrom,
  hasAllFiveSlots,
  runSingleActorPoolPass,
  type TeamPoolPassContext,
} from './team-candidate-pool';
import { hasPieceCollision, type PooledActorCandidate } from './team-search-helpers';
import { DEFAULT_TOP_K, type TeamArtifactOptimizeResult } from './types';

export function countDisjointInPool(
  pool: ReadonlyMap<string, PooledActorCandidate>,
  forbiddenIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const cand of pool.values()) {
    if (!hasPieceCollision(cand.pieces, forbiddenIds)) count++;
  }
  return count;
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

export function collectTeamCandidatePools(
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

export function collectReverseDisjointFallback(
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
