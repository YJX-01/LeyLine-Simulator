import { beforeAll, describe, expect, it } from 'vitest';
import {
  getArtifactMain,
  getArtifactSet,
  getReactionCalculationBundle,
} from '@leyline/game-data';
import {
  putHitFact,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type Build,
  type CalculationBundle,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  evaluateTimeline,
  spawnBuffsForRecords,
  type FastArtifactPiece,
} from '@leyline/engine';
import { loadTestBuild } from '../helpers/test-fixtures';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineHit,
  createTimelineProject,
} from '../helpers/timeline-fixtures';

const REL_TOLERANCE = 1e-6;

function expectRelClose(actual: number, expected: number, label: string): void {
  const relErr = Math.abs(actual - expected) / Math.max(1e-12, Math.abs(expected));
  expect(relErr, `${label} (actual=${actual}, expected=${expected})`).toBeLessThan(REL_TOLERANCE);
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

function accumulateStats(pieces: readonly FastArtifactPiece[], keys: readonly StatKey[]): Float64Array {
  const idx = new Map(keys.map((k, i) => [k, i]));
  const totals = new Float64Array(keys.length);
  for (const piece of pieces) {
    const mi = idx.get(piece.mainStat);
    if (mi !== undefined) totals[mi] += piece.mainValue;
    for (const sub of piece.substats) {
      const si = idx.get(sub.stat);
      if (si !== undefined) totals[si] += sub.value;
    }
  }
  return totals;
}

function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const piece of pieces) counts[piece.setId] = (counts[piece.setId] ?? 0) + 1;
  return counts;
}

function compareAgainstTimeline(
  project: Project,
  actorId: string,
  recordId: string,
  pieces: readonly FastArtifactPiece[],
  candidateSets: readonly ArtifactSetDefinition[],
  label: string,
): void {
  const handle = createFastArtifactEvaluator({ project, actorId, recordId, candidateSets });
  expect(handle, `${label}: handle`).not.toBeNull();
  const combo = handle!.prepareSetCombo(countSets(pieces));
  expect(combo, `${label}: combo`).not.toBeNull();

  const cloned = structuredClone(project);
  const actor = cloned.candidate.actors.find(a => a.id === actorId)!;
  const setMap = new Map([...actor.build!.sets, ...candidateSets].map(s => [s.id, s]));
  actor.build = {
    ...actor.build!,
    artifacts: toBuildArtifacts(pieces),
    sets: [...new Set(pieces.map(p => p.setId))].flatMap(id => (setMap.has(id) ? [setMap.get(id)!] : [])),
  };
  const evaluated = evaluateTimeline(cloned);
  const point = evaluated.points.find(p => p.id === recordId)!;
  const vec = accumulateStats(pieces, handle!.statKeys);
  const fastPieces = combo!.evaluatePieces(pieces);
  const fastStats = combo!.evaluateStats(vec);
  const panel = combo!.readPanel(vec);

  expectRelClose(fastPieces.score, point.value!, `${label}: evaluatePieces`);
  expectRelClose(fastStats.score, point.value!, `${label}: evaluateStats`);
  expectRelClose(panel.attack, point.real!.panel.stats.attack!, `${label}: panel.attack`);
  expectRelClose(panel.critRate, point.real!.panel.stats.critRate!, `${label}: panel.critRate`);
  expectRelClose(panel.critDamage, point.real!.panel.stats.critDamage!, `${label}: panel.critDamage`);
}

function makeSampleFive(mainTable: ArtifactMainTable, sets: [string, string, string, string, string]): FastArtifactPiece[] {
  const m = mainTable[5];
  return [
    {
      id: 'f',
      setId: sets[0],
      slot: 'flower',
      mainStat: 'hp',
      mainValue: m.hp[20],
      substats: [
        { stat: 'critRate', value: 0.105 },
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
      ],
    },
    {
      id: 'p',
      setId: sets[1],
      slot: 'plume',
      mainStat: 'attack',
      mainValue: m.attack[20],
      substats: [
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.28 },
        { stat: 'elementalMastery', value: 42 },
      ],
    },
    {
      id: 's',
      setId: sets[2],
      slot: 'sands',
      mainStat: 'attackPercent',
      mainValue: m.attackPercent[20],
      substats: [
        { stat: 'critRate', value: 0.14 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'energyRecharge', value: 0.117 },
      ],
    },
    { id: 'g', setId: sets[3], slot: 'goblet', mainStat: 'anemoBonus', mainValue: m.anemoBonus[20], substats: [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.194 }] },
    { id: 'c', setId: sets[4], slot: 'circlet', mainStat: 'critDamage', mainValue: m.critDamage[20], substats: [{ stat: 'critRate', value: 0.109 }, { stat: 'attackPercent', value: 0.111 }] },
  ];
}

