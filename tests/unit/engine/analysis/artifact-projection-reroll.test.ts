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
import type { Build, Project } from '@leyline/schema';
import type { FastArtifactPiece } from '@leyline/engine';
import {
  computeSequentialGuaranteeDistribution,
  enhancementExpBetween,
  resolveConditionalBaseRollDistribution,
} from '../../../../src/engine/src/analysis/projection/probability';
import {
  analyzeDustReroll,
  analyzeSanctifyingElixir,
  analyzeUpgradeDecision,
  rankDustInventory,
} from '../../../../src/engine/src/analysis/projection/reroll';
import type { ProjectionArtifactInput } from '../../../../src/engine/src/analysis/projection/types';
import {
  addActorFromBuild,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

function factorial(n: number): number {
  let acc = 1;
  for (let i = 2; i <= n; i++) acc *= i;
  return acc;
}

async function createJeanContext(): Promise<{
  project: Project;
  actorId: string;
  recordId: string;
  gladSet: Awaited<ReturnType<typeof getArtifactSet>>;
  shimeSet: Awaited<ReturnType<typeof getArtifactSet>>;
  artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
  probability: ReturnType<typeof getArtifactProbabilityTable>;
  substatTiers: ReturnType<typeof getFiveStarSubstatTiers>;
  currentPieces: FastArtifactPiece[];
}> {
  const [character, weapon, gladSet, shimeSet, artifactMain, sources] = await Promise.all([
    getCharacter('jean'),
    getWeapon('favoniussword'),
    getArtifactSet('gladiatorsfinale'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactMain(),
    getBuildSources(),
  ]);

  const build: Build = {
    kind: 'calculation-build',
    ...sources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    artifactMain,
    sets: [gladSet],
    artifacts: [],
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
  const actorId = addActorFromBuild(project, build);
  const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, {
    crit: 'expected',
    reaction: 'none',
  });

  const main5 = artifactMain[5];
  const currentPieces: FastArtifactPiece[] = [
    {
      id: 'eq-flower',
      setId: gladSet.id,
      slot: 'flower',
      mainStat: 'hp',
      mainValue: main5.hp[20],
      substats: [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'defense', value: 39 },
      ],
    },
    {
      id: 'eq-plume',
      setId: gladSet.id,
      slot: 'plume',
      mainStat: 'attack',
      mainValue: main5.attack[20],
      substats: [
        { stat: 'critRate', value: 0.105 },
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.053 },
        { stat: 'hp', value: 299 },
      ],
    },
    {
      id: 'eq-sands',
      setId: gladSet.id,
      slot: 'sands',
      mainStat: 'attackPercent',
      mainValue: main5.attackPercent[20],
      substats: [
        { stat: 'critRate', value: 0.101 },
        { stat: 'critDamage', value: 0.194 },
        { stat: 'energyRecharge', value: 0.11 },
        { stat: 'defense', value: 21 },
      ],
    },
    {
      id: 'eq-goblet',
      setId: shimeSet.id,
      slot: 'goblet',
      mainStat: 'anemoBonus',
      mainValue: main5.anemoBonus[20],
      substats: [
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'hpPercent', value: 0.053 },
      ],
    },
    {
      id: 'eq-circlet',
      setId: gladSet.id,
      slot: 'circlet',
      mainStat: 'critRate',
      mainValue: main5.critRate[20],
      substats: [
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'energyRecharge', value: 0.058 },
        { stat: 'defensePercent', value: 0.073 },
      ],
    },
  ];

  return {
    project,
    actorId,
    recordId,
    gladSet,
    shimeSet,
    artifactMain,
    probability: getArtifactProbabilityTable(),
    substatTiers: getFiveStarSubstatTiers(),
    currentPieces,
  };
}

