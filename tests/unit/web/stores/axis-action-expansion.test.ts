import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { DEFAULT_PRACTICAL_DELAYS_MS, DEFAULT_PROJECT_TIMING, OPTIMAL_ACTION_DELAYS_MS, projectSchema } from '@leyline/schema';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { addActorFromBuild, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/workbench/timeline-actions';
import {
  applyExpandedTimeline,
  expandProjectActions,
  moveTimelineRecord,
  planExpandProjectActions,
  runBatchDeleteSelection,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { createEmptyProject, importProject, removeProjectActor } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis-workspace';
import { useLibraryPreferencesStore } from '../../../../src/web/src/stores/library-preferences';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

describe('Pinia axis workspace action expansion & timing persistence', () => {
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

  it('runs reactive Pinia workflow without DataCloneError: expand -> edit & move -> re-expand -> save/reopen -> delete', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const store = useAxisWorkspaceStore();
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const kid = addActorFromBuild(project, kaeya, '凯亚');
    store.replaceProject(project);

    // Quick-insert Kaeya E and expand on reactive store proxy (must never throw DataCloneError)
    let actionId = '';
    store.command(draft => {
      actionId = addQuickAction(draft, { actorId: kid, kind: 'skill', timeMs: 0, comboStep: 1 }).recordId;
      const { project: expanded } = planExpandProjectActions(draft);
      applyExpandedTimeline(draft, expanded);
    });

    const firstHit = store.project.timeline.find(r => r.provenance === 'derived')!;
    expect(firstHit.timeMs).toBe(280);
    expect(store.result.points.find(p => p.id === firstHit.id)?.value).toBeGreaterThan(0);

    // Edit crit & move hit manually -> sets timeOverrideMs; re-expanding stays strictly idempotent
    store.command(draft => {
      const hit = draft.timeline.find(r => r.id === firstHit.id)!;
      hit.damage!.crit = 'critical';
      moveTimelineRecord(draft, { recordId: hit.id, nextTimeMs: 360 });
      expandProjectActions(draft);
    });
    const afterReexpand = store.project.timeline.find(r => r.id === firstHit.id)!;
    expect(afterReexpand.damage?.crit).toBe('critical');
    expect(afterReexpand.timeMs).toBe(360);
    expect(afterReexpand.timeOverrideMs).toBe(360);

    // Save & reopen preserves derived hit & overrides cleanly
    const packed = JSON.stringify(packDocument('axis', store.project));
    const reopened = importProject(packed);
    store.replaceProject(reopened);
    expect(store.project.timeline.find(r => r.id === firstHit.id)?.timeOverrideMs).toBe(360);

    // Delete source action cascades derived hit and remains schema-valid
    const del = runBatchDeleteSelection({
      project: store.project,
      selectedIds: [actionId],
      lockedLayers: { action: false, damage: false, energy: false, state: false },
      command: edit => store.command(edit),
      setSelection: () => {},
      setSelectedId: () => {},
    });
    expect(del.status).toBe('applied');
    expect(store.project.timeline).toHaveLength(0);
    expect(projectSchema.safeParse(store.project).success).toBe(true);
  }, 15000);

  it('persists single derived hit deletion across autoExpand & save/reopen and restores cleanly on undo', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const store = useAxisWorkspaceStore();
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const kid = addActorFromBuild(project, kaeya, '凯亚');
    store.replaceProject(project);

    store.command(draft => {
      addQuickAction(draft, { actorId: kid, kind: 'skill', timeMs: 0, comboStep: 1 });
      expandProjectActions(draft);
    });
    const hit = store.project.timeline.find(r => r.provenance === 'derived')!;
    store.command(draft => {
      draft.timeline.find(r => r.id === hit.id)!.damage!.crit = 'critical';
    });

    // Delete derived hit alone -> stays suppressed across re-expand & save/reopen
    runBatchDeleteSelection({
      project: store.project,
      selectedIds: [hit.id],
      lockedLayers: { action: false, damage: false, energy: false, state: false },
      command: edit => store.command(edit),
      setSelection: () => {},
      setSelectedId: () => {},
    });
    expect(store.project.timeline.filter(r => r.kind === 'damage')).toHaveLength(0);
    expect(store.result.points).toHaveLength(0);
    const view = projectTimelineView(store.project, store.result);
    expect(view.byActor.get(kid)!.damages).toHaveLength(0);

    const reopened = importProject(JSON.stringify(packDocument('axis', store.project)));
    expect(reopened.timeline.filter(r => r.kind === 'damage')).toHaveLength(0);

    // Undo restores the deleted critical hit
    store.undo();
    const restored = store.project.timeline.find(r => r.id === hit.id)!;
    expect(restored.damage?.crit).toBe('critical');
    expect(store.result.points).toHaveLength(1);
  });

  it('cleans derived hits on actor removal and restores them on undo while keeping remaining actor edits', async () => {
    const [kaeya, lisa] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('lisa', 'favoniuscodex'),
    ]);
    const store = useAxisWorkspaceStore();
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { ...DEFAULT_PROJECT_TIMING, autoExpand: true };
    const kid = addActorFromBuild(project, kaeya, '凯亚');
    const lid = addActorFromBuild(project, lisa, '丽莎');
    store.replaceProject(project);

    store.command(draft => {
      addQuickAction(draft, { actorId: kid, kind: 'skill', timeMs: 0, comboStep: 1 });
      addQuickAction(draft, { actorId: lid, kind: 'skill', timeMs: 1000, comboStep: 1, explicitAnchor: true });
      expandProjectActions(draft);
    });
    const lisaHit = store.project.timeline.find(r => r.actor === lid && r.provenance === 'derived')!;
    store.command(draft => {
      draft.timeline.find(r => r.id === lisaHit.id)!.damage!.crit = 'critical';
    });

    store.command(draft => removeProjectActor(draft, kid));
    expect(store.project.timeline.some(r => r.actor === kid)).toBe(false);
    expect(store.project.timeline.find(r => r.id === lisaHit.id)?.damage?.crit).toBe('critical');
    expect(projectSchema.safeParse(store.project).success).toBe(true);

    store.undo();
    expect(store.project.candidate.actors).toHaveLength(2);
    expect(store.project.timeline.some(r => r.actor === kid && r.provenance === 'derived')).toBe(true);
  });

  it('persists local default timing template and propagates it into newly created axes', () => {
    const prefs = useLibraryPreferencesStore();
    prefs.setTimelineTiming({
      mode: 'practical',
      delaysMs: { ...DEFAULT_PRACTICAL_DELAYS_MS, swap: 150, skill: 60 },
      enableHitlag: true,
      inputBufferExemptions: true,
      autoExpand: true,
    });

    const store = useAxisWorkspaceStore();
    store.createProject();
    expect(store.project.timing?.delaysMs.swap).toBe(150);
    expect(store.project.timing?.delaysMs.skill).toBe(60);
    expect(store.project.timing?.autoExpand).toBe(true);

    prefs.resetTimelineTiming();
    expect(prefs.hasSavedTimelineTiming).toBe(false);
  });
});
