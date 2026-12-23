import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet } from '@leyline/game-data';
import {
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  createFastTeamArtifactEvaluator,
  evaluateTimeline,
  inferFixedSetConstraint,
  optimizeArtifacts,
  optimizeTeamArtifacts,
  spawnBuffsForRecords,
  type FastArtifactPiece,
} from '@leyline/engine';
import type {
  FastTeamEvaluatorHandle,
  TeamComboEvaluator,
} from '../../src/engine/src/analysis/fast-evaluator/types';
import {
  buildActorOverridesFrom,
  hasAllFiveSlots,
  mergePoolCandidates,
  type TeamActorSpec,
} from '../../src/engine/src/analysis/optimizer/team-candidate-pool';
import {
  buildComboTuples,
  hasPieceIdCollision,
  runJointDisjointSearch,
} from '../../src/engine/src/analysis/optimizer/team-conflict-search';
import { countDisjointInPool } from '../../src/engine/src/analysis/optimizer/team-contention-yield';
import { TeamTopKMinHeap, type PooledActorCandidate } from '../../src/engine/src/analysis/optimizer/team-search-scoring';
import type { OptimizerCandidate, PanelStats } from '../../src/engine/src/analysis/optimizer/types';
import { loadTestBuild } from '../helpers/test-fixtures';
import { addTimelineAction, addTimelineActor, addTimelineHit, createTimelineProject } from '../helpers/timeline-fixtures';

type Slot = Build['artifacts'][number]['slot'];
const SLOTS: readonly Slot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const DEFAULT_MAIN_BY_SLOT: Record<Slot, StatKey> = {
  flower: 'hp',
  plume: 'attack',
  sands: 'attackPercent',
  goblet: 'attackPercent',
  circlet: 'critRate',
};

function expectRelClose(actual: number, expected: number, label: string): void {
  const relErr = Math.abs(actual - expected) / Math.max(1e-12, Math.abs(expected));
  expect(relErr, `${label} (actual=${actual}, expected=${expected})`).toBeLessThan(1e-9);
}

function makePiece(
  mainTable: ArtifactMainTable,
  id: string,
  setId: string,
  slot: Slot,
  mainStat: StatKey,
  substats: readonly { stat: StatKey; value: number }[] = [],
): FastArtifactPiece {
  return { id, setId, slot, mainStat, mainValue: mainTable[5][mainStat]![20], substats };
}

function toBuildArtifacts(pieces: readonly FastArtifactPiece[]): Build['artifacts'] {
  return pieces.map(piece => ({
    id: piece.id,
    slot: piece.slot,
    setId: piece.setId,
    rarity: 5,
    level: 20,
    mainStat: piece.mainStat,
    substats: piece.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
    inventory: null,
    sourceRefs: [],
  }));
}

function makePooledCandidate(
  key: string,
  pieceIds: string[],
  comboKey: string,
  comboCounts: Record<string, number>,
  stageOneScore: number,
  vecValue: number,
): PooledActorCandidate {
  return {
    key,
    pieceIds,
    pieces: pieceIds.map((id, i) => ({ id, slot: SLOTS[i % 5], setId: 'emblem', mainStat: 'attack', mainValue: 100, substats: [] })),
    setCounts: comboCounts,
    comboCounts,
    comboKey,
    vec: new Float64Array([vecValue]),
    phase1Score: stageOneScore,
    protectionLevel: 0,
  };
}

const emptyPanel = {} as PanelStats;

function makeMockTeamHandle(): FastTeamEvaluatorHandle {
  return {
    actorIds: ['actorA', 'actorB'],
    statKeys: ['attack'],
    nonArtifactStatsByActor: {},
    availableSetIds: new Set(['emblem', 'noblesse']),
    hasNonMonotonicWarning: false,
    prepareTeamSetCombos(setCountsByActor) {
      const actorIds = Object.keys(setCountsByActor);
      const evaluator: TeamComboEvaluator = {
        actorIds,
        evaluateTeamStats: statsByActor => ({ pass: true, score: statsByActor.reduce((acc, v) => acc + (v[0] ?? 0), 0) }),
        evaluateTeamPieces: () => ({ pass: true, score: 0 }),
        readActorPanel: () => emptyPanel,
        readTeamPanels: () => actorIds.map(() => emptyPanel),
      };
      return evaluator;
    },
  };
}

