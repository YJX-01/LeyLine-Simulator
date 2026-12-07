import { describe, expect, it } from 'vitest';
import {
  ClockBand,
  computeTransitionDelayMs,
  createJumpingClock,
  evaluateTimeline,
  expandTimelineActions,
  resolveActionTiming,
  resolveFallbackHits,
  resolveGenericActionTiming,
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

    // 160-char action ID must still produce schema-valid <= 160-char derived IDs
    const project = createTestProject('bounded-id');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const longId = 'a'.repeat(160);
    addTestAction(project, kid, 'kaeya.skill', 0, { id: longId, actionKind: 'skill', actionVariant: 'tap' });
    const expanded = expandTimelineActions(project);
    const derived = expanded.project.timeline.filter(r => r.provenance === 'derived');
    expect(derived).toHaveLength(1);
    expect(derived[0].id.length).toBeLessThanOrEqual(160);
    expect(projectSchema.safeParse(expanded.project).success).toBe(true);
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

    // Bennett tap emits tap damage, while generic hold reports an explicit gap instead of fabricating tap param1
    const tapRes = resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'tap');
    expect(tapRes.hitIds.length).toBe(1);
    const holdRes = resolveFallbackHits(bActor, 'bennett.skill', 'skill', 'hold');
    expect(holdRes.hitIds).toEqual([]);
    expect(holdRes.gapReason).toBeTruthy();

    // Kaeya sequential charged attack emits its sub-hits; normal a1 emits 1st step
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'charged', 'charged').hitIds.length).toBeGreaterThan(0);
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'normal', 'a1').hitIds.length).toBe(1);
    expect(resolveFallbackHits(kActor, 'kaeya.normal', 'plunge', 'plunge').hitIds).toEqual([]);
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

    const res = expandTimelineActions(project);
    const nSummary = res.schedule.actions.find(a => a.actionRecordId === nAct)!;
    // Chronological next action is dash (cancel = 12f = 200ms); hit at 100ms adds +100ms pre-cancel hitlag -> cancelReadyMs = 300.
    // Hit at 400ms is after baseCancelMs (200ms), so it adds to total hitlag (+200ms) & endMs, NOT cancelReadyMs.
    expect(nSummary.cancelReadyMs).toBe(300);
    expect(nSummary.hitlagMs).toBe(200);
    expect(nSummary.endMs).toBe(800);

    const derived = res.project.timeline.filter(r => r.derivedFrom?.actionRecordId === nAct);
    const firstCharHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n1HitId}` && r.derivedFrom.ordinal === 0)!;
    const secondCharHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n1HitId}` && r.derivedFrom.ordinal === 1)!;
    const deployableHit = derived.find(r => r.derivedFrom?.slotKey === `hit:${n2HitId}`)!;
    expect(firstCharHit.timeMs).toBe(100);
    // 2nd character hit gets +100ms hitlag from 1st character hit -> 500ms
    expect(secondCharHit.timeMs).toBe(500);
    // Deployable hit is exempt from character hitlag -> stays at 200ms
    expect(deployableHit.timeMs).toBe(200);

    // Explicit hits: [] on formal action emits 0 hits (never fabricates fallback hit) and cancelAfterMs=0 works
    const eSummary = res.schedule.actions.find(a => a.actionRecordId === eAct)!;
    expect(eSummary.cancelReadyMs).toBe(1000);
    expect(res.project.timeline.filter(r => r.derivedFrom?.actionRecordId === eAct)).toHaveLength(0);
  });

  it('applies real-time normalAttackSpeed and chargedAttackSpeed respecting active/expired boundaries and same-ms order', async () => {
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

    // Same-ms ordering: charged BEFORE buffing skill -> 1.0x; skill at 0ms -> charged at 0ms (later order) -> 1.25x; charged at 2500ms (expired) -> 1.0x
    const cBefore = addTestAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.charged', actionKind: 'charged', order: 0 });
    addTestAction(project, kid, 'kaeya.skill', 0, { actionKind: 'skill', order: 1 });
    const cAfter = addTestAction(project, kid, 'kaeya.normal', 0, { actionId: 'kaeya.charged', actionKind: 'charged', order: 2 });
    const cExpired = addTestAction(project, kid, 'kaeya.normal', 2500, { actionId: 'kaeya.charged', actionKind: 'charged', order: 3 });

    const res = expandTimelineActions(project);
    expect(res.schedule.actions.find(a => a.actionRecordId === cBefore)?.attackSpeed).toBeCloseTo(1, 5);
    expect(res.schedule.actions.find(a => a.actionRecordId === cAfter)?.attackSpeed).toBeCloseTo(1.25, 5);
    expect(res.schedule.actions.find(a => a.actionRecordId === cAfter)?.endMs).toBe(800);
    expect(res.schedule.actions.find(a => a.actionRecordId === cExpired)?.attackSpeed).toBeCloseTo(1, 5);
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
    const res = expandTimelineActions(project);
    expect(res.project.timeline.filter(r => r.provenance === 'derived')).toHaveLength(0);
    expect(res.schedule.gaps.some(g => g.actionRecordId === a4Act && g.reason.includes('突破'))).toBe(true);
    expect(res.schedule.gaps.some(g => g.actionRecordId === c2Act && g.reason.includes('命座'))).toBe(true);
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
          sources: ['test.source'],
        },
      ]),
    }];

    // E at 0ms lands at 500ms (prior LAND); Q at 500ms buffs +100% dmg & lands at 500ms (0-offset LAND after ACT)
    const eAct = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.delayed', actionKind: 'skill' });
    const qAct = addTestAction(project, kid, 'kaeya.burst', 500, { actionId: 'kaeya.q.instant', actionKind: 'burst' });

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
    addTestAction(project, vid, firstAction.skillId!, 0, { actionId: firstAction.id });

    const res = expandTimelineActions(project);
    expect(res.schedule.actions).toHaveLength(1);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    if (firstAction.durationMs === null && firstAction.frames?.anim == null) {
      expect(res.schedule.actions[0].timingSource).toBe('estimated');
      expect(res.schedule.gaps.length).toBeGreaterThan(0);
    }
  });
});
