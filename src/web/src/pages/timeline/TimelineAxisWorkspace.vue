<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import {
  useAxisWorkspacePage,
  type WorkspaceAxisHelpers,
} from '../../composables/timeline/use-axis-workspace-page';
import { diagnosticLabel } from '../../domain/shared/workbench-labels';
import type { TimelineTimeRange, useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import '../../styles/domain-timeline.css';

const AxisRecordInspector = defineAsyncComponent(() => import('../../components/timeline/inspector/AxisRecordInspector.vue'));
const TimelineEditor = defineAsyncComponent(() => import('../../components/timeline/editor/TimelineEditor.vue'));
const TeamWorkspace = defineAsyncComponent(() => import('../../components/account/characters/TeamWorkspace.vue'));

export type { WorkspaceAxisHelpers };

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
  'open-analysis': [target: 'analysis' | 'optimizer', payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
}>();

const {
  candidateTeamDialog,
  fileInput,
  candidateTeamOpen,
  confirmNewAxisOpen,
  axisMoreMenu,
  inspectorRevision,
  project,
  result,
  showBusyIndicator,
  axisName,
  selected,
  selectedResult,
  selectedTarget,
  selectedLocked,
  undoKey,
  redoKey,
  selectedBuffBar,
  selectedStateItem,
  onFieldActorId,
  floatingInspectorOpen,
  toggleFloatingInspector,
  closeFloatingInspector,
  selectCursorBuff,
  saveBadgeText,
  saveBadgeState,
  saveBadgeTone,
  saveBadgeTooltip,
  axisMoreOptions,
  openAxisMoreMenu,
  handleAxisMoreSelect,
  openTeamPicker,
  editInspectorRecords,
  editInspectorBuff,
  editInspectorState,
  newAxis,
  confirmNewAxis,
  runInspectorBatch,
  jumpToRecord,
  removeInspectorRecord,
  importFile,
  selectRangeDamages,
  requestLeave,
  closeCandidateTeam,
} = useAxisWorkspacePage(props);

defineExpose({ requestLeave, closeCandidateTeam });
</script>

<template>
  <WorkspacePageLayout variant="canvas" compact-surface="timeline" class="axis-page" :label="title">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead axis-unified-bar">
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
      </div>
      <div class="library-page-actions axis-unified-bar">
        <button class="ui-action soft" data-size="md" data-accent="hydro" title="从队伍库载入整支队伍" @click="openTeamPicker">
          从队伍载入
        </button>
        <button
          v-if="!narrow"
          class="ui-action soft axis-icon-btn"
          data-size="md"
          aria-label="撤销"
          :title="`撤销${undoKey ? ` (${undoKey})` : ''}`"
          :disabled="!axisStore.canUndo"
          @click="axisStore.undo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 1 1 0 12h-3" /></svg>
        </button>
        <button
          v-if="!narrow"
          class="ui-action soft axis-icon-btn"
          data-size="md"
          aria-label="重做"
          :title="`重做${redoKey ? ` (${redoKey})` : ''}`"
          :disabled="!axisStore.canRedo"
          @click="axisStore.redo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 1 0 0 12h3" /></svg>
        </button>
        <button
          type="button"
          class="ui-action soft axis-float-toggle"
          data-size="md"
          :aria-pressed="floatingInspectorOpen"
          title="打开或关闭悬浮详情窗"
          @click="toggleFloatingInspector"
        >
          开关浮窗
        </button>
        <button v-if="showBusyIndicator" class="ui-action soft" data-size="md" @click="axisStore.cancelRun()">取消计算</button>
        <button
          class="ui-action soft"
          data-size="md"
          data-accent="electro"
          title="创建新的空白时间轴项目"
          :disabled="axisStore.busy"
          @click="newAxis"
        >
          新建轴
        </button>
        <button class="ui-action" data-size="md" title="保存当前轴项目到本地文件" :disabled="axisStore.busy" @click="axisStore.saveProject()">保存轴</button>
        <button
          type="button"
          class="ui-action soft"
          data-size="md"
          aria-haspopup="menu"
          :aria-expanded="Boolean(axisMoreMenu)"
          title="更多轴项目操作（打开本地文件、调整队伍、重新计算与恢复）"
          @click="openAxisMoreMenu"
        >
          更多
        </button>
      </div>
    </template>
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
          @open-analysis="(target, payload) => emit('open-analysis', target, payload)"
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
        :time-range="axisEditorStore.timeRange"
        :selected-target="selectedTarget"
        :cursor-ms="axisEditorStore.cursorMs"
        :actor-id="axisStore.actorId"
        :on-field-actor-id="onFieldActorId"
        :focus-layer="axisEditorStore.focusLayer"
        :focus-global-buffs="axisEditorStore.focusGlobalBuffs"
        :custom-durations="axisEditorStore.customDurations"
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
        @jump-record="jumpToRecord"
        @select-buff="selectCursorBuff"
        @open-analysis="payload => emit('open-analysis', 'analysis', payload)"
        @open-optimizer="payload => emit('open-analysis', 'optimizer', payload)"
        @select-range-damages="selectRangeDamages"
        @clear-time-range="axisEditorStore.clearTimeRange()"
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
  </WorkspacePageLayout>
</template>
