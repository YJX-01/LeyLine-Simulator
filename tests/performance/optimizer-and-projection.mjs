import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { catalogPlugin } from '../../tools/lib/build/catalog-plugin.mjs';
import { readCalculationData } from '../../tools/lib/catalog/catalog-data.mjs';
import { sourceFingerprint } from '../../tools/lib/catalog/source-fingerprint.mjs';
import { loadWorkspaceModule } from '../../tools/lib/shared/module-loader.mjs';

const root = resolve(import.meta.dirname, '../..');
const aliases = {
  '@leyline/schema/version': resolve(root, 'src/schema/src/common/version.ts'),
  '@leyline/schema/content-hash': resolve(root, 'src/schema/src/common/content-hash.ts'),
  '@leyline/schema/metadata-fields': resolve(root, 'src/schema/src/content/metadata-fields.ts'),
  '@leyline/schema/buffs': resolve(root, 'src/schema/src/calculation/buffs.ts'),
  '@leyline/schema/hit-bindings': resolve(root, 'src/schema/src/calculation/hit-bindings.ts'),
  '@leyline/schema/party-infusion': resolve(root, 'src/schema/src/calculation/party-infusion.ts'),
  '@leyline/schema': resolve(root, 'src/schema/src/index.ts'),
  '@leyline/game-data/version': resolve(root, 'src/game-data/src/version.ts'),
  '@leyline/game-data/character-file': resolve(root, 'src/game-data/src/character-file.ts'),
  '@leyline/game-data/calculation-library': resolve(root, 'src/game-data/src/calculation-library.ts'),
  '@leyline/game-data/link-content': resolve(root, 'src/game-data/src/link-content.ts'),
  '@leyline/game-data/character-metadata': resolve(root, 'src/game-data/src/character-metadata.ts'),
  '@leyline/game-data/equipment-metadata': resolve(root, 'src/game-data/src/equipment-metadata.ts'),
  '@leyline/game-data/artifact-probability': resolve(root, 'src/game-data/src/artifact-probability.ts'),
  '@leyline/game-data': resolve(root, 'src/game-data/src/index.ts'),
  '@leyline/engine': resolve(root, 'src/engine/src/index.ts'),
};

const SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const SUBSTAT_POOL = [
  'hp', 'hpPercent', 'attack', 'attackPercent', 'defense',
  'defensePercent', 'critRate', 'critDamage', 'energyRecharge', 'elementalMastery',
];
const MAIN_WEIGHTS = {
  sands: [['hpPercent', 26], ['attackPercent', 27], ['defensePercent', 27], ['energyRecharge', 10], ['elementalMastery', 10]],
  goblet: [
    ['hpPercent', 19], ['attackPercent', 19], ['defensePercent', 19], ['elementalMastery', 3],
    ['anemoBonus', 5], ['pyroBonus', 5], ['hydroBonus', 5], ['electroBonus', 5],
    ['cryoBonus', 5], ['geoBonus', 5], ['dendroBonus', 5], ['physicalBonus', 5],
  ],
  circlet: [
    ['hpPercent', 22], ['attackPercent', 22], ['defensePercent', 22],
    ['critRate', 10], ['critDamage', 10], ['healingBonus', 10], ['elementalMastery', 4],
  ],
};

function pickWeighted(entries, rng) {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let cursor = rng() * total;
  for (const [value, weight] of entries) {
    cursor -= weight;
    if (cursor <= 0) return value;
  }
  return entries[entries.length - 1][0];
}

function extractSubstatTiers(rollsJson, rarity, statKeys) {
  const buckets = Object.fromEntries(statKeys.map(stat => [stat, []]));
  for (const entry of Object.values(rollsJson.affixes)) {
    if (entry.rarity !== rarity) continue;
    if (Object.hasOwn(buckets, entry.stat)) buckets[entry.stat].push(entry.value);
  }
  const result = {};
  for (const stat of statKeys) {
    const sorted = [...buckets[stat]].sort((a, b) => a - b);
    result[stat] = [sorted[0], sorted[1], sorted[2], sorted[3]];
  }
  return result;
}

