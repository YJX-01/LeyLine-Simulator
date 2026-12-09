import { expect, it } from 'vitest';
import { createCombatStateReader, evaluateTimeline, resolveFallbackHits, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { characterHitRef, DEFAULT_COMBAT_BASELINE, projectSchema, putHitFact } from '@leyline/schema';
import { createOnFieldResolver } from '../../../../src/web/src/domain/workbench/timeline-actions';
import { addConfirmedBuff, addSelectedHit } from '../../../../src/web/src/domain/workbench/real-project';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

it('reads the opening actor, ordered actions, intervals and explicit unknowns consistently', async () => {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE, hpRatio: 0.8 };
  const build = await loadTestBuild('kaeya');
  for (const id of ['a', 'b']) addTestActor(project, build, id);
  addTestFieldSwitch(project, 'b', 100);
  addTestAction(project, 'a', 'kaeya.skill', 300);
  project.combatStates = [{ id: 'marked', actor: 'b', startMs: 200, endMs: 400, values: { onField: true } }];
  const id = addSelectedHit(project, 'a', characterHitRef(build.character, 'kaeya.skill.param1'), 450);
  const hit = project.timeline.find(record => record.id === id)!;
  expect(hit.damage).toMatchObject({ crit: 'expected', reaction: 'none' });
  const canvas = createOnFieldResolver(project);
  for (const [time, active] of [[0, 'a'], [100, 'b'], [300, 'b'], [400, 'a']] as const) {
    expect(canvas.resolveAt(time).actorId).toBe(active);
    expect(createCombatStateReader(project)(active, { ...hit, timeMs: time }).conditions.onField).toBe(true);
  }
  putHitFact(hit.damage!.facts ??= [], { kind: 'actor', id: 'a' }, 'onField', null);
  const result = createCombatStateReader(project)('a', hit);
  expect(result.conditions).toEqual({ onField: null, hpRatio: 0.8, shielded: false });
  expect(result.reads.find(read => read.field === 'hpRatio')).toMatchObject({ source: 'preset', provenance: 'preset' });
  expect(result.reads.find(read => read.field === 'onField')?.source).toBe('override');
});

it('always applies unified opening presence and rejects a hit that contradicts a recorded switch', async () => {
  const project = createTestProject();
  const build = await loadTestBuild('kaeya');
  for (const id of ['a', 'b']) addTestActor(project, build, id);
  addTestFieldSwitch(project, 'a', 100);
  addTestHit(project, 'b', 'kaeya.skill.param1', 200);
  const hit = project.timeline[1];
  const readOpening = () => createCombatStateReader(project)('a', { ...hit, timeMs: 0 }).conditions.onField;
  expect(readOpening()).toBe(true);
  expect(createOnFieldResolver(project).resolveAt(0).actorId).toBe('a');
  const facts = hit.damage!.facts ??= [];
  putHitFact(facts, { kind: 'actor', id: 'b' }, 'onField', { kind: 'boolean', value: true });
  expect(projectSchema.safeParse(project).success).toBe(false);
  putHitFact(facts, { kind: 'actor', id: 'a' }, 'onField', { kind: 'boolean', value: false });
  expect(projectSchema.safeParse(project).success).toBe(true);
});

it('evaluates an axis without action definitions with Bennett’s cast field and Furina at zero Fanfare', async () => {
  const project = createTestProject();
  const [dealer, bennett, furina] = await Promise.all([
    loadTestBuild('keqing'), loadTestBuild('bennett'), loadTestBuild('furina'),
  ]);
  addTestActor(project, dealer, 'dealer');
  addTestActor(project, bennett, 'bennett');
  addTestActor(project, furina, 'furina');
  const bq = addTestAction(project, 'bennett', 'bennett.burst', 0);
  const fq = addTestAction(project, 'furina', 'furina.burst', 800);
  const de = addTestAction(project, 'dealer', 'keqing.skill', 2200);
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  spawnActionChildren(project, [bq, fq, de]);
  const schedule = summarizeTimelineSchedule(project);
  expect(schedule.conflicts).toEqual([]);
  const hit = project.timeline.find(record => record.actor === 'dealer' && record.kind === 'damage')!;
  expect(hit.damage!.hit.hitId).toBe('keqing.skill.param1');
  const point = (strict: boolean) => evaluateTimeline({ ...project,
    combatBaseline: { ...DEFAULT_COMBAT_BASELINE, mode: strict ? 'strict' : 'standard' },
  }).points.find(point => point.id === hit.id)!;
  const normal = point(false), unified = point(true);
  const bennettBaseAttack = 16.0272 * 8.349 + 57.34638 + 454.3631525;
  expect(normal.value).toBeCloseTo(312.92380826 * normal.real!.parts.attack! / 777.2539655, 6);
  expect(normal.real?.parts.attack).toBeCloseTo(777.2539655 + 0.952 * bennettBaseAttack, 5);
  expect(normal.real?.structured?.requiredInputs).toEqual([]);
  expect(normal.real?.structured?.trace.some(node => node.nodeId === 'bennett.inField' && node.provenance === 'derived')).toBe(true);
  // Unified timeline semantics ignore legacy strict mode toggle.
  expect(unified.value).toBeCloseTo(normal.value!, 6);
  // Setting an auxiliary buff condition to unknown skips the buff without poisoning damage.
  putHitFact(hit.damage!.facts ??= [], { kind: 'actor', id: 'dealer' }, 'bennett.inField', null);
  const skipped = point(false);
  expect(skipped.value).toBeCloseTo(312.92380826, 6);
  expect(skipped.real?.assumptions?.some(a => a.category === 'buff-fallback')).toBe(true);
});

