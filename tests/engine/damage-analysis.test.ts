import { beforeAll, describe, expect, it } from 'vitest';
import {
  getArtifactMain,
  getArtifactSet,
  getReactionCalculationBundle,
} from '@leyline/game-data';
import {
  characterHitRef,
  elements,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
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
  parseEffectInstanceId,
  runDamageAnalysisWorkflow,
  type EffectAttributionTarget,
} from '@leyline/engine';
import { loadTestBuild } from '../helpers/test-fixtures';
import {
  addTimelineActor,
  addTimelineHit,
  createTimelineProject,
  selectCatalogHit,
} from '../helpers/timeline-fixtures';

const hilichurl: Enemy = {
  level: 90,
  resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'],
  defenseReduction: 0,
  defenseIgnore: 0,
};

function makeArtifact(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return { id, slot, setId, rarity: 5, level: 20, mainStat, substats, inventory: null, sourceRefs: [] };
}

function addReactionRecord(
  project: Project,
  actorId: string,
  family: 'hyperbloom' | 'lunar-charged',
  element: 'dendro' | 'electro',
  timeMs: number,
  rules: CalculationBundle,
  crit: 'noncritical' | 'critical' | 'expected' = 'noncritical',
): string {
  const id = `rx-${project.timeline.length + 1}`;
  project.reactionRules = rules;
  project.timeline.push({
    id,
    actor: actorId,
    timeMs,
    order: project.timeline.length,
    kind: 'damage',
    reactionEvent: {
      family,
      element,
      triggerActorId: actorId,
      contributors: [{ actorId, qualified: true, crit }],
    },
  });
  return id;
}

