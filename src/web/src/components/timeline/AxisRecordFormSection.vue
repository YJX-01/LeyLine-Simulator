<script setup lang="ts">
import { computed } from 'vue';
import type { Project } from '@leyline/schema';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineTime,
  parseCursorInputValue,
  stripSeparatorDot,
  timelineInputMax,
  timeUnitLabel,
  type editableRecordDefinitions,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../domain/timeline';
import { definitionLabel } from '../../domain/shared/workbench-labels';
import ChoiceGroup from '../ui/ChoiceGroup.vue';

export interface ActionTimingSummary {
  windupMs: number;
  timingSource: 'measured' | 'override' | 'estimated';
}

const props = withDefaults(defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  diagnosis?: TimelineDamageDiagnosis | null;
  actionTiming?: ActionTimingSummary | null;
  definitions?: ReturnType<typeof editableRecordDefinitions>;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
}>(), {
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'move-time': [timeMs: number];
}>();

const isDamage = computed(() => props.selected.kind === 'damage' && Boolean(props.diagnosis));
const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const formattedTime = computed(() => formatCursorInputValue(props.selected.timeMs, props.timeUnit, props.fps));
const formattedWindupPlaceholder = computed(() =>
  props.actionTiming ? formatCursorInputValue(props.actionTiming.windupMs, props.timeUnit, props.fps) : '',
);
const formattedDurationOverride = computed(() =>
  props.selected.durationOverrideMs !== undefined
    ? formatCursorInputValue(props.selected.durationOverrideMs, props.timeUnit, props.fps)
    : '',
);

const critOptions = [
  { value: 'expected', label: '期望' },
  { value: 'critical', label: '暴击' },
  { value: 'noncritical', label: '未暴击' },
];
const critValue = computed(() => props.selected.damage?.crit ?? 'expected');

function cleanText(value: string): string {
  return stripSeparatorDot(value);
}

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
}

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function updateTime(event: Event) {
  const val = parseInputNumber(event);
  if (!Number.isFinite(val) || val < 0) return;
  emit('move-time', parseCursorInputValue(val, props.timeUnit, props.fps));
}

function updateOrder(event: Event) {
  const val = parseInputNumber(event);
  if (!Number.isInteger(val) || val < 0) return;
  submit({ field: 'order', value: val });
}

function updateDurationOverride(event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    submit({ field: 'durationOverrideMs', value: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) return;
  submit({ field: 'durationOverrideMs', value: parseCursorInputValue(val, props.timeUnit, props.fps) });
}

function changeCrit(value: string | number | (string | number)[]) {
  if (typeof value !== 'string') return;
  if (value === 'critical' || value === 'noncritical' || value === 'expected') {
    submit({ field: 'crit', value });
  }
}

function handleHitOrdinalChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  submit({ field: 'hitOrdinal', value: raw ? Number(raw) : undefined });
}

function handleCaptureRecordChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  if (raw === '__unset__') {
    submit({ field: 'capture', recordId: undefined, phase: null });
    return;
  }
  if (raw === '__null__') {
    submit({ field: 'capture', recordId: null, phase: null });
    return;
  }
  submit({ field: 'capture', recordId: raw, phase: props.selected.damage?.capture?.phase ?? 'after' });
}

function handleCapturePhaseChange(event: Event) {
  const raw = (event.target as HTMLSelectElement).value;
  const recordId = props.selected.damage?.capture?.recordId;
  if (!recordId) return;
  submit({ field: 'capture', recordId, phase: raw === 'before' ? 'before' : 'after' });
}
</script>

