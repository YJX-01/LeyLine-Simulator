import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import loaders from 'virtual:leyline-catalog/loaders';
import {
  APP_VERSION,
  substatStatKeys,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type Build,
  type CharacterDefinition,
  type FiveStarSubstatTierTable,
  type SubstatStatKey,
  type WeaponDefinition,
} from '@leyline/schema';
import type { FastArtifactPiece } from '@leyline/engine';
import {
  compareFarmingRoi,
  simulateFarmingEvolution,
} from '../../../../src/engine/src/analysis/projection/farming';
import { presetEnhanceStrategy } from '../../../../src/engine/src/analysis/projection/probability';
import type {
  FarmingChannelConfig,
  FarmingEvolutionRequest,
  ProjectionProgress,
} from '../../../../src/engine/src/analysis/projection/types';
import {
  addActorFromBuild,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

const DATA_ROOT = resolve(process.cwd(), 'src/game-data/data');
const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

async function loadEntity<T>(kind: 'characters' | 'weapons' | 'sets', id: string): Promise<T> {
  return cloneJson((await loaders[kind][id]()).default) as T;
}

async function readDataJson<T>(relPath: string): Promise<T> {
  const raw = await readFile(resolve(DATA_ROOT, relPath), 'utf8');
  return JSON.parse(raw) as T;
}

function extractFiveStarSubstatTiers(
  rollsJson: { affixes: Record<string, { stat: string; value: number; rarity: number }> },
): FiveStarSubstatTierTable {
  const buckets = Object.fromEntries(substatStatKeys.map(stat => [stat, [] as number[]])) as Record<SubstatStatKey, number[]>;
  for (const entry of Object.values(rollsJson.affixes)) {
    if (entry.rarity !== 5) continue;
    const key = entry.stat as SubstatStatKey;
    if (Object.hasOwn(buckets, key)) buckets[key].push(entry.value);
  }
  const result = {} as Record<SubstatStatKey, readonly [number, number, number, number]>;
  for (const stat of substatStatKeys) {
    const sorted = [...buckets[stat]].sort((a, b) => a - b);
    result[stat] = [sorted[0], sorted[1], sorted[2], sorted[3]];
  }
  return result;
}

async function makeBuild(characterId: string, weaponId: string): Promise<Build> {
  const [character, weapon, artifactMain] = await Promise.all([
    loadEntity<CharacterDefinition>('characters', characterId),
    loadEntity<WeaponDefinition>('weapons', weaponId),
    readDataJson<ArtifactMainTable>('tables/artifact-main.json'),
  ]);
  return {
    kind: 'calculation-build',
    sources: [{ id: 'content.artifact-main', kind: 'definition' }],
    artifactMainSourceRefs: ['content.artifact-main'],
    dataVersion: APP_VERSION,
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

async function setupContext() {
  const [jean, glad, shime, emblem, crimson, artifactMain, probability, rollsJson] = await Promise.all([
    makeBuild('jean', 'primordialjadecutter'),
    loadEntity<ArtifactSetDefinition>('sets', 'gladiatorsfinale'),
    loadEntity<ArtifactSetDefinition>('sets', 'shimenawasreminiscence'),
    loadEntity<ArtifactSetDefinition>('sets', 'emblemofseveredfate'),
    loadEntity<ArtifactSetDefinition>('sets', 'crimsonwitchofflames'),
    readDataJson<ArtifactMainTable>('tables/artifact-main.json'),
    readDataJson<ArtifactProbabilityTable>('tables/artifact-probability.json'),
    readDataJson<{ affixes: Record<string, { stat: string; value: number; rarity: number }> }>('tables/artifact-rolls.json'),
  ]);
  const substatTiers = extractFiveStarSubstatTiers(rollsJson);
  const candidateSets = [glad, shime, emblem, crimson];

  const project = createEmptyProject();
  project.enemy = defaultEnemy();
  const actorId = addActorFromBuild(project, jean);
  const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

  const currentPieces: FastArtifactPiece[] = [
    {
      id: 'base-f',
      setId: emblem.id,
      slot: 'flower',
      mainStat: 'hp',
      mainValue: artifactMain[5].hp[20],
      substats: [{ stat: 'critRate', value: 0.062 }, { stat: 'attackPercent', value: 0.053 }],
    },
    {
      id: 'base-p',
      setId: emblem.id,
      slot: 'plume',
      mainStat: 'attack',
      mainValue: artifactMain[5].attack[20],
      substats: [{ stat: 'critDamage', value: 0.124 }, { stat: 'hp', value: 508 }],
    },
    {
      id: 'base-s',
      setId: emblem.id,
      slot: 'sands',
      mainStat: 'attackPercent',
      mainValue: artifactMain[5].attackPercent[20],
      substats: [{ stat: 'critRate', value: 0.031 }, { stat: 'defensePercent', value: 0.117 }],
    },
    {
      id: 'base-g',
      setId: glad.id,
      slot: 'goblet',
      mainStat: 'anemoBonus',
      mainValue: artifactMain[5].anemoBonus[20],
      substats: [{ stat: 'hpPercent', value: 0.099 }, { stat: 'defense', value: 39 }],
    },
    {
      id: 'base-c',
      setId: emblem.id,
      slot: 'circlet',
      mainStat: 'critDamage',
      mainValue: artifactMain[5].critDamage[20],
      substats: [{ stat: 'critRate', value: 0.035 }, { stat: 'elementalMastery', value: 42 }],
    },
  ];

  return {
    project,
    actorId,
    recordId,
    candidateSets,
    artifactMain,
    probability,
    substatTiers,
    currentPieces,
    emblem,
    shime,
    glad,
    crimson,
  };
}

describe('artifact farming projection & N-run ROI', () => {
  it('produces deterministic results for identical seeds and meets the 600x100 performance budget', async () => {
    const ctx = await setupContext();
    const channel: FarmingChannelConfig = {
      id: 'emblem-domain-sb',
      label: '绝缘本 + 还圣绝缘',
      domainSetId: ctx.emblem.id,
      companionSetId: ctx.shime.id,
      strongboxSetId: ctx.emblem.id,
      strategy: presetEnhanceStrategy('standard'),
    };
    const req: FarmingEvolutionRequest = {
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      channel,
      maxRuns: 100,
      trials: 600,
      seed: 20260418,
    };

    const resA = simulateFarmingEvolution(req);
    const resB = simulateFarmingEvolution(req);

    expect(resA.trials).toBe(600);
    expect(resA.baseDamage).toBeGreaterThan(0);
    expect(resA.points.length).toBeGreaterThanOrEqual(8);
    expect(resA.points[0].runs).toBe(0);
    expect(resA.points[resA.points.length - 1].runs).toBe(100);
    expect(resA.actorBreakdowns).toHaveLength(1);
    expect(resA.actorBreakdowns[0].contributionShare).toBe(1);
    console.log(`[farming 600x100 benchmark] resA=${resA.elapsedMs.toFixed(1)}ms resB=${resB.elapsedMs.toFixed(1)}ms`);
    expect(Math.min(resA.elapsedMs, resB.elapsedMs)).toBeLessThan(1500);

    // Exact deterministic equality excluding elapsedMs.
    expect(resA.baseDamage).toBe(resB.baseDamage);
    expect(resA.points).toEqual(resB.points);
    expect(resA.slotDiagnosis).toEqual(resB.slotDiagnosis);
    expect(resA.offPieceSlotRate).toEqual(resB.offPieceSlotRate);
    expect(resA.finalGainHistogram).toEqual(resB.finalGainHistogram);
  }, 30_000);

  it('guarantees monotonically non-decreasing expected damage across runs (0 <= 30 <= 90) and validates EXP & slot diagnosis bounds', async () => {
    const ctx = await setupContext();
    const channel: FarmingChannelConfig = {
      id: 'emblem-mono',
      label: '绝缘本',
      domainSetId: ctx.emblem.id,
      companionSetId: ctx.shime.id,
      elixirSchedule: {
        everyRuns: 45,
        slot: 'auto-weakest',
      },
      strategy: presetEnhanceStrategy('standard'),
    };

    const res = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      channel,
      maxRuns: 90,
      checkpoints: [0, 30, 60, 90],
      trials: 300,
      seed: 12345,
    });

    expect(res.points.map(p => p.runs)).toEqual([0, 30, 60, 90]);
    expect(res.points[0].damage.mean).toBeCloseTo(res.baseDamage, 6);
    expect(res.points[0].expectedGain).toBeCloseTo(0, 6);

    for (let i = 1; i < res.points.length; i++) {
      const prev = res.points[i - 1];
      const curr = res.points[i];
      expect(curr.damage.mean).toBeGreaterThanOrEqual(prev.damage.mean - 1e-9);
      expect(curr.expectedGain).toBeGreaterThanOrEqual(prev.expectedGain - 1e-9);
      expect(curr.cumulativeFodderExpGained).toBeGreaterThanOrEqual(prev.cumulativeFodderExpGained);
      expect(curr.cumulativeExpSpent).toBeGreaterThanOrEqual(prev.cumulativeExpSpent);
      expect(curr.cumulativeMoraSpent).toBeGreaterThanOrEqual(prev.cumulativeMoraSpent);
    }

    // After 90 runs + 2 elixir crafts, expected damage must strictly improve.
    expect(res.points[3].damage.mean).toBeGreaterThan(res.baseDamage);

    // Validate EXP ledger & bounded rates.
    for (const pt of res.points) {
      expect(Number.isFinite(pt.cumulativeFodderExpGained)).toBe(true);
      expect(Number.isFinite(pt.cumulativeExpSpent)).toBe(true);
      expect(Number.isFinite(pt.netExpBalance)).toBe(true);
      expect(pt.netExpBalance).toBeCloseTo(pt.cumulativeFodderExpGained - pt.cumulativeExpSpent, 6);
      expect(pt.zeroGainProbability).toBeGreaterThanOrEqual(0);
      expect(pt.zeroGainProbability).toBeLessThanOrEqual(1);
      for (const rate of Object.values(pt.slotReplaceRate)) {
        expect(rate).toBeGreaterThanOrEqual(0);
        expect(rate).toBeLessThanOrEqual(1);
      }
    }

    // Validate slot diagnosis.
    expect(res.slotDiagnosis.length).toBe(5);
    let shareSum = 0;
    let totalMarginal = 0;
    for (const diag of res.slotDiagnosis) {
      expect(diag.replaceProbabilityAtEnd).toBeGreaterThanOrEqual(0);
      expect(diag.replaceProbabilityAtEnd).toBeLessThanOrEqual(1);
      expect(diag.currentPercentile).toBeGreaterThanOrEqual(0);
      expect(diag.currentPercentile).toBeLessThanOrEqual(1);
      expect(diag.marginalSlotGain).toBeGreaterThanOrEqual(0);
      expect(diag.weaknessShare).toBeGreaterThanOrEqual(0);
      expect(diag.weaknessShare).toBeLessThanOrEqual(1);
      shareSum += diag.weaknessShare;
      totalMarginal += diag.marginalSlotGain;
    }
    expect(totalMarginal).toBeGreaterThan(0);
    expect(shareSum).toBeCloseTo(1, 6);

    const offSum = Object.values(res.offPieceSlotRate).reduce((acc, v) => acc + v, 0);
    expect(offSum).toBeGreaterThanOrEqual(0);
    expect(offSum).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('shows Strongbox yields >= expected damage vs no Strongbox on the same seed', async () => {
    const ctx = await setupContext();
    const baseReq: Omit<FarmingEvolutionRequest, 'channel'> = {
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      maxRuns: 100,
      checkpoints: [0, 50, 100],
      trials: 350,
      seed: 98765,
    };

    const noStrongbox = simulateFarmingEvolution({
      ...baseReq,
      channel: {
        id: 'no-sb',
        label: '仅刷绝缘本',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strategy: presetEnhanceStrategy('standard'),
      },
    });

    const withStrongbox = simulateFarmingEvolution({
      ...baseReq,
      channel: {
        id: 'with-sb',
        label: '绝缘本 + 还圣奥迹',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
    });

    const endNoSb = noStrongbox.points[noStrongbox.points.length - 1];
    const endWithSb = withStrongbox.points[withStrongbox.points.length - 1];
    expect(endWithSb.damage.mean).toBeGreaterThanOrEqual(endNoSb.damage.mean);
    // Feeding rejected 5* into strongbox consumes base fodder + extra leveling EXP, lowering net EXP balance.
    expect(endWithSb.netExpBalance).toBeLessThan(endNoSb.netExpBalance);
  });

  it('compares farming channels via compareFarmingRoi sorted by gainPer1000Resin descending', async () => {
    const ctx = await setupContext();
    const progressEvents: ProjectionProgress[] = [];

    const cmp = compareFarmingRoi({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      runs: 90,
      trials: 250,
      seed: 55555,
      onProgress: p => progressEvents.push(p),
      channels: [
        {
          id: 'off-domain-sb',
          label: '刷魔女 + 还圣绝缘',
          domainSetId: ctx.crimson.id,
          strongboxSetId: ctx.emblem.id,
          strategy: presetEnhanceStrategy('standard'),
        },
        {
          id: 'direct-domain-sb',
          label: '直刷绝缘 + 还圣绝缘',
          domainSetId: ctx.emblem.id,
          companionSetId: ctx.shime.id,
          strongboxSetId: ctx.emblem.id,
          strategy: presetEnhanceStrategy('standard'),
        },
      ],
    });

    expect(cmp.runs).toBe(90);
    expect(cmp.resin).toBe(90 * ctx.probability.domainDrop.resinPerRun);
    expect(cmp.entries.length).toBe(2);
    expect(cmp.entries[0].gainPer1000Resin).toBeGreaterThanOrEqual(cmp.entries[1].gainPer1000Resin);
    expect(cmp.entries[0].channelId).toBe('direct-domain-sb');
    expect(progressEvents.length).toBeGreaterThan(0);

    for (const entry of cmp.entries) {
      expect(Number.isFinite(entry.gainPer1000Resin)).toBe(true);
      expect(Number.isFinite(entry.gainRatioPer1000Resin)).toBe(true);
      expect(entry.probGainAtLeast2Pct).toBeGreaterThanOrEqual(0);
      expect(entry.probGainAtLeast2Pct).toBeLessThanOrEqual(1);
      expect(entry.probGainAtLeast5Pct).toBeGreaterThanOrEqual(0);
      expect(entry.probGainAtLeast5Pct).toBeLessThanOrEqual(entry.probGainAtLeast2Pct + 1e-12);
      expect(entry.zeroGainProbability).toBeGreaterThanOrEqual(0);
      expect(entry.zeroGainProbability).toBeLessThanOrEqual(1);
      expect(entry.gainHistogram.length).toBeGreaterThan(0);
      expect(entry.actorContributions).toHaveLength(1);
      expect(entry.actorContributions[0].contributionShare).toBe(1);
    }
  });

  it('supports scratch startMode, current-inventory startMode, set22 constraints, and statConstraints', async () => {
    const ctx = await setupContext();

    const scratchRes = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: [], setConstraint: { mode: 'set22', pairs: [[ctx.glad.id, ctx.shime.id]] } }],
      startMode: 'scratch',
      solver: 'monte-carlo',
      channel: {
        id: 'shime-scratch',
        label: '新号开荒追忆',
        domainSetId: ctx.shime.id,
        companionSetId: ctx.emblem.id,
        strongboxSetId: ctx.glad.id,
        strategy: presetEnhanceStrategy('relaxed'),
      },
      maxRuns: 60,
      checkpoints: [0, 30, 60],
      trials: 120,
      seed: 777,
    });

    expect(scratchRes.points[0].damage.mean).toBeCloseTo(scratchRes.baseDamage, 6);
    expect(scratchRes.points[2].damage.mean).toBeGreaterThan(scratchRes.points[0].damage.mean);

    const invRes = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{
        actorId: ctx.actorId,
        currentPieces: ctx.currentPieces,
        setConstraint: { mode: 'set4', setId: ctx.emblem.id },
        statConstraints: { minEnergyRecharge: 1.2 },
      }],
      startMode: 'current-inventory',
      solver: 'monte-carlo',
      initialInventory: [
        {
          id: 'inv-better-flower',
          setId: ctx.emblem.id,
          slot: 'flower',
          mainStat: 'hp',
          mainValue: ctx.artifactMain[5].hp[20],
          substats: [
            { stat: 'critRate', value: 0.14 },
            { stat: 'critDamage', value: 0.21 },
            { stat: 'energyRecharge', value: 0.11 },
          ],
        },
      ],
      channel: {
        id: 'emblem-er',
        label: '绝缘约束测试',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 40,
      checkpoints: [0, 40],
      trials: 100,
      seed: 888,
    });

    expect(invRes.points[0].damage.mean).toBeGreaterThan(invRes.baseDamage);
    expect(invRes.points[1].damage.mean).toBeGreaterThanOrEqual(invRes.points[0].damage.mean);
  });

  it('produces non-zero slotDiagnosis marginalSlotGain and weaknessShare summing to 1 when equipped set differs from setConstraint', async () => {
    const ctx = await setupContext();
    const diffSetPieces: FastArtifactPiece[] = ctx.currentPieces.map((piece, idx) => ({
      ...piece,
      setId: idx === 3 ? ctx.glad.id : ctx.crimson.id,
    }));

    const res = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: diffSetPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      channel: {
        id: 'emblem-switch',
        label: '魔女换绝缘4件套',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 100,
      checkpoints: [0, 100],
      trials: 200,
      seed: 4242,
    });

    const totalMarginal = res.slotDiagnosis.reduce((acc, d) => acc + d.marginalSlotGain, 0);
    const shareSum = res.slotDiagnosis.reduce((acc, d) => acc + d.weaknessShare, 0);
    expect(totalMarginal).toBeGreaterThan(0);
    expect(res.slotDiagnosis.some(d => d.marginalSlotGain > 0)).toBe(true);
    expect(shareSum).toBeCloseTo(1, 6);
  });
});

