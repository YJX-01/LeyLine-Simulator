import { computed, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DamageCalculatorDocument } from '@leyline/schema';
import {
  buildActorLaneContextMenu,
  buildBuffContextMenu,
  buildGlobalBuffLaneContextMenu,
  buildRecordContextMenu,
  buildRulerContextMenu,
  buildStateContextMenu,
  handleTimeRangeContextAction,
} from '../../../../src/web/src/composables/timeline-context-menu-builders';
import {
  computeBuffResizeRange,
  computeStateMoveRange,
  computeStateResizeRange,
  fallbackStateOverrideValue,
  findProjectedBuffBarByRecordId,
  resolveActionResizeBounds,
  resolveBuffRecipientId,
  resolveBuffSelectionActorId,
  resolveNextActorStance,
  resolveRangeSelectionIds,
  resolveRecordDisplayName,
} from '../../../../src/web/src/composables/timeline-editor-rules';
import {
  createTimelineKeydownHandler,
  isSpaceYieldedToTarget,
} from '../../../../src/web/src/composables/timeline-keyboard-shortcuts';
import type { TimelineKeyboardShortcutsContext } from '../../../../src/web/src/composables/timeline-editor-types';
import { defaultTimelineShortcutSettings, type ProjectedBuffBar, type ProjectedStateItem, type TimelineProjection } from '../../../../src/web/src/domain/timeline';

afterEach(() => {
  vi.unstubAllGlobals();
});

function createFakeTarget(opts: { closestSelectors?: string[]; focusVisible?: boolean } = {}) {
  const matched = new Set(opts.closestSelectors ?? []);
  const el = {
    closest: (selector: string) => {
      const tokens = selector.split(',').map(s => s.trim());
      for (const token of tokens) {
        if (matched.has(token)) return el;
      }
      return null;
    },
    matches: (selector: string) => (selector === ':focus-visible' ? Boolean(opts.focusVisible) : false),
  };
  return el as unknown as HTMLElement;
}

function createKeydownEvent(overrides: Partial<KeyboardEvent> & { key: string; target?: HTMLElement | null }) {
  return {
    code: overrides.code ?? '',
    key: overrides.key,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    repeat: overrides.repeat ?? false,
    target: overrides.target ?? null,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> };
}