function generateFastInventory(count, setIds, mainTable, rollsByRarity, rng) {
  const pieces = [];
  for (let i = 0; i < count; i++) {
    const slot = SLOTS[i % SLOTS.length];
    const setId = setIds[Math.floor(rng() * setIds.length)];
    const rarity = rng() < 0.88 ? 5 : 4;
    const level = rarity === 5 ? (rng() < 0.9 ? 20 : 16) : 16;
    const mainStat = slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : pickWeighted(MAIN_WEIGHTS[slot], rng);
    const pool = SUBSTAT_POOL.filter(stat => stat !== mainStat);
    const chosen = [];
    for (let k = 0; k < 4; k++) {
      const idx = Math.floor(rng() * (pool.length - k));
      chosen.push(pool[idx]);
      pool[idx] = pool[pool.length - 1 - k];
    }
    const tiersMap = rollsByRarity[rarity];
    const substats = chosen.map(stat => ({ stat, value: tiersMap[stat][Math.floor(rng() * 4)] }));
    const upgrades = Math.floor(level / 4);
    for (let u = 0; u < upgrades; u++) {
      const idx = Math.floor(rng() * chosen.length);
      substats[idx].value += tiersMap[chosen[idx]][Math.floor(rng() * 4)];
    }
    pieces.push({
      id: `syn-${i + 1}`,
      setId,
      slot,
      mainStat,
      mainValue: mainTable[rarity][mainStat][level],
      substats,
    });
  }
  return pieces;
}

