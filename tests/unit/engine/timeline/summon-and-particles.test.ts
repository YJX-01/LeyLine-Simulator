import { describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, type Project } from '@leyline/schema';
import {
  addTestAction,
  addTestActor,
  addTestFieldSwitch,
  attachTimedEffect,
  createTestProject,
  firstHitId,
  loadTestBuild,
  makeCustomActionsDef,
} from '../../../helpers/timeline-action-fixture';

const initialReady = { ready: { value: { kind: 'boolean' as const, value: false }, expiresAtMs: null } };

describe('Summon cadence scheduling & replay policies', () => {
  it('supports replace, extend (without premature expiry), evict-oldest with capacity, and coexist', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');

    // Extend: 1st cast [0..2000) ticks at 500, 1500; 2nd cast at 1000 extends to 3000 -> adds tick at 2500 without early expire at 2000
    const extProject = createTestProject('summon-extend');
    const kid = addTestActor(extProject, kaeya, 'kaeya', '凯亚');
    extProject.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.summon.extend',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        summonCadence: {
          id: 'turret',
          spawnOffsetMs: 0,
          firstTickOffsetMs: 500,
          intervalMs: 1000,
          durationMs: 2000,
          hitId: skillHitId,
          replayPolicy: 'extend',
        },
        sources: ['test.source'],
      }]),
    }];
    const extA1 = addTestAction(extProject, kid, 'kaeya.skill', 0, { actionId: 'kaeya.summon.extend' });
    const extA2 = addTestAction(extProject, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.summon.extend' });
    spawnActionChildren(extProject, [extA1, extA2]);
    const extTicks = extProject.timeline.filter(r => r.provenance === 'derived').map(r => r.timeMs);
    expect(extTicks).toEqual([500, 1500, 2500]);

    // evict-oldest with capacity = 2: 3 casts at 0, 200, 400 -> 1st evicted at 400 while 2nd & 3rd coexist
    const evictProject = createTestProject('summon-evict');
    const eid = addTestActor(evictProject, kaeya, 'kaeya', '凯亚');
    evictProject.actionStates = [{
      actorId: eid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.summon.evict',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 300,
        cancelAfterMs: 200,
        hits: [],
        summonCadence: {
          id: 'totem',
          spawnOffsetMs: 0,
          firstTickOffsetMs: 500,
          intervalMs: 1000,
          durationMs: 1200,
          capacity: 2,
          hitId: skillHitId,
          replayPolicy: 'evict-oldest',
        },
        sources: ['test.source'],
      }]),
    }];
    const a1 = addTestAction(evictProject, eid, 'kaeya.skill', 0, { actionId: 'kaeya.summon.evict' });
    const a2 = addTestAction(evictProject, eid, 'kaeya.skill', 200, { actionId: 'kaeya.summon.evict' });
    const a3 = addTestAction(evictProject, eid, 'kaeya.skill', 400, { actionId: 'kaeya.summon.evict' });
    spawnActionChildren(evictProject, [a1, a2, a3]);
    const byParent = (id: string) => evictProject.timeline.filter(r => r.derivedFrom?.actionRecordId === id).map(r => r.timeMs);
    expect(byParent(a1)).toEqual([]); // evicted at 400ms before its 500ms first tick
    expect(byParent(a2)).toEqual([700]);
    expect(byParent(a3)).toEqual([900]);
  }, 15000);

  it('preserves determinable ticks before unknown (null) intervals and suppresses interval gap when tickCap === 1', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');
    const project = createTestProject('summon-null-interval');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'kaeya.seq.null',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          summonCadence: {
            id: 'irregular',
            spawnOffsetMs: 0,
            firstTickOffsetMs: 200,
            intervalsMs: [500, null, 500],
            durationMs: 4000,
            hitId: skillHitId,
            replayPolicy: 'replace',
          },
          sources: ['test.source'],
        },
        {
          id: 'kaeya.single.cap',
          skillId: 'kaeya.burst',
          kind: 'burst',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          summonCadence: {
            id: 'one-shot',
            spawnOffsetMs: 0,
            firstTickOffsetMs: 100,
            intervalMs: null,
            durationMs: 1000,
            tickCap: 1,
            hitId: skillHitId,
            replayPolicy: 'replace',
          },
          sources: ['test.source'],
        },
      ]),
    }];

    const seqAct = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.seq.null' });
    const capAct = addTestAction(project, kid, 'kaeya.burst', 5000, { actionId: 'kaeya.single.cap' });
    const res = spawnActionChildren(project, [seqAct, capAct]);

    const seqTicks = project.timeline.filter(r => r.derivedFrom?.actionRecordId === seqAct).map(r => r.timeMs);
    expect(seqTicks).toEqual([200, 700]);
    expect(res.gaps.some(g => g.actionRecordId === seqAct && g.area === 'summon')).toBe(true);

    const capTicks = project.timeline.filter(r => r.derivedFrom?.actionRecordId === capAct).map(r => r.timeMs);
    expect(capTicks).toEqual([5100]);
    expect(res.gaps.some(g => g.actionRecordId === capAct && g.area === 'summon')).toBe(false);
  });
});

