import { beforeAll, describe, expect, it } from 'vitest';
import { effectScope, reactive } from 'vue';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getFiveStarSubstatTiers,
  getWeapon,
} from '@leyline/game-data';
import { presetEnhanceStrategy } from '@leyline/engine';
import {
  characterHitRef,
  type AccountArtifact,
  type ArtifactRollTiers,
  type ArtifactSetDefinition,
  type Build,
  type StatKey,
} from '@leyline/schema';
import { useArtifactProjection } from '../../../../src/web/src/composables/analysis/use-artifact-projection';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../../../src/web/src/domain/analysis/worker-protocol';
import { createDamageCalculation } from '../../../../src/web/src/domain/calculator';
import {
  runProjectionTask,
  toProjectionArtifactInput,
} from '../../../../src/web/src/domain/projection/runner';
import type { ProjectionProgressPayload } from '../../../../src/web/src/domain/projection/types';
import { addActorFromBuild, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let substatTiers: ReturnType<typeof getFiveStarSubstatTiers>;
let gladSet: ArtifactSetDefinition;
let shimeSet: ArtifactSetDefinition;
let emblemSet: ArtifactSetDefinition;
let noblesseSet: ArtifactSetDefinition;

beforeAll(async () => {
  [artifactMain, buildSources, gladSet, shimeSet, emblemSet, noblesseSet] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getArtifactSet('gladiatorsfinale'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactSet('emblemofseveredfate'),
    getArtifactSet('noblesseoblige'),
  ]);
  substatTiers = getFiveStarSubstatTiers();
});

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    sets?: ArtifactSetDefinition[];
    artifacts?: Build['artifacts'];
  } = {},
): Promise<Build> {
  const [character, weapon] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
  ]);
  return {
    kind: 'calculation-build',
    ...buildSources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    sets: options.sets ?? [],
    artifacts: options.artifacts ?? [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    refinement: 1,
  };
}

function makeAccountArtifact(
  id: string,
  slot: AccountArtifact['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number; rolls?: number; tiers?: ArtifactRollTiers }[] = [],
  level = 20,
): AccountArtifact {
  return {
    id,
    name: `${setId} ${slot}`,
    slot,
    attack: 0,
    real: {
      id,
      slot,
      setId,
      rarity: 5,
      level,
      mainStat,
      substats,
    },
  };
}

function makeEquippedBuildArtifacts(setId: string, prefix = 'eq'): AccountArtifact[] {
  return [
    makeAccountArtifact(`${prefix}-flower`, 'flower', setId, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.099, rolls: 2 },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
    ]),
    makeAccountArtifact(`${prefix}-plume`, 'plume', setId, 'attack', [
      { stat: 'critRate', value: 0.066, rolls: 2 },
      { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'defense', value: 58, rolls: 3 },
      { stat: 'hp', value: 478, rolls: 2 },
    ]),
    makeAccountArtifact(`${prefix}-sands`, 'sands', setId, 'attackPercent', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'defensePercent', value: 0.197, rolls: 3 },
      { stat: 'hp', value: 538, rolls: 2 },
    ]),
    makeAccountArtifact(`${prefix}-goblet`, 'goblet', setId, 'anemoBonus', [
      { stat: 'critRate', value: 0.066, rolls: 2 },
      { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'hpPercent', value: 0.152, rolls: 3 },
      { stat: 'defense', value: 42, rolls: 2 },
    ]),
    makeAccountArtifact(`${prefix}-circlet`, 'circlet', setId, 'critRate', [
      { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.058, rolls: 1 },
      { stat: 'defensePercent', value: 0.197, rolls: 3 },
      { stat: 'hp', value: 478, rolls: 2 },
    ]),
  ];
}

