import { createOnFieldResolver } from '@leyline/engine';
import { computed, onBeforeUnmount, ref, watch, type Ref, type WritableComputedRef } from 'vue';
import type { Project } from '@leyline/schema';
import { downloadJsonText } from '../../domain/shared/download';
import { errorLabel } from '../../domain/shared/workbench-labels';
import {
  formatShortcutKeycap,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineBatchContext,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
} from '../../domain/timeline';
import {
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
  upsertStateOverrideInterval,
} from '../../domain/workbench/state-override';
import type { TimelineStateOverrideEdit } from '../../components/timeline/inspector/AxisStateInspector.vue';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useLibraryPreferencesStore } from '../../stores/library/library-preferences';
import { useErrorToast } from '../ui/use-error-toast';

export interface WorkspaceAxisHelpers {
  editProjectBuff: typeof import('../../domain/timeline')['editProjectBuff'];
  editTimelineRecord: typeof import('../../domain/timeline')['editTimelineRecord'];
  isRecordOnLockedLayer: typeof import('../../domain/timeline')['isRecordOnLockedLayer'];
  runBatchCloneSelection: typeof import('../../domain/timeline')['runBatchCloneSelection'];
  runBatchDeleteSelection: typeof import('../../domain/timeline')['runBatchDeleteSelection'];
  runBatchShiftSelection: typeof import('../../domain/timeline')['runBatchShiftSelection'];
  runDeleteRecord: typeof import('../../domain/timeline')['runDeleteRecord'];
  runMoveRecord: typeof import('../../domain/timeline')['runMoveRecord'];
  projectTimelineView: typeof import('../../domain/timeline')['projectTimelineView'];
}

interface AxisWorkspacePageProps {
  axisStore: ReturnType<typeof useAxisWorkspaceStore>;
  axisEditorStore: ReturnType<typeof useAxisEditorStore>;
  axisHelpers: WorkspaceAxisHelpers;
  narrow: boolean;
}

