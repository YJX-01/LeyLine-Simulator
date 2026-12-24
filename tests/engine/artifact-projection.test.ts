import { beforeAll, describe, expect, it } from 'vitest';
import {
  getArtifactMain,
  getArtifactProbabilityTable,
  getArtifactRollTable,
  getArtifactSet,
  getFiveStarSubstatTiers,
} from '@leyline/game-data';
import {
  artifactItemSchema,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactProbabilityTable,
  type ArtifactSetDefinition,
  type Build,
  type FiveStarSubstatTierTable,
  type Project,
} from '@leyline/schema';
import {
  analyzeDustReroll,
  analyzeSanctifyingElixir,
  computeInitialFourLinePosterior,
  convertArtifactToProjectionInput,
  createArtifactRollAnalyzer,
  createFiveStarRollAnalyzer,
  generateArtifacts,
  maxSingleSubstatRolls,
  presetEnhanceStrategy,
  rankDustInventory,
  runProjectionWorkflow,
  simulateFarmingEvolution,
  type FastArtifactPiece,
  type ProjectionArtifactInput,
} from '@leyline/engine';
import {
  computeSequentialGuaranteeDistribution,
  resolveConditionalBaseRollDistribution,
} from '../../src/engine/src/analysis/projection/probability';
import { loadTestBuild } from '../helpers/test-fixtures';
import { addTimelineAction, addTimelineActor, addTimelineHit, createTimelineProject } from '../helpers/timeline-fixtures';

function factorial(n: number): number {
  let acc = 1;
  for (let i = 2; i <= n; i++) acc *= i;
  return acc;
}

function makePiece(overrides: Partial<ArtifactItem> = {}): ArtifactItem {
  return {
    id: 'test-piece',
    setId: 'gladiatorsfinale',
    slot: 'flower',
    rarity: 5,
    level: 20,
    mainStat: 'hp',
    substats: [
      { stat: 'critRate', value: 0.062 },
      { stat: 'critDamage', value: 0.187 },
      { stat: 'attackPercent', value: 0.111 },
      { stat: 'elementalMastery', value: 23 },
    ],
    ...overrides,
  };
}

