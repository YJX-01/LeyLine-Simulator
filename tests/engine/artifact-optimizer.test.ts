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
  applyTimelineArtifactReplacements,
  collectEngineCandidateSets,
  createFastArtifactEvaluator,
  filterArtifactPool,
  optimizeArtifacts,
  runArtifactOptimizationWorkflow,
  type FastArtifactPiece,
  type OptimizerProgress,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
} from '@leyline/engine';
import { createSeededRandom, loadTestBuild } from '../helpers/test-fixtures';
import { addTimelineActor, addTimelineHit, createTimelineProject } from '../helpers/timeline-fixtures';

type Slot = Build['artifacts'][number]['slot'];
const SLOTS: readonly Slot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

const SUBSTAT_ROLL_TABLE: Readonly<Record<StatKey, readonly number[]>> = {
  hp: [209.13, 239.0, 268.88, 298.75],
  hpPercent: [0.0408, 0.0466, 0.0525, 0.0583],
  attack: [13.62, 15.56, 17.51, 19.45],
  attackPercent: [0.0408, 0.0466, 0.0525, 0.0583],
  defense: [16.2, 18.52, 20.83, 23.15],
  defensePercent: [0.051, 0.0583, 0.0656, 0.0729],
  critRate: [0.0272, 0.0311, 0.035, 0.0389],
  critDamage: [0.0544, 0.0622, 0.0699, 0.0777],
  energyRecharge: [0.0453, 0.0518, 0.0583, 0.0648],
  elementalMastery: [16.32, 18.65, 20.98, 23.31],
  physicalBonus: [0],
  anemoBonus: [0],
  geoBonus: [0],
  electroBonus: [0],
  hydroBonus: [0],
  pyroBonus: [0],
  cryoBonus: [0],
  dendroBonus: [0],
  healingBonus: [0],
};
const SUBSTAT_POOL: readonly StatKey[] = [
  'hp',
  'hpPercent',
  'attack',
  'attackPercent',
  'defense',
  'defensePercent',
  'critRate',
  'critDamage',
  'energyRecharge',
  'elementalMastery',
];

function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const piece of pieces) counts[piece.setId] = (counts[piece.setId] ?? 0) + 1;
  return counts;
}

function comboKey(pieces: readonly FastArtifactPiece[]): string {
  const bySlot = new Map(pieces.map(p => [p.slot, p.id]));
  return SLOTS.map(slot => bySlot.get(slot)!).join('|');
}

