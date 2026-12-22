import { officialShowcase } from '../../helpers/recorded-reference';
import { packDocument } from '../../../src/web/src/domain/shared/content-document';
import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { projectSchema, putHitFact, type Project } from '@leyline/schema';
import { evaluateDamage, evaluateTimeline } from '@leyline/engine';
import { createCombatStateReader } from '../../../src/engine/src/timeline/combat-state';
import { addActorFromBuild } from '../../../src/web/src/domain/workbench/project-mutations';
import { importProject, removeProjectActor } from '../../../src/web/src/domain/workbench/project-mutations';
import { addStateOverride } from '../../../src/web/src/domain/workbench/state-override';
import { recordedProject, recordedShowcaseBuild } from '../../helpers/recorded-project';

// Format/error derivatives of an actual showcase, not an observed team or combat axis.
// Each hit is a single query context; its time and state are explicit test annotations.
let recorded: Project;
function queryProject(timeMs = 1000): Project {
  const project = structuredClone(recorded);
  const actor = project.candidate.actors[0];
  project.timeline.push({ id: 'state-query', actor: actor.id, timeMs, order: 0, kind: 'damage',
    definition: `${actor.id}-real-damage`, damage: { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'xingqiu' }, hitId: 'xingqiu.skill.param1' }, crit: null, reaction: null } });
  project.stateOverrides = [{ id: 'shield-override', actor: actor.id, stateKey: 'shielded', startMs: 1000, endMs: 2000, value: { kind: 'boolean', value: true } }];
  return project;
}

describe.skipIf(!existsSync(officialShowcase))('state-override and combat-state format derivatives of the recorded public showcase', () => {
  beforeAll(async () => { recorded = await recordedProject(officialShowcase); }, 30000);

  it('rejects overlaps, empty intervals, duplicate identities and missing actor references atomically on stateOverrides', () => {
    const project = queryProject();
    const before = JSON.stringify(project);
    const interval = project.stateOverrides![0];
    expect(() => addStateOverride(project, { ...interval, id: 'overlap', startMs: 1999, endMs: 3000 })).toThrow();
    expect(() => addStateOverride(project, { ...interval, id: 'empty', endMs: interval.startMs })).toThrow();
    expect(() => addStateOverride(project, { ...interval, id: 'missing', actor: 'missing-recorded-actor' })).toThrow();
    expect(projectSchema.safeParse({ ...project, stateOverrides: [interval, interval] }).success).toBe(false);
    expect(JSON.stringify(project)).toBe(before);
    addStateOverride(project, { ...interval, id: 'adjacent', startMs: 2000, endMs: 3000 });
    addStateOverride(project, { ...interval, id: 'another-key', stateKey: 'customState' });
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  it('validates field and actor conflicts after merging hit overrides with switches', async () => {
    const project = queryProject();
    const other = addActorFromBuild(project, await recordedShowcaseBuild('bennett', officialShowcase));
    const owner = project.candidate.actors[0].id;
    const hit = project.timeline[0];
    hit.damage!.facts = [];
    putHitFact(hit.damage!.facts, { kind: 'actor', id: other }, 'onField', { kind: 'boolean', value: true });
    expect(projectSchema.safeParse(project).success).toBe(true);
    const standalone = evaluateDamage(project.candidate.actors[0].build, project.timeline[0].damage, undefined);
    expect(standalone.status).toBe('invalid');
    expect(standalone.issues).toContainEqual({ code: 'invalid-input', message: '状态覆盖引用已失效。' });
    expect(evaluateTimeline(project).status).toBe('complete');
    const duplicate = structuredClone(project);
    duplicate.timeline[0].damage!.facts!.push({ subject: { kind: 'actor', id: owner }, values: { onField: { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } });
    expect(projectSchema.safeParse(duplicate).success).toBe(false);
  });

  it('round-trips stateOverrides and cleans them up on actor removal', () => {
    const project = queryProject();
    const roundTrip = importProject(JSON.stringify(packDocument('axis', project)));
    expect(roundTrip).toEqual(project);
    const result = evaluateTimeline(roundTrip);
    expect(result.status).toBe('complete');
    expect(createCombatStateReader(roundTrip)(roundTrip.candidate.actors[0].id, roundTrip.timeline[0]).conditions.shielded).toBe(false);
    removeProjectActor(roundTrip, roundTrip.candidate.actors[0].id);
    expect(roundTrip.stateOverrides).toEqual([]);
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
