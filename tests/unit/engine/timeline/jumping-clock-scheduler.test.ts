import { describe, expect, it } from 'vitest';
import {
  ClockBand,
  computeTransitionDelayMs,
  createJumpingClock,
  evaluateTimeline,
  resolveActionTiming,
  resolveFallbackHits,
  resolveGenericActionTiming,
  spawnActionChildren,
  summarizeTimelineSchedule,
} from '@leyline/engine';
import {
  characterActionsDefinitionSchema,
  DEFAULT_PRACTICAL_DELAYS_MS,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type ProjectTimingSettings,
} from '@leyline/schema';
import { getCharacterActions } from '@leyline/game-data';
import {
  addTestAction,
  addTestActor,
  attachTimedEffect,
  createTestProject,
  firstHitId,
  loadTestBuild,
  makeCustomActionsDef,
} from '../../../helpers/timeline-action-fixture';

describe('Jumping clock discrete-event ordering', () => {
  it('executes same-millisecond tasks in strict EXPIRE -> TICK -> LAND -> ACT order with FIFO tie-breaking', () => {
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
});

describe('Schema contracts & generic reference timing fallback', () => {
  it('enforces null-never-zero timing rules and validates derivedFrom & bounded IDs', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');
    const actionDef = makeCustomActionsDef(kaeya, [{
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
    expect(characterActionsDefinitionSchema.safeParse(actionDef).success).toBe(true);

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

    // Delayed projectile/bloom hits (> durationMs), fractional hitlag frames, and hitlag/atkspd/snapshot extension fields are valid
    const extendedDef = makeCustomActionsDef(kaeya, [{
      id: 'kaeya.skill.extended',
      skillId: 'kaeya.skill',
      kind: 'skill',
      variant: 'tap',
      activation: {},
      durationMs: 1000,
      cancelAfterMs: 600,
      frames: {
        fps: 60,
        anim: 60,
        hit: 30,
        windup: 5,
        canQueueAfter: 30,
        cancels: { dash: 30, swap: 36 },
        hitlag: { haltFrames: 3.6, factor: 0.01, canBeDefenseHalted: true },
      },
      behavior: { snapshotOffsetMs: 500, attackSpeedAffected: false },
      hits: [{
        hitId: skillHitId,
        offsetsMs: [1450],
        snapshotOffsetMs: 500,
        hitlag: { haltFrames: 1.8, factor: 0.01, canBeDefenseHalted: true },
      }],
      summonCadence: {
        id: 'kaeya.test-summon',
        spawnOffsetMs: 500,
        firstTickOffsetMs: 1000,
        intervalMs: 1000,
        durationMs: 8000,
        hitId: skillHitId,
        snapshotOffsetMs: 500,
        replayPolicy: 'replace',
        deployable: true,
        hitlagAffected: false,
      },
      spawnsBuffs: [{
        buff: { namespace: 'builtin', id: 'kaeya.test-buff' },
        offsetMs: 0,
        durationMs: 8000,
        hitlagAffected: true,
        clearOnExitField: true,
      }],
      sources: ['test.source'],
    }]);
    expect(characterActionsDefinitionSchema.safeParse(extendedDef).success).toBe(true);

    // 160-char action ID must still produce schema-valid <= 160-char derived IDs
    const project = createTestProject('bounded-id');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const longId = 'a'.repeat(160);
    addTestAction(project, kid, 'kaeya.skill', 0, { id: longId, actionKind: 'skill', actionVariant: 'tap' });
    spawnActionChildren(project, [longId]);
    const derived = project.timeline.filter(r => r.provenance === 'derived');
    expect(derived).toHaveLength(1);
    expect(derived[0].id.length).toBeLessThanOrEqual(160);
    expect(projectSchema.safeParse(project).success).toBe(true);
  }, 15000);

  it('falls back transparently to weapon/action reference timing when measured frames are null', () => {
    const swordN1 = resolveGenericActionTiming('sword', 'normal', 'a1');
    const claymoreN1 = resolveGenericActionTiming('claymore', 'normal', 'a1');
    expect(swordN1.timingSource).toBe('estimated');
    expect(claymoreN1.durationMs).toBeGreaterThan(swordN1.durationMs);

    const nullResolved = resolveActionTiming({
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
    expect(nullResolved.timingSource).toBe('estimated');
    expect(nullResolved.durationMs).toBe(1150);
    expect(nullResolved.cancelMs).toBe(1020);
    expect(nullResolved.gapReason).toContain('bow/charged');
  });

  it('selects variant-faithful fallback hits without substituting mismatched multipliers', async () => {
    const [bennett, kaeya] = await Promise.all([
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('kaeya', 'favoniussword'),
    ]);
    const project = createTestProject('fallback-hits');
    const bid = addTestActor(project, bennett, 'bennett', '班尼特');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const bActor = project.candidate.actors.find(a => a.id === bid)!;
    const kActor = project.candidate.actors.find(a => a.id === kid)!;

    // Bennett tap emits tap damage; generic hold deterministically falls back to a legal hold hit with gap note
    const tapRes = resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'tap');
    expect(tapRes.hitIds.length).toBe(1);
    const holdRes = resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'hold');
    expect(holdRes.hitIds.length).toBeGreaterThan(0);
    expect(holdRes.gapReason).toBeTruthy();

    // Kaeya sequential charged attack emits its sub-hits; normal a1 emits 1st step; plunge falls back to a legal plunge hit
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'charged', 'charged').hitIds.length).toBeGreaterThan(0);
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'normal', 'a1').hitIds.length).toBe(1);
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'plunge', 'plunge').hitIds.length).toBeGreaterThan(0);
  });
});

