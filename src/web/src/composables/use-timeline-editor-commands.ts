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
import type {
  TimelineAnalysisOpener,
  TimelineEditorCommandActions,
  TimelineEditorSession,
} from './timeline-editor-types';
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
  onOpenAnalysis?: TimelineAnalysisOpener;
}

export function useTimelineEditorCommands(options: UseTimelineEditorCommandsOptions) {
  const contextMenu = ref<ActiveContextMenu | null>(null);

  const session: TimelineEditorSession = {
    axis: options.axis,
    editor: options.editor,
    preferences: options.preferences,
    feedback: { error: options.error, statusHint: options.statusHint },
  };

  const actions: TimelineEditorCommandActions = {
    records: {
      selectActorSmart: options.selectActorSmart,
      handleQuickAction: options.handleQuickAction,
      triggerActionSlotShortcut: options.triggerActionSlotShortcut,
      handleMoveRecord: options.handleMoveRecord,
      isRecordLocked: options.isRecordLocked,
      handleClearSelection: options.handleClearSelection,
    },
    inserts: {
      recordDamageChoice: options.handleRecordDamageChoice,
      recordBuffChoice: options.handleRecordBuffChoice,
      quickStateChoice: options.handleQuickStateChoice,
      selectBuffBar: options.handleSelectBuffBar,
    },
    clipboard: {
      deleteSelection: options.deleteActiveSelection,
      cutSelection: options.cutActiveSelection,
      copySelection: options.copyActiveSelection,
      pasteClipboard: options.pasteClipboard,
      cloneSelection: options.cloneActiveSelection,
    },
  };

  const menuHandlers = createTimelineContextMenuHandlers({
    session,
    choices: { projection: options.projection, buffChoices: options.buffChoicesBundle },
    contextMenu,
    transport: { pause: options.pause, fitScale: options.fitScale, locateRecord: options.locateRecord },
    actions,
    onOpenAnalysis: options.onOpenAnalysis,
  });

  const handleKeydown = createTimelineKeydownHandler({
    session,
    choices: {
      projection: options.projection,
      damageChoices: options.damageChoicesBundle,
      buffChoices: options.buffChoicesBundle,
    },
    transport: {
      pause: options.pause,
      togglePlay: options.togglePlay,
      fitScale: options.fitScale,
      ensureCursorVisible: options.ensureCursorVisible,
    },
    actions,
    clearContextMenu: () => { contextMenu.value = null; },
  });

  onMounted(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('button, [role="button"]') && !active.closest('dialog, [role="menu"]') && !isKeyboardFocusedControl(active)) {
      active.blur();
    }
    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('click', handlePointerClickRelease, true);
  });
  onBeforeUnmount(() => {
    options.pause();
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
