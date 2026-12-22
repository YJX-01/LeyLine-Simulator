import { beforeAll, describe, expect, it } from 'vitest';
import loaders from 'virtual:leyline-catalog/loaders';
import {
  APP_VERSION,
  artifactItemSchema,
  substatStatKeys,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type Build,
  type CharacterDefinition,
  type FiveStarSubstatTierTable,
  type Project,
  type SubstatStatKey,
  type WeaponDefinition,
} from '@leyline/schema';
import { generateArtifacts } from '../../../../src/engine/src/analysis/projection/generator';
import {
  addActorFromBuild,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import artifactMainJson from '../../../../src/game-data/data/tables/artifact-main.json' with { type: 'json' };
import artifactProbabilityJson from '../../../../src/game-data/data/tables/artifact-probability.json' with { type: 'json' };
import artifactRollsJson from '../../../../src/game-data/data/tables/artifact-rolls.json' with { type: 'json' };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

async function loadEntity<T>(kind: 'characters' | 'weapons' | 'sets', id: string): Promise<T> {
  return clone((await loaders[kind][id]()).default) as T;
}

function buildFiveStarSubstatTiers(): FiveStarSubstatTierTable {
  const buckets = Object.fromEntries(substatStatKeys.map(stat => [stat, [] as number[]])) as Record<SubstatStatKey, number[]>;
  for (const entry of Object.values(artifactRollsJson.affixes)) {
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

async function makeBuild(
  characterId: string,
  weaponId: string,
  sets: ArtifactSetDefinition[] = [],
): Promise<Build> {
  const [character, weapon] = await Promise.all([
    loadEntity<CharacterDefinition>('characters', characterId),
    loadEntity<WeaponDefinition>('weapons', weaponId),
  ]);
  return {
    kind: 'calculation-build',
    sources: [{ id: 'content.artifact-main', kind: 'definition' }],
    artifactMainSourceRefs: ['content.artifact-main'],
    dataVersion: APP_VERSION,
    character,
    weapon,
    artifactMain: clone(artifactMainJson) as ArtifactMainTable,
    sets,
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

function assertValidGeneratedPiece(
  item: ArtifactItem,
  substatTiers: FiveStarSubstatTierTable,
  expectedRollSum?: number,
): void {
  const parsed = artifactItemSchema.parse(item);
  expect(parsed.rarity).toBe(5);
  expect(parsed.level).toBe(20);
  expect(parsed.substats).toHaveLength(4);

  const seenStats = new Set<string>();
  let rollSum = 0;
  for (const sub of parsed.substats) {
    expect(sub.stat).not.toBe(parsed.mainStat);
    expect(seenStats.has(sub.stat)).toBe(false);
    seenStats.add(sub.stat);
    expect(sub.rolls).toBeDefined();
    expect(sub.tiers).toBeDefined();
    const tierSum = sub.tiers![0] + sub.tiers![1] + sub.tiers![2] + sub.tiers![3];
    expect(tierSum).toBe(sub.rolls);
    rollSum += sub.rolls!;

    const tuple = substatTiers[sub.stat as SubstatStatKey];
    const expectedVal =
      sub.tiers![0] * tuple[0]
      + sub.tiers![1] * tuple[1]
      + sub.tiers![2] * tuple[2]
      + sub.tiers![3] * tuple[3];
    expect(Math.abs(sub.value - expectedVal)).toBeLessThan(1e-9);
  }

  if (expectedRollSum !== undefined) {
    expect(rollSum).toBe(expectedRollSum);
  }
}

async function createTestFixture(): Promise<{
  project: Project;
  actorId: string;
  recordId: string;
  glad: ArtifactSetDefinition;
  shime: ArtifactSetDefinition;
  emblem: ArtifactSetDefinition;
  noblesse: ArtifactSetDefinition;
  candidateSets: ArtifactSetDefinition[];
  artifactMain: ArtifactMainTable;
  probability: ArtifactProbabilityTable;
  substatTiers: FiveStarSubstatTierTable;
}> {
  const [glad, shime, emblem, noblesse] = await Promise.all([
    loadEntity<ArtifactSetDefinition>('sets', 'gladiatorsfinale'),
    loadEntity<ArtifactSetDefinition>('sets', 'shimenawasreminiscence'),
    loadEntity<ArtifactSetDefinition>('sets', 'emblemofseveredfate'),
    loadEntity<ArtifactSetDefinition>('sets', 'noblesseoblige'),
  ]);
  const artifactMain = clone(artifactMainJson) as ArtifactMainTable;
  const probability = clone(artifactProbabilityJson) as ArtifactProbabilityTable;
  const substatTiers = buildFiveStarSubstatTiers();
  const kaeya = await makeBuild('kaeya', 'harbingerofdawn', [emblem, glad]);

  const project = createEmptyProject();
  project.enemy = defaultEnemy();
  const actorId = addActorFromBuild(project, kaeya);
  const recordId = addSkillHit(project, actorId, 'kaeya.burst', 0, 1000, {
    crit: 'expected',
    reaction: 'none',
  });

  return {
    project,
    actorId,
    recordId,
    glad,
    shime,
    emblem,
    noblesse,
    candidateSets: [emblem, glad, shime, noblesse],
    artifactMain,
    probability,
    substatTiers,
  };
}

describe('generateArtifacts', () => {
  let fx: Awaited<ReturnType<typeof createTestFixture>>;

  beforeAll(async () => {
    fx = await createTestFixture();
  });

  it('budget-optimal generates legal 5pc sets, respects roll budgets, and higher budget yields higher damage', () => {
    const res18 = generateArtifacts({
      mode: 'budget-optimal',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      totalEffectiveRolls: 18,
      initialLines: 4,
      rollTierPolicy: 'average',
    });

    const res30 = generateArtifacts({
      mode: 'budget-optimal',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      totalEffectiveRolls: 30,
      initialLines: 4,
      rollTierPolicy: 'average',
    });

    expect(res18.pieces).toHaveLength(5);
    expect(res30.pieces).toHaveLength(5);
    expect(res18.totalEffectiveRolls).toBe(18);
    expect(res30.totalEffectiveRolls).toBe(30);
    expect(res18.generatedDamage).not.toBeNull();
    expect(res30.generatedDamage).not.toBeNull();
    expect(res30.generatedDamage!).toBeGreaterThan(res18.generatedDamage!);
    expect(res18.constraintsSatisfied).toBe(true);
    expect(res30.constraintsSatisfied).toBe(true);

    for (const out of res30.pieces) {
      assertValidGeneratedPiece(out.item, fx.substatTiers, 9);
    }
  });

  it('budget-optimal supports 3-line initial starts and minEnergyRecharge constraints', () => {
    // 3-line initial start -> exact 8 rolls per piece
    const res3Line = generateArtifacts({
      mode: 'budget-optimal',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set22', pairs: [[fx.glad.id, fx.shime.id]] },
      totalEffectiveRolls: 24,
      initialLines: 3,
      rollTierPolicy: 'high',
    });

    expect(res3Line.pieces).toHaveLength(5);
    expect(res3Line.totalEffectiveRolls).toBe(24);
    for (const out of res3Line.pieces) {
      assertValidGeneratedPiece(out.item, fx.substatTiers, 8);
    }

    // minEnergyRecharge constraint enforcement
    const resEr = generateArtifacts({
      mode: 'budget-optimal',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      statConstraints: { minEnergyRecharge: 1.85 },
      totalEffectiveRolls: 24,
      initialLines: 4,
      rollTierPolicy: 'average',
    });

    expect(resEr.constraintsSatisfied).toBe(true);
    expect(resEr.panel).not.toBeNull();
    expect(resEr.panel!.energyRecharge).toBeGreaterThanOrEqual(1.85 - 1e-9);
    for (const out of resEr.pieces) {
      assertValidGeneratedPiece(out.item, fx.substatTiers, 9);
    }
  });

  it('farming-quantile is deterministic by seed, monotonic across P25 <= P50 <= P90, and emits valid ArtifactItems', () => {
    const baseReq = {
      mode: 'farming-quantile' as const,
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4' as const, setId: fx.emblem.id },
      targetRuns: 90,
      seed: 123456,
    };

    const p25 = generateArtifacts({ ...baseReq, targetQuantile: 0.25 });
    const p50a = generateArtifacts({ ...baseReq, targetQuantile: 0.5 });
    const p50b = generateArtifacts({ ...baseReq, targetQuantile: 0.5 });
    const p90 = generateArtifacts({ ...baseReq, targetQuantile: 0.9 });

    expect(p50a.generatedDamage).toBe(p50b.generatedDamage);
    expect(p50a.pieces.map(p => p.item)).toEqual(p50b.pieces.map(p => p.item));

    expect(p25.generatedDamage).not.toBeNull();
    expect(p50a.generatedDamage).not.toBeNull();
    expect(p90.generatedDamage).not.toBeNull();
    expect(p90.generatedDamage!).toBeGreaterThanOrEqual(p50a.generatedDamage!);
    expect(p50a.generatedDamage!).toBeGreaterThanOrEqual(p25.generatedDamage!);

    for (const res of [p25, p50a, p90]) {
      expect(res.pieces).toHaveLength(5);
      for (const out of res.pieces) {
        assertValidGeneratedPiece(out.item, fx.substatTiers);
      }
    }
  });

  it('random-sample produces valid domain/strongbox 5pc sets and honors elixir mainStat, substats, and G=2 guarantee', () => {
    const domain5pc = generateArtifacts({
      mode: 'random-sample',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      sampleSource: 'domain',
      sampleSlot: 'all',
      seed: 42,
    });

    expect(domain5pc.pieces).toHaveLength(5);
    expect(domain5pc.generatedDamage).not.toBeNull();
    expect(domain5pc.panel).not.toBeNull();
    for (const out of domain5pc.pieces) {
      assertValidGeneratedPiece(out.item, fx.substatTiers);
    }

    const strongboxSands = generateArtifacts({
      mode: 'random-sample',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      sampleSource: 'strongbox',
      sampleSlot: 'sands',
      sampleCount: 4,
      seed: 99,
    });

    expect(strongboxSands.pieces).toHaveLength(4);
    expect(strongboxSands.generatedDamage).toBeNull();
    expect(strongboxSands.panel).toBeNull();
    for (const out of strongboxSands.pieces) {
      expect(out.item.slot).toBe('sands');
      assertValidGeneratedPiece(out.item, fx.substatTiers);
    }

    const elixirGoblets = generateArtifacts({
      mode: 'random-sample',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      sampleSource: 'elixir',
      sampleSlot: 'goblet',
      sampleCount: 12,
      mainStats: { goblet: 'cryoBonus' },
      elixirSubstats: ['critRate', 'critDamage'],
      seed: 777,
    });

    expect(elixirGoblets.pieces).toHaveLength(12);
    expect(elixirGoblets.generatedDamage).toBeNull();
    for (const out of elixirGoblets.pieces) {
      assertValidGeneratedPiece(out.item, fx.substatTiers);
      expect(out.item.slot).toBe('goblet');
      expect(out.item.mainStat).toBe('cryoBonus');

      const crSub = out.item.substats.find(s => s.stat === 'critRate');
      const cdSub = out.item.substats.find(s => s.stat === 'critDamage');
      expect(crSub).toBeDefined();
      expect(cdSub).toBeDefined();
      expect((crSub!.rolls! - 1) + (cdSub!.rolls! - 1)).toBeGreaterThanOrEqual(2);
    }
  });

  it('farming-quantile strictly enforces set4 and set22 constraints even at low targetRuns (10 runs)', () => {
    for (const seed of [1, 7, 42, 101, 2026]) {
      const resSet4 = generateArtifacts({
        mode: 'farming-quantile',
        project: fx.project,
        actorId: fx.actorId,
        recordIds: [fx.recordId],
        candidateSets: fx.candidateSets,
        artifactMain: fx.artifactMain,
        probability: fx.probability,
        substatTiers: fx.substatTiers,
        setConstraint: { mode: 'set4', setId: fx.emblem.id },
        targetRuns: 10,
        targetQuantile: 0.5,
        seed,
      });

      expect(resSet4.pieces).toHaveLength(5);
      const emblemCount = resSet4.pieces.filter(p => p.item.setId === fx.emblem.id).length;
      expect(emblemCount).toBeGreaterThanOrEqual(4);

      const resSet22 = generateArtifacts({
        mode: 'farming-quantile',
        project: fx.project,
        actorId: fx.actorId,
        recordIds: [fx.recordId],
        candidateSets: fx.candidateSets,
        artifactMain: fx.artifactMain,
        probability: fx.probability,
        substatTiers: fx.substatTiers,
        setConstraint: { mode: 'set22', pairs: [[fx.glad.id, fx.shime.id]] },
        targetRuns: 10,
        targetQuantile: 0.5,
        seed,
      });

      expect(resSet22.pieces).toHaveLength(5);
      const gladCount = resSet22.pieces.filter(p => p.item.setId === fx.glad.id).length;
      const shimeCount = resSet22.pieces.filter(p => p.item.setId === fx.shime.id).length;
      expect(gladCount).toBeGreaterThanOrEqual(2);
      expect(shimeCount).toBeGreaterThanOrEqual(2);
    }
  });

  it('excludes trivial flat substats from effectiveRolls unless required by statConstraints', () => {
    const sampleDefault = generateArtifacts({
      mode: 'random-sample',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      sampleSource: 'domain',
      sampleSlot: 'sands',
      sampleCount: 15,
      seed: 31415,
    });

    const sampleWithMinDef = generateArtifacts({
      mode: 'random-sample',
      project: fx.project,
      actorId: fx.actorId,
      recordIds: [fx.recordId],
      candidateSets: fx.candidateSets,
      artifactMain: fx.artifactMain,
      probability: fx.probability,
      substatTiers: fx.substatTiers,
      setConstraint: { mode: 'set4', setId: fx.emblem.id },
      statConstraints: { minDefense: 1000 },
      sampleSource: 'domain',
      sampleSlot: 'sands',
      sampleCount: 15,
      seed: 31415,
    });

    // Trivial flat defense is excluded from effectiveRolls by default, but included when minDefense is constrained.
    const defaultTotal = sampleDefault.totalEffectiveRolls;
    const minDefTotal = sampleWithMinDef.totalEffectiveRolls;
    const hasDefPiece = sampleDefault.pieces.some(p => p.item.substats.some(s => s.stat === 'defense' || s.stat === 'defensePercent'));
    expect(hasDefPiece).toBe(true);
    expect(defaultTotal).toBeLessThan(minDefTotal);
  });
});
