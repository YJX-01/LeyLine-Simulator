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
} from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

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
    const recordId = addSkillHit(project, actorId, 'jean.skill', 0, 0, { crit: 'expected', reaction: 'none' });

    expect(computeSubstatMarginalGains(project, 'missing-actor', recordId)).toBeNull();
    expect(computeSubstatMarginalGains(project, actorId, 'missing-record')).toBeNull();
    expect(computeSubstatMarginalGains({} as Project, actorId, recordId)).toBeNull();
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
