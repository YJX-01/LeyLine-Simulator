import type { ComputedRef, WritableComputedRef } from 'vue';
import type { CalculatorHitChoice } from '../domain/calculator';
import {
  clampScale,
  listActorStateVariables,
  matchesShortcutEvent,
  stepMsForNavigation,
  type ActorStateVariableOption,
  type PaletteSlotId,
  type QuickActionKind,
  type TimelineLayerId,
  type TimelineProjection,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineShortcutActionId,
} from '../domain/timeline';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';

const LAYER_SHORTCUT_ENTRIES: readonly [TimelineShortcutActionId, TimelineLayerId][] = [
  ['layerAction', 'action'],
  ['layerDamage', 'damage'],
  ['layerBuffs', 'buffs'],
  ['layerEnergy', 'energy'],
  ['layerAuras', 'auras'],
  ['layerMonster', 'monster'],
  ['layerState', 'state'],
];

const ACTOR_SHORTCUT_IDS: readonly TimelineShortcutActionId[] = ['actor1', 'actor2', 'actor3', 'actor4'];

const QUICK_SLOT_SHORTCUT_IDS: readonly TimelineShortcutActionId[] = [
  'quickSlot1',
  'quickSlot2',
  'quickSlot3',
  'quickSlot4',
  'quickSlot5',
  'quickSlot6',
];

const ACTION_SHORTCUT_ENTRIES: readonly [TimelineShortcutActionId, PaletteSlotId, QuickActionKind][] = [
  ['actionEntry', 'entry', 'entry'],
  ['actionSpecialSkill', 'special-skill', 'special-skill'],
  ['actionSpecialBurst', 'special-burst', 'special-burst'],
  ['actionNormal', 'normal', 'normal'],
  ['actionCharged', 'charged', 'charged'],
  ['actionSkill', 'skill', 'skill'],
  ['actionBurst', 'burst', 'burst'],
  ['actionSwitch', 'switch', 'switch'],
  ['actionDash', 'dash', 'dash'],
  ['actionJump', 'jump', 'jump'],
  ['actionPlunge', 'plunge', 'plunge'],
];

export interface TimelineKeyboardShortcutsContext {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  projection: ComputedRef<TimelineProjection>;
  damageChoicesBundle: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
  buffChoicesBundle: ComputedRef<{ all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] }>;
  statusHint: WritableComputedRef<string>;
  clearContextMenu: () => void;
  pause: () => void;
  togglePlay: () => void;
  fitScale: () => void;
  ensureCursorVisible?: () => void;
  selectActorSmart: (actorId: string) => void;
  handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
  triggerActionSlotShortcut?: (slotId: PaletteSlotId) => boolean;
  handleRecordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
  handleRecordBuffChoice: (option: TimelineQuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) => void;
  handleQuickStateChoice: (option: ActorStateVariableOption, insertOptions?: { actorId?: string; startMs?: number; durationMs?: number }) => void;
  handleClearSelection: () => void;
  deleteActiveSelection: () => boolean;
  cutActiveSelection: () => boolean;
  copyActiveSelection: () => boolean;
  pasteClipboard: (targetMs?: number) => void;
  cloneActiveSelection: () => void;
}

export function isKeyboardFocusedControl(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
}

export function isSpaceYieldedToTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  const control = target.closest<HTMLElement>('button, summary');
  if (!control) return false;
  // Only yield Space to a native button/summary when explicitly keyboard-focused (:focus-visible).
  // Pointer-clicked buttons, links, and non-native [role="button"] elements must not hijack Space.
  return isKeyboardFocusedControl(control);
}

export function handlePointerClickRelease(event: MouseEvent): void {
  // Only release focus for pointer-triggered clicks (event.detail > 0);
  // preserve focus for keyboard activation (Tab + Enter/Space, event.detail === 0).
  if (event.detail === 0) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target.closest('dialog, [role="menu"]')) return;
  const control = target.closest<HTMLElement>('button, [role="button"], input[type="range"], input[type="checkbox"], input[type="radio"]');
  if (!control) return;
  queueMicrotask(() => {
    if (document.activeElement === control) control.blur();
  });
}

