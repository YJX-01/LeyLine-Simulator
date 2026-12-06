import { describe, expect, it } from 'vitest';
import type { EvaluationResult, Project } from '@leyline/schema';
import { createEmptyProject } from '../../src/web/src/domain/workbench/workbench-project';
import {
  buildRulerTicks,
  clampFps,
  fitScaleForDuration,
  formatCursorInputValue,
  formatHoverTime,
  formatTimelineTime,
  frameToMs,
  msToFrame,
  parseCursorInputValue,
  snapTimeMs,
  zoomScrollOffset,
} from '../../src/web/src/domain/workbench/timeline-scale';
import {
  addQuickAction,
  DEFAULT_SWAP_INTERVAL_MS,
  estimateActionTiming,
  formatActionVariantBadge,
  inferOnFieldActorAt,
} from '../../src/web/src/domain/workbench/timeline-actions';
import {
  cloneTimelineSelection,
  copyTimelineRecords,
  createProjectFromTeam,
  deleteTimelineRecords,
  moveTimelineRecord,
  nextCombatStateId,
  pasteTimelineRecords,
  recordLayerOf,
  selectIdsInBox,
  shiftSelectionRecords,
} from '../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../src/web/src/domain/workbench/timeline-projection';

function makeTwoActorProject(): Project {
  const project = createEmptyProject('test-axis');
  project.definitions.push(
    { id: 'a1-char', name: '角色甲', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [], effects: [] },
    { id: 'a1-wpn', name: '武器甲', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [], effects: [] },
    { id: 'a1-dmg', name: '甲伤害', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [{ id: 'n', op: 'constant', quantity: { unit: 'damage', value: 10000 } }], damage: 'n', effects: [] },
    { id: 'a2-char', name: '角色乙', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [], effects: [] },
    { id: 'a2-wpn', name: '武器乙', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [], effects: [] },
    { id: 'a2-dmg', name: '乙伤害', version: '1', source: { kind: 'user', reference: 'test', verified: false }, nodes: [{ id: 'n', op: 'constant', quantity: { unit: 'damage', value: 20000 } }], damage: 'n', effects: [] },
  );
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
    partialProject.definitions.push(...project.definitions.filter(d => d.id.startsWith('a1-')));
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
  it('merges overlapping same-source buffs, classifies confirmedBuff to buffs layer, and projects warnings/DPS', () => {
    const project = makeTwoActorProject();
    project.timeline.push(
      { id: 'act-1', actor: 'a1', kind: 'action', definition: 'a1-char', timeMs: 0, order: 0 },
      { id: 'dmg-1', actor: 'a1', kind: 'damage', definition: 'a1-dmg', timeMs: 2000, order: 1 },
      { id: 'buff-1', actor: 'a1', kind: 'state-change', definition: 'a1-char', timeMs: 1000, order: 2, confirmedBuff: { namespace: 'builtin', id: 'atk-buff' } },
    );
    expect(recordLayerOf(project.timeline[2])).toBe('buffs');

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
      combatChanges: [
        { source: 'act-1', actor: 'a1', effect: 'burst', timeMs: 0, kind: 'burst-energy', status: 'excluded', energyAfter: 20 },
      ],
    });

    const view = projectTimelineView(project, result, 0);
    const lane = view.byActor.get('a1')!;
    expect(lane.buffs).toHaveLength(1);
    expect(lane.buffs[0]).toMatchObject({ startMs: 1000, endMs: 9000, unconfirmed: true });
    // confirmedBuff must not duplicate as a state-layer event
    expect(lane.states).toHaveLength(0);
    expect(lane.actions[0].hasWarning).toBe(true);
    expect(lane.energyWarnings).toHaveLength(1);
    expect(view.warningCount).toBe(1);
    expect(view.dps).toBeCloseTo(50000, 1);
  });
});
