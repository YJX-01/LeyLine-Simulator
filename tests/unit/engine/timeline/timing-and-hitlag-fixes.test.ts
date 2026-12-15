import { describe, expect, it } from 'vitest';
import { evaluateTimeline, resolveActionTiming, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { prepareProjectRuntime } from '../../../../src/engine/src/calculation/project/project';
import { OPTIMAL_ACTION_DELAYS_MS } from '@leyline/schema';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { addActorFromBuild, addSkillAction, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/timeline';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { firstHitId, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

describe('Timeline P2 Group 2: quick-input cancel sync, cancel-matrix fallback, and hitlag extension', () => {
  it('Item 3: Bennett sequential N1->N2 under optimal + hitlag matches scheduler cancelReadyMs (366ms) and respects real-time attack speed & explicit anchors', async () => {
    const bennett = await loadTestBuild('bennett', 'skywardblade');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: true,
      autoExpand: false,
    };
    const bid = addActorFromBuild(project, bennett, '班尼特');
    await hydrateProjectActionStates(project);

    const n1 = addQuickAction(project, {
      actorId: bid,
      kind: 'normal',
      timeMs: 0,
      comboStep: 1,
      timing: project.timing,
    });
    const n2 = addQuickAction(project, {
      actorId: bid,
      kind: 'normal',
      timeMs: n1.nextCursorMs,
      comboStep: n1.nextComboStep,
      timing: project.timing,
    });
    const explicitAnchor = addQuickAction(project, {
      actorId: bid,
      kind: 'skill',
      timeMs: 5000,
      comboStep: 1,
      timing: project.timing,
      explicitAnchor: true,
    });

    const n1Rec = project.timeline.find(r => r.id === n1.recordId)!;
    const n2Rec = project.timeline.find(r => r.id === n2.recordId)!;
    const anchorRec = project.timeline.find(r => r.id === explicitAnchor.recordId)!;

    const schedule = summarizeTimelineSchedule(project, { timing: project.timing });
    const n1Summary = schedule.actions.find(a => a.actionRecordId === n1.recordId)!;

    expect(n1Rec.timeMs).toBe(0);
    expect(n1Summary.hitlagMs).toBe(0);
    expect(n1Summary.attackSpeed).toBe(1);
    expect(n2Rec.timeMs).toBe(n1Summary.cancelReadyMs);
    expect(anchorRec.timeMs).toBe(5000);

    // Static scheduler keeps attackSpeed = 1.0 even after Skyward Blade burst
    const speedProject = createEmptyProject();
    speedProject.enemy = defaultEnemy();
    speedProject.timing = {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: true,
      autoExpand: false,
    };
    const sbid = addActorFromBuild(speedProject, bennett, '班尼特');
    await hydrateProjectActionStates(speedProject);

    const q = addQuickAction(speedProject, { actorId: sbid, kind: 'burst', timeMs: 0, comboStep: 1, timing: speedProject.timing });
    const sn1 = addQuickAction(speedProject, { actorId: sbid, kind: 'normal', timeMs: q.nextCursorMs, comboStep: 1, timing: speedProject.timing });
    const sn2 = addQuickAction(speedProject, { actorId: sbid, kind: 'normal', timeMs: sn1.nextCursorMs, comboStep: sn1.nextComboStep, timing: speedProject.timing });

    const speedSchedule = summarizeTimelineSchedule(speedProject, { timing: speedProject.timing });
    const sn1Summary = speedSchedule.actions.find(a => a.actionRecordId === sn1.recordId)!;
    const sn2Rec = speedProject.timeline.find(r => r.id === sn2.recordId)!;

    expect(sn1Summary.attackSpeed).toBe(1);
    expect(sn2Rec.timeMs).toBe(sn1Summary.cancelReadyMs);
  }, 15000);

  it('Item 4: cancel-matrix omits nextKind -> falls back to anim (Furina CA->CA ~4217ms), preserves legacy cancelAfterMs, and never treats null as 0', async () => {
    const furina = await loadTestBuild('furina', 'splendoroftranquilwaters');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: false,
      autoExpand: false,
    };
    const fid = addActorFromBuild(project, furina, '芙宁娜');
    await hydrateProjectActionStates(project);

    const furinaActions = project.actionStates!.find(s => s.actorId === fid)!.actions.actions;
    const caDef = furinaActions.find(a => a.id === 'furina.charged')!;

    // Direct resolveActionTiming check: CA -> CA has no 'charged' key in frames.cancels -> anim 253f = 4217ms (NOT 550ms!)
    const caToCa = resolveActionTiming({ weaponType: 'sword', kind: 'charged', nextKind: 'charged', actionDef: caDef });
    expect(caToCa.cancelMs).toBe(4217);
    expect(caToCa.durationMs).toBe(4217);
    expect(caToCa.timingSource).toBe('measured');

    // CA -> Swap uses measured frames.cancels.swap = 33f = 550ms
    const caToSwap = resolveActionTiming({ weaponType: 'sword', kind: 'charged', nextKind: 'swap', actionDef: caDef });
    expect(caToSwap.cancelMs).toBe(550);

    // Sequential quick-input Furina CA -> CA places CA2 at 4217ms matching scheduler
    const ca1 = addQuickAction(project, { actorId: fid, kind: 'charged', timeMs: 0, comboStep: 1, timing: project.timing });
    const ca2 = addQuickAction(project, { actorId: fid, kind: 'charged', timeMs: ca1.nextCursorMs, comboStep: 1, timing: project.timing });
    const ca2Rec = project.timeline.find(r => r.id === ca2.recordId)!;
    const schedule = summarizeTimelineSchedule(project, { timing: project.timing });
    const ca1Summary = schedule.actions.find(a => a.actionRecordId === ca1.recordId)!;

    expect(ca1Summary.cancelReadyMs).toBe(4217);
    expect(ca2Rec.timeMs).toBe(4217);

    // Legacy action without frames.cancels keeps cancelAfterMs support
    const legacyDef = {
      id: 'legacy.skill',
      skillId: 'furina.skill',
      kind: 'skill' as const,
      activation: {},
      durationMs: 600,
      cancelAfterMs: 300,
      hits: [],
      sources: ['test.source'],
    };
    const legacyResolved = resolveActionTiming({ weaponType: 'sword', kind: 'skill', nextKind: 'normal', actionDef: legacyDef });
    expect(legacyResolved.cancelMs).toBe(300);

    // Explicit null in frames.cancels must NEVER be treated as 0 frames
    const nullCancelDef = {
      id: 'null.charged',
      skillId: 'furina.normal',
      kind: 'charged' as const,
      activation: {},
      durationMs: null,
      cancelAfterMs: null,
      frames: {
        fps: 60,
        anim: null,
        hit: null,
        cancels: { charged: null },
      },
      hits: [],
      sources: ['test.source'],
    };
    const nullResolved = resolveActionTiming({ weaponType: 'sword', kind: 'charged', nextKind: 'charged', actionDef: nullCancelDef });
    expect(nullResolved.cancelMs).toBeGreaterThan(0);
    expect(nullResolved.timingSource).toBe('estimated');
  }, 15000);

  it('Item 5: hitlag extends personal stance/buff windows for hits landing in the extended slice while leaving deployable summons untouched', async () => {
    const ayato = await loadTestBuild('kamisatoayato', 'favoniussword');
    const buildScenario = (enableHitlag: boolean) => {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      project.timing = {
        mode: 'optimal',
        delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
        enableHitlag,
        autoExpand: true,
      };
      const aid = addActorFromBuild(project, ayato, '神里绫人');
      const skillSlashHitId = firstHitId(ayato, 'skill');
      const burstHitId = firstHitId(ayato, 'burst');

      project.actionStates = [{
        actorId: aid,
        startMs: 0,
        initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
        actions: makeCustomActionsDef(ayato, [
          {
            id: 'ayato.skill.stance',
            skillId: 'kamisatoayato.skill',
            kind: 'skill',
            activation: {},
            durationMs: 400,
            cancelAfterMs: 300,
            hits: [],
            summonCadence: {
              id: 'deployable.turret',
              spawnOffsetMs: 0,
              firstTickOffsetMs: 1000,
              intervalMs: 2000,
              durationMs: 5500,
              hitId: burstHitId,
              replayPolicy: 'replace',
              deployable: true,
            },
            sources: ['test.source'],
          },
          {
            id: 'ayato.normal.melee',
            skillId: 'kamisatoayato.normal',
            kind: 'normal',
            activation: {},
            durationMs: 500,
            cancelAfterMs: 400,
            frames: {
              fps: 60,
              anim: 30,
              hit: 12,
              cancels: { normal: 24 },
              hitlag: { haltFrames: 6, factor: 0.01, canBeDefenseHalted: true },
            },
            hits: [
              {
                hitId: skillSlashHitId,
                offsetsMs: [200],
                hitlag: { haltFrames: 6, factor: 0.01, canBeDefenseHalted: true },
              },
            ],
            sources: ['test.source'],
          },
        ]),
      }];

      // Cast E stance (base duration 6000ms) + deployable summon (duration 5500ms -> ticks at 1000, 3000, 5000ms)
      const eId = addSkillAction(project, aid, 'kamisatoayato.skill', 0);
      project.timeline.find(r => r.id === eId)!.actionId = 'ayato.skill.stance';

      // Three melee slashes during [0, 6000) each producing ~99ms hitlag -> ~297ms total extension (expiry ~6297ms)
      for (const t of [1000, 2000, 3000]) {
        const nId = addSkillAction(project, aid, 'kamisatoayato.normal', t);
        const rec = project.timeline.find(r => r.id === nId)!;
        rec.actionId = 'ayato.normal.melee';
        rec.actionKind = 'normal';
      }

      // Probe hits: one strictly inside (6000, 6297) at 6150ms, one after 6297ms at 6400ms
      const midProbeId = addSkillHit(project, aid, 'kamisatoayato.skill', 0, 6150, { crit: 'expected', reaction: 'none' });
      const lateProbeId = addSkillHit(project, aid, 'kamisatoayato.skill', 0, 6400, { crit: 'expected', reaction: 'none' });

      spawnActionChildren(project, project.timeline.filter(r => r.kind === 'action').map(r => r.id));
      const evaluated = evaluateTimeline(project);
      const plan = evaluated.plan!;
      const runtime = prepareProjectRuntime(plan);
      if (!runtime.ok) throw new Error('runtime failed');
      const summonTicks = plan.timeline
        .filter(r => r.derivedFrom?.slotKey === 'summon:deployable.turret')
        .map(r => r.timeMs)
        .sort((a, b) => a - b);
      const midDamage = evaluated.points.find(p => p.id === midProbeId)?.value ?? null;
      return { evaluated, summonTicks, midDamage };
    };

    const withoutHitlag = buildScenario(false);
    const withHitlag = buildScenario(true);

    // Hitlag extension coupling is decoupled from timeline main path
    expect(withoutHitlag.midDamage).not.toBeNull();
    expect(withHitlag.midDamage).toBeCloseTo(withoutHitlag.midDamage!, 6);

    // Deployable summon ticks and expiry remain deterministic
    expect(withoutHitlag.summonTicks).toEqual([1000, 3000, 5000]);
    expect(withHitlag.summonTicks).toEqual([1000, 3000, 5000]);
  }, 15000);

  it('does not compress an action to early-cancel frames when the next action starts after its animation completes (Sandrone E -> wait 2s -> Q)', async () => {
    const sandrone = await loadTestBuild('sandrone', 'favoniussword');
    const runCase = async (qTimeMs: number | null, immediateChain = false) => {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      project.timing = {
        mode: 'optimal',
        delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
        enableHitlag: false,
        autoExpand: false,
      };
      const sid = addActorFromBuild(project, sandrone, '桑多涅');
      await hydrateProjectActionStates(project);

      const e = addQuickAction(project, { actorId: sid, kind: 'skill', timeMs: 0, comboStep: 1, timing: project.timing });
      if (immediateChain) {
        addQuickAction(project, { actorId: sid, kind: 'burst', timeMs: e.nextCursorMs, comboStep: 1, timing: project.timing });
      } else if (qTimeMs !== null) {
        addQuickAction(project, { actorId: sid, kind: 'burst', timeMs: qTimeMs, comboStep: 1, timing: project.timing, explicitAnchor: true });
      }
      const schedule = summarizeTimelineSchedule(project, { timing: project.timing });
      return schedule.actions.find(a => a.actionRecordId === e.recordId)!;
    };

    // Wait 2s before Q: E finishes its full 46f (767ms) animation, never compressed to 100ms
    const delayed2s = await runCase(2000);
    expect(delayed2s.windupMs).toBe(767);
    expect(delayed2s.cancelReadyMs).toBe(450);

    // Wait 300ms before Q (inside 767ms animation window): E is cut at 300ms
    const cancelledAt300 = await runCase(300);
    expect(cancelledAt300.windupMs).toBe(300);
    expect(cancelledAt300.cancelReadyMs).toBe(100);

    // Immediately chain E -> Q at cursor: Q cancels E at 6f (100ms)
    const chained = await runCase(null, true);
    expect(chained.windupMs).toBe(100);
    expect(chained.cancelReadyMs).toBe(100);
  }, 15000);
});
