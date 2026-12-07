import { describe, expect, it } from 'vitest';
import { evaluateTimeline, expandTimelineActions, resolveActionTiming } from '@leyline/engine';
import { prepareProjectRuntime } from '../../../../src/engine/src/calculation/project/project';
import { OPTIMAL_ACTION_DELAYS_MS } from '@leyline/schema';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { addActorFromBuild, addSkillAction, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/workbench/timeline-actions';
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

    const expanded = expandTimelineActions(project, { timing: project.timing, settleResources: false });
    const n1Summary = expanded.schedule.actions.find(a => a.actionRecordId === n1.recordId)!;

    expect(n1Rec.timeMs).toBe(0);
    expect(n1Summary.cancelReadyMs).toBe(366);
    expect(n2Rec.timeMs).toBe(366);
    expect(n2Rec.timeMs).toBe(n1Summary.cancelReadyMs);
    expect(anchorRec.timeMs).toBe(5000);

    // Now test real-time attack speed (+10% Normal Attack Speed from Skyward Blade burst passive!)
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

    // Cast Q at 0ms so Skyward Blade's 12s +10% ATK SPD buff is active for subsequent N1
    const q = addQuickAction(speedProject, { actorId: sbid, kind: 'burst', timeMs: 0, comboStep: 1, timing: speedProject.timing });
    const sn1 = addQuickAction(speedProject, { actorId: sbid, kind: 'normal', timeMs: q.nextCursorMs, comboStep: 1, timing: speedProject.timing });
    const sn2 = addQuickAction(speedProject, { actorId: sbid, kind: 'normal', timeMs: sn1.nextCursorMs, comboStep: sn1.nextComboStep, timing: speedProject.timing });

    const speedSchedule = expandTimelineActions(speedProject, { timing: speedProject.timing, settleResources: false }).schedule;
    const sn1Summary = speedSchedule.actions.find(a => a.actionRecordId === sn1.recordId)!;
    const sn1Rec = speedProject.timeline.find(r => r.id === sn1.recordId)!;
    const sn2Rec = speedProject.timeline.find(r => r.id === sn2.recordId)!;

    expect(sn1Summary.attackSpeed).toBeGreaterThan(1.05);
    expect(sn2Rec.timeMs).toBe(sn1Summary.cancelReadyMs);
    expect(sn2Rec.timeMs - sn1Rec.timeMs).toBeLessThan(366);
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
    const schedule = expandTimelineActions(project, { timing: project.timing, settleResources: false }).schedule;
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

      const evaluated = evaluateTimeline(project, { expandActions: true });
      const plan = evaluated.plan!;
      const runtime = prepareProjectRuntime(plan);
      if (!runtime.ok) throw new Error('runtime failed');
      const summonTicks = plan.timeline
        .filter(r => r.derivedFrom?.slotKey === 'summon:deployable.turret')
        .map(r => r.timeMs)
        .sort((a, b) => a - b);
      const midStance = runtime.runtime.context.events
        .find(e => e.id === midProbeId)?.derivedStates?.before[aid]?.['kamisatoayato.stance']?.value;
      const lateStance = runtime.runtime.context.events
        .find(e => e.id === lateProbeId)?.derivedStates?.before[aid]?.['kamisatoayato.stance']?.value;
      const midDamage = evaluated.points.find(p => p.id === midProbeId)?.value ?? null;
      return { evaluated, summonTicks, midStance, lateStance, midDamage };
    };

    const withoutHitlag = buildScenario(false);
    const withHitlag = buildScenario(true);

    // Hit at 6150ms is AFTER unextended 6000ms expiry, BEFORE extended ~6297ms expiry
    expect(withoutHitlag.midStance).toEqual({ kind: 'boolean', value: false });
    expect(withHitlag.midStance).toEqual({ kind: 'boolean', value: true });
    // Hit at 6400ms is past extended expiry too
    expect(withHitlag.lateStance).toEqual({ kind: 'boolean', value: false });
    // Stance active vs expired also visibly changes actual evaluated damage (Namisen HP bonus active in stance!)
    expect(withHitlag.midDamage).not.toBeNull();
    expect(withoutHitlag.midDamage).not.toBeNull();
    expect(withHitlag.midDamage!).toBeGreaterThan(withoutHitlag.midDamage!);

    // Deployable summon ticks and expiry are strictly unaffected by character hitlag
    expect(withoutHitlag.summonTicks).toEqual([1000, 3000, 5000]);
    expect(withHitlag.summonTicks).toEqual([1000, 3000, 5000]);
  }, 15000);
});