function timelineFingerprint(project, schedule) {
  const payload = {
    timeline: project.timeline.map(row => ({
      id: row.id,
      timeMs: row.timeMs,
      order: row.order,
      kind: row.kind,
      actor: row.actor,
      hitId: row.damage?.hit.hitId,
      slot: row.derivedFrom,
      override: row.timeOverrideMs,
      particle: row.derivedParticle,
    })),
    actions: schedule.actions.map(action => ({
      id: action.actionRecordId,
      cancelReadyMs: action.cancelReadyMs,
      endMs: action.endMs,
      attackSpeed: action.attackSpeed,
    })),
    particles: schedule.particles,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

const runKey = Symbol.for('leyline.optimizer-and-projection.run');
const perfPlugin = {
  name: 'leyline-perf-runner',
  config: () => ({ resolve: { alias: aliases } }),
  resolveId(id) {
    if (id === 'virtual:leyline-perf-runner') return '\0virtual:leyline-perf-runner';
  },
  load(id) {
    if (id === '\0virtual:leyline-perf-runner') {
      return [
        'import * as fixtures from \'/tests/helpers/test-fixtures.ts\';',
        'import * as gameData from \'@leyline/game-data\';',
        'import * as schema from \'@leyline/schema\';',
        'import * as engine from \'@leyline/engine\';',
        'import * as hydration from \'/src/web/src/domain/workbench/action-states-hydration.ts\';',
        'import * as mutations from \'/src/web/src/domain/workbench/project-mutations.ts\';',
        'const run = Reflect.get(globalThis, Symbol.for(\'leyline.optimizer-and-projection.run\'));',
        'export const report = await run({ fixtures, gameData, schema, engine, hydration, mutations });',
      ].join('\n');
    }
  },
};

Reflect.set(globalThis, runKey, async deps => {
  const { createSeededRandom, loadTestBuild } = deps.fixtures;
  const { getArtifactSet } = deps.gameData;
  const { OPTIMAL_ACTION_DELAYS_MS, projectSchema, substatStatKeys } = deps.schema;
  const {
    optimizeArtifacts,
    presetEnhanceStrategy,
    simulateFarmingEvolution,
    spawnActionChildren,
    summarizeTimelineSchedule,
  } = deps.engine;
  const { hydrateProjectActionStates } = deps.hydration;
  const {
    addActorFromBuild,
    addSkillAction,
    addSkillHit,
    createEmptyProject,
    defaultEnemy,
  } = deps.mutations;

  const artifactMain = readCalculationData('src/game-data/data/tables/artifact-main.json');
  const probability = readCalculationData('src/game-data/data/tables/artifact-probability.json');
  const rollsJson = readCalculationData('src/game-data/data/tables/artifact-rolls.json');
  const rollsByRarity = {
    4: extractSubstatTiers(rollsJson, 4, SUBSTAT_POOL),
    5: extractSubstatTiers(rollsJson, 5, substatStatKeys),
  };

  // 1. 500-piece optimizer benchmark across 4 scenarios.
  const setIds = [
    'gladiatorsfinale', 'shimenawasreminiscence', 'emblemofseveredfate',
    'crimsonwitchofflames', 'noblesseoblige', 'viridescentvenerer',
  ];
  const [jeanBuild, ...candidateSets] = await Promise.all([
    loadTestBuild('jean', 'primordialjadecutter'),
    ...setIds.map(id => getArtifactSet(id)),
  ]);
  const optProject = createEmptyProject();
  optProject.enemy = defaultEnemy();
  const optActorId = addActorFromBuild(optProject, jeanBuild);
  const optRecordId = addSkillHit(optProject, optActorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
  const inventory500 = generateFastInventory(500, setIds, artifactMain, rollsByRarity, createSeededRandom(20261203));
  const set4Constraint = { mode: 'set4', setId: 'gladiatorsfinale' };
  const set22Constraint = {
    mode: 'set22',
    pairs: [
      ['gladiatorsfinale', 'shimenawasreminiscence'],
      ['gladiatorsfinale', 'noblesseoblige'],
      ['shimenawasreminiscence', 'emblemofseveredfate'],
    ],
  };

  const optimizerScenarios = [];
  for (const [label, setConstraint, searchMode] of [
    ['set4-exact-bnb', set4Constraint, 'exact-bnb'],
    ['set22-3pair-exact-bnb', set22Constraint, 'exact-bnb'],
    ['set4-heuristic-prefilter', set4Constraint, 'heuristic-prefilter'],
    ['set22-3pair-heuristic-prefilter', set22Constraint, 'heuristic-prefilter'],
  ]) {
    const res = optimizeArtifacts({
      project: optProject,
      actorId: optActorId,
      recordId: optRecordId,
      candidateSets,
      inventory: inventory500,
      setConstraint,
      searchMode,
      prefilterLimitPerBucket: 10,
      topK: 5,
    });
    if (res.status !== 'completed' || res.candidates.length !== 5) {
      throw new Error(`Optimizer benchmark failed for ${label}: status=${res.status}, count=${res.candidates.length}`);
    }
    for (let i = 1; i < res.candidates.length; i++) {
      if (res.candidates[i - 1].score < res.candidates[i].score) {
        throw new Error(`Optimizer candidates not sorted descending for ${label}.`);
      }
    }
    optimizerScenarios.push({
      label,
      elapsedMs: Number(res.stats.elapsedMs.toFixed(2)),
      evaluated: res.stats.evaluated,
      pruned: res.stats.pruned,
      usPerEval: Number(res.stats.usPerEval.toFixed(2)),
      patternCount: res.stats.patternCount,
      topScore: Number(res.candidates[0].score.toFixed(4)),
    });
  }
  const set4Retention = optimizerScenarios[2].topScore / optimizerScenarios[0].topScore;
  const set22Retention = optimizerScenarios[3].topScore / optimizerScenarios[1].topScore;
  if (set4Retention <= 0.9 || set22Retention <= 0.9) {
    throw new Error(`Heuristic prefilter retention dropped below 0.9 (${set4Retention.toFixed(4)}, ${set22Retention.toFixed(4)}).`);
  }

  // 2. Farming projection analytic vs Monte Carlo convergence benchmark.
  const currentPieces = [
    {
      id: 'base-f',
      setId: 'emblemofseveredfate',
      slot: 'flower',
      mainStat: 'hp',
      mainValue: artifactMain[5].hp[20],
      substats: [{ stat: 'critRate', value: 0.062 }, { stat: 'attackPercent', value: 0.053 }],
    },
    {
      id: 'base-p',
      setId: 'emblemofseveredfate',
      slot: 'plume',
      mainStat: 'attack',
      mainValue: artifactMain[5].attack[20],
      substats: [{ stat: 'critDamage', value: 0.124 }, { stat: 'hp', value: 508 }],
    },
    {
      id: 'base-s',
      setId: 'emblemofseveredfate',
      slot: 'sands',
      mainStat: 'attackPercent',
      mainValue: artifactMain[5].attackPercent[20],
      substats: [{ stat: 'critRate', value: 0.031 }, { stat: 'defensePercent', value: 0.117 }],
    },
    {
      id: 'base-g',
      setId: 'gladiatorsfinale',
      slot: 'goblet',
      mainStat: 'anemoBonus',
      mainValue: artifactMain[5].anemoBonus[20],
      substats: [{ stat: 'hpPercent', value: 0.099 }, { stat: 'defense', value: 39 }],
    },
    {
      id: 'base-c',
      setId: 'emblemofseveredfate',
      slot: 'circlet',
      mainStat: 'critDamage',
      mainValue: artifactMain[5].critDamage[20],
      substats: [{ stat: 'critRate', value: 0.035 }, { stat: 'elementalMastery', value: 42 }],
    },
  ];
  const baseFarmingReq = {
    project: optProject,
    recordIds: [optRecordId],
    candidateSets: candidateSets.slice(0, 4),
    artifactMain,
    probability,
    substatTiers: rollsByRarity[5],
    actors: [{ actorId: optActorId, currentPieces, setConstraint: { mode: 'set4', setId: 'emblemofseveredfate' } }],
    startMode: 'current-build',
    channel: {
      id: 'emblem-domain-sb',
      label: '绝缘本 + 还圣绝缘',
      domainSetId: 'emblemofseveredfate',
      companionSetId: 'shimenawasreminiscence',
      strongboxSetId: 'emblemofseveredfate',
      strategy: presetEnhanceStrategy('standard'),
    },
    maxRuns: 100,
    seed: 20260418,
  };
  const analyticRes = simulateFarmingEvolution({ ...baseFarmingReq, solver: 'analytic' });
  const mc200 = simulateFarmingEvolution({ ...baseFarmingReq, solver: 'monte-carlo', trials: 200 });
  const mc600a = simulateFarmingEvolution({ ...baseFarmingReq, solver: 'monte-carlo', trials: 600 });
  const mc600b = simulateFarmingEvolution({ ...baseFarmingReq, solver: 'monte-carlo', trials: 600 });
  const finalDeltaCheck = JSON.stringify(mc600a.points) === JSON.stringify(mc600b.points);
  if (!finalDeltaCheck) {
    throw new Error('Monte Carlo farming projection failed deterministic equality for identical seeds.');
  }
  const analyticFinal = analyticRes.points.at(-1).damage.mean;
  const mc200Final = mc200.points.at(-1).damage.mean;
  const mc600Final = mc600a.points.at(-1).damage.mean;

  // 3. High-frequency timeline scheduler throughput benchmark.
  const [bennettBuild, furinaBuild, ineffaBuild] = await Promise.all([
    loadTestBuild('bennett', 'favoniussword'),
    loadTestBuild('furina', 'splendoroftranquilwaters'),
    loadTestBuild('ineffa', 'favoniuslance'),
  ]);
  const schedulerBench = [];
  for (const actionCount of [10, 30, 60, 120]) {
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: true,
      autoExpand: true,
    };
    const bid = addActorFromBuild(project, bennettBuild, '班尼特');
    const fid = addActorFromBuild(project, furinaBuild, '芙宁娜');
    const iid = addActorFromBuild(project, ineffaBuild, '伊涅芙');
    await hydrateProjectActionStates(project);
    let t = 0;
    for (let i = 0; i < actionCount; i++) {
      const mod = i % 6;
      if (mod === 0) {
        const id = addSkillAction(project, bid, 'bennett.burst', t);
        const rec = project.timeline.find(row => row.id === id);
        rec.actionKind = 'burst';
        rec.actionVariant = 'burst';
        t += 900;
      } else if (mod === 1) {
        const id = addSkillAction(project, fid, 'furina.skill', t);
        const rec = project.timeline.find(row => row.id === id);
        rec.actionKind = 'skill';
        rec.actionVariant = 'tap';
        t += 900;
      } else if (mod === 2) {
        const id = addSkillAction(project, iid, 'ineffa.skill', t);
        const rec = project.timeline.find(row => row.id === id);
        rec.actionKind = 'skill';
        rec.actionVariant = 'tap';
        t += 600;
      } else {
        const step = ((mod - 3) % 4) + 1;
        const id = addSkillAction(project, bid, 'bennett.normal', t);
        const rec = project.timeline.find(row => row.id === id);
        rec.actionKind = 'normal';
        rec.actionVariant = `a${step}`;
        const hitId = addSkillHit(project, bid, 'bennett.normal', step - 1, t + 217, { crit: 'expected', reaction: 'none' });
        project.timeline.find(row => row.id === hitId).sourceEventIds = [id];
        t += 400;
      }
    }
    const runs = actionCount <= 30 ? 5 : 3;
    let firstFp = '';
    let recordCount = 0;
    const start = performance.now();
    for (let r = 0; r < runs; r++) {
      const cloned = structuredClone(project);
      const actionIds = cloned.timeline.filter(row => row.kind === 'action').map(row => row.id);
      spawnActionChildren(cloned, actionIds);
      const schedule = summarizeTimelineSchedule(cloned);
      const fp = timelineFingerprint(cloned, schedule);
      if (r === 0) {
        if (!projectSchema.safeParse(cloned).success) {
          throw new Error(`Scheduled project failed schema validation at N=${actionCount}.`);
        }
        firstFp = fp;
        recordCount = cloned.timeline.length;
      } else if (fp !== firstFp) {
        throw new Error(`Non-deterministic scheduler fingerprint at N=${actionCount}.`);
      }
    }
    schedulerBench.push({
      actions: actionCount,
      records: recordCount,
      avgMs: Number(((performance.now() - start) / runs).toFixed(2)),
      fingerprint: firstFp,
    });
  }

  const report = {
    measuredAt: new Date().toISOString(),
    sourceFingerprint: sourceFingerprint(),
    optimizer500: {
      inventoryCount: inventory500.length,
      set4PrefilterRetention: Number(set4Retention.toFixed(4)),
      set22PrefilterRetention: Number(set22Retention.toFixed(4)),
      scenarios: optimizerScenarios,
    },
    farmingProjection: {
      maxRuns: 100,
      deterministic600: finalDeltaCheck,
      analytic: { elapsedMs: Number(analyticRes.elapsedMs.toFixed(2)), finalMeanDamage: Number(analyticFinal.toFixed(2)) },
      mc200: {
        elapsedMs: Number(mc200.elapsedMs.toFixed(2)),
        finalMeanDamage: Number(mc200Final.toFixed(2)),
        relDeltaVsAnalytic: Number(((mc200Final - analyticFinal) / analyticFinal).toFixed(4)),
      },
      mc600: {
        elapsedMs: Number(mc600a.elapsedMs.toFixed(2)),
        repeatElapsedMs: Number(mc600b.elapsedMs.toFixed(2)),
        finalMeanDamage: Number(mc600Final.toFixed(2)),
        relDeltaVsAnalytic: Number(((mc600Final - analyticFinal) / analyticFinal).toFixed(4)),
      },
    },
    schedulerScale: schedulerBench,
  };
  await mkdir(resolve(root, 'artifacts/performance'), { recursive: true });
  await writeFile(resolve(root, 'artifacts/performance/optimizer-and-projection.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  return report;
});

try {
  await loadWorkspaceModule('virtual:leyline-perf-runner', { plugins: [catalogPlugin(), perfPlugin] });
} finally {
  Reflect.deleteProperty(globalThis, runKey);
}
