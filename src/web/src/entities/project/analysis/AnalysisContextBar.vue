<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AccountArtifact } from '../../account/model/account';
import type { AnalysisSourceKind, TimelineAnalysisScope } from './types';
import { damageNumber } from '../../../shared/lib/formula-tree';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../combat';
import { TIMELINE_MAX_MS, type TimelineDamageSelectionSummary, type TimelineTimeRange } from '../timeline';
import ArtifactSetSummary from '../../account/artifacts/ArtifactSetSummary.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  source?: AnalysisSourceKind;
  artifacts: readonly AccountArtifact[];
  roleName?: string;
  teamName?: string;
  working: boolean;
  selectedLabel: string;
  standaloneElementLabel?: string;
  criticalValue?: number | null;
  expectedValue?: number | null;
  damageVisual?: DamageNumberVisual;
  timelineScope?: TimelineAnalysisScope;
  timelineScopeCounts?: Readonly<Record<TimelineAnalysisScope, number>>;
  timelineSummary?: TimelineDamageSelectionSummary | null;
  timeRange?: TimelineTimeRange | null;
  timelineMaxMs?: number;
}>(), {
  source: 'calculator',
  timelineScope: 'all',
  timelineScopeCounts: undefined,
  timelineSummary: null,
  timeRange: null,
  timelineMaxMs: 0,
});

const emit = defineEmits<{
  'update:timelineScope': [scope: TimelineAnalysisScope];
  'update:timeRange': [range: TimelineTimeRange | null];
}>();

const isTimeline = computed(() => props.source === 'timeline');
const isMultiHit = computed(() => isTimeline.value && (props.timelineSummary?.hitCount ?? 0) > 1);
const maxRangeMs = computed(() => Math.min(
  TIMELINE_MAX_MS,
  Math.max(props.timelineMaxMs, props.timeRange?.endMs ?? 0, 1000),
));
const maxRangeSec = computed(() => Number((maxRangeMs.value / 1000).toFixed(2)));
const unifiedDps = computed(() => {
  const durationMs = props.timelineSummary?.durationMs;
  if (props.expectedValue != null && Number.isFinite(props.expectedValue) && durationMs != null && durationMs > 0) {
    return props.expectedValue / (durationMs / 1000);
  }
  return props.timelineSummary?.dps ?? null;
});

const scopeOptions = computed(() => {
  const counts = props.timelineScopeCounts;
  return [
    { value: 'selection', label: counts ? `框选 (${counts.selection})` : '框选' },
    { value: 'time-range', label: counts ? `区间 (${counts['time-range']})` : '区间' },
    { value: 'objective', label: counts ? `目标 (${counts.objective})` : '目标' },
    { value: 'all', label: counts ? `全轴 (${counts.all})` : '全轴' },
  ];
});

const startSecInput = ref('');
const endSecInput = ref('');

watch(
  () => [props.timeRange?.startMs, props.timeRange?.endMs] as const,
  ([startMs, endMs]) => {
    startSecInput.value = startMs != null ? (startMs / 1000).toFixed(2) : '';
    endSecInput.value = endMs != null ? (endMs / 1000).toFixed(2) : '';
  },
  { immediate: true },
);

function commitRangeInputs() {
  const startText = startSecInput.value.trim();
  const endText = endSecInput.value.trim();
  if (!startText || !endText) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  const startSec = Number(startText);
  const endSec = Number(endText);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  const startMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(startSec * 1000)));
  const endMs = Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(endSec * 1000)));
  if (endMs <= startMs) {
    startSecInput.value = props.timeRange ? (props.timeRange.startMs / 1000).toFixed(2) : '';
    endSecInput.value = props.timeRange ? (props.timeRange.endMs / 1000).toFixed(2) : '';
    return;
  }
  startSecInput.value = (startMs / 1000).toFixed(2);
  endSecInput.value = (endMs / 1000).toFixed(2);
  emit('update:timeRange', { startMs, endMs });
}
</script>

