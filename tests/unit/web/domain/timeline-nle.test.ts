import { describe, expect, it } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { EvaluationResult, Project } from '@leyline/schema';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import { formatGhostTime } from '../../../../src/web/src/composables/timeline/canvas-snap';
import { formatRecordLabel, recordLabel } from '../../../../src/web/src/domain/shared/workbench-labels';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis/axis-editor';
import {
  actionSubRowOf,
  addQuickAction,
  buildRulerTicks,
  clampFps,
  cloneTimelineSelection,
  collectDragGroupIds,
  collectTimelineSnapTargets,
  copyTimelineRecords,
  createProjectFromTeam,
  cursorInputStep,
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
  formatSignedTimelineDelta,
  formatTimelineRange,
  formatTimelineTime,
  frameToMs,
  inferOnFieldActorAt,
  inspectShortcutEvent,
  matchesShortcutEvent,
  moveTimelineRecord,
  resolveClipVisualLayouts,
  resolveClipVisualSpans,
  msToFrame,
  nextStateOverrideId,
  normalizeShortcutCombo,
  parseCursorInputValue,
  pasteTimelineRecords,
  projectTimelineView,
  recordLayerOf,
  resolveTalentCooldownParameterId,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runDeleteRecord,
  runMoveRecord,
  selectIdsInBox,
  shiftSelectionRecords,
  snapRangeDeltaMs,
  snapTimeMs,
  stepMsForNavigation,
  TIMELINE_SHORTCUT_DEFS,
  timeToPx,
  timeUnitLabel,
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
    expect(timeUnitLabel('s')).toBe('秒');
    expect(timeUnitLabel('ms')).toBe('毫秒');
    expect(timeUnitLabel('frame')).toBe('帧');
    expect(cursorInputStep('s')).toBe('0.01');
    expect(cursorInputStep('ms')).toBe('1');
    expect(cursorInputStep('frame')).toBe('1');
    expect(stepMsForNavigation('ms', 60, false)).toBe(1);
    expect(stepMsForNavigation('frame', 60, false)).toBe(17);
    expect(stepMsForNavigation('s', 60, false)).toBe(17);
    expect(formatSignedTimelineDelta(280, 's', 60)).toBe('+0.28s');
    expect(formatSignedTimelineDelta(-280, 'ms', 60)).toBe('-280ms');
    expect(formatSignedTimelineDelta(500, 'frame', 60)).toBe('+30f');
    expect(formatTimelineRange(0, 12000, 's', 60)).toBe('0.00s 至 12.00s');
    expect(formatTimelineRange(0, 12000, 'ms', 60)).toBe('0ms 至 12000ms');
    expect(formatTimelineRange(0, 1000, 'frame', 60)).toBe('0f 至 60f');
    expect(formatCursorInputValue(1250, 's', 60)).toBe('1.25');
    expect(formatCursorInputValue(1250, 'ms', 60)).toBe('1250');
    expect(formatCursorInputValue(1000, 'frame', 144)).toBe('144');
    expect(parseCursorInputValue(1.5, 's', 60)).toBe(1500);
    expect(parseCursorInputValue(72, 'frame', 144)).toBe(500);
    expect(formatHoverTime(1000, 60)).toBe('1.00s (1000ms / 60f)');
    expect(formatGhostTime(1500, 's', 60)).toBe('1.50s');
    expect(formatGhostTime(1500, 'ms', 60)).toBe('1500ms');
    expect(formatGhostTime(1500, 'frame', 60)).toBe('90f');
    expect(buildRulerTicks(5000, 72, 's', 60).some(t => t.major && t.label === '5s')).toBe(true);
    expect(fitScaleForDuration(20000, 800)).toBeGreaterThanOrEqual(24);
    expect(zoomScrollOffset(5000, 60, 120, 100, 600)).toBe(400);
  });

  it('uses distance-first magnetic snapping, dual-edge alignment, hysteresis, smooth free movement, and Alt bypass', () => {
    const targets = [
      { timeMs: 1000, kind: 'playhead' as const, label: '播放头' },
      { timeMs: 1060, kind: 'action-edge' as const, sourceId: 'act-1', actorId: 'a1', label: '战技末尾' },
      { timeMs: 2000, kind: 'action-edge' as const, sourceId: 'act-2', actorId: 'a1', label: '爆发起点' },
    ];
    const gridTicksMs = [0, 500, 1000, 1500, 2000, 2500, 3000];
    const base = {
      unit: 's' as const,
      fps: 60,
      scalePxPerSec: 72,
      targets,
      gridTicksMs,
      activeActorId: 'a1',
    };

    // Distance-first: cursor near action edge (1055ms) snaps to 1060ms instead of being hijacked by playhead at 1000ms
    expect(snapTimeMs(1055, base)).toMatchObject({ timeMs: 1060, snappedTo: 'action-edge', label: '战技末尾' });
    // Cursor near playhead (1005ms) snaps to playhead
    expect(snapTimeMs(1005, base)).toMatchObject({ timeMs: 1000, snappedTo: 'playhead', label: '播放头' });
    // Near a visible ruler grid tick (2515ms -> 2500ms) magnetically snaps to grid
    expect(snapTimeMs(2515, base)).toMatchObject({ timeMs: 2500, snappedTo: 'grid', label: '刻度' });
    // Between ticks and far from targets: moves smoothly at 10ms (0.01s) without coarse 100ms/250ms staircase quantization
    expect(snapTimeMs(2740, base)).toMatchObject({ timeMs: 2740, snappedTo: 'exact', guides: [] });
    // Frame mode rounds free movement to nearest exact frame
    expect(snapTimeMs(3010, { ...base, unit: 'frame', gridTicksMs: [] })).toMatchObject({ timeMs: 3017, snappedTo: 'exact' });
    // Alt bypass releases to exact 1ms
    expect(snapTimeMs(1055, { ...base, bypass: true })).toEqual({ timeMs: 1055, snappedTo: 'exact', guides: [] });

    // Hysteresis holds the snap lock slightly past capture radius to prevent edge jitter
    const atEdgeMs = 1195; // 135ms from 1060ms (~9.7px at 72px/s: beyond 9px capture, within 11.5px sticky release)
    expect(snapTimeMs(atEdgeMs, base).snappedTo).toBe('exact');
    expect(snapTimeMs(atEdgeMs, { ...base, previousSnapMs: 1060 })).toMatchObject({ timeMs: 1060, snappedTo: 'action-edge' });

    // Dual-edge range snap: dragging a 500ms clip [0, 500] so its trailing edge nears 2000ms snaps tail-to-head
    const tailSnap = snapRangeDeltaMs({
      ...base,
      baseStartMs: 0,
      baseEndMs: 500,
      rawDeltaMs: 1490, // raw range [1490, 1990] -> end 1990 nears 2000ms
    });
    expect(tailSnap).toMatchObject({
      deltaMs: 1500,
      startMs: 1500,
      endMs: 2000,
      snappedTo: 'action-edge',
      snappedAnchor: 'end',
      guideMs: 2000,
    });

    // Double-snap: fitting a 940ms clip exactly into [1060, 2000] lights up both leading and trailing guides
    const fitSnap = snapRangeDeltaMs({
      ...base,
      baseStartMs: 0,
      baseEndMs: 940,
      rawDeltaMs: 1056,
    });
    expect(fitSnap.startMs).toBe(1060);
    expect(fitSnap.endMs).toBe(2000);
    expect(fitSnap.guides.map(g => g.timeMs).sort((a, b) => a - b)).toEqual([1060, 2000]);
  });

  it('collects snap targets only from visible layers, excludes moving group descendants, and prevents playhead self-snap', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 1000, order: 0, durationOverrideMs: 500 },
      { id: 'dmg-child', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 1200, order: 1, derivedFrom: { actionRecordId: 'act-1', slotKey: 'hit', ordinal: 0 } },
      { id: 'dmg-free', actor: 'a2', kind: 'damage', definition: 'a2-dmg', timeMs: 2400, order: 2 },
      { id: 'eng-1', actor: 'a2', kind: 'state-change', definition: 'a2-char', timeMs: 3100, order: 3, particleSource: 'act-1' },
    );
    project.stateOverrides = [
      { id: 'st-1', actor: 'a2', stateKey: 'resolve', startMs: 4000, endMs: 5500, value: { kind: 'quantity', unit: 'scalar', value: 60 } },
    ];
    project.enemySegments = [
      {
        id: 'seg-1',
        startMs: 6000,
        endMs: 8000,
        resistances: {
          physical: 0.1,
          anemo: 0.1,
          geo: 0.1,
          electro: 0.1,
          hydro: 0.1,
          pyro: 0.1,
          cryo: 0.1,
          dendro: 0.1,
        },
      },
    ];
    const view = projectTimelineView(project, emptyResult());
    const { excludeIds, previewIds } = collectDragGroupIds(project, ['act-1']);
    expect(excludeIds.has('act-1')).toBe(true);
    expect(excludeIds.has('dmg-child')).toBe(true);
    expect(previewIds.has('act-1')).toBe(true);
    expect(previewIds.has('dmg-child')).toBe(true);

    // Dragging act-1 with action+damage visible (energy/state/monster hidden): excludes act-1 and its derived dmg-child, includes dmg-free
    const visibleDefault = { action: true, damage: true, buffs: true, energy: false, auras: false, monster: false, state: false };
    const dragTargets = collectTimelineSnapTargets({
      projection: view,
      visibleLayers: visibleDefault,
      cursorMs: 1800,
      markers: [{ id: 'm1', timeMs: 2800, label: '标记 1' }],
      excludeIds,
    });
    expect(dragTargets.some(t => t.sourceId === 'act-1' || t.sourceId === 'dmg-child')).toBe(false);
    expect(dragTargets.some(t => t.kind === 'damage' && t.timeMs === 2400)).toBe(true);
    expect(dragTargets.some(t => t.kind === 'playhead' && t.timeMs === 1800)).toBe(true);
    expect(dragTargets.some(t => t.kind === 'marker' && t.timeMs === 2800)).toBe(true);
    // Hidden layers do not produce phantom snap targets
    expect(dragTargets.some(t => t.kind === 'energy' || t.kind === 'state-edge' || t.kind === 'enemy-edge')).toBe(false);

    // Playhead scrub omits cursorMs so playhead never self-snaps, and enabling layers exposes their anchors
    const scrubTargets = collectTimelineSnapTargets({
      projection: view,
      visibleLayers: { action: true, damage: true, buffs: true, energy: true, auras: true, monster: true, state: true },
      cursorMs: undefined,
    });
    expect(scrubTargets.some(t => t.kind === 'playhead')).toBe(false);
    expect(scrubTargets.some(t => t.kind === 'energy' && t.timeMs === 3100)).toBe(true);
    expect(scrubTargets.some(t => t.kind === 'state-edge' && t.timeMs === 4000)).toBe(true);
    expect(scrubTargets.some(t => t.kind === 'enemy-edge' && t.timeMs === 6000)).toBe(true);
    // Toggle-snap shortcut has been removed because magnetic snap is always enabled
    expect(TIMELINE_SHORTCUT_DEFS.some(def => (def.id as string) === 'toggleSnap')).toBe(false);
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
    expect(bindings.fitScale).toBe('L');
    expect(bindings.toggleInspectorCollapse).toBe('F');
    for (const def of TIMELINE_SHORTCUT_DEFS) {
      expect(normalizeShortcutCombo(def.defaultKey)).toBe(def.defaultKey);
      expect(formatShortcutKeycap(def.defaultKey).length).toBeGreaterThan(0);
    }
    expect(normalizeShortcutCombo('ctrl+shift+e')).toBe('Ctrl+Shift+E');
    expect(normalizeShortcutCombo('space')).toBe('Space');
    expect(normalizeShortcutCombo('Ctrl+Space')).toBe('Ctrl+Space');
    expect(formatShortcutKeycap('Space')).toBe('Space');
    expect(formatShortcutKeycap('Delete')).toBe('Del');
    expect(formatShortcutKeycap('ArrowLeft')).toBe('←');

    const spacePress = { key: ' ', code: 'Space', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(matchesShortcutEvent(spacePress, bindings.playPause)).toBe(true);
    expect(inspectShortcutEvent(spacePress, bindings).matches.map(item => item.id)).toEqual(['playPause']);

    const imeSpacePress = { key: 'Process', code: 'Space', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(matchesShortcutEvent(imeSpacePress, bindings.playPause)).toBe(true);
    const imeArrowRight = { key: 'Process', code: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(matchesShortcutEvent(imeArrowRight, bindings.stepForward)).toBe(true);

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
    expect(formatActionVariantBadge('special-skill')).toBe('特E');
    expect(formatActionVariantBadge('special-burst')).toBe('特Q');

    // Measured frame timing from actionStates overrides default estimate
    project.actionStates = [{
      actorId: 'a1',
      initial: {},
      startMs: 0,
      actions: {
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

    // Deterministic state override ID & team project clone helpers
    expect(nextStateOverrideId(project)).toBe('state-ovr-1');
    project.stateOverrides = [{ id: 'state-ovr-1', actor: 'a1', stateKey: 'resolve', startMs: 0, endMs: 1000, value: { kind: 'quantity', unit: 'scalar', value: 60 } }];
    expect(nextStateOverrideId(project)).toBe('state-ovr-2');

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
    expect(lane.buffs[0]).toMatchObject({ startMs: 1000, endMs: 9000, ownerId: 'a2', recipientId: 'a1', meta: { unconfirmed: true } });
    // confirmedBuff must not duplicate as a state-layer event
    expect(lane.states).toHaveLength(0);
    expect(lane.actions[0].hasWarning).toBe(true);
    expect(view.warningCount).toBe(1);
    expect(view.dps).toBeCloseTo(50000, 1);
    expect(formatRecordLabel(project, project.timeline[0], 0)).toBe(recordLabel(project, 'act-1'));
  });

  it('unifies on-field spans with createFieldPresenceReader across explicit switches', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'sw-1', actor: 'a2', kind: 'state-change', definition: 'a2-char', timeMs: 1000, order: 0, fieldSwitch: { crit: null, reaction: null } },
      { id: 'sw-2', actor: 'a1', kind: 'state-change', definition: 'a1-char', timeMs: 3000, order: 1, fieldSwitch: { crit: null, reaction: null } },
    );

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
      selectedIds: selectedIds.length ? selectedIds : selectedId ? [selectedId] : [],
      lockedLayers: { action: true, damage: false, buffs: false, energy: false, state: false },
      command: (edit: (draft: Project) => void) => edit(project),
      applySelection: (ids: string[], activeId?: string) => { selectedIds = ids; selectedId = activeId ?? ids[0] ?? ''; },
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
      selectedIds: selectedIds.length ? selectedIds : selectedId ? [selectedId] : [],
      lockedLayers,
      command: (edit: (draft: Project) => void) => {
        commandCalls++;
        edit(project);
      },
      applySelection: (ids: string[], activeId?: string) => { selectedIds = ids; selectedId = activeId ?? ids[0] ?? ''; },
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

  it('projects derived mechanism state segments and clips them cleanly around manual stateOverrides', () => {
    const project = makeTwoActorProject();
    project.stateOverrides = [
      {
        id: 'ovr-mirror',
        actor: 'a1',
        stateKey: 'alhaitham.chiselLightMirrorCount',
        startMs: 3000,
        endMs: 6000,
        value: { kind: 'quantity', unit: 'count', value: 1 },
      },
      {
        id: 'ovr-resolve',
        actor: 'a2',
        stateKey: 'resolve',
        startMs: 2000,
        value: { kind: 'quantity', unit: 'scalar', value: 60 },
      },
    ];
    const result = emptyResult({
      actionStateRuns: [
        {
          actorId: 'a1',
          status: 'complete',
          diagnostics: [],
          requiredInputs: [],
          variables: [
            { key: 'alhaitham.chiselLightMirrorCount', label: '琢光镜', kind: 'value', type: { kind: 'quantity', unit: 'count' }, capacity: 3 },
            { key: 'alhaitham.chiselLightMirror', label: '草元素附魔', kind: 'value', type: { kind: 'boolean' }, capacity: null },
          ],
          segments: [
            { stateKey: 'alhaitham.chiselLightMirrorCount', startMs: 1000, endMs: 9000, value: { kind: 'quantity', unit: 'count', value: 3 }, source: 'derived' },
            { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 9000, value: { kind: 'boolean', value: true }, source: 'derived' },
          ],
        },
      ],
    });

    const view = projectTimelineView(project, result);
    const a1Lane = view.byActor.get('a1')!;
    expect(a1Lane.stateRowCount).toBe(2);
    const mirrorItems = a1Lane.states.filter(item => item.variable.key === 'alhaitham.chiselLightMirrorCount');
    expect(mirrorItems.map(item => [item.kind, item.startMs, item.endMs, item.valueText])).toEqual([
      ['derived', 1000, 3000, '3/3'],
      ['override', 3000, 6000, '1/3'],
      ['derived', 6000, 9000, '3/3'],
    ]);
    const infusionItems = a1Lane.states.filter(item => item.variable.key === 'alhaitham.chiselLightMirror');
    expect(infusionItems).toHaveLength(1);
    expect(infusionItems[0]).toMatchObject({ row: 1, label: '草元素附魔', startMs: 1000, endMs: 9000 });

    const a2Lane = view.byActor.get('a2')!;
    expect(a2Lane.states).toHaveLength(1);
    expect(a2Lane.states[0]).toMatchObject({
      kind: 'override',
      openEnded: true,
      variable: { key: 'resolve' },
      label: '愿力 60',
      startMs: 2000,
    });
  });

  it('preserves exact zero-gap pixel alignment while clamping zoomed-out clips without overlap and marking flush seams', () => {
    const layouts = resolveClipVisualLayouts(
      [
        { id: 'a1', row: 0, startPx: 14, endPx: 22 },
        { id: 'a2', row: 0, startPx: 22, endPx: 30 },
        { id: 'a3', row: 0, startPx: 30, endPx: 34 },
        { id: 'b1', row: 1, startPx: 14, endPx: 20 },
      ],
      { minUnconstrainedPx: 28, minCrowdedPx: 1 },
    );
    expect(layouts.get('a1')).toEqual({ spanPx: 8, flushStart: false, flushEnd: true });
    expect(layouts.get('a2')).toEqual({ spanPx: 8, flushStart: true, flushEnd: true });
    expect(layouts.get('a3')).toEqual({ spanPx: 28, flushStart: true, flushEnd: false });
    expect(layouts.get('b1')).toEqual({ spanPx: 28, flushStart: false, flushEnd: false });
    expect(14 + layouts.get('a1')!.spanPx).toBe(22);
    expect(22 + layouts.get('a2')!.spanPx).toBe(30);

    const spans = resolveClipVisualSpans(
      [
        { id: 'a1', row: 0, startPx: 14, endPx: 22 },
        { id: 'a2', row: 0, startPx: 22, endPx: 30 },
      ],
      { minUnconstrainedPx: 28 },
    );
    expect(spans.get('a1')).toBe(8);
    expect(spans.get('a2')).toBe(28);
  });

  it('classifies actions into 3 sub-rows (other / E / Q), computes cooldownReadyMs with cooldownStartOffsetMs, and exposes cooldown-ready snap targets', () => {
    expect(actionSubRowOf('normal')).toBe(0);
    expect(actionSubRowOf('charged')).toBe(0);
    expect(actionSubRowOf('plunge')).toBe(0);
    expect(actionSubRowOf('swap')).toBe(0);
    expect(actionSubRowOf('dash')).toBe(0);
    expect(actionSubRowOf('jump')).toBe(0);
    expect(actionSubRowOf('other')).toBe(0);
    expect(actionSubRowOf('skill')).toBe(1);
    expect(actionSubRowOf('burst')).toBe(2);

    const project = makeTwoActorProject();
    project.candidate.actors[0].build = {
      character: {
        id: 'test-char',
        namespace: 'official',
        identity: { id: 'test-char', name: '测试角色', element: 'cryo', weaponType: 'sword', rarity: 5 },
        passives: [],
        constellations: [],
        metadata: { buffs: [], talents: [], passives: [], constellations: [] },
        calculation: { ruleIds: [], buffs: [], bundle: { attributes: [], effects: [], modifiers: [] } },
        talents: [
          {
            id: 't-normal',
            name: '普攻',
            category: 'normal',
            parameters: [],
            hits: [],
            calculation: { ruleIds: [], buffs: [] },
          },
          {
            id: 't-skill',
            name: '元素战技',
            category: 'skill',
            cooldownParameter: 'cd',
            parameters: [{ id: 'cd', label: '冷却时间', values: [6] }],
            hits: [],
            calculation: { ruleIds: [], buffs: [] },
          },
          {
            id: 't-burst',
            name: '元素爆发',
            category: 'burst',
            cooldownParameter: 'cd',
            parameters: [{ id: 'cd', label: '冷却时间', values: [15] }],
            hits: [],
            calculation: { ruleIds: [], buffs: [] },
          },
        ],
      },
      level: 90,
      ascension: 6,
      constellation: 0,
      sets: [],
      artifacts: [],
      talents: { normal: 1, skill: 1, burst: 1 },
    } as unknown as Project['candidate']['actors'][number]['build'];
    project.actionStates = [
      {
        actorId: 'a1',
        actions: {
          kind: 'character-actions',
          identity: { id: 'test-char-actions', name: '测试角色动作' },
          character: { id: 'test-char', name: '测试角色' },
          sources: [],
          actions: [
            {
              id: 'test.skill',
              skillId: 't-skill',
              kind: 'skill',
              variant: 'tap',
              activation: {},
              durationMs: 600,
              cancelAfterMs: 400,
              behavior: { cooldownStartOffsetMs: 280 },
              hits: [],
              sources: [],
            },
            {
              id: 'test.burst',
              skillId: 't-burst',
              kind: 'burst',
              variant: 'burst',
              activation: {},
              durationMs: 1200,
              cancelAfterMs: 1000,
              behavior: { cooldownStartOffsetMs: 0 },
              hits: [],
              sources: [],
            },
          ],
          calculation: {
            bundle: { id: 'b', entries: [], stateMachines: [] },
            stateMachine: { id: 'sm', name: 'sm' },
          },
          gaps: [],
        },
      },
    ] as unknown as Project['actionStates'];

    project.timeline.push(
      { id: 'act-normal', actor: 'a1', kind: 'action', actionKind: 'normal', actionVariant: 'a1', skillId: 't-normal', timeMs: 0, order: 0 },
      { id: 'act-skill', actor: 'a1', kind: 'action', actionId: 'test.skill', actionKind: 'skill', actionVariant: 'tap', skillId: 't-skill', timeMs: 1000, order: 1 },
      { id: 'act-burst', actor: 'a1', kind: 'action', actionId: 'test.burst', actionKind: 'burst', actionVariant: 'burst', skillId: 't-burst', timeMs: 2000, order: 2 },
    );

    const view = projectTimelineView(project, emptyResult());
    const actions = view.byActor.get('a1')!.actions;
    const normalClip = actions.find(item => item.id === 'act-normal')!;
    const skillClip = actions.find(item => item.id === 'act-skill')!;
    const burstClip = actions.find(item => item.id === 'act-burst')!;

    expect(normalClip).toMatchObject({ row: 0, cooldownMs: 0, cooldownStartOffsetMs: 0 });

    expect(skillClip).toMatchObject({
      row: 1,
      cooldownMs: 6000,
      cooldownStartOffsetMs: 280,
    });
    expect(skillClip.timeMs + skillClip.cooldownStartOffsetMs + skillClip.cooldownMs).toBe(7280);
    expect(burstClip).toMatchObject({
      row: 2,
      cooldownMs: 15000,
      cooldownStartOffsetMs: 0,
    });
    expect(burstClip.timeMs + burstClip.cooldownStartOffsetMs + burstClip.cooldownMs).toBe(17000);

    const visibleLayers = { action: true, damage: false, buffs: false, energy: false, auras: false, monster: false, state: false };
    const targets = collectTimelineSnapTargets({
      projection: view,
      visibleLayers,
      includeOrigin: false,
    });
    expect(targets).toContainEqual({
      timeMs: 7280,
      kind: 'cooldown-ready',
      sourceId: 'act-skill',
      actorId: 'a1',
      label: 'E冷却就绪',
    });
    expect(targets).toContainEqual({
      timeMs: 17000,
      kind: 'cooldown-ready',
      sourceId: 'act-burst',
      actorId: 'a1',
      label: 'Q冷却就绪',
    });

    // Self-exclusion prevents dragging an E clip from snapping to its own cooldown ready mark
    const excludedTargets = collectTimelineSnapTargets({
      projection: view,
      visibleLayers,
      includeOrigin: false,
      excludeIds: new Set(['act-skill']),
    });
    expect(excludedTargets.some(item => item.sourceId === 'act-skill' && item.kind === 'cooldown-ready')).toBe(false);
    expect(excludedTargets.some(item => item.sourceId === 'act-burst' && item.kind === 'cooldown-ready')).toBe(true);
  });

  it('resolves talent cooldown parameters from details when cooldownParameter is absent or variant-specific (Odette / tap-hold / multi-charge / special skill)', () => {
    // Odette skill: 技能冷却时间 (param12) & 破晓终奏冷却时间 (param13)
    const odetteSkill = {
      details: [
        { label: '破晓终奏冷却时间', template: '{param13:F1}秒' },
        { label: '技能冷却时间', template: '{param12:F1}秒' },
      ],
    };
    expect(resolveTalentCooldownParameterId(odetteSkill, 'tap', 'odette.skill')).toBe('param12');
    expect(resolveTalentCooldownParameterId(odetteSkill, 'special-skill', 'odette.skill.special')).toBe('param13');

    // Kazuha / Zhongli / Nahida tap vs hold
    const tapHoldSkill = {
      details: [
        { label: '点按冷却时间', template: '{param2:F1}秒' },
        { label: '长按冷却时间', template: '{param4:F1}秒' },
      ],
    };
    expect(resolveTalentCooldownParameterId(tapHoldSkill, 'tap', 'kazuha.skill')).toBe('param2');
    expect(resolveTalentCooldownParameterId(tapHoldSkill, 'hold', 'kazuha.skill.hold')).toBe('param4');

    // Bennett multi-value slash template
    const bennettSkill = {
      details: [{ label: '冷却时间', template: '{param7:F1}/{param8:F1}/{param9:F1}秒' }],
    };
    expect(resolveTalentCooldownParameterId(bennettSkill, 'tap', 'bennett.skill')).toBe('param7');
    expect(resolveTalentCooldownParameterId(bennettSkill, 'hold-1', 'bennett.skill.hold-1')).toBe('param8');
    expect(resolveTalentCooldownParameterId(bennettSkill, 'hold', 'bennett.skill.hold')).toBe('param9');

    // Emilie ignores Arkhe ICD (冷却间隔) and picks 技能冷却时间
    const emilieSkill = {
      details: [
        { label: '灵息之刺冷却间隔', template: '{param6:F1}秒' },
        { label: '技能冷却时间', template: '{param7:F1}秒' },
      ],
    };
    expect(resolveTalentCooldownParameterId(emilieSkill, 'tap', 'emilie.skill')).toBe('param7');
  });
});
