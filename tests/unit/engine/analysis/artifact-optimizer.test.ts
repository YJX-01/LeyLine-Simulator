import { describe, expect, it } from 'vitest';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getWeapon,
} from '@leyline/game-data';
import {
  APP_VERSION,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  optimizeArtifacts,
  type FastArtifactPiece,
  type OptimizerProgress,
  type OptimizerSetConstraint,
  type OptimizerStatConstraints,
} from '@leyline/engine';
import {
  addActorFromBuild,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

type ArtifactSlot = Build['artifacts'][number]['slot'];

const SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function makeBuild(
  characterId: string,
  weaponId: string,
): Promise<Build> {
  const [character, weapon, artifactMain, sources] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    getArtifactMain(),
    getBuildSources(),
  ]);
  return {
    kind: 'calculation-build',
    ...sources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    artifactMain,
    sets: [],
    artifacts: [],
    level: 90,
    ascension: 6,
    constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };
}

function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const piece of pieces) {
    counts[piece.setId] = (counts[piece.setId] ?? 0) + 1;
  }
  return counts;
}

function comboKey(pieces: readonly FastArtifactPiece[]): string {
  const bySlot = new Map(pieces.map(p => [p.slot, p.id]));
  return SLOTS.map(slot => bySlot.get(slot)!).join('|');
}

function matchesSetConstraint(
  pieces: readonly FastArtifactPiece[],
  constraint: OptimizerSetConstraint,
): boolean {
  const counts = countSets(pieces);
  if (constraint.mode === 'set4') {
    return (counts[constraint.setId] ?? 0) >= 4;
  }
  if (constraint.mode === 'set2') {
    return (counts[constraint.setId] ?? 0) >= 2 && (counts[constraint.setId] ?? 0) < 4;
  }
  if (constraint.mode === 'any') {
    return true;
  }
  return constraint.pairs.some(([a, b]) => {
    if (a === b) return (counts[a] ?? 0) >= 4;
    return (counts[a] ?? 0) >= 2 && (counts[b] ?? 0) >= 2;
  });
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
            results.push({
              key: comboKey(combo),
              score: evalRes.score,
              pieces: combo,
            });
          }
        }
      }
    }
  }

  results.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return results.slice(0, topK);
}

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

function generateSyntheticInventory(
  count: number,
  setIds: readonly string[],
  mainTable: Build['artifactMain'],
  seed: number,
): FastArtifactPiece[] {
  const rng = createMulberry32(seed);
  const pickWeighted = <T>(entries: readonly [T, number][]): T => {
    const total = entries.reduce((acc, [, w]) => acc + w, 0);
    let r = rng() * total;
    for (const [val, weight] of entries) {
      r -= weight;
      if (r <= 0) return val;
    }
    return entries[entries.length - 1][0];
  };

  const sandsMainWeights: readonly [StatKey, number][] = [
    ['hpPercent', 26],
    ['attackPercent', 27],
    ['defensePercent', 27],
    ['energyRecharge', 10],
    ['elementalMastery', 10],
  ];
  const gobletMainWeights: readonly [StatKey, number][] = [
    ['hpPercent', 19],
    ['attackPercent', 19],
    ['defensePercent', 19],
    ['elementalMastery', 3],
    ['anemoBonus', 5],
    ['pyroBonus', 5],
    ['hydroBonus', 5],
    ['electroBonus', 5],
    ['cryoBonus', 5],
    ['geoBonus', 5],
    ['dendroBonus', 5],
    ['physicalBonus', 5],
  ];
  const circletMainWeights: readonly [StatKey, number][] = [
    ['hpPercent', 22],
    ['attackPercent', 22],
    ['defensePercent', 22],
    ['critRate', 10],
    ['critDamage', 10],
    ['healingBonus', 10],
    ['elementalMastery', 4],
  ];

  const pieces: FastArtifactPiece[] = [];
  for (let i = 0; i < count; i++) {
    const slot = SLOTS[i % 5];
    const setId = setIds[Math.floor(rng() * setIds.length)];
    const rarity: 4 | 5 = rng() < 0.88 ? 5 : 4;
    const level = rarity === 5 ? (rng() < 0.9 ? 20 : 16) : 16;

    const mainStat: StatKey = slot === 'flower'
      ? 'hp'
      : slot === 'plume'
        ? 'attack'
        : slot === 'sands'
          ? pickWeighted(sandsMainWeights)
          : slot === 'goblet'
            ? pickWeighted(gobletMainWeights)
            : pickWeighted(circletMainWeights);

    const mainValue = mainTable[rarity][mainStat][level];
    const availableSubs = SUBSTAT_POOL.filter(stat => stat !== mainStat);
    const chosenSubs: StatKey[] = [];
    for (let k = 0; k < 4; k++) {
      const idx = Math.floor(rng() * (availableSubs.length - k));
      chosenSubs.push(availableSubs[idx]);
      availableSubs[idx] = availableSubs[availableSubs.length - 1 - k];
    }

    const totalRolls = rarity === 5 ? (level === 20 ? (rng() < 0.25 ? 9 : 8) : 7) : 5;
    const rollCounts = [1, 1, 1, 1];
    for (let r = 4; r < totalRolls; r++) {
      rollCounts[Math.floor(rng() * 4)]++;
    }

    const substats = chosenSubs.map((stat, idx) => {
      const tiers = SUBSTAT_ROLL_TABLE[stat];
      let val = 0;
      for (let r = 0; r < rollCounts[idx]; r++) {
        const tierIdx = Math.floor(rng() * tiers.length);
        val += tiers[tierIdx] * (rarity === 4 ? 0.8 : 1);
      }
      return { stat, value: Number(val.toFixed(6)) };
    });

    pieces.push({
      id: `art-${String(i).padStart(4, '0')}`,
      setId,
      slot,
      mainStat,
      mainValue,
      substats,
    });
  }
  return pieces;
}

