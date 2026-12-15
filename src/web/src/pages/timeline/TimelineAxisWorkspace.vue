<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue';
import type { Project } from '@leyline/schema';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import { downloadJsonText } from '../../domain/shared/download';
import { diagnosticLabel, errorLabel } from '../../domain/shared/workbench-labels';
import { useErrorToast } from '../../composables/use-error-toast';
import type {
  ProjectedBuffBar,
  ProjectedStateItem,
  TimelineBatchContext,
  TimelineProjectBuffEdit,
  TimelineRecordEdit,
} from '../../domain/timeline';
import {
  addStateOverride,
  nextStateOverrideId,
  removeStateOverride,
  updateStateOverride,
} from '../../domain/workbench/state-override';
import type { TimelineStateOverrideEdit } from '../../components/timeline/AxisStateInspector.vue';
import type { useAxisEditorStore } from '../../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';

const AxisRecordInspector = defineAsyncComponent(() => import('../../components/timeline/AxisRecordInspector.vue'));
const TimelineEditor = defineAsyncComponent(() => import('./TimelineEditor.vue'));
const TeamWorkspace = defineAsyncComponent(() => import('../teams/TeamWorkspace.vue'));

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

const props = defineProps<{
  axisStore: ReturnType<typeof useAxisWorkspaceStore>;
  axisEditorStore: ReturnType<typeof useAxisEditorStore>;
  axisHelpers: WorkspaceAxisHelpers;
  narrow: boolean;
  title: string;
}>();

const emit = defineEmits<{
  'navigate-team': [];
  'navigate-settings': [];
}>();

const preferences = useLibraryPreferencesStore();
const candidateTeamDialog = ref<{ requestLeave: (action: () => void) => void }>();
const fileInput = ref<HTMLInputElement>();

const rawProjectOpen = ref(false);
const candidateTeamOpen = ref(false);
const confirmNewAxisOpen = ref(false);
const axisMoreMenu = ref<{ x: number; y: number } | null>(null);
const inspectorRevision = ref(0);

const project = computed(() => props.axisStore.project);
const result = computed(() => props.axisStore.projectionResult);
const showBusyIndicator = ref(false);
let busyIndicatorTimer = 0;
watch(() => props.axisStore.runState === '计算中', running => {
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
}, { immediate: true });
useErrorToast(() => props.axisStore.error, {
  key: 'axis-store-error',
  format: errorLabel,
  action: () => props.axisStore.unreadDocument
    ? { label: '另存原文', run: () => downloadJsonText(props.axisStore.unreadDocument, '项目原文.json') }
    : undefined,
});
const selectedId = computed({
  get: () => props.axisStore.selectedId,
  set: (id: string) => { props.axisStore.selectedId = id; },
});

const axisName = computed({
  get: () => project.value.name ?? '',
  set: (name: string) => { project.value.name = name.trim() ? name : undefined; },
});

const selected = computed(() => project.value.timeline.find(r => r.id === selectedId.value));
const selectedResult = computed(() => result.value.points.find(p => p.id === selectedId.value));
const selectedTarget = computed(() => !project.value.objective.damageIds || project.value.objective.damageIds.includes(selectedId.value));
const selectedLocked = computed(() => Boolean(
  (selected.value && props.axisHelpers.isRecordOnLockedLayer(selected.value, props.axisEditorStore.lockedLayers))
  || (selectedBuffBar.value && props.axisEditorStore.lockedLayers.buffs)
  || (selectedStateItem.value && props.axisEditorStore.lockedLayers.state),
));

const undoKey = computed(() => preferences.shortcutKeycap('undo'));
const redoKey = computed(() => preferences.shortcutKeycap('redo'));

const selectedBuffBar = computed<ProjectedBuffBar | undefined>(() => {
  const editor = props.axisEditorStore;
  const current = selected.value;
  // When an ordinary timeline record is active, always inspect that record instead of a stale Buff bar.
  if (current) return undefined;
  const barId = editor.selectedBuffBarId;
  const buffEntry = project.value.buffs?.find(entry => entry.id === selectedId.value);
  if (!barId && !buffEntry) return undefined;
  const view = props.axisHelpers.projectTimelineView(
    project.value,
    props.axisStore.projectionResult,
    editor.customDurations,
    undefined,
    { showPermanentBuffs: editor.showPermanentBuffs },
  );
  const allBars = [
    ...view.globalBuffs,
    ...[...view.byActor.values()].flatMap(lane => lane.buffs),
  ];
  if (barId) {
    const exact = allBars.find(bar => bar.id === barId);
    if (exact) return exact;
  }
  if (buffEntry) {
    return allBars.find(bar => bar.isConfirmedRecord && bar.recordId === buffEntry.id);
  }
  return undefined;
});

