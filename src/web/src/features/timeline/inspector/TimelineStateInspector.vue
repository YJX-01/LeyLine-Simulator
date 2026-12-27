<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import type { EvaluationResult, Project, StateOverride, Value } from '@leyline/schema';
import {
  buildTimelineStateCardView,
  defaultOverrideValueForVariable,
  listActorStateVariables,
  stateValueQuickPresets,
  stateValuesEqual,
  type ProjectedStateItem,
} from '../domain';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineRange,
  formatTimelineTime,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../../entities/project/timeline';
import { actorLabel } from '../../../shared/lib/workbench-labels';
import CalculatorChoiceCard from '../../../entities/combat/ui/CalculatorChoiceCard.vue';
import DisclosureHeading from '../../../shared/ui/DisclosureHeading.vue';
import GameIcon from '../../../shared/ui/GameIcon.vue';
import NumberStepper from '../../../shared/ui/NumberStepper.vue';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; startMs: number; endMs: number; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> }
  | { kind: 'delete'; id: string };

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  item: ProjectedStateItem;
  timeUnit?: TimeUnit;
  fps?: number;
  dock?: 'bottom' | 'right' | 'floating';
  locked?: boolean;
}>(), {
  timeUnit: 's',
  fps: 60,
  dock: 'floating',
  locked: false,
});

const emit = defineEmits<{
  'state-edit': [edit: TimelineStateOverrideEdit];
}>();

const idPrefix = useId();
const infoExpanded = ref(true);
const timelineExpanded = ref(true);

const overrideRecord = computed(() =>
  props.item.overrideId
    ? props.project.stateOverrides?.find(entry => entry.id === props.item.overrideId)
    : undefined,
);

const actorName = computed(() => actorLabel(props.project, props.item.actorId));
const variables = computed(() => listActorStateVariables(props.project, props.result, props.item.actorId));
const currentVariable = computed(() =>
  variables.value.find(entry => entry.key === (overrideRecord.value?.stateKey ?? props.item.variable.key)),
);

const startMs = computed(() => overrideRecord.value?.startMs ?? props.item.startMs);
const endMs = computed(() => overrideRecord.value?.endMs ?? props.item.endMs);
const durationMs = computed(() => Math.max(1, endMs.value - startMs.value));
const defaultDurationMs = computed(() => currentVariable.value?.defaultDurationMs ?? props.item.variable.defaultDurationMs);

const isRatio = computed(() => currentVariable.value?.isRatio ?? props.item.variable.isRatio);
const capacity = computed(() => currentVariable.value?.capacity ?? props.item.variable.capacity);
const valueType = computed(() => currentVariable.value?.type ?? props.item.variable.type);

const stateCard = computed(() =>
  buildTimelineStateCardView(
    props.project,
    props.item.actorId,
    {
      key: props.item.variable.key,
      label: props.item.variable.label,
      type: valueType.value,
      capacity: capacity.value,
      isRatio: isRatio.value,
      ...(defaultDurationMs.value !== undefined ? { defaultDurationMs: defaultDurationMs.value } : {}),
    },
    {
      currentValueText: props.item.valueText,
      timeUnit: props.timeUnit,
      fps: props.fps,
    },
  ),
);

const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));

const formattedStart = computed(() => formatCursorInputValue(startMs.value, props.timeUnit, props.fps));
const formattedEnd = computed(() => formatCursorInputValue(endMs.value, props.timeUnit, props.fps));
const formattedDuration = computed(() => formatCursorInputValue(durationMs.value, props.timeUnit, props.fps));
const minEndInput = computed(() => {
  const startVal = Number(formattedStart.value);
  return Number.isFinite(startVal) ? Number((startVal + minPositive.value).toFixed(2)) : minPositive.value;
});

const metaItems = computed<readonly { label: string; value: string }[]>(() => [
  { label: '归属角色', value: actorName.value },
  { label: '覆盖区间', value: formatTimelineRange(startMs.value, endMs.value, props.timeUnit, props.fps) },
  {
    label: '持续时长',
    value: `${formatTimelineTime(durationMs.value, props.timeUnit, props.fps)}${defaultDurationMs.value ? `（默认 ${formatTimelineTime(defaultDurationMs.value, props.timeUnit, props.fps)}）` : ''}`,
  },
]);

