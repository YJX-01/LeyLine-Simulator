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
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  createFastArtifactEvaluator,
  createFastTeamArtifactEvaluator,
  evaluateTimeline,
  inferFixedSetConstraint,
  optimizeArtifacts,
  optimizeTeamArtifacts,
  resolveEquipmentPanel,
  spawnBuffsForRecords,
  type FastArtifactPiece,
} from '@leyline/engine';
import {
  addActorFromBuild,
  addSkillAction,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

type ArtifactSlot = Build['artifacts'][number]['slot'];
const SLOTS: readonly ArtifactSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const DEFAULT_MAIN_BY_SLOT: Record<ArtifactSlot, StatKey> = {
  flower: 'hp',
  plume: 'attack',
  sands: 'attackPercent',
  goblet: 'attackPercent',
  circlet: 'critRate',
};
const REL_TOLERANCE = 1e-9;

function expectRelClose(actual: number, expected: number, label = ''): void {
  if (Math.abs(expected) < 1e-12) {
    expect(Math.abs(actual - expected), label).toBeLessThan(REL_TOLERANCE);
    return;
  }
  const relErr = Math.abs(actual - expected) / Math.abs(expected);
  expect(relErr, `${label} (actual=${actual}, expected=${expected})`).toBeLessThan(REL_TOLERANCE);
}

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    sets?: ArtifactSetDefinition[];
    artifacts?: Build['artifacts'];
    constellation?: number;
  } = {},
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
    sets: options.sets ?? [],
    artifacts: options.artifacts ?? [],
    level: 90,
    ascension: 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };
}

