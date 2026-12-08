import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { evaluateTimeline } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, equipmentHits, projectSchema, subjectFacts } from '@leyline/schema';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { defaultEnemy } from '../../../../src/web/src/domain/workbench/axis-input';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import {
  addActorFromBuild, addAttributeCapture, addFieldChange, addParticlePickup, addSelectedHit, addSkillAction, addSkillHit,
} from '../../../../src/web/src/domain/workbench/real-project';
import {
  assertTimelineLayersUnlocked, copyTimelineRecords, createProjectFromTeam, expandProjectActions, pasteTimelineRecords, runBatchShiftSelection,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { editableRecordDefinitions, editTimelineRecord, type TimelineRecordEdit } from '../../../../src/web/src/domain/workbench/timeline-record-edit';
import { newAxisTiming } from '../../../../src/web/src/domain/workbench/project-timing';
import { createEmptyProject, importProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis-workspace';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

let kaeya: Awaited<ReturnType<typeof loadTestBuild>>;
let bennett: typeof kaeya;
beforeAll(async () => {
  [kaeya, bennett] = await Promise.all([loadTestBuild('kaeya', 'swordofdescension'), loadTestBuild('bennett', 'favoniussword')]);
}, 15000);

let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.stubGlobal('Worker', undefined);
});
afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

it('saves new-axis defaults, snapshots the current creation template, and preserves absent legacy fields', () => {
  const team = createEmptyProject('team');
  expect(team.enemy).toEqual(defaultEnemy(100));
  expect(team.timing?.autoExpand).toBe(false);
  expect(createEmptyProject('manual', { mode: 'optimal', delaysMs: DEFAULT_PROJECT_TIMING.delaysMs }).timing?.autoExpand).toBe(false);
  expect(useAxisWorkspaceStore().project.timing?.autoExpand).toBe(true);
  team.timing!.delaysMs.swap = 325;
  expect(createProjectFromTeam('队伍', team).timing).toMatchObject({ autoExpand: true, delaysMs: { swap: 325 } });
  delete team.enemy;
  delete team.timing;
  const legacy = importProject(JSON.stringify(packDocument('axis', team)));
  expect(legacy.enemy).toBeUndefined();
  expect(legacy.timing).toBeUndefined();
  const template = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal' as const, enableHitlag: true, autoExpand: false };
  const axis = createProjectFromTeam('队伍', legacy, template);
  expect(axis.enemy).toEqual(defaultEnemy(100));
  expect(axis.timing).toEqual(template);
  expect(axis.timing?.delaysMs).not.toBe(template.delaysMs);
  expect(createProjectFromTeam('队伍', legacy).timing?.autoExpand).toBe(true);

  expandProjectActions(axis, { timing: { ...template, autoExpand: true } });
  const reopened = importProject(JSON.stringify(packDocument('axis', axis)));
  expect(reopened.timing).toEqual({ ...template, autoExpand: true });
  expect(reopened.enemy).toEqual(axis.enemy);
});

