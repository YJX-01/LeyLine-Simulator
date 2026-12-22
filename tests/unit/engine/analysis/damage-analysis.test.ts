import { beforeAll, describe, expect, it } from 'vitest';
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
  elements,
  type Build,
  type CalculationBundle,
  type Enemy,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  computeCritBalance,
  computeEffectAttributions,
  computeMultiplierDiff,
  computeSubstatMarginalGains,
  createDamageAnalysisSession,
  evaluateDamage,
  evaluateTimeline,
  type EffectAttributionTarget,
} from '@leyline/engine';
import { selectCatalogHit } from '../../../helpers/catalog-calculation';
import {
  addActorFromBuild,
  addAttributeCapture,
  addSingleContributorReaction,
  addSkillAction,
  addSkillHit,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

const hilichurl: Enemy = {
  level: 90,
  resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'],
  defenseReduction: 0,
  defenseIgnore: 0,
};

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let reactionRules: CalculationBundle;

beforeAll(async () => {
  [artifactMain, buildSources, reactionRules] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
  ]);
});

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    setIds?: string[];
    artifacts?: Build['artifacts'];
    constellation?: number;
    refinement?: number;
  } = {},
): Promise<Build> {
  const [character, weapon, sets] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    Promise.all((options.setIds ?? []).map(id => getArtifactSet(id))),
  ]);
  return {
    kind: 'calculation-build',
    ...buildSources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    sets,
    artifacts: options.artifacts ?? [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: options.refinement ?? 1,
  };
}

function makeArtifact(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return {
    id,
    slot,
    setId,
    rarity: 5,
    level: 20,
    mainStat,
    substats,
    inventory: null,
    sourceRefs: [],
  };
}

