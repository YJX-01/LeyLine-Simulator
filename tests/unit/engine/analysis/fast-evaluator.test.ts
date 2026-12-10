import { describe, expect, it } from 'vitest';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
} from '@leyline/game-data';
import {
  APP_VERSION,
  putHitFact,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
  type Value,
} from '@leyline/schema';
import {
  compileCalculation,
  createFastArtifactEvaluator,
  evaluateTimeline,
  spawnBuffsForRecords,
  type FastArtifactPiece,
  type OptimizerStatConstraints,
} from '@leyline/engine';
import { CalculationSession } from '../../../../src/engine/src/calculation/core/session';
import { interpretFormula } from '../../../../src/engine/src/calculation/core/interpret';
import {
  addActorFromBuild,
  addAttributeCapture,
  addSingleContributorReaction,
  addSkillAction,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

const REL_TOLERANCE = 1e-9;

function expectRelClose(actual: number, expected: number, label = ''): number {
  if (Math.abs(expected) < 1e-12) {
    const absErr = Math.abs(actual - expected);
    expect(absErr, label).toBeLessThan(REL_TOLERANCE);
    return absErr;
  }
  const relErr = Math.abs(actual - expected) / Math.abs(expected);
  expect(relErr, `${label} (actual=${actual}, expected=${expected}, relErr=${relErr})`).toBeLessThan(REL_TOLERANCE);
  return relErr;
}

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    constellation?: number;
    refinement?: number;
    sets?: ArtifactSetDefinition[];
    artifacts?: Build['artifacts'];
    level?: number;
    ascension?: number;
    talents?: { normal: number; skill: number; burst: number };
  } = {},
): Promise<Build> {
  const [character, weapon, artifactMain, sources] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    getArtifactMain(),
    getBuildSources(),
  ]);
  return {
    schemaVersion: '0.5.0',
    kind: 'calculation-build',
    ...sources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    artifactMain,
    sets: options.sets ?? [],
    artifacts: options.artifacts ?? [],
    level: options.level ?? 90,
    ascension: options.ascension ?? 6,
    constellation: options.constellation ?? 0,
    talents: options.talents ?? { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: options.refinement ?? 1,
  };
}

function toBuildArtifacts(pieces: readonly FastArtifactPiece[]): Build['artifacts'] {
  return pieces.map(piece => ({
    id: piece.id,
    slot: piece.slot,
    setId: piece.setId,
    rarity: 5,
    level: 20,
    mainStat: piece.mainStat,
    substats: piece.substats.map(sub => ({ stat: sub.stat, value: sub.value })),
    inventory: null,
    sourceRefs: [],
  }));
}

function accumulatePieceStats(pieces: readonly FastArtifactPiece[], keys: readonly StatKey[]): Float64Array {
  const indexByStat = new Map<StatKey, number>(keys.map((key, idx) => [key, idx]));
  const totals = new Float64Array(keys.length);
  for (const piece of pieces) {
    const mainIdx = indexByStat.get(piece.mainStat);
    if (mainIdx !== undefined) totals[mainIdx] += piece.mainValue;
    for (const sub of piece.substats) {
      const subIdx = indexByStat.get(sub.stat);
      if (subIdx !== undefined) totals[subIdx] += sub.value;
    }
  }
  return totals;
}

function resolveArtifactSets(
  pieces: readonly FastArtifactPiece[],
  allSets: readonly ArtifactSetDefinition[],
): ArtifactSetDefinition[] {
  const setMap = new Map(allSets.map(set => [set.id, set]));
  const ids = new Set(pieces.map(piece => piece.setId));
  return [...ids].flatMap(id => {
    const found = setMap.get(id);
    return found ? [found] : [];
  });
}

function countSets(pieces: readonly FastArtifactPiece[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const piece of pieces) {
    counts[piece.setId] = (counts[piece.setId] ?? 0) + 1;
  }
  return counts;
}

