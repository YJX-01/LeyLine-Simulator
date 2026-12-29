<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import type { Project, Value } from '@leyline/schema';
import {
  buildTimelineStateCardView,
  defaultOverrideValueForVariable,
  listActorStateVariables,
  stateValueQuickPresets,
  stateValuesEqual,
  type ProjectedStateItem,
  type TimelineStateOverrideEdit,
} from '../domain';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineRange,
  formatTimelineTime,
  parseCursorInputValue,
  stripSeparatorDot,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../../entities/project/timeline';
import { actorLabel, recordLabel } from '../../../shared/lib/workbench-labels';
import CalculatorChoiceCard from '../../../entities/combat/ui/CalculatorChoiceCard.vue';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  project: Project;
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
  props.project.stateOverrides?.find(entry => entry.id === props.item.overrideId),
);

const parentId = computed(() => overrideRecord.value?.parentId ?? props.item.parentId);
const parentRecordLabel = computed(() => {
  if (!parentId.value) return undefined;
  const exists = props.project.timeline.some(entry => entry.id === parentId.value);
  return exists ? stripSeparatorDot(recordLabel(props.project, parentId.value)) : undefined;
});

const actorName = computed(() => actorLabel(props.project, props.item.actorId));
const variables = computed(() => listActorStateVariables(props.project, props.item.actorId));
const currentVariable = computed(() =>
  variables.value.find(entry => entry.key === (overrideRecord.value?.stateKey ?? props.item.variable.key)),
);

const isOpenEnded = computed(() => (
  overrideRecord.value
    ? overrideRecord.value.endMs === undefined
    : Boolean(props.item.openEnded)
));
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
const formattedEnd = computed(() => (
  isOpenEnded.value ? '' : formatCursorInputValue(endMs.value, props.timeUnit, props.fps)
));
const formattedDuration = computed(() => (
  isOpenEnded.value ? '' : formatCursorInputValue(durationMs.value, props.timeUnit, props.fps)
));
const minEndInput = computed(() => {
  const startVal = Number(formattedStart.value);
  return Number.isFinite(startVal) ? Number((startVal + minPositive.value).toFixed(2)) : minPositive.value;
});

const metaItems = computed<readonly { label: string; value: string }[]>(() => {
  const defaultHint = defaultDurationMs.value
    ? `（默认 ${formatTimelineTime(defaultDurationMs.value, props.timeUnit, props.fps)}）`
    : '';
  const items: { label: string; value: string }[] = [
    { label: '归属角色', value: actorName.value },
    {
      label: '覆盖区间',
      value: isOpenEnded.value
        ? `${formatTimelineTime(startMs.value, props.timeUnit, props.fps)} 起（持续生效）`
        : formatTimelineRange(startMs.value, endMs.value, props.timeUnit, props.fps),
    },
    {
      label: '持续时长',
      value: isOpenEnded.value
        ? `持续生效${defaultHint}`
        : `${formatTimelineTime(durationMs.value, props.timeUnit, props.fps)}${defaultHint}`,
    },
  ];
  if (parentId.value && parentRecordLabel.value) {
    items.push({ label: '所属组合', value: parentRecordLabel.value });
  }
  return items;
});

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
  emit('state-edit', { kind: 'update', id: props.item.overrideId, patch });
}

function ungroupState() {
  if (props.locked || !parentId.value) return;
  emit('state-edit', { kind: 'ungroup', id: props.item.overrideId });
}

function updateStart(event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) return;
  const nextStart = parseCursorInputValue(raw, props.timeUnit, props.fps);
  if (isOpenEnded.value) {
    commitChange({ startMs: nextStart });
    return;
  }
  const nextEnd = Math.max(nextStart + 10, nextStart + durationMs.value);
  commitChange({ startMs: nextStart, endMs: nextEnd });
}

function updateEnd(event: Event) {
  const rawText = (event.target as HTMLInputElement).value.trim();
  if (!rawText) {
    commitChange({ endMs: undefined });
    return;
  }
  const raw = Number(rawText);
  if (!Number.isFinite(raw) || raw < 0) return;
  const nextEnd = Math.max(startMs.value + 10, parseCursorInputValue(raw, props.timeUnit, props.fps));
  commitChange({ endMs: nextEnd });
}