it('uses a cast-linked capture-only anchor and preserves it across expansion', async () => {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  const build = await loadTestBuild('xiangling', 'favoniuslance');
  addTestActor(project, build, 'xl');
  project.actionStates = [{ actorId: 'xl', startMs: 0, initial: { ready: { value: { kind: 'boolean', value: true }, expiresAtMs: null } },
    actions: makeCustomActionsDef(build, [{ id: 'q', skillId: 'xiangling.burst', kind: 'burst', variant: 'burst', activation: {},
      durationMs: 400, cancelAfterMs: 400, sources: ['test.source'], hits: [{ hitId: 'xiangling.burst.param4', offsetsMs: [0, 300] }] }]) }];
  const cast = addTestAction(project, 'xl', 'xiangling.burst', 500, { actionId: 'q' });
  spawnActionChildren(project, [cast]);
  const anchor = project.timeline.find(entry => entry.kind === 'capture')!;
  expect(anchor).toMatchObject({ timeMs: 500, derivedFrom: { actionRecordId: cast } });
  const hits = project.timeline.filter(entry => entry.damage);
  expect(hits).toHaveLength(2);
  for (const hit of hits) expect(hit.damage?.capture?.recordId).toBe(anchor.id);
  projectSchema.parse(project);
  const snapshot = JSON.stringify(project.timeline);
  spawnActionChildren(project, [cast]);
  expect(JSON.stringify(project.timeline)).toBe(snapshot);
});

it('keeps explicit talent counts and selects the charged bow hit separately from aim', async () => {
  const ayatoProject = createTestProject();
  ayatoProject.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  const build = await loadTestBuild('kamisatoayato');
  addTestActor(ayatoProject, build, 'a');
  const hitId = addTestHit(ayatoProject, 'a', 'kamisatoayato.skill.param1', 100);
  const baseVal = evaluateTimeline(ayatoProject).points.find(p => p.id === hitId)!.value!;
  expect(baseVal).toBeGreaterThan(0);
  const damage = ayatoProject.timeline.find(r => r.id === hitId)!.damage!;
  putHitFact(damage.facts ??= [], { kind: 'event' }, 'namisen', { kind: 'quantity', unit: 'count', value: 0 });
  const explicitZeroVal = evaluateTimeline(ayatoProject).points.find(p => p.id === hitId)!.value!;
  expect(explicitZeroVal).toBeCloseTo(baseVal, 6);
  const project = createTestProject();
  addTestActor(project, await loadTestBuild('amber', 'favoniuswarbow'), 'amber');
  const actor = project.candidate.actors[0];
  expect(resolveFallbackHits(actor, 'amber.normal', 'charged', 'charged').hitIds).toEqual(['amber.normal.param7']);
  expect(resolveFallbackHits(actor, 'amber.normal', 'aim', 'aim').hitIds).toEqual(['amber.normal.param6']);
});

it('uses one preset contact for Polar Star and preserves a recorded miss or unknown contact', async () => {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  addTestActor(project, await loadTestBuild('amber', 'polarstar'), 'amber');
  addTestHit(project, 'amber', 'amber.normal.param1', 100);
  addTestHit(project, 'amber', 'amber.normal.param2', 400);
  const second = () => evaluateTimeline(project).points[1].real!;
  const baseline = second();
  const first = project.timeline[0].damage!;
  const contact = (n: number | null) => putHitFact(first.facts ??= [], { kind: 'event' }, 'targetsHit',
    n === null ? null : { kind: 'quantity', unit: 'count', value: n });
  contact(1);
  expect(second().value).toBe(baseline.value);
  contact(0);
  expect(baseline.parts.attack).toBeGreaterThan(second().parts.attack!);
  // Under unified non-poisoning fallback, an unknown prior contact skips the uncertain Polar Star stack instead of poisoning damage.
  contact(null);
  expect(second().value).toBeGreaterThan(0);
});

it('falls back to safe zero fanfare when a Furina buff is manually confirmed without its starting points', async () => {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  addTestActor(project, await loadTestBuild('furina'), 'furina');
  addConfirmedBuff(project, 'furina', { namespace: 'builtin', id: 'furina.fanfare' }, 0);
  addTestHit(project, 'furina', 'furina.burst.param1', 300);
  const point = evaluateTimeline(project).points[0];
  expect(point.value).toBeGreaterThan(0);
  expect(point.real?.assumptions?.some(a => a.category === 'buff-fallback')).toBe(true);
});

it('keeps an unselected weapon mode inactive and uses safe lower-bound distance when distance mode misses input', async () => {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  addTestActor(project, await loadTestBuild('kaeya', 'hereticsmoltenblade'), 'kaeya');
  addTestHit(project, 'kaeya', 'kaeya.skill.param1', 0);
  const read = () => evaluateTimeline(project).points[0];
  expect(read().value).toBeGreaterThan(0);
  const facts = project.timeline[0].damage!.facts ??= [];
  putHitFact(facts, { kind: 'actor', id: 'kaeya' }, 'hereticsmoltenblade.firstLightState', { kind: 'enum', value: '按上一秒移动距离' });
  const fallback = read();
  expect(fallback.value).toBeGreaterThan(0);
  expect(fallback.real?.assumptions?.some(a => a.category === 'buff-fallback' && a.key === 'hereticsmoltenblade.firstLightPreviousSecondDistance')).toBe(true);
  putHitFact(facts, { kind: 'actor', id: 'kaeya' }, 'hereticsmoltenblade.firstLightPreviousSecondDistance', { kind: 'quantity', unit: 'scalar', value: 0 });
  expect(read().value).toBeCloseTo(fallback.value!, 6);
});