describe('optimizeArtifacts', () => {
  it('matches brute-force enumeration 100% on small set4 and multi-pair set22 pools (K=1 & K=5, mixed +16/+20)', async () => {
    const [jean, glad, shime, crimson, noblesse, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    const candidateSets = [glad, shime, crimson, noblesse];

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    // Small mixed pool with +16/+20 4*/5* main stats & overlapping sets to test both Mona fixes
    const smallPool: FastArtifactPiece[] = [
      // Flowers
      { id: 'f-glad-20', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'critRate', value: 0.101 }, { stat: 'critDamage', value: 0.141 }, { stat: 'attackPercent', value: 0.053 }] },
      { id: 'f-glad-16', setId: glad.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[4].hp[16], substats: [{ stat: 'critRate', value: 0.062 }, { stat: 'critDamage', value: 0.195 }] },
      { id: 'f-shime-20', setId: shime.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'critRate', value: 0.132 }, { stat: 'critDamage', value: 0.181 }] },
      { id: 'f-crim-20', setId: crimson.id, slot: 'flower', mainStat: 'hp', mainValue: mainTable[5].hp[20], substats: [{ stat: 'critRate', value: 0.074 }, { stat: 'critDamage', value: 0.254 }] },
      // Plumes
      { id: 'p-glad-20', setId: glad.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.212 }] },
      { id: 'p-shime-20', setId: shime.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critRate', value: 0.097 }, { stat: 'critDamage', value: 0.148 }, { stat: 'hpPercent', value: 0.111 }] },
      { id: 'p-crim-16', setId: crimson.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[16], substats: [{ stat: 'critDamage', value: 0.291 }] },
      { id: 'p-nob-20', setId: noblesse.id, slot: 'plume', mainStat: 'attack', mainValue: mainTable[5].attack[20], substats: [{ stat: 'critRate', value: 0.144 }, { stat: 'critDamage', value: 0.197 }, { stat: 'attackPercent', value: 0.099 }] },
      // Sands (mix ATK%, HP%, ER% +16/+20)
      { id: 's-glad-20', setId: glad.id, slot: 'sands', mainStat: 'attackPercent', mainValue: mainTable[5].attackPercent[20], substats: [{ stat: 'critRate', value: 0.071 }, { stat: 'critDamage', value: 0.203 }] },
      { id: 's-glad-16', setId: glad.id, slot: 'sands', mainStat: 'attackPercent', mainValue: mainTable[5].attackPercent[16], substats: [{ stat: 'critRate', value: 0.109 }, { stat: 'critDamage', value: 0.132 }] },
      { id: 's-shime-20', setId: shime.id, slot: 'sands', mainStat: 'hpPercent', mainValue: mainTable[5].hpPercent[20], substats: [{ stat: 'critRate', value: 0.112 }, { stat: 'critDamage', value: 0.221 }] },
      { id: 's-crim-20', setId: crimson.id, slot: 'sands', mainStat: 'energyRecharge', mainValue: mainTable[5].energyRecharge[20], substats: [{ stat: 'critRate', value: 0.105 }, { stat: 'critDamage', value: 0.232 }, { stat: 'attackPercent', value: 0.093 }] },
      // Goblets (Anemo%, ATK%, Cryo%)
      { id: 'g-glad-anemo', setId: glad.id, slot: 'goblet', mainStat: 'anemoBonus', mainValue: mainTable[5].anemoBonus[20], substats: [{ stat: 'critRate', value: 0.068 }, { stat: 'critDamage', value: 0.189 }] },
      { id: 'g-shime-atk', setId: shime.id, slot: 'goblet', mainStat: 'attackPercent', mainValue: mainTable[5].attackPercent[20], substats: [{ stat: 'critRate', value: 0.136 }, { stat: 'critDamage', value: 0.211 }] },
      { id: 'g-crim-anemo', setId: crimson.id, slot: 'goblet', mainStat: 'anemoBonus', mainValue: mainTable[5].anemoBonus[20], substats: [{ stat: 'critRate', value: 0.103 }, { stat: 'critDamage', value: 0.244 }] },
      { id: 'g-nob-cryo', setId: noblesse.id, slot: 'goblet', mainStat: 'cryoBonus', mainValue: mainTable[5].cryoBonus[20], substats: [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }] },
      // Circlets (CR, CD, ATK%)
      { id: 'c-glad-cd', setId: glad.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[5].critDamage[20], substats: [{ stat: 'critRate', value: 0.114 }, { stat: 'attackPercent', value: 0.105 }] },
      { id: 'c-shime-cr', setId: shime.id, slot: 'circlet', mainStat: 'critRate', mainValue: mainTable[5].critRate[20], substats: [{ stat: 'critDamage', value: 0.273 }, { stat: 'attackPercent', value: 0.058 }] },
      { id: 'c-crim-cd', setId: crimson.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[5].critDamage[20], substats: [{ stat: 'critRate', value: 0.079 }, { stat: 'hpPercent', value: 0.099 }] },
      { id: 'c-nob-cd-16', setId: noblesse.id, slot: 'circlet', mainStat: 'critDamage', mainValue: mainTable[4].critDamage[16], substats: [{ stat: 'critRate', value: 0.119 }] },
    ];

    const verifyAgainstBruteForce = (setConstraint: OptimizerSetConstraint, topK: number, label: string, statConstraints?: OptimizerStatConstraints): void => {
      const bf = bruteForceOptimize(project, actorId, recordId, candidateSets, smallPool, setConstraint, topK, statConstraints);
      const opt = optimizeArtifacts({
        project,
        actorId,
        recordId,
        candidateSets,
        inventory: smallPool,
        setConstraint,
        statConstraints,
        searchMode: 'exact-bnb',
        topK,
      });
      expect(opt.status, label).toBe('completed');
      expect(opt.candidates.length, `${label} length`).toBe(bf.length);

      const seenKeys = new Set<string>();
      for (let i = 0; i < bf.length; i++) {
        const candKey = comboKey(opt.candidates[i].pieces);
        expect(seenKeys.has(candKey), `${label} duplicate key ${candKey}`).toBe(false);
        seenKeys.add(candKey);
        expect(candKey, `${label} rank ${i} combo`).toBe(bf[i].key);
        expect(Math.abs(opt.candidates[i].score - bf[i].score) / bf[i].score, `${label} rank ${i} score`).toBeLessThan(1e-9);
        expect(opt.candidates[i].setCounts).toEqual(countSets(opt.candidates[i].pieces));
      }
    };

    // 1. set4 (includes 5pc and 4pc+1off) at K=1 and K=5
    verifyAgainstBruteForce({ mode: 'set4', setId: glad.id }, 1, 'set4-K1');
    verifyAgainstBruteForce({ mode: 'set4', setId: glad.id }, 5, 'set4-K5');

    // 2. Multi-pair set22 with reversed duplicate pair & 3 distinct pairs at K=1 and K=5
    verifyAgainstBruteForce(
      {
        mode: 'set22',
        pairs: [
          [glad.id, shime.id],
          [shime.id, glad.id], // duplicate unordered pair
          [shime.id, crimson.id],
          [glad.id, crimson.id],
        ],
      },
      1,
      'multi-set22-K1',
    );
    verifyAgainstBruteForce(
      {
        mode: 'set22',
        pairs: [
          [glad.id, shime.id],
          [shime.id, glad.id],
          [shime.id, crimson.id],
          [glad.id, crimson.id],
        ],
      },
      5,
      'multi-set22-K5',
    );

    // 3. set22 with a === b treated as 4pc combined with an A+B pair
    verifyAgainstBruteForce(
      {
        mode: 'set22',
        pairs: [
          [glad.id, glad.id],
          [glad.id, shime.id],
        ],
      },
      5,
      'set22-with-4pc-pair',
    );

    // 4. Stat constraints (minEnergyRecharge + minCritRate + minAttack)
    verifyAgainstBruteForce(
      {
        mode: 'set22',
        pairs: [
          [glad.id, shime.id],
          [shime.id, crimson.id],
        ],
      },
      5,
      'constrained-set22-K5',
      {
        minEnergyRecharge: 1.45,
        minCritRate: 0.72,
        minAttack: 1700,
      },
    );
  });

  it('handles infeasible, unsupported, cooperative abort, progress callbacks, heuristic-prefilter, and non-monotonic valve', async () => {
    const [jean, glad, shime, crimson, emblem, noblesse, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    const candidateSets = [glad, shime, crimson, emblem, noblesse];

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const inventory = generateSyntheticInventory(150, candidateSets.map(s => s.id), mainTable, 777);

    // 1. Infeasible by impossible panel stat constraint
    const infeasibleRes = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory,
      setConstraint: { mode: 'set4', setId: glad.id },
      statConstraints: { minCritRate: 3.0 },
    });
    expect(infeasibleRes.status).toBe('infeasible');
    expect(infeasibleRes.candidates).toEqual([]);

    // 2. Infeasible by empty pairs / missing slot
    const emptyPairs = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory,
      setConstraint: { mode: 'set22', pairs: [] },
    });
    expect(emptyPairs.status).toBe('infeasible');

    const missingCirclet = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory: inventory.filter(p => p.slot !== 'circlet'),
      setConstraint: { mode: 'set4', setId: glad.id },
    });
    expect(missingCirclet.status).toBe('infeasible');

    // 3. Unsupported set or record
    const unsupportedSet = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets: [glad],
      inventory,
      setConstraint: { mode: 'set4', setId: 'missing-set-id' },
    });
    expect(unsupportedSet.status).toBe('unsupported');

    const unsupportedRecord = optimizeArtifacts({
      project,
      actorId,
      recordId: 'missing-record',
      candidateSets,
      inventory,
      setConstraint: { mode: 'set4', setId: glad.id },
    });
    expect(unsupportedRecord.status).toBe('unsupported');

    // 4. Progress callbacks & cooperative abort (> 2048 evaluations)
    const progressEvents: OptimizerProgress[] = [];
    let abortTriggered = false;
    const abortedRes = optimizeArtifacts({
      project,
      actorId,
      recordId,
      candidateSets,
      inventory,
      setConstraint: {
        mode: 'set22',
        pairs: [
          [glad.id, shime.id],
          [shime.id, crimson.id],
          [glad.id, emblem.id],
        ],
      },
      topK: 5,
      onProgress: progress => {
        progressEvents.push(progress);
        if (progress.evaluated >= 2048) {
          abortTriggered = true;
        }
      },
      shouldAbort: () => abortTriggered,
    });
    expect(abortTriggered).toBe(true);
    expect(abortedRes.status).toBe('aborted');
    expect(progressEvents.length).toBeGreaterThanOrEqual(1);
    expect(progressEvents[0].evaluated).toBeGreaterThanOrEqual(2048);
    expect(progressEvents[0].ratio).toBeGreaterThanOrEqual(0);
    expect(progressEvents[0].ratio).toBeLessThanOrEqual(1);
    expect(abortedRes.candidates.length).toBeGreaterThan(0);

    // 5. Heuristic-prefilter preserves high-ER pieces under minEnergyRecharge constraint
    const prefilterConstrained = optimizeArtifacts({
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
    expect(prefilterConstrained.status).toBe('completed');
    expect(prefilterConstrained.candidates.length).toBeGreaterThan(0);
    for (const cand of prefilterConstrained.candidates) {
      expect(cand.panel.energyRecharge).toBeGreaterThanOrEqual(1.55 - 1e-9);
    }

    // 6. Non-monotonic safety valve: exact-bnb disables upper-bound pruning and matches brute force 100%
    const nonMonotonicProject = structuredClone(project);
    const actorBuild = nonMonotonicProject.candidate.actors[0].build!;
    actorBuild.character.calculation.bundle.sources.push({ id: 'test.source', kind: 'definition' });
    actorBuild.character.calculation.bundle.formulas.push({
      identity: { namespace: 'builtin', id: 'test.hp-penalty' },
      sources: ['test.source'],
      template: {
        id: 'linear-bonus',
        input: 'attribute',
        inputUnit: 'hp',
        outputUnit: 'scalar',
        rate: -0.0001,
        offset: 0,
        threshold: 0,
        cap: 0.8,
        output: 'bonus',
      },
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
        inputs: {
          attribute: {
            kind: 'attribute',
            actor: { role: 'owner' },
            key: { namespace: 'builtin', id: 'attribute.hp' },
            at: { kind: 'current', phase: 'same' },
          },
        },
        output: 'bonus',
      },
    });

    const tinyNonMonoPool: FastArtifactPiece[] = [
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
    const nmBf = bruteForceOptimize(
      nonMonotonicProject,
      actorId,
      recordId,
      [glad, shime],
      tinyNonMonoPool,
      { mode: 'set4', setId: glad.id },
      3,
    );
    const nmOpt = optimizeArtifacts({
      project: nonMonotonicProject,
      actorId,
      recordId,
      candidateSets: [glad, shime],
      inventory: tinyNonMonoPool,
      setConstraint: { mode: 'set4', setId: glad.id },
      searchMode: 'exact-bnb',
      topK: 3,
    });
    expect(nmOpt.hasNonMonotonicWarning).toBe(true);
    expect(nmOpt.message).toBeDefined();
    expect(nmOpt.status).toBe('completed');
    expect(nmOpt.candidates.map(c => comboKey(c.pieces))).toEqual(nmBf.map(b => b.key));
  });

  it('benchmarks 500-piece deterministic synthetic inventory across 4 scenarios (set4 & 3-pair set22 in exact-bnb & heuristic-prefilter)', async () => {
    const [jean, glad, shime, emblem, crimson, noblesse, viridescent, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('noblesseoblige'),
      getArtifactSet('viridescentvenerer'),
      getArtifactMain(),
    ]);
    const candidateSets = [glad, shime, emblem, crimson, noblesse, viridescent];

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const inventory500 = generateSyntheticInventory(
      500,
      candidateSets.map(s => s.id),
      mainTable,
      20261203,
    );
    expect(inventory500.length).toBe(500);

    const threePairs: OptimizerSetConstraint = {
      mode: 'set22',
      pairs: [
        [glad.id, shime.id],
        [glad.id, noblesse.id],
        [shime.id, emblem.id],
      ],
    };
    const set4Constraint: OptimizerSetConstraint = {
      mode: 'set4',
      setId: glad.id,
    };

    const runAndReport = (
      label: string,
      setConstraint: OptimizerSetConstraint,
      searchMode: 'exact-bnb' | 'heuristic-prefilter',
    ) => {
      const res = optimizeArtifacts({
        project,
        actorId,
        recordId,
        candidateSets,
        inventory: inventory500,
        setConstraint,
        searchMode,
        prefilterLimitPerBucket: 10,
        topK: 5,
      });
      expect(res.status, label).toBe('completed');
      expect(res.candidates.length, `${label} candidates`).toBe(5);
      for (let i = 1; i < res.candidates.length; i++) {
        expect(res.candidates[i - 1].score).toBeGreaterThanOrEqual(res.candidates[i].score);
      }
      const topScore = res.candidates[0].score;
      expect(topScore).toBeGreaterThan(0);
      console.log(
        `[optimizer 500-piece benchmark] ${label}: elapsedMs=${res.stats.elapsedMs}, evaluated=${res.stats.evaluated}, pruned=${res.stats.pruned}, usPerEval=${res.stats.usPerEval.toFixed(2)}, patternCount=${res.stats.patternCount}, topScore=${topScore.toFixed(4)}`,
      );
      return res;
    };

    const set4Exact = runAndReport('1) set4 (exact-bnb)', set4Constraint, 'exact-bnb');
    const set22Exact = runAndReport('2) 3-pair set22 (exact-bnb)', threePairs, 'exact-bnb');
    const set4Prefilter = runAndReport('3) set4 (heuristic-prefilter)', set4Constraint, 'heuristic-prefilter');
    const set22Prefilter = runAndReport('4) 3-pair set22 (heuristic-prefilter)', threePairs, 'heuristic-prefilter');

    // Exact must match or beat heuristic-prefilter; heuristic-prefilter must retain high solution accuracy
    expect(set4Exact.candidates[0].score + 1e-9).toBeGreaterThanOrEqual(set4Prefilter.candidates[0].score);
    expect(set22Exact.candidates[0].score + 1e-9).toBeGreaterThanOrEqual(set22Prefilter.candidates[0].score);
    expect(set4Prefilter.candidates[0].score / set4Exact.candidates[0].score).toBeGreaterThan(0.9);
    expect(set22Prefilter.candidates[0].score / set22Exact.candidates[0].score).toBeGreaterThan(0.9);
  }, 60_000);
});
