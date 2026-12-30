import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import type { CalculatorHitChoice, QuickBuffOption } from '../../../entities/combat';
import {
  listActorStateVariables,
  type ActorStateVariableOption,
  type ProjectedBuffBar,
  type TimelineProjection,
  type TimelineQuickDamageOption,
} from '../domain';
import {
  clampScale,
  matchesShortcutEvent,
  normalizeShortcutCombo,
  stepMsForNavigation,
  type PaletteSlotId,
  type QuickActionKind,
  type TimelineLayerId,
  type TimelineShortcutActionId,
} from '../../../entities/project/timeline';
import type { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import type { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import type { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';

export type TimelineEditorSession = {
  axis: ReturnType<typeof useTimelineProjectStore>;
  editor: ReturnType<typeof useTimelineEditorStore>;
  preferences: ReturnType<typeof useTimelinePreferencesStore>;
  feedback: { error: Ref<string>; statusHint: WritableComputedRef<string> };
};

export type TimelineEditorCommandActions = {
  records: {
    selectActorSmart: (actorId: string) => void;
    handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
    triggerActionSlotShortcut?: (slotId: PaletteSlotId) => boolean;
    handleMoveRecord: (id: string, nextMs: number) => void;
    isRecordLocked: (record: ReturnType<typeof useTimelineProjectStore>['project']['timeline'][number]) => boolean;
    handleClearSelection: () => void;
  };
  inserts: {
    recordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
    recordBuffChoice: (option: QuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) => void;
    quickStateChoice: (option: ActorStateVariableOption, insertOptions?: { actorId?: string; startMs?: number; durationMs?: number }) => void;
    selectBuffBar: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  };
  clipboard: {
    deleteSelection: () => boolean;
    cutSelection: () => boolean;
    copySelection: () => boolean;
    pasteClipboard: (targetMs?: number) => void;
    cloneSelection: () => void;
    openSnippets?: () => void;
    trimLeftAtCursor?: () => boolean;
    splitAtCursor?: () => boolean;
    trimRightAtCursor?: () => boolean;
  };
};

export type TimelineKeyboardShortcutsContext = {
  session: TimelineEditorSession;
  choices: {
    projection: ComputedRef<TimelineProjection>;
    damageChoices: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
    buffChoices: ComputedRef<{ all: QuickBuffOption[]; quick: QuickBuffOption[] }>;
  };
  transport: { pause: () => void; togglePlay: () => void; fitScale: () => void; ensureCursorVisible?: () => void };
  actions: TimelineEditorCommandActions;
  clearContextMenu: () => void;
};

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

export function isKeyboardFocusedControl(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
}

function isSpaceYieldedToTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  const control = target.closest<HTMLElement>('button, summary');
  if (!control) return false;
  return isKeyboardFocusedControl(control);
}

export function handlePointerClickRelease(event: MouseEvent): void {
  if (event.detail === 0) return;
  const target = event.target as HTMLElement | null;
  if (!target || target.closest('dialog, [role="menu"]')) return;
  const control = target.closest<HTMLElement>('button, [role="button"], input[type="range"], input[type="checkbox"], input[type="radio"]');
  if (!control) return;
  queueMicrotask(() => {
    if (document.activeElement === control) control.blur();
  });
}

export function createTimelineKeydownHandler(ctx: TimelineKeyboardShortcutsContext): (event: KeyboardEvent) => void {
  const { axis, editor, preferences, feedback } = ctx.session;
  const { statusHint } = feedback;
  const { projection, damageChoices, buffChoices } = ctx.choices;
  const { pause, togglePlay, fitScale, ensureCursorVisible } = ctx.transport;
  const { records, inserts, clipboard } = ctx.actions;

  return function handleKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const shortcutSettings = preferences.timelineShortcuts;
    if (editor.settingsOpen) {
      if (target?.closest('input, textarea, select, [contenteditable], [role="menu"]')) return;
      const openDialogCount = document.querySelectorAll?.('dialog[open]').length ?? 0;
      if (
        openDialogCount <= 1
        && shortcutSettings.enabled
        && matchesShortcutEvent(event, shortcutSettings.bindings.openShortcuts ?? '')
      ) {
        event.preventDefault();
        if (!event.repeat) editor.settingsOpen = false;
      }
      return;
    }

    if (target?.closest('input, textarea, select, [contenteditable], dialog, [role="menu"]')) return;
    if (document.querySelector('dialog[open]')) return;

    if (event.key === 'Escape') {
      ctx.clearContextMenu();
      const hadSelection = editor.selectedIds.length > 0 || Boolean(editor.selectedBuffBarId || editor.selectedStateItemId || axis.selectedId);
      records.handleClearSelection();
      if (!hadSelection && editor.timeRange) editor.clearTimeRange();
      editor.inspectorOpen = false;
      statusHint.value = '';
      return;
    }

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

    if (match('undo')) {
      run(() => axis.undo(), true);
      return;
    }
    if (match('redo') || (bindings.redo === 'Ctrl+Y' && matchesShortcutEvent(event, 'Ctrl+Shift+Z'))) {
      run(() => axis.redo(), true);
      return;
    }
    if (match('copy')) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (clipboard.copySelection()) event.preventDefault();
      return;
    }
    if (match('cut')) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (clipboard.cutSelection()) event.preventDefault();
      return;
    }
    if (match('paste')) {
      if (editor.clipboard) run(() => clipboard.pasteClipboard());
      return;
    }
    if (match('clone')) {
      run(() => clipboard.cloneSelection());
      return;
    }
    if (match('openSnippets')) {
      if (clipboard.openSnippets) run(() => clipboard.openSnippets?.());
      return;
    }
    if (match('trimLeftAtCursor')) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (clipboard.trimLeftAtCursor?.()) event.preventDefault();
      return;
    }
    const isLegacySplitS = bindings.splitAtCursor === '\\'
      && !Object.values(bindings).some(combo => normalizeShortcutCombo(combo) === 'S')
      && matchesShortcutEvent(event, 'S');
    if (match('splitAtCursor') || isLegacySplitS) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (clipboard.splitAtCursor?.()) event.preventDefault();
      return;
    }
    if (match('trimRightAtCursor')) {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (clipboard.trimRightAtCursor?.()) event.preventDefault();
      return;
    }
    if (match('openShortcuts')) {
      run(() => editor.openSettings());
      return;
    }
    if (match('playPause')) {
      run(() => togglePlay());
      return;
    }

    const isBackward = match('stepBack', { allowShiftModifier: true })
      || (editor.orientation === 'vertical'
        && bindings.stepBack === 'ArrowLeft'
        && event.key === 'ArrowUp'
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey);
    const isForward = match('stepForward', { allowShiftModifier: true })
      || (editor.orientation === 'vertical'
        && bindings.stepForward === 'ArrowRight'
        && event.key === 'ArrowDown'
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey);
    if (isBackward || isForward) {
      run(() => {
        pause();
        const step = stepMsForNavigation(editor.timeUnit, editor.fps, event.shiftKey);
        editor.setCursor(editor.cursorMs + (isBackward ? -step : step));
        ensureCursorVisible?.();
      }, true);
      return;
    }
    if (match('jumpStart')) {
      run(() => {
        pause();
        editor.setCursor(0);
        ensureCursorVisible?.();
      });
      return;
    }
    if (match('jumpEnd')) {
      run(() => {
        pause();
        editor.setCursor(projection.value.activeSpanMs);
        ensureCursorVisible?.();
      });
      return;
    }
    if (match('zoomIn')) {
      run(() => editor.setScale(clampScale(editor.scale * 1.15)), true);
      return;
    }
    if (match('zoomOut')) {
      run(() => editor.setScale(clampScale(editor.scale * 0.87)), true);
      return;
    }
    if (match('fitScale')) {
      run(() => fitScale());
      return;
    }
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
    if (match('cycleInputMode')) {
      run(() => {
        if (!editor.cycleFocusLayer()) statusHint.value = '请在输入模式下拉中勾选循环项';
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
          if (actor) records.selectActorSmart(actor.id);
        });
        return;
      }
    }

    if (axis.project.candidate.actors.length) {
      for (let slotIndex = 0; slotIndex < QUICK_SLOT_SHORTCUT_IDS.length; slotIndex++) {
        if (!match(QUICK_SLOT_SHORTCUT_IDS[slotIndex])) continue;
        if (editor.focusLayer === 'buffs') {
          run(() => {
            const opt = buffChoices.value.quick[slotIndex];
            if (opt) inserts.recordBuffChoice(opt);
          });
          return;
        }
        if (editor.focusLayer === 'damage') {
          run(() => {
            const opt = damageChoices.value.quick[slotIndex];
            if (opt) inserts.recordDamageChoice(opt.choice);
          });
          return;
        }
        if (editor.focusLayer === 'state') {
          run(() => {
            const actorId = axis.actorId || axis.project.candidate.actors[0]?.id;
            if (!actorId) return;
            const opt = listActorStateVariables(axis.project, actorId)[slotIndex];
            if (opt) inserts.quickStateChoice(opt, { actorId });
          });
          return;
        }
      }
    }

    if (match('delete') || (bindings.delete === 'Delete' && event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      run(() => {
        clipboard.deleteSelection();
      });
      return;
    }

    if (editor.focusLayer === 'action') {
      for (const [actionId, slotId, quickKind] of ACTION_SHORTCUT_ENTRIES) {
        if (match(actionId)) {
          run(() => {
            if (!records.triggerActionSlotShortcut?.(slotId)) records.handleQuickAction(quickKind);
          });
          return;
        }
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        run(() => {
          if (!records.triggerActionSlotShortcut?.('skill')) records.handleQuickAction('skill');
        });
      }
    } else if (editor.focusLayer === 'damage' && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      run(() => {
        const first = damageChoices.value.quick[0];
        if (first) inserts.recordDamageChoice(first.choice);
      });
    }
  };
}