export function createTimelineKeydownHandler(ctx: TimelineKeyboardShortcutsContext): (event: KeyboardEvent) => void {
  const {
    axis,
    editor,
    preferences,
    projection,
    damageChoicesBundle,
    buffChoicesBundle,
    statusHint,
    clearContextMenu,
    pause,
    togglePlay,
    fitScale,
    ensureCursorVisible,
    selectActorSmart,
    handleQuickAction,
    triggerActionSlotShortcut,
    handleRecordDamageChoice,
    handleRecordBuffChoice,
    handleQuickStateChoice,
    handleClearSelection,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
  } = ctx;

  return function handleKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable], dialog, [role="menu"]')) return;
    if (editor.settingsOpen) return;
    if (document.querySelector('dialog[open]')) return;

    if (event.key === 'Escape') {
      clearContextMenu();
      const hadSelection = editor.selectedIds.length > 0 || Boolean(editor.selectedBuffBarId || editor.selectedStateItemId || axis.selectedId);
      handleClearSelection();
      if (!hadSelection && editor.timeRange) editor.clearTimeRange();
      editor.inspectorOpen = false;
      statusHint.value = '';
      return;
    }

    const shortcutSettings = preferences.timelineShortcuts;
    if (!shortcutSettings.enabled) return;
    const bindings = shortcutSettings.bindings;

    const match = (id: TimelineShortcutActionId, opts?: { allowShiftModifier?: boolean }) =>
      matchesShortcutEvent(event, bindings[id] ?? '', opts);

    const run = (action: () => void, repeatable = false): void => {
      event.preventDefault();
      if (!event.repeat || repeatable) action();
    };

    if (event.key === 'Enter' && target?.closest('button, a, summary, [role="button"]')) return;
    if ((event.code === 'Space' || event.key === ' ') && isSpaceYieldedToTarget(target)) return;

    // Undo / Redo (allow repeat)
    if (match('undo')) { run(() => axis.undo(), true); return; }
    if (match('redo') || (bindings.redo === 'Ctrl+Y' && matchesShortcutEvent(event, 'Ctrl+Shift+Z'))) {
      run(() => axis.redo(), true);
      return;
    }

    // Clipboard / Clone (prevent repeat spam while blocking default browser behavior when active)
    if (match('copy')) {
      if (event.repeat) { event.preventDefault(); return; }
      if (copyActiveSelection()) event.preventDefault();
      return;
    }
    if (match('cut')) {
      if (event.repeat) { event.preventDefault(); return; }
      if (cutActiveSelection()) event.preventDefault();
      return;
    }
    if (match('paste')) {
      if (editor.clipboard) { run(() => pasteClipboard()); }
      return;
    }
    if (match('clone')) { run(() => cloneActiveSelection()); return; }

    if (match('openShortcuts')) {
      run(() => {
        if (editor.settingsOpen && editor.settingsTab === 'shortcuts') editor.settingsOpen = false;
        else editor.openSettings('shortcuts');
      });
      return;
    }
    if (match('playPause')) {
      run(() => togglePlay());
      return;
    }

    const isBackward = match('stepBack', { allowShiftModifier: true })
      || (editor.orientation === 'vertical' && bindings.stepBack === 'ArrowLeft' && event.key === 'ArrowUp' && !event.ctrlKey && !event.metaKey && !event.altKey);
    const isForward = match('stepForward', { allowShiftModifier: true })
      || (editor.orientation === 'vertical' && bindings.stepForward === 'ArrowRight' && event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey && !event.altKey);
    if (isBackward || isForward) {
      run(() => {
        pause();
        const step = stepMsForNavigation(editor.timeUnit, editor.fps, event.shiftKey);
        editor.setCursor(editor.cursorMs + (isBackward ? -step : step));
        ensureCursorVisible?.();
      }, true);
      return;
    }
    if (match('jumpStart')) { run(() => { pause(); editor.setCursor(0); ensureCursorVisible?.(); }); return; }
    if (match('jumpEnd')) { run(() => { pause(); editor.setCursor(projection.value.activeSpanMs); ensureCursorVisible?.(); }); return; }
    if (match('zoomIn')) { run(() => editor.setScale(clampScale(editor.scale * 1.15)), true); return; }
    if (match('zoomOut')) { run(() => editor.setScale(clampScale(editor.scale * 0.87)), true); return; }
    if (match('fitScale')) { run(() => fitScale()); return; }
    if (match('toggleInspectorCollapse')) {
      run(() => {
        const inspectorOpen = Boolean(
          axis.selectedId
          || editor.selectedIds.length > 0
          || editor.selectedBuffBarId
          || editor.selectedStateItemId
          || editor.inspectorOpen,
        );
        if (inspectorOpen) editor.toggleDockCollapsed();
      });
      return;
    }
    if (match('togglePermanentBuffs')) {
      run(() => {
        editor.toggleShowPermanentBuffs();
        statusHint.value = editor.showPermanentBuffs ? '已显示常驻增益' : '已隐藏常驻增益';
      });
      return;
    }
    if (match('addMarker')) { run(() => { editor.addOrJumpMarker(); }); return; }

    if (match('cycleInputMode')) {
      run(() => {
        const next = editor.cycleFocusLayer();
        if (!next) {
          statusHint.value = '请在输入模式下拉中勾选循环项';
        }
      });
      return;
    }

    for (const [actionId, layerId] of LAYER_SHORTCUT_ENTRIES) {
      if (match(actionId)) {
        run(() => editor.toggleLayerChip(layerId));
        return;
      }
    }

    for (let i = 0; i < ACTOR_SHORTCUT_IDS.length; i++) {
      if (match(ACTOR_SHORTCUT_IDS[i])) {
        run(() => {
          const actor = axis.project.candidate.actors[i];
          if (actor) selectActorSmart(actor.id);
        });
        return;
      }
    }

    if (axis.project.candidate.actors.length) {
      for (let slotIndex = 0; slotIndex < QUICK_SLOT_SHORTCUT_IDS.length; slotIndex++) {
        if (!match(QUICK_SLOT_SHORTCUT_IDS[slotIndex])) continue;
        if (editor.focusLayer === 'buffs') {
          run(() => {
            const option = buffChoicesBundle.value.quick[slotIndex];
            if (option) handleRecordBuffChoice(option);
          });
          return;
        }
        if (editor.focusLayer === 'damage') {
          run(() => {
            const option = damageChoicesBundle.value.quick[slotIndex];
            if (option) handleRecordDamageChoice(option.choice);
          });
          return;
        }
        if (editor.focusLayer === 'state') {
          run(() => {
            const actorId = axis.actorId || axis.project.candidate.actors[0]?.id;
            if (!actorId) return;
            const option = listActorStateVariables(axis.project, axis.projectionResult, actorId)[slotIndex];
            if (option) handleQuickStateChoice(option, { actorId });
          });
          return;
        }
      }
    }

    if (match('delete') || (bindings.delete === 'Delete' && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      run(() => { deleteActiveSelection(); });
      return;
    }

    if (editor.focusLayer === 'action') {
      for (const [actionId, slotId, quickKind] of ACTION_SHORTCUT_ENTRIES) {
        if (match(actionId)) {
          run(() => {
            if (triggerActionSlotShortcut?.(slotId)) return;
            handleQuickAction(quickKind);
          });
          return;
        }
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        run(() => {
          if (triggerActionSlotShortcut?.('skill')) return;
          handleQuickAction('skill');
        });
        return;
      }
    } else if (editor.focusLayer === 'damage' && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      run(() => {
        const first = damageChoicesBundle.value.quick[0];
        if (first) handleRecordDamageChoice(first.choice);
      });
    }
  };
}