<template>
  <UiPanel class="an-context" :class="{ 'is-timeline': isTimeline }" aria-label="分析对象">
    <div class="context-identity">
      <ArtifactSetSummary
        v-if="!isTimeline"
        class="context-sets"
        :data-empty="!artifacts.length || undefined"
        :artifacts="artifacts"
        :size="48"
      />
      <div class="ui-stack" data-gap="sm">
        <div class="ui-cluster context-heading" data-gap="sm">
          <h2 class="context-role">{{ roleName || (isTimeline ? '未命名轴项目' : '未命名角色') }}</h2>
          <UiBadge v-if="teamName" tone="info" class="context-team">{{ teamName }}</UiBadge>
          <span v-if="working" class="library-page-status" role="status">计算中</span>
        </div>

        <div v-if="isTimeline" class="ui-cluster timeline-scope-row">
          <ChoiceGroup
            joined
            small
            tone="info"
            label="时间轴选区"
            :model-value="timelineScope"
            :options="scopeOptions"
            @update:model-value="emit('update:timelineScope', $event as TimelineAnalysisScope)"
          />
          <div v-if="timelineScope === 'time-range'" class="ui-cluster ui-tabular range-inputs" data-gap="sm">
            <UiField label="起点" inline unit="s" for-id="an-range-start" class="range-field">
              <input
                id="an-range-start"
                v-model="startSecInput"
                type="number"
                min="0"
                :max="maxRangeSec"
                step="0.1"
                aria-label="时间区间起点（秒）"
                @change="commitRangeInputs"
              >
            </UiField>
            <span class="range-sep" aria-hidden="true">–</span>
            <UiField label="终点" inline unit="s" for-id="an-range-end" class="range-field">
              <input
                id="an-range-end"
                v-model="endSecInput"
                type="number"
                min="0"
                :max="maxRangeSec"
                step="0.1"
                aria-label="时间区间终点（秒）"
                @change="commitRangeInputs"
              >
            </UiField>
          </div>
        </div>

        <p v-if="selectedLabel" class="ui-cluster context-target" data-gap="sm">
          {{ selectedLabel }}<template v-if="standaloneElementLabel">（{{ standaloneElementLabel }}）</template>
          <template v-if="isMultiHit && timelineSummary?.byActor.length">
            <UiBadge v-for="row in timelineSummary.byActor" :key="row.actorId" class="actor-chip">
              {{ row.actorName }} {{ row.hitCount }} 段
            </UiBadge>
          </template>
        </p>
      </div>
    </div>

    <dl v-if="isMultiHit" class="ui-tabular context-damages">
      <div class="damage-stat expected-stat">
        <dt>期望总伤</dt>
        <dd
          class="damage-expected-value"
          :title="expectedValue != null ? '精确值：' + damageNumber(expectedValue) : undefined"
        >{{ formatExpected(expectedValue) }}</dd>
      </div>
      <div v-if="unifiedDps != null" class="damage-stat expected-stat">
        <dt>{{ timelineScope === 'time-range' ? '区间 DPS' : '跨度 DPS' }}</dt>
        <dd class="damage-expected-value">{{ formatExpected(unifiedDps) }}/s</dd>
      </div>
    </dl>
    <dl v-else class="ui-tabular context-damages">
      <div class="damage-stat critical-stat">
        <dt class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</dt>
        <dd
          :class="criticalValue != null ? 'damage-number-styled' : undefined"
          v-bind="criticalValue != null ? damageVisualAttrs(damageVisual) : {}"
          :title="criticalValue != null ? '精确值：' + damageNumber(criticalValue) : undefined"
        >{{ formatCritical(criticalValue) }}</dd>
      </div>
      <div class="damage-stat expected-stat">
        <dt>期望伤害</dt>
        <dd
          class="damage-expected-value"
          :title="expectedValue != null ? '精确值：' + damageNumber(expectedValue) : undefined"
        >{{ formatExpected(expectedValue) }}</dd>
      </div>
    </dl>
  </UiPanel>
</template>