describe('computeSubstatMarginalGains', () => {
  it('matches evaluateTimeline exactly and computes diminishing curves and equivalent ratios', async () => {
    const build = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.066 },
          { stat: 'critDamage', value: 0.14 },
        ]),
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'attackPercent', value: 0.099 },
        ]),
      ],
    });
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const actorId = addActorFromBuild(project, build);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 0, {
      crit: 'expected',
      reaction: 'none',
    });

    const timelineBaseline = evaluateTimeline(project).points.find(point => point.id === recordId)?.value ?? null;
    expect(timelineBaseline).not.toBeNull();

    const avgResult = computeSubstatMarginalGains(project, actorId, recordId, { tier: 'average' });
    expect(avgResult).not.toBeNull();
    expect(avgResult!.baseDamage).toBeCloseTo(timelineBaseline!, 9);
    expect(avgResult!.tier).toBe('average');
    expect(avgResult!.maxSteps).toBe(10);

    const statsReturned = avgResult!.entries.map(entry => entry.stat);
    // Jade Cutter converts HP -> ATK, so both hpPercent/hp and attackPercent/attack/critRate/critDamage affect damage.
    expect(statsReturned).toContain('critRate');
    expect(statsReturned).toContain('critDamage');
    expect(statsReturned).toContain('attackPercent');
    expect(statsReturned).toContain('attack');
    expect(statsReturned).toContain('hpPercent');
    expect(statsReturned).toContain('hp');
    // Unrelated stats with 0 marginal impact must be omitted.
    expect(statsReturned).not.toContain('defensePercent');
    expect(statsReturned).not.toContain('defense');
    expect(statsReturned).not.toContain('energyRecharge');
    expect(statsReturned).not.toContain('elementalMastery');

    // Sorted descending by singleRollGain, top entry equivalentRatio = 1.
    for (let i = 1; i < avgResult!.entries.length; i++) {
      expect(avgResult!.entries[i - 1].singleRollGain).toBeGreaterThanOrEqual(avgResult!.entries[i].singleRollGain);
    }
    expect(avgResult!.entries[0].equivalentRatio).toBeCloseTo(1, 12);

    // Cross-check +1 average roll of critDamage and attackPercent against full evaluateTimeline.
    for (const stat of ['critDamage', 'attackPercent', 'hpPercent'] as const) {
      const entry = avgResult!.entries.find(item => item.stat === stat)!;
      const cloned: Project = JSON.parse(JSON.stringify(project));
      const targetArt = cloned.candidate.actors[0].build!.artifacts[0];
      const existingSub = targetArt.substats.find(item => item.stat === stat);
      const stepVal = STANDARD_FIVE_STAR_ROLL_STEPS.average[stat];
      if (existingSub) existingSub.value += stepVal;
      else targetArt.substats.push({ stat, value: stepVal });
      const expectedAfterRoll = evaluateTimeline(cloned).points[0].value!;
      expect(entry.singleRollDamage).toBeCloseTo(expectedAfterRoll, 9);
      expect(entry.singleRollDelta).toBeCloseTo(expectedAfterRoll - timelineBaseline!, 9);
      expect(entry.curve).toHaveLength(10);
      expect(entry.curve[0].rolls).toBe(1);
      expect(entry.curve[0].damage).toBeCloseTo(expectedAfterRoll, 9);

      const sumMarginal = entry.curve.reduce((sum, point) => sum + point.marginalGain, 0);
      expect(entry.curve[9].cumulativeGain).toBeCloseTo(sumMarginal, 12);
      // Diminishing marginal return for linear stats.
      expect(entry.curve[9].marginalGain).toBeLessThanOrEqual(entry.curve[0].marginalGain + 1e-12);
    }

    // Max tier produces larger single-roll gain than average tier.
    const maxResult = computeSubstatMarginalGains(project, actorId, recordId, { tier: 'max', maxSteps: 5 });
    expect(maxResult).not.toBeNull();
    expect(maxResult!.maxSteps).toBe(5);
    expect(maxResult!.entries[0].curve).toHaveLength(5);
    const avgCd = avgResult!.entries.find(item => item.stat === 'critDamage')!;
    const maxCd = maxResult!.entries.find(item => item.stat === 'critDamage')!;
    expect(maxCd.singleRollGain).toBeGreaterThan(avgCd.singleRollGain);
    expect(maxCd.stepValue).toBe(STANDARD_FIVE_STAR_ROLL_STEPS.max.critDamage);
  });

  it('respects 100% crit rate cap along the curve and omits overcapped critRate', async () => {
    // Jean base CR 5% + Jade Cutter 44.1% + Circlet CR 31.1% + subs 18% = 98.2% CR
    const nearCapBuild = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critRate', [
          { stat: 'critDamage', value: 0.2 },
        ]),
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.18 },
        ]),
      ],
    });
    const nearProject = createEmptyProject();
    nearProject.enemy = hilichurl;
    const nearActor = addActorFromBuild(nearProject, nearCapBuild);
    const nearRecord = addSkillHit(nearProject, nearActor, 'jean.skill', 0, 0, {
      crit: 'expected',
      reaction: 'none',
    });

    const nearResult = computeSubstatMarginalGains(nearProject, nearActor, nearRecord, {
      stats: ['critRate', 'critDamage'],
      maxSteps: 4,
    });
    const crEntry = nearResult!.entries.find(entry => entry.stat === 'critRate')!;
    expect(crEntry).toBeDefined();
    expect(crEntry.curve[0].marginalGain).toBeGreaterThan(0);
    // By roll 2+, crit rate has reached 100%, so marginal gain drops to 0.
    expect(crEntry.curve[1].marginalGain).toBeCloseTo(0, 12);
    expect(crEntry.curve[3].marginalGain).toBeCloseTo(0, 12);

    // Already >= 100% CR -> critRate omitted.
    nearCapBuild.artifacts[1].substats[0].value = 0.22;
    const overProject = createEmptyProject();
    overProject.enemy = hilichurl;
    const overActor = addActorFromBuild(overProject, nearCapBuild);
    const overRecord = addSkillHit(overProject, overActor, 'jean.skill', 0, 0, {
      crit: 'expected',
      reaction: 'none',
    });
    const overResult = computeSubstatMarginalGains(overProject, overActor, overRecord, {
      stats: ['critRate', 'critDamage'],
    });
    expect(overResult!.entries.map(entry => entry.stat)).toEqual(['critDamage']);
  });

  it('includes elementalMastery for amplifying reactions and transformative reactions', async () => {
    const bennettBuild = await makeBuild('bennett', 'favoniussword');
    const ampProject = createEmptyProject();
    ampProject.enemy = hilichurl;
    const bennettActor = addActorFromBuild(ampProject, bennettBuild);
    const ampRecord = addSkillHit(ampProject, bennettActor, 'bennett.skill', 0, 0, {
      crit: 'expected',
      reaction: { type: 'vaporize', trigger: 'record-owner' },
    });

    const ampResult = computeSubstatMarginalGains(ampProject, bennettActor, ampRecord);
    const emEntry = ampResult!.entries.find(entry => entry.stat === 'elementalMastery');
    expect(emEntry).toBeDefined();
    expect(emEntry!.singleRollGain).toBeGreaterThan(0);
    expect(emEntry!.curve[9].marginalGain).toBeLessThan(emEntry!.curve[0].marginalGain);

    // Transformative hyperbloom reaction: only EM scales damage (no ATK/Crit).
    const kukiBuild = await makeBuild('kukishinobu', 'ironsting');
    const hyperProject = createEmptyProject();
    hyperProject.enemy = hilichurl;
    const kukiActor = addActorFromBuild(hyperProject, kukiBuild);
    const hyperRecord = addSingleContributorReaction(
      hyperProject,
      kukiActor,
      'hyperbloom',
      'dendro',
      0,
      reactionRules,
    );
    const hyperExpected = evaluateTimeline(hyperProject).points.find(point => point.id === hyperRecord)?.value;
    const hyperResult = computeSubstatMarginalGains(hyperProject, kukiActor, hyperRecord);
    expect(hyperResult).not.toBeNull();
    expect(hyperResult!.baseDamage).toBeCloseTo(hyperExpected!, 9);
    expect(hyperResult!.entries.map(entry => entry.stat)).toEqual(['elementalMastery']);
  });

  it('evaluates snapshot captures and stateOverrides identically to evaluateTimeline', async () => {
    const kaeyaBuild = await makeBuild('kaeya', 'harbingerofdawn');
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const actorId = addActorFromBuild(project, kaeyaBuild);
    const captureId = addAttributeCapture(project, actorId, 'kaeya.burst', 0);
    const recordId = addSkillHit(project, actorId, 'kaeya.burst', 0, 1000, {
      crit: 'expected',
      reaction: 'none',
      capture: { recordId: captureId, phase: 'before' },
    });
    project.stateOverrides = [
      { id: 'state-shield', actor: actorId, stateKey: 'shielded', startMs: 0, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];

    const timelineVal = evaluateTimeline(project).points.find(point => point.id === recordId)?.value;
    const result = computeSubstatMarginalGains(project, actorId, recordId, {
      rollSteps: { critDamage: 0.1 },
      stats: ['critDamage', 'critRate', 'attackPercent'],
      maxSteps: 3,
    });
    expect(result).not.toBeNull();
    expect(result!.baseDamage).toBeCloseTo(timelineVal!, 9);
    expect(result!.entries.find(entry => entry.stat === 'critRate')?.singleRollGain).toBeGreaterThan(0);
    expect(result!.entries.find(entry => entry.stat === 'critDamage')?.stepValue).toBe(0.1);
  });

  it('returns null for missing actor, missing record, or invalid project', async () => {
    const build = await makeBuild('jean', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const actorId = addActorFromBuild(project, build);
    const castId = addSkillAction(project, actorId, 'jean.skill', 0);
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 0, { crit: 'expected', reaction: 'none' });

    expect(computeSubstatMarginalGains(project, 'missing-actor', recordId)).toBeNull();
    expect(computeSubstatMarginalGains(project, actorId, 'missing-record')).toBeNull();
    expect(computeSubstatMarginalGains(project, actorId, [])).toBeNull();
    expect(computeSubstatMarginalGains(project, actorId, [recordId, 'missing-record'])).toBeNull();
    expect(computeSubstatMarginalGains(project, actorId, [recordId, castId])).toBeNull();
    expect(computeSubstatMarginalGains({} as Project, actorId, recordId)).toBeNull();

    // Element-only placeholder teammate without a build must return null immediately.
    project.candidate.actors.push({ id: 'placeholder-geo', element: 'geo', inputs: {} });
    expect(computeSubstatMarginalGains(project, 'placeholder-geo', recordId)).toBeNull();
  });

  it('evaluates multi-hit weighted marginal gains with forceCritMode expected and deduplicates recordIds', async () => {
    const bennettBuild = await makeBuild('bennett', 'primordialjadecutter', {
      setIds: ['crimsonwitchofflames'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'crimsonwitchofflames', 'hp', [
          { stat: 'critDamage', value: 0.14 },
          { stat: 'elementalMastery', value: 40 },
        ]),
      ],
    });
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    const vapeHit = addSkillHit(project, bennettActor, 'bennett.skill', 0, 500, {
      crit: 'critical',
      reaction: { type: 'vaporize', trigger: 'record-owner' },
    });
    const plainHit = addSkillHit(project, bennettActor, 'bennett.skill', 0, 1500, {
      crit: 'noncritical',
      reaction: 'none',
    });

    const expectedProject: Project = JSON.parse(JSON.stringify(project));
    for (const entry of expectedProject.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const expectedPoints = evaluateTimeline(expectedProject).points;
    const expectedSum = expectedPoints.reduce((sum, point) => sum + (point.value ?? 0), 0);

    const multi = computeSubstatMarginalGains(project, bennettActor, [vapeHit, plainHit], {
      tier: 'average',
      maxSteps: 4,
      forceCritMode: 'expected',
    });
    expect(multi).not.toBeNull();
    expect(multi!.baseDamage).toBeCloseTo(expectedSum, 9);

    // Duplicate record IDs must not double-count damage.
    const deduped = computeSubstatMarginalGains(project, bennettActor, [vapeHit, plainHit, vapeHit], {
      tier: 'average',
      maxSteps: 4,
      forceCritMode: 'expected',
    });
    expect(deduped!.baseDamage).toBeCloseTo(multi!.baseDamage, 9);

    // Cross-check +1 roll of EM and Crit Damage against full evaluateTimeline on expected total.
    for (const stat of ['elementalMastery', 'critDamage'] as const) {
      const entry = multi!.entries.find(item => item.stat === stat)!;
      expect(entry).toBeDefined();
      const bumped: Project = JSON.parse(JSON.stringify(expectedProject));
      const flower = bumped.candidate.actors[0].build!.artifacts[0];
      const existingSub = flower.substats.find(item => item.stat === stat)!;
      existingSub.value += STANDARD_FIVE_STAR_ROLL_STEPS.average[stat];
      const bumpedSum = evaluateTimeline(bumped).points.reduce((sum, point) => sum + (point.value ?? 0), 0);
      expect(entry.singleRollDamage).toBeCloseTo(bumpedSum, 9);
      expect(entry.singleRollDelta).toBeCloseTo(bumpedSum - expectedSum, 9);
    }
  });

  it('propagates support substat perturbations across teammates to selected multi-hit total damage', async () => {
    const bennettBuild = await makeBuild('bennett', 'favoniussword');
    const kazuhaBuild = await makeBuild('kaedeharakazuha', 'ironsting', {
      setIds: ['viridescentvenerer'],
      artifacts: [
        makeArtifact('kz-flower', 'flower', 'viridescentvenerer', 'hp', [
          { stat: 'elementalMastery', value: 40 },
        ]),
        makeArtifact('kz-sands', 'sands', 'viridescentvenerer', 'elementalMastery'),
      ],
    });
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    const kazuhaActor = addActorFromBuild(project, kazuhaBuild);
    project.buffs = [
      {
        id: 'buff-kz-pyro-1',
        actorId: kazuhaActor,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
    ];
    const hitInWindow = addSkillHit(project, bennettActor, 'bennett.skill', 0, 1000, {
      crit: 'critical',
      reaction: 'none',
    });
    const hitOutWindow = addSkillHit(project, bennettActor, 'bennett.skill', 0, 10000, {
      crit: 'noncritical',
      reaction: 'none',
    });

    // Kazuha deals no hits in recordIds, yet his EM buffs Bennett's in-window Pyro hit via A4.
    const result = computeSubstatMarginalGains(project, kazuhaActor, [hitInWindow, hitOutWindow], {
      tier: 'average',
      maxSteps: 3,
      stats: ['elementalMastery', 'attackPercent', 'critRate'],
      forceCritMode: 'expected',
    });
    expect(result).not.toBeNull();
    expect(result!.entries.map(entry => entry.stat)).toEqual(['elementalMastery']);

    const expectedProject: Project = JSON.parse(JSON.stringify(project));
    for (const entry of expectedProject.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const basePts = evaluateTimeline(expectedProject).points;
    const baseTotal = basePts.reduce((sum, p) => sum + (p.value ?? 0), 0);
    expect(result!.baseDamage).toBeCloseTo(baseTotal, 9);

    const bumped: Project = JSON.parse(JSON.stringify(expectedProject));
    const kazuha = bumped.candidate.actors.find(actor => actor.id === kazuhaActor)!;
    kazuha.build!.artifacts[0].substats[0].value += STANDARD_FIVE_STAR_ROLL_STEPS.average.elementalMastery;
    const bumpedPts = evaluateTimeline(bumped).points;
    const bumpedTotal = bumpedPts.reduce((sum, p) => sum + (p.value ?? 0), 0);
    // Out-of-window hit must remain unaffected by Kazuha's EM change.
    expect(bumpedPts.find(p => p.id === hitOutWindow)!.value!).toBeCloseTo(
      basePts.find(p => p.id === hitOutWindow)!.value!,
      9,
    );
    expect(result!.entries[0].singleRollDamage).toBeCloseTo(bumpedTotal, 9);
    expect(result!.entries[0].singleRollDelta).toBeCloseTo(bumpedTotal - baseTotal, 9);
  });

  it('respects shielded stateOverrides, default skill inputs, and parent action elementBy absorption identically to evaluateTimeline', async () => {
    // 1. Retracing Bolide 4pc reads `shielded` from stateOverrides (must not be shadowed by combatBaseline false).
    const bolideBuild = await makeBuild('jean', 'favoniussword', {
      setIds: ['retracingbolide'],
      artifacts: [
        makeArtifact('b-flower', 'flower', 'retracingbolide', 'hp'),
        makeArtifact('b-plume', 'plume', 'retracingbolide', 'attack'),
        makeArtifact('b-sands', 'sands', 'retracingbolide', 'attackPercent'),
        makeArtifact('b-goblet', 'goblet', 'retracingbolide', 'physicalBonus'),
      ],
    });
    const shieldProject = createEmptyProject();
    shieldProject.enemy = hilichurl;
    const jeanActor = addActorFromBuild(shieldProject, bolideBuild);
    const normalHit = addSkillHit(shieldProject, jeanActor, 'jean.normal', 0, 1000, {
      crit: 'expected',
      reaction: 'none',
    });
    const unshieldedVal = evaluateTimeline(shieldProject).points.find(p => p.id === normalHit)!.value!;
    shieldProject.stateOverrides = [
      { id: 'ov-shield', actor: jeanActor, stateKey: 'shielded', startMs: 0, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];
    const shieldedEval = evaluateTimeline(shieldProject);
    const shieldedVal = shieldedEval.points.find(p => p.id === normalHit)!.value!;
    expect(shieldedVal).toBeGreaterThan(unshieldedVal);

    const shieldMarginal = computeSubstatMarginalGains(shieldProject, jeanActor, normalHit, {
      stats: ['attackPercent', 'critDamage'],
      maxSteps: 2,
    });
    expect(shieldMarginal).not.toBeNull();
    expect(shieldMarginal!.baseDamage).toBeCloseTo(shieldedVal, 9);

    const bolideIds = (shieldedEval.effectInstances ?? [])
      .filter(inst => inst.effect.includes('retracingbolide'))
      .map(inst => inst.id);
    const shieldAttr = computeEffectAttributions(shieldProject, normalHit, [
      { id: 'bolide-4', label: '逆飞4', source: '圣遗物', category: 'artifact', instanceIds: bolideIds },
    ]);
    expect(shieldAttr).not.toBeNull();
    expect(shieldAttr!.entries).toHaveLength(1);
    expect(shieldAttr!.entries[0].withoutDamage).toBeCloseTo(unshieldedVal, 9);

    // 2. Raiden burst without explicit `resolve` fact relies on buildProjectFrame's applyHitInputDefaults;
    //    Kazuha absorbed burst hit inherits `absorbedElement` from parent action via derivedFrom.
    const raidenBuild = await makeBuild('raidenshogun', 'favoniuslance');
    const kazuhaBuild = await makeBuild('kaedeharakazuha', 'ironsting');
    const mixedProject = createEmptyProject();
    mixedProject.enemy = {
      ...hilichurl,
      resistances: { ...hilichurl.resistances, pyro: 0.5, hydro: 0.1 },
    };
    const raidenActor = addActorFromBuild(mixedProject, raidenBuild);
    const kazuhaActor = addActorFromBuild(mixedProject, kazuhaBuild);
    const raidenBurstHit = addSkillHit(mixedProject, raidenActor, 'raidenshogun.burst', 0, 500, {
      crit: 'critical',
      reaction: 'none',
    });
    const kazuhaBurstCast = addSkillAction(mixedProject, kazuhaActor, 'kaedeharakazuha.burst', 1000);
    mixedProject.timeline.find(entry => entry.id === kazuhaBurstCast)!.facts = {
      absorbedElement: { value: { kind: 'enum', value: 'pyro' }, provenance: 'explicit', sourceRefs: [] },
    };
    const absorbedHitIdx = kazuhaBuild.character.talents
      .find(t => t.id === 'kaedeharakazuha.burst')!
      .hits.findIndex(h => h.id === 'kaedeharakazuha.burst.param3');
    const kazuhaAbsorbedHit = addSkillHit(mixedProject, kazuhaActor, 'kaedeharakazuha.burst', absorbedHitIdx, 2000, {
      crit: 'noncritical',
      reaction: 'none',
    });
    mixedProject.timeline.find(entry => entry.id === kazuhaAbsorbedHit)!.derivedFrom = {
      actionRecordId: kazuhaBurstCast,
      slotKey: 'hit:0',
      ordinal: 0,
    };
    const zeroTargetHit = addSkillHit(mixedProject, raidenActor, 'raidenshogun.skill', 0, 3000, {
      crit: 'expected',
      reaction: 'none',
      facts: [{ subject: { kind: 'event' }, values: { targetsHit: { value: { kind: 'quantity', unit: 'count', value: 0 }, provenance: 'explicit', sourceRefs: [] } } }],
    });
    const hyperReaction = addSingleContributorReaction(
      mixedProject,
      kazuhaActor,
      'hyperbloom',
      'dendro',
      3500,
      reactionRules,
    );

    const expectedMixed: Project = JSON.parse(JSON.stringify(mixedProject));
    for (const entry of expectedMixed.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const expectedMixedTotal = evaluateTimeline(expectedMixed).points.reduce((sum, p) => sum + (p.value ?? 0), 0);

    const mixedMarginal = computeSubstatMarginalGains(
      mixedProject,
      kazuhaActor,
      [raidenBurstHit, kazuhaAbsorbedHit, zeroTargetHit, hyperReaction],
      {
        stats: ['elementalMastery', 'attackPercent'],
        maxSteps: 2,
        forceCritMode: 'expected',
      },
    );
    expect(mixedMarginal).not.toBeNull();
    expect(mixedMarginal!.baseDamage).toBeCloseTo(expectedMixedTotal, 9);
    expect(mixedMarginal!.entries.map(e => e.stat)).toContain('elementalMastery');
    expect(mixedMarginal!.entries.map(e => e.stat)).toContain('attackPercent');
  });

  it('propagates support substat changes into snapshotted teammate hits after buff window expires', async () => {
    const xianglingBuild = await makeBuild('xiangling', 'favoniuslance');
    const kazuhaBuild = await makeBuild('kaedeharakazuha', 'ironsting', {
      artifacts: [
        makeArtifact('kz-flower', 'flower', 'viridescentvenerer', 'hp', [
          { stat: 'elementalMastery', value: 20 },
        ]),
        makeArtifact('kz-sands', 'sands', 'viridescentvenerer', 'elementalMastery'),
      ],
      setIds: ['viridescentvenerer'],
    });
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const xlActor = addActorFromBuild(project, xianglingBuild);
    const kzActor = addActorFromBuild(project, kazuhaBuild);
    // Kazuha A4 Pyro DMG% window is active only during [0, 2000).
    project.buffs = [
      {
        id: 'buff-kz-snap',
        actorId: kzActor,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 2000,
      },
    ];
    // Xiangling snapshots her Pyronado stats at t = 1000ms (inside window), hits at t = 5000ms (outside window).
    const snapCapture = addAttributeCapture(project, xlActor, 'xiangling.burst', 1000);
    const pyronadoHitIdx = xianglingBuild.character.talents
      .find(t => t.id === 'xiangling.burst')!
      .hits.findIndex(h => Boolean(h.snapshot));
    const pyronadoHit = addSkillHit(project, xlActor, 'xiangling.burst', pyronadoHitIdx, 5000, {
      crit: 'critical',
      reaction: 'none',
      capture: { recordId: snapCapture, phase: 'before' },
    });

    const expectedProject: Project = JSON.parse(JSON.stringify(project));
    for (const entry of expectedProject.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const baseVal = evaluateTimeline(expectedProject).points.find(p => p.id === pyronadoHit)!.value!;

    const result = computeSubstatMarginalGains(project, kzActor, [pyronadoHit], {
      stats: ['elementalMastery'],
      maxSteps: 2,
      forceCritMode: 'expected',
    });
    expect(result).not.toBeNull();
    expect(result!.baseDamage).toBeCloseTo(baseVal, 9);
    expect(result!.entries).toHaveLength(1);
    expect(result!.entries[0].singleRollDelta).toBeGreaterThan(0);

    const bumped: Project = JSON.parse(JSON.stringify(expectedProject));
    const kz = bumped.candidate.actors.find(a => a.id === kzActor)!;
    kz.build!.artifacts[0].substats[0].value += STANDARD_FIVE_STAR_ROLL_STEPS.average.elementalMastery;
    const bumpedVal = evaluateTimeline(bumped).points.find(p => p.id === pyronadoHit)!.value!;
    expect(result!.entries[0].singleRollDamage).toBeCloseTo(bumpedVal, 9);
  });

  it('defaults null crit and reaction cleanly in computeSubstatMarginalGains and computeEffectAttributions', async () => {
    const bennettBuild = await makeBuild('bennett', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('null-fl', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.066 },
          { stat: 'critDamage', value: 0.14 },
        ]),
      ],
    });
    const amberBuild = await makeBuild('amber', 'favoniuswarbow');
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    addActorFromBuild(project, amberBuild);
    const nullHitId = addSkillHit(project, bennettActor, 'bennett.skill', 0, 500, {
      crit: null,
      reaction: null,
    });

    const evalRes = evaluateTimeline(project);
    const expectedDamage = evalRes.points.find(p => p.id === nullHitId)!.value!;
    expect(expectedDamage).toBeGreaterThan(0);

    const marginal = computeSubstatMarginalGains(project, bennettActor, nullHitId, {
      stats: ['critRate', 'critDamage', 'elementalMastery'],
      maxSteps: 2,
    });
    expect(marginal).not.toBeNull();
    expect(marginal!.baseDamage).toBeCloseTo(expectedDamage, 9);
    // crit: null defaults to 'expected', so critRate must have positive marginal gain.
    expect(marginal!.entries.map(e => e.stat)).toContain('critRate');
    expect(marginal!.entries.map(e => e.stat)).toContain('critDamage');
    // reaction: null defaults to 'none', so elementalMastery must have zero impact and be omitted.
    expect(marginal!.entries.map(e => e.stat)).not.toContain('elementalMastery');

    const weaponIds = (evalRes.effectInstances ?? [])
      .filter(inst => inst.content?.entity === 'primordialjadecutter')
      .map(inst => inst.id);
    expect(weaponIds.length).toBeGreaterThan(0);
    const attribution = computeEffectAttributions(project, nullHitId, [
      { id: 'jade-cutter', label: '磐岩结绿', source: '武器', category: 'weapon', instanceIds: weaponIds },
    ]);
    expect(attribution).not.toBeNull();
    expect(attribution!.baseDamage).toBeCloseTo(expectedDamage, 9);
    expect(attribution!.entries).toHaveLength(1);
    expect(attribution!.entries[0].damageDelta).toBeGreaterThan(0);
  });

  it('keeps multi-actor repeated queries isolated with zero state leakage in createDamageAnalysisSession', async () => {
    const bennettBuild = await makeBuild('bennett', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('sess-b-fl', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critDamage', value: 0.14 },
        ]),
      ],
    });
    const kazuhaBuild = await makeBuild('kaedeharakazuha', 'ironsting', {
      setIds: ['viridescentvenerer'],
      artifacts: [
        makeArtifact('sess-k-fl', 'flower', 'viridescentvenerer', 'hp', [
          { stat: 'elementalMastery', value: 40 },
        ]),
        makeArtifact('sess-k-sa', 'sands', 'viridescentvenerer', 'elementalMastery'),
      ],
    });
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    const kazuhaActor = addActorFromBuild(project, kazuhaBuild);
    project.buffs = [
      {
        id: 'sess-kz-buff',
        actorId: kazuhaActor,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
    ];
    const hitId = addSkillHit(project, bennettActor, 'bennett.skill', 0, 1000, {
      crit: 'expected',
      reaction: 'none',
    });

    const evalRes = evaluateTimeline(project);
    const kzInstances = (evalRes.effectInstances ?? [])
      .filter(inst => inst.effect === 'kaedeharakazuha.a1.poetics-pyro')
      .map(inst => inst.id);
    const targets: EffectAttributionTarget[] = [
      { id: 'kz-a4', label: '风物之诗咏', source: '枫原万叶', category: 'character', instanceIds: kzInstances },
    ];

    const session = createDamageAnalysisSession(project, [hitId]);
    expect(session).not.toBeNull();
    expect(session!.recordCount).toBe(1);

    const b1 = session!.computeSubstatMarginals(bennettActor, { stats: ['critDamage', 'attackPercent'], maxSteps: 2 });
    const k1 = session!.computeSubstatMarginals(kazuhaActor, { stats: ['elementalMastery'], maxSteps: 2 });
    const attr1 = session!.computeEffectAttributions(targets);
    const b2 = session!.computeSubstatMarginals(bennettActor, { stats: ['critDamage', 'attackPercent'], maxSteps: 2 });
    const k2 = session!.computeSubstatMarginals(kazuhaActor, { stats: ['elementalMastery'], maxSteps: 2 });
    const attr2 = session!.computeEffectAttributions(targets);

    expect(b1).not.toBeNull();
    expect(k1).not.toBeNull();
    expect(attr1).not.toBeNull();
    expect(b2).toEqual(b1);
    expect(k2).toEqual(k1);
    expect(attr2).toEqual(attr1);
    expect(b1!.baseDamage).toBeCloseTo(evalRes.points[0].value!, 9);
    expect(k1!.baseDamage).toBeCloseTo(evalRes.points[0].value!, 9);
  });
});

