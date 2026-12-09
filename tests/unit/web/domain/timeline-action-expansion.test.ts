import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { evaluateTimeline, grantedBuildEffects } from '@leyline/engine';
import {
  DEFAULT_PRACTICAL_DELAYS_MS,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type Project,
} from '@leyline/schema';
import { setDamageSelected } from '../../../../src/web/src/domain/workbench/axis-input';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import {
  addActorFromBuild,
  addSkillAction,
  addSkillHit,
  commitTeamDraftActors,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/workbench/timeline-actions';
import {
  copyTimelineRecords,
  moveTimelineRecord,
  pasteTimelineRecords,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runExpandProjectActions,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  runUpdateProjectTiming,
  shiftSelectionRecords,
  updateActionDurationOverride,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import {
  addTimelineBuff,
  editTimelineRecord,
  ungroupTimelineRecord,
} from '../../../../src/web/src/domain/workbench/timeline-record-edit';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis-workspace';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

describe('Timeline workbench one-shot spawn, NLE parent-child groups & ungroup', () => {
  let kaeya: Awaited<ReturnType<typeof loadTestBuild>>;
  let pinia: ReturnType<typeof createPinia>;

  beforeAll(async () => {
    kaeya = await loadTestBuild('kaeya', 'favoniussword');
  }, 30000);

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    vi.stubGlobal('Worker', undefined);
  });

  afterEach(() => {
    disposePinia(pinia);
    vi.unstubAllGlobals();
  });

  it('applies practical delays & N->N/N->C exemptions in quick-bar sequential entry via read-only schedule summary', () => {
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { ...DEFAULT_PROJECT_TIMING, delaysMs: { ...DEFAULT_PRACTICAL_DELAYS_MS, skill: 100 } };
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    // N1 at 0ms -> N2 exempt (0 extra delay) -> C exempt (0 extra delay) -> E adds 100ms skill delay
    const n1 = addQuickAction(project, { actorId: kid, kind: 'normal', timeMs: 0, comboStep: 1, timing: project.timing });
    const n2 = addQuickAction(project, { actorId: kid, kind: 'normal', timeMs: n1.nextCursorMs, comboStep: n1.nextComboStep, timing: project.timing });
    const ca = addQuickAction(project, { actorId: kid, kind: 'charged', timeMs: n2.nextCursorMs, comboStep: n2.nextComboStep, timing: project.timing });
    const sk = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: ca.nextCursorMs, comboStep: ca.nextComboStep, timing: project.timing });
    const anchored = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: 5000, comboStep: 1, timing: project.timing, explicitAnchor: true });

    const times = [n1, n2, ca, sk, anchored].map(res => project.timeline.find(r => r.id === res.recordId)!.timeMs);
    expect(times[0]).toBe(0);
    expect(times[1]).toBe(260); // sword N1 cancel 260 + 0
    expect(times[2]).toBe(540); // 260 + sword N2 cancel 280 + 0
    expect(times[3]).toBe(1180); // 540 + sword charged cancel 540 + 100 skill delay
    expect(times[4]).toBe(5000);
  }, 15000);

  it('enforces all 5 NLE parent-child group rules (hit + particle + buff) and supports ungrouping child hits and particles', () => {
    const project = createEmptyProject(undefined, {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: false,
      inputBufferExemptions: true,
      autoExpand: true,
    });
    project.enemy = defaultEnemy();
    project.buffs = [];
    const kid = addActorFromBuild(project, kaeya, '凯亚');
    const actorCharDef = project.candidate.actors.find(a => a.id === kid)!.character;

    // Seed parent action e1 (1000ms) with grouped derived hit (1280ms), derived particle (2200ms, spawn 1280ms), and child buff (1000..13000ms)
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 1000);
    const hitId = addSkillHit(project, kid, 'kaeya.skill', 0, 1280, { crit: 'expected', reaction: 'none' });
    const hitRec = project.timeline.find(r => r.id === hitId)!;
    hitRec.provenance = 'derived';
    hitRec.derivedFrom = { actionRecordId: e1, slotKey: 'hit:0', ordinal: 0 };
    hitRec.sourceEventIds = [e1];

    const particleId = 'particle-e1';
    project.timeline.push({
      id: particleId,
      actor: kid,
      kind: 'state-change',
      definition: actorCharDef,
      timeMs: 2200,
      order: 50,
      provenance: 'derived',
      derivedFrom: { actionRecordId: e1, slotKey: 'particle:0', ordinal: 0 },
      sourceEventIds: [e1],
      derivedParticle: {
        element: 'cryo',
        countMin: 2,
        countMax: 3,
        expectedCount: 2.67,
        spawnMs: 1280,
        sourceKind: 'hit',
      },
    });

    const firstGrant = grantedBuildEffects(kaeya)[0];
    const buffId = addTimelineBuff(project, {
      actorId: kid,
      ref: firstGrant.effect.buff ?? firstGrant.effect.identity,
      startMs: 1000,
      durationMs: 12000,
      parentId: e1,
    });

    // Independent sibling action e2 at 5000ms
    const e2 = addSkillAction(project, kid, 'kaeya.skill', 5000);
    expect(projectSchema.safeParse(project).success).toBe(true);

    const store = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    store.replaceProject(project);

    const makeCtx = () => ({
      project: store.project,
      selectedIds: editor.selectedIds,
      fallbackSelectedId: store.selectedId,
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: store.project.timing,
      command: (edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
        store.command(edit, options),
      setSelection: editor.setSelection,
      setSelectedId: (id: string) => { store.selectedId = id; },
    });

    // Rule 1: Dragging child hit or child buff alone only adjusts its own spacing; parent stays put
    expect(runMoveRecord(makeCtx(), hitId, 1500).status).toBe('applied');
    expect(store.project.timeline.find(r => r.id === e1)!.timeMs).toBe(1000);
    expect(store.project.timeline.find(r => r.id === hitId)!.timeMs).toBe(1500);
    expect(store.project.timeline.find(r => r.id === hitId)!.timeOverrideMs).toBe(1500);

    expect(runMoveRecord(makeCtx(), buffId, 1200).status).toBe('applied');
    expect(store.project.timeline.find(r => r.id === e1)!.timeMs).toBe(1000);
    expect(store.project.buffs!.find(b => b.id === buffId)!.startMs).toBe(1200);

    // Rule 2: Moving parent e1 (1000 -> 2000ms) shifts entire group (hit + particle + buff) by +1000ms preserving custom spacing
    expect(runMoveRecord(makeCtx(), e1, 2000).status).toBe('applied');
    expect(store.project.timeline.find(r => r.id === e1)!.timeMs).toBe(2000);
    expect(store.project.timeline.find(r => r.id === hitId)!.timeMs).toBe(2500);
    expect(store.project.timeline.find(r => r.id === hitId)!.timeOverrideMs).toBe(2500);
    expect(store.project.timeline.find(r => r.id === particleId)!.timeMs).toBe(3200);
    expect(store.project.timeline.find(r => r.id === particleId)!.derivedParticle!.spawnMs).toBe(2280);
    expect(store.project.buffs!.find(b => b.id === buffId)!.startMs).toBe(2200);
    expect(store.project.buffs!.find(b => b.id === buffId)!.endMs).toBe(14200);
    expect(store.project.timeline.find(r => r.id === e2)!.timeMs).toBe(5000);

    // Updating duration override does not shift sibling actions or re-expand
    store.command(draft => {
      expect(updateActionDurationOverride(draft, e1, 900)).toBe(true);
    }, { skipSpawn: true, skipBuffSpawn: true });
    expect(store.project.timeline.find(r => r.id === e1)!.durationOverrideMs).toBe(900);
    expect(store.project.timeline.find(r => r.id === e2)!.timeMs).toBe(5000);

    // Rule 5: Copy/paste & clone selecting only parent e1 automatically brings grouped hit + particle + buff,
    // remaps derivedFrom.actionRecordId & buff.parentId, preserves custom spacing, and skips duplicate spawning
    const groupClip = copyTimelineRecords(store.project, new Set([e1]))!;
    expect(groupClip.records).toHaveLength(3); // e1 + derived hit + derived particle
    expect(groupClip.buffs).toHaveLength(1);

    const pasteRes = runPasteClipboard(makeCtx(), groupClip, 10000);
    expect(pasteRes.status).toBe('applied');
    expect(pasteRes.pastedIds).toHaveLength(4); // 3 records + 1 buff (no duplicates!)
    const pastedAction = store.project.timeline.find(r => pasteRes.pastedIds.includes(r.id) && r.kind === 'action')!;
    const pastedHit = store.project.timeline.find(r => pasteRes.pastedIds.includes(r.id) && r.kind === 'damage')!;
    const pastedParticle = store.project.timeline.find(r => pasteRes.pastedIds.includes(r.id) && Boolean(r.derivedParticle))!;
    const pastedBuff = store.project.buffs!.find(b => pasteRes.pastedIds.includes(b.id))!;

    expect(pastedAction.timeMs).toBe(10000);
    expect(pastedHit.timeMs).toBe(10500);
    expect(pastedHit.derivedFrom?.actionRecordId).toBe(pastedAction.id);
    expect(pastedParticle.timeMs).toBe(11200);
    expect(pastedParticle.derivedFrom?.actionRecordId).toBe(pastedAction.id);
    expect(pastedParticle.derivedParticle?.spawnMs).toBe(10280);
    expect(pastedBuff.parentId).toBe(pastedAction.id);
    expect(pastedBuff.startMs).toBe(10200);
    expect(pastedBuff.endMs).toBe(22200);
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === pastedAction.id)).toHaveLength(2);

    // Clone selection of e1 also preserves group without duplicate spawning
    editor.setSelection([e1]);
    const cloneRes = runBatchCloneSelection(makeCtx());
    expect(cloneRes.status).toBe('applied');
    expect(cloneRes.clonedIds).toHaveLength(4);
    const clonedAction = store.project.timeline.find(r => cloneRes.clonedIds.includes(r.id) && r.kind === 'action')!;
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === clonedAction.id)).toHaveLength(2);
    expect(store.project.buffs!.filter(b => b.parentId === clonedAction.id)).toHaveLength(1);

    // Clean up cloned group via cascade delete
    editor.setSelection([clonedAction.id]);
    expect(runBatchDeleteSelection(makeCtx()).status).toBe('applied');

    // Rule 4: Single-deleting child hit removes ONLY that hit, never writes suppressedDerivedSlots, and never resurrects
    editor.setSelection([pastedHit.id]);
    const delChildRes = runBatchDeleteSelection(makeCtx());
    expect(delChildRes.status).toBe('applied');
    expect(store.project.timeline.some(r => r.id === pastedHit.id)).toBe(false);
    expect(store.project.timeline.some(r => r.id === pastedAction.id)).toBe(true);
    expect(store.project.timeline.some(r => r.id === pastedParticle.id)).toBe(true);
    expect(store.project.buffs!.some(b => b.id === pastedBuff.id)).toBe(true);
    expect('suppressedDerivedSlots' in store.project).toBe(false);

    // Moving parent, updating timing, or reloading via replaceProject must NEVER resurrect the deleted child hit
    expect(runMoveRecord(makeCtx(), pastedAction.id, 10500).status).toBe('applied');
    expect(runUpdateProjectTiming(makeCtx(), { ...store.project.timing!, mode: 'practical' }).status).toBe('applied');
    store.replaceProject(projectSchema.parse(JSON.parse(JSON.stringify(store.project))));
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === pastedAction.id && r.kind === 'damage')).toHaveLength(0);

    // Rule 3: Deleting parent action cascades remaining derived particle + child buff
    editor.setSelection([pastedAction.id]);
    const delParentRes = runBatchDeleteSelection(makeCtx());
    expect(delParentRes.status).toBe('applied');
    expect(store.project.timeline.some(r => r.id === pastedAction.id)).toBe(false);
    expect(store.project.timeline.some(r => r.id === pastedParticle.id)).toBe(false);
    expect(store.project.buffs!.some(b => b.id === pastedBuff.id)).toBe(false);

    // Ungroup child hit (via ungroupTimelineRecord) and child particle (via editTimelineRecord({ field: 'ungroup' }))
    store.command(draft => {
      expect(ungroupTimelineRecord(draft, hitId)).toBe(true);
      expect(ungroupTimelineRecord(draft, hitId)).toBe(false);
      editTimelineRecord(draft, particleId, { field: 'ungroup' });
    }, { skipSpawn: true, skipBuffSpawn: true });

    const ungroupedHit = store.project.timeline.find(r => r.id === hitId)!;
    const ungroupedParticle = store.project.timeline.find(r => r.id === particleId)!;
    expect(ungroupedHit.derivedFrom).toBeUndefined();
    expect(ungroupedHit.provenance).toBeUndefined();
    expect(ungroupedHit.timeOverrideMs).toBeUndefined();
    expect(ungroupedParticle.derivedFrom).toBeUndefined();
    expect(ungroupedParticle.provenance).toBeUndefined();
    expect(ungroupedParticle.timeOverrideMs).toBeUndefined();
    expect(ungroupedParticle.derivedParticle).toBeDefined();
    expect(projectSchema.safeParse(store.project).success).toBe(true);

    // Moving former parent e1 (2000 -> 2600ms) still shifts remaining child buff, but does NOT move ungrouped hit/particle
    expect(runMoveRecord(makeCtx(), e1, 2600).status).toBe('applied');
    expect(store.project.buffs!.find(b => b.id === buffId)!.startMs).toBe(2800);
    expect(store.project.timeline.find(r => r.id === hitId)!.timeMs).toBe(2500);
    expect(store.project.timeline.find(r => r.id === particleId)!.timeMs).toBe(3200);

    // Deleting former parent e1 cascades child buff, but preserves ungrouped hit & particle
    editor.setSelection([e1]);
    expect(runBatchDeleteSelection(makeCtx()).status).toBe('applied');
    expect(store.project.timeline.some(r => r.id === e1)).toBe(false);
    expect(store.project.buffs!.some(b => b.id === buffId)).toBe(false);
    expect(store.project.timeline.some(r => r.id === hitId)).toBe(true);
    expect(store.project.timeline.some(r => r.id === particleId)).toBe(true);
    expect(projectSchema.safeParse(store.project).success).toBe(true);
    expect(evaluateTimeline(store.project).status).not.toBe('invalid');
  }, 15000);

  it('preserves objective selection across copy/paste, shifts groups cleanly, and respects damage layer locks without re-expanding on timing change', () => {
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    // Objective selection preservation across copy/paste
    const h1 = addSkillHit(project, kid, 'kaeya.skill', 0, 100, { crit: 'expected', reaction: 'none' });
    const h2 = addSkillHit(project, kid, 'kaeya.skill', 0, 500, { crit: 'critical', reaction: 'none' });
    setDamageSelected(project, h2, false);
    const clip = copyTimelineRecords(project, new Set([h1, h2]))!;
    const pasted = pasteTimelineRecords(project, clip, 2000);
    expect(pasted).toHaveLength(2);
    expect(project.objective.damageIds).toContain(pasted[0]);
    expect(project.objective.damageIds).not.toContain(pasted[1]);

    // Group with action + derived damage hit
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 4000);
    const d1 = addSkillHit(project, kid, 'kaeya.skill', 0, 4280, { crit: 'expected', reaction: 'none' });
    const d1Rec = project.timeline.find(r => r.id === d1)!;
    d1Rec.provenance = 'derived';
    d1Rec.derivedFrom = { actionRecordId: e1, slotKey: 'hit:0', ordinal: 0 };
    d1Rec.sourceEventIds = [e1];

    // Shifting parent + derived together preserves spacing without setting timeOverrideMs
    shiftSelectionRecords(project, new Set([e1, d1]), 200);
    expect(project.timeline.find(r => r.id === e1)!.timeMs).toBe(4200);
    expect(project.timeline.find(r => r.id === d1)!.timeMs).toBe(4480);
    expect(project.timeline.find(r => r.id === d1)!.timeOverrideMs).toBeUndefined();

    const damageLocked = { action: false, damage: true, energy: false, state: false };
    let commandCalls = 0;
    const ctx = {
      project,
      selectedIds: [e1],
      lockedLayers: damageLocked,
      timing: project.timing,
      command: (edit: (draft: Project) => void) => {
        commandCalls++;
        edit(project);
      },
      setSelection: () => {},
      setSelectedId: () => {},
    };

    // Locked damage layer blocks moving, deleting, cloning, and pasting a parent group containing a derived hit
    const beforeLocked = JSON.stringify(project);
    expect(runMoveRecord(ctx, e1, 4500)).toMatchObject({ status: 'locked', blockedLayers: ['damage'] });
    expect(runBatchDeleteSelection(ctx)).toMatchObject({ status: 'locked', blockedLayers: ['damage'] });
    expect(runBatchCloneSelection(ctx)).toMatchObject({ status: 'locked', blockedLayers: ['damage'] });
    const groupClip = copyTimelineRecords(project, new Set([e1]))!;
    expect(runPasteClipboard(ctx, groupClip, 8000)).toMatchObject({ status: 'locked', blockedLayers: ['damage'] });
    expect(commandCalls).toBe(0);
    expect(JSON.stringify(project)).toBe(beforeLocked);

    // Updating project timing NEVER re-expands existing actions, so it succeeds cleanly even while damage layer is locked
    const timingRes = runUpdateProjectTiming(ctx, { ...project.timing, mode: 'practical', autoExpand: true });
    expect(timingRes.status).toBe('applied');
    expect(project.timing.mode).toBe('practical');
    expect(commandCalls).toBe(1);
  }, 15000);

  it('spawns action children once on creation via runQuickAddAction / store.command / runExpandProjectActions and respects damage layer locks', () => {
    const project = createEmptyProject(undefined, {
      mode: 'optimal',
      delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
      enableHitlag: false,
      inputBufferExemptions: true,
      autoExpand: true,
    });
    project.enemy = defaultEnemy();
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    const store = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    store.replaceProject(project);

    const makeCtx = () => ({
      project: store.project,
      selectedIds: editor.selectedIds,
      fallbackSelectedId: store.selectedId,
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: store.project.timing,
      command: (edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
        store.command(edit, options),
      setSelection: editor.setSelection,
      setSelectedId: (id: string) => { store.selectedId = id; },
    });

    // 1. Quick-add action spawns derived children once at creation time
    const qaRes = runQuickAddAction(makeCtx(), {
      actorId: kid,
      kind: 'skill',
      timeMs: 0,
      comboStep: 1,
      timing: store.project.timing,
      explicitAnchor: true,
    });
    expect(qaRes.status).toBe('applied');
    const e1Id = qaRes.result!.recordId;
    const e1Children = store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === e1Id);
    expect(e1Children.length).toBeGreaterThan(0);

    // 2. Manual expand button (runExpandProjectActions) skips already-spawned actions and only spawns unspawned ones
    const editedHit = e1Children.find(r => r.kind === 'damage')!;
    store.command(draft => {
      draft.timeline.find(r => r.id === editedHit.id)!.damage!.crit = 'critical';
    }, { skipSpawn: true, skipBuffSpawn: true });

    let e2Id = '';
    store.command(draft => {
      e2Id = addSkillAction(draft, kid, 'kaeya.skill', 2000);
    }, { skipSpawn: true, skipBuffSpawn: true });
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === e2Id)).toHaveLength(0);

    const expRes = runExpandProjectActions(makeCtx());
    expect(expRes.status).toBe('applied');
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === e2Id).length).toBeGreaterThan(0);
    // Existing action e1's edited child hit was NOT overwritten or duplicated
    expect(store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === e1Id)).toHaveLength(e1Children.length);
    expect(store.project.timeline.find(r => r.id === editedHit.id)!.damage!.crit).toBe('critical');

    // 3. Direct store.command adding an action spawns its children once automatically; installProject never re-expands
    let e3Id = '';
    store.command(draft => {
      e3Id = addSkillAction(draft, kid, 'kaeya.skill', 3000);
    });
    const e3Children = store.project.timeline.filter(r => r.derivedFrom?.actionRecordId === e3Id);
    expect(e3Children.length).toBeGreaterThan(0);

    // Deleting e3's child hit and reloading via replaceProject does NOT re-expand or resurrect it
    store.command(draft => {
      draft.timeline = draft.timeline.filter(r => r.id !== e3Children[0].id);
    }, { skipSpawn: true, skipBuffSpawn: true });
    store.replaceProject(projectSchema.parse(JSON.parse(JSON.stringify(store.project))));
    expect(store.project.timeline.some(r => r.id === e3Children[0].id)).toBe(false);

    // 4. Quick-add action is cleanly blocked when damage layer is locked and new action would spawn derived damage
    editor.lockedLayers.damage = true;
    const beforeBlocked = JSON.stringify(store.project);
    const blockedQa = runQuickAddAction(makeCtx(), {
      actorId: kid,
      kind: 'skill',
      timeMs: 4000,
      comboStep: 1,
      timing: store.project.timing,
      explicitAnchor: true,
    });
    expect(blockedQa.status).toBe('locked');
    expect(blockedQa.blockedLayers).toContain('damage');
    expect(JSON.stringify(store.project)).toBe(beforeBlocked);
  }, 15000);

  it('hydrates official character-actions and cleans mismatched actionStates when replacing a team member', async () => {
    const [vesna, kaeya] = await Promise.all([
      loadTestBuild('vesna', 'favoniussword'),
      loadTestBuild('kaeya', 'favoniussword'),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const vid = addActorFromBuild(project, vesna, '薇斯纳');
    await hydrateProjectActionStates(project);
    expect(project.actionStates?.some(s => s.actorId === vid)).toBe(true);

    // Replace same actor ID's build with Kaeya (no official character-actions) -> stale Vesna actionState must be removed
    commitTeamDraftActors(project, [{ ...project.candidate.actors[0], name: '凯亚', build: kaeya }]);
    expect(project.actionStates?.some(s => s.actorId === vid)).toBe(false);
    expect(projectSchema.safeParse(project).success).toBe(true);
  });
});
