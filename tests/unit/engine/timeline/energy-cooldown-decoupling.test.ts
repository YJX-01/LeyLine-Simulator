import { describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, type Project } from '@leyline/schema';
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

describe('Timeline energy & cooldown decoupling with 0-energy opening', () => {
  it('defaults party energy to 0, warns on low-energy burst, and still completes damage evaluation', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const burstHitId = firstHitId(kaeya, 'burst');
    const project: Project = createTestProject('zero-energy-burst');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'kaeya.q.test',
          skillId: 'kaeya.burst',
          kind: 'burst',
          activation: {},
          durationMs: 1000,
          cancelAfterMs: 800,
          hits: [{ hitId: burstHitId, offsetsMs: [500] }],
          sources: ['test.source'],
        },
        {
          id: 'kaeya.e.test',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          particles: [{ element: 'cryo', countMin: 2, countMax: 2, spawnOffsetMs: 0, travelMs: 500, sourceKind: 'cast' }],
          sources: ['test.source'],
        },
      ]),
    }];

    const burstId = addTestAction(project, kid, 'kaeya.burst', 0, { actionId: 'kaeya.q.test' });
    const skillId = addTestAction(project, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.e.test' });
    spawnActionChildren(project, [burstId, skillId]);

    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');
    expect(result.points).toHaveLength(1);
    expect(result.points[0].value).toBeGreaterThan(0);
    expect(result.totalValue).toBeCloseTo(result.points[0].value!, 6);
    expect(result.objectiveValue).toBeCloseTo(result.points[0].value!, 6);

    const burstChange = result.combatChanges?.find(c => c.source === burstId && c.kind === 'burst-energy');
    expect(burstChange).toMatchObject({
      status: 'excluded',
      feasibilityWarning: 'energy',
      energyAfter: 0,
    });
    expect(result.feasibility?.some(f => f.category === 'resource-energy' && f.status === 'conflict')).toBe(true);
    expect(result.schedule?.actions.find(a => a.actionRecordId === burstId)?.warnings).toEqual([
      expect.objectContaining({ kind: 'energy', currentEnergy: 0, requiredEnergy: 60 }),
    ]);

    const pickup = result.combatChanges?.find(c => c.kind === 'particle-energy' && c.recipient === kid);
    expect(pickup?.status).toBe('applied');
    expect(pickup?.energyGain).toBeGreaterThan(0);
    expect(pickup?.energyAfter).toBeCloseTo(pickup!.energyGain!, 6);
  });

  it('reports skill cooldown conflict independently without downgrading evaluation status or damage totals', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const skillHitId = firstHitId(kaeya, 'skill');
    const project: Project = createTestProject('skill-cooldown-conflict');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.e.hit',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [{ hitId: skillHitId, offsetsMs: [200] }],
        sources: ['test.source'],
      }]),
    }];

    const firstCast = addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.hit' });
    const conflictCast = addTestAction(project, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.e.hit' });
    spawnActionChildren(project, [firstCast, conflictCast]);

    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');
    expect(result.points).toHaveLength(2);
    expect(result.points.every(p => p.value !== null && p.value > 0)).toBe(true);
    const sum = result.points.reduce((acc, p) => acc + p.value!, 0);
    expect(result.totalValue).toBeCloseTo(sum, 6);
    expect(result.objectiveValue).toBeCloseTo(sum, 6);

    const cdChange = result.combatChanges?.find(c => c.source === conflictCast && c.kind === 'skill-charge');
    expect(cdChange).toMatchObject({
      status: 'excluded',
      feasibilityWarning: 'cooldown',
      chargesAfter: 0,
      cooldownAfterMs: 5000,
    });
    expect(result.feasibility?.some(f => f.category === 'resource-cooldown' && f.status === 'conflict')).toBe(true);
    expect(result.schedule?.actions.find(a => a.actionRecordId === firstCast)?.warnings).toEqual([]);
    expect(result.schedule?.actions.find(a => a.actionRecordId === conflictCast)?.warnings).toEqual([
      expect.objectContaining({ kind: 'cooldown', remainingMs: 5000 }),
    ]);
  });

  it('accumulates particle energy from default 0 for every party member without unknown placeholders', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const lisa = await loadTestBuild('lisa', 'magicguide');
    const project: Project = createTestProject('particle-accumulation-from-zero');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const lid = addTestActor(project, lisa, 'lisa', '丽莎');
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    project.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.e.particles',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        particles: [{ element: 'cryo', countMin: 2, countMax: 2, spawnOffsetMs: 0, travelMs: 500, sourceKind: 'cast' }],
        sources: ['test.source'],
      }]),
    }];

    addTestAction(project, kid, 'kaeya.skill', 0, { actionId: 'kaeya.e.particles' });
    addTestAction(project, kid, 'kaeya.skill', 7000, { actionId: 'kaeya.e.particles' });

    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');

    const kaeyaPickups = (result.combatChanges ?? []).filter(c => c.kind === 'particle-energy' && c.recipient === kid);
    const lisaPickups = (result.combatChanges ?? []).filter(c => c.kind === 'particle-energy' && c.recipient === lid);
    expect(kaeyaPickups).toHaveLength(2);
    expect(lisaPickups).toHaveLength(2);

    for (const row of [...kaeyaPickups, ...lisaPickups]) {
      expect(row.status).toBe('applied');
      expect(row.missing).toBeUndefined();
      expect(row.energyGain).toBeGreaterThan(0);
      expect(row.energyAfter).toBeGreaterThan(0);
    }

    expect(kaeyaPickups[0].energyAfter).toBeCloseTo(kaeyaPickups[0].energyGain!, 6);
    expect(kaeyaPickups[1].energyAfter).toBeCloseTo(kaeyaPickups[0].energyAfter! + kaeyaPickups[1].energyGain!, 6);
    expect(lisaPickups[0].energyAfter).toBeCloseTo(lisaPickups[0].energyGain!, 6);
    expect(lisaPickups[1].energyAfter).toBeCloseTo(lisaPickups[0].energyAfter! + lisaPickups[1].energyGain!, 6);
  });

  it('never downgrades EvaluationResult.status or totalValue when combatChanges contains unknown resource entries', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const normalHitId = firstHitId(kaeya, 'normal');
    const project: Project = createTestProject('unknown-resource-decoupled');
    const kid = addTestActor(project, kaeya, 'kaeya', '凯亚');
    const hitId = addTestHit(project, kid, normalHitId, 0, {
      crit: 'critical',
      reaction: 'none',
    });
    project.timeline.find(record => record.id === hitId)!.damage!.facts = [
      { subject: { kind: 'actor', id: kid }, values: { onField: { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } },
      { subject: { kind: 'event' }, values: { targetsDamaged: { value: { kind: 'quantity', unit: 'count', value: 1 }, provenance: 'explicit', sourceRefs: [] }, triggerRoll: { value: null, provenance: 'explicit', sourceRefs: [] } } },
    ];

    const result = evaluateTimeline(project);
    expect(result.combatChanges?.some(c => c.source === hitId && c.status === 'unknown' && c.missing?.includes('triggerRoll'))).toBe(true);
    expect(result.status).toBe('complete');
    expect(result.points).toHaveLength(1);
    expect(result.points[0].value).toBeGreaterThan(0);
    expect(result.totalValue).toBeCloseTo(result.points[0].value!, 6);
    expect(result.objectiveValue).toBeCloseTo(result.points[0].value!, 6);
  });
});