function createShortcutHarness() {
  vi.stubGlobal('document', { querySelector: () => null });
  const error = ref('');
  const statusHint = computed({ get: () => '', set: () => undefined });
  const statusWrites: string[] = [];
  const statusHintRef = computed({
    get: () => statusWrites.at(-1) ?? '',
    set: (val: string) => { statusWrites.push(val); },
  });

  const axis = {
    selectedId: 'rec-1',
    actorId: 'a1',
    project: {
      candidate: { actors: [{ id: 'a1' }, { id: 'a2' }] },
      timeline: [],
    },
    projectionResult: undefined,
    undo: vi.fn(),
    redo: vi.fn(),
  };
  const editor = {
    settingsOpen: false,
    settingsTab: 'general',
    selectedIds: ['rec-1'] as string[],
    selectedBuffBarId: '',
    selectedStateItemId: '',
    timeRange: { startMs: 1000, endMs: 3000 } as { startMs: number; endMs: number } | null,
    inspectorOpen: true,
    clipboard: null as unknown,
    orientation: 'horizontal' as const,
    timeUnit: 's' as const,
    fps: 60,
    cursorMs: 1000,
    scale: 120,
    focusLayer: 'action' as const,
    showPermanentBuffs: true,
    clearTimeRange: vi.fn(() => { editor.timeRange = null; }),
    setCursor: vi.fn((ms: number) => { editor.cursorMs = ms; }),
    setScale: vi.fn((scale: number) => { editor.scale = scale; }),
    openSettings: vi.fn(),
    toggleDockCollapsed: vi.fn(),
    toggleShowPermanentBuffs: vi.fn(() => { editor.showPermanentBuffs = !editor.showPermanentBuffs; }),
    addOrJumpMarker: vi.fn(),
    cycleFocusLayer: vi.fn(() => 'buffs'),
    toggleLayerChip: vi.fn(),
  };
  const preferences = {
    timelineShortcuts: defaultTimelineShortcutSettings(),
  };
  const projection = computed(() => ({ activeSpanMs: 12000 } as TimelineProjection));
  const damageChoices = computed(() => ({ quick: [] }));
  const buffChoices = computed(() => ({ all: [], quick: [] }));
  const togglePlay = vi.fn();
  const pause = vi.fn();
  const fitScale = vi.fn();
  const clearContextMenu = vi.fn();
  const handleClearSelection = vi.fn(() => {
    editor.selectedIds = [];
    axis.selectedId = '';
  });
  const deleteSelection = vi.fn(() => true);
  const copySelection = vi.fn(() => true);
  const cutSelection = vi.fn(() => true);
  const pasteClipboard = vi.fn();
  const cloneSelection = vi.fn();
  const handleQuickAction = vi.fn();

  const ctx: TimelineKeyboardShortcutsContext = {
    session: {
      axis: axis as unknown as TimelineKeyboardShortcutsContext['session']['axis'],
      editor: editor as unknown as TimelineKeyboardShortcutsContext['session']['editor'],
      preferences: preferences as unknown as TimelineKeyboardShortcutsContext['session']['preferences'],
      feedback: { error, statusHint: statusHintRef },
    },
    choices: { projection, damageChoices, buffChoices },
    transport: { pause, togglePlay, fitScale },
    actions: {
      records: {
        selectActorSmart: vi.fn(),
        handleQuickAction,
        handleMoveRecord: vi.fn(),
        isRecordLocked: () => false,
        handleClearSelection,
      },
      inserts: {
        recordDamageChoice: vi.fn(),
        recordBuffChoice: vi.fn(),
        quickStateChoice: vi.fn(),
        selectBuffBar: vi.fn(),
      },
      clipboard: {
        deleteSelection,
        cutSelection,
        copySelection,
        pasteClipboard,
        cloneSelection,
      },
    },
    clearContextMenu,
  };

  void statusHint;
  return {
    ctx,
    axis,
    editor,
    statusWrites,
    togglePlay,
    pause,
    clearContextMenu,
    handleClearSelection,
    copySelection,
    cutSelection,
    deleteSelection,
    handleQuickAction,
    handler: createTimelineKeydownHandler(ctx),
  };
}

describe('timeline-keyboard-shortcuts', () => {
  it('blocks shortcuts when focus is inside inputs, dialogs, menus, or open settings', () => {
    const h = createShortcutHarness();
    const inputTarget = createFakeTarget({ closestSelectors: ['input'] });
    const dialogTarget = createFakeTarget({ closestSelectors: ['dialog'] });
    const menuTarget = createFakeTarget({ closestSelectors: ['[role="menu"]'] });

    h.handler(createKeydownEvent({ key: ' ', code: 'Space', target: inputTarget }));
    h.handler(createKeydownEvent({ key: ' ', code: 'Space', target: dialogTarget }));
    h.handler(createKeydownEvent({ key: ' ', code: 'Space', target: menuTarget }));
    h.editor.settingsOpen = true;
    h.handler(createKeydownEvent({ key: ' ', code: 'Space' }));

    expect(h.togglePlay).not.toHaveBeenCalled();
  });

  it('yields Space only to keyboard-focused (:focus-visible) button or summary controls', () => {
    const focusedBtn = createFakeTarget({ closestSelectors: ['button'], focusVisible: true });
    const pointerBtn = createFakeTarget({ closestSelectors: ['button'], focusVisible: false });
    const focusedSummary = createFakeTarget({ closestSelectors: ['summary'], focusVisible: true });

    expect(isSpaceYieldedToTarget(focusedBtn)).toBe(true);
    expect(isSpaceYieldedToTarget(pointerBtn)).toBe(false);
    expect(isSpaceYieldedToTarget(focusedSummary)).toBe(true);
    expect(isSpaceYieldedToTarget(null)).toBe(false);

    const h = createShortcutHarness();
    h.handler(createKeydownEvent({ key: ' ', code: 'Space', target: focusedBtn }));
    expect(h.togglePlay).not.toHaveBeenCalled();

    h.handler(createKeydownEvent({ key: ' ', code: 'Space', target: pointerBtn }));
    expect(h.togglePlay).toHaveBeenCalledTimes(1);
  });

  it('runs Escape cleanup in order: clears menu and selection first, then time range on second press', () => {
    const h = createShortcutHarness();

    h.handler(createKeydownEvent({ key: 'Escape' }));
    expect(h.clearContextMenu).toHaveBeenCalledTimes(1);
    expect(h.handleClearSelection).toHaveBeenCalledTimes(1);
    expect(h.editor.clearTimeRange).not.toHaveBeenCalled();
    expect(h.editor.inspectorOpen).toBe(false);
    expect(h.statusWrites.at(-1)).toBe('');

    h.handler(createKeydownEvent({ key: 'Escape' }));
    expect(h.clearContextMenu).toHaveBeenCalledTimes(2);
    expect(h.editor.clearTimeRange).toHaveBeenCalledTimes(1);
  });

  it('handles undo, copy, and delete shortcuts with repeat guards', () => {
    const h = createShortcutHarness();

    const undoEv = createKeydownEvent({ key: 'z', ctrlKey: true });
    h.handler(undoEv);
    expect(h.axis.undo).toHaveBeenCalledTimes(1);

    const copyRepeat = createKeydownEvent({ key: 'c', ctrlKey: true, repeat: true });
    h.handler(copyRepeat);
    expect(copyRepeat.preventDefault).toHaveBeenCalled();
    expect(h.copySelection).not.toHaveBeenCalled();

    const copyEv = createKeydownEvent({ key: 'c', ctrlKey: true });
    h.handler(copyEv);
    expect(h.copySelection).toHaveBeenCalledTimes(1);

    h.handler(createKeydownEvent({ key: 'Delete' }));
    expect(h.deleteSelection).toHaveBeenCalledTimes(1);
  });
});

