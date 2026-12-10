import { describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, projectSchema, type CharacterActionsDefinition } from '@leyline/schema';
import { addTestAction, addTestActor, addTestHit, createTestProject,
  firstHitId, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

const particle = { sourceKind: 'cast' as const, element: 'cryo' as const, countMin: 1, countMax: 1, spawnOffsetMs: 0, travelMs: 20 };
const build = await loadTestBuild('kaeya');
const skillHit = firstHitId(build, 'skill');
const skill = { id: 'test.e', skillId: 'kaeya.skill', kind: 'skill' as const, activation: {}, durationMs: 600,
  cancelAfterMs: 400, hits: [{ hitId: skillHit, offsetsMs: [0] }], sources: ['test.source'] };

function scenario(actions: CharacterActionsDefinition['actions'], owner = build) {
  const project = createTestProject();
  addTestActor(project, owner, 'k');
  project.timing = { ...DEFAULT_PROJECT_TIMING, enableHitlag: true, autoExpand: false };
  project.actionStates = [{ actorId: 'k', startMs: 0,
    initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
    actions: makeCustomActionsDef(owner, actions) }];
  return project;
}

describe('timeline scheduling and settlement consistency', () => {
  it('evaluates a schema-valid summon, cast, capture, hit and pickup chain without rewriting records', async () => {
    const burstHit = firstHitId(build, 'burst');
    const p = scenario([{ ...skill, id: 'test.q', kind: 'burst', skillId: 'kaeya.burst', hits: [{ hitId: burstHit, offsetsMs: [0] }] }]);
    const yae = await loadTestBuild('yaemiko', 'favoniuscodex');
    addTestActor(p, yae, 'y');
    const first = addTestAction(p, 'y', 'yaemiko.skill', 0);
    const second = addTestAction(p, 'y', 'yaemiko.skill', 0);
    const cast = addTestAction(p, 'k', 'kaeya.burst', 0, { sourceEventIds: [second] });
    p.timeline.push({ id: 'capture', kind: 'capture', actor: 'k', skillId: 'kaeya.burst',
      timeMs: 0, order: 3, sourceEventIds: [cast] });
    const hit = addTestHit(p, 'k', burstHit, 0, { capture: { recordId: 'capture', phase: 'after' }, sourceEventIds: [cast] });
    p.timeline.push({ id: 'pickup', actor: 'k', kind: 'state-change', timeMs: 0, order: 5,
      particleSource: hit, sourceEventIds: [hit] });
    projectSchema.parse(p);
    const out = evaluateTimeline(p);
    expect(out.schedule?.conflicts).toEqual([]);
    const chain = [first, second, cast, 'capture', hit, 'pickup'];
    expect(out.plan!.timeline.filter(r => chain.includes(r.id)).map(r => r.id)).toEqual(chain);
  });

  it('keeps static zero hitlag and static hit offsets across timeline evaluation', () => {
    const p = scenario([{ ...skill, hits: [{ hitId: skillHit, offsetsMs: [0, 100] }] }]);
    const cast = addTestAction(p, 'k', skill.skillId, 0);
    spawnActionChildren(p, [cast]);
    const schedule = summarizeTimelineSchedule(p);
    expect(schedule.actions[0].hitlagMs).toBe(0);
    expect(p.timeline.filter(r => r.damage).map(r => r.timeMs)).toEqual([0, 100]);
  });

  it('checks direct particle ICD at spawn, including boundary and out-of-order delayed spawns', () => {
    const direct = { ...particle, icdMs: 100 };
    const p = scenario([{ ...skill, particles: [direct], variants: { hold: { particles: [{ ...direct, spawnOffsetMs: 250 }] } } }]);
    const ids = [0, 100, 199, 200].map((t, i) => addTestAction(p, 'k', skill.skillId, t, { actionId: skill.id, actionVariant: i === 0 ? 'hold' : undefined }));
    spawnActionChildren(p, ids);
    const schedule = summarizeTimelineSchedule(p);
    expect(schedule.particles.map(item => item.arriveMs)).toEqual([120, 220]);
  });

  it('reports unmeasured particle ICD without scheduling a pickup', () => {
    const p = scenario([{ ...skill, hits: [{ hitId: skillHit, offsetsMs: [0] }],
      particles: [{ ...particle, icdMs: null }] }]);
    const cast = addTestAction(p, 'k', skill.skillId, 0);
    const spawned = spawnActionChildren(p, [cast]);
    const schedule = summarizeTimelineSchedule(p);
    expect(spawned.gaps.map(gap => gap.area)).toContain('particle');
    expect(schedule.particles).toHaveLength(0);
  });

  it('evaluates damage cleanly for repeated E and Q casts without blocking on resource simulation', () => {
    const p = scenario([skill]);
    for (const kind of ['skill', 'burst'] as const) {
      const talent = build.character.talents.find(t => t.category === kind)!;
      const ms = talent.parameters.find(param => param.id === talent.cooldownParameter)!.values[8] * 1000;
      for (const time of [0, ms - 1, ms]) addTestAction(p, 'k', talent.id, time, { id: kind + '-' + time });
    }
    spawnActionChildren(p, p.timeline.filter(r => r.kind === 'action').map(r => r.id));
    const out = evaluateTimeline(p);
    expect(out.status).toBe('complete');
    expect(out.points.every(point => (point.value ?? 0) > 0)).toBe(true);
  });
});
