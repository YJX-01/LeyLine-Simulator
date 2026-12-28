<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import AnalysisContextBar from './AnalysisContextBar.vue';
import type { AnalysisSourceKind } from './types';
import type { AnalysisTargetContext } from './use-analysis-target-context';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const SavedDamageList = defineAsyncComponent(() => import('../ui/SavedDamageList.vue'));

interface AnalysisSourceOption {
  value: string;
  label: string;
  title?: string;
}

const DEFAULT_SOURCE_OPTIONS: AnalysisSourceOption[] = [
  { value: 'calculator', label: '静态计算器' },
  { value: 'timeline', label: '时间轴' },
];

const props = withDefaults(defineProps<{
  context: AnalysisTargetContext;
  sourceLabel?: string;
  sourceOptions?: AnalysisSourceOption[];
  savedLabel?: string;
  savedTitle?: string;
  syncLabel?: string;
  syncTitle?: string;
  showSavedInTimeline?: boolean;
  emptyTargetNoun?: string;
}>(), {
  sourceLabel: '分析来源',
  sourceOptions: () => DEFAULT_SOURCE_OPTIONS,
  savedLabel: '已存伤害',
  savedTitle: undefined,
  syncLabel: '同步计算器',
  syncTitle: undefined,
  showSavedInTimeline: true,
  emptyTargetNoun: '分析',
});

const emit = defineEmits<{
  'navigate-calculator': [];
  'navigate-timeline': [];
}>();

const isTimeline = computed(() => props.context.isTimelineSource.value);
const showInitialLoading = computed(() =>
  !isTimeline.value && props.context.loadingSaved.value && !props.context.activeDocument.value,
);
const showContextBar = computed(() =>
  isTimeline.value
    ? Boolean(props.context.axisStore.value)
    : props.context.hasAnalyzableTarget.value,
);
const showSavedButton = computed(() => props.showSavedInTimeline || !isTimeline.value);
const showSyncButton = computed(() =>
  showSavedButton.value && props.context.isViewingSaved.value && Boolean(props.context.liveSnapshot.value),
);
const emptyTitle = computed(() => {
  if (isTimeline.value) {
    return props.context.axisStore.value
      ? `当前选区暂无可${props.emptyTargetNoun}的伤害`
      : '请先在时间轴中排轴或打开轴项目';
  }
  return props.context.activeDocument.value
    ? '请先选择伤害目标'
    : `暂无可${props.emptyTargetNoun}的伤害`;
});
const navigateLabel = computed(() => (isTimeline.value ? '前往时间轴' : '前往伤害计算'));

function openSavedPicker() {
  props.context.setSavedPickerOpen(true);
}

function closeSavedPicker() {
  props.context.setSavedPickerOpen(false);
}

function navigatePrimary() {
  if (isTimeline.value) emit('navigate-timeline');
  else emit('navigate-calculator');
}
</script>

<template>
  <header class="library-page-toolbar workspace-page-toolbar">
    <div class="workspace-page-toolbar-lead">
      <ChoiceGroup
        joined
        small
        tone="primary"
        :label="sourceLabel"
        :model-value="context.analysisSource.value"
        :options="sourceOptions"
        @update:model-value="context.setAnalysisSource($event as AnalysisSourceKind)"
      />
      <span v-if="context.isViewingSaved.value" class="library-page-status">已存伤害快照</span>
    </div>
    <div class="library-page-actions">
      <slot name="toolbar-actions" />
      <UiButton
        v-if="showSyncButton"
        variant="soft"
        tone="primary"
        size="md"
        :title="syncTitle"
        @click="context.syncWithCalculator"
      >{{ syncLabel }}</UiButton>
      <UiButton
        v-if="showSavedButton"
        variant="soft"
        tone="info"
        size="md"
        aria-haspopup="dialog"
        :title="savedTitle"
        @click="openSavedPicker"
      >{{ savedLabel }}</UiButton>
      <UiButton
        tone="primary"
        variant="solid"
        size="md"
        @click="navigatePrimary"
      >{{ navigateLabel }}</UiButton>
    </div>
  </header>

  <div v-if="$slots.status" class="workspace-page-status">
    <slot name="status" />
  </div>

  <p v-if="showInitialLoading" class="library-page-status" role="status">正在读取…</p>

  <template v-else>
    <AnalysisContextBar
      v-if="showContextBar"
      :source="isTimeline ? 'timeline' : 'calculator'"
      :artifacts="context.artifacts.value"
      :role-name="context.activeRoleName.value"
      :team-name="context.activeTeamName.value"
      :working="context.activeWorking.value"
      :selected-label="context.activeSelectedLabel.value"
      :standalone-element-label="context.standaloneElementLabel.value"
      :critical-value="context.activeCriticalDisplayValue.value"
      :expected-value="context.activeExpectedDisplayValue.value"
      :damage-visual="context.activeDamageVisual.value"
      :timeline-scope="isTimeline ? context.timelineScope.value : undefined"
      :timeline-scope-counts="isTimeline ? context.timelineScopeCounts.value : undefined"
      :timeline-summary="isTimeline ? context.timelineSummary.value : undefined"
      :time-range="isTimeline ? context.activeTimeRange.value : undefined"
      :timeline-max-ms="isTimeline ? context.timelineDurationBoundsMs.value : undefined"
      @update:timeline-scope="context.setTimelineScope"
      @update:time-range="context.updateTimelineRange"
    />

    <LibraryEmptyState
      v-if="!context.hasAnalyzableTarget.value"
      :title="emptyTitle"
      :action="navigateLabel"
      @action="navigatePrimary"
    >
      <slot name="empty-actions" />
    </LibraryEmptyState>

    <slot v-else />
  </template>

  <SavedDamageList
    v-if="context.savedPickerOpen.value"
    :account-id="context.account.account.id"
    @close="closeSavedPicker"
    @open="context.openSavedDamage"
    @deleted="context.onSavedDeleted"
  />

  <slot name="dialogs" />
</template>