function createWorkspaceSelection(
  props: AxisWorkspacePageProps,
  selectedId: WritableComputedRef<string>,
) {
  const project = computed(() => props.axisStore.project);
  const result = computed(() => props.axisStore.projectionResult);
  const selected = computed(() => project.value.timeline.find(r => r.id === selectedId.value));
  const selectedResult = computed(() => result.value.points.find(p => p.id === selectedId.value));
  const selectedTarget = computed(() =>
    !project.value.objective.damageIds || project.value.objective.damageIds.includes(selectedId.value),
  );
  const buffEntryForSelection = computed(() =>
    project.value.buffs?.find(entry => entry.id === selectedId.value),
  );

  const projectedFullView = computed(() => {
    const editor = props.axisEditorStore;
    if (editor.selectedIds.length > 1 || selected.value) return null;
    if (!editor.selectedBuffBarId && !buffEntryForSelection.value && !editor.selectedStateItemId) return null;
    return props.axisHelpers.projectTimelineView(
      project.value,
      props.axisStore.projectionResult,
      editor.customDurations,
      undefined,
      { showPermanentBuffs: true },
    );
  });

  const selectedBuffBar = computed<ProjectedBuffBar | undefined>(() => {
    const view = projectedFullView.value;
    if (!view) return undefined;
    const barId = props.axisEditorStore.selectedBuffBarId;
    const buffEntry = buffEntryForSelection.value;
    if (!barId && !buffEntry) return undefined;
    const allBars = [
      ...view.globalBuffs,
      ...[...view.byActor.values()].flatMap(lane => lane.buffs),
    ];
    if (barId) {
      const exact = allBars.find(bar => bar.id === barId);
      if (exact) return exact;
    }
    return buffEntry
      ? allBars.find(bar => bar.meta.isConfirmedRecord && bar.recordId === buffEntry.id)
      : undefined;
  });

  const selectedStateItem = computed<ProjectedStateItem | undefined>(() => {
    const view = projectedFullView.value;
    if (!view || selectedBuffBar.value) return undefined;
    const stateId = props.axisEditorStore.selectedStateItemId;
    if (!stateId) return undefined;
    for (const lane of view.byActor.values()) {
      const found = lane.states.find(item => item.id === stateId);
      if (found) return found;
    }
    return undefined;
  });

  const selectedLocked = computed(() => Boolean(
    (selected.value && props.axisHelpers.isRecordOnLockedLayer(selected.value, props.axisEditorStore.lockedLayers))
    || (selectedBuffBar.value && props.axisEditorStore.lockedLayers.buffs)
    || (selectedStateItem.value && props.axisEditorStore.lockedLayers.state),
  ));

  const onFieldResolver = computed(() => createOnFieldResolver(project.value));
  const onFieldActorId = computed(() => onFieldResolver.value.resolveAt(props.axisEditorStore.cursorMs).actorId);
  const floatingInspectorOpen = computed(() => Boolean(
    selected.value
    || selectedBuffBar.value
    || selectedStateItem.value
    || props.axisEditorStore.selectedIds.length > 0
    || props.axisEditorStore.inspectorOpen,
  ));

  function closeFloatingInspector() {
    props.axisEditorStore.setSelection([]);
    selectedId.value = '';
    props.axisEditorStore.inspectorOpen = false;
  }

  function toggleFloatingInspector() {
    if (floatingInspectorOpen.value) {
      closeFloatingInspector();
      return;
    }
    props.axisEditorStore.setSelection([]);
    selectedId.value = '';
    props.axisEditorStore.inspectorOpen = true;
  }

  function selectCursorBuff(bar: ProjectedBuffBar) {
    props.axisEditorStore.setLayerVisible('buffs', true);
    if (bar.meta.isConfirmedRecord && bar.recordId) {
      selectedId.value = bar.recordId;
      props.axisEditorStore.selectBuffBar(bar.id, [bar.recordId]);
    } else {
      selectedId.value = '';
      props.axisEditorStore.selectBuffBar(bar.id, []);
    }
    if (bar.globalKind) {
      props.axisEditorStore.focusGlobalBuffs = true;
    } else if (project.value.candidate.actors.some(actor => actor.id === bar.ownerId)) {
      props.axisEditorStore.focusGlobalBuffs = false;
      props.axisStore.actorId = bar.ownerId;
    }
  }

  return {
    project,
    result,
    selected,
    selectedResult,
    selectedTarget,
    selectedLocked,
    selectedBuffBar,
    selectedStateItem,
    onFieldActorId,
    floatingInspectorOpen,
    toggleFloatingInspector,
    closeFloatingInspector,
    selectCursorBuff,
  };
}

