import { describe, expect, it } from 'vitest';
import { evaluateTimeline, expandTimelineActions } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING } from '@leyline/schema';
import {
  addTestAction,
  addTestActor,
  addTestHit,
  createTestProject,
  firstHitId,
  loadTestBuild,
  makeCustomActionsDef,
} from '../../../helpers/timeline-action-fixture';

const initialReady = { ready: { value: { kind: 'boolean' as const, value: false }, expiresAtMs: null } };

describe('Manual hit reconciliation & derived override preservation', () => {
  it('reuses a unique legacy manual hit referencing a cast without double-counting, while keeping multi-hit casts distinct', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');

    // Unique 1:1 legacy hit referencing cast -> adopted without duplication, preserving crit & timeOverrideMs
    const single = createTestProject('reconcile-single');
    const kid = addTestActor(single, kaeya, 'kaeya', '凯亚');
    const cast = addTestAction(single, kid, 'kaeya.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const manualHit = addTestHit(single, kid, skillHitId, 320, { crit: 'critical', sourceEventIds: [cast] });

    const expanded = expandTimelineActions(single);
    const hits = expanded.project.timeline.filter(r => r.kind === 'damage');
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe(manualHit);
    expect(hits[0].provenance).toBe('derived');
    expect(hits[0].damage?.crit).toBe('critical');
    expect(hits[0].timeMs).toBe(320);
    expect(hits[0].timeOverrideMs).toBe(320);

    // Multi-hit cast with 1 existing manual hit at exact timestamp of 1st hit -> adopts 1st, creates 2nd
    const multi = createTestProject('reconcile-multi');
    const mid = addTestActor(multi, kaeya, 'kaeya', '凯亚');
    multi.actionStates = [{
      actorId: mid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.e.double',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 600,
        cancelAfterMs: 450,
        hits: [{ hitId: skillHitId, offsetsMs: [200, 400] }],
        sources: ['test.source'],
      }]),
    }];
    const mCast = addTestAction(multi, mid, 'kaeya.skill', 0, { actionId: 'kaeya.e.double' });
    const existingFirst = addTestHit(multi, mid, skillHitId, 200, { crit: 'critical', sourceEventIds: [mCast] });

    const multiExpanded = expandTimelineActions(multi);
    const multiHits = multiExpanded.project.timeline.filter(r => r.kind === 'damage');
    expect(multiHits).toHaveLength(2);
    expect(multiHits.find(h => h.id === existingFirst)?.damage?.crit).toBe('critical');
    expect(multiHits.map(h => h.timeMs)).toEqual([200, 400]);
  }, 15000);

  it('separates manual hit action ownership (sourceEventIds) from snapshot source (damage.capture)', async () => {
    const lisa = await loadTestBuild('lisa', 'favoniuscodex');
    const burstHitId = firstHitId(lisa, 'burst');
    const project = createTestProject('ownership-vs-capture');
    const lid = addTestActor(project, lisa, 'lisa', '丽莎');
    const q1 = addTestAction(project, lid, 'lisa.burst', 0, { actionKind: 'burst' });
    const q2 = addTestAction(project, lid, 'lisa.burst', 20000, { actionKind: 'burst' });
    // Manual hit belongs to q2 via sourceEventIds, even though it snapshots q1 via capture
    const manual = addTestHit(project, lid, burstHitId, 20900, {
      crit: 'critical',
      sourceEventIds: [q2],
      capture: { recordId: q1, phase: 'after' },
    });

    const expanded = expandTimelineActions(project);
    const adopted = expanded.project.timeline.find(r => r.id === manual)!;
    expect(adopted.derivedFrom?.actionRecordId).toBe(q2);
    expect(adopted.damage?.capture?.recordId).toBe(q1);
  });

  it('reconciles single-tick summons loosely and extended multi-tick summons by exact timestamp without stealing ticks', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');

    // Single-tick summon (tickCap=1, nominal 100ms) adopts 140ms manual crit with timeOverrideMs=140
    const single = createTestProject('summon-single-reconcile');
    const sid = addTestActor(single, kaeya, 'kaeya', '凯亚');
    single.actionStates = [{
      actorId: sid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.oneshot',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        summonCadence: {
          id: 'pulse',
          spawnOffsetMs: 0,
          firstTickOffsetMs: 100,
          intervalMs: null,
          durationMs: 1000,
          tickCap: 1,
          hitId: skillHitId,
          replayPolicy: 'replace',
        },
        sources: ['test.source'],
      }]),
    }];
    const sCast = addTestAction(single, sid, 'kaeya.skill', 0, { actionId: 'kaeya.oneshot' });
    const sManual = addTestHit(single, sid, skillHitId, 140, { crit: 'critical', sourceEventIds: [sCast] });
    const sRes = expandTimelineActions(single);
    const sHits = sRes.project.timeline.filter(r => r.kind === 'damage');
    expect(sHits).toHaveLength(1);
    expect(sHits[0].id).toBe(sManual);
    expect(sHits[0].timeOverrideMs).toBe(140);

    // Extended summon: 1st tick at 1100ms, extended tick at 2100ms; manual crit at 2100ms matches ordinal 1, NOT ordinal 0
    const ext = createTestProject('summon-ext-reconcile');
    const eid = addTestActor(ext, kaeya, 'kaeya', '凯亚');
    ext.actionStates = [{
      actorId: eid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.ext',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        summonCadence: {
          id: 'turret',
          spawnOffsetMs: 100,
          firstTickOffsetMs: 1000,
          intervalMs: 1000,
          durationMs: 1500,
          hitId: skillHitId,
          replayPolicy: 'extend',
        },
        sources: ['test.source'],
      }]),
    }];
    const e1 = addTestAction(ext, eid, 'kaeya.skill', 0, { actionId: 'kaeya.ext' });
    addTestAction(ext, eid, 'kaeya.skill', 1000, { actionId: 'kaeya.ext' });
    const manual2100 = addTestHit(ext, eid, skillHitId, 2100, { crit: 'critical', sourceEventIds: [e1] });
    const extRes = expandTimelineActions(ext);
    const extHits = extRes.project.timeline.filter(r => r.kind === 'damage').sort((a, b) => a.timeMs - b.timeMs);
    expect(extHits.map(h => h.timeMs)).toEqual([1100, 2100]);
    expect(extHits[0].damage?.crit).toBe('expected');
    expect(extHits[1].id).toBe(manual2100);
    expect(extHits[1].derivedFrom?.ordinal).toBe(1);
    expect(extHits[1].damage?.crit).toBe('critical');
  });

  it('is strictly idempotent, preserves overrides & suppressedDerivedSlots, and honors materializeHits: false', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const project = createTestProject('idempotent-overrides');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    const cast = addTestAction(project, kid, 'kaeya.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });

    const first = expandTimelineActions(project);
    const hit = first.project.timeline.find(r => r.provenance === 'derived')!;
    hit.damage!.crit = 'critical';
    hit.timeMs = 350;
    hit.timeOverrideMs = 350;

    // Repeated expansion is strictly idempotent and preserves timeOverrideMs even when parent action moves
    const parent = first.project.timeline.find(r => r.id === cast)!;
    parent.timeMs = 1000;
    const second = expandTimelineActions(first.project);
    const third = expandTimelineActions(second.project);
    expect(third.project.timeline).toEqual(second.project.timeline);
    const preserved = third.project.timeline.find(r => r.id === hit.id)!;
    expect(preserved.damage?.crit).toBe('critical');
    expect(preserved.timeMs).toBe(350);
    expect(preserved.timeOverrideMs).toBe(350);

    // Suppressing derived slot prevents re-materialization across re-expansion and evaluation
    third.project.suppressedDerivedSlots = [{ ...preserved.derivedFrom! }];
    third.project.timeline = third.project.timeline.filter(r => r.id !== hit.id);
    const afterSuppress = evaluateTimeline(third.project);
    expect(afterSuppress.plan?.timeline.filter(r => r.kind === 'damage')).toHaveLength(0);

    // materializeHits: false leaves existing manual hits & objective.damageIds untouched
    const skillHitId = firstHitId(kaeya, 'skill');
    const noMat = createTestProject('no-materialize');
    const nid = addTestActor(noMat, kaeya, 'kaeya', '凯亚');
    const nCast = addTestAction(noMat, nid, 'kaeya.skill', 0, { actionKind: 'skill' });
    const nManual = addTestHit(noMat, nid, skillHitId, 280, { crit: 'critical', sourceEventIds: [nCast] });
    noMat.objective.damageIds = [nManual];
    const noMatRes = expandTimelineActions(noMat, { materializeHits: false });
    expect(noMatRes.project.timeline.filter(r => r.kind === 'damage').map(r => r.id)).toEqual([nManual]);
    expect(noMatRes.project.objective.damageIds).toEqual([nManual]);
  });
});
