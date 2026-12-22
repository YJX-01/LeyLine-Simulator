<script setup lang="ts">
import { computed } from 'vue';
import type { Project } from '@leyline/schema';
import {
  buildActorActionPalette,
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
} from '../../../domain/timeline';
import { definitionLabel } from '../../../domain/shared/workbench-labels';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';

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

const isEditableAction = computed(() => props.selected.kind === 'action' && !props.selected.fieldSwitch);

const selectableActions = computed(() => {
  if (!isEditableAction.value) return [];
  return buildActorActionPalette(props.project, props.selected.actor, null, 1).selectableActions;
});

const currentSelectableAction = computed(() =>
  selectableActions.value.find(item => item.actionId === props.selected.actionId),
);

const showHoldDurationInput = computed(() =>
  isEditableAction.value && Boolean(currentSelectableAction.value?.channel || props.selected.holdDurationMs !== undefined),
);

const formattedHoldDuration = computed(() => {
  const ms = props.selected.holdDurationMs ?? currentSelectableAction.value?.channel?.defaultDurationMs;
  return ms !== undefined ? formatCursorInputValue(ms, props.timeUnit, props.fps) : '';
});

const availableVariants = computed(() => currentSelectableAction.value?.variants ?? []);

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

function updateActionDefinition(event: Event) {
  const actionId = (event.target as HTMLSelectElement).value;
  if (!actionId) return;
  submit({ field: 'actionDefinition', actionId });
}

function updateActionVariant(event: Event) {
  const variant = (event.target as HTMLSelectElement).value;
  submit({ field: 'actionVariant', variant: variant || undefined });
}

function updateHoldDuration(event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    const fallback = currentSelectableAction.value?.channel?.defaultDurationMs;
    submit({ field: 'holdDurationMs', value: fallback });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return;
  submit({ field: 'holdDurationMs', value: parseCursorInputValue(val, props.timeUnit, props.fps) });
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

    <div v-if="isEditableAction && (selectableActions.length || showHoldDurationInput || availableVariants.length)" class="action-edit-grid">
      <label v-if="selectableActions.length">
        动作定义
        <select
          class="axis-compact-select"
          aria-label="动作定义"
          :value="selected.actionId ?? ''"
          @change="updateActionDefinition"
        >
          <option v-if="selected.actionId && !currentSelectableAction" :value="selected.actionId">
            {{ selected.actionId }}
          </option>
          <option v-if="!selected.actionId" value="">未指定</option>
          <option v-for="item in selectableActions" :key="item.actionId" :value="item.actionId">
            {{ item.label }}
          </option>
        </select>
      </label>

      <label v-if="showHoldDurationInput">
        持续时长（{{ unitName }}）
        <input
          class="axis-compact-input"
          :aria-label="`持续时长（${unitName}）`"
          type="number"
          :min="timeUnit === 's' ? 0.05 : 1"
          :max="timeMax"
          step="any"
          :value="formattedHoldDuration"
          @change="updateHoldDuration"
        >
      </label>

      <label v-if="availableVariants.length">
        动作变体
        <select
          class="axis-compact-select"
          aria-label="动作变体"
          :value="selected.actionVariant ?? currentSelectableAction?.defaultVariant ?? ''"
          @change="updateActionVariant"
        >
          <option :value="currentSelectableAction?.defaultVariant ?? ''">默认</option>
          <option v-for="variant in availableVariants" :key="variant.key" :value="variant.key">
            {{ variant.label }}
          </option>
        </select>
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
      <label v-if="diagnosis.controls.hitOrdinalSpec">
        本次命中序号
        <select class="axis-compact-select" :value="diagnosis.controls.hitOrdinalSpec.value ?? ''" @change="handleHitOrdinalChange">
          <option value="">未指定</option>
          <option v-for="ord in diagnosis.controls.hitOrdinalSpec.repetitions" :key="ord" :value="ord">第{{ ord }}击</option>
        </select>
      </label>

      <!-- Snapshot Capture Source Editor -->
      <div v-if="diagnosis.controls.captureSpec" class="capture-block">
        <div class="axis-two-col">
          <label>
            锁面板来源
            <select
              class="axis-compact-select"
              aria-label="锁面板来源"
              :value="diagnosis.controls.captureSpec.recordId ?? '__unset__'"
              @change="handleCaptureRecordChange"
            >
              <option value="__unset__">自动按施放锁面板</option>
              <option v-for="cand in diagnosis.controls.captureSpec.candidates" :key="cand.id" :value="cand.id">
                {{ formatTimelineTime(cand.timeMs, timeUnit, fps) }} {{ cand.label }}
              </option>
            </select>
          </label>
          <label v-if="diagnosis.controls.captureSpec.recordId">
            锁面板时机
            <select
              class="axis-compact-select"
              aria-label="锁面板时机"
              :value="diagnosis.controls.captureSpec.phase ?? 'after'"
              @change="handleCapturePhaseChange"
            >
              <option value="before">施放前</option>
              <option value="after">施放后</option>
            </select>
          </label>
        </div>
        <button
          v-if="!diagnosis.controls.captureSpec.candidates.length || diagnosis.controls.captureSpec.sourceKind === 'capture-only'"
          type="button"
          class="ui-action soft"
          data-size="sm"
          data-accent="anemo"
          @click="submit({ field: 'createAndBindCapture' })"
        >
          新建锁面板时间点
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

.action-edit-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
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