describe('damage analysis: marginals, attributions, multiplier diffs, crit balance, and session isolation', () => {
  let reactionRules: CalculationBundle;
  let mainTable: ArtifactMainTable;
  let glad: ArtifactSetDefinition;
  let crimson: ArtifactSetDefinition;
  let vv: ArtifactSetDefinition;
  let jeanJade: Build;
  let bennettFav: Build;
  let bennettJade: Build;
  let amberFav: Build;
  let kazuhaIron: Build;
  let kukiIron: Build;
  let kukiFav: Build;
  let kaeyaHarb: Build;

  beforeAll(async () => {
    [
      reactionRules,
      mainTable,
      glad,
      crimson,
      vv,
      jeanJade,
      bennettFav,
      bennettJade,
      amberFav,
      kazuhaIron,
      kukiIron,
      kukiFav,
      kaeyaHarb,
    ] = await Promise.all([
      getReactionCalculationBundle(),
      getArtifactMain(),
      getArtifactSet('gladiatorsfinale'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('viridescentvenerer'),
      loadTestBuild('jean', 'primordialjadecutter'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('bennett', 'primordialjadecutter'),
      loadTestBuild('amber', 'favoniuswarbow'),
      loadTestBuild('kaedeharakazuha', 'ironsting'),
      loadTestBuild('kukishinobu', 'ironsting'),
      loadTestBuild('kukishinobu', 'favoniussword'),
      loadTestBuild('kaeya', 'harbingerofdawn'),
    ]);
  });

  it('computes +1 roll marginal gains matching evaluateTimeline and respects crit-rate cap', () => {
    const build: Build = {
      ...structuredClone(jeanJade),
      sets: [glad],
      artifacts: [
        makeArtifact('art-flower', 'flower', glad.id, 'hp', [
          { stat: 'critRate', value: 0.066 },
          { stat: 'critDamage', value: 0.14 },
        ]),
        makeArtifact('art-plume', 'plume', glad.id, 'attack', [{ stat: 'attackPercent', value: 0.099 }]),
      ],
    };
    const project = createTimelineProject('da-marginal');
    project.enemy = structuredClone(hilichurl);
    const actorId = addTimelineActor(project, build, 'jean');
    const recordId = addTimelineHit(project, actorId, 'jean.skill.param1', 0, { crit: 'expected', reaction: 'none' });

    const baseline = evaluateTimeline(project).points[0].value!;
    const avg = computeSubstatMarginalGains(project, actorId, recordId, { tier: 'average' })!;
    expect(avg.baseDamage).toBeCloseTo(baseline, 9);
    expect(avg.entries.map(e => e.stat)).toEqual(expect.arrayContaining(['critRate', 'critDamage', 'attackPercent', 'attack', 'hpPercent', 'hp']));
    expect(avg.entries.map(e => e.stat)).not.toContain('defense');
    expect(avg.entries[0].equivalentRatio).toBeCloseTo(1, 12);

    for (const stat of ['critDamage', 'attackPercent', 'hpPercent'] as const) {
      const entry = avg.entries.find(item => item.stat === stat)!;
      const cloned = structuredClone(project);
      const substats = cloned.candidate.actors[0].build!.artifacts[0].substats;
      const existing = substats.find(sub => sub.stat === stat);
      if (existing) existing.value += STANDARD_FIVE_STAR_ROLL_STEPS.average[stat];
      else substats.push({ stat, value: STANDARD_FIVE_STAR_ROLL_STEPS.average[stat] });
      const bumped = evaluateTimeline(cloned).points[0].value!;
      expect(entry.singleRollDamage).toBeCloseTo(bumped, 9);
      expect(entry.curve).toHaveLength(10);
    }

    const maxRes = computeSubstatMarginalGains(project, actorId, recordId, { tier: 'max', maxSteps: 5 })!;
    expect(maxRes.entries.find(e => e.stat === 'critDamage')!.singleRollGain).toBeGreaterThan(
      avg.entries.find(e => e.stat === 'critDamage')!.singleRollGain,
    );

    // Crit cap >= 100% omits critRate.
    const overCrit: Build = {
      ...structuredClone(jeanJade),
      sets: [glad],
      artifacts: [
        makeArtifact('c-cr', 'circlet', glad.id, 'critRate', [{ stat: 'critDamage', value: 0.2 }]),
        makeArtifact('f-cr', 'flower', glad.id, 'hp', [{ stat: 'critRate', value: 0.22 }]),
      ],
    };
    const overProj = createTimelineProject('da-overcrit');
    overProj.enemy = structuredClone(hilichurl);
    const oa = addTimelineActor(overProj, overCrit, 'jean');
    const or = addTimelineHit(overProj, oa, 'jean.skill.param1', 0, { crit: 'expected', reaction: 'none' });
    expect(computeSubstatMarginalGains(overProj, oa, or, { stats: ['critRate', 'critDamage'] })!.entries.map(e => e.stat)).toEqual(['critDamage']);
  });

  it('tracks EM marginals for vaporize and hyperbloom, snapshot captures, and invalid inputs', () => {
    const ampProj = createTimelineProject('da-amp');
    ampProj.enemy = structuredClone(hilichurl);
    const ba = addTimelineActor(ampProj, bennettFav, 'bennett');
    const br = addTimelineHit(ampProj, ba, 'bennett.skill.param1', 0, { crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } });
    expect(computeSubstatMarginalGains(ampProj, ba, br)!.entries.some(e => e.stat === 'elementalMastery')).toBe(true);

    const hbProj = createTimelineProject('da-hb');
    hbProj.enemy = structuredClone(hilichurl);
    const ka = addTimelineActor(hbProj, kukiIron, 'kuki');
    const hr = addReactionRecord(hbProj, ka, 'hyperbloom', 'dendro', 0, reactionRules);
    expect(computeSubstatMarginalGains(hbProj, ka, hr)!.entries.map(e => e.stat)).toEqual(['elementalMastery']);

    const snapProj = createTimelineProject('da-snap');
    snapProj.enemy = structuredClone(hilichurl);
    const sa = addTimelineActor(snapProj, kaeyaHarb, 'kaeya');
    const capId = 'cap-1';
    snapProj.timeline.push({ id: capId, actor: sa, kind: 'capture', skillId: 'kaeya.burst', timeMs: 0, order: 0 });
    const sr = addTimelineHit(snapProj, sa, 'kaeya.burst.param1', 1000, { crit: 'expected', reaction: 'none', capture: { recordId: capId, phase: 'before' } });
    snapProj.stateOverrides = [{ id: 'sh', actor: sa, stateKey: 'shielded', startMs: 0, endMs: 5000, value: { kind: 'boolean', value: true } }];
    const snapRes = computeSubstatMarginalGains(snapProj, sa, sr, { stats: ['critRate', 'critDamage'], maxSteps: 3 })!;
    expect(snapRes.entries.find(e => e.stat === 'critRate')!.singleRollGain).toBeGreaterThan(0);

    expect(computeSubstatMarginalGains(snapProj, 'missing', sr)).toBeNull();
    expect(computeSubstatMarginalGains(snapProj, sa, [])).toBeNull();
  });

  it('computes exact buff removal attributions, affectedRecordCount, and isolated session queries', () => {
    const bennettBuild: Build = {
      ...structuredClone(bennettJade),
      sets: [crimson],
      artifacts: [
        makeArtifact('b-fl', 'flower', crimson.id, 'hp'),
        makeArtifact('b-pl', 'plume', crimson.id, 'attack'),
        makeArtifact('b-sa', 'sands', crimson.id, 'attackPercent'),
        makeArtifact('b-go', 'goblet', crimson.id, 'pyroBonus'),
      ],
    };
    const kazuhaBuild: Build = {
      ...structuredClone(kazuhaIron),
      sets: [vv],
      artifacts: [makeArtifact('k-sa', 'sands', vv.id, 'elementalMastery')],
    };
    const project = createTimelineProject('da-attr');
    project.enemy = structuredClone(hilichurl);
    const ba = addTimelineActor(project, bennettBuild, 'bennett');
    addTimelineActor(project, amberFav, 'amber');
    const ka = addTimelineActor(project, kazuhaBuild, 'kazuha');
    project.candidate.actors.push({ id: 'geo-slot', element: 'geo', inputs: {} });
    project.buffs = [{ id: 'kz-a4', actorId: ka, buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' }, startMs: 0, endMs: 8000 }];
    const hEarly = addTimelineHit(project, ba, 'bennett.skill.param1', 1000, { crit: 'expected', reaction: 'none' });
    const hLate = addTimelineHit(project, ba, 'bennett.skill.param1', 10000, { crit: 'expected', reaction: 'none' });

    const evalRes = evaluateTimeline(project);
    const instances = evalRes.effectInstances ?? [];
    const resIds = instances.filter(i => i.effect.includes('resonance.pyro')).map(i => i.id);
    const kzIds = instances.filter(i => i.effect === 'kaedeharakazuha.a1.poetics-pyro').map(i => i.id);
    const targets: EffectAttributionTarget[] = [
      { id: 'pyro-res', label: '热诚之火', source: '元素共鸣', category: 'resonance', instanceIds: resIds },
      { id: 'kz-a4', label: '风物之诗咏', source: '枫原万叶', category: 'character', instanceIds: kzIds },
      { id: 'stale', label: '失效', source: 'none', instanceIds: ['["missing","builtin","none",null]'] },
    ];

    const attr = computeEffectAttributions(project, [hEarly, hLate], targets)!;
    expect(attr.entries.some(e => e.id === 'stale')).toBe(false);
    expect(attr.entries.find(e => e.id === 'pyro-res')!.affectedRecordCount).toBe(2);
    expect(attr.entries.find(e => e.id === 'kz-a4')!.affectedRecordCount).toBe(1);

    const noKz = structuredClone(project);
    noKz.effectRevisions = kzIds.map(instanceId => ({ instanceId, disabled: true }));
    const noKzTotal = evaluateTimeline(noKz).points.reduce((sum, pt) => sum + (pt.value ?? 0), 0);
    expect(attr.entries.find(e => e.id === 'kz-a4')!.withoutDamage).toBeCloseTo(noKzTotal, 9);

    const session = createDamageAnalysisSession(project, [hEarly])!;
    const q1 = session.computeSubstatMarginals(ba, { stats: ['critDamage'], maxSteps: 2 });
    const kq = session.computeSubstatMarginals(ka, { stats: ['elementalMastery'], maxSteps: 2 });
    const q2 = session.computeSubstatMarginals(ba, { stats: ['critDamage'], maxSteps: 2 });
    expect(kq!.entries).toHaveLength(1);
    expect(q2).toEqual(q1);
    expect(q1!.baseDamage).toBeCloseTo(evalRes.points.find(p => p.id === hEarly)!.value!, 9);
  });

  it('decomposes multiplier diffs cleanly across direct, amplifying, hyperbloom, and lunar-charged hits', () => {
    const baseBuild = structuredClone(jeanJade);
    const candBuild: Build = {
      ...structuredClone(jeanJade),
      sets: [glad],
      artifacts: [
        makeArtifact('p', 'plume', glad.id, 'attack', [{ stat: 'critDamage', value: 0.4 }]),
        makeArtifact('g', 'goblet', glad.id, 'anemoBonus'),
      ],
    };
    const bRes = evaluateDamage(baseBuild, { ...selectCatalogHit(baseBuild, 'jean.skill', 0), crit: 'expected', reaction: 'none' }, hilichurl);
    const cRes = evaluateDamage(candBuild, { ...selectCatalogHit(candBuild, 'jean.skill', 0), crit: 'expected', reaction: 'none' }, hilichurl);
    const diff = computeMultiplierDiff(bRes, cRes)!;
    expect(diff.buckets.map(b => b.id)).toEqual(['base', 'bonus', 'crit', 'defense', 'resistance']);
    expect(diff.buckets.reduce((prod, b) => prod * (1 + b.ratioChange), 1)).toBeCloseTo(1 + diff.totalRatioChange, 9);

    const vape = evaluateDamage(bennettFav, { ...selectCatalogHit(bennettFav, 'bennett.skill', 0), crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } }, hilichurl);
    const plain = evaluateDamage(bennettFav, { ...selectCatalogHit(bennettFav, 'bennett.skill', 0), crit: 'expected', reaction: 'none' }, hilichurl);
    expect(computeMultiplierDiff(plain, vape)!.buckets.some(b => b.id === 'amplification')).toBe(true);

    const evalRx = (build: Build, family: 'hyperbloom' | 'lunar-charged', element: 'dendro' | 'electro', crit: 'noncritical' | 'expected' = 'noncritical') => {
      const p = createTimelineProject(`diff-${family}`);
      p.enemy = structuredClone(hilichurl);
      const a = addTimelineActor(p, build, 'kuki');
      const id = addReactionRecord(p, a, family, element, 0, reactionRules, crit);
      return evaluateTimeline(p).points.find(pt => pt.id === id)!.real;
    };
    const hbDiff = computeMultiplierDiff(evalRx(kukiFav, 'hyperbloom', 'dendro'), evalRx(kukiIron, 'hyperbloom', 'dendro'))!;
    expect(hbDiff.buckets.map(b => b.id)).toEqual(['base', 'reaction-factor', 'resistance']);
    expect(computeMultiplierDiff(undefined, evalRx(kukiIron, 'hyperbloom', 'dendro'))).toBeNull();

    const lcLow = evalRx(kukiFav, 'lunar-charged', 'electro', 'expected');
    const lcHigh = evalRx({ ...structuredClone(kukiIron), sets: [glad], artifacts: [makeArtifact('c', 'circlet', glad.id, 'critDamage')] }, 'lunar-charged', 'electro', 'expected');
    const lcDiff = computeMultiplierDiff(lcLow, lcHigh)!;
    expect(lcDiff.buckets.reduce((prod, b) => prod * (1 + b.ratioChange), 1)).toBeCloseTo(1 + lcDiff.totalRatioChange, 9);
    expect(mainTable[5].hp[20]).toBe(4780);
  });

  it('computes 1:2 crit balance optimality, overcap clamping, and non-crittable transformative flags', () => {
    const balancedBuild: Build = {
      ...structuredClone(jeanJade),
      sets: [glad],
      artifacts: [
        makeArtifact('f', 'flower', glad.id, 'hp', [{ stat: 'critRate', value: 0.13 }, { stat: 'critDamage', value: 0.378 }]),
        makeArtifact('p', 'plume', glad.id, 'attack', [{ stat: 'critRate', value: 0.129 }]),
        makeArtifact('c', 'circlet', glad.id, 'critDamage'),
      ],
    };
    const req = { hit: characterHitRef(jeanJade.character, 'jean.skill.param1'), reaction: 'none' as const };
    const crit = evaluateDamage(balancedBuild, { ...req, crit: 'critical' }, hilichurl);
    const exp = evaluateDamage(balancedBuild, { ...req, crit: 'expected' }, hilichurl);
    const bal = computeCritBalance({ critical: crit, expected: exp });
    expect(bal.crittable).toBe(true);
    expect(bal.critRate).toBeCloseTo(0.75, 4);
    expect(bal.critDamage).toBeCloseTo(1.5, 4);
    expect(bal.efficiency).toBeCloseTo(1, 6);

    const overBuild: Build = {
      ...structuredClone(jeanJade),
      sets: [glad],
      artifacts: [
        makeArtifact('c', 'circlet', glad.id, 'critRate', [{ stat: 'critDamage', value: 0.3 }]),
        makeArtifact('f', 'flower', glad.id, 'hp', [{ stat: 'critRate', value: 0.18 }, { stat: 'critDamage', value: 0.2 }]),
        makeArtifact('p', 'plume', glad.id, 'attack', [{ stat: 'critRate', value: 0.17 }]),
      ],
    };
    const overCrit = computeCritBalance({
      critical: evaluateDamage(overBuild, { ...req, crit: 'critical' }, hilichurl),
      expected: evaluateDamage(overBuild, { ...req, crit: 'expected' }, hilichurl),
    });
    expect(overCrit.effectiveCritRate).toBe(1);

    const hbProj = createTimelineProject('cb-hb');
    hbProj.enemy = structuredClone(hilichurl);
    const ka = addTimelineActor(hbProj, kukiIron, 'kuki');
    const id = addReactionRecord(hbProj, ka, 'hyperbloom', 'dendro', 0, reactionRules);
    const hbReal = evaluateTimeline(hbProj).points.find(p => p.id === id)!.real;
    expect(computeCritBalance({ critical: hbReal, expected: hbReal }).crittable).toBe(false);
  });

  it('orchestrates pure calculator and timeline damage analysis workflows and parses effect instance IDs', () => {
    expect(parseEffectInstanceId('["actor1","builtin","noblesse.4pc","ev1"]')).toEqual({
      ownerId: 'actor1',
      namespace: 'builtin',
      buffId: 'noblesse.4pc',
      sourceEventId: 'ev1',
    });
    expect(parseEffectInstanceId('not-json')).toEqual({});

    const proj = createTimelineProject('wf-damage');
    proj.enemy = structuredClone(hilichurl);
    const aid = addTimelineActor(proj, jeanJade, 'jean');
    const r1 = addTimelineHit(proj, aid, 'jean.skill.param1', 0, { crit: 'expected', reaction: 'none' });
    const r2 = addTimelineHit(proj, aid, 'jean.skill.param1', 1000, { crit: 'expected', reaction: 'none' });

    const single = runDamageAnalysisWorkflow({
      target: { source: 'calculator', project: proj, actorId: aid, recordIds: [r1] },
      tier: 'average',
      critMode: 'expected',
      maxSteps: 2,
    });
    expect(single.recordCount).toBe(1);
    expect(single.marginal!.entries.length).toBeGreaterThan(0);
    expect(single.critBalance?.crittable).toBe(true);

    const multi = runDamageAnalysisWorkflow({
      target: { source: 'timeline', project: proj, recordIds: [r1, r2] },
      tier: 'average',
      critMode: 'expected',
      maxSteps: 2,
    });
    expect(multi.recordCount).toBe(2);
    expect(multi.marginalsByActor?.length).toBe(1);
    expect(multi.totalExpectedDamage!).toBeGreaterThan(0);
  });
});