function makePiece(
  mainTable: Build['artifactMain'],
  id: string,
  setId: string,
  slot: ArtifactSlot,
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

function resolveSetsForPieces(
  pieces: readonly FastArtifactPiece[],
  allSets: readonly ArtifactSetDefinition[],
): ArtifactSetDefinition[] {
  const counts = new Map<string, number>();
  for (const piece of pieces) counts.set(piece.setId, (counts.get(piece.setId) ?? 0) + 1);
  return allSets.filter(set => (counts.get(set.id) ?? 0) >= 2);
}

describe('multi-hit fast evaluator & team joint artifact optimizer', () => {
  it('evaluates multi-hit expected damage sum accurately and syncs swapped artifact set buffs on timeline projects', async () => {
    const [bennett, jean, glad, noblesse, mainTable] = await Promise.all([
      makeBuild('bennett', 'aquilafavonia'),
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);

    const bennettPieces: FastArtifactPiece[] = [
      makePiece(mainTable, 'b-fl', glad.id, 'flower', 'hp', [{ stat: 'energyRecharge', value: 0.12 }, { stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'b-pl', glad.id, 'plume', 'attack', [{ stat: 'energyRecharge', value: 0.11 }, { stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'b-sa', glad.id, 'sands', 'energyRecharge', [{ stat: 'attackPercent', value: 0.1 }, { stat: 'critRate', value: 0.07 }]),
      makePiece(mainTable, 'b-go', glad.id, 'goblet', 'pyroBonus', [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'b-ci', glad.id, 'circlet', 'critRate', [{ stat: 'attackPercent', value: 0.1 }, { stat: 'critDamage', value: 0.15 }]),
    ];
    bennett.sets = [glad];
    bennett.artifacts = toBuildArtifacts(bennettPieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.buffs = [];
    const bennettId = addActorFromBuild(project, bennett);
    const jeanId = addActorFromBuild(project, jean);

    const burstActionId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const jeanHitId = addSkillHit(project, jeanId, 'jean.skill', 0, 2000, { crit: 'noncritical', reaction: 'none' });
    spawnBuffsForRecords(project, [burstActionId]);

    const handle = createFastArtifactEvaluator({
      project,
      actorId: bennettId,
      recordIds: [bennettHitId, jeanHitId, bennettHitId], // duplicate should be deduped
      candidateSets: [glad, noblesse],
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
    })!;
    expect(handle).not.toBeNull();

    // 1) Evaluate baseline Glad 4pc and compare with evaluateTimeline in expected mode
    const gladEval = handle.prepareSetCombo({ [glad.id]: 4 })!;
    const gladFast = gladEval.evaluatePieces(bennettPieces);
    expect(gladFast.pass).toBe(true);

    const expectedProject: Project = structuredClone(project);
    for (const rec of expectedProject.timeline) {
      if (rec.damage) rec.damage.crit = 'expected';
    }
    const slowGlad = evaluateTimeline(expectedProject);
    const slowGladSum = slowGlad.points
      .filter(p => p.id === bennettHitId || p.id === jeanHitId)
      .reduce((sum, p) => sum + (p.value ?? 0), 0);
    expectRelClose(gladFast.score, slowGladSum, 'multi-hit forced expected sum');

    // 2) Swap Bennett to Noblesse 4pc -> should auto-spawn Noblesse 4pc team ATK% buff on Bennett Q and increase Jean's hit!
    const noblessePieces = bennettPieces.map(p => ({ ...p, setId: noblesse.id }));
    const noblesseEval = handle.prepareSetCombo({ [noblesse.id]: 4 })!;
    const noblesseFast = noblesseEval.evaluatePieces(noblessePieces);
    expect(noblesseFast.pass).toBe(true);

    const slowNoblesseProject: Project = structuredClone(expectedProject);
    const bennettActor = slowNoblesseProject.candidate.actors.find(a => a.id === bennettId)!;
    bennettActor.build = {
      ...bennettActor.build!,
      sets: [noblesse],
      artifacts: toBuildArtifacts(noblessePieces),
    };
    slowNoblesseProject.buffs = [];
    spawnBuffsForRecords(slowNoblesseProject, [burstActionId]);
    const slowNoblesse = evaluateTimeline(slowNoblesseProject);
    const slowNoblesseSum = slowNoblesse.points
      .filter(p => p.id === bennettHitId || p.id === jeanHitId)
      .reduce((sum, p) => sum + (p.value ?? 0), 0);
    expectRelClose(noblesseFast.score, slowNoblesseSum, 'swapped Noblesse 4pc buff sync sum');

    // Verify Noblesse 4pc actually increased Jean's hit compared to Glad 4pc
    const jeanGlad = slowGlad.points.find(p => p.id === jeanHitId)!.value!;
    const jeanNoblesse = slowNoblesse.points.find(p => p.id === jeanHitId)!.value!;
    expect(jeanNoblesse).toBeGreaterThan(jeanGlad);
  }, 15000);

  it('enforces static panel constraints excluding temporary timeline buffs (matching resolveEquipmentPanel)', async () => {
    const [bennett, glad, mainTable] = await Promise.all([
      makeBuild('bennett', 'aquilafavonia'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);

    const pieces: FastArtifactPiece[] = [
      makePiece(mainTable, 's-fl', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 's-pl', glad.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 's-sa', glad.id, 'sands', 'energyRecharge', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 's-go', glad.id, 'goblet', 'pyroBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 's-ci', glad.id, 'circlet', 'critRate', [{ stat: 'energyRecharge', value: 0.11 }]),
    ];
    bennett.sets = [glad];
    bennett.artifacts = toBuildArtifacts(pieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.buffs = [];
    const bennettId = addActorFromBuild(project, bennett);
    const burstId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const hitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    spawnBuffsForRecords(project, [burstId]);

    const staticHandle = createFastArtifactEvaluator({
      project,
      actorId: bennettId,
      recordIds: [hitId],
      candidateSets: [glad],
      panelConstraintMode: 'static',
    })!;
    const hitHandle = createFastArtifactEvaluator({
      project,
      actorId: bennettId,
      recordIds: [hitId],
      candidateSets: [glad],
      panelConstraintMode: 'hit',
    })!;

    const staticCombo = staticHandle.prepareSetCombo({ [glad.id]: 4 })!;
    const hitCombo = hitHandle.prepareSetCombo({ [glad.id]: 4 })!;

    const vec = new Float64Array(staticHandle.statKeys.length);
    const idxByKey = new Map(staticHandle.statKeys.map((k, i) => [k, i]));
    for (const p of pieces) {
      vec[idxByKey.get(p.mainStat)!] += p.mainValue;
      for (const s of p.substats) vec[idxByKey.get(s.stat)!] += s.value;
    }

    const staticPanel = staticCombo.readPanel(vec);
    const hitPanel = hitCombo.readPanel(vec);
    const refEquipmentPanel = resolveEquipmentPanel(bennett);

    expectRelClose(staticPanel.attack, refEquipmentPanel.stats.attack!, 'static ATK matches resolveEquipmentPanel');
    expectRelClose(staticPanel.energyRecharge, refEquipmentPanel.stats.energyRecharge!, 'static ER matches resolveEquipmentPanel');
    expect(hitPanel.attack).toBeGreaterThan(staticPanel.attack + 500);

    // A threshold between static ATK and Bennett-Q-buffed ATK must FAIL in static mode and PASS in hit mode
    const midThreshold = (staticPanel.attack + hitPanel.attack) / 2;
    expect(staticCombo.evaluatePieces(pieces, { minAttack: midThreshold }).pass).toBe(false);
    expect(hitCombo.evaluatePieces(pieces, { minAttack: midThreshold }).pass).toBe(true);
  });

  it('derives fixed 4pc, 2+2pc, 2pc, and rainbow set constraints from existing builds via inferFixedSetConstraint', async () => {
    const [bennett, glad, shime, emblem, noblesse, mainTable] = await Promise.all([
      makeBuild('bennett', 'aquilafavonia'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);

    const buildWithSets = (setIds: [string, string, string, string, string]): Build => {
      const pieces = SLOTS.map((slot, i) => makePiece(mainTable, `p-${i}`, setIds[i], slot, DEFAULT_MAIN_BY_SLOT[slot], []));
      return {
        ...bennett,
        sets: [glad, shime, emblem, noblesse],
        artifacts: toBuildArtifacts(pieces),
      };
    };

    expect(inferFixedSetConstraint(buildWithSets([glad.id, glad.id, glad.id, glad.id, shime.id]))).toEqual({
      mode: 'set4',
      setId: glad.id,
    });
    expect(inferFixedSetConstraint(buildWithSets([shime.id, glad.id, shime.id, glad.id, emblem.id]))).toEqual({
      mode: 'set22',
      pairs: [[glad.id, shime.id]],
    });
    expect(inferFixedSetConstraint(buildWithSets([emblem.id, emblem.id, glad.id, shime.id, noblesse.id]))).toEqual({
      mode: 'set2',
      setId: emblem.id,
    });
    expect(inferFixedSetConstraint(buildWithSets([glad.id, shime.id, emblem.id, noblesse.id, 'other']))).toEqual({
      mode: 'any',
    });
  });

  it('matches optimizeArtifacts exactly in degenerate single-actor mode', async () => {
    const [jean, glad, shime, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactMain(),
    ]);
    const basePieces = SLOTS.map((slot, i) =>
      makePiece(mainTable, `base-${i}`, glad.id, slot, slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : 'attackPercent', []),
    );
    jean.sets = [glad];
    jean.artifacts = toBuildArtifacts(basePieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const actorId = addActorFromBuild(project, jean);
    const hitId = addSkillHit(project, actorId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const inventory: FastArtifactPiece[] = [
      makePiece(mainTable, 'fl-1', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.1 }, { stat: 'critDamage', value: 0.2 }]),
      makePiece(mainTable, 'fl-2', glad.id, 'flower', 'hp', [{ stat: 'attackPercent', value: 0.05 }]),
      makePiece(mainTable, 'pl-1', glad.id, 'plume', 'attack', [{ stat: 'critRate', value: 0.09 }, { stat: 'critDamage', value: 0.18 }]),
      makePiece(mainTable, 'sa-1', glad.id, 'sands', 'attackPercent', [{ stat: 'critDamage', value: 0.21 }]),
      makePiece(mainTable, 'go-1', glad.id, 'goblet', 'anemoBonus', [{ stat: 'critRate', value: 0.07 }]),
      makePiece(mainTable, 'ci-1', shime.id, 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.12 }]),
      makePiece(mainTable, 'ci-2', glad.id, 'circlet', 'critRate', [{ stat: 'critDamage', value: 0.1 }]),
    ];

    const single = optimizeArtifacts({
      project,
      actorId,
      recordIds: [hitId],
      candidateSets: [glad, shime],
      inventory,
      setConstraint: { mode: 'set4', setId: glad.id },
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });
    const team = optimizeTeamArtifacts({
      project,
      actors: [{ actorId }],
      recordIds: [hitId],
      candidateSets: [glad, shime],
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });

    expect(single.status).toBe('completed');
    expect(team.status).toBe('completed');
    expect(team.resolvedConstraints[actorId]).toEqual({ mode: 'set4', setId: glad.id });
    expect(team.candidates.length).toBe(single.candidates.length);
    for (let i = 0; i < single.candidates.length; i++) {
      expectRelClose(team.candidates[i].score, single.candidates[i].score, `single-actor parity #${i}`);
      expect(team.candidates[i].actors[0].pieces.map(p => p.id)).toEqual(single.candidates[i].pieces.map(p => p.id));
    }
  });

  it('jointly optimizes Bennett + Kazuha with fixed existing 4pc sets, cross-actor EM A4 synergy, static constraints, and zero piece overlap', async () => {
    const [bennett, kazuha, crimson, vv, mainTable] = await Promise.all([
      makeBuild('bennett', 'primordialjadecutter'),
      makeBuild('kaedeharakazuha', 'ironsting'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('viridescentvenerer'),
      getArtifactMain(),
    ]);

    // Existing team builds: Bennett on Crimson 4pc, Kazuha on VV 4pc
    bennett.sets = [crimson];
    bennett.artifacts = toBuildArtifacts(SLOTS.map((slot, i) =>
      makePiece(mainTable, `init-b-${i}`, crimson.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    ));
    kazuha.sets = [vv];
    kazuha.artifacts = toBuildArtifacts(SLOTS.map((slot, i) =>
      makePiece(mainTable, `init-k-${i}`, vv.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    ));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const bennettId = addActorFromBuild(project, bennett);
    const kazuhaId = addActorFromBuild(project, kazuha);

    // Kazuha A4 Pyro DMG% buff window (scales with Kazuha EM) covers Bennett's hit at t=1500ms
    project.buffs = [
      {
        id: 'buff-kz-a4-pyro',
        actorId: kazuhaId,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
    ];
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    const kazuhaHitId = addSkillHit(project, kazuhaId, 'kaedeharakazuha.skill', 0, 600, { crit: 'expected', reaction: 'none' });

    const inventory: FastArtifactPiece[] = [
      // Crimson pieces for Bennett
      makePiece(mainTable, 'cw-fl-1', crimson.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.1 }, { stat: 'critDamage', value: 0.2 }]),
      makePiece(mainTable, 'cw-pl-1', crimson.id, 'plume', 'attack', [{ stat: 'critRate', value: 0.09 }, { stat: 'critDamage', value: 0.18 }]),
      makePiece(mainTable, 'cw-sa-1', crimson.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.08 }, { stat: 'critDamage', value: 0.16 }]),
      makePiece(mainTable, 'cw-go-1', crimson.id, 'goblet', 'pyroBonus', [{ stat: 'critDamage', value: 0.15 }]),
      makePiece(mainTable, 'cw-ci-1', crimson.id, 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.1 }]),

      // VV pieces for Kazuha: high-EM build (boosts Bennett via A4!) vs low-EM crit build
      makePiece(mainTable, 'vv-fl-em', vv.id, 'flower', 'hp', [{ stat: 'elementalMastery', value: 84 }, { stat: 'energyRecharge', value: 0.11 }]),
      makePiece(mainTable, 'vv-fl-cr', vv.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.03 }, { stat: 'critDamage', value: 0.07 }]),
      makePiece(mainTable, 'vv-pl-em', vv.id, 'plume', 'attack', [{ stat: 'elementalMastery', value: 78 }, { stat: 'energyRecharge', value: 0.11 }]),
      makePiece(mainTable, 'vv-sa-em', vv.id, 'sands', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.16 }]),
      makePiece(mainTable, 'vv-sa-atk', vv.id, 'sands', 'attackPercent', [{ stat: 'energyRecharge', value: 0.16 }]),
      makePiece(mainTable, 'vv-go-em', vv.id, 'goblet', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
      makePiece(mainTable, 'vv-go-anemo', vv.id, 'goblet', 'anemoBonus', [{ stat: 'energyRecharge', value: 0.12 }]),
      makePiece(mainTable, 'vv-ci-em', vv.id, 'circlet', 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
      makePiece(mainTable, 'vv-ci-cr', vv.id, 'circlet', 'critRate', [{ stat: 'energyRecharge', value: 0.12 }]),

      // Contested off-piece flower with both high EM and strong Crit (within valid 5-star +20 roll budget)
      makePiece(mainTable, 'off-fl-god', 'wanderingtroupe', 'flower', 'hp', [
        { stat: 'elementalMastery', value: 63 },
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'energyRecharge', value: 0.058 },
      ]),
    ];

    // Focus ONLY on Bennett's hit so Kazuha's ONLY contribution is A4 EM -> Pyro DMG%
    const res = optimizeTeamArtifacts({
      project,
      actors: [
        { actorId: bennettId, statConstraints: { minCritRate: 0.5 } },
        { actorId: kazuhaId, statConstraints: { minEnergyRecharge: 1.4 } },
      ],
      recordIds: [bennettHitId],
      candidateSets: [crimson, vv],
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 5,
    });

    expect(res.status).toBe('completed');
    expect(res.resolvedConstraints[bennettId]).toEqual({ mode: 'set4', setId: crimson.id });
    expect(res.resolvedConstraints[kazuhaId]).toEqual({ mode: 'set4', setId: vv.id });
    expect(res.candidates.length).toBeGreaterThan(0);

    // Every candidate must satisfy strict disjointness and per-actor static constraints
    for (const cand of res.candidates) {
      const allIds = cand.actors.flatMap(a => a.pieces.map(p => p.id));
      expect(allIds.length).toBe(10);
      expect(new Set(allIds).size).toBe(10);
      expect(cand.actors[0].panel.critRate).toBeGreaterThanOrEqual(0.5 - 1e-9);
      expect(cand.actors[1].panel.energyRecharge).toBeGreaterThanOrEqual(1.4 - 1e-9);
    }

    // Kazuha MUST pick full EM main stats (sands/goblet/circlet) to maximize Bennett's A4 Pyro DMG%
    const best = res.candidates[0];
    const kazuhaChosenIds = new Set(best.actors[1].pieces.map(p => p.id));
    expect(kazuhaChosenIds.has('vv-sa-em')).toBe(true);
    expect(kazuhaChosenIds.has('vv-go-em')).toBe(true);
    expect(kazuhaChosenIds.has('vv-ci-em')).toBe(true);

    // Verify top team candidate matches full evaluateTimeline within 1e-9
    const verifyProject: Project = structuredClone(project);
    for (const actorChoice of best.actors) {
      const actor = verifyProject.candidate.actors.find(a => a.id === actorChoice.actorId)!;
      actor.build = {
        ...actor.build!,
        sets: resolveSetsForPieces(actorChoice.pieces, [crimson, vv]),
        artifacts: toBuildArtifacts(actorChoice.pieces),
      };
    }
    const slow = evaluateTimeline(verifyProject);
    const slowVal = slow.points.find(p => p.id === bennettHitId)!.value!;
    expectRelClose(best.score, slowVal, 'team joint optimal matches evaluateTimeline');

    // Also verify createFastTeamArtifactEvaluator matches multi-hit sum (Bennett + Kazuha hits)
    const teamHandle = createFastTeamArtifactEvaluator({
      project,
      actorIds: [bennettId, kazuhaId],
      recordIds: [bennettHitId, kazuhaHitId],
      candidateSets: [crimson, vv],
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
    })!;
    const teamEval = teamHandle.prepareTeamSetCombos({
      [bennettId]: { [crimson.id]: 4 },
      [kazuhaId]: { [vv.id]: 4 },
    })!;
    const fastBoth = teamEval.evaluateTeamPieces([best.actors[0].pieces, best.actors[1].pieces]);
    const slowBoth = slow.points
      .filter(p => p.id === bennettHitId || p.id === kazuhaHitId)
      .reduce((sum, p) => sum + (p.value ?? 0), 0);
    expect(fastBoth.pass).toBe(true);
    expectRelClose(fastBoth.score, slowBoth, 'createFastTeamArtifactEvaluator multi-hit sum parity');
  });

  it('finds exact disjoint optimum under severe same-set piece contention between two actors', async () => {
    const [jean, bennett, glad, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      makeBuild('bennett', 'aquilafavonia'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);
    const initPieces = SLOTS.map((slot, i) =>
      makePiece(mainTable, `init-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    );
    jean.sets = [glad];
    jean.artifacts = toBuildArtifacts(initPieces);
    bennett.sets = [glad];
    bennett.artifacts = toBuildArtifacts(initPieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const bennettId = addActorFromBuild(project, bennett);

    // 3 Jean hits vs 1 Bennett hit -> Jean benefits more from the superior Glad pieces!
    const h1 = addSkillHit(project, jeanId, 'jean.skill', 0, 500, { crit: 'expected', reaction: 'none' });
    const h2 = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const h3 = addSkillHit(project, jeanId, 'jean.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    const h4 = addSkillHit(project, bennettId, 'bennett.skill', 0, 2000, { crit: 'expected', reaction: 'none' });
    const targetIds = [h1, h2, h3, h4];

    // Exactly 10 Gladiator pieces (2 per slot: 1 strong, 1 weak) -> both actors MUST split all 10 pieces disjointly!
    const strong: FastArtifactPiece[] = [
      makePiece(mainTable, 'strong-fl', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }]),
      makePiece(mainTable, 'strong-pl', glad.id, 'plume', 'attack', [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }]),
      makePiece(mainTable, 'strong-sa', glad.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.12 }, { stat: 'critDamage', value: 0.24 }]),
      makePiece(mainTable, 'strong-go', glad.id, 'goblet', 'attackPercent', [{ stat: 'critRate', value: 0.12 }, { stat: 'critDamage', value: 0.24 }]),
      makePiece(mainTable, 'strong-ci', glad.id, 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.14 }, { stat: 'attackPercent', value: 0.15 }]),
    ];
    const weak: FastArtifactPiece[] = [
      makePiece(mainTable, 'weak-fl', glad.id, 'flower', 'hp', [{ stat: 'defense', value: 20 }]),
      makePiece(mainTable, 'weak-pl', glad.id, 'plume', 'attack', [{ stat: 'defense', value: 20 }]),
      makePiece(mainTable, 'weak-sa', glad.id, 'sands', 'attackPercent', [{ stat: 'defense', value: 20 }]),
      makePiece(mainTable, 'weak-go', glad.id, 'goblet', 'attackPercent', [{ stat: 'defense', value: 20 }]),
      makePiece(mainTable, 'weak-ci', glad.id, 'circlet', 'critRate', [{ stat: 'defense', value: 20 }]),
    ];
    const inventory = [...strong, ...weak];

    // Exact brute-force over all 2^5 = 32 disjoint splits
    const teamHandle = createFastTeamArtifactEvaluator({
      project,
      actorIds: [jeanId, bennettId],
      recordIds: targetIds,
      candidateSets: [glad],
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
    })!;
    const teamEval = teamHandle.prepareTeamSetCombos({
      [jeanId]: { [glad.id]: 4 },
      [bennettId]: { [glad.id]: 4 },
    })!;
    let bruteBest = -Infinity;
    for (let mask = 0; mask < 32; mask++) {
      const jeanSet: FastArtifactPiece[] = [];
      const bennettSet: FastArtifactPiece[] = [];
      for (let s = 0; s < 5; s++) {
        if ((mask & (1 << s)) !== 0) {
          jeanSet.push(strong[s]);
          bennettSet.push(weak[s]);
        } else {
          jeanSet.push(weak[s]);
          bennettSet.push(strong[s]);
        }
      }
      const ev = teamEval.evaluateTeamPieces([jeanSet, bennettSet]);
      if (ev.pass && ev.score > bruteBest) bruteBest = ev.score;
    }

    // Notice Bennett is listed FIRST so forward greedy would naively try giving strong pieces to Bennett first;
    // Phase 2 disjoint BnB must still discover the globally optimal split (giving strong pieces to Jean)!
    const res = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: bennettId }, { actorId: jeanId }],
      recordIds: targetIds,
      candidateSets: [glad],
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 5,
    });

    expect(res.status).toBe('completed');
    expect(res.candidates.length).toBeGreaterThan(0);
    for (const cand of res.candidates) {
      const ids = cand.actors.flatMap(a => a.pieces.map(p => p.id));
      expect(new Set(ids).size).toBe(10);
    }
    expectRelClose(res.candidates[0].score, bruteBest, 'disjoint team BnB finds global optimum despite actor order');
  });

  it('evaluates exact active 2pc/4pc bonuses under set2 and any constraints in both single and team optimizers', async () => {
    const [jean, bennett, emblem, glad, shime, noblesse, vv, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      makeBuild('bennett', 'aquilafavonia'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('noblesseoblige'),
      getArtifactSet('viridescentvenerer'),
      getArtifactMain(),
    ]);

    // Jean currently wears 2pc Emblem + 3 distinct rainbow; Bennett wears 5 distinct rainbow -> set2 & any presets.
    jean.sets = [emblem, noblesse, vv, glad];
    jean.artifacts = toBuildArtifacts([
      makePiece(mainTable, 'j-init-0', emblem.id, 'flower', 'hp', []),
      makePiece(mainTable, 'j-init-1', emblem.id, 'plume', 'attack', []),
      makePiece(mainTable, 'j-init-2', noblesse.id, 'sands', 'attackPercent', []),
      makePiece(mainTable, 'j-init-3', vv.id, 'goblet', 'attackPercent', []),
      makePiece(mainTable, 'j-init-4', glad.id, 'circlet', 'critRate', []),
    ]);
    const rainbowSetIds = [emblem.id, glad.id, shime.id, noblesse.id, vv.id] as const;
    bennett.sets = [emblem, glad, shime, noblesse, vv];
    bennett.artifacts = toBuildArtifacts(SLOTS.map((slot, i) =>
      makePiece(mainTable, `b-init-${i}`, rainbowSetIds[i], slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    ));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const bennettId = addActorFromBuild(project, bennett);
    const jeanHitId = addSkillHit(project, jeanId, 'jean.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 2000, { crit: 'expected', reaction: 'none' });

    const allSets = [emblem, glad, shime, noblesse, vv];
    const inventory: FastArtifactPiece[] = [
      // Emblem pieces (2pc ER)
      makePiece(mainTable, 'em-fl', emblem.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'em-pl', emblem.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      // Glad pieces (2pc +18% ATK — same substats as rainbow pieces, so 2pc Glad MUST win and match evaluateTimeline!)
      makePiece(mainTable, 'gl-sa', glad.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'gl-go', glad.id, 'goblet', 'anemoBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'gl-fl', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'gl-pl', glad.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      // Shime pieces (2pc +18% ATK for Bennett under 'any')
      makePiece(mainTable, 'sh-sa', shime.id, 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'sh-go', shime.id, 'goblet', 'pyroBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'sh-ci', shime.id, 'circlet', 'critRate', [{ stat: 'critDamage', value: 0.14 }]),
      // Rainbow pieces (distinct sets / 'none')
      makePiece(mainTable, 'rb-sa', 'none', 'sands', 'attackPercent', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'rb-go', 'none', 'goblet', 'anemoBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'rb-ci', 'none', 'circlet', 'critDamage', [{ stat: 'critRate', value: 0.066 }]),
    ];

    // 1) Single-actor set2: Jean must activate Emblem 2pc + Glad 2pc and match evaluateTimeline & resolveEquipmentPanel
    const set2Res = optimizeArtifacts({
      project,
      actorId: jeanId,
      recordIds: [jeanHitId],
      candidateSets: allSets,
      inventory,
      setConstraint: { mode: 'set2', setId: emblem.id },
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });
    expect(set2Res.status).toBe('completed');
    const set2Best = set2Res.candidates[0];
    expect(set2Best.setCounts[emblem.id]).toBe(2);
    expect(set2Best.setCounts[glad.id]).toBe(2);

    const set2VerifyProject: Project = structuredClone(project);
    const set2Jean = set2VerifyProject.candidate.actors.find(a => a.id === jeanId)!;
    set2Jean.build = {
      ...set2Jean.build!,
      sets: resolveSetsForPieces(set2Best.pieces, allSets),
      artifacts: toBuildArtifacts(set2Best.pieces),
    };
    const set2Slow = evaluateTimeline(set2VerifyProject);
    const set2RefPanel = resolveEquipmentPanel(set2Jean.build);
    expectRelClose(set2Best.score, set2Slow.points.find(p => p.id === jeanHitId)!.value!, 'set2 exact active-set score');
    expectRelClose(set2Best.panel.attack, set2RefPanel.stats.attack!, 'set2 exact active-set static ATK');
    expectRelClose(set2Best.panel.energyRecharge, set2RefPanel.stats.energyRecharge!, 'set2 exact active-set static ER');

    // 2) Team optimization with fixed-existing-sets (Jean -> set2, Bennett -> any)
    const teamRes = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: jeanId }, { actorId: bennettId }],
      recordIds: [jeanHitId, bennettHitId],
      candidateSets: allSets,
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });
    expect(teamRes.status).toBe('completed');
    expect(teamRes.resolvedConstraints[jeanId]).toEqual({ mode: 'set2', setId: emblem.id });
    expect(teamRes.resolvedConstraints[bennettId]).toEqual({ mode: 'any' });

    const teamBest = teamRes.candidates[0];
    const teamVerifyProject: Project = structuredClone(project);
    for (const actorChoice of teamBest.actors) {
      const actor = teamVerifyProject.candidate.actors.find(a => a.id === actorChoice.actorId)!;
      actor.build = {
        ...actor.build!,
        sets: resolveSetsForPieces(actorChoice.pieces, allSets),
        artifacts: toBuildArtifacts(actorChoice.pieces),
      };
      const refPanel = resolveEquipmentPanel(actor.build);
      expectRelClose(actorChoice.panel.attack, refPanel.stats.attack!, `team set2/any panel ATK (${actorChoice.actorId})`);
    }
    const teamSlow = evaluateTimeline(teamVerifyProject);
    const teamSlowSum = teamSlow.points
      .filter(p => p.id === jeanHitId || p.id === bennettHitId)
      .reduce((sum, p) => sum + (p.value ?? 0), 0);
    expectRelClose(teamBest.score, teamSlowSum, 'team set2/any exact active-set sum');
  });

  it('reads synchronized team panels in hit mode, handles null crit/reaction defaults, and preserves protected yield builds past pool limit', async () => {
    const [bennett, kazuha, glad, vv, mainTable] = await Promise.all([
      makeBuild('bennett', 'aquilafavonia'),
      makeBuild('kaedeharakazuha', 'ironsting'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('viridescentvenerer'),
      getArtifactMain(),
    ]);
    bennett.sets = [glad];
    bennett.artifacts = toBuildArtifacts(SLOTS.map((slot, i) =>
      makePiece(mainTable, `h-b-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    ));
    kazuha.sets = [vv];
    kazuha.artifacts = toBuildArtifacts(SLOTS.map((slot, i) =>
      makePiece(mainTable, `h-k-${i}`, vv.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    ));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.buffs = [];
    const bennettId = addActorFromBuild(project, bennett);
    const kazuhaId = addActorFromBuild(project, kazuha);

    // Kazuha hits at t=200ms BEFORE Bennett Q at t=1000ms; Bennett hits at t=1500ms AFTER Bennett Q.
    const kazuhaHitId = addSkillHit(project, kazuhaId, 'kaedeharakazuha.skill', 0, 200, { crit: null, reaction: null });
    const burstId = addSkillAction(project, bennettId, 'bennett.burst', 1000);
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1500, { crit: null, reaction: null });
    spawnBuffsForRecords(project, [burstId]);

    // 1) Fast evaluator without forceCritMode must evaluate null crit/reaction identically to evaluateTimeline
    const fastNullHandle = createFastArtifactEvaluator({
      project,
      actorId: bennettId,
      recordIds: [kazuhaHitId, bennettHitId],
      candidateSets: [glad, vv],
      panelConstraintMode: 'hit',
    })!;
    expect(fastNullHandle).not.toBeNull();
    const fastNullCombo = fastNullHandle.prepareSetCombo({ [glad.id]: 4 })!;
    const bennettBasePieces = SLOTS.map((slot, i) =>
      makePiece(mainTable, `h-b-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    );
    const nullFast = fastNullCombo.evaluatePieces(bennettBasePieces);
    expect(nullFast.pass).toBe(true);
    const slowNull = evaluateTimeline(project);
    const slowNullSum = slowNull.points
      .filter(p => p.id === kazuhaHitId || p.id === bennettHitId)
      .reduce((sum, p) => sum + (p.value ?? 0), 0);
    expectRelClose(nullFast.score, slowNullSum, 'null crit/reaction defaults match evaluateTimeline');

    // 2) In hit mode with [kazuhaHitId, bennettHitId] order, Bennett's hit panel must be anchored to bennettHitId (with Q ATK buff!)
    const hitModeTeam = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: bennettId }, { actorId: kazuhaId }],
      recordIds: [kazuhaHitId, bennettHitId],
      candidateSets: [glad, vv],
      inventory: [
        ...bennettBasePieces,
        ...SLOTS.map((slot, i) => makePiece(mainTable, `h-k-${i}`, vv.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [])),
      ],
      setPreset: 'fixed-existing-sets',
      panelConstraintMode: 'hit',
      topK: 2,
    });
    expect(hitModeTeam.status).toBe('completed');
    const bennettSlowPanel = slowNull.points.find(p => p.id === bennettHitId)!.real!.panel.stats;
    const kazuhaSlowPanel = slowNull.points.find(p => p.id === kazuhaHitId)!.real!.panel.stats;
    expectRelClose(hitModeTeam.candidates[0].actors[0].panel.attack, bennettSlowPanel.attack!, 'Bennett hit-mode panel anchored to Bennett hit');
    expectRelClose(hitModeTeam.candidates[0].actors[1].panel.attack, kazuhaSlowPanel.attack!, 'Kazuha hit-mode panel anchored to Kazuha hit');

    // 3) Pool truncation protection: >32 contending combinations sharing 1 god flower must NOT drop the lower-scoring disjoint fallback!
    const contendProject = createEmptyProject();
    contendProject.enemy = defaultEnemy();
    const a1 = addActorFromBuild(contendProject, bennett);
    const a2 = addActorFromBuild(contendProject, { ...bennett, sets: [glad] });
    const ah1 = addSkillHit(contendProject, a1, 'bennett.skill', 0, 500, { crit: 'expected', reaction: 'none' });
    const ah2 = addSkillHit(contendProject, a2, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    // Only 2 flowers total (1 god, 1 weak), plus 4 plumes x 4 sands x 2 goblets x 2 circlets = 64 combinations using the god flower!
    const contendInventory: FastArtifactPiece[] = [
      makePiece(mainTable, 'c-fl-god', glad.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }]),
      makePiece(mainTable, 'c-fl-weak', glad.id, 'flower', 'hp', [{ stat: 'defense', value: 16 }]),
      ...Array.from({ length: 4 }, (_, i) =>
        makePiece(mainTable, `c-pl-${i}`, glad.id, 'plume', 'attack', [{ stat: 'critRate', value: 0.03 + i * 0.02 }]),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        makePiece(mainTable, `c-sa-${i}`, glad.id, 'sands', 'attackPercent', [{ stat: 'critDamage', value: 0.06 + i * 0.04 }]),
      ),
      makePiece(mainTable, 'c-go-0', glad.id, 'goblet', 'pyroBonus', [{ stat: 'critRate', value: 0.06 }]),
      makePiece(mainTable, 'c-go-1', glad.id, 'goblet', 'pyroBonus', [{ stat: 'critRate', value: 0.03 }]),
      makePiece(mainTable, 'c-ci-0', glad.id, 'circlet', 'critRate', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'c-ci-1', glad.id, 'circlet', 'critRate', [{ stat: 'critDamage', value: 0.07 }]),
    ];

    const contendRes = optimizeTeamArtifacts({
      project: contendProject,
      actors: [{ actorId: a1 }, { actorId: a2 }],
      recordIds: [ah1, ah2],
      candidateSets: [glad],
      inventory: contendInventory,
      setPreset: 'fixed-existing-sets',
      perActorPoolSize: 40, // triggers >maxPoolPerCombo truncation pressure
      topK: 3,
    });
    expect(contendRes.status).toBe('completed');
    expect(contendRes.candidates.length).toBeGreaterThan(0);
    for (const cand of contendRes.candidates) {
      const ids = cand.actors.flatMap(a => a.pieces.map(p => p.id));
      expect(new Set(ids).size).toBe(10);
    }

    // 4) Abort signal stops search cleanly
    const abortedRes = optimizeTeamArtifacts({
      project: contendProject,
      actors: [{ actorId: a1 }, { actorId: a2 }],
      recordIds: [ah1, ah2],
      candidateSets: [glad],
      inventory: contendInventory,
      shouldAbort: () => true,
    });
    expect(abortedRes.status).toBe('aborted');
  });

  it('honors shielded stateOverrides, hit.elementBy absorption, and Raiden burst applyHitInputDefaults in fast-evaluator', async () => {
    const [jean, kazuha, raiden, bolide, mainTable] = await Promise.all([
      makeBuild('jean', 'favoniussword'),
      makeBuild('kaedeharakazuha', 'ironsting'),
      makeBuild('raidenshogun', 'favoniuslance'),
      getArtifactSet('retracingbolide'),
      getArtifactMain(),
    ]);

    const bolidePieces: FastArtifactPiece[] = [
      makePiece(mainTable, 'bol-fl', bolide.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'bol-pl', bolide.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'bol-sa', bolide.id, 'sands', 'attackPercent', []),
      makePiece(mainTable, 'bol-go', bolide.id, 'goblet', 'physicalBonus', []),
      makePiece(mainTable, 'bol-ci', bolide.id, 'circlet', 'critRate', []),
    ];
    jean.sets = [bolide];
    jean.artifacts = toBuildArtifacts(bolidePieces);

    const project = createEmptyProject();
    project.enemy = {
      ...defaultEnemy(),
      resistances: { ...defaultEnemy().resistances, pyro: 0.5, hydro: 0.1 },
    };
    const jeanId = addActorFromBuild(project, jean);
    const kazuhaId = addActorFromBuild(project, kazuha);
    const raidenId = addActorFromBuild(project, raiden);

    const jeanNormalId = addSkillHit(project, jeanId, 'jean.normal', 0, 500, { crit: 'expected', reaction: 'none' });
    const kazuhaBurstCastId = addSkillAction(project, kazuhaId, 'kaedeharakazuha.burst', 1000);
    project.timeline.find(entry => entry.id === kazuhaBurstCastId)!.facts = {
      absorbedElement: { value: { kind: 'enum', value: 'pyro' }, provenance: 'explicit', sourceRefs: [] },
    };
    const absorbedHitIdx = kazuha.character.talents
      .find(t => t.id === 'kaedeharakazuha.burst')!
      .hits.findIndex(h => h.id === 'kaedeharakazuha.burst.param3');
    const kazuhaAbsorbedId = addSkillHit(project, kazuhaId, 'kaedeharakazuha.burst', absorbedHitIdx, 1500, {
      crit: 'expected',
      reaction: 'none',
    });
    project.timeline.find(entry => entry.id === kazuhaAbsorbedId)!.derivedFrom = {
      actionRecordId: kazuhaBurstCastId,
      slotKey: 'hit:0',
      ordinal: 0,
    };
    const raidenBurstId = addSkillHit(project, raidenId, 'raidenshogun.burst', 0, 2000, {
      crit: 'expected',
      reaction: 'none',
    });
    project.stateOverrides = [
      { id: 'bolide-shield', actor: jeanId, stateKey: 'shielded', startMs: 0, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];

    const slowEval = evaluateTimeline(project);
    const slowTotal = [jeanNormalId, kazuhaAbsorbedId, raidenBurstId]
      .reduce((sum, id) => sum + slowEval.points.find(p => p.id === id)!.value!, 0);

    const handle = createFastArtifactEvaluator({
      project,
      actorId: jeanId,
      recordIds: [jeanNormalId, kazuhaAbsorbedId, raidenBurstId],
      candidateSets: [bolide],
      panelConstraintMode: 'static',
    })!;
    expect(handle).not.toBeNull();
    const combo = handle.prepareSetCombo({ [bolide.id]: 4 })!;
    expect(combo).not.toBeNull();
    const fastRes = combo.evaluatePieces(bolidePieces);
    expect(fastRes.pass).toBe(true);
    expectRelClose(fastRes.score, slowTotal, 'stateOverrides + absorption + Raiden burst defaults');
  });

  it('excludes offPanel effects from static panels and non-anchor hit panels matching resolveEquipmentPanel', async () => {
    const [kaeya, rosaria, blizzard, mainTable] = await Promise.all([
      makeBuild('kaeya', 'favoniussword'),
      makeBuild('rosaria', 'favoniuslance'),
      getArtifactSet('blizzardstrayer'),
      getArtifactMain(),
    ]);

    const pieces: FastArtifactPiece[] = [
      makePiece(mainTable, 'bliz-fl', blizzard.id, 'flower', 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece(mainTable, 'bliz-pl', blizzard.id, 'plume', 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece(mainTable, 'bliz-sa', blizzard.id, 'sands', 'attackPercent', []),
      makePiece(mainTable, 'bliz-go', blizzard.id, 'goblet', 'cryoBonus', []),
      makePiece(mainTable, 'bliz-ci', blizzard.id, 'circlet', 'critDamage', []),
    ];
    kaeya.sets = [blizzard];
    kaeya.artifacts = toBuildArtifacts(pieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const kaeyaId = addActorFromBuild(project, kaeya);
    const rosariaId = addActorFromBuild(project, rosaria);
    // Full 4-member team activates Cryo Resonance (offPanel: true).
    project.candidate.actors.push({ id: 'fill-geo', element: 'geo', inputs: {} });
    project.candidate.actors.push({ id: 'fill-anemo', element: 'anemo', inputs: {} });
    const hitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 500, {
      crit: 'expected',
      reaction: 'none',
      facts: [
        {
          subject: { kind: 'target', id: 'target' },
          values: {
            'aura.cryo': { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] },
          },
        },
      ],
    });

    const refKaeyaPanel = resolveEquipmentPanel(kaeya);
    const refRosariaPanel = resolveEquipmentPanel(rosaria);

    const teamStatic = createFastTeamArtifactEvaluator({
      project,
      actorIds: [kaeyaId, rosariaId],
      recordIds: [hitId],
      candidateSets: [blizzard],
      panelConstraintMode: 'static',
    })!;
    const staticEval = teamStatic.prepareTeamSetCombos({
      [kaeyaId]: { [blizzard.id]: 4 },
      [rosariaId]: {},
    })!;
    const staticPanels = staticEval.readTeamPanels([
      (() => {
        const v = new Float64Array(teamStatic.statKeys.length);
        const idx = new Map(teamStatic.statKeys.map((k, i) => [k, i]));
        for (const p of pieces) {
          v[idx.get(p.mainStat)!] += p.mainValue;
          for (const s of p.substats) v[idx.get(s.stat)!] += s.value;
        }
        return v;
      })(),
      new Float64Array(teamStatic.statKeys.length),
    ]);
    expectRelClose(staticPanels[0].critRate, refKaeyaPanel.stats.critRate!, 'static panel excludes Blizzard 4pc + Cryo Resonance offPanel critRate');
    expectRelClose(staticPanels[1].critRate, refRosariaPanel.stats.critRate!, 'static panel excludes Cryo Resonance offPanel critRate for teammate');

    // In hit mode, Kaeya (anchor) receives offPanel critRate while non-anchor Rosaria (no hit in recordIds) excludes offPanel critRate.
    const teamHit = createFastTeamArtifactEvaluator({
      project,
      actorIds: [kaeyaId, rosariaId],
      recordIds: [hitId],
      candidateSets: [blizzard],
      panelConstraintMode: 'hit',
    })!;
    const hitEval = teamHit.prepareTeamSetCombos({
      [kaeyaId]: { [blizzard.id]: 4 },
      [rosariaId]: {},
    })!;
    const kaeyaVec = new Float64Array(teamHit.statKeys.length);
    const idx = new Map(teamHit.statKeys.map((k, i) => [k, i]));
    for (const p of pieces) {
      kaeyaVec[idx.get(p.mainStat)!] += p.mainValue;
      for (const s of p.substats) kaeyaVec[idx.get(s.stat)!] += s.value;
    }
    const hitPanels = hitEval.readTeamPanels([kaeyaVec, new Float64Array(teamHit.statKeys.length)]);
    expect(hitPanels[0].critRate).toBeGreaterThan(refKaeyaPanel.stats.critRate! + 0.3);
    expectRelClose(hitPanels[1].critRate, refRosariaPanel.stats.critRate!, 'non-anchor hit panel excludes offPanel critRate');
  });

  it('aborts promptly inside mode: any pattern building and exits infeasible early on undersized team inventory', async () => {
    const [jean, bennett, glad, shime, emblem, noblesse, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      makeBuild('bennett', 'aquilafavonia'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('shimenawasreminiscence'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    const allSets = [glad, shime, emblem, noblesse];
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const bennettId = addActorFromBuild(project, bennett);
    const jHit = addSkillHit(project, jeanId, 'jean.skill', 0, 500, { crit: 'expected', reaction: 'none' });
    const bHit = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });

    const multiSetInventory: FastArtifactPiece[] = allSets.flatMap(set =>
      SLOTS.map((slot, idx) =>
        makePiece(mainTable, `ab-${set.id}-${idx}`, set.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'critRate', value: 0.05 }]),
      ),
    );

    let checks = 0;
    const aborted = optimizeArtifacts({
      project,
      actorId: jeanId,
      recordIds: [jHit],
      candidateSets: allSets,
      inventory: multiSetInventory,
      setConstraint: { mode: 'any' },
      shouldAbort: () => {
        checks++;
        return checks >= 3;
      },
    });
    expect(aborted.status).toBe('aborted');
    expect(aborted.stats.patternCount).toBe(0);

    // Undersized inventory for 2 actors (only 1 flower in inventory) -> immediate infeasible with 0 evaluations.
    const oneFlowerInventory: FastArtifactPiece[] = [
      makePiece(mainTable, 'only-fl', glad.id, 'flower', 'hp', []),
      ...(['plume', 'sands', 'goblet', 'circlet'] as const).flatMap(slot => [
        makePiece(mainTable, `p1-${slot}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
        makePiece(mainTable, `p2-${slot}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
      ]),
    ];
    const infeasibleTeam = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: jeanId }, { actorId: bennettId }],
      recordIds: [jHit, bHit],
      candidateSets: [glad],
      inventory: oneFlowerInventory,
      setPreset: 'custom',
    });
    expect(infeasibleTeam.status).toBe('infeasible');
    expect(infeasibleTeam.stats.evaluated).toBe(0);
    expect(infeasibleTeam.stats.rounds).toBe(0);
  });

  it('finds exact disjoint optimum under 3-actor contention with monotonic progress', async () => {
    const [jean, bennett, rosaria, glad, mainTable] = await Promise.all([
      makeBuild('jean', 'primordialjadecutter'),
      makeBuild('bennett', 'aquilafavonia'),
      makeBuild('rosaria', 'primordialjadewingedspear'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);
    const initPieces = SLOTS.map((slot, i) =>
      makePiece(mainTable, `t3-init-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], []),
    );
    jean.sets = [glad];
    jean.artifacts = toBuildArtifacts(initPieces);
    bennett.sets = [glad];
    bennett.artifacts = toBuildArtifacts(initPieces);
    rosaria.sets = [glad];
    rosaria.artifacts = toBuildArtifacts(initPieces);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const jeanId = addActorFromBuild(project, jean);
    const bennettId = addActorFromBuild(project, bennett);
    const rosariaId = addActorFromBuild(project, rosaria);

    // 1 Bennett hit, 2 Rosaria hits, 3 Jean hits -> optimal tier order gives strong->Jean, med->Rosaria, weak->Bennett!
    const hB = addSkillHit(project, bennettId, 'bennett.skill', 0, 500, { crit: 'expected', reaction: 'none' });
    const hR1 = addSkillHit(project, rosariaId, 'rosaria.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const hR2 = addSkillHit(project, rosariaId, 'rosaria.skill', 0, 1200, { crit: 'expected', reaction: 'none' });
    const hJ1 = addSkillHit(project, jeanId, 'jean.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    const hJ2 = addSkillHit(project, jeanId, 'jean.skill', 0, 1800, { crit: 'expected', reaction: 'none' });
    const hJ3 = addSkillHit(project, jeanId, 'jean.skill', 0, 2100, { crit: 'expected', reaction: 'none' });
    const targetIds = [hB, hR1, hR2, hJ1, hJ2, hJ3];

    const tier1 = SLOTS.map((slot, i) =>
      makePiece(mainTable, `t1-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'critRate', value: 0.14 }, { stat: 'critDamage', value: 0.28 }]),
    );
    const tier2 = SLOTS.map((slot, i) =>
      makePiece(mainTable, `t2-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'critRate', value: 0.08 }, { stat: 'critDamage', value: 0.16 }]),
    );
    const tier3 = SLOTS.map((slot, i) =>
      makePiece(mainTable, `t3-${i}`, glad.id, slot, DEFAULT_MAIN_BY_SLOT[slot], [{ stat: 'defense', value: 18 }]),
    );
    const inventory = [...tier1, ...tier2, ...tier3];

    // Exact brute-force over all 6 permutations of (tier1, tier2, tier3) per-actor assignments
    const teamHandle = createFastTeamArtifactEvaluator({
      project,
      actorIds: [bennettId, rosariaId, jeanId],
      recordIds: targetIds,
      candidateSets: [glad],
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
    })!;
    const teamEval = teamHandle.prepareTeamSetCombos({
      [bennettId]: { [glad.id]: 4 },
      [rosariaId]: { [glad.id]: 4 },
      [jeanId]: { [glad.id]: 4 },
    })!;
    const tiers = [tier1, tier2, tier3];
    let bruteBest = -Infinity;
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        if (b === a) continue;
        const c = 3 - a - b;
        const ev = teamEval.evaluateTeamPieces([tiers[a], tiers[b], tiers[c]]);
        if (ev.pass && ev.score > bruteBest) bruteBest = ev.score;
      }
    }

    const ratios: number[] = [];
    // Put weakest actor (Bennett) first and strongest (Jean) last so greedy Round 1 gives Bennett tier1!
    const res = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: bennettId }, { actorId: rosariaId }, { actorId: jeanId }],
      recordIds: targetIds,
      candidateSets: [glad],
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
      onProgress: progress => ratios.push(progress.ratio),
    });

    expect(res.status).toBe('completed');
    expect(res.candidates.length).toBeGreaterThan(0);
    const allIds = res.candidates[0].actors.flatMap(a => a.pieces.map(p => p.id));
    expect(new Set(allIds).size).toBe(15);
    expectRelClose(res.candidates[0].score, bruteBest, '3-actor contention discovers exact disjoint optimum');

    for (let i = 1; i < ratios.length; i++) {
      expect(ratios[i]).toBeGreaterThanOrEqual(ratios[i - 1]);
    }
    expect(ratios.at(-1)).toBe(1);
  });

  it('keeps 4-actor heavy same-set contention bounded and finds 20 disjoint pieces cleanly', async () => {
    const [bennett, rosaria, jean, kazuha, glad, mainTable] = await Promise.all([
      makeBuild('bennett', 'favoniussword'),
      makeBuild('rosaria', 'favoniuslance'),
      makeBuild('jean', 'favoniussword'),
      makeBuild('kaedeharakazuha', 'ironsting'),
      getArtifactSet('gladiatorsfinale'),
      getArtifactMain(),
    ]);

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const a1 = addActorFromBuild(project, { ...bennett, sets: [glad] });
    const a2 = addActorFromBuild(project, { ...rosaria, sets: [glad] });
    const a3 = addActorFromBuild(project, { ...jean, sets: [glad] });
    const a4 = addActorFromBuild(project, { ...kazuha, sets: [glad] });

    const targetIds = [
      addSkillHit(project, a1, 'bennett.skill', 0, 500, { crit: 'expected', reaction: 'none' }),
      addSkillHit(project, a2, 'rosaria.skill', 0, 1000, { crit: 'expected', reaction: 'none' }),
      addSkillHit(project, a3, 'jean.skill', 0, 1500, { crit: 'expected', reaction: 'none' }),
      addSkillHit(project, a4, 'kaedeharakazuha.skill', 0, 2000, { crit: 'expected', reaction: 'none' }),
    ];

    // 5 pieces per slot all in the same 4pc set with descending quality -> heavy 4-actor contention
    const inventory: FastArtifactPiece[] = [];
    for (let tier = 0; tier < 5; tier++) {
      const bonus = Math.max(0, 4 - tier);
      for (let s = 0; s < SLOTS.length; s++) {
        const slot = SLOTS[s];
        inventory.push(
          makePiece(
            mainTable,
            `q4-t${tier}-${s}`,
            glad.id,
            slot,
            DEFAULT_MAIN_BY_SLOT[slot],
            bonus > 0
              ? [{ stat: 'critRate', value: 0.03 * bonus }, { stat: 'critDamage', value: 0.06 * bonus }]
              : [{ stat: 'defense', value: 16 }],
          ),
        );
      }
    }

    const res = optimizeTeamArtifacts({
      project,
      actors: [{ actorId: a1 }, { actorId: a2 }, { actorId: a3 }, { actorId: a4 }],
      recordIds: targetIds,
      candidateSets: [glad],
      inventory,
      setPreset: 'fixed-existing-sets',
      forceCritMode: 'expected',
      panelConstraintMode: 'static',
      topK: 3,
    });

    expect(res.status).toBe('completed');
    expect(res.candidates.length).toBeGreaterThan(0);
    for (const cand of res.candidates) {
      const pieceIds = cand.actors.flatMap(actor => actor.pieces.map(piece => piece.id));
      expect(new Set(pieceIds).size).toBe(20);
    }
    // Bounded protected pool keeps Phase 2 well away from combinatorial explosion.
    expect(res.stats.evaluated).toBeLessThan(150_000);
  });
});
