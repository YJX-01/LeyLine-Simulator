import type { Project } from '@leyline/schema';
import type { TimelineBatchContext } from '../../../entities/project/timeline';
import type { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import type { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import { applyStateOverrideEdit, type TimelineStateOverrideEdit } from '../domain';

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
    command: (
      edit: (draft: Project) => void,
      cmdOptions?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; skipStateSpawn?: boolean },
    ) => axis.command(edit, { alreadyExpanded: true, ...cmdOptions }),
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
  const cmdOptions = { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true };
  if (edit.kind === 'create') {
    let createdId = '';
    axis.command(draft => {
      createdId = applyStateOverrideEdit(draft, edit).createdId ?? '';
    }, cmdOptions);
    if (options.focusStateLayer) {
      editor.setLayerVisible('state', true);
      editor.setFocusLayer('state');
    }
    if (createdId) {
      if (options.selectActor !== false) {
        axis.actorId = edit.actor;
      }
      axis.selectedId = createdId;
      editor.selectStateItem(createdId, [createdId]);
    }
    if (options.createdMessage !== undefined) editor.statusHint = options.createdMessage;
    return { status: 'applied', createdId: createdId || undefined, message: options.createdMessage };
  }
  if (edit.kind === 'update' || edit.kind === 'ungroup') {
    axis.command(draft => {
      applyStateOverrideEdit(draft, edit);
    }, cmdOptions);
    return { status: 'applied' };
  }
  axis.command(draft => {
    applyStateOverrideEdit(draft, edit);
  }, cmdOptions);
  if (options.clearSelection === 'if-selected') {
    if (editor.selectedStateItemId === edit.id) editor.clearStateItemSelection();
    if (editor.selectedIds.includes(edit.id)) {
      editor.setSelection(
        editor.selectedIds.filter(id => id !== edit.id),
        { preserveStateItem: editor.selectedStateItemId !== edit.id },
      );
    }
    if (axis.selectedId === edit.id) axis.selectedId = '';
  } else {
    editor.clearStateItemSelection();
    if (editor.selectedIds.includes(edit.id)) {
      editor.setSelection(editor.selectedIds.filter(id => id !== edit.id));
    }
    if (axis.selectedId === edit.id) axis.selectedId = '';
  }
  if (options.deletedMessage !== undefined) editor.statusHint = options.deletedMessage;
  return { status: 'applied', message: options.deletedMessage };
}
