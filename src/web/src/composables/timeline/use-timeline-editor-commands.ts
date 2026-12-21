import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { ActiveContextMenu } from './context-menu-builders';
import { createTimelineContextMenuHandlers } from './context-menu-handlers';
import type { UseTimelineEditorCommandsOptions } from './editor-types';
import {
  createTimelineKeydownHandler,
  handlePointerClickRelease,
  isKeyboardFocusedControl,
} from './keyboard-shortcuts';

export type { ActiveContextMenu, UseTimelineEditorCommandsOptions };

export function useTimelineEditorCommands(options: UseTimelineEditorCommandsOptions) {
  const { session, choices, transport, actions, onOpenAnalysis } = options;
  const contextMenu = ref<ActiveContextMenu | null>(null);

  const menuHandlers = createTimelineContextMenuHandlers({
    session,
    choices: { projection: choices.projection, buffChoices: choices.buffChoices },
    contextMenu,
    transport: { pause: transport.pause, fitScale: transport.fitScale, locateRecord: transport.locateRecord },
    actions,
    onOpenAnalysis,
  });

  const handleKeydown = createTimelineKeydownHandler({
    session,
    choices,
    transport: {
      pause: transport.pause,
      togglePlay: transport.togglePlay,
      fitScale: transport.fitScale,
      ensureCursorVisible: transport.ensureCursorVisible,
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
    transport.pause();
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