it('publishes inspector facts, source, order and objective through reversible, validated, lock-aware commands', async () => {
  const project = createEmptyProject();
  const build = kaeya;
  const owner = addActorFromBuild(project, build);
  const source = addSkillHit(project, owner, build.character.talents[0].id, 0, 0);
  const proc = equipmentHits(build).find(item => item.hit.confirmedProc)!;
  const id = addSelectedHit(project, owner, proc.ref, 100);
  const axis = useAxisWorkspaceStore();
  axis.replaceProject(project);
  const selected = () => axis.project.timeline.find(row => row.id === id)!;
  const change = (edit: TimelineRecordEdit) => axis.command(draft => editTimelineRecord(draft, id, edit));
  const before = selected();
  change({ field: 'crit', value: 'critical' });
  expect(before.damage).toMatchObject({ crit: 'expected', reaction: 'none' });
  expect(selected().damage?.crit).toBe('critical');
  axis.undo();
  expect(selected().damage?.crit).toBe('expected');
  change({ field: 'crit', value: null });
  expect(selected().damage?.crit).toBeNull();
  change({ field: 'order', value: 8 });
  change({ field: 'source', value: source });
  change({ field: 'reaction', value: 'none' });
  change({ field: 'targetsHit', value: 0 });
  change({ field: 'confirmedProc', value: false });
  expect(selected()).toMatchObject({ order: 8, sourceEventIds: [source], damage: { reaction: 'none' } });
  const facts = () => subjectFacts(selected().damage?.facts, { kind: 'event' });
  expect(facts()?.targetsHit.value).toEqual({ kind: 'quantity', value: 0, unit: 'count' });
  expect(facts()?.[proc.hit.confirmedProc!.confirmedFact].value).toEqual({ kind: 'boolean', value: false });
  change({ field: 'confirmedProc', value: null });
  expect(facts()?.[proc.hit.confirmedProc!.confirmedFact].value).toBeNull();
  const saved = JSON.stringify(axis.project);
  expect(() => change({ field: 'order', value: -1 })).toThrow();
  expect(() => change({ field: 'source', value: 'absent' })).toThrow();
  useAxisEditorStore().lockedLayers.damage = true;
  expect(() => change({ field: 'crit', value: 'expected' })).toThrow('锁定');
  expect(() => change({ field: 'target', value: false })).toThrow('锁定');
  expect(JSON.stringify(axis.project)).toBe(saved);
  expect(projectSchema.safeParse(axis.project).success).toBe(true);
});

it('rejects damage definitions on capture and state records even if the selector is bypassed', async () => {
  const project = createEmptyProject();
  const owner = addActorFromBuild(project, kaeya);
  const capture = addAttributeCapture(project, owner, 'kaeya.skill', 0);
  const state = addFieldChange(project, owner, 100, { energy: 0 });
  for (const id of [capture, state]) {
    const record = project.timeline.find(row => row.id === id)!;
    const choices = editableRecordDefinitions(project, record);
    expect(choices.some(def => def.id === record.definition)).toBe(true);
    expect(choices.every(def => def.damage === undefined)).toBe(true);
    expect(() => editTimelineRecord(project, id, { field: 'definition', value: owner + '-real-damage' })).toThrow();
  }
});

it('materializes pickups on command, guards reset on the energy layer, and detaches a pickup pasted alone', async () => {
  const project = createEmptyProject(undefined, newAxisTiming());
  const owner = addActorFromBuild(project, bennett);
  await hydrateProjectActionStates(project);
  const axis = useAxisWorkspaceStore();
  axis.replaceProject(project);
  axis.command(draft => {
    const id = addSkillAction(draft, owner, 'bennett.skill', 0);
    draft.timeline.find(row => row.id === id)!.actionVariant = 'tap';
  });
  const particle = axis.project.timeline.find(row => row.derivedParticle)!;
  const automaticMs = particle.timeMs;
  const pickup = () => axis.project.timeline.find(row => row.id === particle.id)!;
  axis.command(draft => { draft.timeline.find(row => row.id === particle.id)!.timeOverrideMs = automaticMs + 100; });
  const locks = useAxisEditorStore().lockedLayers;
  locks.energy = true;
  const reset = () => axis.command(draft => editTimelineRecord(draft, particle.id, { field: 'resetTimeOverride' }));
  expect(reset).toThrow('充能层');
  expect(pickup().timeMs).toBe(automaticMs + 100);
  locks.energy = false;
  locks.damage = true;
  reset();
  expect(pickup().timeMs).toBe(automaticMs);
  expect(pickup().timeOverrideMs).toBeUndefined();

  const clipboard = copyTimelineRecords(axis.project, new Set([particle.id]))!;
  const copy = projectSchema.parse(axis.project);
  const [id] = pasteTimelineRecords(copy, clipboard, 9000);
  const detached = copy.timeline.find(row => row.id === id)!;
  expect(detached).toMatchObject({ kind: 'state-change', provenance: 'manual', timeMs: 9000 });
  expect(detached.derivedFrom).toBeUndefined();
  expect(detached.derivedParticle).toBeUndefined();
  expect(detached.sourceEventIds).toBeUndefined();
  expect(projectSchema.safeParse(copy).success).toBe(true);

  locks.damage = false;
  const hit = axis.project.timeline.find(row => row.damage && row.derivedFrom)!;
  expect(hit.timeMs).toBeGreaterThan(150);
  axis.command(draft => { draft.timeline.find(row => row.id === hit.id)!.timeOverrideMs = 100; });
  axis.command(draft => { addParticlePickup(draft, owner, hit.id, 150); });
  const beforeConflict = JSON.stringify(axis.project);
  expect(() => axis.command(draft => editTimelineRecord(draft, hit.id, { field: 'resetTimeOverride' }))).toThrow('冲突');
  expect(axis.error).toContain('particleSource');
  expect(JSON.stringify(axis.project)).toBe(beforeConflict);
});

