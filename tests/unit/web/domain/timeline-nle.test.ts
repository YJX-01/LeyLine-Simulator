import { describe, expect, it } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { EvaluationResult, Project } from '@leyline/schema';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { formatRecordLabel, recordLabel } from '../../../../src/web/src/domain/shared/workbench-labels';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis-editor';
import {
  addQuickAction,
  buildRulerTicks,
  clampFps,
  cloneTimelineSelection,
  copyTimelineRecords,
  createProjectFromTeam,
  DEFAULT_SWAP_INTERVAL_MS,
  defaultTimelineShortcutBindings,
  deleteTimelineRecords,
  estimateActionTiming,
  findShortcutConflicts,
  fitScaleForDuration,
  formatActionVariantBadge,
  formatCursorInputValue,
  formatHoverTime,
  formatShortcutKeycap,
  formatTimelineTime,
  frameToMs,
  inferOnFieldActorAt,
  inspectShortcutEvent,
  matchesShortcutEvent,
  moveTimelineRecord,
  msToFrame,
  nextCombatStateId,
  normalizeShortcutCombo,
  parseCursorInputValue,
  pasteTimelineRecords,
  projectTimelineView,
  recordLayerOf,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runDeleteRecord,
  runMoveRecord,
  selectIdsInBox,
  shiftSelectionRecords,
  snapTimeMs,
  timeToPx,
  zoomScrollOffset,
  zoomScrollOffsetForAnchor,
} from '../../../../src/web/src/domain/timeline';

function makeTwoActorProject(): Project {
  const project = createEmptyProject('test-axis');
  project.candidate.actors.push(
    { id: 'a1', name: '角色甲', character: 'a1-char', weapon: 'a1-wpn', element: 'pyro', inputs: {} },
    { id: 'a2', name: '角色乙', character: 'a2-char', weapon: 'a2-wpn', element: 'hydro', inputs: {} },
  );
  return project;
}

function emptyResult(overrides: Partial<EvaluationResult> = {}): EvaluationResult {
  return {
    status: 'complete',
    points: [],
    objectiveValue: 0,
    totalValue: 0,
    diagnostics: [],
    plan: null,
    ...overrides,
  };
}

