<script setup lang="ts">
import { resolveDamageRecordIdsInRange, resolveSelectedDamageRecordIds } from '@leyline/engine';
import { computed, ref, useId, watch } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import { formatExpected } from '../../../entities/combat';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineTime,
  parseCursorInputValue,
  summarizeTimelineDamageSelection,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../../entities/project/timeline';
import type { TimelineTimeRange } from '../../../entities/project/timeline';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiCard from '../../../shared/ui/UiCard.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  mode?: 'selection' | 'time-range';
  project: Project;
  result?: EvaluationResult;
  selectedIds?: readonly string[];
  damageCount?: number;
  timeRange?: TimelineTimeRange | null;
  timeUnit?: TimeUnit;
  fps?: number;
  dock?: 'bottom' | 'right' | 'floating';
}>(), {
  mode: 'selection',
  result: undefined,
  selectedIds: () => [],
  damageCount: 0,
  timeRange: null,
  timeUnit: 's',
  fps: 60,
  dock: 'floating',
});

const emit = defineEmits<{
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
  'open-analysis': [payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
  'open-optimizer': [payload: { scope: 'selection' | 'time-range'; recordIds: string[]; timeRange?: TimelineTimeRange }];
  'select-range-damages': [recordIds: string[]];
  'clear-time-range': [];
}>();

const shiftInputId = useId();
const shiftStepMs = ref(100);
const unitName = computed(() => timeUnitLabel(props.timeUnit));
const stepAttr = computed(() => cursorInputStep(props.timeUnit));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));
const shiftInput = ref(formatCursorInputValue(shiftStepMs.value, props.timeUnit, props.fps));

watch(() => [props.timeUnit, props.fps] as const, ([unit, fps]) => {
  shiftInput.value = formatCursorInputValue(shiftStepMs.value, unit, fps);
});

const damageSummary = computed(() => {
  if (props.mode === 'time-range') {
    if (!props.timeRange || props.timeRange.endMs <= props.timeRange.startMs) return null;
    const ids = resolveDamageRecordIdsInRange(props.project, props.timeRange);
    return summarizeTimelineDamageSelection(props.project, props.result, ids, { timeRange: props.timeRange });
  }
  const ids = resolveSelectedDamageRecordIds(props.project, props.selectedIds);
  if (!ids.length) return null;
  return summarizeTimelineDamageSelection(props.project, props.result, ids);
});

const hasDamages = computed(() => (damageSummary.value?.hitCount ?? props.damageCount) > 0);
const actionPayload = computed(() => {
  const ids = damageSummary.value?.recordIds ?? [];
  return props.mode === 'time-range' && props.timeRange
    ? { scope: 'time-range' as const, recordIds: ids, timeRange: { ...props.timeRange } }
    : { scope: 'selection' as const, recordIds: ids };
});
const rangeSpanLabel = computed(() => {
  const range = props.timeRange;
  if (!range || range.endMs <= range.startMs) return '';
  return `跨度 ${formatTimelineTime(range.endMs - range.startMs, props.timeUnit, props.fps)}`;
});

function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  return `${(share * 100).toFixed(1)}%`;
}

function updateShiftInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(val) || val <= 0) {
    shiftInput.value = formatCursorInputValue(shiftStepMs.value, props.timeUnit, props.fps);
    return;
  }
  shiftStepMs.value = Math.max(1, parseCursorInputValue(val, props.timeUnit, props.fps));
  shiftInput.value = formatCursorInputValue(shiftStepMs.value, props.timeUnit, props.fps);
}

function shiftBy(sign: -1 | 1) {
  const parsed = Number(shiftInput.value);
  const deltaMs = Number.isFinite(parsed) && parsed > 0
    ? Math.max(1, parseCursorInputValue(parsed, props.timeUnit, props.fps))
    : shiftStepMs.value;
  emit('batch-shift', sign * deltaMs);
}
</script>

