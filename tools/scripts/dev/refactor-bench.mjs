import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { catalogPlugin } from '../../lib/build/catalog-plugin.mjs';
import { sourceFingerprint } from '../../lib/catalog/source-fingerprint.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { withModuleLoader } from '../../lib/shared/module-loader.mjs';
import { REPO_ROOT, readJson, repoPath, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const DEFAULT_BASELINE_PATH = '.references/plans/refactor/baseline-metrics.json';
const SAMPLE_CHARS = [
  'kaeya', 'amber', 'barbara', 'xiangling', 'noelle', 'lisa',
  'sucrose', 'collei', 'bennett', 'jean', 'yanfei', 'keqing',
];
const SAMPLE_WEAPONS = [
  'dullblade', 'skywardharp', 'wastergreatsword', 'beginnersprotector',
  'huntersbow', 'apprenticesnotes', 'sacrificialfragments', 'thecatch',
];
const SAMPLE_SETS = [
  'gladiatorsfinale', 'crimsonwitchofflames', 'noblesseoblige',
  'viridescentvenerer', 'emblemofseveredfate', 'deepwoodmemories',
];

const { flags, options } = parseCliArgs(process.argv.slice(2), {
  flags: ['save-baseline', 'compare'],
  options: ['output', 'baseline'],
  usage: 'node tools/scripts/dev/refactor-bench.mjs [--save-baseline] [--compare] [--output=<file>] [--baseline=<file>]',
});
const saveBaseline = flags['save-baseline'];
const compareMode = flags.compare;
const outputArg = options.output;
const baselineFile = repoPath(options.baseline ?? DEFAULT_BASELINE_PATH);

function round(value, digits = 3) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

async function measure(label, fn, runs = 7) {
  // Warmup run excluded from statistics.
  await fn();
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    label,
    runs,
    minMs: round(samples[0]),
    medianMs: round(samples[Math.floor(runs / 2)]),
    p95Ms: round(samples[runs - 1]),
  };
}

function readGitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function collectArchitectureMetrics() {
  const stdout = execFileSync(
    process.execPath,
    [repoPath('tools/scripts/checks/check-architecture.mjs'), '--metrics'],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

function readBuildReport() {
  const buildPath = repoPath('artifacts/performance/build.json');
  if (!existsSync(buildPath)) return null;
  try {
    const raw = readJson(buildPath);
    return {
      bootstrapGzipBytes: raw.bootstrapGzipBytes,
      workbenchGzipBytes: raw.workbenchGzipBytes,
      largestJavaScriptBytes: Math.max(0, ...(raw.files ?? []).map(file => file.bytes ?? 0)),
      jsChunkCount: (raw.files ?? []).length,
    };
  } catch {
    return null;
  }
}

function makeArtifact(id, slot, setId, mainStat, substats = []) {
  return { id, slot, setId, rarity: 5, level: 20, mainStat, substats, inventory: null, sourceRefs: [] };
}

function makeAccountArtifact(id, slot, setId, mainStat, substats = []) {
  return {
    id,
    name: `${setId} ${slot}`,
    slot,
    attack: 0,
    real: { id, slot, setId, rarity: 5, level: 20, mainStat, substats },
  };
}

function evaluateWithDefaultBuffs(baseProject, actorId, hitRef, schema, engine, calculator) {
  const project = structuredClone(baseProject);
  const dmg = calculator.emptyDamageRequest();
  dmg.hit = hitRef;
  dmg.crit = 'critical';
  dmg.reaction = { type: 'vaporize', trigger: 'record-owner' };
  project.timeline.push({ id: 'gt', actor: actorId, kind: 'damage', timeMs: 0, order: 0, damage: dmg });
  const rec = calculator.reconcileCalculatorHitState(project, actorId, dmg, 0, 'gt');
  const choices = calculator.calculatorBuffChoices(rec.project, actorId, rec.damage, 0, 'gt');
  const changes = new Map();
  for (const item of choices) {
    if (item.effect.id.includes('bennett.inspiration') || item.effect.id.includes('noblesseoblige')) {
      calculator.enableCalculatorBuff(item, rec.damage, {}, actorId);
      changes.set(item.id, true);
    }
  }
  const resolved = calculator.resolveBuffSelection(choices, rec.damage, {}, actorId, changes);
  const applied = calculator.applyCalculatorBuffs(rec.project, rec.damage, choices, resolved, 0, 'gt');
  rec.damage.effectApplications = applied.applications;
  applied.project.timeline[0].damage = rec.damage;
  const prepared = calculator.prepareCalculatorEvaluationProject(applied.project, actorId, 'gt');
  return engine.evaluateTimeline(calculator.calculatorCritProject(prepared, 'gt', 'critical'));
}

async function benchContentLoading(gameData) {
  return measure('Bench 1: Content catalog & entity loading (12C/8W/6S)', async () => {
    await gameData.loadCatalog();
    await Promise.all([
      gameData.getArtifactMain(),
      gameData.getBuildSources(),
      gameData.getReactionCalculationBundle(),
    ]);
    const chars = await Promise.all(SAMPLE_CHARS.map(id => gameData.getCharacter(id)));
    await Promise.all([
      ...SAMPLE_WEAPONS.map(id => gameData.getWeapon(id)),
      ...SAMPLE_SETS.map(id => gameData.getArtifactSet(id)),
      ...chars.slice(0, 6).map(character => gameData.getCharacterActions({
        namespace: character.namespace,
        id: character.id,
      })),
    ]);
  });
}

function createBenchArtifacts() {
  const xlArtifacts = [
    makeArtifact('xl-f', 'flower', 'emblemofseveredfate', 'hp', [
      { stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.194 }, { stat: 'elementalMastery', value: 42 },
    ]),
    makeArtifact('xl-p', 'plume', 'emblemofseveredfate', 'attack', [
      { stat: 'critDamage', value: 0.14 }, { stat: 'energyRecharge', value: 0.162 },
    ]),
    makeArtifact('xl-s', 'sands', 'emblemofseveredfate', 'energyRecharge', [
      { stat: 'critRate', value: 0.097 }, { stat: 'critDamage', value: 0.132 },
    ]),
    makeArtifact('xl-g', 'goblet', 'emblemofseveredfate', 'pyroBonus', [
      { stat: 'critDamage', value: 0.21 }, { stat: 'attackPercent', value: 0.099 },
    ]),
    makeArtifact('xl-c', 'circlet', 'emblemofseveredfate', 'critRate', [
      { stat: 'critDamage', value: 0.202 }, { stat: 'elementalMastery', value: 37 },
    ]),
  ];
  const bnArtifacts = [
    makeArtifact('bn-f', 'flower', 'noblesseoblige', 'hp'),
    makeArtifact('bn-p', 'plume', 'noblesseoblige', 'attack'),
    makeArtifact('bn-s', 'sands', 'noblesseoblige', 'energyRecharge'),
    makeArtifact('bn-g', 'goblet', 'noblesseoblige', 'hpPercent'),
    makeArtifact('bn-c', 'circlet', 'noblesseoblige', 'healingBonus'),
  ];
  const scArtifacts = [
    makeArtifact('sc-f', 'flower', 'viridescentvenerer', 'hp'),
    makeArtifact('sc-p', 'plume', 'viridescentvenerer', 'attack'),
    makeArtifact('sc-s', 'sands', 'viridescentvenerer', 'elementalMastery'),
    makeArtifact('sc-g', 'goblet', 'viridescentvenerer', 'elementalMastery'),
    makeArtifact('sc-c', 'circlet', 'viridescentvenerer', 'elementalMastery'),
  ];
  return { xlArtifacts, bnArtifacts, scArtifacts };
}

function createJeanEquipped(setId) {
  return [
    makeAccountArtifact('eq-flower', 'flower', setId, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.099, rolls: 2 }, { stat: 'hpPercent', value: 0.146, rolls: 3 },
    ]),
    makeAccountArtifact('eq-plume', 'plume', setId, 'attack', [
      { stat: 'critRate', value: 0.066, rolls: 2 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.099, rolls: 2 }, { stat: 'defense', value: 39, rolls: 2 },
    ]),
    makeAccountArtifact('eq-sands', 'sands', setId, 'attackPercent', [
      { stat: 'critRate', value: 0.066, rolls: 2 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'energyRecharge', value: 0.11, rolls: 2 }, { stat: 'hp', value: 508, rolls: 2 },
    ]),
    makeAccountArtifact('eq-goblet', 'goblet', setId, 'anemoBonus', [
      { stat: 'critRate', value: 0.066, rolls: 2 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.099, rolls: 2 }, { stat: 'defensePercent', value: 0.124, rolls: 2 },
    ]),
    makeAccountArtifact('eq-circlet', 'circlet', setId, 'critRate', [
      { stat: 'critDamage', value: 0.21, rolls: 3 }, { stat: 'attackPercent', value: 0.099, rolls: 2 },
      { stat: 'elementalMastery', value: 40, rolls: 2 }, { stat: 'hp', value: 239, rolls: 1 },
    ]),
  ];
}