it('repairs pasted pickup dependency order before schema validation at the timeline limit', async () => {
  const project = createEmptyProject();
  const owner = addActorFromBuild(project, kaeya);
  const hit = addSkillHit(project, owner, 'kaeya.skill', 0, 100);
  const pickup = addParticlePickup(project, owner, hit, 101);
  const clipboard = copyTimelineRecords(project, new Set([hit, pickup]))!;
  clipboard.records.reverse();
  const [picked, source] = pasteTimelineRecords(project, clipboard, 3600000);
  const rows = project.timeline.filter(row => [picked, source].includes(row.id));
  expect(rows.map(row => row.timeMs)).toEqual([3600000, 3600000]);
  expect(rows[0].particleSource).toBe(rows[1].id);
  expect(rows[0].order).toBeGreaterThan(rows[1].order);
  expect(projectSchema.safeParse(project).success).toBe(true);
});

it('projects only saved records at saved positions when the evaluated plan contains extra derived hits', async () => {
  const project = createEmptyProject(undefined, newAxisTiming());
  const owner = addActorFromBuild(project, kaeya);
  addSkillAction(project, owner, 'kaeya.skill', 0);
  const result = evaluateTimeline(project);
  expect(result.plan?.timeline.some(row => row.derivedFrom)).toBe(true);
  expect(projectTimelineView(project, result).byActor.get(owner)?.damages).toEqual([]);
  expandProjectActions(project);
  const hit = project.timeline.find(row => row.damage)!;
  hit.timeMs += 250;
  project.objective.damageIds = [];
  const view = projectTimelineView(project, result);
  expect(view.byActor.get(owner)?.damages).toEqual([expect.objectContaining({ id: hit.id, timeMs: hit.timeMs, selectedInObjective: false })]);
});

it('allows expansion to fill missing timingSource on a locked action while shifting an unlocked hit', () => {
  const project = createEmptyProject(undefined, newAxisTiming());
  const actor = addActorFromBuild(project, kaeya);
  const hit = addSkillHit(project, actor, 'kaeya.skill', 0, 1200);
  const action = {
    id: 'dash', kind: 'action' as const, actionKind: 'dash' as const,
    actor, definition: project.candidate.actors[0].character, timeMs: 1000, order: 1,
  };
  project.timeline.push(action);
  const locks = { action: true, damage: false, energy: false, state: false };
  const outcome = runBatchShiftSelection({
    project, selectedIds: [action.id, hit], lockedLayers: locks,
    command: edit => edit(project), setSelection: () => {}, setSelectedId: () => {},
  }, 300);
  expect(outcome).toMatchObject({ status: 'applied', count: 1, cascadedCount: 0 });
  const expanded = project.timeline.find(row => row.id === action.id)!;
  expect(expanded).toEqual({ ...action, timingSource: expect.any(String) });
  expect(project.timeline.find(row => row.id === hit)?.timeMs).toBe(1500);

  const before = { ...project, timeline: [action] };
  const after = { ...project, timeline: [expanded] };
  expect(() => assertTimelineLayersUnlocked(before, after, locks)).toThrow('锁定');
  for (const patch of [{ timeMs: 1001 }, { order: 2 }, { durationOverrideMs: 500 }]) {
    expect(() => assertTimelineLayersUnlocked(before, { ...after, timeline: [{ ...expanded, ...patch }] }, locks, 'expanded')).toThrow('锁定');
  }
  expect(() => assertTimelineLayersUnlocked(after, before, locks, 'expanded')).toThrow('锁定');
});
