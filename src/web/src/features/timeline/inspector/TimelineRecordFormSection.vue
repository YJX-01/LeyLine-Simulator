<script setup lang="ts">
import { computed, useId } from 'vue';
import type { Project } from '@leyline/schema';
import {
  buildActorActionPalette,
  type TimelineRecordEdit,
} from '../domain';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineTime,
  parseCursorInputValue,
  timelineInputMax,
  timeUnitLabel,
  type TimelineDamageDiagnosis,
  type TimeUnit,
} from '../../../entities/project/timeline';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';

export interface ActionTimingSummary {
  windupMs: number;
  timingSource: 'measured' | 'override' | 'estimated';
}

const props = withDefaults(defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  diagnosis?: TimelineDamageDiagnosis | null;
  actionTiming?: ActionTimingSummary | null;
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

const idPrefix = useId();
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

const availableVariants = computed(() => currentSelectableAction.value?.variants ?? []);

const selectedVariantOption = computed(() =>
  availableVariants.value.find(variant => variant.key === props.selected.actionVariant),
);

const effectiveChannel = computed(() =>
  selectedVariantOption.value !== undefined
    ? selectedVariantOption.value.channel
    : (currentSelectableAction.value?.channel ?? null),
);

const showHoldDurationInput = computed(() =>
  isEditableAction.value && Boolean(effectiveChannel.value),
);

const formattedHoldDuration = computed(() => {
  const ms = props.selected.holdDurationMs ?? effectiveChannel.value?.defaultDurationMs;
  return ms !== undefined ? formatCursorInputValue(ms, props.timeUnit, props.fps) : '';
});

const fallbackVariant = computed(() => {
  const current = props.selected.actionVariant;
  if (!current || !currentSelectableAction.value) return null;
  if (current === currentSelectableAction.value.defaultVariant) return null;
  if (availableVariants.value.some(variant => variant.key === current)) return null;
  const rawAction = props.project.actorActions
    ?.find(state => state.actorId === props.selected.actor)
    ?.actions.actions.find(entry => entry.id === props.selected.actionId);
  const rawLabel = rawAction?.variants?.[current]?.label ?? current;
  return { key: current, label: `${rawLabel}（无数值差异）` };
});

const critOptions = [
  { value: 'expected', label: '期望' },
  { value: 'critical', label: '暴击' },
  { value: 'noncritical', label: '未暴击' },
];
const critValue = computed(() => props.selected.damage?.crit ?? 'expected');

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
    const fallback = effectiveChannel.value?.defaultDurationMs;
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
    <legend class="sr-only">记录参数</legend>

    <div v-if="isDamage" :class="selected.damage ? 'damage-primary-grid' : 'axis-two-col'">
      <UiField :for-id="`${idPrefix}-hit-time`" :label="`命中时刻（${unitName}）`">
        <input
          :id="`${idPrefix}-hit-time`"
          class="axis-compact-input"
          :aria-label="`命中时刻（${unitName}）`"
          type="number"
          min="0"
          :max="timeMax"
          :step="timeStep"
          :value="formattedTime"
          @change="updateTime"
        >
      </UiField>
      <UiField :for-id="`${idPrefix}-hit-order`" label="同刻顺序">
        <input :id="`${idPrefix}-hit-order`" class="axis-compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
      </UiField>
      <UiField v-if="selected.damage" label="暴击记录">
        <ChoiceGroup
          joined
          small
          class="crit-record-group"
          label="暴击记录"
          tone="primary"
          :model-value="critValue"
          :options="critOptions"
          :disabled="locked"
          @update:model-value="changeCrit"
        />
      </UiField>
    </div>

    <div v-else :class="actionTiming ? 'record-primary-grid' : 'axis-two-col'">
      <UiField :for-id="`${idPrefix}-start-time`" :label="`开始时刻（${unitName}）`">
        <input
          :id="`${idPrefix}-start-time`"
          class="axis-compact-input"
          :aria-label="`开始时刻（${unitName}）`"
          type="number"
          min="0"
          :max="timeMax"
          :step="timeStep"
          :value="formattedTime"
          @change="updateTime"
        >
      </UiField>
      <UiField :for-id="`${idPrefix}-order`" label="同刻顺序">
        <input :id="`${idPrefix}-order`" class="axis-compact-input" type="number" min="0" step="1" :value="selected.order" @change="updateOrder">
      </UiField>
      <UiField v-if="actionTiming" :for-id="`${idPrefix}-windup`" :label="`前摇覆写（${unitName}）`">
        <input
          :id="`${idPrefix}-windup`"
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
      </UiField>
    </div>

    <div v-if="isEditableAction && (selectableActions.length || showHoldDurationInput || availableVariants.length || fallbackVariant)" class="action-edit-grid">
      <UiField v-if="selectableActions.length" :for-id="`${idPrefix}-action-def`" label="动作定义">
        <select
          :id="`${idPrefix}-action-def`"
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
      </UiField>

      <UiField v-if="showHoldDurationInput" :for-id="`${idPrefix}-hold-dur`" :label="`持续时长（${unitName}）`">
        <input
          :id="`${idPrefix}-hold-dur`"
          class="axis-compact-input"
          :aria-label="`持续时长（${unitName}）`"
          type="number"
          :min="timeUnit === 's' ? 0.05 : 1"
          :max="timeMax"
          step="any"
          :value="formattedHoldDuration"
          @change="updateHoldDuration"
        >
      </UiField>

      <UiField v-if="availableVariants.length || fallbackVariant" :for-id="`${idPrefix}-variant`" label="释放形态">
        <select
          :id="`${idPrefix}-variant`"
          class="axis-compact-select"
          aria-label="释放形态"
          :value="selected.actionVariant ?? currentSelectableAction?.defaultVariant ?? ''"
          @change="updateActionVariant"
        >
          <option :value="currentSelectableAction?.defaultVariant ?? ''">默认</option>
          <option v-if="fallbackVariant" :value="fallbackVariant.key">{{ fallbackVariant.label }}</option>
          <option v-for="variant in availableVariants" :key="variant.key" :value="variant.key">
            {{ variant.label }}
          </option>
        </select>
      </UiField>
    </div>

    <template v-if="isDamage && diagnosis">
      <UiField v-if="diagnosis.controls.hitOrdinalSpec" :for-id="`${idPrefix}-hit-ord`" label="本次命中序号">
        <select
          :id="`${idPrefix}-hit-ord`"
          class="axis-compact-select"
          :value="diagnosis.controls.hitOrdinalSpec.value ?? ''"
          @change="handleHitOrdinalChange"
        >
          <option value="">未指定</option>
          <option v-for="ord in diagnosis.controls.hitOrdinalSpec.repetitions" :key="ord" :value="ord">第{{ ord }}击</option>
        </select>
      </UiField>

      <!-- Snapshot Capture Source Editor -->
      <div v-if="diagnosis.controls.captureSpec" class="ui-stack" data-gap="sm">
        <div class="axis-two-col">
          <UiField :for-id="`${idPrefix}-capture-src`" label="锁面板来源">
            <select
              :id="`${idPrefix}-capture-src`"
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
          </UiField>
          <UiField v-if="diagnosis.controls.captureSpec.recordId" :for-id="`${idPrefix}-capture-phase`" label="锁面板时机">
            <select
              :id="`${idPrefix}-capture-phase`"
              class="axis-compact-select"
              aria-label="锁面板时机"
              :value="diagnosis.controls.captureSpec.phase ?? 'after'"
              @change="handleCapturePhaseChange"
            >
              <option value="before">施放前</option>
              <option value="after">施放后</option>
            </select>
          </UiField>
        </div>
        <UiButton
          v-if="!diagnosis.controls.captureSpec.candidates.length || diagnosis.controls.captureSpec.sourceKind === 'capture-only'"
          variant="soft"
          tone="primary"
          size="sm"
          @click="submit({ field: 'createAndBindCapture' })"
        >
          新建锁面板时间点
        </UiButton>
      </div>
    </template>
  </fieldset>
</template>