function createWorkspaceStatus(props: AxisWorkspacePageProps) {
  const preferences = useLibraryPreferencesStore();
  const showBusyIndicator = ref(false);
  let busyIndicatorTimer = 0;
  let statusHintTimer = 0;

  watch(
    () => props.axisStore.runState === '计算中',
    running => {
      if (busyIndicatorTimer) {
        window.clearTimeout(busyIndicatorTimer);
        busyIndicatorTimer = 0;
      }
      if (!running) {
        showBusyIndicator.value = false;
        return;
      }
      busyIndicatorTimer = window.setTimeout(() => {
        busyIndicatorTimer = 0;
        if (props.axisStore.runState === '计算中') showBusyIndicator.value = true;
      }, 250);
    },
    { immediate: true },
  );

  watch(() => props.axisEditorStore.statusHint, hint => {
    if (statusHintTimer) {
      window.clearTimeout(statusHintTimer);
      statusHintTimer = 0;
    }
    if (!hint) return;
    statusHintTimer = window.setTimeout(() => {
      statusHintTimer = 0;
      if (props.axisEditorStore.statusHint === hint) props.axisEditorStore.statusHint = '';
    }, 5000);
  });

  onBeforeUnmount(() => {
    if (statusHintTimer) window.clearTimeout(statusHintTimer);
    if (busyIndicatorTimer) window.clearTimeout(busyIndicatorTimer);
  });

  useErrorToast(() => props.axisStore.error, {
    key: 'axis-store-error',
    format: errorLabel,
    action: () => props.axisStore.unreadDocument
      ? { label: '另存原文', run: () => downloadJsonText(props.axisStore.unreadDocument, '项目原文.json') }
      : undefined,
  });

  const undoKey = computed(() =>
    preferences.timelineShortcuts.enabled ? formatShortcutKeycap(preferences.timelineShortcuts.bindings.undo ?? '') : '',
  );
  const redoKey = computed(() =>
    preferences.timelineShortcuts.enabled ? formatShortcutKeycap(preferences.timelineShortcuts.bindings.redo ?? '') : '',
  );

  const saveBadgeText = computed(() => {
    const store = props.axisStore;
    if (store.saveState === 'saved') return '已保存';
    if (store.saveState === 'autosaved' && store.lastAutosaveAt) {
      const timeText = new Date(store.lastAutosaveAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return `自动保存 ${timeText}`;
    }
    return '未保存';
  });

  const saveBadgeState = computed<'complete' | 'pending'>(() =>
    props.axisStore.saveState === 'dirty' ? 'pending' : 'complete',
  );
  const saveBadgeTone = computed<'hydro' | undefined>(() =>
    props.axisStore.saveState === 'autosaved' ? 'hydro' : undefined,
  );
  const saveBadgeTooltip = computed(() => {
    const store = props.axisStore;
    const { enabled, intervalSeconds } = preferences.axisAutosave;
    const mins = Math.max(1, Math.round(intervalSeconds / 60));
    const policy = enabled
      ? `每 ${mins} 分钟自动保存至本地缓存，可在「设置」调整间隔`
      : '自动保存已关闭，可在「设置」重新开启';
    if (store.saveState === 'saved') return `项目文件已保存\n${policy}`;
    if (store.saveState === 'autosaved') {
      return `最新更改已自动保存至本地缓存\n点击「保存轴」可导出或更新本地文件\n${policy}`;
    }
    return `有未保存的更改\n${policy}`;
  });

  return { showBusyIndicator, undoKey, redoKey, saveBadgeText, saveBadgeState, saveBadgeTone, saveBadgeTooltip };
}

function createWorkspaceInspectorCommands(
  props: AxisWorkspacePageProps,
  selectedId: WritableComputedRef<string>,
  inspectorRevision: Ref<number>,
) {
  function showInspectorError(cause: unknown) {
    props.axisStore.error = cause instanceof Error ? cause.message : '记录修改失败。';
    inspectorRevision.value++;
  }

  function editInspectorRecords(ids: readonly string[], edit: TimelineRecordEdit) {
    try {
      props.axisStore.command(draft => {
        for (const id of ids) props.axisHelpers.editTimelineRecord(draft, id, edit);
      });
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function editInspectorBuff(edit: TimelineProjectBuffEdit) {
    if (props.axisEditorStore.lockedLayers.buffs) {
      props.axisEditorStore.statusHint = '已取消操作：增益层已锁定';
      inspectorRevision.value++;
      return;
    }
    try {
      props.axisStore.command(draft => {
        props.axisHelpers.editProjectBuff(draft, edit);
      });
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function editInspectorState(edit: TimelineStateOverrideEdit) {
    if (props.axisEditorStore.lockedLayers.state) {
      props.axisEditorStore.statusHint = '已取消操作：状态层已锁定';
      inspectorRevision.value++;
      return;
    }
    try {
      if (edit.kind === 'create') {
        let createdId = '';
        props.axisStore.command(draft => {
          createdId = nextStateOverrideId(draft);
          const startMs = Math.max(0, Math.round(edit.startMs));
          const endMs = Math.max(startMs + 1, Math.round(edit.endMs));
          upsertStateOverrideInterval(draft, {
            id: createdId,
            actor: edit.actor,
            stateKey: edit.stateKey,
            startMs,
            endMs,
            value: edit.value,
          });
        }, { skipSpawn: true, skipBuffSpawn: true });
        if (createdId) {
          props.axisStore.actorId = edit.actor;
          props.axisStore.selectedId = '';
          props.axisEditorStore.selectStateItem(`state-override:${createdId}`);
        }
        props.axisEditorStore.statusHint = '已更新角色状态';
      } else if (edit.kind === 'update') {
        props.axisStore.command(draft => {
          updateStateOverride(draft, edit.id, edit.patch);
        }, { skipSpawn: true, skipBuffSpawn: true });
      } else if (edit.kind === 'delete') {
        props.axisStore.command(draft => {
          removeStateOverride(draft, edit.id);
        }, { skipSpawn: true, skipBuffSpawn: true });
        props.axisEditorStore.clearStateItemSelection();
        props.axisEditorStore.statusHint = '已删除状态区间';
      }
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function batchContext(): TimelineBatchContext {
    const store = props.axisStore;
    const editor = props.axisEditorStore;
    return {
      project: store.project,
      selectedIds: editor.selectedIds.length ? editor.selectedIds : store.selectedId ? [store.selectedId] : [],
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: store.project.timing,
      command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) =>
        store.command(edit, { alreadyExpanded: true, ...options }),
      applySelection: (ids: string[], activeId?: string) => {
        editor.setSelection(ids);
        selectedId.value = activeId ?? ids[0] ?? '';
      },
    };
  }

  function runInspectorBatch(
    run: (ctx: TimelineBatchContext, helpers: WorkspaceAxisHelpers) => { status: string; message: string },
  ) {
    try {
      const outcome = run(batchContext(), props.axisHelpers);
      if (outcome.message) props.axisEditorStore.statusHint = outcome.message;
      if (outcome.status === 'conflict') showInspectorError(new Error(outcome.message));
      if (outcome.status === 'locked') inspectorRevision.value++;
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function jumpToRecord(id: string) {
    const editor = props.axisEditorStore;
    const target = props.axisStore.project.timeline.find(entry => entry.id === id);
    if (target) {
      editor.clearBuffBarSelection();
      selectedId.value = target.id;
      props.axisStore.actorId = target.actor;
      editor.setSelection([target.id]);
      editor.setCursor(target.timeMs);
      return;
    }
    const buff = props.axisStore.project.buffs?.find(entry => entry.id === id);
    if (buff) {
      const view = props.axisHelpers.projectTimelineView(
        props.axisStore.project,
        props.axisStore.projectionResult,
        editor.customDurations,
      );
      const bar = [...view.byActor.values()]
        .flatMap(lane => lane.buffs)
        .find(entry => entry.meta.isConfirmedRecord && entry.recordId === buff.id);
      editor.setLayerVisible('buffs', true);
      if (bar) editor.selectBuffBar(bar.id, [buff.id]);
      else editor.setSelection([buff.id]);
      selectedId.value = buff.id;
      props.axisStore.actorId = buff.actorId;
      editor.setCursor(buff.startMs);
    }
  }

  function removeInspectorRecord(id: string) {
    const prevSelectedId = selectedId.value;
    const keepSelection = Boolean(prevSelectedId && prevSelectedId !== id);
    props.axisEditorStore.clearBuffBarSelection();
    runInspectorBatch((ctx, h) => h.runDeleteRecord(ctx, id));
    if (keepSelection && props.axisStore.project.timeline.some(entry => entry.id === prevSelectedId)) {
      selectedId.value = prevSelectedId;
      props.axisEditorStore.setSelection([prevSelectedId]);
    }
  }

  function selectRangeDamages(recordIds: string[]) {
    if (!recordIds.length) return;
    props.axisEditorStore.setSelection(recordIds);
    selectedId.value = recordIds[0];
    props.axisEditorStore.statusHint = `已选中区间内 ${recordIds.length} 条伤害`;
  }

  return {
    editInspectorRecords,
    editInspectorBuff,
    editInspectorState,
    runInspectorBatch,
    jumpToRecord,
    removeInspectorRecord,
    selectRangeDamages,
  };
}

export function useAxisWorkspacePage(props: AxisWorkspacePageProps) {
  const candidateTeamDialog = ref<{ requestLeave: (action: () => void) => void }>();
  const fileInput = ref<HTMLInputElement>();
  const candidateTeamOpen = ref(false);
  const confirmNewAxisOpen = ref(false);
  const axisMoreMenu = ref<{ x: number; y: number } | null>(null);
  const inspectorRevision = ref(0);

  const selectedId = computed({
    get: () => props.axisStore.selectedId,
    set: (id: string) => {
      props.axisStore.selectedId = id;
    },
  });
  const selection = createWorkspaceSelection(props, selectedId);
  const status = createWorkspaceStatus(props);
  const inspector = createWorkspaceInspectorCommands(props, selectedId, inspectorRevision);

  const axisName = computed({
    get: () => selection.project.value.name ?? '',
    set: (name: string) => {
      selection.project.value.name = name.trim() ? name : undefined;
    },
  });

  const axisMoreOptions = computed(() => {
    const store = props.axisStore;
    const items: { id: string; label: string; disabled?: boolean }[] = [];
    if (props.narrow) {
      items.push(
        { id: 'undo', label: '撤销', disabled: !store.canUndo },
        { id: 'redo', label: '重做', disabled: !store.canRedo },
      );
    }
    items.push(
      { id: 'open-local', label: '打开本地轴文件', disabled: store.busy },
      { id: 'edit-team', label: '调整当前队伍' },
      { id: 'recompute', label: '重新计算' },
      { id: 'recover', label: '恢复上次编辑', disabled: !store.recoveryAvailable },
    );
    return items;
  });

  function openAxisMoreMenu(event: MouseEvent) {
    const button = event.currentTarget as HTMLElement;
    const rect = button.getBoundingClientRect();
    axisMoreMenu.value = { x: Math.max(8, rect.right - 180), y: rect.bottom + 6 };
  }

  async function openProject() {
    if (!await props.axisStore.openNativeProject()) fileInput.value?.click();
  }

  function handleAxisMoreSelect(actionId: string) {
    axisMoreMenu.value = null;
    const store = props.axisStore;
    if (actionId === 'undo') store.undo();
    else if (actionId === 'redo') store.redo();
    else if (actionId === 'open-local') void openProject();
    else if (actionId === 'edit-team') candidateTeamOpen.value = true;
    else if (actionId === 'recompute') store.run();
    else if (actionId === 'recover') store.recover();
  }

  function confirmNewAxis() {
    confirmNewAxisOpen.value = false;
    props.axisStore.createProject();
    props.axisEditorStore.resetProjectScopedState({
      projectId: props.axisStore.project.id,
      resetCursor: true,
    });
  }

  function newAxis() {
    axisMoreMenu.value = null;
    const proj = selection.project.value;
    const hasContent = proj.timeline.length > 0
      || (proj.buffs?.length ?? 0) > 0
      || proj.candidate.actors.length > 0;
    if (props.axisStore.dirty && hasContent) {
      confirmNewAxisOpen.value = true;
      return;
    }
    confirmNewAxis();
  }

  async function importFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await props.axisStore.inputFile(file);
    input.value = '';
  }

  return {
    candidateTeamDialog,
    fileInput,
    candidateTeamOpen,
    confirmNewAxisOpen,
    axisMoreMenu,
    inspectorRevision,
    axisName,
    axisMoreOptions,
    openAxisMoreMenu,
    handleAxisMoreSelect,
    openTeamPicker: () => {
      props.axisEditorStore.teamPickerOpen = true;
    },
    newAxis,
    confirmNewAxis,
    importFile,
    requestLeave: (action: () => void): boolean => {
      if (!candidateTeamDialog.value) return false;
      candidateTeamDialog.value.requestLeave(action);
      return true;
    },
    closeCandidateTeam: () => {
      candidateTeamOpen.value = false;
    },
    ...selection,
    ...status,
    ...inspector,
  };
}