describe('team artifact optimizer, mutual exclusion, contention search, and helper units', () => {
  let jeanBase: Build;
  let bennettBase: Build;
  let kazuhaBase: Build;
  let glad: ArtifactSetDefinition;
  let shime: ArtifactSetDefinition;
  let emblem: ArtifactSetDefinition;
  let crimson: ArtifactSetDefinition;
  let vv: ArtifactSetDefinition;
  let noblesse: ArtifactSetDefinition;
  let mainTable: ArtifactMainTable;

  beforeAll(async () => {
    [jeanBase, bennettBase, kazuhaBase, glad, shime, emblem, crimson, vv, noblesse, mainTable] = await Promise.all([
      loadTestBuild('jean', 'primordialjadecutter'),
      loadTestBuild('bennett', 'aquilafavonia'),
      loadTestBuild('kaedeharakazuha', 'ironsting'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('viridescentvenerer'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
  });

  it('infers fixed 4pc, 2+2pc, 2pc, and rainbow constraints from equipped builds', () => {
    const buildWithSets = (setIds: [string, string, string, string, string]): Build => ({
      ...bennettBase,
      sets: [glad, shime, emblem, noblesse],
      artifacts: toBuildArtifacts(SLOTS.map((slot, i) => makePiece(mainTable, `p-${i}`, setIds[i], slot, DEFAULT_MAIN_BY_SLOT[slot]))),
    });
    expect(inferFixedSetConstraint(buildWithSets([glad.id, glad.id, glad.id, glad.id, shime.id]))).toEqual({ mode: 'set4', setId: glad.id });
    expect(inferFixedSetConstraint(buildWithSets([shime.id, glad.id, shime.id, glad.id, emblem.id]))).toEqual({ mode: 'set22', pairs: [[glad.id, shime.id]] });
    expect(inferFixedSetConstraint(buildWithSets([emblem.id, emblem.id, glad.id, shime.id, noblesse.id]))).toEqual({ mode: 'set2', setId: emblem.id });
    expect(inferFixedSetConstraint(buildWithSets([glad.id, shime.id, emblem.id, noblesse.id, 'other']))).toEqual({ mode: 'any' });
  });

  it('validates candidate-pool merging, overrides, heuristic tuple ordering, and disjoint pruning units', () => {
    const complete: FastArtifactPiece[] = SLOTS.map(slot => makePiece(mainTable, `a-${slot}`, 'emblem', slot, 'attack'));
    expect(hasAllFiveSlots(complete)).toBe(true);
    expect(hasAllFiveSlots(complete.slice(0, 4))).toBe(false);
    expect(hasPieceIdCollision(['x-flower', 'a-flower'], new Set(['a-flower']))).toBe(true);

    const pool = new Map<string, PooledActorCandidate>();
    const idxMap = new Map<StatKey, number>([['attack', 0]]);
    const avail = new Set(['emblem']);
    const low: OptimizerCandidate = { pieces: complete, score: 1000, setCounts: { emblem: 5 }, panel: emptyPanel };
    const high: OptimizerCandidate = { pieces: complete, score: 1500, setCounts: { emblem: 5 }, panel: emptyPanel };
    mergePoolCandidates(pool, [low], avail, idxMap, 1, 0);
    const [updated] = mergePoolCandidates(pool, [high], avail, idxMap, 1, 2);
    expect(pool.size).toBe(1);
    expect(updated.phase1Score).toBe(1500);
    expect(updated.protectionLevel).toBe(2);

    const specs: TeamActorSpec[] = [
      { actorId: 'a1', build: jeanBase, setConstraint: { mode: 'any' } },
      { actorId: 'a2', build: bennettBase, setConstraint: { mode: 'any' } },
    ];
    const c1 = makePooledCandidate('k1', ['1'], 'emblem:4', { emblem: 4 }, 10, 100);
    const c2 = makePooledCandidate('k2', ['2'], 'noblesse:4', { noblesse: 4 }, 20, 200);
    const overrides = buildActorOverridesFrom(specs, [c1, null], [null, c2], 0)!;
    expect(overrides.a1).toBeUndefined();
    expect(overrides.a2.setCounts).toEqual({ noblesse: 4 });

    const poolA = new Map<string, PooledActorCandidate>([
      ['a-hi', makePooledCandidate('a-hi', ['shared-1', 'a-2', 'a-3', 'a-4', 'a-5'], 'emblem:4', { emblem: 4 }, 100, 100)],
      ['a-lo', makePooledCandidate('a-lo', ['a-6', 'a-7', 'a-8', 'a-9', 'a-10'], 'emblem:4', { emblem: 4 }, 80, 80)],
    ]);
    const poolB = new Map<string, PooledActorCandidate>([
      ['b-hi', makePooledCandidate('b-hi', ['shared-1', 'b-2', 'b-3', 'b-4', 'b-5'], 'emblem:4', { emblem: 4 }, 90, 90)],
      ['b-mid', makePooledCandidate('b-mid', ['b-6', 'b-7', 'b-8', 'b-9', 'b-10'], 'emblem:4', { emblem: 4 }, 70, 70)],
    ]);
    expect(buildComboTuples([poolA, new Map()], 10)).toBeNull();
    expect(buildComboTuples([poolA, poolB], 10)![0].heuristicScore).toBe(190);

    const heap = new TeamTopKMinHeap(2);
    const counters = { evaluated: 0, pruned: 0, roundsCompleted: 1, aborted: false };
    const found = runJointDisjointSearch(
      { pools: [poolA, poolB], maxPoolPerCombo: 10, target: { teamHandle: makeMockTeamHandle(), actorIds: ['actorA', 'actorB'], statCount: 1, topK: 2 }, controls: { canPruneByBounds: true, counters } },
      heap,
    );
    expect(found).toBe(true);
    expect(heap.toSortedDescending(['actorA', 'actorB']).map(item => item.score)).toEqual([170, 170]);
    expect(countDisjointInPool(poolA, new Set(['shared-1']))).toBe(1);
  });

  it('matches single-actor optimizer in degenerate mode and jointly optimizes Bennett + Kazuha A4 synergy', () => {
    const jeanInit = {
      ...structuredClone(jeanBase),
      sets: [glad],
      artifacts: toBuildArtifacts(SLOTS.map((s, i) => makePiece(mainTable, `j0-${i}`, glad.id, s, DEFAULT_MAIN_BY_SLOT[s]))),
    };
    const soloProj = createTimelineProject('team-solo');
    const jId = addTimelineActor(soloProj, jeanInit, 'jean');
    const jHit = addTimelineHit(soloProj, jId, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
    const invSolo = [
      makePiece(mainTable, 'g-fl', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.1 }]),
      makePiece(mainTable, 'g-pl', glad.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.2 }]),
      makePiece(mainTable, 'g-sa', glad.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.08 }]),
      makePiece(mainTable, 'g-go', glad.id, 'goblet', 'anemoBonus', [{ stat: 'critDamage', value: 0.15 }]),
      makePiece(mainTable, 's-ci', shime.id, 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.1 }]),
    ];
    const solo = optimizeArtifacts({
      project: soloProj,
      actorId: jId,
      recordId: jHit,
      candidateSets: [glad, shime],
      inventory: invSolo,
      setConstraint: { mode: 'set4', setId: glad.id },
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 2,
    });
    const teamSolo = optimizeTeamArtifacts({
      project: soloProj,
      actors: [{ actorId: jId }],
      recordIds: [jHit],
      candidateSets: [glad, shime],
      inventory: invSolo,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 2,
    });
    expectRelClose(teamSolo.candidates[0].score, solo.candidates[0].score, 'solo parity');

    // Cross-actor synergy: Bennett Crimson 4pc + Kazuha VV 4pc (focus only Bennett hit so Kazuha picks full EM).
    const bennett = {
      ...structuredClone(bennettBase),
      sets: [crimson],
      artifacts: toBuildArtifacts(SLOTS.map((s, i) => makePiece(mainTable, `b0-${i}`, crimson.id, s, DEFAULT_MAIN_BY_SLOT[s]))),
    };
    const kazuha = {
      ...structuredClone(kazuhaBase),
      sets: [vv],
      artifacts: toBuildArtifacts(SLOTS.map((s, i) => makePiece(mainTable, `k0-${i}`, vv.id, s, DEFAULT_MAIN_BY_SLOT[s]))),
    };
    const p = createTimelineProject('team-synergy');
    const bid = addTimelineActor(p, bennett, 'bennett');
    const kid = addTimelineActor(p, kazuha, 'kazuha');
    p.buffs = [{ id: 'kz-a4', actorId: kid, buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' }, startMs: 0, endMs: 8000 }];
    const bHit = addTimelineHit(p, bid, 'bennett.skill.param1', 1500, { crit: 'expected', reaction: 'none' });
    const inv: FastArtifactPiece[] = [
      makePiece(mainTable, 'cw-fl', crimson.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.1 }, { stat: 'critDamage', value: 0.2 }]),
      makePiece(mainTable, 'cw-pl', crimson.id, 'plume', 'attack', [{ stat: 'critRate', value: 0.09 }, { stat: 'critDamage', value: 0.18 }]),
      makePiece(mainTable, 'cw-sa', crimson.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.08 }]),
      makePiece(mainTable, 'cw-go', crimson.id, 'goblet', 'pyroBonus', [{ stat: 'critDamage', value: 0.15 }]),
      makePiece(mainTable, 'cw-ci', crimson.id, 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.1 }]),
      makePiece(mainTable, 'vv-fl', vv.id, 'flower', 'hp', [{ stat: 'elementalMastery', value: 84 }, { stat: 'energyRecharge', value: 0.11 }]),
      makePiece(mainTable, 'vv-pl', vv.id, 'plume', 'attack', [{ stat: 'elementalMastery', value: 78 }, { stat: 'energyRecharge', value: 0.11 }]),
      makePiece(mainTable, 'vv-sa-em', vv.id, 'sands', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.16 }]),
      makePiece(mainTable, 'vv-sa-atk', vv.id, 'sands', 'attackPercent', [{ stat: 'energyRecharge', value: 0.16 }]),
      makePiece(mainTable, 'vv-go-em', vv.id, 'goblet', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
      makePiece(mainTable, 'vv-ci-em', vv.id, 'circlet', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
    ];
    const res = optimizeTeamArtifacts({
      project: p,
      actors: [
        { actorId: bid, statConstraints: { minCritRate: 0.3 } },
        { actorId: kid, statConstraints: { minEnergyRecharge: 1.4 } },
      ],
      recordIds: [bHit],
      candidateSets: [crimson, vv],
      inventory: inv,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });
    expect(res.status).toBe('completed');
    const best = res.candidates[0];
    const allIds = best.actors.flatMap(a => a.pieces.map(piece => piece.id));
    expect(new Set(allIds).size).toBe(10);
    expect(best.actors[1].pieces.some(piece => piece.id === 'vv-sa-em')).toBe(true);

    const verify: Project = structuredClone(p);
    for (const ac of best.actors) {
      const actor = verify.candidate.actors.find(a => a.id === ac.actorId)!;
      actor.build = { ...actor.build!, sets: [crimson, vv], artifacts: toBuildArtifacts(ac.pieces) };
    }
    expectRelClose(best.score, evaluateTimeline(verify).points.find(pt => pt.id === bHit)!.value!, 'team optimum matches timeline');
  });

  it('finds exact global optimum under severe 10-piece same-set contention despite suboptimal actor order', () => {
    const init = toBuildArtifacts(SLOTS.map((s, i) => makePiece(mainTable, `init-${i}`, glad.id, s, DEFAULT_MAIN_BY_SLOT[s])));
    const jean = { ...structuredClone(jeanBase), sets: [glad], artifacts: init };
    const bennett = { ...structuredClone(bennettBase), sets: [glad], artifacts: init };
    const p = createTimelineProject('team-contention');
    const jid = addTimelineActor(p, jean, 'jean');
    const bid = addTimelineActor(p, bennett, 'bennett');
    const targetIds = [
      addTimelineHit(p, jid, 'jean.skill.param1', 500, { crit: 'expected', reaction: 'none' }),
      addTimelineHit(p, jid, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' }),
      addTimelineHit(p, jid, 'jean.skill.param1', 1500, { crit: 'expected', reaction: 'none' }),
      addTimelineHit(p, bid, 'bennett.skill.param1', 2000, { crit: 'expected', reaction: 'none' }),
    ];
    const strong = SLOTS.map(slot => makePiece(mainTable, `strong-${slot}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }]));
    const weak = SLOTS.map(slot => makePiece(mainTable, `weak-${slot}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'defense', value: 20 }]));
    const handle = createFastTeamArtifactEvaluator({ project: p, actorIds: [jid, bid], recordIds: targetIds, candidateSets: [glad], forceCritMode: 'expected', panelConstraintMode: 'static' })!;
    const evalCombo = handle.prepareTeamSetCombos({ [jid]: { [glad.id]: 4 }, [bid]: { [glad.id]: 4 } })!;
    let bruteBest = -Infinity;
    for (let mask = 0; mask < 32; mask++) {
      const jSet = SLOTS.map((_, s) => ((mask & (1 << s)) !== 0 ? strong[s] : weak[s]));
      const bSet = SLOTS.map((_, s) => ((mask & (1 << s)) !== 0 ? weak[s] : strong[s]));
      const ev = evalCombo.evaluateTeamPieces([jSet, bSet]);
      if (ev.pass && ev.score > bruteBest) bruteBest = ev.score;
    }

    const res = optimizeTeamArtifacts({
      project: p,
      actors: [{ actorId: bid }, { actorId: jid }],
      recordIds: targetIds,
      candidateSets: [glad],
      inventory: [...strong, ...weak],
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });
    expect(res.status).toBe('completed');
    expect(new Set(res.candidates[0].actors.flatMap(a => a.pieces.map(piece => piece.id))).size).toBe(10);
    expectRelClose(res.candidates[0].score, bruteBest, 'disjoint optimum');

    // Sync swapped Noblesse 4pc buff inside team evaluator.
    const nbProj = createTimelineProject('team-nb-sync');
    const nbB = addTimelineActor(nbProj, { ...structuredClone(bennettBase), sets: [glad], artifacts: toBuildArtifacts(strong) }, 'bennett');
    const nbJ = addTimelineActor(nbProj, jeanBase, 'jean');
    const qId = addTimelineAction(nbProj, nbB, 'bennett.burst', 0);
    const nbJHit = addTimelineHit(nbProj, nbJ, 'jean.skill.param1', 2000, { crit: 'expected', reaction: 'none' });
    spawnBuffsForRecords(nbProj, [qId]);
    const h = createFastArtifactEvaluatorLike(nbProj, nbB, nbJHit, [glad, noblesse]);
    const gladScore = h.glad;
    const nobScore = h.noblesse;
    expect(nobScore).toBeGreaterThan(gladScore);
  });
});

function createFastArtifactEvaluatorLike(project: Project, actorId: string, recordId: string, sets: ArtifactSetDefinition[]) {
  const handle = createFastTeamArtifactEvaluator({
    project,
    actorIds: [actorId],
    recordIds: [recordId],
    candidateSets: sets,
    forceCritMode: 'expected',
    panelConstraintMode: 'static',
  })!;
  const gladPieces = SLOTS.map(s => ({ id: `g-${s}`, setId: sets[0].id, slot: s, mainStat: DEFAULT_MAIN_BY_SLOT[s], mainValue: 0, substats: [] }));
  const nobPieces = gladPieces.map(p => ({ ...p, setId: sets[1].id }));
  return {
    glad: handle.prepareTeamSetCombos({ [actorId]: { [sets[0].id]: 4 } })!.evaluateTeamPieces([gladPieces]).score,
    noblesse: handle.prepareTeamSetCombos({ [actorId]: { [sets[1].id]: 4 } })!.evaluateTeamPieces([nobPieces]).score,
  };
}