async function createBenchContext(gameData, schema, projectMutations) {
  const [artifactMain, buildSources, reactionRules] = await Promise.all([
    gameData.getArtifactMain(),
    gameData.getBuildSources(),
    gameData.getReactionCalculationBundle(),
  ]);

  async function makeBuild(characterId, weaponId, buildOptions = {}) {
    const [character, weapon, sets] = await Promise.all([
      gameData.getCharacter(characterId),
      gameData.getWeapon(weaponId),
      Promise.all((buildOptions.setIds ?? []).map(id => gameData.getArtifactSet(id))),
    ]);
    return {
      kind: 'calculation-build',
      ...buildSources,
      dataVersion: gameData.DATA_VERSION,
      character,
      weapon,
      sets,
      artifacts: buildOptions.artifacts ?? [],
      artifactMain,
      level: 90,
      ascension: 6,
      constellation: buildOptions.constellation ?? 0,
      talents: { normal: 9, skill: 9, burst: 9 },
      weaponLevel: weapon.rarity >= 3 ? 90 : 70,
      weaponAscension: weapon.rarity >= 3 ? 6 : 4,
      refinement: buildOptions.refinement ?? 1,
    };
  }

  const { xlArtifacts, bnArtifacts, scArtifacts } = createBenchArtifacts();
  const [xianglingBuild, bennettBuild, sucroseBuild, kaeyaBuild] = await Promise.all([
    makeBuild('xiangling', 'thecatch', {
      setIds: ['emblemofseveredfate'],
      artifacts: xlArtifacts,
      constellation: 6,
      refinement: 5,
    }),
    makeBuild('bennett', 'aquilafavonia', {
      setIds: ['noblesseoblige'],
      artifacts: bnArtifacts,
      constellation: 5,
      refinement: 1,
    }),
    makeBuild('sucrose', 'sacrificialfragments', {
      setIds: ['viridescentvenerer'],
      artifacts: scArtifacts,
      constellation: 6,
      refinement: 5,
    }),
    makeBuild('kaeya', 'favoniussword', {
      setIds: ['blizzardstrayer'],
      constellation: 6,
      refinement: 5,
    }),
  ]);

  const baseProject = projectMutations.createEmptyProject('bench-proj');
  baseProject.combatBaseline = { ...schema.DEFAULT_COMBAT_BASELINE };
  baseProject.enemy = projectMutations.defaultEnemy(100);
  baseProject.reactionRules = reactionRules;
  const xlId = projectMutations.addActorFromBuild(baseProject, xianglingBuild);
  const bnId = projectMutations.addActorFromBuild(baseProject, bennettBuild);
  const scId = projectMutations.addActorFromBuild(baseProject, sucroseBuild);
  const kyId = projectMutations.addActorFromBuild(baseProject, kaeyaBuild);

  const burstTalent = xianglingBuild.character.talents.find(t => t.category === 'burst');
  const pyronadoHit = burstTalent.hits.find(h => h.name.includes('旋火轮')) ?? burstTalent.hits.at(-1);
  const xlHitRef = schema.characterHitRef(xianglingBuild.character, pyronadoHit.id);

  return {
    reactionRules,
    makeBuild,
    xianglingBuild,
    bennettBuild,
    sucroseBuild,
    kaeyaBuild,
    baseProject,
    xlId,
    bnId,
    scId,
    kyId,
    xlHitRef,
  };
}

