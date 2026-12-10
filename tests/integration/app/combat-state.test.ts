import { officialShowcase } from '../../helpers/recorded-reference';
import { packDocument } from '../../../src/web/src/domain/shared/content-document';
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { projectSchema, type Project } from '@leyline/schema';
import { evaluateDamage, evaluateTimeline } from '@leyline/engine';
import { getWeapon } from '@leyline/game-data';
import { createCombatStateReader } from '../../../src/engine/src/timeline/combat-state';
import { addActorFromBuild } from '../../../src/web/src/domain/workbench/real-project';
import { importProject, removeProjectActor } from '../../../src/web/src/domain/workbench/workbench-project';
import { setCombatStateInterval, setDamageStateOverride } from '../../../src/web/src/domain/workbench/combat-state';
import { recordedProject, recordedShowcaseBuild } from '../../helpers/recorded-project';

// Format/error derivatives of an actual showcase, not an observed team or combat axis.
// Each hit is a single query context; its time and state are explicit test annotations.
let recorded: Project;
function queryProject(timeMs = 1000): Project {
  const project = structuredClone(recorded);
  const actor = project.candidate.actors[0];
  project.timeline.push({ id: 'state-query', actor: actor.id, timeMs, order: 0, kind: 'damage',
    definition: `${actor.id}-real-damage`, damage: { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'xingqiu' }, hitId: 'xingqiu.skill.param1' }, crit: null, reaction: null } });
  project.combatStates = [{ id: 'shield-annotation', actor: actor.id, startMs: 1000, endMs: 2000, values: { shielded: true } }];
  return project;
}