describe('toProjectionArtifactInput (口径 1 reconstruction)', () => {
  it('locks 1-roll substats to observedValue, computes conditional base-roll distributions, and infers exact/posterior 4-line probability', () => {
    // 1. Explicit 8-roll (+20, 3-line start) with recorded tiers on upgraded substat and 1-roll lock.
    const threeLineItem = makeAccountArtifact('p-3line', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: substatTiers.critDamage[1] + substatTiers.critDamage[2], rolls: 2, tiers: [0, 1, 1, 0] },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
      { stat: 'defense', value: 39, rolls: 2 },
    ]);
    const threeLineInput = toProjectionArtifactInput(threeLineItem, artifactMain, substatTiers)!;
    expect(threeLineInput).not.toBeNull();
    expect(threeLineInput.initialFourLineProbability).toBe(0);
    expect(threeLineInput.substats[0].baseRollDistribution).toEqual([{ value: 0.039, probability: 1 }]);
    expect(threeLineInput.substats[1].baseRollDistribution).toEqual([
      { value: substatTiers.critDamage[1], probability: 0.5 },
      { value: substatTiers.critDamage[2], probability: 0.5 },
    ]);

    // 2. Explicit 9-roll (+20, 4-line start).
    const fourLineItem = makeAccountArtifact('p-4line', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: 0.21, rolls: 3 },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
      { stat: 'defense', value: 39, rolls: 2 },
    ]);
    const fourLineInput = toProjectionArtifactInput(fourLineItem, artifactMain, substatTiers)!;
    expect(fourLineInput.initialFourLineProbability).toBe(1);

    // 3. Ambiguous +20 without recorded rolls where both 8-roll and 9-roll configurations exist.
    // hpPercent = 0.099 (2 rolls) or 0.099 -> wait: 0.0933 = 2 rolls, 0.111 = 2 or 3? Let's use display values that allow 2 or 3:
    // critRate 0.078 -> 2 rolls (0.0389*2), elementalMastery 40 -> 2 rolls, attackPercent 0.146 -> 3 rolls, hpPercent 0.105 -> 2 rolls (0.0525*2) or 3 rolls (0.0408*2 + ...? Wait: let's test EM=47 (2 or 3 rolls! 23+23=46? No, 19+23? 47 is 23+23 or 16+16+16? 16.32*3=48.96, 16.32+16.32+18.65=51.29; 23.31*2=46.62 -> 47)).
    // Actually hp: 508 (2 rolls: 239+269=508, or 3 rolls: 209? no 209*2=418), 538 = 269*2 (2 rolls) or 209+... Wait: 598 = 298.75*2 (2 rolls) or 209.13*3? 627.
    // Specifically: 598 hp can be 2 rolls (298.75*2=597.5->598) OR 3 rolls (209.13*2 + ... -> let's test atk 33 = 16.53*2=33.06 or 19.45+13.62=33.07; 47 atk = 15.56*3 or 13.62*2+19.45=46.69->47!).
    // Let's use: critRate 0.078 (2), critDamage 0.14 (2), attackPercent 0.099 (2), defense 46 (2 rolls: 23.15*2=46.3->46, OR 3 rolls: 16.2*3=48.6? Wait: 16.2*2 + 13.6? no 16.2 is lowest!).
    // Wait: lowest def is 16.20, highest is 23.15. So 3*16.2=48.6, 2*23.15=46.3 -> no overlap between 2 and 3.
    // What about hp? Lowest 209.13, highest 298.75. 2*298.75 = 597.5 (~598). 3*209.13 = 627.4 -> no overlap between 2 and 3!
    // What about 3 vs 4 rolls? 3*298.75 = 896.25; 4*209.13 = 836.52 -> OVERLAP! E.g. 866 hp can be 3 rolls OR 4 rolls!
    const ambiguousItem = makeAccountArtifact('p-ambig', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039 }, // 1 roll
      { stat: 'critDamage', value: 0.14 }, // 2 rolls
      { stat: 'attackPercent', value: 0.099 }, // 2 rolls
      { stat: 'hp', value: 866 }, // 3 or 4 rolls -> total 8 or 9!
    ]);
    const ambiguousInput = toProjectionArtifactInput(ambiguousItem, artifactMain, substatTiers)!;
    expect(ambiguousInput.initialFourLineProbability).toBeGreaterThan(0);
    expect(ambiguousInput.initialFourLineProbability).toBeLessThan(1);
    const baseDistSum = ambiguousInput.substats[3].baseRollDistribution!.reduce((s, d) => s + d.probability, 0);
    expect(baseDistSum).toBeCloseTo(1, 9);
  });
});