describe('artifact projection reroll, elixir, and upgrade decision', () => {
  let ctx: Awaited<ReturnType<typeof createJeanContext>>;

  beforeAll(async () => {
    ctx = await createJeanContext();
  }, 30000);

  it('computeSequentialGuaranteeDistribution sums to 1, respects G=2/3/4, and matches multinomial for G=0', () => {
    for (const rolls of [4, 5]) {
      for (const guarantee of [0, 2, 3, 4]) {
        const outcomes = computeSequentialGuaranteeDistribution(rolls, guarantee, 2);
        const totalProb = outcomes.reduce((acc, item) => acc + item.probability, 0);
        expect(totalProb).toBeCloseTo(1, 12);

        for (const outcome of outcomes) {
          const [c0, c1, c2, c3] = outcome.counts;
          expect(c0 + c1 + c2 + c3).toBe(rolls);
          expect(c0 + c1).toBeGreaterThanOrEqual(Math.min(rolls, guarantee));
        }
      }
    }

    // Check G=0 against exact multinomial formula for 4 rolls.
    const g0 = computeSequentialGuaranteeDistribution(4, 0, 2);
    expect(g0.length).toBe(35);
    for (const outcome of g0) {
      const [c0, c1, c2, c3] = outcome.counts;
      const expectedProb =
        (factorial(4) / (factorial(c0) * factorial(c1) * factorial(c2) * factorial(c3))) * 0.25 ** 4;
      expect(outcome.probability).toBeCloseTo(expectedProb, 12);
    }
  });

  it('resolveConditionalBaseRollDistribution locks 1-roll substats and uses conditional tier weights on multi-roll substats', () => {
    const substatTiers = getFiveStarSubstatTiers();
    const crTiers = substatTiers.critRate;

    // 1-roll substat locks exactly to observedValue.
    const locked = resolveConditionalBaseRollDistribution(
      { stat: 'critRate', observedValue: crTiers[1], rolls: 1 },
      substatTiers,
    );
    expect(locked).toEqual([{ value: crTiers[1], probability: 1 }]);

    // Multi-roll substat with tiers [1, 0, 2, 1] yields exact conditional weights [1/4, 2/4, 1/4].
    const multi = resolveConditionalBaseRollDistribution(
      {
        stat: 'critRate',
        observedValue: crTiers[0] + 2 * crTiers[2] + crTiers[3],
        rolls: 4,
        tiers: [1, 0, 2, 1],
      },
      substatTiers,
    );
    expect(multi).toHaveLength(3);
    expect(multi[0].value).toBeCloseTo(crTiers[0], 9);
    expect(multi[0].probability).toBeCloseTo(0.25, 12);
    expect(multi[1].value).toBeCloseTo(crTiers[2], 9);
    expect(multi[1].probability).toBeCloseTo(0.5, 12);
    expect(multi[2].value).toBeCloseTo(crTiers[3], 9);
    expect(multi[2].probability).toBeCloseTo(0.25, 12);
  });

  it('analyzeDustReroll evaluates all 6 pairs, enforces keep-or-replace, and orders G=4 >= G=3 >= G=2 and 4-line >= 3-line', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;
    const atkPctTiers = ctx.substatTiers.attackPercent;
    const defTiers = ctx.substatTiers.defense;

    // A high-potential flower where all 5 upgrade rolls bricked into flat defense.
    const brickedFlower: ProjectionArtifactInput = {
      id: 'eq-flower',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: crTiers[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'critDamage', observedValue: cdTiers[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'attackPercent', observedValue: atkPctTiers[1], rolls: 1, tiers: [0, 1, 0, 0] },
        {
          stat: 'defense',
          observedValue: 2 * defTiers[1] + 4 * defTiers[2],
          rolls: 6,
          tiers: [0, 2, 4, 0],
        },
      ],
    };

    const g2 = analyzeDustReroll({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      targetPiece: brickedFlower,
      guaranteeTier: 2,
      initialLinesOverride: 4,
    });

    const g3 = analyzeDustReroll({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      targetPiece: brickedFlower,
      guaranteeTier: 3,
      initialLinesOverride: 4,
    });

    const g4 = analyzeDustReroll({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      targetPiece: brickedFlower,
      guaranteeTier: 4,
      initialLinesOverride: 4,
    });

    const g2ThreeLine = analyzeDustReroll({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      targetPiece: brickedFlower,
      guaranteeTier: 2,
      initialLinesOverride: 3,
    });

    expect(g2.allOptions).toHaveLength(6);
    expect(g2.bestOption).toEqual(g2.allOptions[0]);
    for (let i = 1; i < g2.allOptions.length; i++) {
      expect(g2.allOptions[i - 1].expectedGain).toBeGreaterThanOrEqual(g2.allOptions[i].expectedGain);
    }

    expect(g2.bestOption.expectedGain).toBeGreaterThan(0);
    expect(g2.bestOption.quantiles.mean).toBeCloseTo(g2.bestOption.expectedDamage, 6);
    expect(g2.bestOption.expectedDamage).toBeCloseTo(g2.baseDamage + g2.bestOption.expectedGain, 6);
    expect(g2.bestOption.selectedStats).toContain('critRate');
    expect(g2.bestOption.selectedStats).toContain('critDamage');

    // Higher guarantee tier yields >= expectedGain.
    expect(g4.bestOption.expectedGain).toBeGreaterThan(g3.bestOption.expectedGain);
    expect(g3.bestOption.expectedGain).toBeGreaterThan(g2.bestOption.expectedGain);

    // 4-line yields >= 3-line.
    expect(g2.bestOption.expectedGain).toBeGreaterThan(g2ThreeLine.bestOption.expectedGain);

    // Keep-or-replace guarantees expectedGain >= 0 even on a godlike piece.
    const godlikeFlower: ProjectionArtifactInput = {
      id: 'eq-flower',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: 0.195, rolls: 5, tiers: [0, 0, 0, 5] },
        { stat: 'critDamage', observedValue: 0.155, rolls: 2, tiers: [0, 0, 0, 2] },
        { stat: 'attackPercent', observedValue: 0.058, rolls: 1, tiers: [0, 0, 0, 1] },
        { stat: 'defense', observedValue: 23, rolls: 1, tiers: [0, 0, 0, 1] },
      ],
    };
    const godlikePieces = ctx.currentPieces.map(p =>
      p.id === 'eq-flower'
        ? {
          ...p,
          substats: godlikeFlower.substats.map(s => ({ stat: s.stat, value: s.observedValue })),
        }
        : p,
    );
    const godlikeRes = analyzeDustReroll({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: godlikePieces,
      targetPiece: godlikeFlower,
      guaranteeTier: 2,
    });
    expect(godlikeRes.bestOption.expectedGain).toBeGreaterThanOrEqual(0);
  });

  it('rankDustInventory identifies a badly-rolled high-potential piece and ranks it #1', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;
    const atkPctTiers = ctx.substatTiers.attackPercent;
    const defTiers = ctx.substatTiers.defense;
    const hpTiers = ctx.substatTiers.hp;

    const brickedHighPotentialFlower: ProjectionArtifactInput = {
      id: 'inv-bricked-flower',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: crTiers[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'critDamage', observedValue: cdTiers[3], rolls: 1, tiers: [0, 0, 0, 1] },
        { stat: 'attackPercent', observedValue: atkPctTiers[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'defense', observedValue: 6 * defTiers[1], rolls: 6, tiers: [0, 6, 0, 0] },
      ],
    };

    const lowPotentialFlower: ProjectionArtifactInput = {
      id: 'inv-trash-flower',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: crTiers[0], rolls: 1, tiers: [1, 0, 0, 0] },
        { stat: 'hp', observedValue: 2 * hpTiers[1], rolls: 2, tiers: [0, 2, 0, 0] },
        { stat: 'defense', observedValue: 3 * defTiers[0], rolls: 3, tiers: [3, 0, 0, 0] },
        { stat: 'defensePercent', observedValue: 0.124, rolls: 2, tiers: [0, 2, 0, 0] },
      ],
    };

    const wrongSetFlower: ProjectionArtifactInput = {
      ...brickedHighPotentialFlower,
      id: 'inv-wrong-set-flower',
      setId: ctx.shimeSet.id,
    };

    const progressPhases: string[] = [];
    const ranked = rankDustInventory({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{
        actorId: ctx.actorId,
        currentPieces: ctx.currentPieces,
        setConstraint: { mode: 'set4', setId: ctx.gladSet.id },
        dustCandidates: [lowPotentialFlower, brickedHighPotentialFlower, wrongSetFlower],
      }],
      guaranteeTier: 2,
      topN: 5,
      onProgress: p => progressPhases.push(p.phase),
    });

    // wrongSetFlower breaks 4pc Gladiator so it must be filtered out.
    expect(ranked.scannedCount).toBe(2);
    expect(ranked.entries).toHaveLength(2);
    expect(ranked.entries[0].actorId).toBe(ctx.actorId);
    expect(ranked.entries[0].pieceId).toBe('inv-bricked-flower');
    expect(ranked.entries[0].isEquipped).toBe(false);
    expect(ranked.entries[0].gainPerDust).toBeGreaterThan(ranked.entries[1].gainPerDust);
    expect(progressPhases).toContain('refine');
  });

  it('analyzeSanctifyingElixir is 100% seed-independent and returns exact entries sorted by gainPerElixir', () => {
    const run1 = analyzeSanctifyingElixir({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{
        actorId: ctx.actorId,
        currentPieces: ctx.currentPieces,
        targetSetId: ctx.gladSet.id,
      }],
      slots: ['flower', 'sands', 'goblet'],
      samples: 10,
      seed: 1,
    });

    const run2 = analyzeSanctifyingElixir({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{
        actorId: ctx.actorId,
        currentPieces: ctx.currentPieces,
        targetSetId: ctx.gladSet.id,
      }],
      slots: ['flower', 'sands', 'goblet'],
      samples: 5000,
      seed: 999999,
    });

    expect(run1.entries.length).toBeGreaterThanOrEqual(3);
    expect(run1).toEqual(run2);
    for (let i = 0; i < run1.entries.length; i++) {
      expect(run1.entries[i].expectedGain).toBe(run2.entries[i].expectedGain);
      expect(run1.entries[i].improveProbability).toBe(run2.entries[i].improveProbability);
      expect(run1.entries[i].gainPerElixir).toBe(run2.entries[i].gainPerElixir);
    }
    for (let i = 1; i < run1.entries.length; i++) {
      expect(run1.entries[i - 1].gainPerElixir).toBeGreaterThanOrEqual(run1.entries[i].gainPerElixir);
    }
    for (const entry of run1.entries) {
      expect(entry.expectedGain).toBeGreaterThanOrEqual(0);
      expect(entry.elixirCost).toBe(ctx.probability.elixir.costBySlot[entry.slot]);
      expect(entry.selectedSubstats).toHaveLength(2);
      expect(entry.selectedSubstats[0]).not.toBe(entry.mainStat);
      expect(entry.selectedSubstats[1]).not.toBe(entry.mainStat);
    }
  });

  it('analyzeUpgradeDecision distinguishes high-potential +0 piece from hopeless +16 flat-def piece', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;
    const atkPctTiers = ctx.substatTiers.attackPercent;
    const defTiers = ctx.substatTiers.defense;

    // Make baseline flower moderately strong so +0 double-crit has strong beat chance while +16 flat-def cannot beat it.
    const strongEqPieces = ctx.currentPieces.map(p =>
      p.id === 'eq-flower'
        ? {
          ...p,
          substats: [
            { stat: 'critRate' as const, value: 0.07 },
            { stat: 'critDamage' as const, value: 0.14 },
            { stat: 'attackPercent' as const, value: 0.053 },
            { stat: 'defense' as const, value: 21 },
          ],
        }
        : p,
    );

    const plus0DoubleCrit: ProjectionArtifactInput = {
      id: 'cand-plus0-crit',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 0,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[0],
      substats: [
        { stat: 'critRate', observedValue: crTiers[2] },
        { stat: 'critDamage', observedValue: cdTiers[2] },
        { stat: 'attackPercent', observedValue: atkPctTiers[2] },
        { stat: 'energyRecharge', observedValue: 0.058 },
      ],
    };

    const plus16DeadFlatDef: ProjectionArtifactInput = {
      id: 'cand-plus16-def',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 16,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[16],
      substats: [
        { stat: 'critRate', observedValue: crTiers[0] },
        { stat: 'hp', observedValue: 299 },
        { stat: 'defense', observedValue: 5 * defTiers[1] },
        { stat: 'defensePercent', observedValue: 0.058 },
      ],
    };

    const goodDecision = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: strongEqPieces,
      candidatePiece: plus0DoubleCrit,
      samples: 600,
      seed: 99,
    });

    const badDecision = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: strongEqPieces,
      candidatePiece: plus16DeadFlatDef,
      samples: 600,
      seed: 99,
    });

    expect(goodDecision.remainingRolls).toBe(5);
    expect(goodDecision.hasFourSubstats).toBe(true);
    expect(goodDecision.remainingExpCost).toBeCloseTo(
      enhancementExpBetween(0, 20, ctx.probability),
      6,
    );
    expect(goodDecision.checkpoints.map(c => c.targetLevel)).toEqual([4, 8, 12, 16, 20]);
    const goodExpSum = goodDecision.checkpoints.reduce((acc, c) => acc + c.additionalExpCost, 0);
    expect(goodExpSum).toBeCloseTo(goodDecision.remainingExpCost, 6);
    expect(goodDecision.checkpoints[4].beatBaselineProbability).toBeCloseTo(
      goodDecision.beatBaselineProbability,
      12,
    );
    expect(goodDecision.checkpoints[4].expectedGainIfContinue).toBeCloseTo(
      goodDecision.expectedFinalDamage - goodDecision.baseDamage,
      9,
    );
    for (let i = 0; i < 4; i++) {
      const cp = goodDecision.checkpoints[i];
      expect(cp.additionalExpCost).toBeGreaterThan(0);
      expect(cp.additionalExpCost).toBeLessThan(goodDecision.remainingExpCost);
      expect(cp.beatBaselineProbability).toBeGreaterThan(0);
      expect(cp.beatBaselineProbability).toBeLessThanOrEqual(goodDecision.beatBaselineProbability + 1e-12);
      expect(cp.expectedGainIfContinue).toBeGreaterThan(0);
      expect(cp.expectedGainIfContinue).toBeGreaterThanOrEqual((goodDecision.expectedFinalDamage - goodDecision.baseDamage) - 1e-9);
    }
    expect(goodDecision.recommendation).toBe('continue');

    expect(badDecision.remainingRolls).toBe(1);
    expect(badDecision.checkpoints.map(c => c.targetLevel)).toEqual([20]);
    expect(badDecision.checkpoints[0].additionalExpCost).toBeCloseTo(badDecision.remainingExpCost, 6);
    expect(badDecision.beatBaselineProbability).toBe(0);
    expect(badDecision.expectedFinalDamage - badDecision.baseDamage).toBeCloseTo(0, 9);
    expect(badDecision.recommendation).toBe('stop');

    expect(goodDecision.beatBaselineProbability).toBeGreaterThan(badDecision.beatBaselineProbability);
    expect(goodDecision.expectedFinalDamage - goodDecision.baseDamage).toBeGreaterThan(badDecision.expectedFinalDamage - badDecision.baseDamage);
  });

  it('falls back to unconstrained baseDamage when currentPieces fails statConstraints', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;
    const atkPctTiers = ctx.substatTiers.attackPercent;
    const defTiers = ctx.substatTiers.defense;

    const unconstrained = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      candidatePiece: {
        id: 'cand-plus8',
        setId: ctx.gladSet.id,
        slot: 'flower',
        level: 8,
        mainStat: 'hp',
        mainValue: ctx.artifactMain[5].hp[8],
        substats: [
          { stat: 'critRate', observedValue: crTiers[2] },
          { stat: 'critDamage', observedValue: cdTiers[2] },
          { stat: 'attackPercent', observedValue: atkPctTiers[1] },
          { stat: 'defense', observedValue: 3 * defTiers[1] },
        ],
      },
      samples: 400,
      seed: 77,
    });

    const withUnmetConstraint = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      statConstraints: { minEnergyRecharge: 2.5 },
      candidatePiece: {
        id: 'cand-plus8',
        setId: ctx.gladSet.id,
        slot: 'flower',
        level: 8,
        mainStat: 'hp',
        mainValue: ctx.artifactMain[5].hp[8],
        substats: [
          { stat: 'critRate', observedValue: crTiers[2] },
          { stat: 'critDamage', observedValue: cdTiers[2] },
          { stat: 'attackPercent', observedValue: atkPctTiers[1] },
          { stat: 'defense', observedValue: 3 * defTiers[1] },
        ],
      },
      samples: 400,
      seed: 77,
    });

    expect(unconstrained.baseDamage).toBeGreaterThan(0);
    expect(withUnmetConstraint.baseDamage).toBeCloseTo(unconstrained.baseDamage, 9);
    expect(unconstrained.checkpoints.map(c => c.targetLevel)).toEqual([12, 16, 20]);
    const expSum = unconstrained.checkpoints.reduce((acc, c) => acc + c.additionalExpCost, 0);
    expect(expSum).toBeCloseTo(unconstrained.remainingExpCost, 6);
  });

  it('analyzeUpgradeDecision is 100% seed-independent for both 4-substat and 3-substat pieces', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;
    const atkPctTiers = ctx.substatTiers.attackPercent;

    const fourLinePlus4: ProjectionArtifactInput = {
      id: 'cand-4line-plus4',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 4,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[4],
      substats: [
        { stat: 'critRate', observedValue: crTiers[2] },
        { stat: 'critDamage', observedValue: cdTiers[2] },
        { stat: 'attackPercent', observedValue: atkPctTiers[1] },
        { stat: 'energyRecharge', observedValue: 0.058 },
      ],
    };

    const fourRun1 = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      candidatePiece: fourLinePlus4,
      samples: 10,
      seed: 1,
    });
    const fourRun2 = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      candidatePiece: fourLinePlus4,
      samples: 5000,
      seed: 999999,
    });
    expect(fourRun1).toEqual(fourRun2);

    const threeLinePlus0: ProjectionArtifactInput = {
      id: 'cand-3line-plus0',
      setId: ctx.gladSet.id,
      slot: 'flower',
      level: 0,
      mainStat: 'hp',
      mainValue: ctx.artifactMain[5].hp[0],
      substats: [
        { stat: 'critRate', observedValue: crTiers[2] },
        { stat: 'critDamage', observedValue: cdTiers[2] },
        { stat: 'attackPercent', observedValue: atkPctTiers[2] },
      ],
    };

    const threeRun1 = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      candidatePiece: threeLinePlus0,
      samples: 10,
      seed: 1,
    });
    const threeRun2 = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: ctx.currentPieces,
      candidatePiece: threeLinePlus0,
      samples: 5000,
      seed: 999999,
    });
    expect(threeRun1).toEqual(threeRun2);
    expect(threeRun1.hasFourSubstats).toBe(false);
    expect(threeRun1.remainingRolls).toBe(5);
    expect(threeRun1.checkpoints.map(c => c.targetLevel)).toEqual([4, 8, 12, 16, 20]);
    expect(threeRun1.checkpoints[4].beatBaselineProbability).toBeCloseTo(threeRun1.beatBaselineProbability, 12);
    expect(threeRun1.checkpoints[4].expectedGainIfContinue).toBeCloseTo(threeRun1.expectedFinalDamage - threeRun1.baseDamage, 9);
  });

  it('analyzeUpgradeDecision matches exact closed-form rational probabilities at +16 (16 outcomes)', () => {
    const crTiers = ctx.substatTiers.critRate;
    const cdTiers = ctx.substatTiers.critDamage;

    // 1) 1 active substat (critRate) + 3 zero-sensitivity substats => exact 1/4 = 0.25 beatBaselineProbability.
    const singleActivePieces = ctx.currentPieces.map(p =>
      p.id === 'eq-flower'
        ? {
          ...p,
          substats: [
            { stat: 'critRate' as const, value: 0.066 },
            { stat: 'hp' as const, value: 299 },
            { stat: 'defense' as const, value: 39 },
            { stat: 'defensePercent' as const, value: 0.073 },
          ],
        }
        : p,
    );

    const quarterBeatRes = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: singleActivePieces,
      candidatePiece: {
        id: 'cand-plus16-quarter',
        setId: ctx.gladSet.id,
        slot: 'flower',
        level: 16,
        mainStat: 'hp',
        mainValue: ctx.artifactMain[5].hp[16],
        substats: [
          { stat: 'critRate', observedValue: 0.066 },
          { stat: 'hp', observedValue: 299 },
          { stat: 'defense', observedValue: 39 },
          { stat: 'defensePercent', observedValue: 0.073 },
        ],
      },
    });
    expect(quarterBeatRes.beatBaselineProbability).toBeCloseTo(0.25, 9);
    expect(quarterBeatRes.checkpoints).toHaveLength(1);
    expect(quarterBeatRes.checkpoints[0].beatBaselineProbability).toBeCloseTo(0.25, 9);

    // 2) Only the top 2 of 4 critRate tiers (t2, t3) surpass baseline 0.066 => exact (1/4)*(2/4) = 0.125.
    const twoTierThresholdCrit = 0.066 - 0.5 * (crTiers[1] + crTiers[2]);
    const eighthBeatRes = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: singleActivePieces,
      candidatePiece: {
        id: 'cand-plus16-eighth',
        setId: ctx.gladSet.id,
        slot: 'flower',
        level: 16,
        mainStat: 'hp',
        mainValue: ctx.artifactMain[5].hp[16],
        substats: [
          { stat: 'critRate', observedValue: twoTierThresholdCrit },
          { stat: 'hp', observedValue: 299 },
          { stat: 'defense', observedValue: 39 },
          { stat: 'defensePercent', observedValue: 0.073 },
        ],
      },
    });
    expect(eighthBeatRes.beatBaselineProbability).toBeCloseTo(0.125, 9);

    // 3) 2 active substats (critRate, critDamage) + 2 zero-sensitivity substats => exact 2/4 = 0.50.
    const twoActivePieces = ctx.currentPieces.map(p =>
      p.id === 'eq-flower'
        ? {
          ...p,
          substats: [
            { stat: 'critRate' as const, value: 0.066 },
            { stat: 'critDamage' as const, value: cdTiers[2] * 2 },
            { stat: 'defense' as const, value: 39 },
            { stat: 'defensePercent' as const, value: 0.073 },
          ],
        }
        : p,
    );

    const halfBeatRes = analyzeUpgradeDecision({
      project: ctx.project,
      actorId: ctx.actorId,
      recordId: ctx.recordId,
      candidateSets: [ctx.gladSet, ctx.shimeSet],
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      currentPieces: twoActivePieces,
      candidatePiece: {
        id: 'cand-plus16-half',
        setId: ctx.gladSet.id,
        slot: 'flower',
        level: 16,
        mainStat: 'hp',
        mainValue: ctx.artifactMain[5].hp[16],
        substats: [
          { stat: 'critRate', observedValue: 0.066 },
          { stat: 'critDamage', observedValue: cdTiers[2] * 2 },
          { stat: 'defense', observedValue: 39 },
          { stat: 'defensePercent', observedValue: 0.073 },
        ],
      },
    });
    expect(halfBeatRes.beatBaselineProbability).toBeCloseTo(0.5, 9);
    expect(halfBeatRes.quantiles.mean).toBeCloseTo(halfBeatRes.expectedFinalDamage, 6);
  });
});
