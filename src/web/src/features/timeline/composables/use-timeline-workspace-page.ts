import { createOnFieldResolver } from '@leyline/engine';
import { computed, onBeforeUnmount, ref, watch, type Ref, type WritableComputedRef } from 'vue';
import type { Project } from '@leyline/schema';
import { downloadJsonText } from '../../../shared/lib/download';
import { errorLabel } from '../../../shared/lib/workbench-labels';
import {
  editTimelineRecord,
  nextStateOverrideId,
  projectTimelineView,
  removeStateOverride,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runDeleteRecord,
  runMoveRecord,
  updateStateOverride,
  upsertStateOverrideInterval,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineRecordEdit,
} from '../domain';
import {
  editProjectBuff,
  formatShortcutKeycap,
  isRecordOnLockedLayer,
  type TimelineBatchContext,
  type TimelineProjectBuffEdit,
} from '../../../entities/project/timeline';
import type { TimelineStateOverrideEdit } from '../inspector/TimelineStateInspector.vue';
import { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import { useTimelineLoaderStore } from '../../../entities/project/stores/timeline-loader';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import { useErrorToast } from '../../../shared/ui/use-error-toast';

interface TimelineWorkspacePageProps {
  narrow: boolean;
}

interface TimelineWorkspaceStores {
  axisStore: ReturnType<typeof useTimelineProjectStore>;
  axisEditorStore: ReturnType<typeof useTimelineEditorStore>;
}

function createWorkspaceSelection(
  { axisStore, axisEditorStore }: TimelineWorkspaceStores,
  selectedId: WritableComputedRef<string>,
) {
  const project = computed(() => axisStore.project);
  const result = computed(() => axisStore.projectionResult);
  const selected = computed(() => project.value.timeline.find(r => r.id === selectedId.value));
  const selectedResult = computed(() => result.value.points.find(p => p.id === selectedId.value));
  const selectedTarget = computed(() =>
    !project.value.objective.damageIds || project.value.objective.damageIds.includes(selectedId.value),
  );
  const buffEntryForSelection = computed(() =>
    project.value.buffs?.find(entry => entry.id === selectedId.value),
  );

  const projectedFullView = computed(() => {
    if (axisEditorStore.selectedIds.length > 1 || selected.value) return null;
    if (!axisEditorStore.selectedBuffBarId && !buffEntryForSelection.value && !axisEditorStore.selectedStateItemId) return null;
    return projectTimelineView(
      project.value,
      axisStore.projectionResult,
      axisEditorStore.customDurations,
      undefined,
      { showPermanentBuffs: true },
    );
  });

  const selectedBuffBar = computed<ProjectedBuffBar | undefined>(() => {
    const view = projectedFullView.value;
    if (!view) return undefined;
    const barId = axisEditorStore.selectedBuffBarId;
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
    const stateId = axisEditorStore.selectedStateItemId;
    if (!stateId) return undefined;
    for (const lane of view.byActor.values()) {
      const found = lane.states.find(item => item.id === stateId);
      if (found) return found;
    }
    return undefined;
  });

  const selectedLocked = computed(() => Boolean(
    (selected.value && isRecordOnLockedLayer(selected.value, axisEditorStore.lockedLayers))
    || (selectedBuffBar.value && axisEditorStore.lockedLayers.buffs)
    || (selectedStateItem.value && axisEditorStore.lockedLayers.state),
  ));

  const onFieldResolver = computed(() => createOnFieldResolver(project.value));
  const onFieldActorId = computed(() => onFieldResolver.value.resolveAt(axisEditorStore.cursorMs).actorId);
  const floatingInspectorOpen = computed(() => Boolean(
    selected.value
    || selectedBuffBar.value
    || selectedStateItem.value
    || axisEditorStore.selectedIds.length > 0
    || axisEditorStore.inspectorOpen,
  ));

  function closeFloatingInspector() {
    axisEditorStore.setSelection([]);
    selectedId.value = '';
    axisEditorStore.inspectorOpen = false;
  }

  function toggleFloatingInspector() {
    if (floatingInspectorOpen.value) {
      closeFloatingInspector();
      return;
    }
    axisEditorStore.setSelection([]);
    selectedId.value = '';
    axisEditorStore.inspectorOpen = true;
  }

  function selectCursorBuff(bar: ProjectedBuffBar) {
    axisEditorStore.setLayerVisible('buffs', true);
    if (bar.meta.isConfirmedRecord && bar.recordId) {
      selectedId.value = bar.recordId;
      axisEditorStore.selectBuffBar(bar.id, [bar.recordId]);
    } else {
      selectedId.value = '';
      axisEditorStore.selectBuffBar(bar.id, []);
    }
    if (bar.globalKind) {
      axisEditorStore.focusGlobalBuffs = true;
    } else if (project.value.candidate.actors.some(actor => actor.id === bar.ownerId)) {
      axisEditorStore.focusGlobalBuffs = false;
      axisStore.actorId = bar.ownerId;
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

function createWorkspaceStatus({ axisStore, axisEditorStore }: TimelineWorkspaceStores) {
  const preferences = useTimelinePreferencesStore();
  const showBusyIndicator = ref(false);
  let busyIndicatorTimer = 0;
  let statusHintTimer = 0;

  watch(
    () => axisStore.runState === '计算中',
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
        if (axisStore.runState === '计算中') showBusyIndicator.value = true;
      }, 250);
    },
    { immediate: true },
  );

  watch(() => axisEditorStore.statusHint, hint => {
    if (statusHintTimer) {
      window.clearTimeout(statusHintTimer);
      statusHintTimer = 0;
    }
    if (!hint) return;
    statusHintTimer = window.setTimeout(() => {
      statusHintTimer = 0;
      if (axisEditorStore.statusHint === hint) axisEditorStore.statusHint = '';
    }, 5000);
  });

  onBeforeUnmount(() => {
    if (statusHintTimer) window.clearTimeout(statusHintTimer);
    if (busyIndicatorTimer) window.clearTimeout(busyIndicatorTimer);
  });

  useErrorToast(() => axisStore.error, {
    key: 'axis-store-error',
    format: errorLabel,
    action: () => axisStore.unreadDocument
      ? { label: '另存原文', run: () => downloadJsonText(axisStore.unreadDocument, '项目原文.json') }
      : undefined,
  });

  const undoKey = computed(() =>
    preferences.timelineShortcuts.enabled ? formatShortcutKeycap(preferences.timelineShortcuts.bindings.undo ?? '') : '',
  );
  const redoKey = computed(() =>
    preferences.timelineShortcuts.enabled ? formatShortcutKeycap(preferences.timelineShortcuts.bindings.redo ?? '') : '',
  );

  const saveBadgeText = computed(() => {
    if (axisStore.saveState === 'saved') return '已保存';
    if (axisStore.saveState === 'autosaved' && axisStore.lastAutosaveAt) {
      const timeText = new Date(axisStore.lastAutosaveAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return `自动保存 ${timeText}`;
    }
    return '未保存';
  });

  const saveBadgeState = computed<'complete' | 'pending'>(() =>
    axisStore.saveState === 'dirty' ? 'pending' : 'complete',
  );
  const saveBadgeTone = computed<'hydro' | undefined>(() =>
    axisStore.saveState === 'autosaved' ? 'hydro' : undefined,
  );
  const saveBadgeTooltip = computed(() => {
    const { enabled, intervalSeconds } = preferences.timelineAutosave;
    const mins = Math.max(1, Math.round(intervalSeconds / 60));
    const policy = enabled
      ? `每 ${mins} 分钟自动保存至本地缓存，可在「设置」调整间隔`
      : '自动保存已关闭，可在「设置」重新开启';
    if (axisStore.saveState === 'saved') return `项目文件已保存\n${policy}`;
    if (axisStore.saveState === 'autosaved') {
      return `最新更改已自动保存至本地缓存\n点击「保存轴」可导出或更新本地文件\n${policy}`;
    }
    return `有未保存的更改\n${policy}`;
  });

  return { showBusyIndicator, undoKey, redoKey, saveBadgeText, saveBadgeState, saveBadgeTone, saveBadgeTooltip };
}

function createWorkspaceInspectorCommands(
  { axisStore, axisEditorStore }: TimelineWorkspaceStores,
  selectedId: WritableComputedRef<string>,
  inspectorRevision: Ref<number>,
) {
  function showInspectorError(cause: unknown) {
    axisStore.error = cause instanceof Error ? cause.message : '记录修改失败。';
    inspectorRevision.value++;
  }

  function editInspectorRecords(ids: readonly string[], edit: TimelineRecordEdit) {
    try {
      axisStore.command(draft => {
        for (const id of ids) editTimelineRecord(draft, id, edit);
      });
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function editInspectorBuff(edit: TimelineProjectBuffEdit) {
    if (axisEditorStore.lockedLayers.buffs) {
      axisEditorStore.statusHint = '已取消操作：增益层已锁定';
      inspectorRevision.value++;
      return;
    }
    try {
      axisStore.command(draft => {
        editProjectBuff(draft, edit);
      });
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function editInspectorState(edit: TimelineStateOverrideEdit) {
    if (axisEditorStore.lockedLayers.state) {
      axisEditorStore.statusHint = '已取消操作：状态层已锁定';
      inspectorRevision.value++;
      return;
    }
    try {
      if (edit.kind === 'create') {
        let createdId = '';
        axisStore.command(draft => {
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
          axisStore.actorId = edit.actor;
          axisStore.selectedId = '';
          axisEditorStore.selectStateItem(`state-override:${createdId}`);
        }
        axisEditorStore.statusHint = '已更新角色状态';
      } else if (edit.kind === 'update') {
        axisStore.command(draft => {
          updateStateOverride(draft, edit.id, edit.patch);
        }, { skipSpawn: true, skipBuffSpawn: true });
      } else if (edit.kind === 'delete') {
        axisStore.command(draft => {
          removeStateOverride(draft, edit.id);
        }, { skipSpawn: true, skipBuffSpawn: true });
        axisEditorStore.clearStateItemSelection();
        axisEditorStore.statusHint = '已删除状态区间';
      }
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function batchContext(): TimelineBatchContext {
    return {
      project: axisStore.project,
      selectedIds: axisEditorStore.selectedIds.length ? axisEditorStore.selectedIds : axisStore.selectedId ? [axisStore.selectedId] : [],
      lockedLayers: axisEditorStore.lockedLayers,
      customDurations: axisEditorStore.customDurations,
      timing: axisStore.project.timing,
      command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) =>
        axisStore.command(edit, { alreadyExpanded: true, ...options }),
      applySelection: (ids: string[], activeId?: string) => {
        axisEditorStore.setSelection(ids);
        selectedId.value = activeId ?? ids[0] ?? '';
      },
    };
  }

  function runInspectorBatch(
    run: (ctx: TimelineBatchContext) => { status: string; message: string },
  ) {
    try {
      const outcome = run(batchContext());
      if (outcome.message) axisEditorStore.statusHint = outcome.message;
      if (outcome.status === 'conflict') showInspectorError(new Error(outcome.message));
      if (outcome.status === 'locked') inspectorRevision.value++;
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function jumpToRecord(id: string) {
    const target = axisStore.project.timeline.find(entry => entry.id === id);
    if (target) {
      axisEditorStore.clearBuffBarSelection();
      selectedId.value = target.id;
      axisStore.actorId = target.actor;
      axisEditorStore.setSelection([target.id]);
      axisEditorStore.setCursor(target.timeMs);
      return;
    }
    const buff = axisStore.project.buffs?.find(entry => entry.id === id);
    if (buff) {
      const view = projectTimelineView(
        axisStore.project,
        axisStore.projectionResult,
        axisEditorStore.customDurations,
      );
      const bar = [...view.byActor.values()]
        .flatMap(lane => lane.buffs)
        .find(entry => entry.meta.isConfirmedRecord && entry.recordId === buff.id);
      axisEditorStore.setLayerVisible('buffs', true);
      if (bar) axisEditorStore.selectBuffBar(bar.id, [buff.id]);
      else axisEditorStore.setSelection([buff.id]);
      selectedId.value = buff.id;
      axisStore.actorId = buff.actorId;
      axisEditorStore.setCursor(buff.startMs);
    }
  }

  function removeInspectorRecord(id: string) {
    const prevSelectedId = selectedId.value;
    const keepSelection = Boolean(prevSelectedId && prevSelectedId !== id);
    axisEditorStore.clearBuffBarSelection();
    runInspectorBatch(ctx => runDeleteRecord(ctx, id));
    if (keepSelection && axisStore.project.timeline.some(entry => entry.id === prevSelectedId)) {
      selectedId.value = prevSelectedId;
      axisEditorStore.setSelection([prevSelectedId]);
    }
  }

  function selectRangeDamages(recordIds: string[]) {
    if (!recordIds.length) return;
    axisEditorStore.setSelection(recordIds);
    selectedId.value = recordIds[0];
    axisEditorStore.statusHint = `已选中区间内 ${recordIds.length} 条伤害`;
  }

  return {
    editInspectorRecords,
    editInspectorBuff,
    editInspectorState,
    moveInspectorRecord: (id: string, ms: number) => runInspectorBatch(ctx => runMoveRecord(ctx, id, ms)),
    shiftInspectorSelection: (ms: number) => runInspectorBatch(ctx => runBatchShiftSelection(ctx, ms)),
    cloneInspectorSelection: () => runInspectorBatch(ctx => runBatchCloneSelection(ctx)),
    deleteInspectorSelection: () => runInspectorBatch(ctx => runBatchDeleteSelection(ctx)),
    jumpToRecord,
    removeInspectorRecord,
    selectRangeDamages,
  };
}

export function useTimelineWorkspacePage(props: TimelineWorkspacePageProps) {
  const axisStore = useTimelineProjectStore();
  const axisEditorStore = useTimelineEditorStore();
  useTimelineLoaderStore().register(axisStore, axisEditorStore);
  const stores: TimelineWorkspaceStores = { axisStore, axisEditorStore };

  const candidateTeamDialog = ref<{ requestLeave: (action: () => void) => void }>();
  const fileInput = ref<HTMLInputElement>();
  const candidateTeamOpen = ref(false);
  const confirmNewAxisOpen = ref(false);
  const axisMoreMenu = ref<{ x: number; y: number } | null>(null);
  const inspectorRevision = ref(0);

  const selectedId = computed({
    get: () => axisStore.selectedId,
    set: (id: string) => {
      axisStore.selectedId = id;
    },
  });
  const selection = createWorkspaceSelection(stores, selectedId);
  const status = createWorkspaceStatus(stores);
  const inspector = createWorkspaceInspectorCommands(stores, selectedId, inspectorRevision);

  const axisName = computed({
    get: () => selection.project.value.name ?? '',
    set: (name: string) => {
      selection.project.value.name = name.trim() ? name : undefined;
    },
  });

  const axisMoreOptions = computed(() => {
    const items: { id: string; label: string; disabled?: boolean }[] = [];
    if (props.narrow) {
      items.push(
        { id: 'undo', label: '撤销', disabled: !axisStore.canUndo },
        { id: 'redo', label: '重做', disabled: !axisStore.canRedo },
      );
    }
    items.push(
      { id: 'open-local', label: '打开本地轴文件', disabled: axisStore.busy },
      { id: 'edit-team', label: '调整当前队伍' },
      { id: 'recompute', label: '重新计算' },
      { id: 'recover', label: '恢复上次编辑', disabled: !axisStore.recoveryAvailable },
    );
    return items;
  });

  function openAxisMoreMenu(event: MouseEvent) {
    const button = event.currentTarget as HTMLElement;
    const rect = button.getBoundingClientRect();
    axisMoreMenu.value = { x: Math.max(8, rect.right - 180), y: rect.bottom + 6 };
  }

  async function openProject() {
    if (!await axisStore.openNativeProject()) fileInput.value?.click();
  }

  function handleAxisMoreSelect(actionId: string) {
    axisMoreMenu.value = null;
    if (actionId === 'undo') axisStore.undo();
    else if (actionId === 'redo') axisStore.redo();
    else if (actionId === 'open-local') void openProject();
    else if (actionId === 'edit-team') candidateTeamOpen.value = true;
    else if (actionId === 'recompute') axisStore.runEvaluation();
    else if (actionId === 'recover') axisStore.recover();
  }

  function confirmNewAxis() {
    confirmNewAxisOpen.value = false;
    axisStore.createProject();
    axisEditorStore.resetProjectScopedState({
      projectId: axisStore.project.id,
      resetCursor: true,
    });
  }

  function newAxis() {
    axisMoreMenu.value = null;
    const proj = selection.project.value;
    const hasContent = proj.timeline.length > 0
      || (proj.buffs?.length ?? 0) > 0
      || proj.candidate.actors.length > 0;
    if (axisStore.dirty && hasContent) {
      confirmNewAxisOpen.value = true;
      return;
    }
    confirmNewAxis();
  }

  async function importFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await axisStore.inputFile(file);
    input.value = '';
  }

  return {
    axisStore,
    axisEditorStore,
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
      axisEditorStore.teamPickerOpen = true;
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
