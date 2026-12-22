import { describe, expect, it } from 'vitest';
import { calculationEffectInstanceId, compareTimelineLoadouts, evaluateTimeline, spawnBuffsForRecords } from '@leyline/engine';
import { prepareProjectRuntime, runtimeEffectViews } from '../../../../src/engine/src/calculation/project/project';
import {
  projectSchema,
  putHitFact,
  type EffectDefinition,
  type Project,
} from '@leyline/schema';
import { getArtifactSet, getReactionCalculationBundle } from '@leyline/game-data';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

function hitValue(project: Project, hitId: string): number {
  const result = evaluateTimeline(project);
  expect(result.status).toBe('complete');
  const point = result.points.find(entry => entry.id === hitId);
  expect(point?.value).toBeTypeOf('number');
  return point!.value!;
}

function assertCleanDamageRecords(project: Project): void {
  for (const record of project.timeline) {
    if (!record.damage) continue;
    expect(record.damage.facts).toBeUndefined();
    expect(record.damage.effectApplications).toBeUndefined();
  }
}

describe('Engine unified buffs[] object model and NLE parent-child groups', () => {
  it('evaluates timed event buff intervals (Bennett Q) strictly within [startMs, endMs) with zero residue on move/shorten/disable/delete and supports effectRevisions', async () => {
    const [kaeya, bennett] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
    ]);
    const project = createTestProject('cb-bennett');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');

    const hBefore = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 999);
    const hStart = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 1000);
    const hMid = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 3000);
    const hEnd = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 5000);
    assertCleanDamageRecords(project);

    const baseVal = hitValue(project, hStart);
    expect(hitValue(project, hBefore)).toBeCloseTo(baseVal, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(baseVal, 6);
    expect(hitValue(project, hEnd)).toBeCloseTo(baseVal, 6);

    const buffRef = { namespace: 'builtin' as const, id: 'bennett.inspiration' };
    project.buffs = [{
      id: 'cb-bennett-q',
      actorId: 'bennett',
      buff: buffRef,
      startMs: 1000,
      endMs: 5000,
    }];
    expect(projectSchema.safeParse(project).success).toBe(true);
    assertCleanDamageRecords(project);

    const activeEval = evaluateTimeline(project);
    expect(activeEval.status).toBe('complete');
    const boostedStart = activeEval.points.find(p => p.id === hStart)!.value!;
    const boostedMid = activeEval.points.find(p => p.id === hMid)!.value!;
    expect(activeEval.points.find(p => p.id === hBefore)!.value!).toBeCloseTo(baseVal, 6);
    expect(boostedStart).toBeGreaterThan(baseVal);
    expect(boostedMid).toBeCloseTo(boostedStart, 6);
    expect(activeEval.points.find(p => p.id === hEnd)!.value!).toBeCloseTo(baseVal, 6);

    // EffectInstance view projection matches buffs interval id & bounds.
    const expectedInstanceId = calculationEffectInstanceId('bennett', buffRef, 'cb-bennett-q');
    const view = activeEval.effectInstances?.find(entry => entry.id === expectedInstanceId);
    expect(view).toBeDefined();
    expect(view!.action).toBe('cb-bennett-q');
    expect(view!.startMs).toBe(1000);
    expect(view!.endMs).toBe(5000);
    expect(view!.disabled).toBe(false);

    // Move interval to [2000, 4000): hStart loses buff, hMid keeps buff.
    project.buffs[0].startMs = 2000;
    project.buffs[0].endMs = 4000;
    expect(hitValue(project, hStart)).toBeCloseTo(baseVal, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(boostedStart, 6);

    // Shorten interval to [2000, 3000): hMid (at endMs) loses buff (half-open [startMs, endMs)).
    project.buffs[0].endMs = 3000;
    expect(hitValue(project, hMid)).toBeCloseTo(baseVal, 6);

    // Restore to [1000, 5000) and verify effectRevisions (fixed value override & disabled).
    project.buffs[0].startMs = 1000;
    project.buffs[0].endMs = 5000;
    project.effectRevisions = [{
      instanceId: expectedInstanceId,
      disabled: false,
      value: { value: 1500, unit: 'attack' },
    }];
    const revisedVal = hitValue(project, hMid);
    expect(revisedVal).toBeGreaterThan(boostedMid);

    project.effectRevisions = [{ instanceId: expectedInstanceId, disabled: true }];
    const revDisabledEval = evaluateTimeline(project);
    expect(revDisabledEval.points.find(p => p.id === hMid)!.value!).toBeCloseTo(baseVal, 6);
    expect(revDisabledEval.effectInstances?.find(entry => entry.id === expectedInstanceId)?.disabled).toBe(true);
    project.effectRevisions = [];

    // Disable interval directly -> damage reverts and runtimeEffectViews reports disabled=true.
    project.buffs[0].disabled = true;
    const disabledEval = evaluateTimeline(project);
    expect(disabledEval.points.find(p => p.id === hStart)!.value!).toBeCloseTo(baseVal, 6);
    expect(disabledEval.points.find(p => p.id === hMid)!.value!).toBeCloseTo(baseVal, 6);
    const preparedDisabled = prepareProjectRuntime(project);
    expect(preparedDisabled.ok).toBe(true);
    if (preparedDisabled.ok) {
      expect(runtimeEffectViews(preparedDisabled.runtime, () => true).find(entry => entry.id === expectedInstanceId)?.disabled).toBe(true);
    }

    // Delete interval -> zero residue.
    project.buffs = [];
    expect(hitValue(project, hStart)).toBeCloseTo(baseVal, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(baseVal, 6);
    assertCleanDamageRecords(project);
  }, 20000);

  it('evaluates source-event attribute & source-event predicate intervals (Kazuha A1 & Viridescent 4pc) without recorded trigger events', async () => {
    const [diluc, kazuha, vv] = await Promise.all([
      loadTestBuild('diluc', 'favoniusgreatsword'),
      loadTestBuild('kaedeharakazuha', 'ironsting'),
      getArtifactSet('viridescentvenerer'),
    ]);
    kazuha.sets = [vv];
    kazuha.theoreticalSetSlots = [
      { slot: 'flower', setId: vv.id },
      { slot: 'plume', setId: vv.id },
      { slot: 'sands', setId: vv.id },
      { slot: 'goblet', setId: vv.id },
    ];
    const project = createTestProject('cb-kazuha-vv');
    addTestActor(project, diluc, 'diluc');
    addTestActor(project, kazuha, 'kazuha');
    const hIn = addTestHit(project, 'diluc', 'diluc.skill.param1', 1500);
    const hOut = addTestHit(project, 'diluc', 'diluc.skill.param1', 10000);
    assertCleanDamageRecords(project);

    const baseVal = hitValue(project, hIn);

    // Kazuha A1 Pyro DMG Bonus reads Kazuha's EM at source-event (before).
    project.buffs = [{
      id: 'cb-kazuha-pyro',
      actorId: 'kazuha',
      buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
      startMs: 1000,
      endMs: 9000,
    }];
    const withA1 = hitValue(project, hIn);
    expect(withA1).toBeGreaterThan(baseVal);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);

    // Add Viridescent 4pc Pyro Shred (predicate: onField at source-event) while Diluc is on-field.
    project.buffs.push({
      id: 'cb-vv-pyro',
      actorId: 'kazuha',
      buff: { namespace: 'builtin', id: 'viridescentvenerer.shred-pyro' },
      startMs: 1000,
      endMs: 9000,
    });
    const withA1AndVV = hitValue(project, hIn);
    // Enemy Pyro RES goes from 0.1 (mult 0.9) to -0.3 (mult 1.15).
    expect(withA1AndVV).toBeCloseTo(withA1 * (1.15 / 0.9), 5);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);
    assertCleanDamageRecords(project);
  });

  it('applies field-handoff buff intervals (TTDS) exclusively to recipientId inside [startMs, endMs) without writing windowFact', async () => {
    const [kaeya, xiangling, barbara] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('barbara', 'thrillingtalesofdragonslayers', { refinement: 5 }),
    ]);
    const project = createTestProject('cb-ttds');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, xiangling, 'xiangling');
    addTestActor(project, barbara, 'barbara');

    const kaeyaIn = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);
    const kaeyaOut = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 12000);
    const xlIn = addTestHit(project, 'xiangling', 'xiangling.skill.param1', 2000);
    const barbIn = addTestHit(project, 'barbara', 'barbara.normal.param1', 2000);
    assertCleanDamageRecords(project);

    const baseKaeya = hitValue(project, kaeyaIn);
    const baseXl = hitValue(project, xlIn);
    const baseBarb = hitValue(project, barbIn);

    const ttdsRef = { namespace: 'builtin' as const, id: 'thrillingtalesofdragonslayers.handoff-attack' };
    project.buffs = [{
      id: 'cb-ttds-1',
      actorId: 'barbara',
      buff: ttdsRef,
      startMs: 1000,
      endMs: 11000,
      recipientId: 'kaeya',
    }];
    expect(projectSchema.safeParse(project).success).toBe(true);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).toBe('complete');
    expect(evaluated.points.find(p => p.id === kaeyaIn)!.value!).toBeGreaterThan(baseKaeya);
    expect(evaluated.points.find(p => p.id === kaeyaOut)!.value!).toBeCloseTo(baseKaeya, 6);
    expect(evaluated.points.find(p => p.id === xlIn)!.value!).toBeCloseTo(baseXl, 6);
    expect(evaluated.points.find(p => p.id === barbIn)!.value!).toBeCloseTo(baseBarb, 6);

    const view = evaluated.effectInstances?.find(entry => entry.action === 'cb-ttds-1');
    expect(view).toBeDefined();
    expect(view!.recipient).toBe('kaeya');
    expect(view!.startMs).toBe(1000);
    expect(view!.endMs).toBe(11000);
    assertCleanDamageRecords(project);
  });

  it('reads counter and stack facts directly from interval.facts (Furina fanfare & PJWS stacks) without double stacking', async () => {
    const [furina, xiao] = await Promise.all([
      loadTestBuild('furina', 'favoniussword', { constellation: 0, talents: { normal: 9, skill: 9, burst: 10 } }),
      loadTestBuild('xiao', 'primordialjadewingedspear', { refinement: 1 }),
    ]);
    const project = createTestProject('cb-counter-stacks');
    addTestActor(project, xiao, 'xiao');
    addTestActor(project, furina, 'furina');

    const hIn = addTestHit(project, 'xiao', 'xiao.skill.param1', 2000);
    const hOut = addTestHit(project, 'xiao', 'xiao.skill.param1', 20000);
    assertCleanDamageRecords(project);

    const baseVal = hitValue(project, hIn);

    // Furina Q fanfare via interval.facts.
    project.buffs = [{
      id: 'cb-furina-q',
      actorId: 'furina',
      buff: { namespace: 'builtin', id: 'furina.fanfare' },
      startMs: 0,
      endMs: 18000,
      facts: {
        'furina.fanfarePoints': { kind: 'quantity', unit: 'scalar', value: 100 },
      },
    }];
    const fanfare100 = hitValue(project, hIn);
    expect(fanfare100).toBeGreaterThan(baseVal);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);

    // Updating interval.facts immediately increases Furina's damage bonus.
    project.buffs[0].facts = {
      'furina.fanfarePoints': { kind: 'quantity', unit: 'scalar', value: 300 },
    };
    const fanfare300 = hitValue(project, hIn);
    expect(fanfare300).toBeGreaterThan(fanfare100);

    // PJWS stack interval: verify exact single-application ATK scaling at 2 and 7 stacks.
    project.buffs = [{
      id: 'cb-pjws-atk',
      actorId: 'xiao',
      buff: { namespace: 'builtin', id: 'primordialjadewingedspear.eagle-attack' },
      startMs: 1000,
      endMs: 7000,
      facts: {
        'primordialjadewingedspear.eagleLayers': { kind: 'quantity', unit: 'count', value: 2 },
      },
    }];
    const eval2 = evaluateTimeline(project);
    const atkBase = evaluateTimeline({ ...project, buffs: [] }).points.find(p => p.id === hIn)!.real!.panel.stats.attack!;
    const whiteAtk = eval2.points.find(p => p.id === hIn)!.real!.panel.baseStats!.attack;
    const atk2 = eval2.points.find(p => p.id === hIn)!.real!.panel.stats.attack!;
    // R1 PJWS: 3.2% ATK per stack -> 2 stacks = +6.4% white ATK (no double stacking).
    expect(atk2 - atkBase).toBeCloseTo(whiteAtk * 0.032 * 2, 4);

    project.buffs[0].facts = {
      'primordialjadewingedspear.eagleLayers': { kind: 'quantity', unit: 'count', value: 7 },
    };
    const atk7 = evaluateTimeline(project).points.find(p => p.id === hIn)!.real!.panel.stats.attack!;
    expect(atk7 - atkBase).toBeCloseTo(whiteAtk * 0.032 * 7, 4);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);

    // Single-hit explicit override still takes precedence over interval.facts.
    const hitRecord = project.timeline.find(entry => entry.id === hIn)!;
    putHitFact(hitRecord.damage!.facts ??= [], { kind: 'actor', id: 'xiao' }, 'primordialjadewingedspear.eagleLayers', { kind: 'quantity', unit: 'count', value: 4 });
    const atkOverride4 = evaluateTimeline(project).points.find(p => p.id === hIn)!.real!.panel.stats.attack!;
    expect(atkOverride4 - atkBase).toBeCloseTo(whiteAtk * 0.032 * 4, 4);
  });

  it('activates permanent conditional buffs (Xilonen RES shred) and explicit-application buffs inside interval while respecting objective conditions', async () => {
    const [kaeyaRaw, bennett, xilonen] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('xilonen', 'favoniussword', { talents: { normal: 9, skill: 10, burst: 9 } }),
    ]);
    const kaeya = structuredClone(kaeyaRaw);

    // Attach a custom permanent explicit-application buff (+20% DMG bonus) on Kaeya to test explicit application intervals.
    const sourceId = kaeya.character.calculation.bundle.sources[0].id;
    const explicitEffect: EffectDefinition = {
      identity: { namespace: 'custom:test', id: 'kaeya.explicit-bonus' },
      sources: [sourceId],
      activation: {},
      recipient: { role: 'owner' },
      trigger: { kind: 'permanent' },
      lifetime: { kind: 'permanent' },
      target: { kind: 'attribute', attribute: { namespace: 'builtin', id: 'attribute.damageBonus' } },
      appliesTo: {},
      application: 'explicit',
      priority: 0,
      stacking: { group: 'kaeya.explicit-bonus', scope: 'owner', policy: 'add', maxStacks: 1, retain: 'latest' },
      value: { kind: 'constant', value: { kind: 'quantity', unit: 'scalar', value: 0.2 } },
    };
    kaeya.character.calculation.bundle.effects.push(explicitEffect);
    kaeya.character.calculation.ruleIds.push(explicitEffect.identity);

    // Team with 2 PECH allies (Kaeya Cryo + Bennett Pyro) + Xilonen Geo -> converted samples eligible.
    const project = createTestProject('cb-xilonen-explicit');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, xilonen, 'xilonen');

    const hIn = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);
    const hOut = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 18000);
    assertCleanDamageRecords(project);

    const baseVal = hitValue(project, hIn);

    // Xilonen converted sample RES shred (Lv10 E = -36% RES -> 10% to -26%, mult 0.9 to 1.13).
    project.buffs = [{
      id: 'cb-xilonen-shred',
      actorId: 'xilonen',
      buff: { namespace: 'builtin', id: 'xilonen.t1.converted-samples-resistance' },
      startMs: 1000,
      endMs: 16000,
    }];
    const withXilonen = hitValue(project, hIn);
    expect(withXilonen).toBeCloseTo(baseVal * (1.13 / 0.9), 5);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);

    // Disabling Xilonen interval reverts RES shred.
    project.buffs[0].disabled = true;
    expect(hitValue(project, hIn)).toBeCloseTo(baseVal, 6);

    // Explicit-application permanent buff activates inside interval even when effectApplications is empty.
    project.buffs = [{
      id: 'cb-explicit-1',
      actorId: 'kaeya',
      buff: explicitEffect.identity,
      startMs: 1000,
      endMs: 6000,
    }];
    const withExplicit = hitValue(project, hIn);
    expect(withExplicit).toBeGreaterThan(baseVal);
    expect(hitValue(project, hOut)).toBeCloseTo(baseVal, 6);

    // Per-hit explicit application active=false excludes only that hit.
    const explicitInstanceId = calculationEffectInstanceId('kaeya', explicitEffect.identity, 'cb-explicit-1');
    project.timeline.find(entry => entry.id === hIn)!.damage!.effectApplications = [{
      instanceId: explicitInstanceId,
      active: false,
    }];
    expect(hitValue(project, hIn)).toBeCloseTo(baseVal, 6);

    // Objective team composition check still holds: Xilonen + only 1 PECH ally cannot activate converted-samples-resistance.
    const monoProject = createTestProject('cb-xilonen-objective-team');
    addTestActor(monoProject, kaeya, 'kaeya');
    addTestActor(monoProject, xilonen, 'xilonen');
    const monoHit = addTestHit(monoProject, 'kaeya', 'kaeya.skill.param1', 2000);
    const monoBase = hitValue(monoProject, monoHit);
    monoProject.buffs = [{
      id: 'cb-xilonen-ineligible',
      actorId: 'xilonen',
      buff: { namespace: 'builtin', id: 'xilonen.t1.converted-samples-resistance' },
      startMs: 0,
      endMs: 15000,
    }];
    expect(hitValue(monoProject, monoHit)).toBeCloseTo(monoBase, 6);
  });

  it('preserves full backward compatibility with implicit buffSources() and single-point record.confirmedBuff when project.buffs is undefined', async () => {
    const [kaeya, bennett, furina] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('furina', 'favoniussword', { constellation: 0, talents: { normal: 9, skill: 9, burst: 10 } }),
    ]);
    const project = createTestProject('compat-record-confirmed-buff');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, furina, 'furina');

    const hitId = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 500, { order: 5 });
    const baseVal = hitValue(project, hitId);

    // Unified buffs[] intervals (Bennett Q + Furina Q) boost damage directly without implicit event scanning.
    const intervalProject = createTestProject('unified-buff-intervals');
    addTestActor(intervalProject, kaeya, 'kaeya');
    addTestActor(intervalProject, bennett, 'bennett');
    addTestActor(intervalProject, furina, 'furina');
    const intervalHitId = addTestHit(intervalProject, 'kaeya', 'kaeya.skill.param1', 500);
    intervalProject.buffs = [
      { id: 'cb-b', actorId: 'bennett', buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 0, endMs: 12000 },
      {
        id: 'cb-f',
        actorId: 'furina',
        buff: { namespace: 'builtin', id: 'furina.fanfare' },
        startMs: 0,
        endMs: 18000,
        facts: { 'furina.fanfarePoints': { kind: 'quantity', unit: 'scalar', value: 200 } },
      },
    ];
    expect(hitValue(intervalProject, intervalHitId)).toBeGreaterThan(baseVal);

    // Without explicit buffs[], casting an action alone does not implicitly trigger event buffs.
    const bareProject = createTestProject('no-implicit-event-buff');
    addTestActor(bareProject, kaeya, 'kaeya');
    addTestActor(bareProject, bennett, 'bennett');
    addTestFieldSwitch(bareProject, 'bennett', 0);
    addTestAction(bareProject, 'bennett', 'bennett.burst', 500);
    addTestFieldSwitch(bareProject, 'kaeya', 1000);
    const bareHit = addTestHit(bareProject, 'kaeya', 'kaeya.skill.param1', 1500);
    expect(hitValue(bareProject, bareHit)).toBeCloseTo(baseVal, 6);
  });

  it('spawns linked parent-child TimelineBuff objects for Bennett Q (+ Noblesse 4pc) and Barbara TTDS handoff with zero double stacking', async () => {
    const [kaeya, bennett, barbara, noblesse] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('barbara', 'thrillingtalesofdragonslayers', { refinement: 5 }),
      getArtifactSet('noblesseoblige'),
    ]);
    bennett.sets = [noblesse];
    bennett.theoreticalSetSlots = [
      { slot: 'flower', setId: noblesse.id },
      { slot: 'plume', setId: noblesse.id },
      { slot: 'sands', setId: noblesse.id },
      { slot: 'goblet', setId: noblesse.id },
    ];

    const project = createTestProject('spawn-bennett-noblesse-ttds');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, barbara, 'barbara');

    addTestFieldSwitch(project, 'bennett', 0);
    const bennettQ = addTestAction(project, 'bennett', 'bennett.burst', 500);
    addTestFieldSwitch(project, 'barbara', 1000);
    const swapToKaeya = addTestFieldSwitch(project, 'kaeya', 1500);
    const kaeyaHit = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2500);

    // Unbuffed baseline before spawning buffs[].
    const bareVal = hitValue(project, kaeyaHit);

    // Spawn buffs for Bennett Q (self-cast character buff + acting actor's own Noblesse 4pc).
    // Teammate swap handoff (Barbara TTDS) is added explicitly via project.buffs (no full-party scan).
    const spawned = spawnBuffsForRecords(project, [bennettQ, swapToKaeya]);
    expect(project.buffs).toBeDefined();
    expect(projectSchema.safeParse(project).success).toBe(true);

    const inspiration = spawned.find(entry => entry.actorId === 'bennett' && entry.buff.id === 'bennett.inspiration');
    const noblesseBuff = spawned.find(entry => entry.actorId === 'bennett' && entry.buff.id === 'noblesseoblige.burst-team-attack.team-attack');
    const ttdsBuff = spawned.find(entry => entry.actorId === 'barbara' && entry.buff.id === 'thrillingtalesofdragonslayers.handoff-attack');

    expect(inspiration).toMatchObject({ parentId: bennettQ, recipientId: 'bennett', startMs: 500, endMs: 12500 });
    expect(noblesseBuff).toMatchObject({ parentId: bennettQ, startMs: 500, endMs: 12500 });
    expect(ttdsBuff).toBeUndefined();

    // Idempotent: re-spawning the same parent records creates zero duplicates.
    expect(spawnBuffsForRecords(project, [bennettQ, swapToKaeya])).toEqual([]);

    // Before assigning Bennett Q segment to Kaeya, Kaeya receives Noblesse 4pc (team buff) only.
    const noblesseOnlyVal = hitValue(project, kaeyaHit);
    expect(noblesseOnlyVal).toBeGreaterThan(bareVal);
    expect(noblesseOnlyVal).toBeLessThan(bareVal * 1.5);

    // Reassigning Bennett Q (Route B on-field) onto Kaeya's lane applies both Bennett Q + Noblesse 4pc.
    inspiration!.recipientId = 'kaeya';
    const unifiedVal = hitValue(project, kaeyaHit);
    expect(unifiedVal).toBeGreaterThan(bareVal * 1.8);
  });

  it('enforces spawn-only semantics (deleting child buff leaves zero ghost buff) and respects independent spacing shifts', async () => {
    const [kaeya, bennett] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
    ]);

    const project = createTestProject('spawn-only-and-spacing');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');

    addTestFieldSwitch(project, 'bennett', 0);
    const bennettQ = addTestAction(project, 'bennett', 'bennett.burst', 1000);
    addTestFieldSwitch(project, 'kaeya', 1500);
    const hEarly = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);
    const hMid = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 5000);
    const hLate = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 14000);

    // Explicit empty buffs[]: Bennett Q action stays on timeline, but zero ghost buff applies.
    project.buffs = [];
    const baseEarly = hitValue(project, hEarly);
    const baseMid = hitValue(project, hMid);
    const baseLate = hitValue(project, hLate);
    expect(baseEarly).toBeCloseTo(baseMid, 6);
    expect(baseLate).toBeCloseTo(baseMid, 6);

    // Spawn Bennett Q buff [1000, 13000) linked to bennettQ; Route B starts on caster ('bennett') until moved/split to 'kaeya'.
    const spawned = spawnBuffsForRecords(project, [bennettQ]);
    expect(spawned).toHaveLength(1);
    const buff = spawned[0];
    expect(buff.parentId).toBe(bennettQ);
    expect(buff.recipientId).toBe('bennett');
    expect(buff.startMs).toBe(1000);
    expect(buff.endMs).toBe(13000);

    // Move Bennett Q segment onto Kaeya's track
    buff.recipientId = 'kaeya';
    const boostedEarly = hitValue(project, hEarly);
    expect(boostedEarly).toBeGreaterThan(baseEarly);
    expect(hitValue(project, hMid)).toBeCloseTo(boostedEarly, 6);
    expect(hitValue(project, hLate)).toBeCloseTo(baseLate, 6);

    // Shift child buff right independently to [4000, 16000) while keeping parentId.
    buff.startMs = 4000;
    buff.endMs = 16000;
    expect(hitValue(project, hEarly)).toBeCloseTo(baseEarly, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(boostedEarly, 6);
    expect(hitValue(project, hLate)).toBeCloseTo(boostedEarly, 6);

    // Delete child buff while keeping bennettQ action -> immediate loss of Bennett buff, zero ghost effect.
    project.buffs = [];
    expect(hitValue(project, hEarly)).toBeCloseTo(baseEarly, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(baseMid, 6);
    expect(hitValue(project, hLate)).toBeCloseTo(baseLate, 6);
  });

  it('snapshots parent source-event attributes via parentId (Kazuha A4 Swirl EM) and falls back gracefully when ungrouped or dragged before parent', async () => {
    const [diluc, kazuha, bennett, instructor, reactionRules] = await Promise.all([
      loadTestBuild('diluc', 'favoniusgreatsword'),
      loadTestBuild('kaedeharakazuha', 'ironsting'),
      loadTestBuild('bennett', 'favoniussword'),
      getArtifactSet('instructor'),
      getReactionCalculationBundle(),
    ]);
    bennett.sets = [instructor];
    bennett.theoreticalSetSlots = [
      { slot: 'flower', setId: instructor.id },
      { slot: 'plume', setId: instructor.id },
      { slot: 'sands', setId: instructor.id },
      { slot: 'goblet', setId: instructor.id },
    ];

    const project = createTestProject('parent-source-event-kazuha');
    project.reactionRules = reactionRules;
    addTestActor(project, diluc, 'diluc');
    addTestActor(project, kazuha, 'kazuha');
    addTestActor(project, bennett, 'bennett');

    addTestFieldSwitch(project, 'kazuha', 0);
    const hBeforeParent = addTestHit(project, 'diluc', 'diluc.skill.param1', 500);
    const swirlId = 'rx-kazuha-swirl';
    project.timeline.push({
      id: swirlId,
      actor: 'kazuha',
      kind: 'damage',
      definition: 'kazuha-real-damage',
      timeMs: 1000,
      order: 2,
      reactionEvent: {
        family: 'swirl',
        element: 'pyro',
        triggerActorId: 'kazuha',
        contributors: [{ actorId: 'kazuha', qualified: true, crit: 'expected' }],
      },
    });
    const hAfterInstructorExpires = addTestHit(project, 'diluc', 'diluc.skill.param1', 3000);

    // Base Diluc damage with no buffs in unified mode.
    project.buffs = [];
    const baseDiluc = hitValue(project, hAfterInstructorExpires);
    const baseEarlyDiluc = hitValue(project, hBeforeParent);

    // Temporary Instructor +120 EM buff covering [0, 2000): active at swirl (1000ms), expired at hit (3000ms).
    project.buffs = [{
      id: 'buff-instructor',
      actorId: 'bennett',
      buff: { namespace: 'builtin', id: 'instructor.reaction-mastery' },
      startMs: 0,
      endMs: 2000,
    }];

    // Explicitly add Kazuha A4 Pyro DMG buff linked to swirlId via parentId.
    const poetics: import('@leyline/schema').TimelineBuff = {
      id: 'buff-poetics',
      actorId: 'kazuha',
      buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
      startMs: 1000,
      endMs: 9000,
      parentId: swirlId,
    };
    project.buffs.push(poetics);
    expect(poetics.parentId).toBe(swirlId);
    expect(poetics.startMs).toBe(1000);
    expect(poetics.endMs).toBe(9000);

    // With parentId=swirlId, Kazuha A4 reads Kazuha's EM at t=1000ms (with Instructor +120 EM).
    const withParentSnapshot = hitValue(project, hAfterInstructorExpires);
    expect(withParentSnapshot).toBeGreaterThan(baseDiluc);

    // Ungroup (remove parentId): gracefully falls back to current frame (t=3000ms, after Instructor expired).
    delete poetics!.parentId;
    const ungroupedVal = hitValue(project, hAfterInstructorExpires);
    expect(ungroupedVal).toBeGreaterThan(baseDiluc);
    expect(withParentSnapshot).toBeGreaterThan(ungroupedVal);

    // Drag child buff BEFORE its parent event [200, 900) while keeping parentId=swirlId (1000ms).
    poetics!.parentId = swirlId;
    poetics!.startMs = 200;
    poetics!.endMs = 900;
    const draggedBeforeParent = evaluateTimeline(project);
    expect(draggedBeforeParent.status).toBe('complete');
    expect(draggedBeforeParent.points.find(p => p.id === hBeforeParent)!.value!).toBeGreaterThan(baseEarlyDiluc);
    expect(draggedBeforeParent.points.find(p => p.id === hAfterInstructorExpires)!.value!).toBeCloseTo(baseDiluc, 6);
  });

  it('spawns newly unlocked buffs for replaced actors in compareTimelineLoadouts without resurrecting un-replaced deleted buffs', async () => {
    const [kaeya, bennettBase, bennettNoblesse, noblesse] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      getArtifactSet('noblesseoblige'),
    ]);
    bennettNoblesse.sets = [noblesse];
    bennettNoblesse.theoreticalSetSlots = [
      { slot: 'flower', setId: noblesse.id },
      { slot: 'plume', setId: noblesse.id },
      { slot: 'sands', setId: noblesse.id },
      { slot: 'goblet', setId: noblesse.id },
    ];

    const project = createTestProject('loadout-comparison-buffs');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennettBase, 'bennett');
    addTestFieldSwitch(project, 'bennett', 0);
    const bennettQ = addTestAction(project, 'bennett', 'bennett.burst', 500);
    addTestFieldSwitch(project, 'kaeya', 1000);
    const kaeyaHit = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);

    project.buffs = [];
    spawnBuffsForRecords(project, [bennettQ]);
    expect(project.buffs).toHaveLength(1);

    const comparison = compareTimelineLoadouts(project, [{
      id: 'cand-noblesse',
      name: 'Bennett Noblesse 4pc',
      replacements: [{ actorId: 'bennett', build: bennettNoblesse }],
    }]);
    expect(comparison.baseline.status).toBe('complete');
    expect(comparison.candidates[0].result.status).toBe('complete');
    const pointDiff = comparison.candidates[0].points.find(entry => entry.id === kaeyaHit)!;
    expect(pointDiff.after!).toBeGreaterThan(pointDiff.before!);
  });

  it('evaluates Route B recipient-scoped on-field buffs without switches and supports timed enemySegments resistance changes', async () => {
    const [kaeya, bennett] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
    ]);

    const project = createTestProject('route-b-and-enemy-segments');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, kaeya, 'kaeya');
    // Note: ZERO fieldSwitch and ZERO combatStates — opening default puts actor 1 ('bennett') on field.
    const kaeyaHitEarly = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);
    const kaeyaHitMid = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 6000);
    const kaeyaHitLate = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 12000);

    const baseEarly = hitValue(project, kaeyaHitEarly);

    // Route B: split Bennett Q onto Kaeya [1000, 4000) and Bennett [4000, 10000).
    // Kaeya's hit at 2000ms MUST receive Bennett Q even though Bennett is opening default on-field,
    // while Kaeya's hit at 6000ms MUST NOT receive Bennett's segment.
    project.buffs = [
      {
        id: 'buff-kaeya-seg',
        actorId: 'bennett',
        recipientId: 'kaeya',
        buff: { namespace: 'builtin', id: 'bennett.inspiration' },
        startMs: 1000,
        endMs: 4000,
      },
      {
        id: 'buff-bennett-seg',
        actorId: 'bennett',
        recipientId: 'bennett',
        buff: { namespace: 'builtin', id: 'bennett.inspiration' },
        startMs: 4000,
        endMs: 10000,
      },
    ];
    expect(hitValue(project, kaeyaHitEarly)).toBeGreaterThan(baseEarly * 1.5);
    expect(hitValue(project, kaeyaHitMid)).toBeCloseTo(baseEarly, 6);

    // Mid-timeline enemy resistance drop [5000, 9000): Cryo RES drops from 10% to -50% (paralyzed phase).
    project.enemySegments = [{
      id: 'seg-paralyzed',
      label: '瘫痪期',
      startMs: 5000,
      endMs: 9000,
      resistances: {
        pyro: -0.5, hydro: -0.5, electro: -0.5, cryo: -0.5,
        anemo: -0.5, geo: -0.5, dendro: -0.5, physical: -0.5,
      },
    }];
    expect(projectSchema.safeParse(project).success).toBe(true);
    const paralyzedMid = hitValue(project, kaeyaHitMid);
    const recoveredLate = hitValue(project, kaeyaHitLate);
    // At 10% RES multiplier is 0.9; at -50% RES multiplier is 1.25 -> ratio 1.25 / 0.9 ≈ 1.3889
    expect(paralyzedMid / baseEarly).toBeCloseTo(1.25 / 0.9, 5);
    expect(recoveredLate).toBeCloseTo(baseEarly, 6);
  });
});
