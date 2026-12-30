<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import ContextMenu from '../../shared/overlays/ContextMenu.vue';
import UnsavedChangesDialog from '../../shared/overlays/UnsavedChangesDialog.vue';
import UiStatusBadge from '../../shared/ui/UiStatusBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import { useTimelineWorkspacePage } from './composables/use-timeline-workspace-page';
import { diagnosticLabel } from '../../shared/lib/workbench-labels';
import type { TimelineTimeRange } from '../../entities/project/timeline';

const TimelineRecordInspector = defineAsyncComponent(() => import('./inspector/TimelineRecordInspector.vue'));
const TimelineEditor = defineAsyncComponent(() => import('./editor/TimelineEditor.vue'));
const TeamWorkspace = defineAsyncComponent(() => import('./candidate-team/TeamWorkspace.vue'));
const SavedTimelineList = defineAsyncComponent(() => import('../../entities/project/ui/SavedTimelineList.vue'));

const props = defineProps<{
  narrow: boolean;
  title: string;
}>();

const emit = defineEmits<{
  'navigate-team': [];
  'navigate-settings': [];
  'open-analysis': [target: 'analysis' | 'optimizer', payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
}>();

const {
  accountStore,
  axisStore,
  axisEditorStore,
  candidateTeamDialog,
  fileInput,
  candidateTeamOpen,
  timelineListOpen,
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
  handleOpenSavedTimeline,
  switchGuard,
  openTeamPicker,
  editInspectorRecords,
  editInspectorBuff,
  editInspectorState,
  newAxis,
  moveInspectorRecord,
  shiftInspectorSelection,
  cloneInspectorSelection,
  deleteInspectorSelection,
  jumpToRecord,
  removeInspectorRecord,
  importFile,
  selectRangeDamages,
  requestLeave,
  closeCandidateTeam,
} = useTimelineWorkspacePage(props);

defineExpose({ requestLeave, closeCandidateTeam });
</script>

<template>
  <WorkspacePageLayout variant="canvas" compact-surface="timeline" class="axis-page" data-density="compact" :label="title">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead ui-cluster axis-unified-bar">
        <UiButton
          variant="soft"
          size="md"
          tone="info"
          aria-haspopup="dialog"
          title="查看并打开本机已保存的时间轴"
          @click="timelineListOpen = true"
        >
          轴列表
        </UiButton>
        <input
          v-model="axisName"
          class="axis-name-input"
          aria-label="轴名称"
          name="axis-name"
          autocomplete="off"
          maxlength="160"
          placeholder="未命名轴项目"
        >
        <UiStatusBadge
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
      <div class="library-page-actions ui-cluster axis-unified-bar">
        <UiButton variant="soft" size="md" tone="info" title="从队伍库载入整支队伍" @click="openTeamPicker">
          从队伍载入
        </UiButton>
        <UiButton
          v-if="!narrow"
          variant="soft"
          size="md"
          class="axis-icon-btn"
          aria-label="撤销"
          :title="`撤销${undoKey ? ` (${undoKey})` : ''}`"
          :disabled="!axisStore.canUndo"
          @click="axisStore.undo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 1 1 0 12h-3" /></svg>
        </UiButton>
        <UiButton
          v-if="!narrow"
          variant="soft"
          size="md"
          class="axis-icon-btn"
          aria-label="重做"
          :title="`重做${redoKey ? ` (${redoKey})` : ''}`"
          :disabled="!axisStore.canRedo"
          @click="axisStore.redo()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 1 0 0 12h3" /></svg>
        </UiButton>
        <UiButton
          variant="soft"
          size="md"
          class="axis-float-toggle"
          :pressed="floatingInspectorOpen"
          title="打开或关闭悬浮详情窗"
          @click="toggleFloatingInspector"
        >
          开关浮窗
        </UiButton>
        <UiButton v-if="showBusyIndicator" variant="soft" size="md" @click="axisStore.cancelRun()">取消计算</UiButton>
        <UiButton
          variant="soft"
          size="md"
          tone="special"
          title="创建新的空白时间轴项目"
          :disabled="axisStore.busy"
          @click="newAxis"
        >
          新建轴
        </UiButton>
        <UiButton size="md" title="保存当前时间轴到本机轴列表" :disabled="axisStore.busy" @click="axisStore.saveToLibrary()">保存轴</UiButton>
        <UiButton
          variant="soft"
          size="md"
          aria-haspopup="menu"
          :aria-expanded="Boolean(axisMoreMenu)"
          title="更多轴项目操作（导入/导出轴文件、调整队伍与重新计算）"
          @click="openAxisMoreMenu"
        >
          更多
        </UiButton>
      </div>
    </template>
    <ContextMenu
      v-if="axisMoreMenu"
      compact
      :x="axisMoreMenu.x"
      :y="axisMoreMenu.y"
      label="更多轴项目操作"
      :options="axisMoreOptions"
      @close="axisMoreMenu = null"
      @select="handleAxisMoreSelect"
    />
    <input ref="fileInput" type="file" accept=".json,application/json" aria-label="导入轴项目文件" hidden @change="importFile">

    <SavedTimelineList
      v-if="timelineListOpen"
      :account-id="accountStore.account.id"
      @close="timelineListOpen = false"
      @open="handleOpenSavedTimeline"
      @deleted="axisStore.clearSavedTimelineLink"
    />

    <UnsavedChangesDialog
      v-if="switchGuard.discardOpen.value"
      :busy="switchGuard.saving.value"
      @continue="switchGuard.cancelDiscard"
      @discard="switchGuard.discardChanges"
      @save="switchGuard.saveAndLeave(() => axisStore.saveToLibrary())"
    />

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
      <TimelineRecordInspector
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
        @move-time="moveInspectorRecord"
        @remove="removeInspectorRecord"
        @batch-shift="shiftInspectorSelection"
        @batch-clone="cloneInspectorSelection"
        @batch-delete="deleteInspectorSelection"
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