const selectedStateItem = computed<ProjectedStateItem | undefined>(() => {
  const editor = props.axisEditorStore;
  if (selected.value || selectedBuffBar.value) return undefined;
  const stateId = editor.selectedStateItemId;
  if (!stateId) return undefined;
  const view = props.axisHelpers.projectTimelineView(
    project.value,
    props.axisStore.projectionResult,
    editor.customDurations,
    undefined,
    { showPermanentBuffs: editor.showPermanentBuffs },
  );
  for (const lane of view.byActor.values()) {
    const found = lane.states.find(item => item.id === stateId);
    if (found) return found;
  }
  return undefined;
});

const hasActiveSelection = computed(() => Boolean(
  selected.value || selectedBuffBar.value || selectedStateItem.value || props.axisEditorStore.selectedIds.length > 0,
));

const floatingInspectorOpen = computed(() => hasActiveSelection.value || props.axisEditorStore.overviewOpen);

function toggleOverviewInspector() {
  if (floatingInspectorOpen.value && !hasActiveSelection.value) {
    props.axisEditorStore.overviewOpen = false;
    return;
  }
  props.axisEditorStore.setSelection([]);
  selectedId.value = '';
  props.axisEditorStore.overviewOpen = true;
}

function closeFloatingInspector() {
  props.axisEditorStore.setSelection([]);
  selectedId.value = '';
  props.axisEditorStore.overviewOpen = false;
}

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

let statusHintTimer = 0;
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

const saveBadgeTooltip = computed(() => {
  const store = props.axisStore;
  const { enabled, intervalSeconds } = preferences.axisAutosave;
  const mins = Math.max(1, Math.round(intervalSeconds / 60));
  const policy = enabled
    ? `每 ${mins} 分钟自动保存至本地缓存，可在「设置」调整间隔`
    : '自动保存已关闭，可在「设置」重新开启';
  if (store.saveState === 'saved') return `项目文件已保存\n${policy}`;
  if (store.saveState === 'autosaved') return `最新更改已自动保存至本地缓存\n点击「保存轴」可导出或更新本地文件\n${policy}`;
  return `有未保存的更改\n${policy}`;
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
    { id: 'raw-json', label: '项目原始数据' },
  );
  return items;
});

function openAxisMoreMenu(event: MouseEvent) {
  const button = event.currentTarget as HTMLElement;
  const rect = button.getBoundingClientRect();
  axisMoreMenu.value = { x: Math.max(8, rect.right - 180), y: rect.bottom + 6 };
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
  else if (actionId === 'raw-json') rawProjectOpen.value = true;
}

function openTarget() {
  props.axisEditorStore.setLayerVisible('monster', true);
  props.axisEditorStore.setFocusLayer('monster');
  props.axisEditorStore.monsterEditorOpen = true;
}

function openTeamPicker() {
  props.axisEditorStore.teamPickerOpen = true;
}

function openObservationsDrawer() {
  props.axisEditorStore.openObservations('combat');
}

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
        addStateOverride(draft, {
          id: createdId,
          actor: edit.actor,
          stateKey: edit.stateKey,
          startMs: Math.max(0, Math.round(edit.startMs)),
          ...(edit.mode === 'interval' ? { endMs: Math.max(Math.round(edit.startMs) + 1, Math.round(edit.endMs ?? edit.startMs + 5000)) } : {}),
          value: edit.value,
        });
      }, { skipSpawn: true, skipBuffSpawn: true });
      if (createdId) {
        props.axisStore.actorId = edit.actor;
        props.axisStore.selectedId = '';
        props.axisEditorStore.selectStateItem(`state-override:${createdId}`);
      }
      props.axisEditorStore.statusHint = edit.mode === 'point' ? '已设定角色状态（从此刻起）' : '已设定角色状态（按时间段）';
    } else if (edit.kind === 'update') {
      props.axisStore.command(draft => {
        updateStateOverride(draft, edit.id, edit.patch);
      }, { skipSpawn: true, skipBuffSpawn: true });
    } else if (edit.kind === 'delete') {
      props.axisStore.command(draft => {
        removeStateOverride(draft, edit.id);
      }, { skipSpawn: true, skipBuffSpawn: true });
      props.axisEditorStore.clearStateItemSelection();
      props.axisEditorStore.statusHint = '已恢复自动推演（删除手动设定）';
    }
  } catch (cause) {
    showInspectorError(cause);
  }
}

function newAxis() {
  axisMoreMenu.value = null;
  const store = props.axisStore;
  if (store.dirty && (project.value.timeline.length > 0 || (project.value.buffs?.length ?? 0) > 0 || project.value.candidate.actors.length > 0)) {
    confirmNewAxisOpen.value = true;
    return;
  }
  confirmNewAxis();
}