describe('timeline-scale', () => {
  it('supports 1ms precision, custom FPS 1..1000, and formatting', () => {
    expect(clampFps(0)).toBe(1);
    expect(clampFps(1200)).toBe(1000);
    expect(clampFps(144)).toBe(144);
    expect(msToFrame(1000, 60)).toBe(60);
    expect(msToFrame(500, 120)).toBe(60);
    expect(frameToMs(60, 60)).toBe(1000);
    expect(formatTimelineTime(1234, 's', 60)).toBe('1.23s');
    expect(formatTimelineTime(1234, 'ms', 60)).toBe('1234ms');
    expect(formatTimelineTime(1000, 'frame', 120)).toBe('120f');
    expect(formatCursorInputValue(1250, 's', 60)).toBe('1.25');
    expect(formatCursorInputValue(1250, 'ms', 60)).toBe('1250');
    expect(formatCursorInputValue(1000, 'frame', 144)).toBe('144');
    expect(parseCursorInputValue(1.5, 's', 60)).toBe(1500);
    expect(parseCursorInputValue(72, 'frame', 144)).toBe(500);
    expect(formatHoverTime(1000, 60)).toBe('1.00s (1000ms / 60f)');
    expect(buildRulerTicks(5000, 72, 's', 60).some(t => t.major && t.label === '5s')).toBe(true);
    expect(fitScaleForDuration(20000, 800)).toBeGreaterThanOrEqual(24);
    expect(zoomScrollOffset(5000, 60, 120, 100, 600)).toBe(400);
  });

  it('snaps by priority playhead -> action edge -> grid and bypasses with Alt', () => {
    const base = { enabled: true, unit: 'frame' as const, fps: 60, scalePxPerSec: 100, playheadMs: 1000, actionEdgesMs: [1015, 2000] };
    expect(snapTimeMs(1005, base)).toEqual({ timeMs: 1000, snappedTo: 'playhead' });
    expect(snapTimeMs(2008, base)).toEqual({ timeMs: 2000, snappedTo: 'action-edge' });
    expect(snapTimeMs(3010, base)).toEqual({ timeMs: 3017, snappedTo: 'grid' });
    expect(snapTimeMs(1005, { ...base, bypass: true })).toEqual({ timeMs: 1005, snappedTo: 'exact' });
  });

  it('builds strictly aligned non-overlapping ruler ticks across zoom levels, units, fps, and orientations', () => {
    const scales = [24, 36, 56, 72, 120, 180, 240];
    const units = ['s', 'ms', 'frame'] as const;
    const orientations = ['horizontal', 'vertical'] as const;
    for (const orientation of orientations) {
      for (const unit of units) {
        for (const scale of scales) {
          const ticks = buildRulerTicks(30000, scale, unit, 144, orientation);
          expect(ticks.length).toBeGreaterThan(2);
          let prevTime = -1;
          let prevMajorPx = -Infinity;
          for (const tick of ticks) {
            expect(tick.timeMs).toBeGreaterThan(prevTime);
            expect(tick.posPx).toBe(timeToPx(tick.timeMs, scale));
            prevTime = tick.timeMs;
            if (tick.major) {
              expect(tick.label.length).toBeGreaterThan(0);
              if (Number.isFinite(prevMajorPx)) {
                const minGap = orientation === 'vertical' ? 40 : 60;
                expect(tick.posPx - prevMajorPx).toBeGreaterThanOrEqual(minGap - 1);
              }
              prevMajorPx = tick.posPx;
            }
          }
        }
      }
    }
    expect(zoomScrollOffsetForAnchor(5000, 120, 200)).toBe(timeToPx(5000, 120) - 200);
  });

  it('normalizes, matches, formats, detects conflicts, and inspects timeline shortcuts', () => {
    const bindings = defaultTimelineShortcutBindings();
    expect(findShortcutConflicts(bindings).size).toBe(0);
    expect(normalizeShortcutCombo('ctrl+shift+e')).toBe('Ctrl+Shift+E');
    expect(formatShortcutKeycap('Delete')).toBe('Del');
    expect(formatShortcutKeycap('ArrowLeft')).toBe('←');

    const shiftE = { key: 'E', code: 'KeyE', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true };
    expect(matchesShortcutEvent(shiftE, bindings.actionSpecialSkill)).toBe(true);
    expect(matchesShortcutEvent(shiftE, bindings.actionSkill)).toBe(false);

    const inspected = inspectShortcutEvent(shiftE, bindings);
    expect(inspected.combo).toBe('Shift+E');
    expect(inspected.matches.map(item => item.id)).toEqual(['actionSpecialSkill']);

    const conflicted = { ...bindings, actionDash: 'E' };
    const conflictMap = findShortcutConflicts(conflicted);
    expect(conflictMap.get('E')).toEqual(['actionSkill', 'actionDash']);
  });
});

