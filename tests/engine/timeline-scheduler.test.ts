import { beforeAll, describe, expect, it } from 'vitest';
import {
  ClockBand,
  createJumpingClock,
  estimateActionTiming,
  evaluateTimeline,
  isActionVariantEffective,
  listActionCandidateHits,
  resolveActionTiming,
  resolveFallbackHits,
  resolveGenericActionTiming,
  spawnActionChildren,
  summarizeTimelineSchedule,
} from '@leyline/engine';
import { getCharacter, getCharacterActions } from '@leyline/game-data';
import {
  characterActionsDefinitionSchema,
  projectSchema,
  type Build,
} from '@leyline/schema';
import { loadTestBuild } from '../helpers/test-fixtures';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineFieldSwitch,
  addTimelineHit,
  attachTimedEffect,
  createTimelineProject,
  firstHitId,
  makeCustomActionsDef,
} from '../helpers/timeline-fixtures';

describe('timeline jumping clock scheduler, cancel matrix, hitlag, and fallback derivation', () => {
  let kaeya: Build;
  let bennett: Build;
  let furina: Build;
  let yae: Build;
  let vesna: Build;
  let ganyu: Build;
  let zhongli: Build;
  let yoimiya: Build;
  let nahida: Build;

  beforeAll(async () => {
    [kaeya, bennett, furina, yae, vesna, ganyu, zhongli, yoimiya, nahida] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('furina', 'splendoroftranquilwaters'),
      loadTestBuild('yaemiko', 'favoniuscodex'),
      loadTestBuild('vesna', 'favoniussword'),
      loadTestBuild('ganyu', 'favoniuswarbow'),
      loadTestBuild('zhongli', 'favoniuslance'),
      loadTestBuild('yoimiya', 'favoniuswarbow'),
      loadTestBuild('nahida', 'favoniuscodex'),
    ]);
  });

  it('orders same-millisecond tasks strictly as EXPIRE -> TICK -> LAND -> ACT with FIFO tie-breaking', () => {
    const clock = createJumpingClock(0);
    const trace: string[] = [];

    clock.schedule(500, ClockBand.ACT, () => trace.push('500:ACT-1'));
    clock.schedule(500, ClockBand.LAND, () => trace.push('500:LAND-1'));
    clock.schedule(500, ClockBand.TICK, () => trace.push('500:TICK-1'));
    clock.schedule(500, ClockBand.EXPIRE, () => trace.push('500:EXPIRE-1'));
    clock.schedule(500, ClockBand.ACT, () => trace.push('500:ACT-2'));
    clock.schedule(250, ClockBand.LAND, () => {
      trace.push('250:LAND');
      clock.schedule(250, ClockBand.EXPIRE, () => trace.push('250:EXPIRE-nested'));
      clock.schedule(100, ClockBand.LAND, () => trace.push('250:LATECOMER'));
    });

    clock.drain();
    expect(trace).toEqual([
      '250:LAND',
      '250:EXPIRE-nested',
      '250:LATECOMER',
      '500:EXPIRE-1',
      '500:TICK-1',
      '500:LAND-1',
      '500:ACT-1',
      '500:ACT-2',
    ]);
    expect(clock.now).toBe(500);
    expect(clock.latecomers).toBe(1);
    expect(clock.processed).toBe(8);
  });

  it('validates null-never-zero timing contracts, bounded derived IDs, and generic reference fallback', () => {
    const skillHitId = firstHitId(kaeya, 'skill');
    const nullDef = makeCustomActionsDef(kaeya, [{
      id: 'kaeya.skill.measured',
      skillId: 'kaeya.skill',
      kind: 'skill',
      variant: 'tap',
      activation: {},
      durationMs: null,
      cancelAfterMs: null,
      frames: { anim: null, hit: null, cancels: { dash: null } },
      hits: [{ hitId: skillHitId, offsetsMs: [null] }],
      sources: ['test.source'],
    }]);
    expect(characterActionsDefinitionSchema.safeParse(nullDef).success).toBe(true);

    const invalidCancel = makeCustomActionsDef(kaeya, [{
      id: 'kaeya.skill.bad',
      skillId: 'kaeya.skill',
      activation: {},
      durationMs: 300,
      cancelAfterMs: 400,
      hits: [],
      sources: ['test.source'],
    }]);
    expect(characterActionsDefinitionSchema.safeParse(invalidCancel).success).toBe(false);

    const project = createTimelineProject('bounded-id');
    const kid = addTimelineActor(project, kaeya, 'kaeya', '凯亚');
    const longId = 'a'.repeat(160);
    addTimelineAction(project, kid, 'kaeya.skill', 0, { id: longId, actionKind: 'skill', actionVariant: 'tap' });
    spawnActionChildren(project, [longId]);
    const derived = project.timeline.filter(r => r.provenance === 'derived');
    expect(derived).toHaveLength(1);
    expect(derived[0].id.length).toBeLessThanOrEqual(160);
    expect(projectSchema.safeParse(project).success).toBe(true);

    const swordN1 = resolveGenericActionTiming('sword', 'normal', 'a1');
    const claymoreN1 = resolveGenericActionTiming('claymore', 'normal', 'a1');
    expect(swordN1.timingSource).toBe('estimated');
    expect(claymoreN1.durationMs).toBeGreaterThan(swordN1.durationMs);

    const bowCharged = resolveActionTiming({
      weaponType: 'bow',
      kind: 'charged',
      actionDef: {
        id: 'bow.charged',
        skillId: null,
        activation: {},
        durationMs: null,
        cancelAfterMs: null,
        frames: { anim: null, cancels: { dash: null } },
        hits: [],
        sources: ['s'],
      },
    });
    expect(bowCharged.timingSource).toBe('estimated');
    expect(bowCharged.durationMs).toBe(1150);
    expect(bowCharged.cancelMs).toBe(1020);
  });

  it('defaults field switches to 100ms, honors durationOverrideMs, rejects legacy timing, and applies cancel-matrix fallback', async () => {
    const swapProject = createTimelineProject('swap-100ms');
    const swapActor = addTimelineActor(swapProject, kaeya, 'kaeya', '凯亚');
    const swDefaultId = addTimelineFieldSwitch(swapProject, swapActor, 400);
    const swOverrideId = addTimelineFieldSwitch(swapProject, swapActor, 900, { durationOverrideMs: 250 });
    const swZeroId = addTimelineFieldSwitch(swapProject, swapActor, 1500, { durationOverrideMs: 0 });
    const swDefault = swapProject.timeline.find(r => r.id === swDefaultId)!;
    const swOverride = swapProject.timeline.find(r => r.id === swOverrideId)!;
    const swZero = swapProject.timeline.find(r => r.id === swZeroId)!;

    expect(estimateActionTiming(swapProject, swDefault)).toMatchObject({
      kind: 'swap',
      windupMs: 100,
      timingSource: 'measured',
    });
    expect(estimateActionTiming(swapProject, swOverride)).toMatchObject({
      kind: 'swap',
      windupMs: 250,
      timingSource: 'override',
    });
    expect(estimateActionTiming(swapProject, swZero)).toMatchObject({
      kind: 'swap',
      windupMs: 0,
      timingSource: 'override',
    });
    const swapSchedule = summarizeTimelineSchedule(swapProject);
    expect(swapSchedule.actions.find(a => a.actionRecordId === swDefaultId)).toMatchObject({
      kind: 'swap',
      windupMs: 100,
      cancelReadyMs: 500,
      endMs: 500,
      timingSource: 'measured',
    });
    expect(swapSchedule.actions.find(a => a.actionRecordId === swOverrideId)).toMatchObject({
      kind: 'swap',
      windupMs: 250,
      cancelReadyMs: 1150,
      endMs: 1150,
      timingSource: 'override',
    });
    expect(swapSchedule.actions.find(a => a.actionRecordId === swZeroId)).toMatchObject({
      kind: 'swap',
      windupMs: 0,
      cancelReadyMs: 1500,
      endMs: 1500,
      timingSource: 'override',
    });
    expect(projectSchema.safeParse({
      ...swapProject,
      timing: {
        mode: 'optimal',
        delaysMs: { swap: 0, skill: 0, burst: 0, attack: 0, charge: 0, aim: 0, dash: 0, jump: 0 },
      },
    }).success).toBe(false);

    const furinaActions = await getCharacterActions(furina.character);
    const caDef = furinaActions!.actions.find(a => a.id === 'furina.charged')!;
    const caToCa = resolveActionTiming({ weaponType: 'sword', kind: 'charged', nextKind: 'charged', actionDef: caDef });
    const caToSwap = resolveActionTiming({ weaponType: 'sword', kind: 'charged', nextKind: 'swap', actionDef: caDef });
    expect(caToCa.cancelMs).toBe(4217);
    expect(caToSwap.cancelMs).toBe(550);

    // Out-of-order insertion still resolves chronological next cancel kind (dash at 500ms precedes skill at 1000ms).
    const project = createTimelineProject('cancel-static');
    const kid = addTimelineActor(project, kaeya, 'kaeya', '凯亚');
    const n1HitId = firstHitId(kaeya, 'normal', 0, 'normal');
    const speedKaeya = structuredClone(kaeya);
    attachTimedEffect(speedKaeya, {
      id: 'test.charged.speed',
      skillId: 'kaeya.skill',
      attributeId: 'attribute.chargedAttackSpeed',
      value: 0.25,
      durationMs: 2000,
    });
    project.candidate.actors[0].build = speedKaeya;
    project.actorActions = [{
      actorId: kid,
      actions: makeCustomActionsDef(speedKaeya, [
        {
          id: 'kaeya.n1',
          skillId: 'kaeya.normal',
          kind: 'normal',
          variant: 'a1',
          activation: {},
          durationMs: 600,
          cancelAfterMs: 300,
          frames: { fps: 60, anim: 36, cancels: { dash: 12, skill: 18 }, hitlag: { haltFrames: 6, factor: 0, canBeDefenseHalted: true } },
          hits: [{ hitId: n1HitId, offsetsMs: [100, 400], hitlag: { haltFrames: 6, factor: 0, canBeDefenseHalted: true } }],
          sources: ['test.source'],
        },
        {
          id: 'kaeya.e.zero',
          skillId: 'kaeya.skill',
          kind: 'skill',
          variant: 'tap',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 0,
          hits: [],
          sources: ['test.source'],
        },
      ]),
    }];
    const eAct = addTimelineAction(project, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.e.zero', actionKind: 'skill' });
    const nAct = addTimelineAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.n1', actionKind: 'normal', actionVariant: 'a1' });
    project.timeline.push({ id: 'dash-500', actor: kid, kind: 'action', definition: `${kid}-character`, actionKind: 'dash', actionVariant: 'dash', timeMs: 500, order: 99 });
    spawnActionChildren(project, [nAct, eAct]);
    const schedule = summarizeTimelineSchedule(project);
    const nSummary = schedule.actions.find(a => a.actionRecordId === nAct)!;
    expect(nSummary.cancelReadyMs).toBe(200);
    expect(nSummary.hitlagMs).toBe(0);
    expect(nSummary.attackSpeed).toBe(1);
    expect(nSummary.endMs).toBe(600);
    expect(schedule.actions.find(a => a.actionRecordId === eAct)!.cancelReadyMs).toBe(1000);
    expect(project.timeline.filter(r => r.derivedFrom?.actionRecordId === eAct)).toHaveLength(0);
  });

  it('enforces ascension/constellation activation gates and same-ms LAND < ACT < zero-offset LAND priority', () => {
    const kaeyaLocked = structuredClone(kaeya);
    kaeyaLocked.ascension = 3;
    kaeyaLocked.constellation = 1;
    const skillHitId = firstHitId(kaeya, 'skill');
    const burstHitId = firstHitId(kaeya, 'burst');
    const gated = createTimelineProject('activation-gates');
    const gk = addTimelineActor(gated, kaeyaLocked, 'kaeya');
    gated.actorActions = [{
      actorId: gk,
      actions: makeCustomActionsDef(kaeyaLocked, [
        { id: 'a4.e', skillId: 'kaeya.skill', kind: 'skill', activation: { ascension: 4 }, durationMs: 500, cancelAfterMs: 400, hits: [{ hitId: skillHitId, offsetsMs: [200] }], sources: ['s'] },
        { id: 'c2.q', skillId: 'kaeya.burst', kind: 'burst', activation: { constellation: 2 }, durationMs: 1000, cancelAfterMs: 900, hits: [{ hitId: burstHitId, offsetsMs: [300] }], sources: ['s'] },
      ]),
    }];
    const a4Act = addTimelineAction(gated, gk, 'kaeya.skill', 0, { actionId: 'a4.e', actionKind: 'skill' });
    const c2Act = addTimelineAction(gated, gk, 'kaeya.burst', 1000, { actionId: 'c2.q', actionKind: 'burst' });
    const gatedRes = spawnActionChildren(gated, [a4Act, c2Act]);
    expect(gated.timeline.filter(r => r.provenance === 'derived')).toHaveLength(0);
    expect(gatedRes.gaps.some(g => g.actionRecordId === a4Act && g.reason.includes('突破'))).toBe(true);
    expect(gatedRes.gaps.some(g => g.actionRecordId === c2Act && g.reason.includes('命座'))).toBe(true);

    const boosted = structuredClone(kaeya);
    attachTimedEffect(boosted, { id: 'test.double.dmg', skillId: 'kaeya.burst', attributeId: 'attribute.damageBonus', value: 1.0, durationMs: 5000 });
    const sameMs = createTimelineProject('same-ms-order');
    const sk = addTimelineActor(sameMs, boosted, 'kaeya');
    sameMs.actorActions = [{
      actorId: sk,
      actions: makeCustomActionsDef(boosted, [
        { id: 'e.delayed', skillId: 'kaeya.skill', kind: 'skill', activation: {}, durationMs: 600, cancelAfterMs: 400, hits: [{ hitId: skillHitId, offsetsMs: [500] }], sources: ['s'] },
        {
          id: 'q.instant',
          skillId: 'kaeya.burst',
          kind: 'burst',
          activation: {},
          durationMs: 800,
          cancelAfterMs: 700,
          hits: [{ hitId: skillHitId, offsetsMs: [0] }],
          spawnsBuffs: [{ buff: { namespace: 'custom:test', id: 'test.double.dmg' }, durationMs: 5000 }],
          sources: ['s'],
        },
      ]),
    }];
    const eAct = addTimelineAction(sameMs, sk, 'kaeya.skill', 0, { actionId: 'e.delayed', actionKind: 'skill' });
    spawnActionChildren(sameMs, [eAct]);
    const qAct = addTimelineAction(sameMs, sk, 'kaeya.burst', 500, { actionId: 'q.instant', actionKind: 'burst', order: 5 });
    spawnActionChildren(sameMs, [qAct]);
    const evaluated = evaluateTimeline(sameMs);
    const eHit = evaluated.plan!.timeline.find(r => r.derivedFrom?.actionRecordId === eAct)!;
    const qHit = evaluated.plan!.timeline.find(r => r.derivedFrom?.actionRecordId === qAct)!;
    const qRec = evaluated.plan!.timeline.find(r => r.id === qAct)!;
    expect(eHit.order).toBeLessThan(qRec.order);
    expect(qRec.order).toBeLessThan(qHit.order);
    expect(evaluated.points.find(p => p.id === qHit.id)!.value! / evaluated.points.find(p => p.id === eHit.id)!.value!).toBeGreaterThan(1.5);
  });

  it('resolves deterministic fallback hits and candidate lists for representative multi-form kits', () => {
    const project = createTimelineProject('fallback-spawn');
    const actor = (build: Build) => {
      addTimelineActor(project, build, build.character.id);
      return project.candidate.actors.find(a => a.id === build.character.id)!;
    };
    const [bActor, gActor, zActor, yActor, nActor] = [bennett, ganyu, zhongli, yoimiya, nahida].map(actor);

    expect(resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'tap').hitIds).toHaveLength(1);
    expect(resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'hold').gapReason).toBeTruthy();
    expect(resolveFallbackHits(gActor, 'ganyu.normal', 'charged', 'charged').hitIds).toEqual(['ganyu.normal.param10']);
    expect(resolveFallbackHits(zActor, 'zhongli.skill', 'skill', 'tap').hitIds).toEqual(['zhongli.skill.param2']);
    expect(resolveFallbackHits(yActor, 'yoimiya.skill', 'skill', 'tap')).toEqual({ hitIds: [] });
    expect(resolveFallbackHits(nActor, 'nahida.burst', 'burst', 'burst')).toEqual({ hitIds: [] });

    const ganyuCa = addTimelineAction(project, 'ganyu', 'ganyu.normal', 0, { actionKind: 'charged', actionVariant: 'charged' });
    const zhongliE = addTimelineAction(project, 'zhongli', 'zhongli.skill', 1200, { actionKind: 'skill', actionVariant: 'hold' });
    const yoimiyaE = addTimelineAction(project, 'yoimiya', 'yoimiya.skill', 2400, { actionKind: 'skill', actionVariant: 'tap' });
    const { spawnedRecords } = spawnActionChildren(project, [ganyuCa, zhongliE, yoimiyaE]);
    expect(spawnedRecords.filter(r => r.derivedFrom?.actionRecordId === ganyuCa).map(r => r.damage?.hit.hitId)).toEqual(['ganyu.normal.param10']);
    expect(spawnedRecords.filter(r => r.derivedFrom?.actionRecordId === zhongliE).map(r => r.damage?.hit.hitId)).toEqual(['zhongli.skill.param2']);
    expect(spawnedRecords.filter(r => r.derivedFrom?.actionRecordId === yoimiyaE)).toEqual([]);

    const ganyuAim = listActionCandidateHits(ganyu, 'ganyu.normal', 'aim');
    expect(ganyuAim.filter(item => item.isDefaultPrimary).map(item => item.hitId)).toEqual(['ganyu.normal.param10']);
    expect(listActionCandidateHits(nahida).some(item => item.skillId === 'nahida.burst')).toBe(false);
    expect(listActionCandidateHits(kaeya, undefined, 'swap')).toEqual([]);
  });

  it('maintains chain ordering, particle ICD settlement, and unmeasured Vesna action gaps', async () => {
    const skillHit = firstHitId(kaeya, 'skill');
    const burstHit = firstHitId(kaeya, 'burst');
    const p = createTimelineProject('consistency');
    addTimelineActor(p, kaeya, 'k');
    addTimelineActor(p, yae, 'y');
    const direct = { sourceKind: 'cast' as const, element: 'cryo' as const, countMin: 1, countMax: 1, spawnOffsetMs: 0, travelMs: 20, icdMs: 100 };
    p.actorActions = [{
      actorId: 'k',
      actions: makeCustomActionsDef(kaeya, [
        { id: 'test.e', skillId: 'kaeya.skill', kind: 'skill', activation: {}, durationMs: 600, cancelAfterMs: 400, hits: [{ hitId: skillHit, offsetsMs: [0] }], particles: [direct], sources: ['s'] },
      ]),
    }];
    const first = addTimelineAction(p, 'y', 'yaemiko.skill', 0);
    const second = addTimelineAction(p, 'y', 'yaemiko.skill', 0);
    const cast = addTimelineAction(p, 'k', 'kaeya.burst', 0, { sourceEventIds: [second] });
    p.timeline.push({ id: 'capture', kind: 'capture', actor: 'k', skillId: 'kaeya.burst', timeMs: 0, order: 3, sourceEventIds: [cast] });
    const hit = addTimelineHit(p, 'k', burstHit, 0, { capture: { recordId: 'capture', phase: 'after' }, sourceEventIds: [cast] });
    p.timeline.push({ id: 'pickup', actor: 'k', kind: 'state-change', timeMs: 0, order: 5, particleSource: hit, sourceEventIds: [hit] });
    const out = evaluateTimeline(p);
    expect(out.schedule?.conflicts).toEqual([]);
    const chain = [first, second, cast, 'capture', hit, 'pickup'];
    expect(out.plan!.timeline.filter(r => chain.includes(r.id)).map(r => r.id)).toEqual(chain);

    const icdProj = createTimelineProject('icd');
    addTimelineActor(icdProj, kaeya, 'k');
    icdProj.actorActions = structuredClone(p.actorActions);
    const ids = [0, 100, 199, 200].map(t => addTimelineAction(icdProj, 'k', 'kaeya.skill', t, { actionId: 'test.e' }));
    spawnActionChildren(icdProj, ids);
    expect(summarizeTimelineSchedule(icdProj).particles.map(item => item.arriveMs)).toEqual([20, 120, 220]);

    const vesnaActions = await getCharacterActions(vesna.character);
    if (!vesnaActions) throw new Error('Missing Vesna actions');
    const vp = createTimelineProject('vesna-official');
    const vid = addTimelineActor(vp, vesna, 'vesna');
    vp.actorActions = [{ actorId: vid, actions: vesnaActions }];
    const actDef = vesnaActions.actions.find(a => a.id === 'vesna.skill-enter')!;
    const actId = addTimelineAction(vp, vid, actDef.skillId!, 0, { actionId: actDef.id });
    const vesnaSpawn = spawnActionChildren(vp, [actId]);
    expect(vesnaSpawn.spawnedStates.some(state => state.stateKey === 'vesna.stance' && state.parentId === actId)).toBe(true);
    expect(summarizeTimelineSchedule(vp).actions).toHaveLength(1);
    expect(projectSchema.safeParse(vp).success).toBe(true);
  });

  it('classifies effective action variant overrides and omits empty Kokomi garment stubs', async () => {
    expect(isActionVariantEffective(undefined)).toBe(false);
    expect(isActionVariantEffective({})).toBe(false);
    expect(isActionVariantEffective({
      applications: [{ offsetMs: 100, element: 'hydro', units: 1, icdGroup: 'default', icdTag: 'normal-attack' }],
    })).toBe(false);
    for (const override of [{ hits: [] }, { summonCadence: null }, { spawnsBuffs: [] }, { channel: null }]) {
      expect(isActionVariantEffective(override)).toBe(true);
    }

    const kokomi = await getCharacterActions(await getCharacter('sangonomiyakokomi'));
    const byId = new Map(kokomi!.actions.map(action => [action.id, action]));
    for (const id of ['sangonomiyakokomi.normal.1', 'sangonomiyakokomi.normal.2', 'sangonomiyakokomi.normal.3', 'sangonomiyakokomi.charged']) {
      expect(byId.get(id)!.variants?.garment).toBeUndefined();
    }
    expect(Object.keys(byId.get('sangonomiyakokomi.plunge')!.variants ?? {})).toEqual(['low-plunge', 'collision']);
  });
});