describe('FORM exact analytic farming solver', () => {
  it('defaults to analytic solver and produces 100% seed-independent results', async () => {
    const ctx = await setupContext();
    const channel: FarmingChannelConfig = {
      id: 'emblem-analytic',
      label: '绝缘本 + 还圣绝缘',
      domainSetId: ctx.emblem.id,
      companionSetId: ctx.shime.id,
      strongboxSetId: ctx.emblem.id,
      elixirSchedule: { everyRuns: 90, slot: 'auto-weakest' },
      strategy: presetEnhanceStrategy('standard'),
    };
    const baseReq: FarmingEvolutionRequest = {
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      channel,
      maxRuns: 180,
      checkpoints: [0, 30, 60, 90, 180],
    };

    const resA = simulateFarmingEvolution({ ...baseReq, seed: 1 });
    const resB = simulateFarmingEvolution({ ...baseReq, seed: 999 });

    expect(resA.solverUsed).toBe('analytic');
    expect(resB.solverUsed).toBe('analytic');
    expect(resA.elapsedMs).toBeLessThan(200);
    expect(resA.baseDamage).toBe(resB.baseDamage);
    expect(resA.points).toEqual(resB.points);
    expect(resA.slotDiagnosis).toEqual(resB.slotDiagnosis);
    expect(resA.offPieceSlotRate).toEqual(resB.offPieceSlotRate);
    expect(resA.finalGainHistogram).toEqual(resB.finalGainHistogram);
    expect(resA.actorBreakdowns).toHaveLength(1);
    expect(resA.actorBreakdowns[0].contributionShare).toBe(1);
  });

  it('guarantees strict monotonicity (0 <= 30 <= 60 <= 90 <= 180), valid probabilities, and weaknessShare summing to 1', async () => {
    const ctx = await setupContext();
    const res = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'analytic',
      channel: {
        id: 'emblem-mono-analytic',
        label: '绝缘本',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        elixirSchedule: { everyRuns: 45, slot: 'auto-weakest' },
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 180,
      checkpoints: [0, 30, 60, 90, 180],
    });

    expect(res.points.map(p => p.runs)).toEqual([0, 30, 60, 90, 180]);
    expect(res.points[0].damage.mean).toBeCloseTo(res.baseDamage, 6);
    expect(res.points[0].expectedGain).toBeCloseTo(0, 6);

    for (let i = 1; i < res.points.length; i++) {
      const prev = res.points[i - 1];
      const curr = res.points[i];
      expect(curr.damage.mean).toBeGreaterThanOrEqual(prev.damage.mean);
      expect(curr.damage.p50).toBeGreaterThanOrEqual(prev.damage.p50);
      expect(curr.expectedGain).toBeGreaterThanOrEqual(prev.expectedGain);
      expect(curr.zeroGainProbability).toBeLessThanOrEqual(prev.zeroGainProbability + 1e-12);
    }

    for (const pt of res.points) {
      expect(pt.zeroGainProbability).toBeGreaterThanOrEqual(0);
      expect(pt.zeroGainProbability).toBeLessThanOrEqual(1);
    }

    const shareSum = res.slotDiagnosis.reduce((acc, d) => acc + d.weaknessShare, 0);
    expect(shareSum).toBeCloseTo(1, 6);
    const offSum = Object.values(res.offPieceSlotRate).reduce((acc, v) => acc + v, 0);
    expect(offSum).toBeCloseTo(1, 6);
  });

  it('shows Strongbox strictly increases expected gain and lowers net EXP balance', async () => {
    const ctx = await setupContext();
    const baseReq: Omit<FarmingEvolutionRequest, 'channel'> = {
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'analytic',
      maxRuns: 100,
      checkpoints: [0, 100],
    };

    const noSb = simulateFarmingEvolution({
      ...baseReq,
      channel: {
        id: 'no-sb',
        label: '仅刷绝缘本',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strategy: presetEnhanceStrategy('standard'),
      },
    });
    const withSb = simulateFarmingEvolution({
      ...baseReq,
      channel: {
        id: 'with-sb',
        label: '绝缘本 + 还圣',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
    });

    const endNoSb = noSb.points[noSb.points.length - 1];
    const endWithSb = withSb.points[withSb.points.length - 1];
    expect(endWithSb.expectedGain).toBeGreaterThan(endNoSb.expectedGain);
    expect(endWithSb.netExpBalance).toBeLessThan(endNoSb.netExpBalance);
  });

  it('runs compareFarmingRoi in analytic mode (< 200ms), matches MC ranking, and matches MC gain ballpark', async () => {
    const ctx = await setupContext();
    const channels: FarmingChannelConfig[] = [
      {
        id: 'off-domain-sb',
        label: '刷魔女 + 还圣绝缘',
        domainSetId: ctx.crimson.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      {
        id: 'direct-domain-sb',
        label: '直刷绝缘 + 还圣绝缘',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
    ];

    const cmpAnalytic = compareFarmingRoi({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      runs: 90,
      channels,
    });

    const cmpMc = compareFarmingRoi({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: ctx.currentPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'monte-carlo',
      runs: 90,
      trials: 400,
      seed: 55555,
      channels,
    });

    expect(cmpAnalytic.solverUsed).toBe('analytic');
    expect(cmpMc.solverUsed).toBe('monte-carlo');
    expect(cmpAnalytic.elapsedMs).toBeLessThan(200);
    expect(cmpAnalytic.entries.map(e => e.channelId)).toEqual(cmpMc.entries.map(e => e.channelId));
    expect(cmpAnalytic.entries[0].channelId).toBe('direct-domain-sb');

    // Ballpark agreement between FORM analytic and Monte Carlo expected gain ratio.
    const ratioAnalytic = cmpAnalytic.entries[0].expectedGainRatio;
    const ratioMc = cmpMc.entries[0].expectedGainRatio;
    expect(ratioAnalytic).toBeGreaterThan(0);
    expect(Math.abs(ratioAnalytic - ratioMc)).toBeLessThan(Math.max(0.08, ratioMc * 0.6));
  });

  it('supports scratch, current-inventory, set22, and set switching in analytic mode', async () => {
    const ctx = await setupContext();
    const scratchRes = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: [], setConstraint: { mode: 'set22', pairs: [[ctx.glad.id, ctx.shime.id]] } }],
      startMode: 'scratch',
      solver: 'analytic',
      channel: {
        id: 'shime-scratch',
        label: '新号开荒追忆',
        domainSetId: ctx.shime.id,
        companionSetId: ctx.emblem.id,
        strongboxSetId: ctx.glad.id,
        strategy: presetEnhanceStrategy('relaxed'),
      },
      maxRuns: 60,
      checkpoints: [0, 30, 60],
    });
    expect(scratchRes.points[0].damage.mean).toBeCloseTo(scratchRes.baseDamage, 6);
    expect(scratchRes.points[2].damage.mean).toBeGreaterThan(scratchRes.points[0].damage.mean);

    const diffSetPieces: FastArtifactPiece[] = ctx.currentPieces.map((piece, idx) => ({
      ...piece,
      setId: idx === 3 ? ctx.glad.id : ctx.crimson.id,
    }));
    const switchRes = simulateFarmingEvolution({
      project: ctx.project,
      recordIds: [ctx.recordId],
      candidateSets: ctx.candidateSets,
      artifactMain: ctx.artifactMain,
      probability: ctx.probability,
      substatTiers: ctx.substatTiers,
      actors: [{ actorId: ctx.actorId, currentPieces: diffSetPieces, setConstraint: { mode: 'set4', setId: ctx.emblem.id } }],
      startMode: 'current-build',
      solver: 'analytic',
      channel: {
        id: 'emblem-switch',
        label: '魔女换绝缘4件套',
        domainSetId: ctx.emblem.id,
        companionSetId: ctx.shime.id,
        strongboxSetId: ctx.emblem.id,
        strategy: presetEnhanceStrategy('standard'),
      },
      maxRuns: 100,
      checkpoints: [0, 100],
    });
    expect(switchRes.points[0].expectedGain).toBeCloseTo(0, 6);
    expect(switchRes.points[1].expectedGain).toBeGreaterThan(0);
    expect(switchRes.slotDiagnosis.reduce((a, d) => a + d.weaknessShare, 0)).toBeCloseTo(1, 6);
  });
});