describe('timeline-context-menu-builders', () => {
  it('builds record menu options and dispatches edit, analysis, and delete callbacks', () => {
    const onEditDamage = vi.fn();
    const onOpenAnalysis = vi.fn();
    const onDelete = vi.fn();
    const onUngroup = vi.fn();

    const menu = buildRecordContextMenu({
      x: 10,
      y: 20,
      locked: false,
      hasDerivedFrom: true,
      hasParentRecord: true,
      hasDamage: true,
      inObjective: false,
      selectedDamageIds: ['d1', 'd2'],
      hasOpenAnalysis: true,
      onCopy: vi.fn(),
      onClone: vi.fn(),
      onAlign: vi.fn(),
      onJumpParent: vi.fn(),
      onUngroup,
      onEditDamage,
      onOpenAnalysis,
      onDelete,
    });

    expect(menu.options.map(o => o.id)).toContain('jump-parent');
    expect(menu.options.find(o => o.id === 'toggle-target')?.label).toBe('计入目标伤害');
    expect(menu.options.find(o => o.id === 'open-analysis')?.label).toBe('所选 2 段转到伤害分析');

    menu.onSelect('crit-critical');
    expect(onEditDamage).toHaveBeenCalledWith({ field: 'crit', value: 'critical' });
    menu.onSelect('toggle-target');
    expect(onEditDamage).toHaveBeenCalledWith({ field: 'target', value: true });
    menu.onSelect('open-optimizer');
    expect(onOpenAnalysis).toHaveBeenCalledWith('optimizer', ['d1', 'd2']);
    menu.onSelect('ungroup');
    expect(onUngroup).toHaveBeenCalledTimes(1);
    menu.onSelect('delete');
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('handles buff split, state lock guard, lane menus, and time-range context actions', () => {
    const onSplit = vi.fn();
    const buffMenu = buildBuffContextMenu({
      x: 0,
      y: 0,
      bar: {
        id: 'b1',
        recordId: 'r1',
        parentId: 'p1',
        isConfirmedRecord: true,
        disabled: false,
        instanceIds: ['i1'],
      } as ProjectedBuffBar,
      locked: false,
      splitTargets: [{ id: 'a2', name: '香菱' }],
      onToggleDisable: vi.fn(),
      onJumpTrigger: vi.fn(),
      onUngroup: vi.fn(),
      onSplit,
      onAlign: vi.fn(),
      onDelete: vi.fn(),
    });
    buffMenu.onSelect('split:a2');
    expect(onSplit).toHaveBeenCalledWith('a2');

    const onAlign = vi.fn();
    const lockedState = buildStateContextMenu({
      x: 0,
      y: 0,
      item: { stateLabel: '护盾', overrideId: 'ov1' } as ProjectedStateItem,
      locked: true,
      onAlign,
      onDeleteOverride: vi.fn(),
    });
    lockedState.onSelect('align');
    expect(onAlign).not.toHaveBeenCalled();

    const selectDamages = vi.fn();
    const openAnalysis = vi.fn();
    const clearTimeRange = vi.fn();
    const rangeHandlers = { selectDamages, openAnalysis, clearTimeRange };
    expect(handleTimeRangeContextAction('range-select-damages', { startMs: 0, endMs: 2000 }, ['d1'], rangeHandlers)).toBe(true);
    expect(selectDamages).toHaveBeenCalledWith(['d1']);
    expect(handleTimeRangeContextAction('range-analysis', { startMs: 0, endMs: 2000 }, ['d1'], rangeHandlers)).toBe(true);
    expect(openAnalysis).toHaveBeenCalledWith('analysis', { scope: 'time-range', recordIds: ['d1'], timeRange: { startMs: 0, endMs: 2000 } });
    expect(handleTimeRangeContextAction('range-clear', { startMs: 0, endMs: 2000 }, ['d1'], rangeHandlers)).toBe(true);
    expect(clearTimeRange).toHaveBeenCalledTimes(1);

    const onAddGlobalOption = vi.fn();
    const globalMenu = buildGlobalBuffLaneContextMenu({
      x: 0,
      y: 0,
      locked: false,
      canPaste: true,
      globalOptions: [{ label: '双火共鸣' } as never],
      activeRange: { startMs: 0, endMs: 1000 },
      rangeDamageIds: ['d1'],
      timeRangeHandlers: rangeHandlers,
      onSeek: vi.fn(),
      onAddGlobalOption,
      onOpenGlobalPicker: vi.fn(),
      onPaste: vi.fn(),
      onAddMarker: vi.fn(),
      onToggleLock: vi.fn(),
    });
    globalMenu.onSelect('add-global:0');
    expect(onAddGlobalOption).toHaveBeenCalledTimes(1);

    const onQuickAction = vi.fn();
    const actorMenu = buildActorLaneContextMenu({
      x: 0,
      y: 0,
      actorId: 'a1',
      layer: 'state',
      editableLayer: 'state',
      locked: false,
      canPaste: false,
      activeRange: null,
      rangeDamageIds: [],
      timeRangeHandlers: rangeHandlers,
      onSeek: vi.fn(),
      onOpenBuffPicker: vi.fn(),
      onOpenStatePicker: vi.fn(),
      onQuickAction,
      onPaste: vi.fn(),
      onAddMarker: vi.fn(),
      onToggleLock: vi.fn(),
    });
    expect(actorMenu.options.some(o => o.id === 'open-state-picker')).toBe(true);
    actorMenu.onSelect('add-burst');
    expect(onQuickAction).toHaveBeenCalledWith('burst');

    const onSetTimeUnit = vi.fn();
    const rulerMenu = buildRulerContextMenu({
      x: 0,
      y: 0,
      clampedMs: 500,
      activeRange: null,
      rangeDamageIds: [],
      timeRangeHandlers: rangeHandlers,
      onAddMarker: vi.fn(),
      onSetRangeStart: vi.fn(),
      onSetRangeEnd: vi.fn(),
      onSetTimeUnit,
      onFitScale: vi.fn(),
    });
    rulerMenu.onSelect('unit-frame');
    expect(onSetTimeUnit).toHaveBeenCalledWith('frame');
  });
});

describe('timeline-editor-rules', () => {
  it('resolves stance enter/exit transitions deterministically', () => {
    const stances = [{ id: 'infusion', entersOnActionIds: ['skill-e'], exitsOnActionIds: ['burst-q'] }];
    expect(resolveNextActorStance(stances, null, 'skill-e')).toEqual({ nextStanceId: 'infusion', changed: true });
    expect(resolveNextActorStance(stances, 'infusion', 'skill-e')).toEqual({ nextStanceId: 'infusion', changed: false });
    expect(resolveNextActorStance(stances, 'infusion', 'burst-q')).toEqual({ nextStanceId: null, changed: true });
    expect(resolveNextActorStance(stances, null, 'normal-1')).toEqual({ nextStanceId: null, changed: false });
  });

  it('computes range selection, buff recipients, lookups, and clamped resize bounds', () => {
    expect(resolveRangeSelectionIds(['r1', 'r2', 'r3', 'r4'], 'r3', 'r1')).toEqual(['r1', 'r2', 'r3']);
    expect(resolveRangeSelectionIds(['r1', 'r2'], 'missing', 'r2')).toBeNull();

    const actors = [{ id: 'a1' }, { id: 'a2' }];
    expect(resolveBuffRecipientId(actors, 'a1', { globalKind: undefined, recipientScope: 'on-field', isHandoff: true, actorId: 'a1' })).toBe('a2');
    expect(resolveBuffRecipientId(actors, 'a2', { globalKind: undefined, recipientScope: 'on-field', isHandoff: false, actorId: 'a1' })).toBe('a2');
    expect(resolveBuffRecipientId(actors, 'a1', { globalKind: 'resonance', recipientScope: 'team', isHandoff: false, actorId: 'a1' })).toBeUndefined();

    const bar = { id: 'b1', recordId: 'r1', laneId: 'a2', ownerId: 'a1' } as ProjectedBuffBar;
    const projection = {
      globalBuffs: [],
      byActor: new Map([['a2', { buffs: [bar] }]]),
    } as unknown as TimelineProjection;
    expect(findProjectedBuffBarByRecordId(projection, 'a2', 'r1', false)).toBe(bar);
    expect(findProjectedBuffBarByRecordId(projection, 'a1', 'r1', false)).toBe(bar);

    expect(resolveActionResizeBounds(-20, 12)).toEqual({ startMs: 0, durationMs: 50 });
    expect(computeBuffResizeRange({ startMs: 100, endMs: 500 }, 'start', 495)).toEqual({ startMs: 490, endMs: 500 });
    expect(computeBuffResizeRange({ startMs: 100, endMs: 500 }, 'end', 500)).toBeNull();
    expect(computeStateMoveRange(200, 700, 200)).toBeNull();
    expect(computeStateMoveRange(200, 700, 450)).toEqual({ startMs: 450, endMs: 950 });
    expect(computeStateResizeRange(200, 700, 'end', 205)).toEqual({ startMs: 200, endMs: 210 });
    expect(computeStateResizeRange(200, 700, 'start', 200)).toBeNull();

    expect(fallbackStateOverrideValue({ value: null, valueType: { kind: 'boolean' }, capacity: null })).toEqual({ kind: 'boolean', value: true });
    expect(fallbackStateOverrideValue({ value: null, valueType: { kind: 'quantity', unit: 'count' }, capacity: 3 })).toEqual({ kind: 'quantity', unit: 'count', value: 3 });
    expect(fallbackStateOverrideValue({ value: null, valueType: { kind: 'enum', values: ['high', 'low'] }, capacity: null })).toEqual({ kind: 'enum', value: 'high' });

    expect(resolveBuffSelectionActorId(actors, { laneId: 'global', ownerId: 'a1' })).toEqual({ focusGlobal: true });
    expect(resolveBuffSelectionActorId(actors, { laneId: 'a2', ownerId: 'a1' })).toEqual({ focusGlobal: false, actorId: 'a2' });
    expect(resolveBuffSelectionActorId(actors, { laneId: 'other', ownerId: 'a1' })).toEqual({ focusGlobal: false, actorId: 'a1' });

    const docActors = [{ id: 'a1', name: '班尼特' }, { id: 'a2' }] as DamageCalculatorDocument['project']['candidate']['actors'];
    expect(resolveRecordDisplayName(docActors, 'a1')).toBe('班尼特');
    expect(resolveRecordDisplayName(docActors, 'a2')).toBe('a2');
  });
});
