import { onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref, type WritableComputedRef } from 'vue';
import type { CalculatorHitChoice } from '../domain/calculator';
import type {
  ActorStateVariableOption,
  PaletteSlotId,
  ProjectedBuffBar,
  QuickActionKind,
  TimelineProjection,
  TimelineQuickBuffOption,
  TimelineQuickDamageOption,
} from '../domain/timeline';
import type { useAxisEditorStore } from '../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../stores/axis-workspace';
import type { useLibraryPreferencesStore } from '../stores/library-preferences';
import type { ActiveContextMenu } from './timeline-context-menu-builders';
import { createTimelineContextMenuHandlers } from './timeline-context-menu-handlers';
import {
  createTimelineKeydownHandler,
  handlePointerClickRelease,
  isKeyboardFocusedControl,
} from './timeline-keyboard-shortcuts';

export type { ActiveContextMenu };

export interface UseTimelineEditorCommandsOptions {
  axis: ReturnType<typeof useAxisWorkspaceStore>;
  editor: ReturnType<typeof useAxisEditorStore>;
  preferences: ReturnType<typeof useLibraryPreferencesStore>;
  projection: ComputedRef<TimelineProjection>;
  damageChoicesBundle: ComputedRef<{ quick: TimelineQuickDamageOption[] }>;
  buffChoicesBundle: ComputedRef<{ all: TimelineQuickBuffOption[]; quick: TimelineQuickBuffOption[] }>;
  error: Ref<string>;
  statusHint: WritableComputedRef<string>;
  pause: () => void;
  togglePlay: () => void;
  fitScale: () => void;
  ensureCursorVisible?: () => void;
  locateRecord: (targetId: string, fallbackActorId: string) => void;
  selectActorSmart: (actorId: string) => void;
  handleQuickAction: (kind: QuickActionKind, atMs?: number, actorOverride?: string) => void;
  triggerActionSlotShortcut?: (slotId: PaletteSlotId) => boolean;
  handleRecordDamageChoice: (choice: CalculatorHitChoice, atMs?: number) => void;
  handleRecordBuffChoice: (option: TimelineQuickBuffOption, insertOptions?: { startMs?: number; durationMs?: number }) => void;
  handleQuickStateChoice: (option: ActorStateVariableOption, insertOptions?: { actorId?: string; startMs?: number; durationMs?: number }) => void;
  handleSelectBuffBar: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  handleClearSelection: () => void;
  isRecordLocked: (record: ReturnType<typeof useAxisWorkspaceStore>['project']['timeline'][number]) => boolean;
  handleMoveRecord: (id: string, nextMs: number) => void;
  deleteActiveSelection: () => boolean;
  cutActiveSelection: () => boolean;
  copyActiveSelection: () => boolean;
  pasteClipboard: (targetMs?: number) => void;
  cloneActiveSelection: () => void;
  onOpenAnalysis?: (
    target: 'analysis' | 'optimizer',
    payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: { startMs: number; endMs: number } },
  ) => void;
}

export function useTimelineEditorCommands(options: UseTimelineEditorCommandsOptions) {
  const {
    axis,
    editor,
    preferences,
    projection,
    damageChoicesBundle,
    buffChoicesBundle,
    error,
    statusHint,
    pause,
    togglePlay,
    fitScale,
    ensureCursorVisible,
    locateRecord,
    selectActorSmart,
    handleQuickAction,
    triggerActionSlotShortcut,
    handleRecordDamageChoice,
    handleRecordBuffChoice,
    handleQuickStateChoice,
    handleSelectBuffBar,
    handleClearSelection,
    isRecordLocked,
    handleMoveRecord,
    deleteActiveSelection,
    cutActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
    onOpenAnalysis,
  } = options;

  const contextMenu = ref<ActiveContextMenu | null>(null);

  const menuHandlers = createTimelineContextMenuHandlers({
    axis,
    editor,
    projection,
    buffChoicesBundle,
    error,
    statusHint,
    contextMenu,
    pause,
    fitScale,
    locateRecord,
    handleQuickAction,
    handleRecordBuffChoice,
    handleSelectBuffBar,
    isRecordLocked,
    handleMoveRecord,
    deleteActiveSelection,
    copyActiveSelection,
    pasteClipboard,
    cloneActiveSelection,
    onOpenAnalysis,
  });

  const handleKeydown = createTimelineKeydownHandler({
    axis,
    editor,
    preferences,
    projection,
    damageChoicesBundle,
    buffChoicesBundle,
    statusHint,
    clearContextMenu: () => { contextMenu.value = null; },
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
  });

  onMounted(() => {
    // Release focus from pointer-clicked nav buttons so Space immediately starts playback.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('button, [role="button"]') && !active.closest('dialog, [role="menu"]') && !isKeyboardFocusedControl(active)) {
      active.blur();
    }
    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('click', handlePointerClickRelease, true);
  });
  onBeforeUnmount(() => {
    pause();
    window.removeEventListener('keydown', handleKeydown);
    window.removeEventListener('click', handlePointerClickRelease, true);
  });

  return {
    contextMenu,
    openRecordContextMenu: menuHandlers.openRecordContextMenu,
    openBuffContextMenu: menuHandlers.openBuffContextMenu,
    openStateContextMenu: menuHandlers.openStateContextMenu,
    openLaneContextMenu: menuHandlers.openLaneContextMenu,
    openRulerContextMenu: menuHandlers.openRulerContextMenu,
    handleContextMenuSelect: menuHandlers.handleContextMenuSelect,
  };
}