const currentValue = computed<Value>(() => {
  const val = overrideRecord.value?.value ?? props.item.value;
  if (val) return val;
  if (currentVariable.value) return defaultOverrideValueForVariable(currentVariable.value);
  if (valueType.value.kind === 'boolean') return { kind: 'boolean', value: true };
  if (valueType.value.kind === 'enum') return { kind: 'enum', value: valueType.value.values[0] ?? 'default' };
  return { kind: 'quantity', unit: valueType.value.unit, value: 0 };
});

const numericDisplayValue = computed(() => {
  const val = currentValue.value;
  if (val.kind !== 'quantity') return 0;
  return isRatio.value ? Number((val.value * 100).toFixed(1)) : Number(val.value.toFixed(2));
});

const maxDisplayValue = computed(() => {
  if (capacity.value === null) return undefined;
  return isRatio.value ? Math.round(capacity.value * 100) : capacity.value;
});

const quickPresets = computed(() =>
  stateValueQuickPresets({
    key: props.item.variable.key,
    type: valueType.value,
    capacity: capacity.value,
    isRatio: isRatio.value,
  }),
);

function isPresetActive(value: Value): boolean {
  return stateValuesEqual(currentValue.value, value);
}

function commitChange(patch: { startMs?: number; endMs?: number; value?: Value }) {
  if (props.locked) return;
  if (overrideRecord.value) {
    emit('state-edit', { kind: 'update', id: overrideRecord.value.id, patch });
    return;
  }
  const nextStart = patch.startMs ?? startMs.value;
  const nextEnd = Math.max(nextStart + 10, patch.endMs ?? endMs.value);
  emit('state-edit', {
    kind: 'create',
    actor: props.item.actorId,
    stateKey: props.item.variable.key,
    startMs: nextStart,
    endMs: nextEnd,
    value: patch.value ?? currentValue.value,
  });
}

function updateStart(event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) return;
  const nextStart = parseCursorInputValue(raw, props.timeUnit, props.fps);
  const nextEnd = Math.max(nextStart + 10, nextStart + durationMs.value);
  commitChange({ startMs: nextStart, endMs: nextEnd });
}

function updateEnd(event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) return;
  const nextEnd = Math.max(startMs.value + 10, parseCursorInputValue(raw, props.timeUnit, props.fps));
  commitChange({ endMs: nextEnd });
}

function updateDuration(event: Event) {
  const rawText = (event.target as HTMLInputElement).value.trim();
  if (!rawText) {
    if (defaultDurationMs.value) {
      commitChange({ endMs: startMs.value + defaultDurationMs.value });
    }
    return;
  }
  const raw = Number(rawText);
  if (!Number.isFinite(raw) || raw <= 0) return;
  const nextDur = Math.max(10, parseCursorInputValue(raw, props.timeUnit, props.fps));
  commitChange({ endMs: startMs.value + nextDur });
}

function setBooleanValue(next: boolean) {
  commitChange({ value: { kind: 'boolean', value: next } });
}

function setEnumValue(next: string) {
  commitChange({ value: { kind: 'enum', value: next } });
}

function commitNumericRaw(rawDisplay: number) {
  const type = valueType.value;
  if (type.kind !== 'quantity' || !Number.isFinite(rawDisplay) || rawDisplay < 0) return;
  let value = isRatio.value ? rawDisplay / 100 : rawDisplay;
  if (type.unit === 'count' || type.integer) value = Math.round(value);
  if (capacity.value !== null) value = Math.min(capacity.value, value);
  commitChange({ value: { kind: 'quantity', unit: type.unit, value } });
}
</script>