<template>
  <fieldset class="axis-dock-col edit-fields" :disabled="locked">
    <legend class="axis-sr-only">记录参数</legend>

    <div v-if="isDamage" :class="selected.damage ? 'damage-primary-grid' : 'axis-two-col'">
      <label>
        命中时刻（{{ unitName }}）
        <input
          class="axis-compact-input"
          :aria-label="`命中时刻（${unitName}）`"
          type="number"
          min="0"
          :max="timeMax"
          :step="timeStep"
          :value="formattedTime"
          @change="updateTime"
        >
      </label>
      <label>
        同刻顺序
        <input class="axis-compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
      </label>
      <div v-if="selected.damage" class="field-group">
        <span class="field-label">暴击记录</span>
        <ChoiceGroup
          joined
          small
          class="crit-record-group"
          label="暴击记录"
          tone="anemo"
          :model-value="critValue"
          :options="critOptions"
          :disabled="locked"
          @update:model-value="changeCrit"
        />
      </div>
    </div>

    <div v-else :class="actionTiming ? 'record-primary-grid' : 'axis-two-col'">
      <label>
        开始时刻（{{ unitName }}）
        <input
          class="axis-compact-input"
          :aria-label="`开始时刻（${unitName}）`"
          type="number"
          min="0"
          :max="timeMax"
          :step="timeStep"
          :value="formattedTime"
          @change="updateTime"
        >
      </label>
      <label>
        同刻顺序
        <input class="axis-compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
      </label>
      <label v-if="actionTiming">
        前摇覆写（{{ unitName }}）
        <input
          class="axis-compact-input"
          :aria-label="`前摇覆写（${unitName}）`"
          type="number"
          min="0"
          :max="timeMax"
          :step="timeStep"
          :placeholder="formattedWindupPlaceholder"
          :value="formattedDurationOverride"
          @change="updateDurationOverride"
        >
      </label>
    </div>

    <label v-if="!isDamage && definitions?.length">
      记录定义
      <select :value="selected.definition" @change="submit({ field: 'definition', value: ($event.target as HTMLSelectElement).value })" class="axis-compact-select" aria-label="记录定义">
        <option v-for="definition in definitions" :key="definition.id" :value="definition.id">
          {{ cleanText(definitionLabel(project, definition.id)) }}
        </option>
      </select>
    </label>

    <template v-if="isDamage && diagnosis">
      <label v-if="diagnosis.hitOrdinalSpec">
        本次命中序号
        <select class="axis-compact-select" :value="diagnosis.hitOrdinalSpec.value ?? ''" @change="handleHitOrdinalChange">
          <option value="">未指定</option>
          <option v-for="ord in diagnosis.hitOrdinalSpec.repetitions" :key="ord" :value="ord">第{{ ord }}击</option>
        </select>
      </label>

      <!-- Snapshot Capture Source Editor -->
      <div v-if="diagnosis.captureSpec" class="capture-block">
        <div class="axis-two-col">
          <label>
            属性捕获来源
            <select
              class="axis-compact-select"
              aria-label="属性捕获来源"
              :value="diagnosis.captureSpec.recordId === undefined ? '__unset__' : diagnosis.captureSpec.recordId === null ? '__null__' : diagnosis.captureSpec.recordId"
              @change="handleCaptureRecordChange"
            >
              <option value="__unset__">未绑定</option>
              <option value="__null__">待确认</option>
              <option v-for="cand in diagnosis.captureSpec.candidates" :key="cand.id" :value="cand.id">
                {{ formatTimelineTime(cand.timeMs, timeUnit, fps) }} {{ cand.label }}
              </option>
            </select>
          </label>
          <label v-if="diagnosis.captureSpec.recordId">
            捕获阶段
            <select
              class="axis-compact-select"
              aria-label="捕获阶段"
              :value="diagnosis.captureSpec.phase ?? 'after'"
              @change="handleCapturePhaseChange"
            >
              <option value="before">事件前</option>
              <option value="after">事件后</option>
            </select>
          </label>
        </div>
        <button
          v-if="!diagnosis.captureSpec.candidates.length || diagnosis.captureSpec.sourceKind === 'capture-only'"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="anemo"
          @click="submit({ field: 'createAndBindCapture' })"
        >
          新建并绑定独立捕获点
        </button>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.edit-fields {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

label,
.field-group {
  display: grid;
  font-size: var(--font-timeline-compact);
  color: var(--muted);
  gap: 4px;
  min-width: 0;
}

.field-label {
  color: var(--muted);
}

.record-primary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

.damage-primary-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.72fr) minmax(0, 1.35fr);
  gap: 8px;
  align-items: end;
  min-width: 0;
}

.crit-record-group :deep(button) {
  font-size: var(--font-timeline-compact);
  padding: 0 6px;
}

.capture-block {
  display: grid;
  gap: 6px;
  min-width: 0;
}

@media (max-width: 480px) {
  .record-primary-grid,
  .damage-primary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .record-primary-grid > :last-child:nth-child(odd),
  .damage-primary-grid > :last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}
</style>