async function benchCalculatorAndTimeline(ctx, schema, engine, calculator) {
  const bench2_calculatorSingleHit = await measure(
    'Bench 2: Calculator single-hit + buff choices (x5)',
    () => {
      for (let iter = 0; iter < 5; iter++) {
        const evalRes = evaluateWithDefaultBuffs(
          ctx.baseProject,
          ctx.xlId,
          ctx.xlHitRef,
          schema,
          engine,
          calculator,
        );
        if (!evalRes.points.length) {
          throw new Error('Bench 2 evaluation returned no points.');
        }
      }
    },
  );

  const timelineProject = structuredClone(ctx.baseProject);
  const firstHit = (build, category) => schema.characterHitRef(
    build.character,
    build.character.talents.find(t => t.category === category).hits[0].id,
  );
  const bnHitRef = firstHit(ctx.bennettBuild, 'burst');
  const scHitRef = firstHit(ctx.sucroseBuild, 'skill');
  const kyHitRef = firstHit(ctx.kaeyaBuild, 'burst');

  timelineProject.buffs = [
    { id: 'b-bn', actorId: ctx.bnId, buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 500, endMs: 12500 },
    {
      id: 'b-no',
      actorId: ctx.bnId,
      buff: { namespace: 'builtin', id: 'noblesseoblige.burst-team-attack.team-attack' },
      startMs: 500,
      endMs: 12500,
    },
  ];
  let order = 0;
  const pushRec = rec => timelineProject.timeline.push({ id: `r-${order}`, order: order++, ...rec });
  pushRec({ actor: ctx.bnId, kind: 'action', timeMs: 0, skillId: 'bennett.burst' });
  pushRec({ actor: ctx.bnId, kind: 'damage', timeMs: 500, damage: { hit: bnHitRef, crit: 'expected', reaction: 'none' } });
  pushRec({ actor: ctx.scId, kind: 'state-change', timeMs: 1200, fieldSwitch: {} });
  pushRec({ actor: ctx.scId, kind: 'damage', timeMs: 1500, damage: { hit: scHitRef, crit: 'expected', reaction: 'none' } });
  pushRec({ actor: ctx.kyId, kind: 'state-change', timeMs: 2200, fieldSwitch: {} });
  for (let i = 0; i < 6; i++) {
    pushRec({
      actor: ctx.kyId,
      kind: 'damage',
      timeMs: 2500 + i * 1000,
      damage: { hit: kyHitRef, crit: 'expected', reaction: 'none' },
    });
  }
  pushRec({ actor: ctx.xlId, kind: 'state-change', timeMs: 3000, fieldSwitch: {} });
  for (let i = 0; i < 12; i++) {
    pushRec({
      actor: ctx.xlId,
      kind: 'damage',
      timeMs: 3500 + i * 800,
      damage: { hit: ctx.xlHitRef, crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } },
    });
  }

  const bench3_timelineEvaluation = await measure(
    'Bench 3: Timeline 23-record 4-actor rotation (x5)',
    () => {
      for (let iter = 0; iter < 5; iter++) {
        const res = engine.evaluateTimeline(timelineProject);
        if (res.status === 'invalid' || res.points.length < 18) {
          const diag = JSON.stringify(res.diagnostics?.slice(0, 3));
          throw new Error(`Bench 3 timeline failed: status=${res.status}, points=${res.points.length}, diag=${diag}`);
        }
      }
    },
  );

  return { bench2_calculatorSingleHit, bench3_timelineEvaluation };
}