describe('computeEffectAttributions', () => {
  it('computes exact buff removal deltas, handles stale instanceIds, and preserves existing revisions', async () => {
    const bennettBuild = await makeBuild('bennett', 'primordialjadecutter', {
      setIds: ['crimsonwitchofflames'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'crimsonwitchofflames', 'hp'),
        makeArtifact('art-plume', 'plume', 'crimsonwitchofflames', 'attack'),
        makeArtifact('art-sands', 'sands', 'crimsonwitchofflames', 'attackPercent'),
        makeArtifact('art-goblet', 'goblet', 'crimsonwitchofflames', 'pyroBonus'),
      ],
    });
    const amberBuild = await makeBuild('amber', 'favoniuswarbow');

    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    addActorFromBuild(project, amberBuild); // Enables Pyro Resonance (+25% ATK).
    const castId = addSkillAction(project, bennettActor, 'bennett.skill', 0);
    const recordId = addSkillHit(project, bennettActor, 'bennett.skill', 0, 500, {
      crit: 'expected',
      reaction: { type: 'vaporize', trigger: 'record-owner' },
    });
    expect(castId).toBeTruthy();

    const evalResult = evaluateTimeline(project);
    const instances = evalResult.effectInstances ?? [];
    expect(instances.length).toBeGreaterThan(0);

    const grouped = new Map<string, { label: string; source: string; category: string; instanceIds: string[] }>();
    for (const instance of instances) {
      const entity = instance.content?.entity ?? instance.definition;
      const key = `${instance.owner}:${entity}:${instance.effect}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.instanceIds.push(instance.id);
      } else {
        grouped.set(key, {
          label: instance.effect,
          source: entity,
          category: entity.includes('resonance') ? 'resonance' : entity === 'primordialjadecutter' ? 'weapon' : 'artifact',
          instanceIds: [instance.id],
        });
      }
    }

    const targets: EffectAttributionTarget[] = [
      ...[...grouped.entries()].map(([id, item]) => ({ id, ...item })),
      {
        id: 'stale-target',
        label: '已失效规则',
        source: 'missing',
        instanceIds: ['["missing","builtin","nonexistent",null]'],
      },
    ];

    const attribution = computeEffectAttributions(project, recordId, targets);
    expect(attribution).not.toBeNull();
    expect(attribution!.baseDamage).toBeCloseTo(evalResult.points.find(p => p.id === recordId)!.value!, 9);
    expect(attribution!.entries.length).toBeGreaterThanOrEqual(3);
    expect(attribution!.entries.some(entry => entry.id === 'stale-target')).toBe(false);

    for (let i = 1; i < attribution!.entries.length; i++) {
      expect(attribution!.entries[i - 1].gainRatio).toBeGreaterThanOrEqual(attribution!.entries[i].gainRatio);
    }

    // Verify each attribution entry against full evaluateTimeline with effectRevisions disabled.
    for (const entry of attribution!.entries) {
      const target = targets.find(t => t.id === entry.id)!;
      const validIds = target.instanceIds.filter(id => instances.some(inst => inst.id === id));
      const disabledProject: Project = {
        ...JSON.parse(JSON.stringify(project)),
        effectRevisions: validIds.map(instanceId => ({ instanceId, disabled: true })),
      };
      const withoutDamage = evaluateTimeline(disabledProject).points.find(p => p.id === recordId)!.value!;
      expect(entry.withoutDamage).toBeCloseTo(withoutDamage, 9);
      expect(entry.damageDelta).toBeCloseTo(attribution!.baseDamage - withoutDamage, 9);
      expect(entry.gainRatio).toBeCloseTo((attribution!.baseDamage - withoutDamage) / withoutDamage, 10);
      expect(entry.shareRatio).toBeCloseTo((attribution!.baseDamage - withoutDamage) / attribution!.baseDamage, 10);
    }

    // Pre-existing disabled revision remains inactive (zero delta, omitted) and is not mutated away.
    const firstValidId = attribution!.entries[0];
    const firstTarget = targets.find(t => t.id === firstValidId.id)!;
    const withPreDisabled: Project = {
      ...JSON.parse(JSON.stringify(project)),
      effectRevisions: [{ instanceId: firstTarget.instanceIds[0], disabled: true }],
    };
    const rerun = computeEffectAttributions(withPreDisabled, recordId, targets);
    expect(rerun).not.toBeNull();
    expect(rerun!.entries.some(entry => entry.id === firstValidId.id)).toBe(false);
    expect(withPreDisabled.effectRevisions).toEqual([{ instanceId: firstTarget.instanceIds[0], disabled: true }]);
  });

  it('tracks per-buff affectedRecordCount and groups multiple timeline instances across multi-hit sets', async () => {
    const bennettBuild = await makeBuild('bennett', 'favoniussword');
    const amberBuild = await makeBuild('amber', 'favoniuswarbow');
    const kazuhaBuild = await makeBuild('kaedeharakazuha', 'ironsting', {
      setIds: ['viridescentvenerer'],
      artifacts: [
        makeArtifact('kz-sands', 'sands', 'viridescentvenerer', 'elementalMastery'),
      ],
    });

    const project = createEmptyProject();
    project.enemy = hilichurl;
    const bennettActor = addActorFromBuild(project, bennettBuild);
    addActorFromBuild(project, amberBuild);
    const kazuhaActor = addActorFromBuild(project, kazuhaBuild);
    // Elemental resonance requires a full 4-member party (Pyro + Pyro + Anemo + Geo -> Pyro Resonance).
    project.candidate.actors.push({ id: 'teammate-geo', element: 'geo', inputs: {} });
    project.buffs = [
      {
        id: 'buff-kz-1',
        actorId: kazuhaActor,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
    ];
    const hitEarly = addSkillHit(project, bennettActor, 'bennett.skill', 0, 1000, {
      crit: 'critical',
      reaction: 'none',
    });
    const hitLate = addSkillHit(project, bennettActor, 'bennett.skill', 0, 10000, {
      crit: 'noncritical',
      reaction: 'none',
    });

    const expectedProject: Project = JSON.parse(JSON.stringify(project));
    for (const entry of expectedProject.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const baseEval = evaluateTimeline(expectedProject);
    const instances = baseEval.effectInstances ?? [];
    const resonanceIds = instances.filter(inst => inst.effect.includes('resonance.pyro')).map(inst => inst.id);
    const kazuhaIds = instances.filter(inst => inst.effect === 'kaedeharakazuha.a1.poetics-pyro').map(inst => inst.id);
    expect(resonanceIds.length).toBeGreaterThan(0);
    expect(kazuhaIds.length).toBe(1);

    const targets: EffectAttributionTarget[] = [
      { id: 'pyro-resonance', label: '热诚之火', source: '元素共鸣', category: 'resonance', instanceIds: resonanceIds },
      { id: 'kazuha-a4', label: '风物之诗咏', source: '枫原万叶', category: 'character', instanceIds: kazuhaIds },
    ];

    const partial = computeEffectAttributions(project, [hitEarly, hitLate], targets, {
      forceCritMode: 'expected',
    });
    expect(partial).not.toBeNull();
    expect(partial!.recordCount).toBe(2);
    const baseTotal = baseEval.points.reduce((sum, point) => sum + (point.value ?? 0), 0);
    expect(partial!.baseDamage).toBeCloseTo(baseTotal, 9);

    const resEntry = partial!.entries.find(entry => entry.id === 'pyro-resonance')!;
    const kzEntry = partial!.entries.find(entry => entry.id === 'kazuha-a4')!;
    expect(resEntry.affectedRecordCount).toBe(2);
    expect(resEntry.totalRecordCount).toBe(2);
    expect(kzEntry.affectedRecordCount).toBe(1);
    expect(kzEntry.totalRecordCount).toBe(2);

    // Verify disabling Kazuha A4 matches full evaluateTimeline on expected total.
    const noKzProject: Project = {
      ...JSON.parse(JSON.stringify(expectedProject)),
      effectRevisions: kazuhaIds.map(instanceId => ({ instanceId, disabled: true })),
    };
    const noKzTotal = evaluateTimeline(noKzProject).points.reduce((sum, point) => sum + (point.value ?? 0), 0);
    expect(kzEntry.withoutDamage).toBeCloseTo(noKzTotal, 9);

    // Now add a second Kazuha A4 window covering hitLate, group both instances into one target.
    const twoWindowProject: Project = JSON.parse(JSON.stringify(project));
    twoWindowProject.buffs!.push({
      id: 'buff-kz-2',
      actorId: kazuhaActor,
      buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
      startMs: 9000,
      endMs: 15000,
    });
    const twoWindowEval = evaluateTimeline(twoWindowProject);
    const bothKzIds = (twoWindowEval.effectInstances ?? [])
      .filter(inst => inst.effect === 'kaedeharakazuha.a1.poetics-pyro')
      .map(inst => inst.id);
    expect(bothKzIds.length).toBe(2);

    const groupedAttr = computeEffectAttributions(
      twoWindowProject,
      [hitEarly, hitLate],
      [{ id: 'kazuha-a4-all', label: '风物之诗咏', source: '枫原万叶', category: 'character', instanceIds: bothKzIds }],
      { forceCritMode: 'expected' },
    );
    expect(groupedAttr).not.toBeNull();
    expect(groupedAttr!.entries).toHaveLength(1);
    expect(groupedAttr!.entries[0].affectedRecordCount).toBe(2);
    expect(groupedAttr!.entries[0].totalRecordCount).toBe(2);

    const expectedTwoWindow: Project = JSON.parse(JSON.stringify(twoWindowProject));
    for (const entry of expectedTwoWindow.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const noBothKzTotal = evaluateTimeline({
      ...expectedTwoWindow,
      effectRevisions: bothKzIds.map(instanceId => ({ instanceId, disabled: true })),
    }).points.reduce((sum, point) => sum + (point.value ?? 0), 0);
    expect(groupedAttr!.entries[0].withoutDamage).toBeCloseTo(noBothKzTotal, 9);
  });
});

describe('computeMultiplierDiff', () => {
  it('breaks down ordinary hits and omits trivial 1.0 buckets when neither reaction occurs', async () => {
    const baseBuild = await makeBuild('jean', 'favoniussword', {
      artifacts: [
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critDamage', value: 0.2 },
        ]),
      ],
      setIds: ['gladiatorsfinale'],
    });
    const candBuild = await makeBuild('jean', 'primordialjadecutter', {
      artifacts: [
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critDamage', value: 0.4 },
        ]),
        makeArtifact('art-goblet', 'goblet', 'gladiatorsfinale', 'anemoBonus'),
      ],
      setIds: ['gladiatorsfinale'],
    });

    const baseRes = evaluateDamage(baseBuild, {
      ...selectCatalogHit(baseBuild, 'jean.skill', 0),
      crit: 'expected',
      reaction: 'none',
    }, hilichurl);
    const candRes = evaluateDamage(candBuild, {
      ...selectCatalogHit(candBuild, 'jean.skill', 0),
      crit: 'expected',
      reaction: 'none',
    }, hilichurl);

    const diff = computeMultiplierDiff(baseRes, candRes);
    expect(diff).not.toBeNull();
    expect(diff!.baselineDamage).toBeCloseTo(baseRes.value!, 9);
    expect(diff!.candidateDamage).toBeCloseTo(candRes.value!, 9);
    expect(diff!.totalRatioChange).toBeCloseTo((candRes.value! - baseRes.value!) / baseRes.value!, 10);

    const ids = diff!.buckets.map(bucket => bucket.id);
    expect(ids).toEqual(['base', 'bonus', 'crit', 'defense', 'resistance']);
    // No amplification or elevation occurred, so trivial 1.0 buckets are skipped.
    expect(ids).not.toContain('amplification');
    expect(ids).not.toContain('ordinary-elevation');

    const bucketProduct = diff!.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + diff!.totalRatioChange, 9);
  });

  it('includes amplification bucket when at least one side triggers vaporize/melt', async () => {
    const build = await makeBuild('bennett', 'favoniussword', {
      setIds: ['crimsonwitchofflames'],
      artifacts: [
        makeArtifact('art-sands', 'sands', 'crimsonwitchofflames', 'elementalMastery'),
      ],
    });
    const plain = evaluateDamage(build, {
      ...selectCatalogHit(build, 'bennett.skill', 0),
      crit: 'expected',
      reaction: 'none',
    }, hilichurl);
    const vape = evaluateDamage(build, {
      ...selectCatalogHit(build, 'bennett.skill', 0),
      crit: 'expected',
      reaction: { type: 'vaporize', trigger: 'record-owner' },
    }, hilichurl);

    const diff = computeMultiplierDiff(plain, vape);
    expect(diff).not.toBeNull();
    const amp = diff!.buckets.find(bucket => bucket.id === 'amplification');
    expect(amp).toBeDefined();
    expect(amp!.baselineValue).toBeCloseTo(1, 9);
    expect(amp!.candidateValue).toBeGreaterThan(1.5);
    const bucketProduct = diff!.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + diff!.totalRatioChange, 9);
  });

  it('handles transformative reaction diffs and null inputs cleanly', async () => {
    const kukiLow = await makeBuild('kukishinobu', 'favoniussword');
    const kukiHigh = await makeBuild('kukishinobu', 'ironsting');

    const makeHyperResult = (build: Build) => {
      const project = createEmptyProject();
      project.enemy = hilichurl;
      const actor = addActorFromBuild(project, build);
      const id = addSingleContributorReaction(project, actor, 'hyperbloom', 'dendro', 0, reactionRules);
      return evaluateTimeline(project).points.find(p => p.id === id)!.real;
    };

    const lowRes = makeHyperResult(kukiLow);
    const highRes = makeHyperResult(kukiHigh);
    const diff = computeMultiplierDiff(lowRes, highRes);
    expect(diff).not.toBeNull();
    expect(diff!.buckets.map(b => b.id)).toEqual(['base', 'reaction-factor', 'resistance']);
    const bucketProduct = diff!.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + diff!.totalRatioChange, 9);

    expect(computeMultiplierDiff(undefined, highRes)).toBeNull();
    expect(computeMultiplierDiff(lowRes, undefined)).toBeNull();
  });

  it('breaks down single-contributor lunar-charged bound-aggregate diffs', async () => {
    const low = await makeBuild('kukishinobu', 'favoniussword');
    const high = await makeBuild('kukishinobu', 'ironsting', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critDamage'),
      ],
    });

    const evalLunar = (build: Build) => {
      const project = createEmptyProject();
      project.enemy = hilichurl;
      const actor = addActorFromBuild(project, build);
      const id = addSingleContributorReaction(project, actor, 'lunar-charged', 'electro', 0, reactionRules);
      const record = project.timeline.find(entry => entry.id === id)!;
      record.reactionEvent!.contributors[0].crit = 'expected';
      return {
        project,
        actor,
        id,
        result: evaluateTimeline(project).points.find(p => p.id === id)!.real,
      };
    };

    const lowEval = evalLunar(low);
    const highEval = evalLunar(high);
    const diff = computeMultiplierDiff(lowEval.result, highEval.result);
    expect(diff).not.toBeNull();
    expect(diff!.buckets.length).toBeGreaterThanOrEqual(4);
    const bucketProduct = diff!.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + diff!.totalRatioChange, 9);

    const marginal = computeSubstatMarginalGains(highEval.project, highEval.actor, highEval.id, {
      stats: ['elementalMastery', 'critRate', 'critDamage', 'attackPercent'],
      maxSteps: 3,
    });
    expect(marginal).not.toBeNull();
    expect(marginal!.baseDamage).toBeCloseTo(highEval.result!.value!, 9);
    expect(marginal!.entries.map(entry => entry.stat).sort()).toEqual(['critDamage', 'critRate', 'elementalMastery']);
  });
});

describe('computeCritBalance', () => {
  it('computes 1:2 CV optimality, efficiency, and non-crit/expected/crit values accurately', async () => {
    // 5% base CR + 44.1% Jade Cutter + 13% flower + 12.9% plume = 75% CR;
    // 50% base CD + 62.2% circlet main + 37.8% flower = 150% CD (exact 1:2!).
    const balancedBuild = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.13 },
          { stat: 'critDamage', value: 0.378 },
        ]),
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critRate', value: 0.129 },
        ]),
        makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critDamage'),
      ],
    });
    const req = selectCatalogHit(balancedBuild, 'jean.skill', 0);
    const critical = evaluateDamage(balancedBuild, { ...req, crit: 'critical', reaction: 'none' }, hilichurl);
    const expected = evaluateDamage(balancedBuild, { ...req, crit: 'expected', reaction: 'none' }, hilichurl);
    const nonCritical = evaluateDamage(balancedBuild, { ...req, crit: 'noncritical', reaction: 'none' }, hilichurl);

    const balanced = computeCritBalance({ critical, expected });
    expect(balanced.crittable).toBe(true);
    expect(balanced.guaranteedCrit).toBe(false);
    expect(balanced.critRate).toBeCloseTo(0.75, 4);
    expect(balanced.effectiveCritRate).toBeCloseTo(0.75, 4);
    expect(balanced.critDamage).toBeCloseTo(1.5, 4);
    expect(balanced.nonCritDamage).toBeCloseTo(nonCritical.value!, 8);
    expect(balanced.expectedDamage).toBeCloseTo(expected.value!, 8);
    expect(balanced.critDamageValue).toBeCloseTo(critical.value!, 8);
    expect(balanced.critValueScore).toBeCloseTo(3.0, 4);
    expect(balanced.optimalCritRate).toBeCloseTo(0.75, 4);
    expect(balanced.optimalCritDamage).toBeCloseTo(1.5, 4);
    expect(balanced.efficiency).toBeCloseTo(1.0, 6);

    // Imbalanced build: 49.1% CR vs 198.2% CD -> efficiency < 1.
    const imbalancedBuild = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critDamage', value: 0.43 },
        ]),
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critDamage', value: 0.43 },
        ]),
        makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critDamage'),
      ],
    });
    const imbCrit = evaluateDamage(imbalancedBuild, { ...req, crit: 'critical', reaction: 'none' }, hilichurl);
    const imbExp = evaluateDamage(imbalancedBuild, { ...req, crit: 'expected', reaction: 'none' }, hilichurl);
    const imbalanced = computeCritBalance({ critical: imbCrit, expected: imbExp });
    expect(imbalanced.efficiency!).toBeLessThan(1);
    expect(imbalanced.optimalCritRate).toBeCloseTo(imbalanced.critValueScore! / 4, 9);
  });

  it('clamps effective crit rate for overcapped builds and supports guaranteedCrit', async () => {
    const overBuild = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critRate', [
          { stat: 'critDamage', value: 0.3 },
        ]),
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.18 },
          { stat: 'critDamage', value: 0.2 },
        ]),
        makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critRate', value: 0.17 },
        ]),
      ],
    });
    const req = selectCatalogHit(overBuild, 'jean.skill', 0);
    const critical = evaluateDamage(overBuild, { ...req, crit: 'critical', reaction: 'none' }, hilichurl);
    const expected = evaluateDamage(overBuild, { ...req, crit: 'expected', reaction: 'none' }, hilichurl);

    const overSummary = computeCritBalance({ critical, expected });
    expect(overSummary.critRate!).toBeGreaterThan(1.1);
    expect(overSummary.effectiveCritRate).toBe(1);
    expect(overSummary.optimalCritRate).toBeCloseTo(0.75, 4);

    const guaranteed = computeCritBalance({ critical, expected, guaranteedCrit: true });
    expect(guaranteed.guaranteedCrit).toBe(true);
    expect(guaranteed.effectiveCritRate).toBe(1);
  });

  it('marks non-crittable transformative reactions as crittable=false', async () => {
    const kukiBuild = await makeBuild('kukishinobu', 'ironsting');
    const project = createEmptyProject();
    project.enemy = hilichurl;
    const actor = addActorFromBuild(project, kukiBuild);
    const id = addSingleContributorReaction(project, actor, 'hyperbloom', 'dendro', 0, reactionRules);
    const hyperResult = evaluateTimeline(project).points.find(p => p.id === id)!.real;

    const summary = computeCritBalance({ critical: hyperResult, expected: hyperResult });
    expect(summary.crittable).toBe(false);
    expect(summary.guaranteedCrit).toBe(false);
    expect(summary.critValueScore).toBeNull();
    expect(summary.optimalCritRate).toBeNull();
    expect(summary.optimalCritDamage).toBeNull();
    expect(summary.efficiency).toBeNull();
    expect(summary.expectedDamage).toBeCloseTo(hyperResult!.value!, 8);
  });

  it('extracts crit balance from single-contributor lunar-charged bound-aggregate', async () => {
    const build = await makeBuild('kukishinobu', 'ironsting', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.2 },
          { stat: 'critDamage', value: 0.4 },
        ]),
      ],
    });
    const evalMode = (mode: 'critical' | 'expected') => {
      const project = createEmptyProject();
      project.enemy = hilichurl;
      const actor = addActorFromBuild(project, build);
      const id = addSingleContributorReaction(project, actor, 'lunar-charged', 'electro', 0, reactionRules);
      project.timeline.find(entry => entry.id === id)!.reactionEvent!.contributors[0].crit = mode;
      return evaluateTimeline(project).points.find(p => p.id === id)!.real;
    };

    const critical = evalMode('critical');
    const expected = evalMode('expected');
    const summary = computeCritBalance({ critical, expected });
    expect(summary.crittable).toBe(true);
    expect(summary.critRate).toBeCloseTo(0.25, 4);
    expect(summary.effectiveCritRate).toBeCloseTo(0.25, 4);
    expect(summary.critDamage).toBeCloseTo(0.9, 4);
    expect(summary.critDamageValue).toBeCloseTo(critical!.value!, 8);
    expect(summary.expectedDamage).toBeCloseTo(expected!.value!, 8);
    expect(summary.efficiency).toBeGreaterThan(0);
    expect(summary.efficiency).toBeLessThan(1);
  });
});