<template>
  <div class="state-inspector-stack">
    <!-- 1. 状态信息（复用状态卡样式，与增益浮窗统一） -->
    <section class="library-section state-info-card" :aria-labelledby="`${idPrefix}-info-title`">
      <header class="inspector-section-head">
        <DisclosureHeading
          title="状态信息"
          :title-id="`${idPrefix}-info-title`"
          :controls="`${idPrefix}-info-body`"
          :expanded="infoExpanded"
          @toggle="infoExpanded = !infoExpanded"
        />
      </header>
      <div :id="`${idPrefix}-info-body`" v-show="infoExpanded" class="inspector-section-body">
        <div class="state-card-shell chosen">
          <CalculatorChoiceCard
            :name="stateCard.name"
            :origin-tag="stateCard.originTag"
            :origin-tone="stateCard.originTone"
            :portrait-tone="stateCard.portraitTone"
            :source="stateCard.source"
            :scope-tag="stateCard.scopeTag"
            :scope-tone="stateCard.scopeTone"
            :meta-tag="stateCard.metaTag"
            :note="stateCard.note"
            :value="stateCard.valueText"
            :value-tone="stateCard.valueTone"
          >
            <template #icon>
              <GameIcon
                kind="characters"
                :id="stateCard.characterId"
                :name="stateCard.source"
                :size="34"
              />
            </template>
          </CalculatorChoiceCard>

          <!-- 数值 / 常用值快捷按钮（直接位于状态卡下方，与计算器增益卡一致） -->
          <div class="state-card-controls">
            <div v-if="valueType.kind === 'boolean'" class="state-tiers" role="group" aria-label="状态开关">
              <button
                type="button"
                class="state-tier-btn"
                :disabled="locked"
                :aria-pressed="currentValue.kind === 'boolean' && currentValue.value"
                @click="setBooleanValue(true)"
              >开启</button>
              <button
                type="button"
                class="state-tier-btn"
                :disabled="locked"
                :aria-pressed="currentValue.kind === 'boolean' && !currentValue.value"
                @click="setBooleanValue(false)"
              >关闭</button>
            </div>

            <div v-else-if="valueType.kind === 'enum'" class="state-tiers" role="group" aria-label="状态档位">
              <button
                v-for="preset in quickPresets"
                :key="preset.label"
                type="button"
                class="state-tier-btn"
                :disabled="locked"
                :aria-pressed="isPresetActive(preset.value)"
                @click="setEnumValue(preset.label)"
              >{{ preset.label }}</button>
            </div>

            <template v-else-if="valueType.kind === 'quantity'">
              <div v-if="quickPresets.length" class="state-tiers" role="group" aria-label="常用数值">
                <button
                  v-for="preset in quickPresets"
                  :key="preset.label"
                  type="button"
                  class="state-tier-btn"
                  :disabled="locked"
                  :aria-pressed="isPresetActive(preset.value)"
                  @click="commitChange({ value: preset.value })"
                >{{ preset.label }}</button>
              </div>
              <div class="state-field-row">
                <span class="state-field-label">{{ isRatio ? '当前比例（%）' : '当前层数 / 数值' }}</span>
                <NumberStepper
                  :label="isRatio ? `${item.variable.label}（%）` : item.variable.label"
                  :model-value="numericDisplayValue"
                  :minimum="0"
                  :maximum="maxDisplayValue"
                  :step="isRatio ? 5 : 1"
                  :allow-decimal="!valueType.integer && valueType.unit !== 'count'"
                  :disabled="locked"
                  @update:model-value="commitNumericRaw($event)"
                />
              </div>
            </template>
          </div>
        </div>

        <div class="inspector-meta-grid">
          <div v-for="meta in metaItems" :key="meta.label" class="inspector-meta-item">
            <span>{{ meta.label }}</span>
            <strong>{{ meta.value }}</strong>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. 时间轴记录 -->
    <section class="library-section timeline-record-section" :aria-labelledby="`${idPrefix}-timeline-title`">
      <header class="inspector-section-head">
        <DisclosureHeading
          title="时间轴记录"
          :title-id="`${idPrefix}-timeline-title`"
          :controls="`${idPrefix}-timeline-body`"
          :expanded="timelineExpanded"
          @toggle="timelineExpanded = !timelineExpanded"
        />
      </header>
      <div :id="`${idPrefix}-timeline-body`" v-show="timelineExpanded" class="inspector-section-body">
        <fieldset class="state-edit-fields" :disabled="locked">
          <legend class="sr-only">状态区间</legend>

          <div class="state-time-grid">
            <label>
              开始时刻（{{ unitName }}）
              <input
                class="axis-compact-input"
                type="number"
                min="0"
                :max="timeMax"
                :step="timeStep"
                :aria-label="`状态开始时刻（${unitName}）`"
                :value="formattedStart"
                @change="updateStart"
              >
            </label>
            <label>
              结束时刻（{{ unitName }}）
              <input
                class="axis-compact-input"
                type="number"
                :min="minEndInput"
                :max="timeMax"
                :step="timeStep"
                :aria-label="`状态结束时刻（${unitName}）`"
                :value="formattedEnd"
                @change="updateEnd"
              >
            </label>
            <label>
              持续时长（{{ unitName }}）
              <input
                class="axis-compact-input"
                type="number"
                :min="minPositive"
                :max="timeMax"
                :step="timeStep"
                :aria-label="`状态持续时长（${unitName}）`"
                :value="formattedDuration"
                @change="updateDuration"
              >
            </label>
          </div>
        </fieldset>
      </div>
    </section>
  </div>
</template>
