import { createOnFieldResolver } from '@leyline/engine';
import { computed, onBeforeUnmount, ref, watch, type Ref, type WritableComputedRef } from 'vue';
import { downloadJsonText } from '../../../shared/lib/download';
import { errorLabel } from '../../../shared/lib/workbench-labels';
import {
  computeTimelineDurationMs,
  editTimelineRecord,
  projectActorStates,
  projectTimelineBuffBars,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runMoveRecord,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type TimelineRecordEdit,
  type TimelineStateOverrideEdit,
} from '../domain';
import {
  editProjectBuff,
  formatShortcutKeycap,
  isRecordOnLockedLayer,
  type TimelineBatchContext,
  type TimelineProjectBuffEdit,
} from '../../../entities/project/timeline';
import { applyTimelineStateOverrideEdit, createTimelineBatchContext } from './timeline-command-context';
import { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import { useTimelineLoaderStore } from '../../../entities/project/stores/timeline-loader';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useUnsavedChanges } from '../../../shared/overlays/use-unsaved-changes';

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

  const buffProjection = computed(() => {
    if (axisEditorStore.selectedIds.length > 1 || selected.value) return null;
    if (!axisEditorStore.selectedBuffBarId && !buffEntryForSelection.value) return null;
    return projectTimelineBuffBars(project.value, result.value, {
      showPermanentBuffs: true,
      customDurations: axisEditorStore.customDurations,
    });
  });

  const selectedBuffBar = computed<ProjectedBuffBar | undefined>(() => {
    const view = buffProjection.value;
    if (!view) return undefined;
    const barId = axisEditorStore.selectedBuffBarId;
    const buffEntry = buffEntryForSelection.value;
    if (!barId && !buffEntry) return undefined;
    const allBars = [
      ...view.globalBuffs,
      ...[...view.byActor.values()].flat(),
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
    if (axisEditorStore.selectedIds.length > 1 || selected.value || selectedBuffBar.value) return undefined;
    const stateId = axisEditorStore.selectedStateItemId
      || selectedId.value
      || (axisEditorStore.selectedIds.length === 1 ? axisEditorStore.selectedIds[0] : '');
    if (!stateId) return undefined;
    const stateEntry = project.value.stateOverrides?.find(entry => entry.id === stateId);
    if (!axisEditorStore.selectedStateItemId && !stateEntry) return undefined;
    const durationMs = computeTimelineDurationMs(project.value, result.value, axisEditorStore.customDurations);
    if (stateEntry) {
      const { items } = projectActorStates(project.value, stateEntry.actor, durationMs);
      const exact = items.find(item => item.overrideId === stateEntry.id);
      if (exact) return exact;
    }
    for (const actor of project.value.candidate.actors) {
      const { items } = projectActorStates(project.value, actor.id, durationMs);
      const found = items.find(item => item.id === stateId);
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
      return `已暂存 ${timeText}`;
    }
    return '未保存';
  });

  const saveBadgeState = computed<'complete' | 'pending'>(() =>
    axisStore.saveState === 'dirty' ? 'pending' : 'complete',
  );
  const saveBadgeTone = computed<'info' | undefined>(() =>
    axisStore.saveState === 'autosaved' ? 'info' : undefined,
  );
  const saveBadgeTooltip = computed(() => {
    const { enabled, intervalSeconds } = preferences.timelineAutosave;
    const mins = Math.max(1, Math.round(intervalSeconds / 60));
    const policy = enabled
      ? `编辑与关闭时自动暂存至本地（定期检查 ${mins} 分钟），重开自动继续`
      : '关闭时仍会自动暂存至本地，可在「设置」重新开启编辑自动暂存';
    if (axisStore.saveState === 'saved') return `已保存至轴列表或导出文件\n${policy}`;
    if (axisStore.saveState === 'autosaved') {
      return `最新更改已自动暂存至本地\n点击「保存轴」可存入轴列表，或在「更多」中导出轴文件\n${policy}`;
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
    try {
      const outcome = applyTimelineStateOverrideEdit(axisStore, axisEditorStore, edit, {
        createdMessage: '已更新角色状态',
        deletedMessage: '已删除状态区间',
      });
      if (outcome.status === 'locked') inspectorRevision.value++;
    } catch (cause) {
      showInspectorError(cause);
    }
  }

  function runInspectorBatch(
    run: (ctx: TimelineBatchContext) => { status: string; message: string },
  ) {
    try {
      const outcome = run(createTimelineBatchContext(axisStore, axisEditorStore));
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
      if (axisEditorStore.selectedStateItemId === id) axisEditorStore.clearStateItemSelection();
      selectedId.value = target.id;
      axisStore.actorId = target.actor;
      axisEditorStore.setSelection([target.id]);
      axisEditorStore.setCursor(target.timeMs);
      return;
    }
    const buff = axisStore.project.buffs?.find(entry => entry.id === id);
    if (buff) {
      const buffView = projectTimelineBuffBars(axisStore.project, axisStore.projectionResult, {
        customDurations: axisEditorStore.customDurations,
      });
      const bar = [...buffView.byActor.values()]
        .flat()
        .find(entry => entry.meta.isConfirmedRecord && entry.recordId === buff.id);
      axisEditorStore.setLayerVisible('buffs', true);
      if (bar) axisEditorStore.selectBuffBar(bar.id, [buff.id]);
      else axisEditorStore.setSelection([buff.id]);
      selectedId.value = buff.id;
      axisStore.actorId = buff.actorId;
      axisEditorStore.setCursor(buff.startMs);
      return;
    }
    const state = axisStore.project.stateOverrides?.find(entry => entry.id === id);
    if (state) {
      axisEditorStore.setLayerVisible('state', true);
      axisEditorStore.selectStateItem(state.id, [state.id]);
      selectedId.value = state.id;
      axisStore.actorId = state.actor;
      axisEditorStore.setCursor(state.startMs);
    }
  }

  function removeInspectorRecord(id: string) {
    const prevSelectedId = selectedId.value;
    const keepSelection = Boolean(prevSelectedId && prevSelectedId !== id);
    axisEditorStore.clearBuffBarSelection();
    if (axisEditorStore.selectedStateItemId === id) axisEditorStore.clearStateItemSelection();
    runInspectorBatch(ctx => runBatchDeleteSelection({ ...ctx, selectedIds: [id] }));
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
  const accountStore = useAccountStore();
  const axisStore = useTimelineProjectStore();
  const axisEditorStore = useTimelineEditorStore();
  useTimelineLoaderStore().register(axisStore, axisEditorStore);
  const stores: TimelineWorkspaceStores = { axisStore, axisEditorStore };

  const candidateTeamDialog = ref<{ requestLeave: (action: () => void) => void }>();
  const fileInput = ref<HTMLInputElement>();
  const candidateTeamOpen = ref(false);
  const timelineListOpen = ref(false);
  const axisMoreMenu = ref<{ x: number; y: number } | null>(null);
  const inspectorRevision = ref(0);

  onBeforeUnmount(() => {
    axisStore.flushStageIfDirty();
  });

  const selectedId = computed({
    get: () => axisStore.selectedId,
    set: (id: string) => {
      axisStore.selectedId = id;
    },
  });
  const selection = createWorkspaceSelection(stores, selectedId);
  const status = createWorkspaceStatus(stores);
  const inspector = createWorkspaceInspectorCommands(stores, selectedId, inspectorRevision);

  const hasAxisContent = computed(() => {
    const proj = selection.project.value;
    return proj.timeline.length > 0
      || (proj.buffs?.length ?? 0) > 0
      || (proj.stateOverrides?.length ?? 0) > 0
      || proj.candidate.actors.length > 0;
  });
  const switchDirty = computed(() => axisStore.dirty && hasAxisContent.value);
  const switchGuard = useUnsavedChanges(switchDirty);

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
    if (axisStore.savedTimelineId) {
      items.push({ id: 'save-as-new', label: '另存为新轴', disabled: axisStore.busy });
    }
    items.push(
      { id: 'open-local', label: '打开本地轴文件', disabled: axisStore.busy },
      { id: 'export-file', label: '导出轴文件', disabled: axisStore.busy },
      { id: 'edit-team', label: '调整当前队伍' },
      { id: 'recompute', label: '重新计算' },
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
    else if (actionId === 'save-as-new') void axisStore.saveToLibrary({ asNew: true });
    else if (actionId === 'open-local') switchGuard.requestLeave(() => { void openProject(); });
    else if (actionId === 'export-file') void axisStore.saveProject();
    else if (actionId === 'edit-team') candidateTeamOpen.value = true;
    else if (actionId === 'recompute') axisStore.runEvaluation();
  }

  function handleOpenSavedTimeline(id: string) {
    timelineListOpen.value = false;
    switchGuard.requestLeave(() => {
      void axisStore.openSavedTimeline(id);
    });
  }

  function createBlankAxis() {
    axisStore.createProject();
    axisEditorStore.resetProjectScopedState({
      projectId: axisStore.project.id,
      resetCursor: true,
    });
  }

  function newAxis() {
    axisMoreMenu.value = null;
    switchGuard.requestLeave(createBlankAxis);
  }

  async function importFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await axisStore.inputFile(file);
    input.value = '';
  }

  return {
    accountStore,
    axisStore,
    axisEditorStore,
    candidateTeamDialog,
    fileInput,
    candidateTeamOpen,
    timelineListOpen,
    axisMoreMenu,
    inspectorRevision,
    axisName,
    axisMoreOptions,
    openAxisMoreMenu,
    handleAxisMoreSelect,
    handleOpenSavedTimeline,
    switchGuard,
    openTeamPicker: () => {
      axisEditorStore.teamPickerOpen = true;
    },
    newAxis,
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