describe('runProjectionTask', () => {
  it('runs dust-single with 口径 1 reconstruction and non-negative expectedGain', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const res = runProjectionTask({
      subkind: 'dust-single',
      document: doc,
      candidateSets: [gladSet],
      targetArtifact: equipped[1],
      guaranteeTier: 2,
    });

    expect(res.subkind).toBe('dust-single');
    if (res.subkind !== 'dust-single') return;
    expect(res.data.initialFourLineProbability).toBe(0);
    expect(res.data.allOptions).toHaveLength(6);
    expect(res.data.bestOption.expectedGain).toBeGreaterThanOrEqual(0);
    expect(res.data.baseDamage).toBeGreaterThan(0);
  });

  it('runs dust-rank across inventory and sorts by gainPerDust descending', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const extraPiece = makeAccountArtifact('extra-flower', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'defense', value: 69, rolls: 4 },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
    ]);

    const res = runProjectionTask({
      subkind: 'dust-rank',
      document: doc,
      candidateSets: [gladSet],
      inventory: [...equipped, extraPiece],
      guaranteeTier: 2,
      topN: 5,
    });

    expect(res.subkind).toBe('dust-rank');
    if (res.subkind !== 'dust-rank') return;
    expect(res.data.entries.length).toBeGreaterThan(0);
    for (let i = 1; i < res.data.entries.length; i++) {
      expect(res.data.entries[i - 1].gainPerDust).toBeGreaterThanOrEqual(res.data.entries[i].gainPerDust - 1e-9);
    }
  });

  it('runs elixir analysis and returns entries sorted descending by gainPerElixir', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const res = runProjectionTask({
      subkind: 'elixir',
      document: doc,
      candidateSets: [gladSet],
      targetSetId: gladSet.id,
      slots: ['flower', 'sands', 'goblet'],
      samples: 120,
      seed: 20261218,
    });

    expect(res.subkind).toBe('elixir');
    if (res.subkind !== 'elixir') return;
    expect(res.data.entries.length).toBeGreaterThan(0);
    for (let i = 1; i < res.data.entries.length; i++) {
      expect(res.data.entries[i - 1].gainPerElixir).toBeGreaterThanOrEqual(res.data.entries[i].gainPerElixir - 1e-9);
    }
  });

  it('runs upgrade decision for +0 and +8 unfinished artifacts', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const plus0 = makeAccountArtifact('up-0', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039 },
      { stat: 'critDamage', value: 0.078 },
      { stat: 'attackPercent', value: 0.058 },
    ], 0);
    const res0 = runProjectionTask({
      subkind: 'upgrade',
      document: doc,
      candidateSets: [gladSet],
      candidateArtifact: plus0,
      samples: 200,
      seed: 101,
    });
    expect(res0.subkind).toBe('upgrade');
    if (res0.subkind !== 'upgrade') return;
    expect(res0.data.currentLevel).toBe(0);
    expect(res0.data.remainingRolls).toBe(5);
    expect(res0.data.hasFourSubstats).toBe(false);
    expect(res0.data.checkpoints.map(c => c.targetLevel)).toEqual([4, 8, 12, 16, 20]);
    expect(res0.data.remainingExpCost).toBeGreaterThan(0);

    const plus8 = makeAccountArtifact('up-8', 'plume', gladSet.id, 'attack', [
      { stat: 'critRate', value: 0.078 },
      { stat: 'critDamage', value: 0.155 },
      { stat: 'attackPercent', value: 0.058 },
      { stat: 'energyRecharge', value: 0.065 },
    ], 8);
    const res8 = runProjectionTask({
      subkind: 'upgrade',
      document: doc,
      candidateSets: [gladSet],
      candidateArtifact: plus8,
      samples: 200,
      seed: 102,
    });
    expect(res8.subkind).toBe('upgrade');
    if (res8.subkind !== 'upgrade') return;
    expect(res8.data.currentLevel).toBe(8);
    expect(res8.data.remainingRolls).toBe(3);
    expect(res8.data.hasFourSubstats).toBe(true);
    expect(res8.data.checkpoints.map(c => c.targetLevel)).toEqual([12, 16, 20]);
    expect(['continue', 'gamble-next', 'stop']).toContain(res8.data.recommendation);
  });

  it('runs evolution simulation with checkpoints, quantiles, and progress callbacks', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const progressUpdates: ProjectionProgressPayload[] = [];
    const res = runProjectionTask(
      {
        subkind: 'evolution',
        document: doc,
        candidateSets: [gladSet, shimeSet],
        startMode: 'current-build',
        inventory: [],
        setConstraint: { mode: 'set4', setId: gladSet.id },
        channel: {
          id: 'glad-domain',
          label: '角斗士',
          domainSetId: gladSet.id,
          companionSetId: shimeSet.id,
          strategy: presetEnhanceStrategy('standard'),
        },
        maxRuns: 30,
        resinPerDay: 180,
        trials: 40,
        seed: 20261218,
      },
      {
        onProgress: p => progressUpdates.push(p),
      },
    );

    expect(res.subkind).toBe('evolution');
    if (res.subkind !== 'evolution') return;
    expect(res.data.solverUsed).toBe('analytic');
    expect(res.data.trials).toBe(0);
    expect(res.data.maxRuns).toBe(30);
    expect(res.data.points.length).toBeGreaterThan(1);
    expect(res.data.points[0].runs).toBe(0);
    expect(res.data.points[res.data.points.length - 1].runs).toBe(30);
    for (const pt of res.data.points) {
      expect(pt.damage.min).toBeLessThanOrEqual(pt.damage.p10 + 1e-6);
      expect(pt.damage.p10).toBeLessThanOrEqual(pt.damage.p50 + 1e-6);
      expect(pt.damage.p50).toBeLessThanOrEqual(pt.damage.p90 + 1e-6);
      expect(pt.damage.p90).toBeLessThanOrEqual(pt.damage.max + 1e-6);
    }
    expect(res.data.slotDiagnosis).toHaveLength(5);
    expect(progressUpdates.length).toBeGreaterThanOrEqual(1);

    const mcRes = runProjectionTask({
      subkind: 'evolution',
      document: doc,
      candidateSets: [gladSet, shimeSet],
      startMode: 'current-build',
      solver: 'monte-carlo',
      inventory: [],
      setConstraint: { mode: 'set4', setId: gladSet.id },
      channel: {
        id: 'glad-domain',
        label: '角斗士',
        domainSetId: gladSet.id,
        companionSetId: shimeSet.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 30,
      resinPerDay: 180,
      trials: 40,
      seed: 20261218,
    });
    expect(mcRes.subkind).toBe('evolution');
    if (mcRes.subkind !== 'evolution') return;
    expect(mcRes.data.solverUsed).toBe('monte-carlo');
    expect(mcRes.data.trials).toBe(40);
  });

  it('runs roi comparison and generate budget-optimal producing 5 valid ArtifactItems (including timeline targets)', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const genRes = runProjectionTask({
      subkind: 'generate',
      document: doc,
      candidateSets: [gladSet, shimeSet],
      mode: 'budget-optimal',
      setConstraint: { mode: 'set4', setId: gladSet.id },
      totalEffectiveRolls: 24,
      rollTierPolicy: 'average',
      seed: 777,
    });

    expect(genRes.subkind).toBe('generate');
    if (genRes.subkind !== 'generate') return;
    expect(genRes.data.mode).toBe('budget-optimal');
    expect(genRes.data.pieces).toHaveLength(5);
    expect(genRes.data.generatedDamage).not.toBeNull();
    expect(genRes.data.generatedDamage!).toBeGreaterThan(0);
    const slots = genRes.data.pieces.map(p => p.item.slot);
    expect(new Set(slots)).toEqual(new Set(['flower', 'plume', 'sands', 'goblet', 'circlet']));
    for (const piece of genRes.data.pieces) {
      expect(piece.item.rarity).toBe(5);
      expect(piece.item.level).toBe(20);
      expect(piece.item.substats).toHaveLength(4);
    }

    // Also test ROI comparison on a dynamic timeline target (critical record forced to expected).
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const hitId = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const roiRes = runProjectionTask({
      subkind: 'roi',
      target: { source: 'timeline', project, recordIds: [hitId], actorId: jeanId },
      candidateSets: [gladSet, shimeSet, emblemSet],
      startMode: 'current-build',
      inventory: [],
      setConstraint: { mode: 'set4', setId: gladSet.id },
      runs: 20,
      resinPerDay: 180,
      channels: [
        {
          id: 'ch-glad',
          label: '角斗士+绝缘',
          domainSetId: gladSet.id,
          strongboxSetId: emblemSet.id,
          strategy: presetEnhanceStrategy('standard'),
        },
        {
          id: 'ch-shime',
          label: '追忆',
          domainSetId: shimeSet.id,
          strategy: presetEnhanceStrategy('standard'),
        },
      ],
      trials: 20,
      seed: 888,
    });
    expect(roiRes.subkind).toBe('roi');
    if (roiRes.subkind !== 'roi') return;
    expect(roiRes.data.entries).toHaveLength(2);
    expect(roiRes.data.entries[0].gainPer1000Resin).toBeGreaterThanOrEqual(
      roiRes.data.entries[1].gainPer1000Resin - 1e-9,
    );
  });

  it('runs team-evolution, team-roi, team-dust-rank, and team-elixir on a 2-actor timeline target', async () => {
    const jeanEquipped = makeEquippedBuildArtifacts(gladSet.id, 'jean');
    const bennettEquipped = makeEquippedBuildArtifacts(noblesseSet.id, 'bennett');
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: jeanEquipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const bennett = await makeBuild('bennett', 'aquilafavonia', {
      sets: [noblesseSet],
      artifacts: bennettEquipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const bennettId = addActorFromBuild(project, bennett);
    const jeanHitId = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'critical', reaction: 'none' });

    const teamTarget = {
      source: 'timeline' as const,
      project,
      recordIds: [jeanHitId, bennettHitId],
    };
    const teamActors = [
      {
        actorId: jeanId,
        actorName: '琴',
        setConstraint: { mode: 'set4' as const, setId: gladSet.id },
      },
      {
        actorId: bennettId,
        actorName: '班尼特',
        setConstraint: { mode: 'set4' as const, setId: noblesseSet.id },
      },
    ];

    const evoRes = runProjectionTask({
      subkind: 'team-evolution',
      target: teamTarget,
      candidateSets: [gladSet, shimeSet, noblesseSet],
      actors: teamActors,
      startMode: 'current-build',
      inventory: [],
      channel: {
        id: 'team-ch-1',
        label: '角斗士+宗室',
        domainSetId: gladSet.id,
        companionSetId: shimeSet.id,
        strongboxSetId: noblesseSet.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 15,
      resinPerDay: 180,
      trials: 20,
      seed: 20261219,
    });
    expect(evoRes.subkind).toBe('team-evolution');
    if (evoRes.subkind !== 'team-evolution') return;
    expect(evoRes.data.baseDamage).toBeGreaterThan(0);
    expect(evoRes.data.points.length).toBeGreaterThan(1);
    expect(evoRes.data.actorBreakdowns).toHaveLength(2);
    const shareSum = evoRes.data.actorBreakdowns.reduce((sum, entry) => sum + entry.contributionShare, 0);
    expect(shareSum).toBeCloseTo(1, 5);

    const roiRes = runProjectionTask({
      subkind: 'team-roi',
      target: teamTarget,
      candidateSets: [gladSet, shimeSet, noblesseSet],
      actors: teamActors,
      startMode: 'current-build',
      inventory: [],
      runs: 15,
      resinPerDay: 180,
      channels: [
        {
          id: 'roi-glad-noblesse',
          label: '角斗士+宗室',
          domainSetId: gladSet.id,
          strongboxSetId: noblesseSet.id,
          strategy: presetEnhanceStrategy('standard'),
        },
        {
          id: 'roi-shime',
          label: '追忆',
          domainSetId: shimeSet.id,
          strategy: presetEnhanceStrategy('standard'),
        },
      ],
      trials: 20,
      seed: 20261220,
    });
    expect(roiRes.subkind).toBe('team-roi');
    if (roiRes.subkind !== 'team-roi') return;
    expect(roiRes.data.entries).toHaveLength(2);
    expect(roiRes.data.entries[0].actorContributions).toHaveLength(2);
    expect(roiRes.data.entries[0].gainPer1000Resin).toBeGreaterThanOrEqual(
      roiRes.data.entries[1].gainPer1000Resin - 1e-9,
    );

    const extraInventoryPiece = makeAccountArtifact('inv-noblesse-flower', 'flower', noblesseSet.id, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'defense', value: 69, rolls: 4 },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
    ]);
    const dustRes = runProjectionTask({
      subkind: 'team-dust-rank',
      target: teamTarget,
      candidateSets: [gladSet, noblesseSet],
      actors: teamActors,
      inventory: [extraInventoryPiece],
      guaranteeTier: 2,
      topN: 6,
    });
    expect(dustRes.subkind).toBe('team-dust-rank');
    if (dustRes.subkind !== 'team-dust-rank') return;
    expect(dustRes.data.baseDamage).toBeGreaterThan(0);
    expect(dustRes.data.entries.length).toBeGreaterThan(0);
    for (let i = 1; i < dustRes.data.entries.length; i++) {
      expect(dustRes.data.entries[i - 1].gainPerDust).toBeGreaterThanOrEqual(
        dustRes.data.entries[i].gainPerDust - 1e-9,
      );
    }

    const elixirRes = runProjectionTask({
      subkind: 'team-elixir',
      target: teamTarget,
      candidateSets: [gladSet, noblesseSet],
      actors: teamActors,
      slots: ['flower', 'sands'],
      topN: 4,
    });
    expect(elixirRes.subkind).toBe('team-elixir');
    if (elixirRes.subkind !== 'team-elixir') return;
    expect(elixirRes.data.baseDamage).toBeGreaterThan(0);
    expect(elixirRes.data.entries.length).toBeGreaterThan(0);
    for (let i = 1; i < elixirRes.data.entries.length; i++) {
      expect(elixirRes.data.entries[i - 1].gainPerElixir).toBeGreaterThanOrEqual(
        elixirRes.data.entries[i].gainPerElixir - 1e-9,
      );
    }
  });
});

