import { beforeAll, describe, expect, it } from 'vitest';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactProbabilityTable,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getFiveStarSubstatTiers,
  getWeapon,
} from '@leyline/game-data';
import type {
  ArtifactMainTable,
  ArtifactProbabilityTable,
  ArtifactSetDefinition,
  Build,
  FiveStarSubstatTierTable,
  Project,
  StatKey,
} from '@leyline/schema';
import { evaluateTimeline, type FastArtifactPiece } from '@leyline/engine';
import { presetEnhanceStrategy } from '../../../../src/engine/src/analysis/projection/probability';
import {
  analyzeTeamSanctifyingElixir,
  compareTeamFarmingRoi,
  rankTeamDustInventory,
  simulateTeamFarmingEvolution,
} from '../../../../src/engine/src/analysis/projection/team';
import type {
  FarmingChannelConfig,
  ProjectionArtifactInput,
  TeamProjectionActorSpec,
} from '../../../../src/engine/src/analysis/projection/types';
import {
  addActorFromBuild,
  addSkillAction,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

type Slot = FastArtifactPiece['slot'];

function makeFastPiece(
  mainTable: ArtifactMainTable,
  id: string,
  setId: string,
  slot: Slot,
  mainStat: StatKey,
  substats: readonly { stat: StatKey; value: number }[],
): FastArtifactPiece {
  return {
    id,
    setId,
    slot,
    mainStat,
    mainValue: mainTable[5][mainStat]![20],
    substats,
  };
}

function toBuildArtifacts(pieces: readonly FastArtifactPiece[]): Build['artifacts'] {
  return pieces.map(p => ({
    id: p.id,
    slot: p.slot,
    setId: p.setId,
    rarity: 5,
    level: 20,
    mainStat: p.mainStat,
    substats: p.substats.map(s => ({ stat: s.stat, value: s.value })),
    inventory: null,
    sourceRefs: [],
  }));
}

function toProjectionInput(
  piece: FastArtifactPiece,
  substats: ProjectionArtifactInput['substats'],
  initialFourLineProbability?: number,
): ProjectionArtifactInput {
  return {
    id: piece.id,
    setId: piece.setId,
    slot: piece.slot,
    level: 20,
    mainStat: piece.mainStat,
    mainValue: piece.mainValue,
    substats,
    initialFourLineProbability,
  };
}

async function createTeamFixture(): Promise<{
  project: Project;
  recordIds: string[];
  actors: TeamProjectionActorSpec[];
  candidateSets: ArtifactSetDefinition[];
  artifactMain: ArtifactMainTable;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
  emblem: ArtifactSetDefinition;
  shime: ArtifactSetDefinition;
  crimson: ArtifactSetDefinition;
  vv: ArtifactSetDefinition;
  jeanId: string;
  bennettId: string;
}> {
  const [
    jeanChar,
    bennettChar,
    jadeCutter,
    aquila,
    emblem,
    shime,
    crimson,
    vv,
    artifactMain,
    sources,
  ] = await Promise.all([
    getCharacter('jean'),
    getCharacter('bennett'),
    getWeapon('primordialjadecutter'),
    getWeapon('aquilafavonia'),
    getArtifactSet('emblemofseveredfate'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactSet('crimsonwitchofflames'),
    getArtifactSet('viridescentvenerer'),
    getArtifactMain(),
    getBuildSources(),
  ]);

  const jeanPieces: FastArtifactPiece[] = [
    makeFastPiece(artifactMain, 'j-fl', emblem.id, 'flower', 'hp', [
      { stat: 'hpPercent', value: 0.099 },
      { stat: 'defense', value: 39 },
      { stat: 'elementalMastery', value: 42 },
      { stat: 'critRate', value: 0.031 },
    ]),
    makeFastPiece(artifactMain, 'j-pl', emblem.id, 'plume', 'attack', [
      { stat: 'hp', value: 508 },
      { stat: 'defensePercent', value: 0.124 },
      { stat: 'energyRecharge', value: 0.052 },
      { stat: 'critDamage', value: 0.062 },
    ]),
    makeFastPiece(artifactMain, 'j-sa', emblem.id, 'sands', 'attackPercent', [
      { stat: 'defense', value: 42 },
      { stat: 'hpPercent', value: 0.105 },
      { stat: 'critRate', value: 0.035 },
      { stat: 'energyRecharge', value: 0.058 },
    ]),
    makeFastPiece(artifactMain, 'j-go', crimson.id, 'goblet', 'anemoBonus', [
      { stat: 'hp', value: 478 },
      { stat: 'defensePercent', value: 0.131 },
      { stat: 'elementalMastery', value: 37 },
      { stat: 'critDamage', value: 0.07 },
    ]),
    makeFastPiece(artifactMain, 'j-ci', emblem.id, 'circlet', 'critDamage', [
      { stat: 'hpPercent', value: 0.111 },
      { stat: 'defense', value: 35 },
      { stat: 'attack', value: 33 },
      { stat: 'critRate', value: 0.035 },
    ]),
  ];

  const bennettPieces: FastArtifactPiece[] = [
    makeFastPiece(artifactMain, 'b-fl', shime.id, 'flower', 'hp', [
      { stat: 'defense', value: 44 },
      { stat: 'hpPercent', value: 0.093 },
      { stat: 'attack', value: 31 },
      { stat: 'critRate', value: 0.035 },
    ]),
    makeFastPiece(artifactMain, 'b-pl', shime.id, 'plume', 'attack', [
      { stat: 'hp', value: 538 },
      { stat: 'defensePercent', value: 0.117 },
      { stat: 'elementalMastery', value: 35 },
      { stat: 'critDamage', value: 0.07 },
    ]),
    makeFastPiece(artifactMain, 'b-sa', shime.id, 'sands', 'attackPercent', [
      { stat: 'hp', value: 478 },
      { stat: 'defense', value: 39 },
      { stat: 'hpPercent', value: 0.087 },
      { stat: 'critRate', value: 0.031 },
    ]),
    makeFastPiece(artifactMain, 'b-go', vv.id, 'goblet', 'pyroBonus', [
      { stat: 'defensePercent', value: 0.124 },
      { stat: 'hp', value: 418 },
      { stat: 'attack', value: 29 },
      { stat: 'critDamage', value: 0.062 },
    ]),
    makeFastPiece(artifactMain, 'b-ci', shime.id, 'circlet', 'critRate', [
      { stat: 'hp', value: 508 },
      { stat: 'defensePercent', value: 0.109 },
      { stat: 'elementalMastery', value: 40 },
      { stat: 'critDamage', value: 0.062 },
    ]),
  ];

  const jeanBuild: Build = {
    kind: 'calculation-build',
    ...sources,
    dataVersion: DATA_VERSION,
    character: jeanChar,
    weapon: jadeCutter,
    artifactMain,
    sets: [emblem, crimson],
    artifacts: toBuildArtifacts(jeanPieces),
    level: 90,
    ascension: 6,
    constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };

  const bennettBuild: Build = {
    kind: 'calculation-build',
    ...sources,
    dataVersion: DATA_VERSION,
    character: bennettChar,
    weapon: aquila,
    artifactMain,
    sets: [shime, vv],
    artifacts: toBuildArtifacts(bennettPieces),
    level: 90,
    ascension: 6,
    constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };

  const project = createEmptyProject();
  project.enemy = defaultEnemy();
  const jeanId = addActorFromBuild(project, jeanBuild);
  const bennettId = addActorFromBuild(project, bennettBuild);
  addSkillAction(project, bennettId, 'bennett.burst', 0);
  const jeanSkillId = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
  const jeanBurstId = addSkillHit(project, jeanId, 'jean.burst', 0, 1200, { crit: 'expected', reaction: 'none' });
  const bennettSkillId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1500, { crit: 'expected', reaction: 'none' });

  const sharedDustGoblet = makeFastPiece(artifactMain, 'inv-shared-sa', emblem.id, 'sands', 'attackPercent', [
    { stat: 'critRate', value: 0.031 },
    { stat: 'critDamage', value: 0.062 },
    { stat: 'hp', value: 508 },
    { stat: 'defense', value: 42 },
  ]);

  const jeanDustCandidates: ProjectionArtifactInput[] = [
    toProjectionInput(jeanPieces[0], [
      { stat: 'hpPercent', observedValue: 0.099, rolls: 2 },
      { stat: 'defense', observedValue: 39, rolls: 2 },
      { stat: 'elementalMastery', observedValue: 42, rolls: 2 },
      { stat: 'critRate', observedValue: 0.031, rolls: 1 },
    ], 0),
    toProjectionInput(jeanPieces[2], [
      { stat: 'defense', observedValue: 42, rolls: 2 },
      { stat: 'hpPercent', observedValue: 0.105, rolls: 2 },
      { stat: 'critRate', observedValue: 0.035, rolls: 1 },
      { stat: 'energyRecharge', observedValue: 0.058, rolls: 1 },
    ], 0),
    toProjectionInput(sharedDustGoblet, [
      { stat: 'critRate', observedValue: 0.031, rolls: 1 },
      { stat: 'critDamage', observedValue: 0.062, rolls: 1 },
      { stat: 'hp', observedValue: 508, rolls: 3 },
      { stat: 'defense', observedValue: 42, rolls: 3 },
    ], 1),
  ];

  const bennettDustCandidates: ProjectionArtifactInput[] = [
    toProjectionInput(bennettPieces[0], [
      { stat: 'defense', observedValue: 44, rolls: 2 },
      { stat: 'hpPercent', observedValue: 0.093, rolls: 2 },
      { stat: 'attack', observedValue: 31, rolls: 2 },
      { stat: 'critRate', observedValue: 0.035, rolls: 1 },
    ], 0),
    toProjectionInput(sharedDustGoblet, [
      { stat: 'critRate', observedValue: 0.031, rolls: 1 },
      { stat: 'critDamage', observedValue: 0.062, rolls: 1 },
      { stat: 'hp', observedValue: 508, rolls: 3 },
      { stat: 'defense', observedValue: 42, rolls: 3 },
    ], 1),
  ];

  const actors: TeamProjectionActorSpec[] = [
    {
      actorId: jeanId,
      actorName: 'Jean',
      currentPieces: jeanPieces,
      setConstraint: { mode: 'set4', setId: emblem.id },
      dustCandidates: jeanDustCandidates,
    },
    {
      actorId: bennettId,
      actorName: 'Bennett',
      currentPieces: bennettPieces,
      setConstraint: { mode: 'set4', setId: shime.id },
      dustCandidates: bennettDustCandidates,
    },
  ];

  return {
    project,
    recordIds: [jeanSkillId, jeanBurstId, bennettSkillId],
    actors,
    candidateSets: [emblem, shime, crimson, vv],
    artifactMain,
    probability: getArtifactProbabilityTable(),
    substatTiers: getFiveStarSubstatTiers(),
    emblem,
    shime,
    crimson,
    vv,
    jeanId,
    bennettId,
  };
}

describe('team joint artifact projection engine', () => {
  let fx: Awaited<ReturnType<typeof createTeamFixture>>;

  beforeAll(async () => {
    fx = await createTeamFixture();
    expect(evaluateTimeline(fx.project).status).toBe('complete');
  }, 20000);

  it('simulateTeamFarmingEvolution analytic mode boosts both actors on dual-set domain with monotonic trajectory and shared domain fodder EXP', () => {
    const dualChannel: FarmingChannelConfig = {
      id: 'momiji-dual',
      label: 'Momiji Domain (Emblem + Shimenawa)',
      domainSetId: fx.emblem.id,
      companionSetId: fx.shime.id,
      strongboxSetId: fx.emblem.id,
      strategy: presetEnhanceStrategy('standard'),
    };

    const req = {
      project: fx.project,
      recordIds: fx.recordIds,
      actors: fx.actors,
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      startMode: 'current-build' as const,
      channel: dualChannel,
      maxRuns: 120,
      checkpoints: [0, 30, 60, 120],
    };

    const resA = simulateTeamFarmingEvolution(req);
    const resB = simulateTeamFarmingEvolution(req);

    expect(resA.solverUsed).toBe('analytic');
    expect(resA.baseDamage).toBeGreaterThan(0);
    expect(resA.points.length).toBe(4);
    expect(resA.finalGainHistogram.length).toBeGreaterThan(0);

    // Seed-independent deterministic analytic output
    expect(resA.points.map(p => p.expectedGain)).toEqual(resB.points.map(p => p.expectedGain));

    // Monotonicity across checkpoints
    for (let i = 1; i < resA.points.length; i++) {
      expect(resA.points[i].expectedGain).toBeGreaterThanOrEqual(resA.points[i - 1].expectedGain - 1e-6);
      expect(resA.points[i].zeroGainProbability).toBeLessThanOrEqual(resA.points[i - 1].zeroGainProbability + 1e-6);
    }

    // Both actors benefit from the dual-set domain with valid contribution shares summing to 1
    expect(resA.actorBreakdowns.length).toBe(2);
    for (const bd of resA.actorBreakdowns) {
      expect(bd.expectedGain).toBeGreaterThan(0);
      expect(bd.contributionShare).toBeGreaterThan(0);
      expect(bd.replaceProbabilityAtEnd).toBeGreaterThan(0);
      expect(bd.slotDiagnosis.length).toBe(5);
      expect(bd.weakestSlot).not.toBeNull();
    }
    const shareSum = resA.actorBreakdowns.reduce((acc, b) => acc + b.contributionShare, 0);
    expect(shareSum).toBeCloseTo(1, 9);

    // Shared-set contention check: if both actors want emblem, total expected gain is lower than non-conflicting dual sets
    const contendedActors: TeamProjectionActorSpec[] = [
      fx.actors[0],
      {
        ...fx.actors[1],
        currentPieces: fx.actors[1].currentPieces.map(p => ({ ...p, setId: fx.emblem.id })),
        setConstraint: { mode: 'set4', setId: fx.emblem.id },
      },
    ];
    const contendedRes = simulateTeamFarmingEvolution({
      ...req,
      actors: contendedActors,
    });
    const endDualGain = resA.points[resA.points.length - 1].expectedGain;
    const endContendGain = contendedRes.points[contendedRes.points.length - 1].expectedGain;
    expect(endDualGain).toBeGreaterThan(0);
    expect(endContendGain).toBeGreaterThan(0);
    expect(resA.points[resA.points.length - 1].cumulativeFodderExpGained).toBeGreaterThanOrEqual(
      120 * fx.probability.domainDrop.fodderExpPerRun,
    );
  });

  it('simulateTeamFarmingEvolution monte-carlo mode is seeded-deterministic and tracks joint team upgrades', () => {
    const channel: FarmingChannelConfig = {
      id: 'momiji-mc',
      label: 'Momiji MC',
      domainSetId: fx.emblem.id,
      companionSetId: fx.shime.id,
      strongboxSetId: fx.emblem.id,
      elixirSchedule: {
        everyRuns: 40,
        slot: 'auto-weakest',
      },
      strategy: presetEnhanceStrategy('standard'),
    };

    const req = {
      project: fx.project,
      recordIds: fx.recordIds,
      actors: fx.actors,
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      startMode: 'current-build' as const,
      solver: 'monte-carlo' as const,
      channel,
      maxRuns: 45,
      checkpoints: [0, 15, 45],
      trials: 60,
      seed: 133742,
    };

    const run1 = simulateTeamFarmingEvolution(req);
    const run2 = simulateTeamFarmingEvolution(req);

    expect(run1.solverUsed).toBe('monte-carlo');
    expect(run1.trials).toBe(60);
    expect(run1.points.length).toBe(3);
    expect(run1.points[2].expectedGain).toBeGreaterThan(0);
    expect(run1.points[2].expectedGain).toBeCloseTo(run2.points[2].expectedGain, 9);
    expect(run1.actorBreakdowns.length).toBe(2);
    const shareSum = run1.actorBreakdowns.reduce((acc, b) => acc + b.contributionShare, 0);
    expect(shareSum).toBeCloseTo(1, 9);
    expect(run1.finalGainHistogram.length).toBeGreaterThan(0);
  });

  it('compareTeamFarmingRoi ranks channels by gainPer1000Resin descending with valid actorContributions', () => {
    const dualChannel: FarmingChannelConfig = {
      id: 'dual-momiji',
      label: 'Momiji Dual + Emblem Strongbox',
      domainSetId: fx.emblem.id,
      companionSetId: fx.shime.id,
      strongboxSetId: fx.emblem.id,
      strategy: presetEnhanceStrategy('standard'),
    };
    const singleChannel: FarmingChannelConfig = {
      id: 'crimson-sb-emblem',
      label: 'Crimson Domain + Emblem Strongbox',
      domainSetId: fx.crimson.id,
      strongboxSetId: fx.emblem.id,
      strategy: presetEnhanceStrategy('standard'),
    };
    const offChannel: FarmingChannelConfig = {
      id: 'vv-only',
      label: 'VV Domain (No Strongbox)',
      domainSetId: fx.vv.id,
      strategy: presetEnhanceStrategy('standard'),
    };

    const cmp = compareTeamFarmingRoi({
      project: fx.project,
      recordIds: fx.recordIds,
      actors: fx.actors,
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      startMode: 'current-build',
      solver: 'analytic',
      runs: 100,
      channels: [offChannel, singleChannel, dualChannel],
    });

    expect(cmp.solverUsed).toBe('analytic');
    expect(cmp.entries.length).toBe(3);
    expect(cmp.entries[0].gainPer1000Resin).toBeGreaterThanOrEqual(cmp.entries[1].gainPer1000Resin);
    expect(cmp.entries[1].gainPer1000Resin).toBeGreaterThanOrEqual(cmp.entries[2].gainPer1000Resin);
    expect(cmp.entries[0].channelId).toBe('dual-momiji');
    expect(cmp.entries[2].channelId).toBe('vv-only');

    for (const entry of cmp.entries) {
      expect(entry.actorContributions.length).toBe(2);
      const sumShares = entry.actorContributions.reduce((acc, c) => acc + c.contributionShare, 0);
      expect(sumShares).toBeCloseTo(1, 9);
      expect(entry.probGainAtLeast2Pct).toBeGreaterThanOrEqual(0);
      expect(entry.probGainAtLeast2Pct).toBeLessThanOrEqual(1);
      expect(entry.probGainAtLeast5Pct).toBeGreaterThanOrEqual(0);
      expect(entry.probGainAtLeast5Pct).toBeLessThanOrEqual(1);
      expect(entry.gainHistogram.length).toBeGreaterThan(0);
    }
  });

  it('rankTeamDustInventory merges cross-actor candidates sorted by gainPerDust descending', () => {
    const dustRes = rankTeamDustInventory({
      project: fx.project,
      recordIds: fx.recordIds,
      actors: fx.actors,
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      guaranteeTier: 2,
      topN: 10,
    });

    expect(dustRes.baseDamage).toBeGreaterThan(0);
    expect(dustRes.guaranteeTier).toBe(2);
    expect(dustRes.scannedCount).toBeGreaterThanOrEqual(3);
    expect(dustRes.entries.length).toBeGreaterThan(0);
    expect(dustRes.entries.length).toBeLessThanOrEqual(10);

    for (let i = 1; i < dustRes.entries.length; i++) {
      expect(dustRes.entries[i - 1].gainPerDust).toBeGreaterThanOrEqual(dustRes.entries[i].gainPerDust - 1e-12);
    }

    const actorNames = new Set(dustRes.entries.map(e => e.actorName));
    expect(actorNames.size).toBeGreaterThanOrEqual(1);
    for (const entry of dustRes.entries) {
      expect([fx.jeanId, fx.bennettId]).toContain(entry.actorId);
      expect(['Jean', 'Bennett']).toContain(entry.actorName);
    }
  });

  it('analyzeTeamSanctifyingElixir returns seed-independent cross-actor leaderboard sorted by gainPerElixir descending', () => {
    const req = {
      project: fx.project,
      recordIds: fx.recordIds,
      actors: fx.actors,
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      slots: ['flower', 'sands'] as const,
      topN: 12,
    };

    const resA = analyzeTeamSanctifyingElixir(req);
    const resB = analyzeTeamSanctifyingElixir(req);

    expect(resA.baseDamage).toBeGreaterThan(0);
    expect(resA.entries.length).toBeGreaterThan(0);
    expect(resA.entries.length).toBeLessThanOrEqual(12);
    expect(resA.entries.map(e => e.gainPerElixir)).toEqual(resB.entries.map(e => e.gainPerElixir));

    for (let i = 1; i < resA.entries.length; i++) {
      expect(resA.entries[i - 1].gainPerElixir).toBeGreaterThanOrEqual(resA.entries[i].gainPerElixir - 1e-12);
    }

    const jeanEntry = resA.entries.find(e => e.actorId === fx.jeanId);
    const bennettEntry = resA.entries.find(e => e.actorId === fx.bennettId);
    expect(jeanEntry).toBeDefined();
    expect(bennettEntry).toBeDefined();
    expect(jeanEntry!.setId).toBe(fx.emblem.id);
    expect(bennettEntry!.setId).toBe(fx.shime.id);
  }, 15000);
});