function confirmNewAxis() {
  confirmNewAxisOpen.value = false;
  props.axisStore.createProject();
  props.axisEditorStore.resetProjectScopedState({ projectId: props.axisStore.project.id, resetCursor: true });
}

function batchContext(): TimelineBatchContext {
  const store = props.axisStore;
  const editor = props.axisEditorStore;
  return {
    project: store.project,
    selectedIds: editor.selectedIds,
    fallbackSelectedId: store.selectedId,
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    timing: store.project.timing,
    command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) =>
      store.command(edit, { alreadyExpanded: true, ...options }),
    setSelection: editor.setSelection,
    setSelectedId: (id: string) => { selectedId.value = id; },
  };
}

function runInspectorBatch(run: (ctx: TimelineBatchContext, helpers: WorkspaceAxisHelpers) => { status: string; message: string }) {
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
  const target = project.value.timeline.find(entry => entry.id === id);
  if (target) {
    editor.clearBuffBarSelection();
    selectedId.value = target.id;
    props.axisStore.actorId = target.actor;
    editor.setSelection([target.id]);
    editor.setCursor(target.timeMs);
    return;
  }
  const buff = project.value.buffs?.find(entry => entry.id === id);
  if (buff) {
    const view = props.axisHelpers.projectTimelineView(project.value, props.axisStore.projectionResult, editor.customDurations);
    const bar = [...view.byActor.values()]
      .flatMap(lane => lane.buffs)
      .find(entry => entry.isConfirmedRecord && entry.recordId === buff.id);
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
  if (keepSelection && project.value.timeline.some(entry => entry.id === prevSelectedId)) {
    selectedId.value = prevSelectedId;
    props.axisEditorStore.setSelection([prevSelectedId]);
  }
}

async function openProject() {
  if (!await props.axisStore.openNativeProject()) fileInput.value?.click();
}

async function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) await props.axisStore.inputFile(file);
  input.value = '';
}

function requestLeave(action: () => void): boolean {
  if (!candidateTeamDialog.value) return false;
  candidateTeamDialog.value.requestLeave(action);
  return true;
}

function closeCandidateTeam() {
  candidateTeamOpen.value = false;
}

defineExpose({ requestLeave, closeCandidateTeam });
</script>