class FakeProjectionWorker {
  onmessage: ((event: MessageEvent<AnalysisWorkerResponse>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: (() => void) | null = null;
  requests: AnalysisWorkerRequest[] = [];
  terminated = false;

  postMessage(request: AnalysisWorkerRequest) {
    this.requests.push(structuredClone(request));
  }

  terminate() {
    this.terminated = true;
  }

  emitProgress(taskId: number, progress: ProjectionProgressPayload) {
    this.onmessage?.({
      data: {
        taskId,
        kind: 'projection-progress',
        progress,
      },
    } as MessageEvent<AnalysisWorkerResponse>);
  }

  emitLatestResult() {
    const req = this.requests.at(-1);
    if (!req || req.kind !== 'projection') return;
    const result = runProjectionTask(req.payload);
    this.onmessage?.({
      data: {
        taskId: req.taskId,
        kind: 'projection-result',
        result,
      },
    } as MessageEvent<AnalysisWorkerResponse>);
  }
}

describe('useArtifactProjection', () => {
  it('auto-loads required sets, clones reactive inputs, routes per-subkind results, and terminates on cancel/dispose', async () => {
    const equipped = makeEquippedBuildArtifacts(gladSet.id);
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: equipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const rawDoc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const reactiveDoc = reactive(rawDoc);
    const reactiveInventory = reactive<AccountArtifact[]>([
      makeAccountArtifact('inv-e', 'flower', emblemSet.id, 'hp', [{ stat: 'critRate', value: 0.039 }]),
    ]);

    const loadedSetIds: string[] = [];
    const workers: FakeProjectionWorker[] = [];
    const scope = effectScope();
    const projection = scope.run(() => useArtifactProjection({
      loadArtifactSet: async id => {
        loadedSetIds.push(id);
        return getArtifactSet(id);
      },
      createWorker: () => {
        const worker = new FakeProjectionWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;

    const firstRun = projection.run({
      subkind: 'evolution',
      document: reactiveDoc,
      startMode: 'current-build',
      inventory: reactiveInventory,
      setConstraint: reactive({ mode: 'set4' as const, setId: gladSet.id }),
      channel: reactive({
        id: 'ch-1',
        label: 'Test',
        domainSetId: gladSet.id,
        companionSetId: shimeSet.id,
        strongboxSetId: noblesseSet.id,
        strategy: presetEnhanceStrategy('standard'),
      }),
      maxRuns: 10,
      resinPerDay: 180,
      trials: 10,
      seed: 42,
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(projection.running.value).toBe(true);
    expect(projection.activeSubkind.value).toBe('evolution');
    expect(workers).toHaveLength(1);
    // gladSet is already in actor.build.sets; shimeSet, noblesseSet, emblemSet should be loaded once each.
    expect(loadedSetIds.sort()).toEqual([emblemSet.id, noblesseSet.id, shimeSet.id].sort());

    const req = workers[0].requests[0];
    expect(req.kind).toBe('projection');
    workers[0].emitProgress(req.taskId, {
      phase: 'simulating',
      completed: 5,
      total: 10,
      ratio: 0.5,
    });
    expect(projection.progress.value?.ratio).toBeCloseTo(0.5, 6);

    workers[0].emitLatestResult();
    const res = await firstRun;
    expect(res?.subkind).toBe('evolution');
    expect(projection.running.value).toBe(false);
    expect(projection.activeSubkind.value).toBeNull();
    expect(projection.evolutionResult.value).toEqual(res?.data);

    // Cancelling immediately terminates the worker and resets running & progress.
    const secondRun = projection.run({
      subkind: 'generate',
      document: reactiveDoc,
      mode: 'budget-optimal',
      setConstraint: { mode: 'set4', setId: gladSet.id },
      totalEffectiveRolls: 20,
      seed: 43,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(projection.running.value).toBe(true);
    expect(projection.activeSubkind.value).toBe('generate');
    projection.cancel();
    expect(workers[0].terminated).toBe(true);
    expect(projection.running.value).toBe(false);
    expect(projection.progress.value).toBeNull();
    expect(await secondRun).toBeNull();

    // Clear resets specific subkind or all subkinds; scope disposal terminates active worker.
    projection.clear('evolution');
    expect(projection.evolutionResult.value).toBeNull();

    const thirdRun = projection.run({
      subkind: 'elixir',
      document: reactiveDoc,
      targetSetId: gladSet.id,
      slots: ['flower'],
      samples: 40,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(workers).toHaveLength(2);
    scope.stop();
    expect(workers[1].terminated).toBe(true);
    expect(await thirdRun).toBeNull();
  });

  it('auto-loads team actor sets, stores team results, and clears team subkinds', async () => {
    const jeanEquipped = makeEquippedBuildArtifacts(gladSet.id, 'team-j');
    const jean = await makeBuild('jean', 'favoniussword', {
      sets: [gladSet],
      artifacts: jeanEquipped.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    });
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const hitId = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const loadedSetIds: string[] = [];
    const workers: FakeProjectionWorker[] = [];
    const scope = effectScope();
    const proj = scope.run(() => useArtifactProjection({
      loadArtifactSet: async id => {
        loadedSetIds.push(id);
        return getArtifactSet(id);
      },
      createWorker: () => {
        const w = new FakeProjectionWorker();
        workers.push(w);
        return w as unknown as Worker;
      },
    }))!;

    const runPromise = proj.run({
      subkind: 'team-elixir',
      target: { source: 'timeline', project, recordIds: [hitId] },
      actors: [
        {
          actorId: jeanId,
          actorName: '琴',
          setConstraint: reactive({ mode: 'set4' as const, setId: noblesseSet.id }),
        },
      ],
      slots: ['flower'],
      topN: 2,
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    expect(loadedSetIds).toContain(noblesseSet.id);
    workers[0].emitLatestResult();
    const result = await runPromise;
    expect(result?.subkind).toBe('team-elixir');
    expect(proj.teamElixirResult.value).toEqual(result?.data);

    proj.clear('team-elixir');
    expect(proj.teamElixirResult.value).toBeNull();
    scope.stop();
  });
});