async function benchReverseAndProjection(
  ctx,
  gameData,
  schema,
  engine,
  calculator,
  projectMutations,
  reverseDamage,
  projectionRunner,
) {
  const revProject = projectMutations.createEmptyProject('bench-rev');
  revProject.combatBaseline = { ...schema.DEFAULT_COMBAT_BASELINE };
  revProject.enemy = projectMutations.defaultEnemy(100);
  revProject.reactionRules = ctx.reactionRules;
  const revXlId = projectMutations.addActorFromBuild(revProject, ctx.xianglingBuild);
  projectMutations.addActorFromBuild(revProject, ctx.bennettBuild);

  const gtEval = evaluateWithDefaultBuffs(revProject, revXlId, ctx.xlHitRef, schema, engine, calculator);
  const gtVal = gtEval.points.find(p => p.id === 'gt')?.value;
  if (!Number.isFinite(gtVal) || gtVal <= 0) {
    const diag = JSON.stringify(gtEval.diagnostics?.slice(0, 3));
    throw new Error(`Bench 4a ground truth failed: status=${gtEval.status}, gtVal=${gtVal}, diag=${diag}`);
  }
  const targetDamage = Math.round(gtVal);

  const bench4a_reverseDamage = await measure(
    'Bench 4a: Reverse damage search (pyro burst/skill, x1)',
    () => {
      const res = reverseDamage.runReverseDamageSearch({
        project: revProject,
        actorId: revXlId,
        maxResults: 6,
        maxEvaluations: 300,
        options: {
          targetDamage,
          critFilter: 'any',
          elements: ['pyro'],
          damageGroups: ['burst', 'skill'],
          includeStandaloneReactions: false,
          buffConstraints: {},
          enableBinarySearchStacks: true,
        },
      });
      if ((res.status !== 'completed' && res.status !== 'budget-reached') || !res.matches.length) {
        const msg = res.message ?? '';
        throw new Error(
          `Bench 4a reverse failed: status=${res.status}, matches=${res.matches.length}, `
          + `message=${msg}, target=${targetDamage}`,
        );
      }
    },
    3,
  );

  const gladSet = await gameData.getArtifactSet('gladiatorsfinale');
  const jeanEquipped = createJeanEquipped(gladSet.id);
  const jeanBuild = await ctx.makeBuild('jean', 'favoniussword', {
    setIds: [gladSet.id],
    artifacts: jeanEquipped.map(item => ({ ...item.real, inventory: null, sourceRefs: [] })),
  });
  const projDoc = calculator.createDamageCalculation(
    jeanBuild,
    { hit: schema.characterHitRef(jeanBuild.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
    projectMutations.defaultEnemy(),
  );
  const bench4b_projectionDust = await measure(
    'Bench 4b: Artifact projection dust-rank (5 pieces, x1)',
    () => {
      const res = projectionRunner.runProjectionTask({
        subkind: 'dust-rank',
        document: projDoc,
        candidateSets: [gladSet],
        inventory: jeanEquipped,
        guaranteeTier: 2,
      });
      if (res.subkind !== 'dust-rank') {
        throw new Error('Bench 4b projection failed.');
      }
    },
    5,
  );

  return { bench4a_reverseDamage, bench4b_projectionDust };
}

async function benchAccountVault(baseProject, accountDomain, accountRecord, accountVault) {
  const acct = accountDomain.createAccount('基准账号');
  const slots = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
  for (let i = 0; i < 200; i++) {
    const slot = slots[i % 5];
    const setId = SAMPLE_SETS[i % SAMPLE_SETS.length];
    const mainStat = slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : 'attackPercent';
    acct.artifacts.push(
      makeAccountArtifact(`art-${i}`, slot, setId, mainStat, [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'energyRecharge', value: 0.11 },
      ]),
    );
  }
  const nowIso = new Date().toISOString();
  const record = {
    meta: { id: acct.id, name: acct.name, order: 0, createdAt: nowIso, updatedAt: nowIso },
    account: acct,
    extras: {
      ...accountRecord.emptyAccountExtras(),
      teams: Array.from({ length: 6 }, (_, i) => ({
        id: `team-${i}`,
        name: `队伍 ${i + 1}`,
        accountId: acct.id,
        project: structuredClone(baseProject),
      })),
      combinations: Array.from({ length: 10 }, (_, i) => ({
        id: `comb-${i}`,
        name: `组合 ${i + 1}`,
        slots: {
          flower: acct.artifacts[i * 5]?.id,
          plume: acct.artifacts[i * 5 + 1]?.id,
          sands: acct.artifacts[i * 5 + 2]?.id,
          goblet: acct.artifacts[i * 5 + 3]?.id,
          circlet: acct.artifacts[i * 5 + 4]?.id,
        },
      })),
    },
  };

  return measure('Bench 5: Account vault pack/save/load (200 arts, 6 teams, x3)', async () => {
    for (let iter = 0; iter < 3; iter++) {
      accountVault.resetMemoryVaultForTests();
      const summary = {
        characters: 12,
        readyCharacters: 12,
        showcaseCharacters: 0,
        configurations: 0,
        artifacts: 200,
        combinations: 10,
        teams: 6,
        pendingMonaSets: 0,
        detachedReferences: 0,
      };
      const registry = {
        activeAccountId: acct.id,
        mirrorHash: null,
        profiles: [{ meta: record.meta, byteSize: 0, summary }],
      };
      await accountVault.saveVaultBatch(registry, [record]);
      const loaded = await accountVault.loadVaultRecord(acct.id);
      await accountVault.loadVaultRegistry();
      if (!loaded || loaded.account.artifacts.length !== 200) {
        throw new Error('Bench 5 vault roundtrip failed.');
      }
    }
  });
}

async function runSuite() {
  return withModuleLoader(async loader => {
    const [
      gameData,
      schema,
      engine,
      calculator,
      projectMutations,
      reverseDamage,
      projectionRunner,
      accountDomain,
      accountRecord,
      accountVault,
    ] = await loader.loadMany([
      '/src/game-data/src/index.ts',
      '/src/schema/src/index.ts',
      '/src/engine/src/index.ts',
      '/src/web/src/domain/calculator/index.ts',
      '/src/web/src/domain/workbench/project-mutations.ts',
      '/src/web/src/domain/analysis/reverse-damage.ts',
      '/src/web/src/domain/projection/runner.ts',
      '/src/web/src/domain/account/account.ts',
      '/src/web/src/domain/account/account-record.ts',
      '/src/web/src/platform/account-vault.ts',
    ]);

    const bench1_contentLoading = await benchContentLoading(gameData);
    const ctx = await createBenchContext(gameData, schema, projectMutations);
    const { bench2_calculatorSingleHit, bench3_timelineEvaluation } = await benchCalculatorAndTimeline(
      ctx,
      schema,
      engine,
      calculator,
    );
    const { bench4a_reverseDamage, bench4b_projectionDust } = await benchReverseAndProjection(
      ctx,
      gameData,
      schema,
      engine,
      calculator,
      projectMutations,
      reverseDamage,
      projectionRunner,
    );
    const bench5_accountVaultRoundtrip = await benchAccountVault(
      ctx.baseProject,
      accountDomain,
      accountRecord,
      accountVault,
    );

    return {
      formatVersion: 1,
      measuredAt: new Date().toISOString(),
      commit: readGitCommit(),
      nodeVersion: process.version,
      sourceFingerprint: sourceFingerprint(),
      benchmarks: {
        bench1_contentLoading,
        bench2_calculatorSingleHit,
        bench3_timelineEvaluation,
        bench4a_reverseDamage,
        bench4b_projectionDust,
        bench5_accountVaultRoundtrip,
      },
      architecture: collectArchitectureMetrics(),
      build: readBuildReport(),
    };
  }, { plugins: [catalogPlugin()] });
}

function formatDelta(baseVal, curVal, unit = '', lowerIsBetter = true) {
  if (typeof baseVal !== 'number' || typeof curVal !== 'number') return 'N/A';
  const diff = curVal - baseVal;
  const pct = baseVal === 0 ? 0 : (diff / baseVal) * 100;
  const sign = diff > 0 ? '+' : '';
  const good = lowerIsBetter ? diff <= 0 : diff >= 0;
  const tag = diff === 0 ? '=' : good ? 'BETTER' : 'WORSE';
  return `${baseVal}${unit} -> ${curVal}${unit} (${sign}${round(diff, 2)}${unit}, ${sign}${round(pct, 1)}%) [${tag}]`;
}

function printComparison(baseline, current) {
  console.log('\n=== R4 Refactor Comparison (Baseline vs Current) ===');
  console.log(`Baseline commit: ${baseline.commit} (${baseline.measuredAt})`);
  console.log(`Current  commit: ${current.commit} (${current.measuredAt})`);

  console.log('\n[Architecture Metrics]');
  const ba = baseline.architecture;
  const ca = current.architecture;
  console.log(`  Product LOC:           ${formatDelta(ba.productLoc.total, ca.productLoc.total, 'L')}`);
  console.log(`  web/domain LOC:        ${formatDelta(ba.productLoc.byArea['web/domain'], ca.productLoc.byArea['web/domain'], 'L')}`);
  console.log(`  engine LOC:            ${formatDelta(ba.productLoc.byArea.engine, ca.productLoc.byArea.engine, 'L')}`);
  console.log(`  Interfaces:            ${formatDelta(ba.typeInventory.interfaceCount, ca.typeInventory.interfaceCount)}`);
  console.log(`  Combined Types:        ${formatDelta(ba.typeInventory.combinedTypeCount, ca.typeInventory.combinedTypeCount)}`);
  console.log(`  Bag Interfaces (>8):   ${formatDelta(ba.typeInventory.bagInterfacesOver8.length, ca.typeInventory.bagInterfacesOver8.length)}`);
  console.log(`  Fat Interfaces (>15):  ${formatDelta(ba.typeInventory.fatInterfacesOver15.length, ca.typeInventory.fatInterfacesOver15.length)}`);
  console.log(`  Duplicate Interfaces:  ${formatDelta(ba.typeInventory.duplicateInterfaceNames.length, ca.typeInventory.duplicateInterfaceNames.length)}`);
  console.log(`  Functions > 300L:      ${formatDelta(ba.functionHealth.over300LinesCount, ca.functionHealth.over300LinesCount)}`);
  console.log(`  JSON deep clones:      ${formatDelta(ba.hotspots.jsonDeepCloneCount, ca.hotspots.jsonDeepCloneCount)}`);
  console.log(`  Domain localStorage:   ${formatDelta(ba.hotspots.localStorageDomainCount, ca.hotspots.localStorageDomainCount)}`);
  console.log(`  pages/ total files:    ${formatDelta(ba.pagesPurity.totalFiles, ca.pagesPurity.totalFiles)}`);
  console.log(`  Dead exports:          ${formatDelta(ba.unusedProductionExports.deadCount, ca.unusedProductionExports.deadCount)}`);

  console.log('\n[Performance Benchmarks (medianMs / p95Ms)]');
  for (const [key, cur] of Object.entries(current.benchmarks)) {
    const base = baseline.benchmarks?.[key];
    if (!base) continue;
    const speedup = cur.medianMs > 0 ? round(base.medianMs / cur.medianMs, 2) : 0;
    console.log(
      `  ${key}: median ${formatDelta(base.medianMs, cur.medianMs, 'ms')} `
      + `| p95 ${formatDelta(base.p95Ms, cur.p95Ms, 'ms')} | ${speedup}x`,
    );
  }
}

const report = await runSuite();

if (saveBaseline) {
  writeJsonAtomic(baselineFile, report);
  console.log(`Saved baseline metrics to ${baselineFile}`);
}
if (outputArg) {
  const outPath = repoPath(outputArg);
  writeJsonAtomic(outPath, report);
  console.log(`Saved report to ${outPath}`);
}
if (compareMode) {
  if (!existsSync(baselineFile)) {
    throw new Error(`Baseline file not found: ${baselineFile}. Run with --save-baseline first.`);
  }
  printComparison(readJson(baselineFile), report);
} else if (!saveBaseline && !outputArg) {
  console.log(JSON.stringify(report, null, 2));
}
