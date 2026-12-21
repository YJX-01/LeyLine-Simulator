import { describe, expect, it } from 'vitest';
import type { StatKey } from '@leyline/schema';
import type {
  FastArtifactPiece,
  FastTeamEvaluatorHandle,
  TeamComboEvaluator,
} from '../../../../src/engine/src/analysis/fast-evaluator';
import {
  buildActorOverridesFrom,
  hasAllFiveSlots,
  mergePoolCandidates,
  type TeamActorSpec,
} from '../../../../src/engine/src/analysis/optimizer/team-candidate-pool';
import {
  buildComboTuples,
  hasPieceIdCollision,
  runJointDisjointSearch,
} from '../../../../src/engine/src/analysis/optimizer/team-conflict-search';
import { countDisjointInPool } from '../../../../src/engine/src/analysis/optimizer/team-contention-yield';
import {
  TeamTopKMinHeap,
  type PooledActorCandidate,
} from '../../../../src/engine/src/analysis/optimizer/team-search-helpers';
import type { OptimizerCandidate, PanelStats } from '../../../../src/engine/src/analysis/optimizer/types';

function makePiece(id: string, slot: FastArtifactPiece['slot'], setId = 'emblem', atkValue = 100): FastArtifactPiece {
  return {
    id,
    slot,
    setId,
    mainStat: 'attack',
    mainValue: atkValue,
    substats: [],
  };
}

function makeFivePieces(prefix: string, setId = 'emblem', atkValue = 100): FastArtifactPiece[] {
  return [
    makePiece(`${prefix}-flower`, 'flower', setId, atkValue),
    makePiece(`${prefix}-plume`, 'plume', setId, atkValue),
    makePiece(`${prefix}-sands`, 'sands', setId, atkValue),
    makePiece(`${prefix}-goblet`, 'goblet', setId, atkValue),
    makePiece(`${prefix}-circlet`, 'circlet', setId, atkValue),
  ];
}

function makePooledCandidate(
  key: string,
  pieceIds: string[],
  comboKey: string,
  comboCounts: Record<string, number>,
  phase1Score: number,
  vecValue: number,
): PooledActorCandidate {
  const slots: FastArtifactPiece['slot'][] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
  return {
    key,
    pieceIds,
    pieces: pieceIds.map((id, i) => makePiece(id, slots[i % 5])),
    setCounts: comboCounts,
    comboCounts,
    comboKey,
    vec: new Float64Array([vecValue]),
    phase1Score,
    protectionLevel: 0,
  };
}

const emptyPanel = {} as PanelStats;

function makeMockTeamHandle(bonusByCombo: Record<string, number> = {}): FastTeamEvaluatorHandle {
  return {
    actorIds: ['actorA', 'actorB'],
    statKeys: ['attack'] as StatKey[],
    nonArtifactStatsByActor: {},
    availableSetIds: new Set(['emblem', 'noblesse']),
    hasNonMonotonicWarning: false,
    prepareTeamSetCombos(setCountsByActor) {
      const actorIds = Object.keys(setCountsByActor);
      const key = Object.entries(setCountsByActor)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([actorId, counts]) => `${actorId}:${Object.keys(counts).sort().join(',')}`)
        .join('|');
      const bonus = bonusByCombo[key] ?? 0;
      const evaluator: TeamComboEvaluator = {
        actorIds,
        evaluateTeamStats(statsByActor) {
          const sum = statsByActor.reduce((acc, vec) => acc + (vec[0] ?? 0), 0);
          return { pass: true, score: sum + bonus };
        },
        evaluateTeamPieces() {
          return { pass: true, score: bonus };
        },
        readActorPanel() {
          return emptyPanel;
        },
        readTeamPanels() {
          return actorIds.map(() => emptyPanel);
        },
      };
      return evaluator;
    },
  };
}