function updateDuration(event: Event) {
  const rawText = (event.target as HTMLInputElement).value.trim();
  if (!rawText) {
    if (defaultDurationMs.value) {
      commitChange({ endMs: startMs.value + defaultDurationMs.value });
    } else {
      commitChange({ endMs: undefined });
    }
    return;
  }
  const raw = Number(rawText);
  if (!Number.isFinite(raw) || raw <= 0) return;
  const nextDur = Math.max(10, parseCursorInputValue(raw, props.timeUnit, props.fps));
  commitChange({ endMs: startMs.value + nextDur });
}

const isBooleanState = computed(() => valueType.value.kind === 'boolean');
const isBooleanDisabled = computed(() =>
  isBooleanState.value && currentValue.value.kind === 'boolean' && !currentValue.value.value,
);
const hasStateControls = computed(() => !isBooleanState.value);

function toggleBooleanDisable(disabled: boolean) {
  if (props.locked || !isBooleanState.value) return;
  commitChange({ value: { kind: 'boolean', value: !disabled } });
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
  <div class="ui-stack" data-gap="md">
    <!-- 1. 状态信息（复用统一增益卡样式，与增益浮窗完全同构） -->
    <UiPanel surface="raised" class="state-info-card" :aria-labelledby="`${idPrefix}-info-title`">
      <template #header>
        <UiDisclosureHeading
          title="状态信息"
          :title-id="`${idPrefix}-info-title`"
          :controls="`${idPrefix}-info-body`"
          :expanded="infoExpanded"
          @toggle="infoExpanded = !infoExpanded"
        />
        <div v-if="isBooleanState || parentId" class="ui-cluster" data-gap="sm">
          <UiButton
            v-if="isBooleanState"
            variant="soft"
            :tone="isBooleanDisabled ? 'primary' : 'danger'"
            size="sm"
            :disabled="locked"
            @click="toggleBooleanDisable(!isBooleanDisabled)"
          >
            {{ isBooleanDisabled ? '启用状态' : '禁用状态' }}
          </UiButton>
          <UiButton
            v-if="parentId"
            variant="soft"
            tone="info"
            size="sm"
            :disabled="locked"
            title="解除与上级的联动，改为独立状态"
            @click="ungroupState"
          >
            移出组
          </UiButton>
        </div>
      </template>
      <div :id="`${idPrefix}-info-body`" v-show="infoExpanded" class="ui-stack" data-gap="md">
        <div class="state-card-shell" :class="{ chosen: !isBooleanDisabled, muted: isBooleanDisabled }">
          <CalculatorChoiceCard
            :name="stateCard.name"
            :origin-tag="stateCard.originTag"
            :origin-tone="isBooleanDisabled ? 'neutral' : stateCard.originTone"
            :portrait-tone="isBooleanDisabled ? 'neutral' : stateCard.portraitTone"
            :source="stateCard.source"
            :scope-tag="stateCard.scopeTag"
            :scope-tone="isBooleanDisabled ? 'neutral' : stateCard.scopeTone"
            :meta-tag="isBooleanDisabled ? '已禁用' : stateCard.metaTag"
            :note="stateCard.note"
            :value="stateCard.valueText"
            :value-tone="isBooleanDisabled ? 'neutral' : stateCard.valueTone"
            :muted="isBooleanDisabled"
          >
            <template #icon>
              <GameIcon
                kind="characters"
                :id="stateCard.characterId"
                :name="stateCard.source"
                :size="34"
              />
            </template>
            <template v-if="isBooleanState" #trailing>
              <input
                type="checkbox"
                class="buff-check-input"
                :checked="!isBooleanDisabled"
                :disabled="locked"
                :aria-label="isBooleanDisabled ? '启用状态' : '禁用状态'"
                @change="toggleBooleanDisable(!($event.target as HTMLInputElement).checked)"
              >
            </template>
          </CalculatorChoiceCard>

          <!-- 数值 / 档位控件（与计算器、增益浮窗统一 .choice-card-controls 版式） -->
          <div v-if="hasStateControls" class="choice-card-controls">
            <div v-if="valueType.kind === 'enum'" class="buff-tiers" role="group" aria-label="状态档位">
              <UiButton
                v-for="preset in quickPresets"
                :key="preset.label"
                :variant="isPresetActive(preset.value) ? 'solid' : 'outline'"
                :tone="isPresetActive(preset.value) ? 'info' : 'neutral'"
                size="sm"
                class="buff-tier-btn ui-tabular"
                :disabled="locked"
                :pressed="isPresetActive(preset.value)"
                @click="setEnumValue(preset.label)"
              >{{ preset.label }}</UiButton>
            </div>

            <template v-else-if="valueType.kind === 'quantity'">
              <div v-if="quickPresets.length" class="buff-tiers" role="group" aria-label="常用数值">
                <UiButton
                  v-for="preset in quickPresets"
                  :key="preset.label"
                  :variant="isPresetActive(preset.value) ? 'solid' : 'outline'"
                  :tone="isPresetActive(preset.value) ? 'info' : 'neutral'"
                  size="sm"
                  class="buff-tier-btn ui-tabular"
                  :disabled="locked"
                  :pressed="isPresetActive(preset.value)"
                  @click="commitChange({ value: preset.value })"
                >{{ preset.label }}</UiButton>
              </div>
              <div class="buff-fields">
                <UiField
                  :for-id="`${idPrefix}-state-value`"
                  :label="isRatio ? '当前比例（%）' : '当前层数 / 数值'"
                  class="buff-field"
                >
                  <UiNumberStepper
                    :input-id="`${idPrefix}-state-value`"
                    :label="isRatio ? `${item.variable.label}（%）` : item.variable.label"
                    :model-value="numericDisplayValue"
                    :minimum="0"
                    :maximum="maxDisplayValue"
                    :step="isRatio ? 5 : 1"
                    :allow-decimal="!valueType.integer && valueType.unit !== 'count'"
                    :disabled="locked"
                    @update:model-value="commitNumericRaw($event)"
                  />
                </UiField>
              </div>
            </template>
          </div>
        </div>

        <div class="inspector-meta-grid">
          <div v-for="meta in metaItems" :key="meta.label" class="inspector-meta-item ui-tabular">
            <span>{{ meta.label }}</span>
            <strong>{{ meta.value }}</strong>
          </div>
        </div>
      </div>
    </UiPanel>

    <!-- 2. 时间轴记录 -->
    <UiPanel surface="raised" class="timeline-record-section" :aria-labelledby="`${idPrefix}-timeline-title`">
      <template #header>
        <UiDisclosureHeading
          title="时间轴记录"
          :title-id="`${idPrefix}-timeline-title`"
          :controls="`${idPrefix}-timeline-body`"
          :expanded="timelineExpanded"
          @toggle="timelineExpanded = !timelineExpanded"
        />
      </template>
      <div :id="`${idPrefix}-timeline-body`" v-show="timelineExpanded" class="ui-stack" data-gap="md">
        <fieldset class="state-edit-fields" :disabled="locked">
          <legend class="sr-only">状态区间</legend>

          <div class="state-time-grid">
            <UiField :for-id="`${idPrefix}-start`" :label="`开始时刻（${unitName}）`">
              <input
                :id="`${idPrefix}-start`"
                class="axis-compact-input"
                type="number"
                min="0"
                :max="timeMax"
                :step="timeStep"
                :aria-label="`状态开始时刻（${unitName}）`"
                :value="formattedStart"
                @change="updateStart"
              >
            </UiField>
            <UiField :for-id="`${idPrefix}-end`" :label="`结束时刻（${unitName}）`">
              <input
                :id="`${idPrefix}-end`"
                class="axis-compact-input"
                type="number"
                :min="minEndInput"
                :max="timeMax"
                :step="timeStep"
                placeholder="持续生效"
                :aria-label="`状态结束时刻（${unitName}）`"
                :value="formattedEnd"
                @change="updateEnd"
              >
            </UiField>
            <UiField :for-id="`${idPrefix}-duration`" :label="`持续时长（${unitName}）`">
              <input
                :id="`${idPrefix}-duration`"
                class="axis-compact-input"
                type="number"
                :min="minPositive"
                :max="timeMax"
                :step="timeStep"
                placeholder="持续生效"
                :aria-label="`状态持续时长（${unitName}）`"
                :value="formattedDuration"
                @change="updateDuration"
              >
            </UiField>
          </div>
        </fieldset>
      </div>
    </UiPanel>
  </div>
</template>