function evaluateWithFullTimeline(
  baseProject: Project,
  actorId: string,
  recordId: string,
  pieces: readonly FastArtifactPiece[],
  candidateSets: readonly ArtifactSetDefinition[],
): {
  score: number;
  panel: {
    hp: number;
    attack: number;
    defense: number;
    elementalMastery: number;
    energyRecharge: number;
    critRate: number;
    critDamage: number;
  };
} {
  const cloned = structuredClone(baseProject);
  const actor = cloned.candidate.actors.find(entry => entry.id === actorId)!;
  const origBuild = actor.build!;
  actor.build = {
    ...origBuild,
    artifacts: toBuildArtifacts(pieces),
    sets: resolveArtifactSets(pieces, [...origBuild.sets, ...candidateSets]),
  };
  const evaluated = evaluateTimeline(cloned);
  expect(evaluated.status, JSON.stringify(evaluated.diagnostics)).not.toBe('invalid');
  const point = evaluated.points.find(entry => entry.id === recordId)!;
  expect(point, `Missing timeline point ${recordId}`).toBeDefined();
  expect(point.value, `Null value for ${recordId}: ${JSON.stringify({
    status: evaluated.status,
    diagnostics: evaluated.diagnostics,
    pointDiagnostics: point.real?.diagnostics,
    structuredDiagnostics: point.real?.structured?.diagnostics,
    requiredInputs: point.real?.structured?.requiredInputs,
  })}`).not.toBeNull();
  const panelStats = point.real?.panel.stats;
  expect(panelStats, `Missing panel for ${recordId}`).toBeDefined();
  return {
    score: point.value!,
    panel: {
      hp: panelStats!.hp!,
      attack: panelStats!.attack!,
      defense: panelStats!.defense!,
      elementalMastery: panelStats!.elementalMastery!,
      energyRecharge: panelStats!.energyRecharge!,
      critRate: panelStats!.critRate!,
      critDamage: panelStats!.critDamage!,
    },
  };
}

function compareFastAgainstTimeline(
  project: Project,
  actorId: string,
  recordId: string,
  pieces: readonly FastArtifactPiece[],
  candidateSets: readonly ArtifactSetDefinition[],
  label: string,
): void {
  const handle = createFastArtifactEvaluator({ project, actorId, recordId, candidateSets });
  expect(handle, `${label}: expected valid FastEvaluatorHandle`).not.toBeNull();
  const combo = handle!.prepareSetCombo(countSets(pieces));
  const full = evaluateWithFullTimeline(project, actorId, recordId, pieces, candidateSets);
  expect(combo, `${label}: expected valid SetComboEvaluator`).not.toBeNull();

  const statTotals = accumulatePieceStats(pieces, handle!.statKeys);
  const fastFromPieces = combo!.evaluatePieces(pieces);
  const fastFromStats = combo!.evaluateStats(statTotals);
  const fastPanel = combo!.readPanel(statTotals);

  expect(fastFromPieces.pass, `${label} evaluatePieces pass`).toBe(true);
  expect(fastFromStats.pass, `${label} evaluateStats pass`).toBe(true);
  const scoreErrPieces = expectRelClose(fastFromPieces.score, full.score, `${label} evaluatePieces score`);
  const scoreErrStats = expectRelClose(fastFromStats.score, full.score, `${label} evaluateStats score`);
  const panelErrs = [
    expectRelClose(fastPanel.hp, full.panel.hp, `${label} panel.hp`),
    expectRelClose(fastPanel.attack, full.panel.attack, `${label} panel.attack`),
    expectRelClose(fastPanel.defense, full.panel.defense, `${label} panel.defense`),
    expectRelClose(fastPanel.elementalMastery, full.panel.elementalMastery, `${label} panel.elementalMastery`),
    expectRelClose(fastPanel.energyRecharge, full.panel.energyRecharge, `${label} panel.energyRecharge`),
    expectRelClose(fastPanel.critRate, full.panel.critRate, `${label} panel.critRate`),
    expectRelClose(fastPanel.critDamage, full.panel.critDamage, `${label} panel.critDamage`),
  ];
  const maxPanelErr = Math.max(...panelErrs);
  console.log(
    `[fast-evaluator parity] ${label}: scoreRelErr=${Math.max(scoreErrPieces, scoreErrStats).toExponential(2)}, maxPanelRelErr=${maxPanelErr.toExponential(2)}`,
  );
}

function makeSampleFivePieces(
  mainTable: Build['artifactMain'],
  sets: [string, string, string, string, string],
): FastArtifactPiece[] {
  const main = mainTable[5];
  return [
    {
      id: 'p-flower',
      setId: sets[0],
      slot: 'flower',
      mainStat: 'hp',
      mainValue: main.hp[20],
      substats: [
        { stat: 'critRate', value: 0.105 },
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'energyRecharge', value: 0.058 },
      ],
    },
    {
      id: 'p-plume',
      setId: sets[1],
      slot: 'plume',
      mainStat: 'attack',
      mainValue: main.attack[20],
      substats: [
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.28 },
        { stat: 'hpPercent', value: 0.087 },
        { stat: 'elementalMastery', value: 42 },
      ],
    },
    {
      id: 'p-sands',
      setId: sets[2],
      slot: 'sands',
      mainStat: 'attackPercent',
      mainValue: main.attackPercent[20],
      substats: [
        { stat: 'critRate', value: 0.14 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'attack', value: 19 },
        { stat: 'defense', value: 21 },
      ],
    },
    {
      id: 'p-goblet',
      setId: sets[3],
      slot: 'goblet',
      mainStat: 'anemoBonus',
      mainValue: main.anemoBonus[20],
      substats: [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.194 },
        { stat: 'hp', value: 508 },
        { stat: 'defensePercent', value: 0.073 },
      ],
    },
    {
      id: 'p-circlet',
      setId: sets[4],
      slot: 'circlet',
      mainStat: 'critDamage',
      mainValue: main.critDamage[20],
      substats: [
        { stat: 'critRate', value: 0.109 },
        { stat: 'attackPercent', value: 0.111 },
        { stat: 'energyRecharge', value: 0.117 },
        { stat: 'elementalMastery', value: 23 },
      ],
    },
  ];
}

