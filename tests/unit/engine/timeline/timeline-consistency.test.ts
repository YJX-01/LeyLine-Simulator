import { describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, projectSchema, type CharacterActionsDefinition, type Project } from '@leyline/schema';
import { prepareProjectRuntime } from '../../../../src/engine/src/calculation/project/project';
import { resolveCombatChanges } from '../../../../src/engine/src/calculation/project/combat-changes';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, attachTimedEffect, createTestProject,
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

function runtime(project: Project) {
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.issues));
  return prepared.runtime;
}

describe('timeline scheduling and settlement consistency', () => {
  it('evaluates a schema-valid summon, cast, capture, hit and pickup chain without rewriting records', async () => {
    const burstHit = firstHitId(build, 'burst');
    const p = scenario([{ ...skill, id: 'test.q', kind: 'burst', skillId: 'kaeya.burst', hits: [{ hitId: burstHit, offsetsMs: [0] }] }]);
    const yae = await loadTestBuild('yaemiko', 'favoniuscodex');
    addTestActor(p, yae, 'y');
    const first = addTestAction(p, 'y', 'yaemiko.skill', 0, {
      summon: { nearby: [], targetInRange: true, crit: null, reaction: null },
    });
    const second = addTestAction(p, 'y', 'yaemiko.skill', 0, {
      summon: { nearby: [first], replace: first, targetInRange: true, crit: null, reaction: null },
    });
    const cast = addTestAction(p, 'k', 'kaeya.burst', 0, { sourceEventIds: [second] });
    p.timeline.push({ id: 'capture', kind: 'capture', actor: 'k', skillId: 'kaeya.burst', definition: 'k-character',
      timeMs: 0, order: 3, sourceEventIds: [cast] });
    const hit = addTestHit(p, 'k', burstHit, 0, { capture: { recordId: 'capture', phase: 'after' }, sourceEventIds: [cast] });
    p.timeline.push({ id: 'pickup', actor: 'k', definition: 'k-character', kind: 'state-change', timeMs: 0, order: 5,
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
    expect(runtime(p).context.hitlagExtensions ?? []).toEqual([]);
  });

  it('checks direct particle ICD at spawn, including boundary and out-of-order delayed spawns', () => {
    const direct = { ...particle, icdMs: 100 };
    const p = scenario([{ ...skill, particles: [direct], variants: { hold: { particles: [{ ...direct, spawnOffsetMs: 250 }] } } }]);
    const ids = [0, 100, 199, 200].map((t, i) => addTestAction(p, 'k', skill.skillId, t, { actionId: skill.id, actionVariant: i === 0 ? 'hold' : undefined }));
    const rawOut = evaluateTimeline(p);
    expect(rawOut.combatChanges?.filter(c => c.kind === 'particle-energy').map(c => c.timeMs)).toEqual([120, 220]);
    spawnActionChildren(p, ids);
    const spawnedOut = evaluateTimeline(p);
    expect(spawnedOut.combatChanges?.filter(c => c.kind === 'particle-energy').map(c => c.timeMs)).toEqual([120, 220]);
  });

  it('reports unmeasured particle ICD without crediting a pickup', () => {
    const p = scenario([{ ...skill, hits: [{ hitId: skillHit, offsetsMs: [0] }],
      particles: [{ ...particle, icdMs: null }] }]);
    const cast = addTestAction(p, 'k', skill.skillId, 0);
    const spawned = spawnActionChildren(p, [cast]);
    const schedule = summarizeTimelineSchedule(p);
    expect(spawned.gaps.map(gap => gap.area)).toContain('particle');
    expect(schedule.particles).toHaveLength(0);
    const prepared = runtime(p);
    expect(resolveCombatChanges(p, prepared).filter(c => c.kind === 'particle-energy')).toEqual([]);
  });

  it('settles unaffected slots alongside an already materialized pickup', () => {
    const p = scenario([{ ...skill, particles: [particle, particle, particle] }]);
    const cast = addTestAction(p, 'k', skill.skillId, 0);
    spawnActionChildren(p, [cast]);
    p.timeline = p.timeline.filter(r => r.derivedFrom?.slotKey !== 'particle:2');
    const changes = resolveCombatChanges(p, runtime(p)).filter(c => c.kind === 'particle-energy');
    expect(changes.map(c => c.effect).sort()).toEqual(['test.e:particle:0', 'test.e:particle:1', 'test.e:particle:2']);
  });

  it('credits an immediate particle after its cast and an in-flight particle before a same-ms switch', async () => {
    const p = scenario([{ ...skill, particles: [{ ...particle, travelMs: 0 }, particle] }]);
    addTestActor(p, await loadTestBuild('lisa', 'magicguide'), 'l');
    p.candidate.actors.reverse();
    addTestAction(p, 'k', skill.skillId, 100);
    addTestFieldSwitch(p, 'l', 100);
    addTestFieldSwitch(p, 'k', 120);
    const pickups = resolveCombatChanges(p, runtime(p)).filter(change => change.kind === 'particle-energy');
    const gain = (actor: string, at: number) => pickups.find(c => c.recipient === actor && c.timeMs === at)?.energyGain;
    // Lisa has 100% recharge. One cryo particle gives her 0.8 off field, or 1 on field.
    expect(gain('l', 100)).toBeCloseTo(0.8);
    expect(gain('l', 120)).toBeCloseTo(1);
    expect(gain('k', 100)).toBeGreaterThan(0);
    expect(gain('k', 120)).toBeCloseTo(gain('k', 100)! * 0.8);
  });

  it('credits the later acting teammate after an early field switch, before a same-ms switch', async () => {
    const p = scenario([{ ...skill, particles: [particle] }]);
    addTestActor(p, await loadTestBuild('lisa', 'favoniuscodex'), 'l');
    addTestFieldSwitch(p, 'l', 0);
    const cast = addTestAction(p, 'k', skill.skillId, 50);
    const pSpawned = JSON.parse(JSON.stringify(p)) as Project;
    spawnActionChildren(pSpawned, [cast]);
    addTestFieldSwitch(p, 'l', 70);
    addTestFieldSwitch(pSpawned, 'l', 70, { order: 5 });
    const gains = (plan: Project) => resolveCombatChanges(plan, runtime(plan)).filter(c => c.kind === 'particle-energy').map(c => c.energyGain);
    const control = { ...p, timeline: p.timeline.filter(r => !r.fieldSwitch) };
    for (const plan of [p, pSpawned]) {
      expect(gains(plan)).toEqual(gains(control));
    }
  });

  it('reads in-flight recharge from the settled personal hitlag window', async () => {
    const ayato = structuredClone(await loadTestBuild('kamisatoayato'));
    attachTimedEffect(ayato, { id: 'test.stance.er', skillId: 'kamisatoayato.skill',
      attributeId: 'attribute.energyRecharge', value: 1, durationMs: 10000 });
    ayato.character.calculation.bundle.effects.at(-1)!.predicate = {
      kind: 'fact', key: 'kamisatoayato.stance', scope: 'owner', type: { kind: 'boolean' },
    };
    const p = scenario([{ ...skill, skillId: 'kamisatoayato.skill', hits: [],
      particles: [{ ...particle, element: 'hydro', travelMs: 6050 }] }], ayato);
    addTestAction(p, 'k', 'kamisatoayato.skill', 0);
    const gainAt = (extensionMs: number) => {
      const prepared = runtime(p);
      prepared.context.hitlagExtensions = extensionMs ? [{ actorId: 'k', atMs: 500, extensionMs }] : [];
      return resolveCombatChanges(p, prepared).find(c => c.kind === 'particle-energy')?.energyGain;
    };
    const base = gainAt(0);
    expect(base).toBeGreaterThan(0);
    expect(gainAt(100)).toBeCloseTo(base! + 3);
  });

  it('preserves an unknown skill occurrence through later window and pickup reads', async () => {
    const ayato = await loadTestBuild('kamisatoayato');
    const p = scenario([{ ...skill, skillId: 'kamisatoayato.skill', hits: [], particles: [particle] }], ayato);
    const cast = addTestAction(p, 'k', 'kamisatoayato.skill', 0, {
      facts: { skillCooldownRemaining: { value: null, provenance: 'explicit', sourceRefs: [] } },
    });
    const hit = addTestHit(p, 'k', firstHitId(ayato, 'normal'), 100);
    const pSpawned = JSON.parse(JSON.stringify(p)) as Project;
    spawnActionChildren(pSpawned, [cast]);
    for (const plan of [p, pSpawned]) {
      const prepared = runtime(plan);
      const changes = resolveCombatChanges(plan, prepared);
      expect(prepared.context.events.find(e => e.id === cast)?.occurred).toBeNull();
      expect(prepared.context.events.find(e => e.id === hit)?.derivedStates?.before.k['kamisatoayato.stance'].value).toBeNull();
      expect(changes.find(c => c.kind === 'particle-energy')).toMatchObject({ status: 'unknown', missing: ['skillCooldownRemaining'] });
    }
  });

  it('keeps the original legal cooldown expiry after a warning for both E and Q', () => {
    const p = scenario([skill]);
    for (const kind of ['skill', 'burst'] as const) {
      const talent = build.character.talents.find(t => t.category === kind)!;
      const ms = talent.parameters.find(param => param.id === talent.cooldownParameter)!.values[8] * 1000;
      for (const time of [0, ms - 1, ms]) addTestAction(p, 'k', talent.id, time, { id: kind + '-' + time });
    }
    spawnActionChildren(p, p.timeline.filter(r => r.kind === 'action').map(r => r.id));
    const out = evaluateTimeline(p);
    expect(out.schedule?.actions.filter(a => a.warnings.some(w => w.kind === 'cooldown')).map(a => a.actionRecordId))
      .toEqual(['skill-5999', 'burst-14999']);
    expect(out.points.every(point => (point.value ?? 0) > 0)).toBe(true);
  });
});