function matchesSetConstraint(pieces: readonly FastArtifactPiece[], constraint: OptimizerSetConstraint): boolean {
  const counts = countSets(pieces);
  if (constraint.mode === 'set4') return (counts[constraint.setId] ?? 0) >= 4;
  if (constraint.mode === 'set2') return (counts[constraint.setId] ?? 0) >= 2 && (counts[constraint.setId] ?? 0) < 4;
  if (constraint.mode === 'any') return true;
  return constraint.pairs.some(([a, b]) => (a === b ? (counts[a] ?? 0) >= 4 : (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2));
}

function bruteForceOptimize(
  project: Project,
  actorId: string,
  recordId: string,
  candidateSets: readonly ArtifactSetDefinition[],
  inventory: readonly FastArtifactPiece[],
  setConstraint: OptimizerSetConstraint,
  topK: number,
  statConstraints?: OptimizerStatConstraints,
): { key: string; score: number; pieces: FastArtifactPiece[] }[] {
  const handle = createFastArtifactEvaluator({ project, actorId, recordId, candidateSets })!;
  const bySlot = SLOTS.map(slot => inventory.filter(piece => piece.slot === slot));
  const results: { key: string; score: number; pieces: FastArtifactPiece[] }[] = [];

  for (const p0 of bySlot[0]) {
    for (const p1 of bySlot[1]) {
      for (const p2 of bySlot[2]) {
        for (const p3 of bySlot[3]) {
          for (const p4 of bySlot[4]) {
            const combo = [p0, p1, p2, p3, p4];
            if (!matchesSetConstraint(combo, setConstraint)) continue;
            const counts = countSets(combo);
            const activeCounts: Record<string, number> = {};
            for (const [setId, cnt] of Object.entries(counts)) {
              if (cnt >= 4) activeCounts[setId] = 4;
              else if (cnt >= 2) activeCounts[setId] = 2;
            }
            const evaluator = handle.prepareSetCombo(activeCounts);
            if (!evaluator) continue;
            const evalRes = evaluator.evaluatePieces(combo, statConstraints);
            if (!evalRes.pass) continue;
            results.push({ key: comboKey(combo), score: evalRes.score, pieces: combo });
          }
        }
      }
    }
  }
  results.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return results.slice(0, topK);
}

function generateSmallInventory(
  count: number,
  setIds: readonly string[],
  mainTable: ArtifactMainTable,
  seed: number,
): FastArtifactPiece[] {
  const rng = createSeededRandom(seed);
  const sandsMains: StatKey[] = ['hpPercent', 'attackPercent', 'defensePercent', 'energyRecharge', 'elementalMastery'];
  const gobletMains: StatKey[] = ['hpPercent', 'attackPercent', 'anemoBonus', 'pyroBonus', 'elementalMastery'];
  const circletMains: StatKey[] = ['hpPercent', 'attackPercent', 'critRate', 'critDamage'];
  const pieces: FastArtifactPiece[] = [];
  for (let i = 0; i < count; i++) {
    const slot = SLOTS[i % 5];
    const setId = setIds[Math.floor(rng() * setIds.length)];
    const rarity: 4 | 5 = rng() < 0.85 ? 5 : 4;
    const level = rarity === 5 ? (rng() < 0.85 ? 20 : 16) : 16;
    const mainStat: StatKey = slot === 'flower'
      ? 'hp'
      : slot === 'plume'
        ? 'attack'
        : slot === 'sands'
          ? sandsMains[Math.floor(rng() * sandsMains.length)]
          : slot === 'goblet'
            ? gobletMains[Math.floor(rng() * gobletMains.length)]
            : circletMains[Math.floor(rng() * circletMains.length)];
    const pool = SUBSTAT_POOL.filter(s => s !== mainStat);
    const chosen: StatKey[] = [];
    for (let k = 0; k < 4; k++) {
      const idx = Math.floor(rng() * (pool.length - k));
      chosen.push(pool[idx]);
      pool[idx] = pool[pool.length - 1 - k];
    }
    const totalRolls = rarity === 5 ? (level === 20 ? 8 : 7) : 5;
    const rolls = [1, 1, 1, 1];
    for (let r = 4; r < totalRolls; r++) rolls[Math.floor(rng() * 4)]++;
    const substats = chosen.map((stat, idx) => {
      const tiers = SUBSTAT_ROLL_TABLE[stat];
      let val = 0;
      for (let r = 0; r < rolls[idx]; r++) {
        val += tiers[Math.floor(rng() * tiers.length)] * (rarity === 4 ? 0.8 : 1);
      }
      return { stat, value: Number(val.toFixed(6)) };
    });
    pieces.push({ id: `art-${String(i).padStart(4, '0')}`, setId, slot, mainStat, mainValue: mainTable[rarity][mainStat][level], substats });
  }
  return pieces;
}

describe('single-actor artifact optimizer exactness, constraints, abort, and non-monotonic valve', () => {
  let jean: Build;
  let glad: ArtifactSetDefinition;
  let shime: ArtifactSetDefinition;
  let crimson: ArtifactSetDefinition;
  let emblem: ArtifactSetDefinition;
  let noblesse: ArtifactSetDefinition;
  let mainTable: ArtifactMainTable;
  let candidateSets: ArtifactSetDefinition[];
  let project: Project;
  let actorId: string;
  let recordId: string;

  beforeAll(async () => {
    [jean, glad, shime, crimson, emblem, noblesse, mainTable] = await Promise.all([
      loadTestBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    candidateSets = [glad, shime, crimson, emblem, noblesse];
    project = createTimelineProject('opt-single');
    actorId = addTimelineActor(project, jean, 'jean');
    recordId = addTimelineHit(project, actorId, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
  });

  it('matches brute-force enumeration 100% on mixed +16/+20 small pools across set4 and multi-pair set22', () => {
    const smallPool: FastArtifactPiece[] = [
      { id: 'f-glad-20', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'critRate', value: 0.101 }, { stat: 'critDamage', value: 0.141 }] },
      { id: 'f-glad-16', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[4].hp[16], substats: [{ stat: 'critRate', value: 0.062 }, { stat: 'critDamage', value: 0.195 }] },
      { id: 'f-shime-20', setId: shime.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'critRate', value: 0.132 }, { stat: 'critDamage', value: 0.181 }] },
      { id: 'p-glad-20', setId: glad.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.212 }] },
      {
        id: 'p-shime-20',
        setId: shime.id,
        slot: 'plume',
        mainStat: 'attack',
        mainValue: mainTable[5].attack[20],
        substats: [
          { stat: 'critRate', value: 0.097 },
          { stat: 'critDamage', value: 0.148 },
          { stat: 'hpPercent', value: 0.111 },
        ],
      },
      { id: 'p-crim-16', setId: crimson.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[16], substats: [{ stat: 'critDamage', value: 0.291 }] },
      { id: 's-glad-20', setId: glad.id, slot: 'sands', mainStat: 'attackPercent', mainValue: mainTable[5].attackPercent[20], substats: [{ stat: 'critRate', value: 0.093 }, { stat: 'energyRecharge', value: 0.162 }] },
      { id: 's-shime-16', setId: shime.id, slot: 'sands', mainStat: 'hpPercent', mainValue: mainTable[4].hpPercent[16], substats: [{ stat: 'critDamage', value: 0.187 }, { stat: 'energyRecharge', value: 0.11 }] },
      { id: 's-nob-20', setId: noblesse.id, slot: 'sands', mainStat: 'energyRecharge', mainValue: mainTable[5].energyRecharge[20], substats: [{ stat: 'critRate', value: 0.105 }, { stat: 'critDamage', value: 0.14 }] },
      { id: 'g-glad-20', setId: glad.id, slot: 'goblet', mainStat: 'anemoBonus', mainValue: mainTable[5].anemoBonus[20], substats: [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.194 }] },
      { id: 'g-crim-20', setId: crimson.id, slot: 'goblet', mainStat: 'anemoBonus', mainValue: mainTable[5].anemoBonus[20], substats: [{ stat: 'critRate', value: 0.121 }, { stat: 'attackPercent', value: 0.099 }] },
      { id: 'c-glad-20', setId: glad.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[5].critDamage[20], substats: [{ stat: 'critRate', value: 0.105 }, { stat: 'attackPercent', value: 0.099 }] },
      { id: 'c-shime-20', setId: shime.id, slot: 'circlet', mainStat: 'critRate', mainValue: mainTable[5].critRate[20], substats: [{ stat: 'critDamage', value: 0.21 }, { stat: 'energyRecharge', value: 0.117 }] },
      { id: 'c-nob-20', setId: noblesse.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[5].critDamage[20], substats: [{ stat: 'critRate', value: 0.132 }] },
    ];

    const scenarios: { label: string; setConstraint: OptimizerSetConstraint; statConstraints?: OptimizerStatConstraints; topK: number }[] = [
      { label: 'set4-top1', setConstraint: { mode: 'set4', setId: glad.id }, topK: 1 },
      { label: 'set4-top5', setConstraint: { mode: 'set4', setId: glad.id }, topK: 5 },
      { label: 'set22-pairs', setConstraint: { mode: 'set22', pairs: [[glad.id, shime.id], [glad.id, crimson.id]] }, topK: 5 },
      { label: 'set22-er-floor', setConstraint: { mode: 'set22', pairs: [[glad.id, shime.id], [glad.id, noblesse.id]] }, statConstraints: { minEnergyRecharge: 1.2 }, topK: 5 },
    ];

    for (const sc of scenarios) {
      const bf = bruteForceOptimize(project, actorId, recordId, candidateSets, smallPool, sc.setConstraint, sc.topK, sc.statConstraints);
      const opt = optimizeArtifacts({
        project,
        actorId,
        recordId,
        candidateSets,
        inventory: smallPool,
        setConstraint: sc.setConstraint,
        statConstraints: sc.statConstraints,
        searchMode: 'exact-bnb',
        topK: sc.topK,
      });
      expect(opt.status, sc.label).toBe('completed');
      expect(opt.candidates.length, sc.label).toBe(bf.length);
      for (let i = 0; i < bf.length; i++) {
        expect(comboKey(opt.candidates[i].pieces), `${sc.label} #${i}`).toBe(bf[i].key);
        expect(Math.abs(opt.candidates[i].score - bf[i].score) / bf[i].score, `${sc.label} #${i} score`).toBeLessThan(1e-9);
      }
    }
  });

  it('handles infeasible, unsupported, progress callbacks, cooperative abort, and heuristic-prefilter', () => {
    const inventory = generateSmallInventory(150, candidateSets.map(s => s.id), mainTable, 777);

    expect(optimizeArtifacts({ project, actorId, recordId, candidateSets, inventory, setConstraint: { mode: 'set4', setId: glad.id }, statConstraints: { minCritRate: 3.0 } }).status).toBe('infeasible');
    expect(optimizeArtifacts({ project, actorId, recordId, candidateSets, inventory, setConstraint: { mode: 'set22', pairs: [] } }).status).toBe('infeasible');
    expect(optimizeArtifacts({ project, actorId, recordId, candidateSets, inventory: inventory.filter(p => p.slot !== 'circlet'), setConstraint: { mode: 'set4', setId: glad.id } }).status).toBe('infeasible');
    expect(optimizeArtifacts({ project, actorId, recordId, candidateSets: [glad], inventory, setConstraint: { mode: 'set4', setId: 'missing' } }).status).toBe('unsupported');
    expect(optimizeArtifacts({ project, actorId, recordId: 'missing', candidateSets, inventory, setConstraint: { mode: 'set4', setId: glad.id } }).status).toBe('unsupported');

    const progressEvents: OptimizerProgress[] = [];
    let abortTriggered = false;
    const abortedRes = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory,
      setConstraint: { mode: 'set22', pairs: [[glad.id, shime.id], [shime.id, crimson.id], [glad.id, emblem.id]] },
      topK: 5,
      onProgress: progress => {
        progressEvents.push(progress);
        if (progress.evaluated >= 2048) abortTriggered = true;
      },
      shouldAbort: () => abortTriggered,
    });
    expect(abortTriggered).toBe(true);
    expect(abortedRes.status).toBe('aborted');
    expect(progressEvents.length).toBeGreaterThanOrEqual(1);
    expect(abortedRes.candidates.length).toBeGreaterThan(0);

    const prefilter = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory,
      setConstraint: { mode: 'set22', pairs: [[glad.id, shime.id]] },
      statConstraints: { minEnergyRecharge: 1.55 },
      searchMode: 'heuristic-prefilter',
      prefilterLimitPerBucket: 6,
      topK: 3,
    });
    expect(prefilter.status).toBe('completed');
    expect(prefilter.candidates.length).toBeGreaterThan(0);
    for (const cand of prefilter.candidates) {
      expect(cand.panel.energyRecharge).toBeGreaterThanOrEqual(1.55 - 1e-9);
    }
  });

  it('disables upper-bound pruning on non-monotonic effects and still matches brute force', () => {
    const nmProject = structuredClone(project);
    const actorBuild = nmProject.candidate.actors[0].build!;
    actorBuild.character.calculation.bundle.sources.push({ id: 'test.source', kind: 'definition' });
    actorBuild.character.calculation.bundle.formulas.push({
      identity: { namespace: 'builtin', id: 'test.hp-penalty' },
      sources: ['test.source'],
      template: { id: 'linear-bonus', input: 'attribute', inputUnit: 'hp', outputUnit: 'scalar', rate: -0.0001, offset: 0, threshold: 0, cap: 0.8, output: 'bonus' },
    });
    actorBuild.character.calculation.bundle.effects.push({
      identity: { namespace: 'builtin', id: 'test.hp-penalty.effect' },
      sources: ['test.source'],
      activation: {},
      recipient: { role: 'owner' },
      trigger: { kind: 'permanent' },
      lifetime: { kind: 'permanent' },
      target: { kind: 'attribute', attribute: { namespace: 'builtin', id: 'attribute.attackPercent' } },
      appliesTo: {},
      application: 'always',
      priority: 0,
      stacking: { group: 'test.hp-penalty', scope: 'owner', policy: 'replace', maxStacks: 1, retain: 'latest' },
      value: {
        kind: 'formula',
        formula: { namespace: 'builtin', id: 'test.hp-penalty' },
        inputs: { attribute: { kind: 'attribute', actor: { role: 'owner' }, key: { namespace: 'builtin', id: 'attribute.hp' }, at: { kind: 'current', phase: 'same' } } },
        output: 'bonus',
      },
    });
    const tinyPool: FastArtifactPiece[] = [
      { id: 'nm-f1', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'hpPercent', value: 0.25 }, { stat: 'critRate', value: 0.03 }] },
      { id: 'nm-f2', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[4].hp[16], substats: [{ stat: 'critRate', value: 0.11 }, { stat: 'critDamage', value: 0.21 }] },
      { id: 'nm-p1', setId: glad.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critRate', value: 0.09 }, { stat: 'hpPercent', value: 0.15 }] },
      { id: 'nm-p2', setId: shime.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critDamage', value: 0.22 }] },
      { id: 'nm-s1', setId: glad.id, slot: 'sands', mainStat: 'attackPercent', mainValue: mainTable[5].attackPercent[20], substats: [{ stat: 'critRate', value: 0.1 }] },
      { id: 'nm-s2', setId: glad.id, slot: 'sands', mainStat: 'hpPercent', mainValue: mainTable[5].hpPercent[20], substats: [{ stat: 'critRate', value: 0.14 }] },
      { id: 'nm-g1', setId: glad.id, slot: 'goblet', mainStat: 'anemoBonus', mainValue: mainTable[5].anemoBonus[20], substats: [{ stat: 'critDamage', value: 0.18 }] },
      { id: 'nm-c1', setId: glad.id, slot: 'circlet', mainStat: 'critRate', mainValue: mainTable[5].critRate[20], substats: [{ stat: 'critDamage', value: 0.21 }] },
      { id: 'nm-c2', setId: shime.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[5].critDamage[20], substats: [{ stat: 'critRate', value: 0.1 }] },
    ];
    const bf = bruteForceOptimize(nmProject, actorId, recordId, [glad, shime], tinyPool, { mode: 'set4', setId: glad.id }, 3);
    const opt = optimizeArtifacts({
      project: nmProject,
      actorId,
      recordId,
      candidateSets: [glad, shime],
      inventory: tinyPool,
      setConstraint: { mode: 'set4', setId: glad.id },
      searchMode: 'exact-bnb',
      topK: 3,
    });
    expect(opt.hasNonMonotonicWarning).toBe(true);
    expect(opt.status).toBe('completed');
    expect(opt.candidates.map(c => comboKey(c.pieces))).toEqual(bf.map(b => b.key));
  });

  it('orchestrates calculator and timeline artifact optimization workflows with pool filtering and mode metadata', () => {
    const poolEntries = SLOTS.map((slot, idx) => ({
      id: `wf-art-${idx}`,
      level: 20,
      rarity: 5 as const,
      artifact: {
        id: `wf-art-${idx}`,
        setId: glad.id,
        slot,
        rarity: 5 as const,
        level: 20,
        mainStat: (slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? 'anemoBonus' : 'critRate') as StatKey,
        substats: [{ stat: 'critDamage' as StatKey, value: 0.21 }, { stat: 'attackPercent' as StatKey, value: 0.099 }],
      },
    }));
    const filtered = filterArtifactPool(poolEntries, mainTable, { minLevel: 20, fiveStarOnly: true });
    expect(filtered).toHaveLength(5);
    const sets = collectEngineCandidateSets(new Map([[glad.id, glad]]), project, filtered.map(f => f.fastPiece), [{ mode: 'set4', setId: glad.id }]);
    expect(sets.map(s => s.id)).toContain(glad.id);

    const calcRes = runArtifactOptimizationWorkflow({
      target: { source: 'calculator', project, actorId, recordIds: [recordId] },
      actorId,
      inventory: poolEntries,
      candidateSets: [glad, shime],
      config: { setConstraint: { mode: 'set4', setId: glad.id }, topK: 2 },
    });
    expect(calcRes.status).toBe('completed');
    expect(calcRes.mode).toBe('single');
    expect(calcRes.recordCount).toBe(1);
    expect(calcRes.candidates).toHaveLength(1);

    const replaced = applyTimelineArtifactReplacements(
      project,
      new Map([[actorId, { artifacts: poolEntries.map(e => ({ ...e.artifact, inventory: null, sourceRefs: [] })), sets: [glad] }]]),
    );
    expect(replaced.candidate.actors[0].build!.artifacts).toHaveLength(5);
  });
});