describe('fast artifact evaluator parity against evaluateTimeline', () => {
  let mainTable: ArtifactMainTable;
  let reactionRules: CalculationBundle;
  let glad: ArtifactSetDefinition;
  let shime: ArtifactSetDefinition;
  let emblem: ArtifactSetDefinition;
  let noblesse: ArtifactSetDefinition;
  let crimson: ArtifactSetDefinition;
  let wanderer: ArtifactSetDefinition;
  let jeanFav: Build;
  let jeanJade: Build;
  let kaeyaFav: Build;
  let bennettFav: Build;
  let amberFav: Build;
  let nahidaFrag: Build;
  let kukiIron: Build;
  let xingqiuSac: Build;
  let ineffaFav: Build;

  beforeAll(async () => {
    [
      mainTable,
      reactionRules,
      glad,
      shime,
      emblem,
      noblesse,
      crimson,
      wanderer,
      jeanFav,
      jeanJade,
      kaeyaFav,
      bennettFav,
      amberFav,
      nahidaFrag,
      kukiIron,
      xingqiuSac,
      ineffaFav,
    ] = await Promise.all([
      getArtifactMain(),
      getReactionCalculationBundle(),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('wandererstroupe'),
      loadTestBuild('jean', 'favoniussword'),
      loadTestBuild('jean', 'primordialjadecutter'),
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('amber', 'favoniuswarbow'),
      loadTestBuild('nahida', 'sacrificialfragments'),
      loadTestBuild('kukishinobu', 'ironsting'),
      loadTestBuild('xingqiu', 'sacrificialsword'),
      loadTestBuild('ineffa', 'favoniuslance'),
    ]);
  });

  it('matches 4pc, 2+2pc, combo caching, and rejects invalid set combinations', () => {
    const project = createTimelineProject('fe-basic');
    const actorId = addTimelineActor(project, jeanFav, 'jean');
    const recordId = addTimelineHit(project, actorId, 'jean.normal.param1', 1000, { crit: 'expected', reaction: 'none' });
    const sets = [glad, shime, noblesse];

    compareAgainstTimeline(project, actorId, recordId, makeSampleFive(mainTable, [glad.id, glad.id, glad.id, glad.id, shime.id]), sets, '4pc-glad');
    compareAgainstTimeline(project, actorId, recordId, makeSampleFive(mainTable, [glad.id, glad.id, shime.id, shime.id, noblesse.id]), sets, '2+2pc-glad-shime');

    const handle = createFastArtifactEvaluator({ project, actorId, recordId, candidateSets: sets })!;
    expect(handle.prepareSetCombo({ [glad.id]: 2, [shime.id]: 2 })).toBe(handle.prepareSetCombo({ [shime.id]: 2, [glad.id]: 2, [noblesse.id]: 0 }));
    expect(handle.prepareSetCombo({ [glad.id]: 4, [shime.id]: 2 })).toBeNull();
    expect(createFastArtifactEvaluator({ project, actorId: 'missing', recordId, candidateSets: sets })).toBeNull();
  });

  it('matches stat conversions (Jade Cutter HP->ATK and Emblem 4pc ER->Burst DMG)', () => {
    const jcProj = createTimelineProject('fe-jc');
    const jId = addTimelineActor(jcProj, jeanJade, 'jean');
    const jRec = addTimelineHit(jcProj, jId, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
    const jcPieces = makeSampleFive(mainTable, [glad.id, glad.id, glad.id, glad.id, glad.id]);
    jcPieces[2] = { id: 'hp-s', setId: glad.id, slot: 'sands', mainStat: 'hpPercent', mainValue: mainTable[5].hpPercent[20], substats: [{ stat: 'hp', value: 747 }, { stat: 'critRate', value: 0.097 }] };
    compareAgainstTimeline(jcProj, jId, jRec, jcPieces, [glad], 'jade-cutter');

    const emProj = createTimelineProject('fe-emblem');
    const kId = addTimelineActor(emProj, kaeyaFav, 'kaeya');
    const qId = addTimelineAction(emProj, kId, 'kaeya.burst', 0);
    const kRec = addTimelineHit(emProj, kId, 'kaeya.burst.param1', 500, { crit: 'expected', reaction: 'none', capture: { recordId: qId, phase: 'before' } });
    const emPieces: FastArtifactPiece[] = [
      { id: 'ef', setId: emblem.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'energyRecharge', value: 0.162 }, { stat: 'critRate', value: 0.07 }] },
      { id: 'ep', setId: emblem.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'energyRecharge', value: 0.11 }, { stat: 'critRate', value: 0.105 }] },
      { id: 'es', setId: emblem.id, slot: 'sands', mainStat: 'energyRecharge', mainValue: mainTable[5].energyRecharge[20], substats: [{ stat: 'critDamage', value: 0.21 }] },
      { id: 'eg', setId: emblem.id, slot: 'goblet', mainStat: 'cryoBonus', mainValue: mainTable[5].cryoBonus[20], substats: [{ stat: 'critRate', value: 0.066 }] },
      { id: 'ec', setId: glad.id, slot: 'circlet', mainStat: 'critRate', mainValue: mainTable[5].critRate[20], substats: [{ stat: 'critDamage', value: 0.249 }] },
    ];
    compareAgainstTimeline(emProj, kId, kRec, emPieces, [emblem, glad], 'emblem-4pc');
  });

  it('matches amplifying, additive, transformative, and multi-contributor lunar reactions', () => {
    const emPieces = (setA: string, setB: string, goblet: StatKey): FastArtifactPiece[] => [
      { id: 'rf', setId: setA, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'elementalMastery', value: 65 }, { stat: 'critRate', value: 0.07 }] },
      { id: 'rp', setId: setA, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'elementalMastery', value: 42 }, { stat: 'attackPercent', value: 0.111 }] },
      { id: 'rs', setId: setA, slot: 'sands', mainStat: 'elementalMastery', mainValue: mainTable[5].elementalMastery[20], substats: [{ stat: 'critRate', value: 0.101 }] },
      { id: 'rg', setId: setA, slot: 'goblet', mainStat: goblet, mainValue: mainTable[5][goblet][20], substats: [{ stat: 'critDamage', value: 0.21 }] },
      { id: 'rc', setId: setB, slot: 'circlet', mainStat: 'critRate', mainValue: mainTable[5].critRate[20], substats: [{ stat: 'elementalMastery', value: 44 }] },
    ];

    const vapeProj = createTimelineProject('fe-vape');
    const bId = addTimelineActor(vapeProj, bennettFav, 'bennett');
    addTimelineActor(vapeProj, amberFav, 'amber');
    const bRec = addTimelineHit(vapeProj, bId, 'bennett.burst.param1', 1000, { crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } });
    compareAgainstTimeline(vapeProj, bId, bRec, emPieces(crimson.id, noblesse.id, 'pyroBonus'), [crimson, noblesse], 'vaporize-crimson');

    const spreadProj = createTimelineProject('fe-spread');
    const nId = addTimelineActor(spreadProj, nahidaFrag, 'nahida');
    const nRec = addTimelineHit(spreadProj, nId, 'nahida.skill.param3', 1000, { crit: 'expected', reaction: { type: 'spread', trigger: 'record-owner' } });
    const rec = spreadProj.timeline.find(r => r.id === nRec)!;
    rec.damage!.facts = [];
    putHitFact(rec.damage!.facts, { kind: 'actor', id: nId }, 'onField', { kind: 'boolean', value: true });
    putHitFact(rec.damage!.facts, { kind: 'actor', id: nId }, 'nahida.inShrine', { kind: 'boolean', value: false });
    compareAgainstTimeline(spreadProj, nId, nRec, emPieces(wanderer.id, wanderer.id, 'dendroBonus'), [wanderer], 'spread-nahida');

    const hbProj = createTimelineProject('fe-hb');
    hbProj.reactionRules = reactionRules;
    const kId = addTimelineActor(hbProj, kukiIron, 'kuki');
    const hbId = 'hb-rec';
    hbProj.timeline.push({
      id: hbId,
      actor: kId,
      kind: 'damage',
      timeMs: 1000,
      order: 0,
      reactionEvent: {
        family: 'hyperbloom',
        element: 'dendro',
        triggerActorId: kId,
        contributors: [{ actorId: kId, qualified: true, crit: 'noncritical' }],
      },
    });
    compareAgainstTimeline(hbProj, kId, hbId, emPieces(wanderer.id, wanderer.id, 'electroBonus'), [wanderer], 'hyperbloom');

    const lunarProj = createTimelineProject('fe-lunar');
    lunarProj.reactionRules = reactionRules;
    const lk = addTimelineActor(lunarProj, kukiIron, 'kuki');
    const lx = addTimelineActor(lunarProj, xingqiuSac, 'xingqiu');
    addTimelineActor(lunarProj, ineffaFav, 'ineffa');
    const lunarId = 'lc-rec';
    lunarProj.timeline.push({
      id: lunarId,
      actor: lk,
      kind: 'damage',
      timeMs: 1000,
      order: 0,
      reactionEvent: {
        family: 'lunar-charged',
        element: 'electro',
        contributors: [
          { actorId: lk, qualified: true, crit: 'expected' },
          { actorId: lx, qualified: true, crit: 'expected' },
        ],
        jointCrit: [
          { id: 'both', probability: 0.25, critical: { [lk]: true, [lx]: true } },
          { id: 'first', probability: 0.25, critical: { [lk]: true, [lx]: false } },
          { id: 'second', probability: 0.25, critical: { [lk]: false, [lx]: true } },
          { id: 'none', probability: 0.25, critical: { [lk]: false, [lx]: false } },
        ],
      },
    });
    compareAgainstTimeline(lunarProj, lk, lunarId, emPieces(wanderer.id, noblesse.id, 'electroBonus'), [wanderer, noblesse], 'lunar-charged');
  });

  it('syncs multi-hit forced expected mode and teammate Noblesse 4pc buff on Bennett burst', () => {
    const bennettPieces = makeSampleFive(mainTable, [glad.id, glad.id, glad.id, glad.id, glad.id]);
    const bennettBuild: Build = { ...structuredClone(bennettFav), sets: [glad], artifacts: toBuildArtifacts(bennettPieces) };
    const p = createTimelineProject('fe-multi');
    const bid = addTimelineActor(p, bennettBuild, 'bennett');
    const jid = addTimelineActor(p, jeanJade, 'jean');
    const qId = addTimelineAction(p, bid, 'bennett.burst', 0);
    const bHit = addTimelineHit(p, bid, 'bennett.skill.param1', 1000, { crit: 'critical', reaction: 'none' });
    const jHit = addTimelineHit(p, jid, 'jean.skill.param1', 2000, { crit: 'noncritical', reaction: 'none' });
    spawnBuffsForRecords(p, [qId]);

    const handle = createFastArtifactEvaluator({
      project: p,
      actorId: bid,
      recordIds: [bHit, jHit, bHit],
      candidateSets: [glad, noblesse],
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
    })!;
    const nobPieces = bennettPieces.map(piece => ({ ...piece, setId: noblesse.id }));
    const fastNob = handle.prepareSetCombo({ [noblesse.id]: 4 })!.evaluatePieces(nobPieces);

    const slow = structuredClone(p);
    for (const r of slow.timeline) {
      if (r.damage) r.damage.crit = 'expected';
    }
    const ba = slow.candidate.actors.find(a => a.id === bid)!;
    ba.build = { ...ba.build!, sets: [noblesse], artifacts: toBuildArtifacts(nobPieces) };
    slow.buffs = [];
    spawnBuffsForRecords(slow, [qId]);
    const slowSum = evaluateTimeline(slow).points.filter(pt => pt.id === bHit || pt.id === jHit).reduce((s, pt) => s + (pt.value ?? 0), 0);
    expectRelClose(fastNob.score, slowSum, 'swapped-noblesse-multi-hit');
  });
});
