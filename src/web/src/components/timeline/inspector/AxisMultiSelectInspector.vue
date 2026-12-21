<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EvaluationResult, Project } from '@leyline/schema';
import { formatExpected } from '../../../domain/calculator';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineTime,
  parseCursorInputValue,
  resolveDamageRecordIdsInRange,
  resolveSelectedDamageRecordIds,
  summarizeTimelineDamageSelection,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../../domain/timeline';
import type { TimelineTimeRange } from '../../../stores/axis/axis-editor';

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
  <div class="multi-inspector-stack">
    <section v-if="mode === 'time-range' || hasDamages" class="selection-summary-card" aria-label="选区伤害汇总">
      <div v-if="mode === 'time-range' && rangeSpanLabel" class="range-head-row">
        <span class="range-text">{{ rangeSpanLabel }}</span>
        <div class="range-head-actions">
          <button
            v-if="hasDamages"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="hydro"
            @click="damageSummary && emit('select-range-damages', damageSummary.recordIds)"
          >选中伤害</button>
          <button
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="pyro"
            @click="emit('clear-time-range')"
          >清除区间</button>
        </div>
      </div>

      <div v-if="damageSummary && damageSummary.hitCount > 0" class="summary-metrics">
        <div class="metric-cell">
          <span>期望总伤</span>
          <strong>{{ damageSummary.knownCount > 0 ? formatExpected(damageSummary.totalExpectedDamage) : '—' }}</strong>
        </div>
        <div class="metric-cell">
          <span>伤害段数</span>
          <strong>{{ damageSummary.knownCount < damageSummary.hitCount ? `${damageSummary.knownCount}/${damageSummary.hitCount} 段有效` : `${damageSummary.hitCount} 段` }}</strong>
        </div>
        <div v-if="damageSummary.dps != null" class="metric-cell">
          <span>{{ mode === 'time-range' ? '区间 DPS' : '跨度 DPS' }}</span>
          <strong>{{ formatExpected(damageSummary.dps) }}/s</strong>
        </div>
      </div>
      <p v-else-if="mode === 'time-range'" class="summary-empty">当前区间内没有伤害点</p>

      <ul v-if="damageSummary && damageSummary.byActor.length > 0" class="actor-share-list" aria-label="分角色期望占比">
        <li v-for="row in damageSummary.byActor" :key="row.actorId" class="actor-share-row">
          <span class="actor-name">{{ row.actorName }}</span>
          <span class="actor-hits">{{ row.hitCount }} 段</span>
          <span class="actor-bar" aria-hidden="true">
            <i :style="{ width: `${row.share > 0 ? Math.max(2, Math.min(100, row.share * 100)) : 0}%` }" />
          </span>
          <strong class="actor-dmg">{{ row.knownCount > 0 ? formatExpected(row.expectedDamage) : '—' }}</strong>
          <span class="actor-pct">{{ row.knownCount > 0 ? formatShare(row.share) : '—' }}</span>
        </li>
      </ul>

      <div v-if="hasDamages" class="axis-two-col">
        <button type="button" class="ui-action" data-size="md" data-accent="anemo" @click="emit('open-analysis', actionPayload)">
          转到伤害分析
        </button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="anemo" @click="emit('open-optimizer', actionPayload)">
          转到圣遗物优化
        </button>
      </div>
    </section>

    <div v-if="mode === 'selection'" class="axis-dock-grid" :class="`dock-${dock}`">
      <div class="axis-dock-col">
        <label>
          平移步长（{{ unitName }}）
          <input
            v-model="shiftInput"
            class="axis-compact-input"
            type="number"
            :min="minPositive"
            :step="stepAttr"
            @change="updateShiftInput"
          >
        </label>
        <div class="axis-two-col">
          <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="shiftBy(-1)">提前</button>
          <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="shiftBy(1)">延后</button>
        </div>
      </div>
      <div class="axis-dock-col">
        <div v-if="damageCount > 0" class="axis-two-col">
          <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', true)">计入目标</button>
          <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', false)">移出目标</button>
        </div>
        <div class="axis-two-col">
          <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-clone')">克隆选区</button>
          <button type="button" class="ui-action soft" data-size="md" data-accent="pyro" @click="emit('batch-delete')">删除选区</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.multi-inspector-stack {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.selection-summary-card {
  display: grid;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.range-head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.range-text {
  font-weight: 700;
  color: var(--element-hydro-deep);
  font-variant-numeric: tabular-nums;
}

.range-head-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}

.summary-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.metric-cell {
  display: grid;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid var(--neutral-line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
}

.metric-cell span {
  color: var(--muted);
  font-size: var(--font-timeline-compact);
}

.metric-cell strong {
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.summary-empty {
  margin: 0;
  color: var(--muted);
}

.actor-share-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}

.actor-share-row {
  display: grid;
  grid-template-columns: minmax(52px, auto) auto minmax(44px, 1fr) auto 44px;
  align-items: center;
  gap: 6px;
}

.actor-name {
  font-weight: 600;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actor-hits,
.actor-pct {
  color: var(--muted);
  text-align: right;
  white-space: nowrap;
}

.actor-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--neutral-line);
  overflow: hidden;
}

.actor-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--element-anemo-primary);
}

.actor-dmg {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}

label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
  min-width: 0;
}
</style>