describe('artifact projection: roll distributions, farming expectation, reroll, elixir, and generator', () => {
  let mainTable: ArtifactMainTable;
  let probability: ArtifactProbabilityTable;
  let substatTiers: FiveStarSubstatTierTable;
  let glad: ArtifactSetDefinition;
  let shime: ArtifactSetDefinition;
  let emblem: ArtifactSetDefinition;
  let jeanBuild: Build;
  let bennettBuild: Build;
  let kaeyaBuild: Build;
  let project: Project;
  let actorId: string;
  let recordId: string;
  let currentPieces: FastArtifactPiece[];

  beforeAll(async () => {
    [glad, shime, emblem, mainTable, jeanBuild, bennettBuild, kaeyaBuild] = await Promise.all([
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactMain(),
      loadTestBuild('jean', 'primordialjadecutter'),
      loadTestBuild('bennett', 'aquilafavonia'),
      loadTestBuild('kaeya', 'harbingerofdawn'),
    ]);
    probability = getArtifactProbabilityTable();
    substatTiers = getFiveStarSubstatTiers();

    project = createTimelineProject('proj-jean');
    actorId = addTimelineActor(project, jeanBuild, 'jean');
    recordId = addTimelineHit(project, actorId, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
    const m = mainTable[5];
    currentPieces = [
      {
        id: 'eq-flower',
        setId: glad.id,
        slot: 'flower',
        mainStat: 'hp',
        mainValue: m.hp[20],
        substats: [
          { stat: 'critRate', value: 0.066 },
          { stat: 'critDamage', value: 0.14 },
          { stat: 'attackPercent', value: 0.099 },
          { stat: 'defense', value: 39 },
        ],
      },
      {
        id: 'eq-plume',
        setId: glad.id,
        slot: 'plume',
        mainStat: 'attack',
        mainValue: m.attack[20],
        substats: [
          { stat: 'critRate', value: 0.105 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'attackPercent', value: 0.053 },
          { stat: 'hp', value: 299 },
        ],
      },
      {
        id: 'eq-sands',
        setId: glad.id,
        slot: 'sands',
        mainStat: 'attackPercent',
        mainValue: m.attackPercent[20],
        substats: [
          { stat: 'critRate', value: 0.101 },
          { stat: 'critDamage', value: 0.194 },
          { stat: 'energyRecharge', value: 0.11 },
          { stat: 'defense', value: 21 },
        ],
      },
      {
        id: 'eq-goblet',
        setId: shime.id,
        slot: 'goblet',
        mainStat: 'anemoBonus',
        mainValue: m.anemoBonus[20],
        substats: [
          { stat: 'critRate', value: 0.07 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'attackPercent', value: 0.099 },
          { stat: 'hpPercent', value: 0.053 },
        ],
      },
      {
        id: 'eq-circlet',
        setId: glad.id,
        slot: 'circlet',
        mainStat: 'critRate',
        mainValue: m.critRate[20],
        substats: [
          { stat: 'critDamage', value: 0.21 },
          { stat: 'attackPercent', value: 0.099 },
          { stat: 'energyRecharge', value: 0.058 },
          { stat: 'defensePercent', value: 0.073 },
        ],
      },
    ];
  });

  it('reconstructs exact 4-tier substat distributions, rejects invalid affix IDs, and enumerates legal values', () => {
    const rollAnalyzer = createArtifactRollAnalyzer(getArtifactRollTable());
    const piece = makePiece({
      substats: [
        { stat: 'defense', value: 37 },
        { stat: 'attackPercent', value: 0.111 },
        { stat: 'critDamage', value: 0.187 },
        { stat: 'elementalMastery', value: 19 },
      ],
    });
    rollAnalyzer.recordedRolls(piece, [501082, 501063, 501221, 501242, 501222, 501082, 501223, 501064]);
    expect(piece.substats[0]).toEqual({ stat: 'defense', value: 37.04, rolls: 2, tiers: [0, 2, 0, 0] });
    expect(rollAnalyzer.exactRollValue('critDamage', 5, [1, 1, 1, 0])).toBeCloseTo(0.1865, 12);

    const untouched = makePiece();
    const before = structuredClone(untouched);
    rollAnalyzer.recordedRolls(untouched, [999999]);
    expect(untouched).toEqual(before);

    const dist = rollAnalyzer.reconstructSubstatDistribution('critRate', 0.062, 5, [2])!;
    expect(dist.candidates.reduce((s, c) => s + c.probability, 0)).toBeCloseTo(1, 12);
    expect(dist.candidates.find(c => c.tiers.join(',') === '1,0,1,0')!.probability).toBeCloseTo(2 / 3, 12);

    const fullDists = rollAnalyzer.reconstructArtifactDistributions(makePiece());
    expect(fullDists.map(d => d?.rolls)).toEqual([[2], [3], [2], [1]]);
    expect(rollAnalyzer.reconstructSubstatDistribution('critRate', 0.08, 5, [1])).toBeUndefined();
    expect(rollAnalyzer.legalSubstatDisplayValues('critRate', 5, 1)).toEqual([0.027, 0.031, 0.035, 0.039]);
  });

  it('validates sequential guarantee multinomial math and conditional base-roll weights', () => {
    for (const rolls of [4, 5]) {
      for (const guarantee of [0, 2, 3, 4]) {
        const outcomes = computeSequentialGuaranteeDistribution(rolls, guarantee, 2);
        expect(outcomes.reduce((acc, item) => acc + item.probability, 0)).toBeCloseTo(1, 12);
        expect(outcomes.every(o => o.counts[0] + o.counts[1] >= Math.min(rolls, guarantee))).toBe(true);
      }
    }
    const g0 = computeSequentialGuaranteeDistribution(4, 0, 2);
    expect(g0).toHaveLength(35);
    for (const outcome of g0) {
      const [c0, c1, c2, c3] = outcome.counts;
      expect(outcome.probability).toBeCloseTo((factorial(4) / (factorial(c0) * factorial(c1) * factorial(c2) * factorial(c3))) * 0.25 ** 4, 12);
    }

    const cr = substatTiers.critRate;
    const multi = resolveConditionalBaseRollDistribution({ stat: 'critRate', observedValue: cr[0] + 2 * cr[2] + cr[3], rolls: 4, tiers: [1, 0, 2, 1] }, substatTiers);
    expect(multi.map(item => item.probability)).toEqual([0.25, 0.5, 0.25]);
  });

  it('orders Dust reroll tiers G4 > G3 > G2, enforces keep-or-replace, and ranks bricked inventory #1', () => {
    const cr = substatTiers.critRate;
    const cd = substatTiers.critDamage;
    const ap = substatTiers.attackPercent;
    const df = substatTiers.defense;
    const bricked: ProjectionArtifactInput = {
      id: 'eq-flower',
      setId: glad.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: mainTable[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: cr[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'critDamage', observedValue: cd[2], rolls: 1, tiers: [0, 0, 1, 0] },
        { stat: 'attackPercent', observedValue: ap[1], rolls: 1, tiers: [0, 1, 0, 0] },
        { stat: 'defense', observedValue: 2 * df[1] + 4 * df[2], rolls: 6, tiers: [0, 2, 4, 0] },
      ],
    };
    const run = (guaranteeTier: 2 | 3 | 4) => analyzeDustReroll({
      project,
      actorId,
      recordId,
      candidateSets: [glad, shime],
      artifactMain: mainTable,
      probability,
      substatTiers,
      currentPieces,
      targetPiece: bricked,
      guaranteeTier,
      initialLinesOverride: 4,
    });
    const g2 = run(2);
    const g3 = run(3);
    const g4 = run(4);
    expect(g2.allOptions).toHaveLength(6);
    expect(g4.bestOption.expectedGain).toBeGreaterThan(g3.bestOption.expectedGain);
    expect(g3.bestOption.expectedGain).toBeGreaterThan(g2.bestOption.expectedGain);

    const trash: ProjectionArtifactInput = {
      id: 'inv-trash',
      setId: glad.id,
      slot: 'flower',
      level: 20,
      mainStat: 'hp',
      mainValue: mainTable[5].hp[20],
      substats: [
        { stat: 'critRate', observedValue: cr[0], rolls: 1, tiers: [1, 0, 0, 0] },
        { stat: 'hp', observedValue: 600, rolls: 2, tiers: [0, 2, 0, 0] },
        { stat: 'defense', observedValue: 50, rolls: 3, tiers: [3, 0, 0, 0] },
        { stat: 'defensePercent', observedValue: 0.124, rolls: 2, tiers: [0, 2, 0, 0] },
      ],
    };
    const ranked = rankDustInventory({
      project,
      recordIds: [recordId],
      candidateSets: [glad, shime],
      artifactMain: mainTable,
      probability,
      substatTiers,
      actors: [{
        actorId,
        currentPieces,
        setConstraint: { mode: 'set4', setId: glad.id },
        dustCandidates: [trash, { ...bricked, id: 'inv-bricked' }],
      }],
      guaranteeTier: 2,
    });
    expect(ranked.entries[0].pieceId).toBe('inv-bricked');

    const elixir = analyzeSanctifyingElixir({
      project,
      recordIds: [recordId],
      candidateSets: [glad, shime],
      artifactMain: mainTable,
      probability,
      substatTiers,
      actors: [{
        actorId,
        currentPieces,
        setConstraint: { mode: 'set4', setId: glad.id },
        targetSetId: glad.id,
        mainStatsBySlot: { flower: ['hp'] },
        selectedSubstats: ['critRate', 'critDamage'],
      }],
      slots: ['flower'],
      samples: 64,
      seed: 20260418,
    });
    expect(elixir.entries.length).toBeGreaterThan(0);
    expect(elixir.entries[0].expectedGain).toBeGreaterThanOrEqual(0);
  });

  it('produces deterministic farming evolution on small fixed-seed sample and validates generated 3/4-line pieces', () => {
    const teamProj = createTimelineProject('proj-team');
    const jid = addTimelineActor(teamProj, jeanBuild, 'jean');
    const bid = addTimelineActor(teamProj, bennettBuild, 'bennett');
    addTimelineAction(teamProj, bid, 'bennett.burst', 0);
    const jHit = addTimelineHit(teamProj, jid, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
    const bHit = addTimelineHit(teamProj, bid, 'bennett.skill.param1', 1500, { crit: 'expected', reaction: 'none' });
    const req = {
      project: teamProj,
      recordIds: [jHit, bHit],
      candidateSets: [glad, shime, emblem],
      artifactMain: mainTable,
      probability,
      substatTiers,
      actors: [
        { actorId: jid, currentPieces, setConstraint: { mode: 'set4' as const, setId: glad.id } },
        { actorId: bid, currentPieces: currentPieces.map(p => ({ ...p, id: `b-${p.id}`, setId: emblem.id })), setConstraint: { mode: 'set4' as const, setId: emblem.id } },
      ],
      startMode: 'current-build' as const,
      solver: 'monte-carlo' as const,
      channel: { id: 'emblem-sb', label: '绝缘本', domainSetId: emblem.id, companionSetId: shime.id, strongboxSetId: glad.id, strategy: presetEnhanceStrategy('standard') },
      maxRuns: 20,
      checkpoints: [0, 10, 20],
      trials: 24,
      seed: 20260418,
    };
    const r1 = simulateFarmingEvolution(req);
    const r2 = simulateFarmingEvolution(req);
    expect(r1.points.map(p => p.runs)).toEqual([0, 10, 20]);
    expect(r1.points).toEqual(r2.points);
    expect(r1.points[2].damage.mean).toBeGreaterThanOrEqual(r1.points[0].damage.mean - 1e-9);

    const genProj = createTimelineProject('gen-kaeya');
    const kid = addTimelineActor(genProj, kaeyaBuild, 'kaeya');
    const kRec = addTimelineHit(genProj, kid, 'kaeya.burst.param1', 1000, { crit: 'expected', reaction: 'none' });
    const gen18 = generateArtifacts({
      mode: 'budget-optimal',
      project: genProj,
      actorId: kid,
      recordIds: [kRec],
      candidateSets: [emblem, glad, shime],
      artifactMain: mainTable,
      probability,
      substatTiers,
      setConstraint: { mode: 'set4', setId: emblem.id },
      totalEffectiveRolls: 18,
      initialLines: 4,
      rollTierPolicy: 'average',
    });
    const gen30 = generateArtifacts({
      mode: 'budget-optimal',
      project: genProj,
      actorId: kid,
      recordIds: [kRec],
      candidateSets: [emblem, glad, shime],
      artifactMain: mainTable,
      probability,
      substatTiers,
      setConstraint: { mode: 'set4', setId: emblem.id },
      statConstraints: { minEnergyRecharge: 1.75 },
      totalEffectiveRolls: 30,
      initialLines: 4,
      rollTierPolicy: 'average',
    });
    expect(gen30.generatedDamage!).toBeGreaterThan(gen18.generatedDamage!);
    expect(gen30.panel!.energyRecharge).toBeGreaterThanOrEqual(1.75 - 1e-9);
    for (const out of gen30.pieces) {
      const parsed = artifactItemSchema.parse(out.item);
      expect(parsed.substats.reduce((s, sub) => s + (sub.rolls ?? 0), 0)).toBe(9);
    }
  });

  it('unifies 4/5-star roll analysis with Enka banker rounding, tolerant fallback, and instance isolation', () => {
    const rollAnalyzer = createArtifactRollAnalyzer(getArtifactRollTable());
    const fiveStar = createFiveStarRollAnalyzer(substatTiers);
    expect(maxSingleSubstatRolls(5, 20)).toBe(6);
    expect(maxSingleSubstatRolls(4, 16)).toBe(4);
    expect(rollAnalyzer.exactRollValue('critDamage', 5, [1, 1, 1, 0])).toBeCloseTo(0.1865, 12);

    // Enka half-to-even display values without tiers: 5.25% -> 5.2% (0.052), 18.65% -> 18.6% (0.186).
    const enkaBankerPiece: ArtifactItem = {
      id: 'enka-banker',
      setId: glad.id,
      slot: 'flower',
      rarity: 5,
      level: 20,
      mainStat: 'hp',
      substats: [
        { stat: 'attackPercent', value: 0.052 },
        { stat: 'critDamage', value: 0.186 },
        { stat: 'critRate', value: 0.070 },
        { stat: 'elementalMastery', value: 42 },
      ],
    };
    const strictDists = rollAnalyzer.reconstructArtifactDistributions(enkaBankerPiece);
    expect(strictDists).toEqual(fiveStar.reconstructArtifactDistributions(enkaBankerPiece));
    expect(strictDists[0]!.candidates[0].value).toBeCloseTo(0.0525, 12);
    expect(strictDists[1]!.rolls).toContain(3);

    const converted = convertArtifactToProjectionInput('enka-banker', enkaBankerPiece, mainTable, {
      probability,
      substatTiers,
      rollAnalyzer,
    })!;
    // 1 + 3 + 2 + 2 = 8 rolls at +20 => deterministically a 3-liner (posterior = 0, not undefined).
    expect(converted.initialFourLineProbability).toBe(0);
    expect(converted.substats[1].baseRollDistribution?.length).toBeGreaterThan(0);

    // Corrupted substat breaks joint roll-sum validation: strict returns undefined, tolerant falls back per-substat.
    const brokenJoint: ArtifactItem = {
      ...enkaBankerPiece,
      substats: [...enkaBankerPiece.substats.slice(0, 3), { stat: 'elementalMastery', value: 999 }],
    };
    expect(rollAnalyzer.reconstructArtifactDistributions(brokenJoint).every(d => d === undefined)).toBe(true);
    const tolerantDists = rollAnalyzer.reconstructArtifactDistributions(brokenJoint, { tolerant: true });
    expect(tolerantDists.slice(0, 3).every(Boolean)).toBe(true);
    expect(tolerantDists[3]).toBeUndefined();

    // Cross-roll Enka banker rounding collision: 5* critRate 5-roll 19.45% -> Enka 19.4% collides with 6-roll half-up 19.4%.
    const crossRollCollision: ArtifactItem = {
      id: 'enka-cross-roll-collision',
      setId: glad.id,
      slot: 'flower',
      rarity: 5,
      level: 20,
      mainStat: 'hp',
      substats: [
        { stat: 'critRate', value: 0.194 },
        { stat: 'critDamage', value: 0.140 },
        { stat: 'attackPercent', value: 0.053 },
        { stat: 'elementalMastery', value: 21 },
      ],
    };
    const collisionDists = rollAnalyzer.reconstructArtifactDistributions(crossRollCollision);
    expect(collisionDists.every(Boolean)).toBe(true);
    expect(collisionDists[0]!.rolls).toEqual([5]);
    expect(collisionDists[0]!.candidates.some(c => Math.abs(c.value - 0.1945) <= 1e-6)).toBe(true);
    expect(computeInitialFourLinePosterior(crossRollCollision, collisionDists, probability.initialFourLineProbability.domain)).toBe(1);

    const wfOut = runProjectionWorkflow(
      {
        subkind: 'dust-rank',
        target: { source: 'calculator', project, actorId, recordIds: [recordId] },
        actorId,
        candidateSets: [glad, shime],
        setConstraint: { mode: 'any' },
        inventory: [{ id: crossRollCollision.id, artifact: crossRollCollision }],
        guaranteeTier: 2,
      },
      { probability, substatTiers, rollAnalyzer },
    );
    expect(wfOut.subkind).toBe('dust-rank');
    if (wfOut.subkind === 'dust-rank') expect(wfOut.data.entries.length).toBeGreaterThanOrEqual(1);

    // Precomputed caches stay strictly isolated per analyzer instance.
    const custom = createArtifactRollAnalyzer({
      '501': { stat: 'critRate', value: 0.05, rarity: 5 },
      '502': { stat: 'critRate', value: 0.06, rarity: 5 },
      '503': { stat: 'critRate', value: 0.07, rarity: 5 },
      '504': { stat: 'critRate', value: 0.08, rarity: 5 },
    });
    expect(custom.legalSubstatDisplayValues('critRate', 5, 1)).toEqual([0.05, 0.06, 0.07, 0.08]);
    expect(rollAnalyzer.legalSubstatDisplayValues('critRate', 5, 1)).toEqual([0.027, 0.031, 0.035, 0.039]);
  });
});