<template>
  <div class="ui-stack" data-gap="md">
    <UiPanel
      v-if="mode === 'time-range' || hasDamages"
      as="section"
      surface="base"
      class="selection-summary-card"
      aria-label="选区伤害汇总"
    >
      <div v-if="mode === 'time-range' && rangeSpanLabel" class="ui-split" data-gap="sm">
        <span class="range-text ui-tabular">{{ rangeSpanLabel }}</span>
        <div class="ui-cluster" data-gap="sm">
          <UiButton
            v-if="hasDamages"
            variant="soft"
            tone="info"
            size="sm"
            @click="damageSummary && emit('select-range-damages', damageSummary.recordIds)"
          >选中伤害</UiButton>
          <UiButton
            variant="soft"
            tone="danger"
            size="sm"
            @click="emit('clear-time-range')"
          >清除区间</UiButton>
        </div>
      </div>

      <div v-if="damageSummary && damageSummary.hitCount > 0" class="ui-auto-grid summary-metrics" data-gap="sm">
        <UiCard surface="raised" padding="sm" class="metric-cell ui-tabular">
          <span>期望总伤</span>
          <strong>{{ damageSummary.knownCount > 0 ? formatExpected(damageSummary.totalExpectedDamage) : '—' }}</strong>
        </UiCard>
        <UiCard surface="raised" padding="sm" class="metric-cell ui-tabular">
          <span>伤害段数</span>
          <strong>{{ damageSummary.knownCount < damageSummary.hitCount ? `${damageSummary.knownCount}/${damageSummary.hitCount} 段有效` : `${damageSummary.hitCount} 段` }}</strong>
        </UiCard>
        <UiCard v-if="damageSummary.dps != null" surface="raised" padding="sm" class="metric-cell ui-tabular">
          <span>{{ mode === 'time-range' ? '区间 DPS' : '跨度 DPS' }}</span>
          <strong>{{ formatExpected(damageSummary.dps) }}/s</strong>
        </UiCard>
      </div>
      <UiBanner v-else-if="mode === 'time-range'" variant="empty" as="p" class="summary-empty">当前区间内没有伤害点</UiBanner>

      <ul v-if="damageSummary && damageSummary.byActor.length > 0" class="ui-plain-list ui-tabular actor-share-list" aria-label="分角色期望占比">
        <li v-for="row in damageSummary.byActor" :key="row.actorId" class="actor-share-row">
          <span class="ui-truncate actor-name">{{ row.actorName }}</span>
          <span class="actor-hits">{{ row.hitCount }} 段</span>
          <span class="actor-bar" aria-hidden="true">
            <i :style="{ width: `${row.share > 0 ? Math.max(2, Math.min(100, row.share * 100)) : 0}%` }" />
          </span>
          <strong class="actor-dmg">{{ row.knownCount > 0 ? formatExpected(row.expectedDamage) : '—' }}</strong>
          <span class="actor-pct">{{ row.knownCount > 0 ? formatShare(row.share) : '—' }}</span>
        </li>
      </ul>

      <div v-if="hasDamages" class="axis-two-col">
        <UiButton variant="solid" tone="primary" size="md" @click="emit('open-analysis', actionPayload)">
          转到伤害分析
        </UiButton>
        <UiButton variant="soft" tone="primary" size="md" @click="emit('open-optimizer', actionPayload)">
          转到圣遗物优化
        </UiButton>
      </div>
    </UiPanel>

    <div v-if="mode === 'selection'" class="axis-dock-grid" :class="`dock-${dock}`">
      <div class="axis-dock-col">
        <UiField :for-id="shiftInputId" :label="`平移步长（${unitName}）`">
          <input
            :id="shiftInputId"
            v-model="shiftInput"
            class="axis-compact-input"
            type="number"
            :min="minPositive"
            :step="stepAttr"
            @change="updateShiftInput"
          >
        </UiField>
        <div class="axis-two-col">
          <UiButton variant="soft" tone="info" size="md" @click="shiftBy(-1)">提前</UiButton>
          <UiButton variant="soft" tone="info" size="md" @click="shiftBy(1)">延后</UiButton>
        </div>
      </div>
      <div class="axis-dock-col">
        <div v-if="damageCount > 0" class="axis-two-col">
          <UiButton variant="soft" tone="primary" size="md" @click="emit('batch-target', true)">计入目标</UiButton>
          <UiButton variant="soft" tone="primary" size="md" @click="emit('batch-target', false)">移出目标</UiButton>
        </div>
        <div class="axis-two-col">
          <UiButton variant="soft" tone="primary" size="md" @click="emit('batch-clone')">克隆选区</UiButton>
          <UiButton variant="soft" tone="danger" size="md" @click="emit('batch-delete')">删除选区</UiButton>
        </div>
      </div>
    </div>
  </div>
</template>