<template>
  <section class="panel library-page axis-page" data-compact-surface="timeline" :aria-label="title">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar axis-unified-bar">
      <input
        v-model="axisName"
        class="axis-name-input"
        aria-label="轴名称"
        name="axis-name"
        autocomplete="off"
        maxlength="160"
        placeholder="未命名轴项目"
      >
      <StatusBadge
        class="axis-save-status"
        :label="saveBadgeText"
        :state="saveBadgeState"
        :tone="saveBadgeTone"
        :description="saveBadgeTooltip"
        :accessible-name="`保存状态：${saveBadgeText}`"
      />
      <span v-if="showBusyIndicator" class="library-page-status axis-status-hint" role="status">计算中…</span>
      <span v-else-if="axisStore.runState === '已取消'" class="library-page-status axis-status-hint" role="status">已取消</span>
      <span v-else-if="axisEditorStore.statusHint" class="library-page-status axis-status-hint" role="status" aria-live="polite" :title="axisEditorStore.statusHint">{{ axisEditorStore.statusHint }}</span>
      <div class="library-page-actions">
        <button class="ui-action soft" data-size="md" data-accent="hydro" title="从队伍库载入整支队伍" @click="openTeamPicker">
          从队伍载入
        </button>
        <button class="ui-action soft" data-size="md" title="创建新的空白时间轴项目" :disabled="axisStore.busy" @click="newAxis">
          新建轴
        </button>
        <button
          v-if="!narrow"
          class="ui-action soft axis-kbd-btn"
          data-size="md"
          aria-label="撤销"
          :title="`撤销${undoKey ? ` (${undoKey})` : ''}`"
          :disabled="!axisStore.canUndo"
          @click="axisStore.undo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 1 1 0 12h-3" /></svg>
          <kbd v-if="undoKey" class="axis-kbd" data-ui-badge="normal">{{ undoKey }}</kbd>
        </button>
        <button
          v-if="!narrow"
          class="ui-action soft axis-kbd-btn"
          data-size="md"
          aria-label="重做"
          :title="`重做${redoKey ? ` (${redoKey})` : ''}`"
          :disabled="!axisStore.canRedo"
          @click="axisStore.redo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 1 0 0 12h3" /></svg>
          <kbd v-if="redoKey" class="axis-kbd" data-ui-badge="normal">{{ redoKey }}</kbd>
        </button>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          :data-accent="floatingInspectorOpen && !hasActiveSelection ? 'anemo' : undefined"
          :aria-pressed="floatingInspectorOpen && !hasActiveSelection"
          title="打开或关闭悬浮轴概览与观测入口"
          @click="toggleOverviewInspector"
        >
          轴概览
        </button>
        <button v-if="showBusyIndicator" class="ui-action soft" data-size="md" @click="axisStore.cancelRun()">取消计算</button>
        <button class="ui-action" data-size="md" title="保存当前轴项目到本地文件" :disabled="axisStore.busy" @click="axisStore.saveProject()">保存轴</button>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          aria-haspopup="menu"
          :aria-expanded="Boolean(axisMoreMenu)"
          title="更多轴项目操作（打开本地文件、重新计算、恢复与原始数据）"
          @click="openAxisMoreMenu"
        >
          更多
        </button>
      </div>
    </header>
    <ContextMenu
      v-if="axisMoreMenu"
      :x="axisMoreMenu.x"
      :y="axisMoreMenu.y"
      label="更多轴项目操作"
      :options="axisMoreOptions"
      @close="axisMoreMenu = null"
      @select="handleAxisMoreSelect"
    />
    <input ref="fileInput" type="file" accept=".json,application/json" aria-label="导入轴项目文件" hidden @change="importFile">

    <WorkbenchDialog v-if="rawProjectOpen" title="项目原始数据" @close="rawProjectOpen = false">
      <pre class="axis-raw-json">{{ JSON.stringify(project, null, 2) }}</pre>
    </WorkbenchDialog>

    <ConfirmationDialog
      v-if="confirmNewAxisOpen"
      title="新建空白时间轴"
      confirm-label="丢弃并新建"
      @cancel="confirmNewAxisOpen = false"
      @confirm="confirmNewAxis"
    >
      <p>当前时间轴包含未保存的改动，新建空白轴将清空当前未保存内容。</p>
    </ConfirmationDialog>

    <TeamWorkspace
      v-if="candidateTeamOpen"
      ref="candidateTeamDialog"
      @close="candidateTeamOpen = false"
      @team-library="candidateTeamOpen = false; emit('navigate-team')"
    />

    <div class="axis-timeline">
      <section class="timeline-main library-section" aria-label="时间轴记录">
        <TimelineEditor
          @navigate-team="emit('navigate-team')"
          @navigate-settings="emit('navigate-settings')"
        />
      </section>
      <AxisRecordInspector
        v-if="floatingInspectorOpen"
        :key="inspectorRevision"
        :locked="selectedLocked"
        :busy="showBusyIndicator"
        :project="project"
        :result="result"
        :selected="selected"
        :selected-ids="axisEditorStore.selectedIds"
        :selected-result="selectedResult"
        :selected-buff-bar="selectedBuffBar"
        :selected-state-item="selectedStateItem"
        :selected-target="selectedTarget"
        :time-unit="axisEditorStore.timeUnit"
        :fps="axisEditorStore.fps"
        dock="floating"
        :collapsed="Boolean(axisEditorStore.dockCollapsed)"
        :initial-position="axisEditorStore.inspectorPosition"
        @toggle-collapse="axisEditorStore.toggleDockCollapsed()"
        @update-position="axisEditorStore.setInspectorPosition($event)"
        @close="closeFloatingInspector"
        @edit="(id, edit) => editInspectorRecords([id], edit)"
        @buff-edit="editInspectorBuff"
        @state-edit="editInspectorState"
        @move-time="(id, ms) => runInspectorBatch((ctx, h) => h.runMoveRecord(ctx, id, ms))"
        @remove="removeInspectorRecord"
        @batch-shift="ms => runInspectorBatch((ctx, h) => h.runBatchShiftSelection(ctx, ms))"
        @batch-clone="runInspectorBatch((ctx, h) => h.runBatchCloneSelection(ctx))"
        @batch-delete="runInspectorBatch((ctx, h) => h.runBatchDeleteSelection(ctx))"
        @batch-target="checked => editInspectorRecords(axisEditorStore.selectedIds, { field: 'target', value: checked })"
        @open-observations="openObservationsDrawer"
        @open-target="openTarget"
        @jump-record="jumpToRecord"
      />
    </div>

    <section v-if="result.diagnostics.length" class="library-section shell-diagnostics">
      <h2>条件与诊断</h2>
      <ul aria-label="计算诊断">
        <li v-for="diagnostic in result.diagnostics" :key="`${diagnostic.code}/${diagnostic.path}/${diagnostic.message}`">
          <strong>{{ diagnosticLabel(diagnostic.code) }}</strong>
          <details class="axis-details"><summary>技术详情</summary>{{ diagnostic.message }}<code>{{ diagnostic.code }} / {{ diagnostic.path }}</code></details>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.axis-save-status {
  padding-inline: 8px;
  font-size: var(--font-timeline-compact);
}

.axis-status-hint {
  max-width: min(100%, 28ch);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-timeline-compact);
}
</style>