describe('timeline-actions and timeline-nle', () => {
  it('inserts utility actions, explicit switch, infers on-field actor, and reads measured action timing', () => {
    const project = makeTwoActorProject();
    const first = addQuickAction(project, { actorId: 'a1', kind: 'dash', timeMs: 0, comboStep: 1 });
    expect(first.nextCursorMs).toBeGreaterThan(0);
    expect(inferOnFieldActorAt(project, 100)).toBe('a1');

    const switched = addQuickAction(project, { actorId: 'a2', kind: 'switch', timeMs: 500, comboStep: 1 });
    expect(switched.switchRecordId).toBe(switched.recordId);
    expect(switched.nextCursorMs).toBe(500 + DEFAULT_SWAP_INTERVAL_MS);
    expect(inferOnFieldActorAt(project, 600)).toBe('a2');

    const jump = addQuickAction(project, { actorId: 'a2', kind: 'jump', timeMs: 1000, comboStep: 1 });
    const jumpRec = project.timeline.find(r => r.id === jump.recordId)!;
    expect(estimateActionTiming(project, jumpRec).windupMs).toBe(380);
    expect(formatActionVariantBadge('a2')).toBe('A2');
    expect(formatActionVariantBadge('special-skill')).toBe('特殊E');
    expect(formatActionVariantBadge('special-burst')).toBe('特殊Q');

    // Measured frame timing from actionStates overrides default estimate
    project.actionStates = [{
      actorId: 'a1',
      initial: {},
      startMs: 0,
      actions: {
        schemaVersion: project.schemaVersion,
        kind: 'character-actions',
        identity: { namespace: 'builtin', id: 'a1-actions' },
        character: { namespace: 'builtin', id: 'a1' },
        sources: ['src-1'],
        actions: [{
          id: 'skill-tap',
          skillId: 'a1-skill',
          activation: {},
          durationMs: 750,
          cancelAfterMs: 420,
          hits: [],
          sources: ['src-1'],
        }],
        calculation: {
          bundle: {
            schemaVersion: project.schemaVersion,
            runtimeVersion: project.schemaVersion,
            requiredFeatures: [],
            sources: [],
            tables: [],
            formulas: [],
            attributes: [],
            effects: [],
            stateMachines: [],
            aggregates: [],
          },
          stateMachine: { namespace: 'builtin', id: 'sm' },
        },
        gaps: [],
      },
    }];
    const measuredRec: Project['timeline'][number] = {
      id: 'act-measured',
      actor: 'a1',
      kind: 'action',
      definition: 'a1-char',
      actionId: 'skill-tap',
      timeMs: 1200,
      order: 10,
    };
    expect(estimateActionTiming(project, measuredRec)).toMatchObject({ windupMs: 420, estimated: false });
  });

  it('moves records in free mode without disturbing others and enforces dependent capture/particle ordering', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 1000, order: 2 },
      { id: 'cap-1', actor: 'a1', kind: 'capture', definition: 'a1-char', timeMs: 1000, order: 5 },
      { id: 'dmg-1', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 1200, order: 1, damage: { hit: { definition: { group: 'characters', namespace: 'builtin', id: 'a1' }, hitId: 'h1' }, crit: 'expected', reaction: 'none', capture: { recordId: 'cap-1', phase: 'after' } } },
      { id: 'p-1', actor: 'a2', kind: 'state-change', definition: 'a2-char', timeMs: 1500, order: 6, sourceEventIds: ['act-1'], particleSource: 'act-1' },
    );

    // Moving act-1 forward past p-1 pushes dependent particle pickup after act-1
    moveTimelineRecord(project, { recordId: 'act-1', nextTimeMs: 2000 });
    expect(project.timeline.find(r => r.id === 'act-1')!.timeMs).toBe(2000);
    expect(project.timeline.find(r => r.id === 'p-1')!.timeMs).toBe(2001);
    expect(project.timeline.find(r => r.id === 'dmg-1')!.timeMs).toBe(1200);

    // Moving dmg-1 earlier than its capture record clamps timeMs and fixes same-time order
    moveTimelineRecord(project, { recordId: 'dmg-1', nextTimeMs: 500 });
    const dmg = project.timeline.find(r => r.id === 'dmg-1')!;
    expect(dmg.timeMs).toBe(1000);
    expect(dmg.order).toBeGreaterThan(5);
  });

  it('supports delete, box select, shift, clone, and paste without dangling remapped IDs', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 0, order: 0 },
      { id: 'dmg-1', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 250, order: 1, sourceEventIds: ['act-1'] },
      { id: 'act-2', actor: 'a2', kind: 'action', definition: 'a2-char', timeMs: 1000, order: 2 },
    );

    const cloned = cloneTimelineSelection(project, new Set(['act-1', 'dmg-1']));
    expect(cloned).toHaveLength(2);
    const clonedAct = project.timeline.find(r => r.id === cloned[0])!;
    const clonedDmg = project.timeline.find(r => r.id === cloned[1])!;
    expect(clonedDmg.sourceEventIds).toEqual([clonedAct.id]);
    expect(clonedDmg.timeMs - clonedAct.timeMs).toBe(250);

    // Copy & paste at 5000ms
    const clip = copyTimelineRecords(project, new Set(['act-1', 'dmg-1']))!;
    const pasted = pasteTimelineRecords(project, clip, 5000);
    expect(project.timeline.find(r => r.id === pasted[0])!.timeMs).toBe(5000);
    expect(project.timeline.find(r => r.id === pasted[1])!.timeMs).toBe(5250);

    // Pasting when one clipboard record belongs to an absent actor leaves no dangling sourceEventIds
    const partialProject = createEmptyProject('partial');
    partialProject.candidate.actors.push({ ...project.candidate.actors[0] });
    const pastedCross = pasteTimelineRecords(partialProject, {
      originMs: 0,
      records: [
        { id: 'missing-actor-act', actor: 'a2', kind: 'action', definition: 'a2-char', timeMs: 0, order: 0 },
        { id: 'kept-dmg', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 100, order: 1, sourceEventIds: ['missing-actor-act'] },
      ],
    }, 1000);
    expect(pastedCross).toHaveLength(1);
    expect(partialProject.timeline.find(r => r.id === pastedCross[0])!.sourceEventIds).toBeUndefined();

    // Group shift
    shiftSelectionRecords(project, new Set(pasted), 200);
    expect(project.timeline.find(r => r.id === pasted[0])!.timeMs).toBe(5200);

    // Box selection
    expect(selectIdsInBox(
      [{ id: 'x', left: 10, top: 10, right: 50, bottom: 30 }, { id: 'y', left: 100, top: 10, right: 140, bottom: 30 }],
      { left: 0, top: 0, right: 60, bottom: 40 },
    )).toEqual(['x']);

    // Delete removes only selected records without shifting surviving actions
    deleteTimelineRecords(project, { recordIds: new Set(['act-1']) });
    expect(project.timeline.find(r => r.id === 'act-1')).toBeUndefined();
    expect(project.timeline.find(r => r.id === 'act-2')!.timeMs).toBe(1000);

    // Deterministic combat state ID & team project clone helpers
    expect(nextCombatStateId(project)).toBe('state-1');
    project.combatStates = [{ id: 'state-1', actor: 'a1', startMs: 0, endMs: 1000, values: { shielded: true } }];
    expect(nextCombatStateId(project)).toBe('state-2');

    const clonedTeam = createProjectFromTeam('测试队', project);
    expect(clonedTeam.name).toBe('测试队 新轴');
    expect(clonedTeam.id).not.toBe(project.id);
    expect(clonedTeam.candidate.id).toBe(`${clonedTeam.id}-candidate`);
  });
});