describe('Action particle scheduling, ER timing & non-blocking resource warnings', () => {
  it('enforces null particle probability gap without crediting energy, and settles in-flight vs instant particles accurately', async () => {
    const [kaeya, lisa] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('lisa', 'favoniuscodex'),
    ]);
    const skillHitId = firstHitId(kaeya, 'skill');
    const project = createTestProject('particles-order');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const lid = addTestActor(project, lisa, 'lisa', '丽莎');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'kaeya.e.flight',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 500,
          cancelAfterMs: 400,
          hits: [{ hitId: skillHitId, offsetsMs: [200] }],
          particles: [
            { element: 'cryo', countMin: 2, countMax: 2, spawnOffsetMs: 200, travelMs: 800, sourceKind: 'hit' },
            { element: 'cryo', countMin: 1, countMax: 1, spawnOffsetMs: 200, travelMs: 800, sourceKind: 'hit', probability: null },
          ],
          sources: ['test.source'],
        },
        {
          id: 'kaeya.e.instant',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 500,
          cancelAfterMs: 400,
          hits: [],
          particles: [
            { element: 'cryo', countMin: 1, countMax: 1, spawnOffsetMs: 0, travelMs: 0, sourceKind: 'cast' },
          ],
          sources: ['test.source'],
        },
      ]),
    }];

    // In-flight particle arrives at 1000ms (LAND) BEFORE same-ms fieldSwitch to Lisa (ACT) -> Kaeya gets on-field share
    const flightAct = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.flight', facts: { currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: 0 }, provenance: 'explicit', sourceRefs: [] } } });
    spawnActionChildren(project, [flightAct]);
    addTestFieldSwitch(project, lid, 1000, { order: 5 });
    // At 3000ms, switch back to Kaeya BEFORE instant-particle cast at same ms -> Kaeya is on-field for instant particle
    addTestFieldSwitch(project, kid, 3000, { order: 10 });
    const instantAct = addTestAction(project, kid, 'kaeya.skill', 3000, { actionId: 'kaeya.e.instant', order: 11 });
    spawnActionChildren(project, [instantAct]);

    // Burst cast on cooldown still records its delayed burst-energy drain at 4300ms
    spawnActionChildren(project, project.timeline.filter(r => r.kind === 'action').map(r => r.id));
    const evaluated = evaluateTimeline(project);
    const schedule = summarizeTimelineSchedule(project);
    expect(schedule.gaps.some(g => g.area === 'particle' && g.reason.includes('概率'))).toBe(true);
    expect(evaluated.schedule?.particles.map(p => p.arriveMs)).toEqual([1000, 3000]);

    const at1000Kaeya = evaluated.combatChanges?.find(c => c.kind === 'particle-energy' && c.timeMs === 1000 && c.recipient === kid);
    const at1000Lisa = evaluated.combatChanges?.find(c => c.kind === 'particle-energy' && c.timeMs === 1000 && c.recipient === lid);
    expect(at1000Kaeya?.status).toBe('applied');
    expect(at1000Kaeya!.energyGain!).toBeGreaterThan(at1000Lisa!.energyGain! * 3); // on-field same-element (3*1) vs off-field diff-element (1*0.8)

    const at3000Kaeya = evaluated.combatChanges?.find(c => c.kind === 'particle-energy' && c.timeMs === 3000 && c.recipient === kid);
    expect(at3000Kaeya?.energyGain).toBeGreaterThan(2.9); // 1 * 3 * 1.0 * ER
  });

  it('evaluates in-flight particle energyRecharge at arrival time across buff expiry boundaries', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    attachTimedEffect(kaeya, {
      id: 'test.er.buff',
      skillId: 'kaeya.burst',
      attributeId: 'attribute.energyRecharge',
      value: 1.0,
      durationMs: 2000,
    });

    const runAt = (arriveMs: number) => {
      const project: Project = createTestProject(`er-${arriveMs}`);
      const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
      project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
      project.actionStates = [{
        actorId: kid,
        startMs: 0,
        initial: initialReady,
        actions: makeCustomActionsDef(kaeya, [{
          id: 'kaeya.e.er',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          particles: [{ element: 'cryo', countMin: 1, countMax: 1, spawnOffsetMs: 0, travelMs: arriveMs, sourceKind: 'cast' }],
          sources: ['test.source'],
        }]),
      }];
      addTestAction(project, kid, 'kaeya.burst', 0, {
        facts: { currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: 60 }, provenance: 'explicit', sourceRefs: [] } },
      });
      project.buffs = [{ id: 'buff-test-er', actorId: kid, buff: { namespace: 'custom:test', id: 'test.er.buff' }, startMs: 0, endMs: 2000 }];
      addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.er' });
      const res = evaluateTimeline(project);
      return res.combatChanges?.find(c => c.kind === 'particle-energy' && c.recipient === kid)?.energyGain ?? 0;
    };

    const gainDuringBuff = runAt(1999);
    const gainAfterExpiry = runAt(2001);
    expect(gainDuringBuff - gainAfterExpiry).toBeCloseTo(3.0, 4); // 1 cryo particle * 3 * (+100% ER)
  });

  it('converges non-blocking CD/energy warnings across schedule, combatChanges & feasibility while computing all damage', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const burstHitId = firstHitId(kaeya, 'burst');
    const project = createTestProject('non-blocking-warnings');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.q.delayed-drain',
        skillId: 'kaeya.burst',
        kind: 'burst',
        activation: {},
        durationMs: 1200,
        cancelAfterMs: 1000,
        behavior: { energyDrainOffsetMs: 300 },
        hits: [{ hitId: burstHitId, offsetsMs: [600] }],
        sources: ['test.source'],
      }]),
    }];

    // Skill with explicit 1000ms CD: 2nd cast at 500ms warns CD, 3rd cast at 2000ms is ok
    addTestAction(project, kid, 'kaeya.skill', 0, {
      facts: {
        skillCooldownMs: { value: { kind: 'quantity', unit: 'milliseconds', value: 1000 }, provenance: 'explicit', sourceRefs: [] },
        currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: 20 }, provenance: 'explicit', sourceRefs: [] },
      },
    });
    const cdConflict = addTestAction(project, kid, 'kaeya.skill', 500);
    const cdOk = addTestAction(project, kid, 'kaeya.skill', 2000);
    // Low-energy burst (20 < 60) with 300ms drain offset + second burst while on cooldown
    const qLow = addTestAction(project, kid, 'kaeya.burst', 3000, { actionId: 'kaeya.q.delayed-drain' });
    const qCd = addTestAction(project, kid, 'kaeya.burst', 4000, {
      actionId: 'kaeya.q.delayed-drain',
      facts: { currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: 60 }, provenance: 'explicit', sourceRefs: [] } },
    });

    // Burst cast on cooldown still records its delayed burst-energy drain at 4300ms
    spawnActionChildren(project, project.timeline.filter(r => r.kind === 'action').map(r => r.id));
    const evaluated = evaluateTimeline(project);
    expect(evaluated.schedule?.actions.find(a => a.actionRecordId === cdConflict)?.warnings[0]?.kind).toBe('cooldown');
    expect(evaluated.schedule?.actions.find(a => a.actionRecordId === cdOk)?.warnings).toEqual([]);
    expect(evaluated.schedule?.actions.find(a => a.actionRecordId === qLow)?.warnings[0]?.kind).toBe('energy');
    expect(evaluated.feasibility?.some(f => f.category === 'resource-cooldown' && f.status === 'conflict')).toBe(true);
    expect(evaluated.feasibility?.some(f => f.category === 'resource-energy' && f.status === 'conflict')).toBe(true);
    // Burst cast on cooldown still records its delayed burst-energy drain at 4300ms
    expect(evaluated.combatChanges?.some(c => c.source === qCd && c.kind === 'burst-energy' && c.timeMs === 4300 && c.status === 'applied')).toBe(true);
    // All 5 casts still have positive evaluated damage (non-blocking)
    expect(evaluated.points).toHaveLength(5);
    expect(evaluated.points.every(p => p.value !== null && p.value > 0)).toBe(true);
  });
});