describe.skipIf(!existsSync(officialShowcase))('combat-state format derivatives of the recorded public showcase', () => {
  beforeAll(async () => { recorded = await recordedProject(officialShowcase); }, 30000);

  it.each([0, 999, 1000, 1999, 2000])('reads left-closed right-open intervals at %i ms', timeMs => {
    const project = projectSchema.parse(queryProject(timeMs));
    const state = createCombatStateReader(project)(project.candidate.actors[0].id, project.timeline[0]);
    expect(state.conditions.shielded).toBe(timeMs >= 1000 && timeMs < 2000 ? true : false);
    expect(state.reads.find(read => read.field === 'shielded')?.source).toBe(timeMs >= 1000 && timeMs < 2000 ? 'interval' : 'preset');
  });

  it.each([null, true, false])('preserves explicit shielded override %s without falling back or mutating intervals', shielded => {
    const project = queryProject();
    const actor = project.candidate.actors[0].id;
    const intervalBefore = JSON.stringify(project.combatStates);
    setDamageStateOverride(project, 'state-query', actor, { shielded, onField: false });
    const state = createCombatStateReader(project)(actor, project.timeline[0]);
    expect(state.conditions).toEqual({ onField: false, shielded });
    expect(state.reads.find(read => read.field === 'shielded')?.source).toBe('override');
    expect(JSON.stringify(project.combatStates)).toBe(intervalBefore);
    setDamageStateOverride(project, 'state-query', actor, undefined);
    expect(createCombatStateReader(project)(actor, project.timeline[0]).conditions.shielded).toBe(true);
  });

  it('keeps owner overrides separate from another recorded character and from source-action reads', async () => {
    const project = queryProject();
    const bennett = await recordedShowcaseBuild('bennett', officialShowcase);
    const other = addActorFromBuild(project, bennett);
    const owner = project.candidate.actors[0].id;
    setCombatStateInterval(project, { id: 'other-shield', actor: other, startMs: 0, endMs: 2000, values: { shielded: true } });
    setDamageStateOverride(project, 'state-query', owner, { shielded: false });
    const read = createCombatStateReader(project);
    expect(read(owner, project.timeline[0]).conditions.shielded).toBe(false);
    expect(read(other, project.timeline[0]).conditions.shielded).toBe(true);
    setDamageStateOverride(project, 'state-query', other, { shielded: null });
    expect(createCombatStateReader(project)(other, project.timeline[0]).conditions.shielded).toBeNull();
    const standalone = evaluateDamage(project.candidate.actors[0].build, project.timeline[0].damage, undefined);
    expect(standalone.status).toBe('invalid');
    expect(standalone.issues).toContainEqual({ code: 'invalid-input', message: '状态覆盖引用已失效。' });
    expect(evaluateTimeline(project).status).toBe('complete');
    const sourceAction: Project['timeline'][number] = { ...project.timeline[0], id: 'source-action-query', kind: 'action', damage: undefined };
    expect(createCombatStateReader(project)(owner, sourceAction).conditions.shielded).toBe(true);
  });

  it('rejects overlaps, empty intervals, duplicate identities and missing actor references atomically', () => {
    const project = queryProject();
    const before = JSON.stringify(project);
    const interval = project.combatStates![0];
    expect(() => setCombatStateInterval(project, { ...interval, id: 'overlap', startMs: 1999, endMs: 3000 })).toThrow();
    expect(() => setCombatStateInterval(project, { ...interval, endMs: interval.startMs })).toThrow();
    expect(() => setCombatStateInterval(project, { ...interval, actor: 'missing-recorded-actor' })).toThrow();
    expect(projectSchema.safeParse({ ...project, combatStates: [interval, interval] }).success).toBe(false);
    expect(JSON.stringify(project)).toBe(before);
    setCombatStateInterval(project, { ...interval, id: 'adjacent', startMs: 2000, endMs: 3000 });
    setCombatStateInterval(project, { ...interval, id: 'another-field', values: { onField: true } });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  it('validates field and actor conflicts after merging hit overrides with intervals', async () => {
    const project = queryProject();
    const other = addActorFromBuild(project, await recordedShowcaseBuild('bennett', officialShowcase));
    const owner = project.candidate.actors[0].id;
    setCombatStateInterval(project, { id: 'on-field', actor: owner, startMs: 0, endMs: 2000, values: { onField: true } });
    expect(() => setCombatStateInterval(project, { id: 'other-field', actor: other, startMs: 0, endMs: 2000, values: { onField: true } })).toThrow();
    expect(() => setDamageStateOverride(project, 'state-query', other, { onField: true })).toThrow();
    setDamageStateOverride(project, 'state-query', owner, { onField: false });
    setDamageStateOverride(project, 'state-query', other, { onField: true });
    expect(projectSchema.safeParse(project).success).toBe(true);
    const duplicate = structuredClone(project);
    duplicate.timeline[0].damage!.facts!.push({ subject: { kind: 'actor', id: owner }, values: { onField: { value: null, provenance: 'explicit', sourceRefs: [] } } });
    expect(projectSchema.safeParse(duplicate).success).toBe(false);
  });

  it('round-trips annotations and returns state provenance', () => {
    const project = queryProject();
    const roundTrip = importProject(JSON.stringify(packDocument('axis', project)));
    expect(roundTrip).toEqual(project);
    const result = evaluateTimeline(roundTrip);
    expect(result.status).toBe('complete');
    expect(result.stateReads).toContainEqual({ actor: project.candidate.actors[0].id, field: 'shielded', timeMs: 1000,
      recordId: 'state-query', value: true, source: 'interval', intervalId: 'shield-annotation' });
    removeProjectActor(roundTrip, roundTrip.candidate.actors[0].id);
    expect(roundTrip.combatStates).toEqual([]);
    expect(projectSchema.safeParse(roundTrip).success).toBe(true);
  });

  it('does not turn an action into hits or accept hit overrides attached to an action', () => {
    const project = queryProject();
    project.timeline[0].kind = 'action';
    expect(projectSchema.safeParse(project).success).toBe(false);
    delete project.timeline[0].damage;
    const result = evaluateTimeline(project);
    expect(result.points).toEqual([]);
    expect(result.plan?.timeline).toHaveLength(1);
  });
});