describe('timeline-projection', () => {
  it('merges overlapping same-source buffs and projects warnings/DPS', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 0, order: 0 },
      { id: 'dmg-1', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 2000, order: 1 },
    );
    expect(recordLayerOf(project.timeline[0])).toBe('action');
    expect(recordLayerOf(project.timeline[1])).toBe('damage');

    const result = emptyResult({
      totalValue: 100000,
      points: [{ id: 'dmg-1', value: 100000, formula: { definition: 'a1-dmg', root: 'n', effects: [] }, sources: [] }],
      effectInstances: [
        {
          id: 'eff-1', owner: 'a2', slot: 'character', definition: 'a2-char', version: '1', effect: 'atk-up',
          action: 'act-1', startMs: 1000, endMs: 5000, recipient: 'a1', attribute: 'attack', unit: 'attack', disabled: false,
        },
        {
          id: 'eff-2', owner: 'a2', slot: 'character', definition: 'a2-char', version: '1', effect: 'atk-up',
          action: 'act-1', startMs: 4000, endMs: 9000, recipient: 'a1', attribute: 'attack', unit: 'attack', disabled: false, unconfirmed: true,
        },
      ],
      schedule: {
        mode: 'optimal',
        actions: [{
          actionRecordId: 'act-1', actorId: 'a1', kind: 'burst', startMs: 0, endMs: 500, cancelReadyMs: 400,
          windupMs: 500, hitlagMs: 0, attackSpeed: 1, timingSource: 'estimated',
          warnings: [{ kind: 'energy', message: '能量不足' }],
        }],
        gaps: [],
        particles: [],
        derivedRecordIds: [],
        latecomers: 0,
        conflicts: [],
      },
    });

    const view = projectTimelineView(project, result);
    const lane = view.byActor.get('a1')!;
    const ownerLane = view.byActor.get('a2')!;
    // Specific buff owned by a2 targeting a1 now renders directly on recipient track (a1)
    expect(lane.buffs).toHaveLength(1);
    expect(ownerLane.buffs).toHaveLength(0);
    expect(lane.buffs[0]).toMatchObject({ startMs: 1000, endMs: 9000, unconfirmed: true, ownerId: 'a2', recipientId: 'a1' });
    // confirmedBuff must not duplicate as a state-layer event
    expect(lane.states).toHaveLength(0);
    expect(lane.actions[0].hasWarning).toBe(true);
    expect(view.warningCount).toBe(1);
    expect(view.dps).toBeCloseTo(50000, 1);
    expect(formatRecordLabel(project, project.timeline[0], 0)).toBe(recordLabel(project, 'act-1'));
  });

  it('unifies on-field spans with createFieldPresenceReader when switches and combatStates coexist', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'sw-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 500, order: 0, fieldSwitch: { crit: null, reaction: null } },
    );
    project.combatStates = [
      { id: 'state-1', actor: 'a2', startMs: 1000, endMs: 3000, values: { onField: true } },
    ];

    const view = projectTimelineView(project, emptyResult());
    const a1Spans = view.byActor.get('a1')!.onFieldSpans;
    const a2Spans = view.byActor.get('a2')!.onFieldSpans;

    expect(a1Spans).toEqual([
      { actorId: 'a1', startMs: 0, endMs: 1000 },
      { actorId: 'a1', startMs: 3000, endMs: view.durationMs, openEnded: true },
    ]);
    expect(a2Spans).toEqual([
      { actorId: 'a2', startMs: 1000, endMs: 3000 },
    ]);
    // Matches smart-switch inference at every segment
    expect(inferOnFieldActorAt(project, 600)).toBe('a1');
    expect(inferOnFieldActorAt(project, 1500)).toBe('a2');
    expect(inferOnFieldActorAt(project, 3500)).toBe('a1');
  });

  it('runs shared batch shift/clone/delete respecting locked layers and preserves linkedTeamId across synced project resets', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 1000, order: 0 },
      { id: 'dmg-1', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 1200, order: 1 },
    );

    let selectedIds = ['act-1', 'dmg-1'];
    let selectedId = 'act-1';
    const ctx = () => ({
      project,
      selectedIds,
      fallbackSelectedId: selectedId,
      lockedLayers: { action: true, damage: false, buffs: false, energy: false, state: false },
      command: (edit: (draft: Project) => void) => edit(project),
      setSelection: (ids: string[]) => { selectedIds = ids; },
      setSelectedId: (id: string) => { selectedId = id; },
    });

    // Action layer locked -> only unlocked damage shifts, clones, and deletes
    expect(runBatchShiftSelection(ctx(), 300)).toMatchObject({ status: 'applied', count: 1, cascadedCount: 0 });
    expect(project.timeline.find(r => r.id === 'act-1')!.timeMs).toBe(1000);
    expect(project.timeline.find(r => r.id === 'dmg-1')!.timeMs).toBe(1500);

    const cloned = runBatchCloneSelection(ctx());
    expect(cloned.status).toBe('applied');
    expect(cloned.clonedIds).toHaveLength(1);
    expect(selectedIds).toEqual(cloned.clonedIds);

    expect(runBatchDeleteSelection(ctx())).toMatchObject({ status: 'applied', count: 1, cascadedCount: 0 });
    expect(selectedIds).toEqual([]);
    expect(selectedId).toBe('act-1');

    // Syncing same projectId after explicit reset with linkedTeamId must preserve linkedTeamId
    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      const editor = useAxisEditorStore();
      editor.resetProjectScopedState({ projectId: 'proj-team-1', linkedTeamId: 'saved-team-1', resetCursor: true });
      editor.syncProject('proj-team-1', { resetCursor: true });
      expect(editor.linkedTeamId).toBe('saved-team-1');
      editor.syncProject('proj-other-2', { resetCursor: true });
      expect(editor.linkedTeamId).toBeUndefined();
    } finally {
      disposePinia(pinia);
    }
  });

  it('blocks cascade delete/move/rewrite when dependent records are on locked layers without pushing undo, and reports full affected counts when unlocked', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-src', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 1000, order: 0 },
      { id: 'eng-dep', actor: 'a1', kind: 'state-change', definition: 'a1-char', timeMs: 1500, order: 1, particleSource: 'act-src', sourceEventIds: ['act-src'] },
      { id: 'dmg-ref', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 2000, order: 2, sourceEventIds: ['act-src'] },
    );

    let commandCalls = 0;
    let selectedIds = ['act-src'];
    let selectedId = 'act-src';
    const lockedLayers = { action: false, damage: false, buffs: false, energy: true, state: false };
    const ctx = () => ({
      project,
      selectedIds,
      fallbackSelectedId: selectedId,
      lockedLayers,
      command: (edit: (draft: Project) => void) => {
        commandCalls++;
        edit(project);
      },
      setSelection: (ids: string[]) => { selectedIds = ids; },
      setSelectedId: (id: string) => { selectedId = id; },
    });

    // 1. Delete source action while energy layer is locked -> blocked completely, zero mutation, zero command call
    const blockedDel = runDeleteRecord(ctx(), 'act-src');
    expect(blockedDel.status).toBe('locked');
    expect(blockedDel.blockedLayers).toEqual(['energy']);
    expect(blockedDel.message).toContain('充能层');
    expect(project.timeline.map(r => r.id)).toEqual(['act-src', 'eng-dep', 'dmg-ref']);
    expect(commandCalls).toBe(0);

    // 2. Move/shift source action past locked out-of-selection dependent energy pickup -> blocked completely
    const blockedMove = runMoveRecord(ctx(), 'act-src', 1800);
    expect(blockedMove.status).toBe('locked');
    expect(blockedMove.blockedLayers).toEqual(['energy']);
    expect(project.timeline.find(r => r.id === 'act-src')!.timeMs).toBe(1000);
    expect(project.timeline.find(r => r.id === 'eng-dep')!.timeMs).toBe(1500);
    expect(commandCalls).toBe(0);

    const blockedShift = runBatchShiftSelection(ctx(), 700);
    expect(blockedShift.status).toBe('locked');
    expect(blockedShift.blockedLayers).toEqual(['energy']);
    expect(commandCalls).toBe(0);

    // 3. Safe move that does not collide with locked energy pickup -> succeeds
    const safeMove = runMoveRecord(ctx(), 'act-src', 1200);
    expect(safeMove).toMatchObject({ status: 'applied', count: 1, cascadedCount: 0 });
    expect(project.timeline.find(r => r.id === 'act-src')!.timeMs).toBe(1200);
    expect(project.timeline.find(r => r.id === 'eng-dep')!.timeMs).toBe(1500);
    expect(commandCalls).toBe(1);

    // 4. Unlock energy, lock damage (which has sourceEventIds: ['act-src'] that delete would rewrite) -> blocked!
    lockedLayers.energy = false;
    lockedLayers.damage = true;
    const blockedRewrite = runBatchDeleteSelection(ctx());
    expect(blockedRewrite.status).toBe('locked');
    expect(blockedRewrite.blockedLayers).toEqual(['damage']);
    expect(project.timeline).toHaveLength(3);
    expect(commandCalls).toBe(1);

    // 5. Unlock damage too -> shift past energy cascades to eng-dep and reports count=2 (cascaded=1)
    lockedLayers.damage = false;
    const cascadeShift = runBatchShiftSelection(ctx(), 600);
    expect(cascadeShift).toMatchObject({ status: 'applied', count: 2, cascadedCount: 1 });
    expect(project.timeline.find(r => r.id === 'act-src')!.timeMs).toBe(1800);
    expect(project.timeline.find(r => r.id === 'eng-dep')!.timeMs).toBe(1801);
    expect(commandCalls).toBe(2);

    // 6. Delete unlocked source action -> deletes both act-src and eng-dep, reports count=2, cascaded=1, rewritten=1
    const appliedDel = runBatchDeleteSelection(ctx());
    expect(appliedDel).toMatchObject({ status: 'applied', count: 2, cascadedCount: 1, rewrittenCount: 1 });
    expect(appliedDel.message).toContain('2');
    expect(project.timeline.map(r => r.id)).toEqual(['dmg-ref']);
    expect(project.timeline[0].sourceEventIds).toEqual([]);
    expect(commandCalls).toBe(3);
  });

  it('keeps canvas on-field spans and inferOnFieldActorAt identical when explicit false/null overrides ordinary actions', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-a1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 500, order: 0 },
    );
    project.combatStates = [
      { id: 'st-off', actor: 'a1', startMs: 1000, endMs: 3000, values: { onField: false } },
      { id: 'st-null', actor: 'a1', startMs: 4000, endMs: 5000, values: { onField: null } },
    ];

    const view = projectTimelineView(project, emptyResult());
    const canvasActorAt = (ms: number): string | undefined => {
      for (const [actorId, lane] of view.byActor.entries()) {
        if (lane.onFieldSpans.some(span => ms >= span.startMs && ms < span.endMs)) return actorId;
      }
      return undefined;
    };

    const samples = [
      { ms: 0, expected: 'a1' },
      { ms: 600, expected: 'a1' },
      { ms: 1500, expected: undefined },
      { ms: 3500, expected: 'a1' },
      { ms: 4500, expected: undefined },
      { ms: 5500, expected: 'a1' },
    ];
    for (const sample of samples) {
      expect(inferOnFieldActorAt(project, sample.ms)).toBe(sample.expected);
      expect(canvasActorAt(sample.ms)).toBe(sample.expected);
    }
  });
});
