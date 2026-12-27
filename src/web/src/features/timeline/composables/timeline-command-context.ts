import type { Project } from '@leyline/schema';
import type { TimelineBatchContext } from '../../../entities/project/timeline';
import type { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import type { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
  type TimelineStateOverrideEdit,
} from '../domain';

type TimelineProjectStore = ReturnType<typeof useTimelineProjectStore>;
type TimelineEditorStore = ReturnType<typeof useTimelineEditorStore>;

interface TimelineStateOverrideEditOptions {
  focusStateLayer?: boolean;
  selectActor?: boolean;
  createdMessage?: string;
  deletedMessage?: string;
  clearSelection?: 'always' | 'if-selected';
  checkLocked?: boolean;
}

type TimelineStateOverrideEditResult =
  | { status: 'locked'; message: string }
  | { status: 'applied'; createdId?: string; message?: string };

export function createTimelineBatchContext(
  axis: TimelineProjectStore,
  editor: TimelineEditorStore,
): TimelineBatchContext {
  return {
    project: axis.project,
    selectedIds: editor.selectedIds.length ? editor.selectedIds : axis.selectedId ? [axis.selectedId] : [],
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    timing: axis.project.timing,
    command: (edit: (draft: Project) => void, cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean }) =>
      axis.command(edit, { alreadyExpanded: true, ...cmdOptions }),
    applySelection: (ids: string[], activeId?: string) => {
      editor.setSelection(ids);
      axis.selectedId = activeId ?? ids[0] ?? '';
    },
  };
}

export function applyTimelineStateOverrideEdit(
  axis: TimelineProjectStore,
  editor: TimelineEditorStore,
  edit: TimelineStateOverrideEdit,
  options: TimelineStateOverrideEditOptions = {},
): TimelineStateOverrideEditResult {
  if (options.checkLocked !== false && editor.lockedLayers.state) {
    const message = '已取消操作：状态层已锁定';
    editor.statusHint = message;
    return { status: 'locked', message };
  }
  if (edit.kind === 'create') {
    let createdId = '';
    const startMs = Math.max(0, Math.round(edit.startMs));
    const endMs = Math.max(startMs + 1, Math.round(edit.endMs));
    axis.command(draft => {
      createdId = nextStateOverrideId(draft);
      upsertStateOverrideInterval(draft, {
        id: createdId,
        actor: edit.actor,
        stateKey: edit.stateKey,
        startMs,
        endMs,
        value: edit.value,
      });
    }, { skipSpawn: true, skipBuffSpawn: true });
    if (options.focusStateLayer) {
      editor.setLayerVisible('state', true);
      editor.setFocusLayer('state');
    }
    if (createdId) {
      if (options.selectActor !== false) {
        axis.actorId = edit.actor;
        axis.selectedId = '';
      }
      editor.selectStateItem(`state-override:${createdId}`);
    }
    if (options.createdMessage !== undefined) editor.statusHint = options.createdMessage;
    return { status: 'applied', createdId: createdId || undefined, message: options.createdMessage };
  }
  if (edit.kind === 'update') {
    axis.command(draft => {
      updateStateOverride(draft, edit.id, edit.patch);
    }, { skipSpawn: true, skipBuffSpawn: true });
    return { status: 'applied' };
  }
  axis.command(draft => {
    removeStateOverride(draft, edit.id);
  }, { skipSpawn: true, skipBuffSpawn: true });
  if (options.clearSelection === 'if-selected') {
    if (editor.selectedStateItemId === `state-override:${edit.id}`) editor.clearStateItemSelection();
  } else {
    editor.clearStateItemSelection();
  }
  if (options.deletedMessage !== undefined) editor.statusHint = options.deletedMessage;
  return { status: 'applied', message: options.deletedMessage };
}
