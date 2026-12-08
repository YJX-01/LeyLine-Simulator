import { describe, expect, it } from 'vitest';
import { evaluateTimeline, expandTimelineActions } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, projectSchema, type CharacterActionsDefinition, type Project } from '@leyline/schema';
import { prepareProjectRuntime } from '../../../../src/engine/src/calculation/project/project';
import { resolveCombatChanges } from '../../../../src/engine/src/calculation/project/combat-changes';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, attachTimedEffect, createTestProject,
  firstHitId, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

const particle = { sourceKind: 'cast' as const, element: 'cryo' as const, countMin: 1, countMax: 1, spawnOffsetMs: 0, travelMs: 20 };
const lag = { haltFrames: 6, factor: 0, canBeDefenseHalted: true };
const build = await loadTestBuild('kaeya');
const skillHit = firstHitId(build, 'skill');
const normalHit = firstHitId(build, 'normal');
const normal2 = firstHitId(build, 'normal', 1);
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
  it('orders a reversed same-ms dependency chain and retains independent tie order', () => {
    const p = scenario([skill]);
    const cast = addTestAction(p, 'k', skill.skillId, 0);
    const hit = addTestHit(p, 'k', skillHit, 0, { sourceEventIds: [cast], capture: { recordId: cast, phase: 'after' } });
    let previous = hit;
    const chain = [cast, hit];
    for (let i = 0; i < 8; i++) {
      const id = 'step-' + i;
      p.timeline.push({ id, actor: 'k', definition: 'k-character', timeMs: 0, order: 30 - i, kind: 'state-change',
        ...(i === 0 ? { particleSource: previous } : { summon: { nearby: [previous], replace: previous, targetInRange: true, crit: null, reaction: null } }) });
      previous = id;
      chain.push(id);
    }
    for (const id of ['free-a', 'free-b']) {
      p.timeline.push({ id, actor: 'k', definition: 'k-character', timeMs: 0, order: 40, kind: 'state-change' });
    }
    const out = expandTimelineActions(p, { settleResources: false });
    expect(out.schedule.conflicts).toEqual([]);
    expect(out.project.timeline.map(r => r.id)).toEqual(['free-a', 'free-b', ...chain]);
    expect(out.project.timeline.find(r => r.id === hit)?.derivedFrom?.actionRecordId).toBe(cast);
  });

  it('evaluates a schema-valid summon, cast, capture, derived hit and pickup chain', async () => {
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
    const out = evaluateTimeline(p, { expandActions: true });
    expect(out.schedule?.conflicts).toEqual([]);
    const chain = [first, second, cast, 'capture', hit, 'pickup'];
    expect(out.plan!.timeline.filter(r => chain.includes(r.id)).map(r => r.id)).toEqual(chain);
    expect(out.plan!.timeline.find(r => r.id === hit)?.derivedFrom?.actionRecordId).toBe(cast);
  });

  it('returns an invalid result with the lost reference and no stale evaluated points', () => {
    const p = scenario([skill]);
    addTestAction(p, 'k', skill.skillId, 0);
    const expanded = expandTimelineActions(p, { settleResources: false }).project;
    const child = expanded.timeline.find(r => r.derivedFrom)!;
    expanded.timeline.push({ id: 'pickup', actor: 'k', definition: 'k-character', kind: 'state-change', timeMs: 100, order: 0,
      particleSource: child.id, sourceEventIds: [child.id] });
    expanded.suppressedDerivedSlots = [child.derivedFrom!];
    expect(projectSchema.safeParse(expanded).success).toBe(true);
    const out = evaluateTimeline(expanded, { expandActions: true });
    expect(out).toMatchObject({ status: 'invalid', totalValue: null, objectiveValue: null, plan: null, points: [],
      diagnostics: [expect.objectContaining({ code: 'missing-reference' })],
      schedule: { conflicts: [{ kind: 'missing-reference', recordId: 'pickup', referencedIds: [child.id] }] } });
  });

  it('reconciles one manual slot, scales and sorts the others, and groups simultaneous pauses', async () => {
    const owner = structuredClone(await loadTestBuild('kaeya', 'skywardblade'));
    const p = scenario([{ ...skill, id: 'test.n', kind: 'normal', skillId: 'kaeya.normal', hits: [
      { hitId: normalHit, offsetsMs: [440, 220], hitlag: lag },
      { hitId: normal2, offsetsMs: [220], hitlag: lag },
    ] }, { ...skill, id: 'test.charged', skillId: 'kaeya.normal', kind: 'charged', hits: [] }], owner);
    addTestAction(p, 'k', 'kaeya.burst', 0);
    const cast = addTestAction(p, 'k', 'kaeya.normal', 1000);
    addTestHit(p, 'k', normal2, 1200, { sourceEventIds: [cast] });
    const rawPauses = runtime(p).context.hitlagExtensions;
    const expanded = expandTimelineActions(p, { settleResources: false });
    expect(expanded.schedule.actions.find(a => a.actionRecordId === cast)?.attackSpeed).toBeCloseTo(1.1);
    for (const pauses of [rawPauses, runtime(expanded.project).context.hitlagExtensions]) {
      expect(pauses).toEqual([
        { actorId: 'k', atMs: 1200, extensionMs: 200 }, { actorId: 'k', atMs: 1600, extensionMs: 100 },
      ]);
    }
  });

  it('applies zero character pause for canBeDefenseHalted=false in both paths', () => {
    const p = scenario([{ ...skill, hits: [{ hitId: skillHit, offsetsMs: [0, 100], hitlag: { ...lag, canBeDefenseHalted: false } }] }]);
    addTestAction(p, 'k', skill.skillId, 0);
    const out = expandTimelineActions(p, { settleResources: false });
    expect(out.schedule.actions[0].hitlagMs).toBe(0);
    expect(out.project.timeline.filter(r => r.damage).map(r => r.timeMs)).toEqual([0, 100]);
    expect(runtime(p).context.hitlagExtensions ?? []).toEqual([]);
  });

  it('checks direct particle ICD at spawn, including boundary and out-of-order delayed spawns', () => {
    const direct = { ...particle, icdMs: 100 };
    const p = scenario([{ ...skill, particles: [direct], variants: { hold: { particles: [{ ...direct, spawnOffsetMs: 250 }] } } }]);
    for (const [i, t] of [0, 100, 199, 200].entries()) addTestAction(p, 'k', skill.skillId, t, { actionId: skill.id, actionVariant: i === 0 ? 'hold' : undefined });
    for (const expanded of [false, true]) {
      const out = evaluateTimeline(p, { expandActions: expanded });
      expect(out.combatChanges?.filter(c => c.kind === 'particle-energy').map(c => c.timeMs)).toEqual([120, 220]);
    }
  });

  it('reports unmeasured hitlag and particle ICD without crediting a known pause or pickup', () => {
    const p = scenario([{ ...skill, hits: [{ hitId: skillHit, offsetsMs: [0], hitlag: { ...lag, canBeDefenseHalted: null } }],
      particles: [{ ...particle, icdMs: null }] }]);
    addTestAction(p, 'k', skill.skillId, 0);
    const out = expandTimelineActions(p, { settleResources: false });
    expect(out.schedule.gaps.map(gap => gap.area)).toEqual(expect.arrayContaining(['hitlag', 'particle']));
    expect(out.schedule.particles).toHaveLength(0);
    for (const plan of [p, out.project]) {
      const prepared = runtime(plan);
      expect(prepared.context.hitlagExtensions ?? []).toEqual([]);
      expect(resolveCombatChanges(plan, prepared).filter(c => c.kind === 'particle-energy')).toEqual([]);
    }
  });

  it('settles unaffected slots alongside a suppressed and an already materialized pickup', () => {
    const p = scenario([{ ...skill, particles: [particle, particle, particle] }]);
    const id = addTestAction(p, 'k', skill.skillId, 0);
    p.suppressedDerivedSlots = [{ actionRecordId: id, slotKey: 'particle:0', ordinal: 0 }];
    const expanded = expandTimelineActions(p, { settleResources: false }).project;
    expanded.timeline = expanded.timeline.filter(r => r.derivedFrom?.slotKey !== 'particle:2');
    const changes = resolveCombatChanges(expanded, runtime(expanded)).filter(c => c.kind === 'particle-energy');
    expect(changes.map(c => c.effect).sort()).toEqual(['test.e:particle:1', 'test.e:particle:2']);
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
    addTestAction(p, 'k', skill.skillId, 50);
    addTestFieldSwitch(p, 'l', 70);
    const gains = (plan: Project) => resolveCombatChanges(plan, runtime(plan)).filter(c => c.kind === 'particle-energy').map(c => c.energyGain);
    const control = { ...p, timeline: p.timeline.filter(r => !r.fieldSwitch) };
    for (const plan of [p, expandTimelineActions(p, { settleResources: false }).project]) {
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
    for (const plan of [p, expandTimelineActions(p, { settleResources: false }).project]) {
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
    const out = evaluateTimeline(p, { expandActions: true });
    expect(out.schedule?.actions.filter(a => a.warnings.some(w => w.kind === 'cooldown')).map(a => a.actionRecordId))
      .toEqual(['skill-5999', 'burst-14999']);
    expect(out.points.every(point => (point.value ?? 0) > 0)).toBe(true);
  });
});