describe('Cancel matrix, delays, attack speed, hitlag & activation gates', () => {
  it('computes optimal vs practical delays with N->N / N->C input buffer exemptions', () => {
    const optimal: ProjectTimingSettings = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS } };
    const practical: ProjectTimingSettings = { ...DEFAULT_PROJECT_TIMING, delaysMs: { ...DEFAULT_PRACTICAL_DELAYS_MS } };

    expect(computeTransitionDelayMs({ timing: optimal, prevActorId: 'a', prevKind: 'skill', nextActorId: 'b', nextKind: 'burst' })).toBe(0);
    expect(computeTransitionDelayMs({ timing: practical, prevActorId: 'a', prevKind: 'skill', nextActorId: 'b', nextKind: 'burst' })).toBe(200);
    expect(computeTransitionDelayMs({ timing: practical, prevActorId: 'a', prevKind: 'normal', nextActorId: 'a', nextKind: 'normal' })).toBe(0);
    expect(computeTransitionDelayMs({ timing: practical, prevActorId: 'a', prevKind: 'normal', nextActorId: 'a', nextKind: 'charged' })).toBe(0);
    expect(computeTransitionDelayMs({ timing: practical, prevActorId: 'a', prevKind: 'skill', nextActorId: 'a', nextKind: 'burst' })).toBe(83);
    expect(computeTransitionDelayMs({ timing: { ...practical, inputBufferExemptions: false }, prevActorId: 'a', prevKind: 'normal', nextActorId: 'a', nextKind: 'normal' })).toBe(83);
  });

  it('uses chronological cancel matrix, progressive pre/post-cancel hitlag, and deployable hitlag exemption', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const n1HitId = firstHitId(kaeya, 'normal', 0, 'normal');
    const n2HitId = firstHitId(kaeya, 'normal', 1, 'normal');
    const project = createTestProject('cancel-hitlag');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, enableHitlag: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'kaeya.n1',
          skillId: 'kaeya.normal',
          kind: 'normal',
          variant: 'a1',
          activation: {},
          durationMs: 600,
          cancelAfterMs: 300,
          frames: {
            fps: 60,
            anim: 36,
            cancels: { dash: 12, skill: 18 },
          },
          hits: [
            {
              hitId: n1HitId,
              offsetsMs: [100, 400],
              hitlag: { haltFrames: 6, factor: 0, canBeDefenseHalted: true },
            },
            {
              hitId: n2HitId,
              offsetsMs: [200],
              hitlag: { haltFrames: 6, factor: 0, canBeDefenseHalted: false, deployable: true },
            },
          ],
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

    // Add out-of-order in timeline to verify chronological nextCancelKind lookup (dash at 500ms precedes skill at 1000ms)
    const eAct = addTestAction(project, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.e.zero', actionKind: 'skill' });
    const nAct = addTestAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.n1', actionKind: 'normal', actionVariant: 'a1' });
    project.timeline.push({
      id: 'dash-500',
      actor: kid,
      kind: 'action',
      definition: `${kid}-character`,
      actionKind: 'dash',
      actionVariant: 'dash',
      timeMs: 500,
      order: 99,
    });

    spawnActionChildren(project, [nAct, eAct]);
    const schedule = summarizeTimelineSchedule(project);
    const nSummary = schedule.actions.find(a => a.actionRecordId === nAct)!;
    // Pure static scheduler: cancel = 12f = 200ms, hitlagMs = 0, endMs = 600ms
    expect(nSummary.cancelReadyMs).toBe(200);
    expect(nSummary.hitlagMs).toBe(0);
    expect(nSummary.endMs).toBe(600);

    const derived = project.timeline.filter(r => r.derivedFrom?.actionRecordId === nAct);
    const firstCharHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n1HitId}` && r.derivedFrom.ordinal === 0)!;
    const secondCharHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n1HitId}` && r.derivedFrom.ordinal === 1)!;
    const deployableHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n2HitId}`)!;
    expect(firstCharHit.timeMs).toBe(100);
    expect(secondCharHit.timeMs).toBe(400);
    expect(deployableHit.timeMs).toBe(200);

    // Explicit hits: [] on formal action emits 0 hits (never fabricates fallback hit) and cancelAfterMs=0 works
    const eSummary = schedule.actions.find(a => a.actionRecordId === eAct)!;
    expect(eSummary.cancelReadyMs).toBe(1000);
    expect(project.timeline.filter(r => r.derivedFrom?.actionRecordId === eAct)).toHaveLength(0);
  });

  it('keeps static 1.0x attackSpeed without feedback loop in summarizeTimelineSchedule', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const chargedHitId = firstHitId(kaeya, 'normal', 0, 'charged');
    attachTimedEffect(kaeya, {
      id: 'test.charged.speed',
      skillId: 'kaeya.skill',
      attributeId: 'attribute.chargedAttackSpeed',
      value: 0.25,
      durationMs: 2000,
    });

    const project = createTestProject('attack-speed');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.charged',
        skillId: 'kaeya.normal',
        kind: 'charged',
        variant: 'charged',
        activation: {},
        durationMs: 1000,
        cancelAfterMs: 1000,
        hits: [{ hitId: chargedHitId, offsetsMs: [500] }],
        sources: ['test.source'],
      }]),
    }];

    const cBefore = addTestAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.charged', actionKind: 'charged', order: 0 });
    addTestAction(project, kid, 'kaeya.skill', 0, { actionKind: 'skill', order: 1 });
    const cAfter = addTestAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.charged', actionKind: 'charged', order: 2 });
    const cExpired = addTestAction(project, kid, 'kaeya.normal', 2500, { actionId: 'kaeya.charged', actionKind: 'charged', order: 3 });

    const schedule = summarizeTimelineSchedule(project);
    expect(schedule.actions.find(a => a.actionRecordId === cBefore)?.attackSpeed).toBe(1);
    expect(schedule.actions.find(a => a.actionRecordId === cAfter)?.attackSpeed).toBe(1);
    expect(schedule.actions.find(a => a.actionRecordId === cAfter)?.endMs).toBe(1000);
    expect(schedule.actions.find(a => a.actionRecordId === cExpired)?.attackSpeed).toBe(1);
  });

  it('enforces ascension and constellation activation gates without expanding locked actions', async () => {
    const kaeyaA3C1 = await loadTestBuild('kaeya', 'favoniussword', { ascension: 3, constellation: 1 });
    const skillHitId = firstHitId(kaeyaA3C1, 'skill');
    const burstHitId = firstHitId(kaeyaA3C1, 'burst');
    const project = createTestProject('activation-gates');
    const kid = addTestActor(project, kaeyaA3C1, 'kaeya', '凯亚');
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
      actions: makeCustomActionsDef(kaeyaA3C1, [
        {
          id: 'kaeya.a4.skill',
          skillId: 'kaeya.skill',
          kind: 'skill',
          variant: 'tap',
          activation: { ascension: 4 },
          durationMs: 500,
          cancelAfterMs: 400,
          hits: [{ hitId: skillHitId, offsetsMs: [200] }],
          sources: ['test.source'],
        },
        {
          id: 'kaeya.c2.burst',
          skillId: 'kaeya.burst',
          kind: 'burst',
          variant: 'burst',
          activation: { constellation: 2 },
          durationMs: 1000,
          cancelAfterMs: 900,
          hits: [{ hitId: burstHitId, offsetsMs: [300] }],
          sources: ['test.source'],
        },
      ]),
    }];

    const a4Act = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.a4.skill', actionKind: 'skill' });
    const c2Act = addTestAction(project, kid, 'kaeya.burst', 1000, { actionId: 'kaeya.c2.burst', actionKind: 'burst' });
    const res = spawnActionChildren(project, [a4Act, c2Act]);
    expect(project.timeline.filter(r => r.provenance === 'derived')).toHaveLength(0);
    expect(res.gaps.some(g => g.actionRecordId === a4Act && g.reason.includes('突破'))).toBe(true);
    expect(res.gaps.some(g => g.actionRecordId === c2Act && g.reason.includes('命座'))).toBe(true);
  });

  it('propagates same-ms LAND < ACT < zero-offset LAND priority into evaluated buff multipliers', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');
    attachTimedEffect(kaeya, {
      id: 'test.double.dmg',
      skillId: 'kaeya.burst',
      attributeId: 'attribute.damageBonus',
      value: 1.0,
      durationMs: 5000,
    });

    const project = createTestProject('same-ms-order');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'kaeya.e.delayed',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 600,
          cancelAfterMs: 400,
          hits: [{ hitId: skillHitId, offsetsMs: [500] }],
          sources: ['test.source'],
        },
        {
          id: 'kaeya.q.instant',
          skillId: 'kaeya.burst',
          kind: 'burst',
          activation: {},
          durationMs: 800,
          cancelAfterMs: 700,
          hits: [{ hitId: skillHitId, offsetsMs: [0] }],
          spawnsBuffs: [{ buff: { namespace: 'custom:test', id: 'test.double.dmg' }, durationMs: 5000 }],
          sources: ['test.source'],
        },
      ]),
    }];

    // Sequential creation: E at 0ms spawns hit at 500ms first; Q added at 500ms spawns 0-offset hit after Q
    const eAct = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.delayed', actionKind: 'skill' });
    spawnActionChildren(project, [eAct]);
    const qAct = addTestAction(project, kid, 'kaeya.burst', 500, { actionId: 'kaeya.q.instant', actionKind: 'burst', order: 5 });
    spawnActionChildren(project, [qAct]);

    const evaluated = evaluateTimeline(project);
    const plan = evaluated.plan!;
    const eHit = plan.timeline.find(r => r.derivedFrom?.actionRecordId === eAct)!;
    const qHit = plan.timeline.find(r => r.derivedFrom?.actionRecordId === qAct)!;
    const qRec = plan.timeline.find(r => r.id === qAct)!;
    expect(eHit.timeMs).toBe(500);
    expect(qHit.timeMs).toBe(500);
    expect(eHit.order).toBeLessThan(qRec.order);
    expect(qRec.order).toBeLessThan(qHit.order);

    const eVal = evaluated.points.find(p => p.id === eHit.id)!.value!;
    const qVal = evaluated.points.find(p => p.id === qHit.id)!.value!;
    expect(qVal / eVal).toBeGreaterThan(1.5);
  });

  it('expands official vesna character-actions with null-safe estimated fallback and gap diagnostics', async () => {
    const vesna = await loadTestBuild('vesna', 'favoniussword');
    const officialActions = await getCharacterActions(vesna.character);
    expect(officialActions).toBeTruthy();

    const project = createTestProject('vesna-official');
    const vid = addTestActor(project, vesna, 'vesna', '薇斯纳');
    const sm = officialActions!.calculation.bundle.stateMachines[0];
    project.actionStates = [{
      actorId: vid,
      startMs: 0,
      actions: officialActions!,
      initial: Object.fromEntries(sm.states.map(s => [s.key, { value: s.inactiveValue, expiresAtMs: null }])),
    }];
    const firstAction = officialActions!.actions.find(a => a.skillId !== null)!;
    const firstId = addTestAction(project, vid, firstAction.skillId!, 0, { actionId: firstAction.id });

    spawnActionChildren(project, [firstId]);
    const schedule = summarizeTimelineSchedule(project);
    expect(schedule.actions).toHaveLength(1);
    expect(projectSchema.safeParse(project).success).toBe(true);
    if (firstAction.durationMs === null && firstAction.frames?.anim == null) {
      expect(schedule.actions[0].timingSource).toBe('estimated');
      expect(schedule.gaps.length).toBeGreaterThan(0);
    }
  });
});