describe('team-candidate-pool & team-conflict-search standalone units', () => {
  it('checks 5-slot completeness and piece-ID collisions accurately', () => {
    const complete = makeFivePieces('a');
    expect(hasAllFiveSlots(complete)).toBe(true);
    expect(hasAllFiveSlots(complete.slice(0, 4))).toBe(false);

    const used = new Set(['a-flower', 'b-goblet']);
    expect(hasPieceIdCollision(['x-flower', 'a-flower'], used)).toBe(true);
    expect(hasPieceIdCollision(['x-flower', 'x-plume'], used)).toBe(false);
  });

  it('merges candidate pools retaining max score and highest protection level', () => {
    const pool = new Map<string, PooledActorCandidate>();
    const pieces = makeFivePieces('p1', 'emblem', 50);
    const statIndexByKey = new Map<StatKey, number>([['attack', 0]]);
    const availableSetIds = new Set(['emblem']);
    const first: OptimizerCandidate = { pieces, score: 1000, setCounts: { emblem: 5 }, panel: emptyPanel };
    const better: OptimizerCandidate = { pieces, score: 1500, setCounts: { emblem: 5 }, panel: emptyPanel };

    mergePoolCandidates(pool, [first], availableSetIds, statIndexByKey, 1, 0);
    const [updated] = mergePoolCandidates(pool, [better], availableSetIds, statIndexByKey, 1, 2);

    expect(pool.size).toBe(1);
    expect(updated.phase1Score).toBe(1500);
    expect(updated.protectionLevel).toBe(2);
    expect(updated.vec[0]).toBe(250);
    expect(updated.comboCounts).toEqual({ emblem: 4 });
  });

  it('builds actor overrides excluding the target actor and falling back cleanly', () => {
    const specs: TeamActorSpec[] = [
      { actorId: 'a1', build: {} as TeamActorSpec['build'], setConstraint: { mode: 'any' } },
      { actorId: 'a2', build: {} as TeamActorSpec['build'], setConstraint: { mode: 'any' } },
      { actorId: 'a3', build: {} as TeamActorSpec['build'], setConstraint: { mode: 'any' } },
    ];
    const c1 = makePooledCandidate('k1', ['1'], 'emblem:4', { emblem: 4 }, 10, 100);
    const c2 = makePooledCandidate('k2', ['2'], 'noblesse:4', { noblesse: 4 }, 20, 200);
    const overrides = buildActorOverridesFrom(specs, [c1, null, c2], [null, c2, null], 0);

    expect(overrides).toBeDefined();
    expect(overrides!.a1).toBeUndefined();
    expect(overrides!.a2.setCounts).toEqual({ noblesse: 4 });
    expect(overrides!.a3.statTotals[0]).toBe(200);
  });

  it('orders combo tuples by descending Phase 1 heuristic score and returns null for empty pools', () => {
    const poolA = new Map<string, PooledActorCandidate>([
      ['a1', makePooledCandidate('a1', ['p1'], 'emblem:4', { emblem: 4 }, 500, 50)],
      ['a2', makePooledCandidate('a2', ['p2'], 'noblesse:4', { noblesse: 4 }, 200, 20)],
    ]);
    const poolB = new Map<string, PooledActorCandidate>([
      ['b1', makePooledCandidate('b1', ['p3'], 'emblem:4', { emblem: 4 }, 300, 30)],
    ]);

    expect(buildComboTuples([poolA, new Map()], 10)).toBeNull();
    const tuples = buildComboTuples([poolA, poolB], 10)!;
    expect(tuples).toHaveLength(2);
    expect(tuples[0].heuristicScore).toBe(800);
    expect(tuples[1].heuristicScore).toBe(500);
  });

  it('runs exact disjoint branch-and-bound pruning colliding pairs and tracking Top-K', () => {
    const poolA = new Map<string, PooledActorCandidate>([
      ['a-hi', makePooledCandidate('a-hi', ['shared-1', 'a-2', 'a-3', 'a-4', 'a-5'], 'emblem:4', { emblem: 4 }, 100, 100)],
      ['a-lo', makePooledCandidate('a-lo', ['a-6', 'a-7', 'a-8', 'a-9', 'a-10'], 'emblem:4', { emblem: 4 }, 80, 80)],
    ]);
    const poolB = new Map<string, PooledActorCandidate>([
      ['b-hi', makePooledCandidate('b-hi', ['shared-1', 'b-2', 'b-3', 'b-4', 'b-5'], 'emblem:4', { emblem: 4 }, 90, 90)],
      ['b-mid', makePooledCandidate('b-mid', ['b-6', 'b-7', 'b-8', 'b-9', 'b-10'], 'emblem:4', { emblem: 4 }, 70, 70)],
      ['b-lo', makePooledCandidate('b-lo', ['b-11', 'b-12', 'b-13', 'b-14', 'b-15'], 'emblem:4', { emblem: 4 }, 40, 40)],
    ]);
    const heap = new TeamTopKMinHeap(2);
    const counters = { evaluated: 0, pruned: 0, roundsCompleted: 1, aborted: false };
    const found = runJointDisjointSearch(
      {
        pools: [poolA, poolB],
        maxPoolPerCombo: 10,
        target: {
          teamHandle: makeMockTeamHandle(),
          actorIds: ['actorA', 'actorB'],
          statCount: 1,
          topK: 2,
        },
        controls: { canPruneByBounds: true, counters },
      },
      heap,
    );

    expect(found).toBe(true);
    const top = heap.toSortedDescending(['actorA', 'actorB']);
    expect(top).toHaveLength(2);
    // (a-hi, b-hi) collides on 'shared-1', so best valid pairs are (a-hi, b-mid)=170 and (a-lo, b-hi)=170
    expect(top[0].score).toBe(170);
    expect(top[1].score).toBe(170);
    expect(counters.evaluated).toBeGreaterThan(0);
    expect(counters.pruned).toBeGreaterThan(0);
    expect(countDisjointInPool(poolA, new Set(['shared-1']))).toBe(1);
    expect(countDisjointInPool(poolB, new Set(['shared-1']))).toBe(2);
  });
});