describe('createFastArtifactEvaluator', () => {
  it('matches evaluateTimeline within 1e-9 for empty, 4pc, 2+2pc, and mixed 5-piece builds and caches combos', async () => {
    const [jean, glad, shime, noblesse, mainTable] = await Promise.all([
      makeBuild('jean', 'favoniussword'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    const candidateSets = [glad, shime, noblesse];

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.normal', 0, 1000, { crit: 'expected', reaction: 'none' });

    const fourPcPieces = makeSampleFivePieces(mainTable, [
      glad.id,
      glad.id,
      glad.id,
      glad.id,
      noblesse.id,
    ]);
    const twoPlusTwoPieces = makeSampleFivePieces(mainTable, [
      glad.id,
      glad.id,
      shime.id,
      shime.id,
      noblesse.id,
    ]);

    compareFastAgainstTimeline(project, actorId, recordId, [], candidateSets, 'empty-artifacts');
    compareFastAgainstTimeline(project, actorId, recordId, fourPcPieces, candidateSets, '4pc-gladiatorsfinale');
    compareFastAgainstTimeline(project, actorId, recordId, twoPlusTwoPieces, candidateSets, '2+2-glad-shime');

    // Mixed substats with HP/DEF/EM/ER/HealingBonus/PhysicalBonus variations on off-set pieces
    const exoticGoblet: FastArtifactPiece[] = [
      ...twoPlusTwoPieces.slice(0, 3),
      {
        id: 'p-goblet-phys',
        setId: noblesse.id,
        slot: 'goblet',
        mainStat: 'physicalBonus',
        mainValue: mainTable[5].physicalBonus[20],
        substats: [
          { stat: 'hp', value: 299 },
          { stat: 'hpPercent', value: 0.053 },
          { stat: 'attack', value: 18 },
          { stat: 'defense', value: 39 },
        ],
      },
      {
        id: 'p-circlet-heal',
        setId: shime.id,
        slot: 'circlet',
        mainStat: 'healingBonus',
        mainValue: mainTable[5].healingBonus[20],
        substats: [
          { stat: 'critRate', value: 0.093 },
          { stat: 'critDamage', value: 0.202 },
          { stat: 'defensePercent', value: 0.124 },
          { stat: 'energyRecharge', value: 0.162 },
        ],
      },
    ];
    compareFastAgainstTimeline(project, actorId, recordId, exoticGoblet, candidateSets, 'mixed-exotic-substats');

    // Verify combo caching & invalid combo rejection
    const handle = createFastArtifactEvaluator({ project, actorId, recordId, candidateSets })!;
    expect(handle.hasNonMonotonicWarning).toBe(false);
    const c1 = handle.prepareSetCombo({ [glad.id]: 2, [shime.id]: 2 });
    const c2 = handle.prepareSetCombo({ [shime.id]: 2, [glad.id]: 2, [noblesse.id]: 0 });
    expect(c1).not.toBeNull();
    expect(c1).toBe(c2);
    expect(handle.prepareSetCombo({ [glad.id]: 4, [shime.id]: 2 })).toBeNull();
    expect(handle.prepareSetCombo({ 'nonexistent-set': 2 })).toBeNull();
    expect(handle.prepareSetCombo({ [glad.id]: -1 })).toBeNull();

    // Missing handles return null cleanly
    expect(createFastArtifactEvaluator({ project, actorId: 'missing', recordId, candidateSets })).toBeNull();
    expect(createFastArtifactEvaluator({ project, actorId, recordId: 'missing', candidateSets })).toBeNull();
  });

  it('matches evaluateTimeline within 1e-9 for stat conversions (Jade Cutter HP->ATK, Emblem ER->Burst)', async () => {
    const [jean, kaeya, emblem, glad, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      makeBuild('kaeya', 'favoniussword'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);

    // 1. Jean + Primordial Jade Cutter (HP% + flat HP -> ATK conversion)
    {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      const actorId = addActorFromBuild(project, jean);
      const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
      const pieces = makeSampleFivePieces(mainTable, [glad.id, glad.id, glad.id, glad.id, glad.id]);
      pieces[2] = {
        id: 'hp-sands',
        setId: glad.id,
        slot: 'sands',
        mainStat: 'hpPercent',
        mainValue: mainTable[5].hpPercent[20],
        substats: [
          { stat: 'hp', value: 747 },
          { stat: 'critRate', value: 0.097 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'attackPercent', value: 0.053 },
        ],
      };
      compareFastAgainstTimeline(project, actorId, recordId, pieces, [glad], 'jade-cutter-hp-to-atk');
    }

    // 2. Kaeya + Emblem of Severed Fate 4pc (ER -> Burst DMG% conversion)
    {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      const actorId = addActorFromBuild(project, kaeya);
      const actionId = addSkillAction(project, actorId, 'kaeya.burst', 0);
      const recordId = addSkillHit(project, actorId, 'kaeya.burst', 0, 500, {
        crit: 'expected',
        reaction: 'none',
        capture: { recordId: actionId, phase: 'before' },
      });
      const pieces: FastArtifactPiece[] = [
        {
          id: 'em-flower',
          setId: emblem.id,
          slot: 'flower',
          mainStat: 'hp',
          mainValue: mainTable[5].hp[20],
          substats: [
            { stat: 'energyRecharge', value: 0.162 },
            { stat: 'critRate', value: 0.07 },
            { stat: 'critDamage', value: 0.14 },
          ],
        },
        {
          id: 'em-plume',
          setId: emblem.id,
          slot: 'plume',
          mainStat: 'attack',
          mainValue: mainTable[5].attack[20],
          substats: [
            { stat: 'energyRecharge', value: 0.11 },
            { stat: 'critRate', value: 0.105 },
          ],
        },
        {
          id: 'em-sands',
          setId: emblem.id,
          slot: 'sands',
          mainStat: 'energyRecharge',
          mainValue: mainTable[5].energyRecharge[20],
          substats: [
            { stat: 'attackPercent', value: 0.105 },
            { stat: 'critDamage', value: 0.21 },
          ],
        },
        {
          id: 'em-goblet',
          setId: emblem.id,
          slot: 'goblet',
          mainStat: 'cryoBonus',
          mainValue: mainTable[5].cryoBonus[20],
          substats: [
            { stat: 'critRate', value: 0.066 },
            { stat: 'critDamage', value: 0.155 },
          ],
        },
        {
          id: 'em-circlet',
          setId: glad.id,
          slot: 'circlet',
          mainStat: 'critRate',
          mainValue: mainTable[5].critRate[20],
          substats: [
            { stat: 'critDamage', value: 0.249 },
            { stat: 'energyRecharge', value: 0.058 },
          ],
        },
      ];
      compareFastAgainstTimeline(project, actorId, recordId, pieces, [emblem, glad], 'emblem-4pc-er-to-burst');
    }
  });

  it('matches evaluateTimeline within 1e-9 across amplifying, additive, transformative, and lunar reactions', async () => {
    const [
      bennett,
      amber,
      nahida,
      kuki,
      xingqiu,
      crimson,
      wanderer,
      noblesse,
      mainTable,
      reactionRules,
    ] = await Promise.all([
      makeBuild('bennett', 'favoniussword'),
      makeBuild('amber', 'favoniuswarbow'),
      makeBuild('nahida', 'sacrificialfragments'),
      makeBuild('kukishinobu', 'ironsting'),
      makeBuild('xingqiu', 'sacrificialsword'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('wandererstroupe'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
      getReactionCalculationBundle(),
    ]);

    const emPieces = (setA: string, setB: string, dmgStat: StatKey): FastArtifactPiece[] => [
      {
        id: 'r-flower',
        setId: setA,
        slot: 'flower',
        mainStat: 'hp',
        mainValue: mainTable[5].hp[20],
        substats: [
          { stat: 'elementalMastery', value: 65 },
          { stat: 'critRate', value: 0.07 },
          { stat: 'critDamage', value: 0.14 },
        ],
      },
      {
        id: 'r-plume',
        setId: setA,
        slot: 'plume',
        mainStat: 'attack',
        mainValue: mainTable[5].attack[20],
        substats: [
          { stat: 'elementalMastery', value: 42 },
          { stat: 'attackPercent', value: 0.111 },
        ],
      },
      {
        id: 'r-sands',
        setId: setA,
        slot: 'sands',
        mainStat: 'elementalMastery',
        mainValue: mainTable[5].elementalMastery[20],
        substats: [
          { stat: 'critRate', value: 0.101 },
          { stat: 'critDamage', value: 0.194 },
        ],
      },
      {
        id: 'r-goblet',
        setId: setA,
        slot: 'goblet',
        mainStat: dmgStat,
        mainValue: mainTable[5][dmgStat][20],
        substats: [
          { stat: 'elementalMastery', value: 23 },
          { stat: 'critDamage', value: 0.21 },
        ],
      },
      {
        id: 'r-circlet',
        setId: setB,
        slot: 'circlet',
        mainStat: 'critRate',
        mainValue: mainTable[5].critRate[20],
        substats: [
          { stat: 'elementalMastery', value: 44 },
          { stat: 'critDamage', value: 0.155 },
        ],
      },
    ];

    // 1. Amplifying reaction (Vaporize) + Pyro resonance + Crimson Witch 4pc
    {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      const bennettId = addActorFromBuild(project, bennett);
      addActorFromBuild(project, amber);
      const recordId = addSkillHit(project, bennettId, 'bennett.burst', 0, 1000, {
        crit: 'expected',
        reaction: { type: 'vaporize', trigger: 'record-owner' },
      });
      compareFastAgainstTimeline(
        project,
        bennettId,
        recordId,
        emPieces(crimson.id, noblesse.id, 'pyroBonus'),
        [crimson, noblesse],
        'vaporize-crimson-4pc',
      );
    }

    // 2. Additive reaction (Spread) on Nahida Tri-Karma Skill + Wanderer's Troupe 4pc
    {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      const nahidaId = addActorFromBuild(project, nahida);
      const skill = nahida.character.talents.find(t => t.id === 'nahida.skill')!;
      const triKarmaIdx = skill.hits.findIndex(h => h.id === 'nahida.skill.param3');
      expect(triKarmaIdx).toBeGreaterThanOrEqual(0);
      const recordId = addSkillHit(project, nahidaId, 'nahida.skill', triKarmaIdx, 1000, {
        crit: 'expected',
        reaction: { type: 'spread', trigger: 'record-owner' },
      });
      const nahidaRecord = project.timeline.find(entry => entry.id === recordId)!;
      nahidaRecord.damage!.facts = [];
      putHitFact(nahidaRecord.damage!.facts, { kind: 'actor', id: nahidaId }, 'onField', { kind: 'boolean', value: true });
      putHitFact(nahidaRecord.damage!.facts, { kind: 'actor', id: nahidaId }, 'nahida.inShrine', { kind: 'boolean', value: false });
      compareFastAgainstTimeline(
        project,
        nahidaId,
        recordId,
        emPieces(wanderer.id, wanderer.id, 'dendroBonus'),
        [wanderer],
        'spread-nahida-trikarma',
      );
    }

    // 3. Transformative reaction (Hyperbloom)
    {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      const kukiId = addActorFromBuild(project, kuki);
      const skillRecordId = addSkillHit(project, kukiId, 'kukishinobu.skill', 0, 500, {
        crit: 'expected',
        reaction: 'none',
      });
      const reactionId = addSingleContributorReaction(
        project,
        kukiId,
        'hyperbloom',
        'dendro',
        1000,
        reactionRules,
        skillRecordId,
      );
      compareFastAgainstTimeline(
        project,
        kukiId,
        reactionId,
        emPieces(wanderer.id, wanderer.id, 'electroBonus'),
        [wanderer],
        'transformative-hyperbloom',
      );
    }

    // 4. Bound-aggregate reaction (Lunar-Charged with 2 contributors + Ineffa moonsign enabler)
    {
      const ineffa = await makeBuild('ineffa', 'favoniuslance');
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      project.reactionRules = reactionRules;
      const kukiId = addActorFromBuild(project, kuki);
      const xqId = addActorFromBuild(project, xingqiu);
      addActorFromBuild(project, ineffa);
      const lunarId = 'lunar-charged-record';
      project.timeline.push({
        id: lunarId,
        actor: kukiId,
        kind: 'damage',
        definition: `${kukiId}-real-damage`,
        timeMs: 1000,
        order: 1,
        reactionEvent: {
          family: 'lunar-charged',
          element: 'electro',
          contributors: [
            { actorId: kukiId, qualified: true, crit: 'expected' },
            { actorId: xqId, qualified: true, crit: 'expected' },
          ],
          jointCrit: [
            { id: 'both', probability: 0.25, critical: { [kukiId]: true, [xqId]: true } },
            { id: 'first', probability: 0.25, critical: { [kukiId]: true, [xqId]: false } },
            { id: 'second', probability: 0.25, critical: { [kukiId]: false, [xqId]: true } },
            { id: 'none', probability: 0.25, critical: { [kukiId]: false, [xqId]: false } },
          ],
        },
      });
      compareFastAgainstTimeline(
        project,
        kukiId,
        lunarId,
        emPieces(wanderer.id, noblesse.id, 'electroBonus'),
        [wanderer, noblesse],
        'bound-aggregate-lunar-charged',
      );
    }
  });

  it('preserves teammate buffs, snapshot captures, combatStates, effectRevisions, and coordinated hits', async () => {
    const [kaeya, bennett, noblesse, glad, mainTable] = await Promise.all([
      makeBuild('kaeya', 'harbingerofdawn'),
      makeBuild('bennett', 'favoniussword'),
      getArtifactSet('noblesseoblige'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);

    // Equip Bennett with 4pc Noblesse Oblige via Build['artifacts'] (slot markers)
    const bennettWith4pc: Build = {
      ...bennett,
      sets: [noblesse],
      artifacts: (['flower', 'plume', 'sands', 'goblet'] as const).map((slot, idx) => ({
        id: `bennett-no-${idx}`,
        slot,
        setId: noblesse.id,
        rarity: 5,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : 'attackPercent',
        substats: [],
        inventory: null,
        sourceRefs: [],
      })),
    };

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const bennettId = addActorFromBuild(project, bennettWith4pc);
    const kaeyaId = addActorFromBuild(project, kaeya);

    // Bennett burst at t=0 activates 4pc Noblesse team ATK+20% via explicit TimelineBuff before Kaeya snapshots at t=500
    const burstId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [burstId]);
    const captureId = addAttributeCapture(project, kaeyaId, 'kaeya.burst', 500);
    const captureRecord = project.timeline.find(entry => entry.id === captureId)!;
    captureRecord.captureFacts = [];
    putHitFact(captureRecord.captureFacts, { kind: 'actor', id: kaeyaId }, 'bennett.inField', { kind: 'boolean', value: true });
    const hitId = addSkillHit(project, kaeyaId, 'kaeya.burst', 0, 1500, {
      crit: 'expected',
      reaction: 'none',
      capture: { recordId: captureId, phase: 'before' },
    });
    const kaeyaHitRecord = project.timeline.find(entry => entry.id === hitId)!;
    kaeyaHitRecord.damage!.facts = [];
    putHitFact(kaeyaHitRecord.damage!.facts, { kind: 'actor', id: kaeyaId }, 'bennett.inField', { kind: 'boolean', value: true });

    // CombatState keeps Bennett Inspiration Field (onField) active
    project.combatStates = [{
      id: 'kaeya-onfield',
      actor: kaeyaId,
      startMs: 0,
      endMs: 2000,
      values: { onField: true },
    }];

    const pieces = makeSampleFivePieces(mainTable, [glad.id, glad.id, glad.id, glad.id, noblesse.id]);
    pieces[3] = { ...pieces[3], mainStat: 'cryoBonus', mainValue: mainTable[5].cryoBonus[20] };
    compareFastAgainstTimeline(
      project,
      kaeyaId,
      hitId,
      pieces,
      [glad, noblesse],
      'teammate-noblesse-snapshot-combatState',
    );

    // Also verify effectRevisions override is preserved cleanly (disabling Noblesse team buff)
    const baselineEval = evaluateTimeline(project);
    const firstBuffId = baselineEval.effectInstances?.find(e => e.effect === 'noblesseoblige.burst-team-attack.team-attack')?.id;
    expect(firstBuffId).toBeDefined();
    const withDisabledRevision = structuredClone(project);
    withDisabledRevision.effectRevisions = [{ instanceId: firstBuffId!, disabled: true }];
    compareFastAgainstTimeline(
      withDisabledRevision,
      kaeyaId,
      hitId,
      pieces,
      [glad, noblesse],
      'effectRevisions-disabled-noblesse',
    );

    // Coordinated hit: Nicole burst projection coordinated hit with Kaeya as the on-field dealer
    const [nicole, emblem] = await Promise.all([
      makeBuild('nicole', 'favoniuscodex'),
      getArtifactSet('emblemofseveredfate'),
    ]);
    const coordProject = createEmptyProject();
    coordProject.enemy = defaultEnemy();
    const nicoleId = addActorFromBuild(coordProject, nicole);
    const coordKaeyaId = addActorFromBuild(coordProject, kaeya);
    const coordHitId = addSkillHit(coordProject, nicoleId, 'nicole.burst', 1, 1000, {
      crit: 'expected',
      reaction: 'none',
    });
    const coordRecord = coordProject.timeline.find(entry => entry.id === coordHitId)!;
    coordRecord.damage!.facts = [];
    putHitFact(coordRecord.damage!.facts, { kind: 'actor', id: coordKaeyaId }, 'onField', { kind: 'boolean', value: true });
    putHitFact(coordRecord.damage!.facts, { kind: 'actor', id: coordKaeyaId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: 1 });
    putHitFact(coordRecord.damage!.facts, { kind: 'actor', id: coordKaeyaId }, 'nicole.blessedDirection', { kind: 'boolean', value: false });
    putHitFact(coordRecord.damage!.facts, { kind: 'event' }, 'nicole.projectionReady', { kind: 'boolean', value: true });
    compareFastAgainstTimeline(
      coordProject,
      coordKaeyaId,
      coordHitId,
      makeSampleFivePieces(mainTable, [emblem.id, emblem.id, emblem.id, emblem.id, glad.id]).map((piece, idx) =>
        idx === 3 ? { ...piece, mainStat: 'pyroBonus', mainValue: mainTable[5].pyroBonus[20] } : piece,
      ),
      [emblem, glad],
      'coordinated-nicole-projection-hit',
    );
  });

  it('enforces stat constraints and handles non-monotonic warning detection accurately', async () => {
    const [jean, glad, mainTable] = await Promise.all([
      makeBuild('jean', 'favoniussword'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const handle = createFastArtifactEvaluator({
      project,
      actorId,
      recordId,
      candidateSets: [glad],
    })!;
    expect(handle.hasNonMonotonicWarning).toBe(false);

    const combo = handle.prepareSetCombo({ [glad.id]: 4 })!;
    const pieces = makeSampleFivePieces(mainTable, [glad.id, glad.id, glad.id, glad.id, glad.id]);
    const statTotals = accumulatePieceStats(pieces, handle.statKeys);
    const panel = combo.readPanel(statTotals);
    const baseEval = combo.evaluatePieces(pieces);
    expect(baseEval.pass).toBe(true);
    expect(baseEval.score).toBeGreaterThan(0);

    // Every constraint passes at exact panel boundary and fails slightly above panel
    const exactConstraints: OptimizerStatConstraints = {
      minHp: panel.hp,
      minAttack: panel.attack,
      minDefense: panel.defense,
      minElementalMastery: panel.elementalMastery,
      minEnergyRecharge: panel.energyRecharge,
      minCritRate: panel.critRate,
      minCritDamage: panel.critDamage,
    };
    const passAtBoundary = combo.evaluatePieces(pieces, exactConstraints);
    expect(passAtBoundary.pass).toBe(true);
    expectRelClose(passAtBoundary.score, baseEval.score, 'boundary-pass');

    const failKeys: (keyof OptimizerStatConstraints)[] = [
      'minHp',
      'minAttack',
      'minDefense',
      'minElementalMastery',
      'minEnergyRecharge',
      'minCritRate',
      'minCritDamage',
    ];
    const panelMapping: Record<keyof OptimizerStatConstraints, number> = {
      minHp: panel.hp,
      minAttack: panel.attack,
      minDefense: panel.defense,
      minElementalMastery: panel.elementalMastery,
      minEnergyRecharge: panel.energyRecharge,
      minCritRate: panel.critRate,
      minCritDamage: panel.critDamage,
    };
    for (const key of failKeys) {
      const result = combo.evaluatePieces(pieces, { [key]: panelMapping[key] + 1e-4 });
      expect(result, `Constraint ${key} should reject`).toEqual({ pass: false, score: 0 });
    }

    // Synthetic non-monotonic effect (negative linear bonus bound to actor attribute) triggers hasNonMonotonicWarning
    const warningProject = structuredClone(project);
    const actorBuild = warningProject.candidate.actors[0].build!;
    actorBuild.character.calculation.bundle.sources.push({ id: 'test.source', kind: 'definition' });
    actorBuild.character.calculation.bundle.formulas.push({
      schemaVersion: APP_VERSION,
      identity: { namespace: 'builtin', id: 'test.negative-hp-penalty' },
      sources: ['test.source'],
      template: {
        id: 'linear-bonus',
        revision: '1',
        input: 'attribute',
        inputUnit: 'hp',
        outputUnit: 'scalar',
        rate: -0.001,
        offset: 0,
        threshold: 0,
        cap: 0.5,
        output: 'bonus',
      },
    });
    actorBuild.character.calculation.bundle.effects.push({
      identity: { namespace: 'builtin', id: 'test.negative-hp-penalty.effect' },
      sources: ['test.source'],
      activation: {},
      recipient: { role: 'owner' },
      trigger: { kind: 'permanent' },
      lifetime: { kind: 'permanent' },
      target: { kind: 'attribute', attribute: { namespace: 'builtin', id: 'attribute.attackPercent' } },
      appliesTo: {},
      application: 'always',
      priority: 0,
      stacking: { group: 'test.negative-hp-penalty', scope: 'owner', policy: 'replace', maxStacks: 1, retain: 'latest' },
      value: {
        kind: 'formula',
        formula: { namespace: 'builtin', id: 'test.negative-hp-penalty' },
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
    const warned = createFastArtifactEvaluator({
      project: warningProject,
      actorId,
      recordId,
      candidateSets: [glad],
    })!;
    expect(warned.hasNonMonotonicWarning).toBe(true);
  });

  it('preserves CalculationSession and interpretFormula fast-mode parity on normal and invalid paths', () => {
    const bundle = {
      schemaVersion: APP_VERSION,
      runtimeVersion: APP_VERSION,
      requiredFeatures: ['fixed-templates-v1'],
      sources: [{ id: 'test.source', kind: 'definition' as const }],
      formulas: [{
        schemaVersion: APP_VERSION,
        identity: { namespace: 'builtin' as const, id: 'test.scaled' },
        sources: ['test.source'],
        template: {
          id: 'linear-bonus' as const,
          revision: '1' as const,
          input: 'attribute',
          inputUnit: 'scalar' as const,
          outputUnit: 'scalar' as const,
          rate: 0.5,
          offset: 0,
          threshold: 1,
          cap: 2,
          output: 'bonus',
        },
      }],
      tables: [],
      attributes: [],
      effects: [],
      stateMachines: [],
      aggregates: [],
    };
    const compiled = compileCalculation(bundle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const formulaId = { namespace: 'builtin' as const, id: 'test.scaled' };
    const normalInputs = {
      attribute: { kind: 'quantity' as const, unit: 'scalar' as const, value: 2.5 },
    };

    const slowSession = new CalculationSession(formulaId, false);
    const slowRes = interpretFormula(
      compiled.program,
      formulaId,
      normalInputs,
      {},
      { session: slowSession, depth: 0, resolveInput: () => undefined },
    );
    const fastSession = new CalculationSession(formulaId, true);
    const fastRes = interpretFormula(
      compiled.program,
      formulaId,
      normalInputs,
      {},
      { session: fastSession, depth: 0, resolveInput: () => undefined },
    );
    expect(fastRes.execution).toBe(slowRes.execution);
    expect(fastRes.outputs.bonus.state).toBe('known');
    expect(slowRes.outputs.bonus.state).toBe('known');
    if (
      fastRes.outputs.bonus.state === 'known'
      && slowRes.outputs.bonus.state === 'known'
      && fastRes.outputs.bonus.value.kind === 'quantity'
      && slowRes.outputs.bonus.value.kind === 'quantity'
    ) {
      expectRelClose(fastRes.outputs.bonus.value.value, slowRes.outputs.bonus.value.value, 'fast interpret normal value');
    }
    expect(fastRes.outputs.bonus.traceId).toBe('');
    expect(fastSession.trace).toEqual([]);

    // Invalid value cases (NaN, prototype-pollution key) fail identically in fast mode
    const invalidInputs: Record<string, Value | null>[] = [
      { attribute: { kind: 'quantity', unit: 'scalar', value: Number.NaN } },
      JSON.parse('{"attribute":{"kind":"quantity","unit":"scalar","value":2},"constructor":null}') as Record<string, Value | null>,
    ];
    for (const badInput of invalidInputs) {
      const slowBad = interpretFormula(
        compiled.program,
        formulaId,
        badInput,
        {},
        { session: new CalculationSession(formulaId, false), depth: 0, resolveInput: () => undefined },
      );
      const fastBad = interpretFormula(
        compiled.program,
        formulaId,
        badInput,
        {},
        { session: new CalculationSession(formulaId, true), depth: 0, resolveInput: () => undefined },
      );
      expect(fastBad.execution).toBe(slowBad.execution);
      expect(fastBad.execution).toBe('invalid');
    }
  });

  it('benchmarks 1,000 consecutive evaluatePieces evaluations using Date.now()', async () => {
    const [jean, glad, shime, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactMain(),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const handle = createFastArtifactEvaluator({
      project,
      actorId,
      recordId,
      candidateSets: [glad, shime],
    })!;
    const combo = handle.prepareSetCombo({ [glad.id]: 4 })!;
    const basePieces = makeSampleFivePieces(mainTable, [glad.id, glad.id, glad.id, glad.id, shime.id]);
    const variantPieces = basePieces.map((piece, idx) =>
      idx === 0
        ? {
            ...piece,
            substats: piece.substats.map(sub =>
              sub.stat === 'critDamage' ? { stat: sub.stat, value: sub.value + 0.078 } : sub,
            ),
          }
        : piece,
    );

    // Warm up JIT cleanly before measurement
    for (let i = 0; i < 20; i++) {
      combo.evaluatePieces(i % 2 === 0 ? basePieces : variantPieces);
    }

    const iterations = 1000;
    const startMs = Date.now();
    let checksum = 0;
    for (let i = 0; i < iterations; i++) {
      const res = combo.evaluatePieces(i % 2 === 0 ? basePieces : variantPieces);
      expect(res.pass).toBe(true);
      checksum += res.score;
    }
    const elapsedMs = Date.now() - startMs;
    const usPerEval = (elapsedMs * 1000) / iterations;
    console.log(`[fast-evaluator benchmark] 1000 evaluatePieces: elapsedMs=${elapsedMs}, usPerEval=${usPerEval.toFixed(2)}`);

    expect(Number.isFinite(elapsedMs)).toBe(true);
    expect(elapsedMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(checksum)).toBe(true);
    expect(checksum).toBeGreaterThan(0);
  });
});
