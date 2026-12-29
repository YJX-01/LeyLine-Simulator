<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { Value } from '@leyline/schema';
import type { TimelineBuffInspection } from '../domain';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineRange,
  formatTimelineTime,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimelineProjectBuffEdit,
  type TimeUnit,
} from '../../../entities/project/timeline';
import { buffEnumLabel } from '../../../shared/lib/workbench-labels';
import CalculatorChoiceCard from '../../../entities/combat/ui/CalculatorChoiceCard.vue';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

type TimelineBuffTierSpec = NonNullable<TimelineBuffInspection['tierSpec']>;
type TimelineBuffStackSpec = NonNullable<TimelineBuffInspection['stackSpec']>;
type TimelineBuffFactSpec = NonNullable<TimelineBuffInspection['factSpecs']>[number];

const props = withDefaults(defineProps<{
  inspection: TimelineBuffInspection;
  timeUnit?: TimeUnit;
  fps?: number;
  dock?: 'bottom' | 'right' | 'floating';
  locked?: boolean;
}>(), {
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'buff-edit': [edit: TimelineProjectBuffEdit];
  'move-time': [id: string, timeMs: number];
}>();

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function toggleRevision(instanceIds: readonly string[], disabled: boolean, recordId?: string) {
  if (props.locked) return;
  emit('buff-edit', { kind: 'toggle-revision', instanceIds, disabled, recordId });
}

function ungroupBuff() {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.parentId || !bar.recordId) return;
  emit('buff-edit', { kind: 'ungroup', id: bar.recordId });
}

const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));
const durationMs = computed(() => Math.max(0, props.inspection.bar.endMs - props.inspection.bar.startMs));
const formattedStart = computed(() => formatCursorInputValue(props.inspection.bar.startMs, props.timeUnit, props.fps));
const formattedEnd = computed(() => formatCursorInputValue(props.inspection.bar.endMs, props.timeUnit, props.fps));
const formattedDuration = computed(() => formatCursorInputValue(durationMs.value, props.timeUnit, props.fps));
const minEndInput = computed(() => {
  const startVal = Number(formattedStart.value);
  return Number.isFinite(startVal) ? Number((startVal + minPositive.value).toFixed(2)) : minPositive.value;
});

function updateBuffStart(event: Event) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  const val = parseInputNumber(event);
  if (!bar.meta.isConfirmedRecord || !bar.recordId || !Number.isFinite(val) || val < 0) return;
  emit('move-time', bar.recordId, parseCursorInputValue(val, props.timeUnit, props.fps));
}

function updateBuffEnd(event: Event) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  const val = parseInputNumber(event);
  if (!bar.meta.isConfirmedRecord || !bar.recordId || !Number.isFinite(val) || val < 0) return;
  const nextEndMs = Math.max(bar.startMs + 1, parseCursorInputValue(val, props.timeUnit, props.fps));
  emit('buff-edit', { kind: 'set-range', id: bar.recordId, endMs: nextEndMs });
}

function updateBuffDuration(event: Event) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-range', id: bar.recordId, durationMs: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return;
  emit('buff-edit', {
    kind: 'set-range',
    id: bar.recordId,
    durationMs: Math.max(1, parseCursorInputValue(val, props.timeUnit, props.fps)),
  });
}

function commitBuffStack(spec: TimelineBuffStackSpec, raw: number) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId || !Number.isFinite(raw)) return;
  if (spec.mode === 'stacks') {
    const clamped = Math.max(1, Math.min(spec.max, Math.round(raw)));
    emit('buff-edit', {
      kind: 'set-stacks',
      id: bar.recordId,
      stacks: clamped,
    });
    return;
  }
  const clamped = Math.max(0, Math.min(spec.max, Math.round(raw)));
  emit('buff-edit', {
    kind: 'set-fact',
    id: bar.recordId,
    key: spec.key,
    value: { kind: 'quantity', unit: 'count', value: clamped },
  });
}

function selectTier(tier: TimelineBuffTierSpec['tiers'][number]) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  emit('buff-edit', { kind: 'set-facts', id: bar.recordId, facts: tier.facts });
}

function setFactBoolean(key: string, next: boolean) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  emit('buff-edit', { kind: 'set-fact', id: bar.recordId, key, value: { kind: 'boolean', value: next } });
}

function setFactEnum(key: string, next: string) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  emit('buff-edit', { kind: 'set-fact', id: bar.recordId, key, value: { kind: 'enum', value: next } });
}

function factNumericDisplayValue(spec: TimelineBuffFactSpec): number {
  if (spec.value.kind !== 'quantity') return 0;
  return spec.isRatio ? Number((spec.value.value * 100).toFixed(2)) : Number(spec.value.value.toFixed(4));
}

function factNumericMin(spec: TimelineBuffFactSpec): number {
  const min = spec.min ?? 0;
  return spec.isRatio ? Number((min * 100).toFixed(2)) : min;
}

function factNumericMax(spec: TimelineBuffFactSpec): number | undefined {
  if (spec.max === undefined) return undefined;
  return spec.isRatio ? Number((spec.max * 100).toFixed(2)) : spec.max;
}

function factNumericStep(spec: TimelineBuffFactSpec): number {
  if (spec.isRatio) return 5;
  return spec.max !== undefined && spec.max >= 100 ? 10 : 1;
}

function commitFactQuantity(spec: TimelineBuffFactSpec, rawDisplay: number) {
  if (props.locked || spec.type.kind !== 'quantity' || !Number.isFinite(rawDisplay)) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  let value = spec.isRatio ? rawDisplay / 100 : rawDisplay;
  if (spec.type.unit === 'count' || spec.type.integer) value = Math.round(value);
  value = Math.max(spec.min ?? 0, value);
  if (spec.max !== undefined) value = Math.min(spec.max, value);
  emit('buff-edit', {
    kind: 'set-fact',
    id: bar.recordId,
    key: spec.key,
    value: { kind: 'quantity', unit: spec.type.unit, value },
  });
}

function factFieldId(key: string) {
  return `${idPrefix}-fact-${key}`;
}

const idPrefix = useId();
const splitSelectId = useId();
const revisionInputId = useId();
const infoExpanded = ref(true);
const timelineExpanded = ref(true);

const activeRecipientSpec = computed(() => props.inspection.recipientSpec);

const isConfirmedEditable = computed(() => Boolean(props.inspection.bar.meta.isConfirmedRecord && props.inspection.bar.recordId));

const hasCardControls = computed(() => Boolean(
  isConfirmedEditable.value
  && !props.inspection.bar.disabled
  && (
    props.inspection.tierSpec
    || props.inspection.stackSpec
    || props.inspection.factSpecs?.length
  ),
));

const hasCardFields = computed(() => Boolean(
  props.inspection.stackSpec || props.inspection.factSpecs?.length,
));

const hasSecondaryControls = computed(() => Boolean(
  (isConfirmedEditable.value && activeRecipientSpec.value)
  || props.inspection.revisionSpec,
));

const hasEditControls = computed(() => isConfirmedEditable.value || Boolean(props.inspection.revisionSpec));

const metaItems = computed<readonly { label: string; value: string }[]>(() => {
  const info = props.inspection;
  const bar = info.bar;
  const items: { label: string; value: string }[] = [
    { label: '来源', value: info.sourceLabel },
    { label: '受益者', value: info.recipientSummary },
    {
      label: '覆盖区间',
      value: bar.meta.permanent
        ? '常驻生效（全轴覆盖）'
        : formatTimelineRange(bar.startMs, bar.endMs, props.timeUnit, props.fps),
    },
  ];
  if (!bar.meta.permanent) {
    items.push({
      label: '持续时长',
      value: `${formatTimelineTime(durationMs.value, props.timeUnit, props.fps)}${info.maxDurationMs ? `（默认 ${formatTimelineTime(info.maxDurationMs, props.timeUnit, props.fps)}）` : ''}`,
    });
  }
  if (bar.meta.parentId && info.parentRecordLabel) {
    items.push({ label: '所属组合', value: info.parentRecordLabel });
  }
  return items;
});

const splitTargetId = ref('');

watch(activeRecipientSpec, spec => {
  if (!spec) {
    splitTargetId.value = '';
    return;
  }
  const other = spec.candidates.find(cand => cand.id !== spec.recipientId) ?? spec.candidates[0];
  splitTargetId.value = other?.id ?? '';
}, { immediate: true });

function splitBuffToTeammate() {
  if (props.locked) return;
  const bar = props.inspection.bar;
  const target = splitTargetId.value;
  if (!bar.meta.isConfirmedRecord || !bar.recordId || !target) return;
  const splitMs = Math.round((bar.startMs + bar.endMs) / 2);
  emit('buff-edit', {
    kind: 'split',
    id: bar.recordId,
    splitMs,
    recipientId: target,
  });
}

function updateBuffRecipient(event: Event) {
  if (props.locked) return;
  const bar = props.inspection.bar;
  if (!bar.meta.isConfirmedRecord || !bar.recordId) return;
  const val = (event.target as HTMLSelectElement).value;
  if (!val) return;
  emit('buff-edit', { kind: 'set-recipient', id: bar.recordId, recipientId: val });
}

function updateRevisionValue(instanceId: string, unit: Extract<Value, { kind: 'quantity' }>['unit'], event: Event) {
  if (props.locked) return;
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-revision-value', instanceId, value: null });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val)) return;
  emit('buff-edit', { kind: 'set-revision-value', instanceId, value: { value: val, unit } });
}
</script>

<template>
  <div class="ui-stack" data-gap="md">
    <!-- 1. 增益信息 -->
    <UiPanel surface="raised" class="buff-info-card" :aria-labelledby="`${idPrefix}-info-title`">
      <template #header>
        <UiDisclosureHeading
          title="增益信息"
          :title-id="`${idPrefix}-info-title`"
          :controls="`${idPrefix}-info-body`"
          :expanded="infoExpanded"
          @toggle="infoExpanded = !infoExpanded"
        />
        <div v-if="inspection.canToggleDisable || (inspection.bar.meta.parentId && inspection.bar.recordId)" class="ui-cluster" data-gap="sm">
          <UiButton
            v-if="inspection.canToggleDisable"
            variant="soft"
            :tone="inspection.bar.disabled ? 'primary' : 'danger'"
            size="sm"
            :disabled="locked"
            @click="toggleRevision(
              inspection.bar.instanceIds,
              !inspection.bar.disabled,
              inspection.bar.meta.isConfirmedRecord ? inspection.bar.recordId : undefined,
            )"
          >
            {{ inspection.bar.disabled ? '启用增益' : '禁用增益' }}
          </UiButton>
          <UiButton
            v-if="inspection.bar.meta.parentId && inspection.bar.recordId"
            variant="soft"
            tone="info"
            size="sm"
            :disabled="locked"
            title="解除与上级的联动，改为独立增益"
            @click="ungroupBuff"
          >
            移出组
          </UiButton>
        </div>
      </template>

      <div :id="`${idPrefix}-info-body`" v-show="infoExpanded" class="ui-stack" data-gap="md">
        <div class="buff-card-shell" :class="{ chosen: !inspection.bar.disabled, muted: inspection.bar.disabled }">
          <CalculatorChoiceCard
            :name="inspection.card.name"
            :alias="inspection.card.alias"
            :code="inspection.card.code"
            :origin-tag="inspection.card.originTag"
            :origin-tone="inspection.card.originTone"
            :portrait-tone="inspection.card.originTone"
            :source="inspection.card.source"
            :scope-tag="inspection.card.scopeTag"
            :scope-tone="inspection.card.scopeTone"
            :meta-tag="inspection.card.metaTag"
            :note="inspection.card.note"
            :note-tone="inspection.card.valueTone"
            :value="inspection.card.valueText"
            :value-tone="inspection.card.valueTone"
            :muted="inspection.bar.disabled"
          >
            <template #icon>
              <GameIcon
                :kind="inspection.card.icon.kind"
                :id="inspection.card.icon.id"
                :monochrome="inspection.card.icon.kind === 'constellations' || inspection.card.icon.kind === 'buffs'"
                :size="inspection.card.icon.kind === 'elements' ? 24 : 34"
              >
                <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="26" /></template>
              </GameIcon>
            </template>
            <template v-if="inspection.canToggleDisable" #trailing>
              <input
                type="checkbox"
                class="buff-check-input"
                :checked="!inspection.bar.disabled"
                :disabled="locked"
                :aria-label="inspection.bar.disabled ? '启用增益' : '禁用增益'"
                @change="toggleRevision(
                  inspection.bar.instanceIds,
                  !($event.target as HTMLInputElement).checked,
                  inspection.bar.meta.isConfirmedRecord ? inspection.bar.recordId : undefined,
                )"
              >
            </template>
          </CalculatorChoiceCard>

          <div v-if="hasCardControls" class="choice-card-controls">
            <div v-if="inspection.tierSpec" class="buff-tiers" role="group" aria-label="生效档位">
              <UiButton
                v-for="tier in inspection.tierSpec.tiers"
                :key="tier.id"
                size="sm"
                :variant="inspection.tierSpec.activeTierId === tier.id ? 'solid' : 'outline'"
                :tone="inspection.tierSpec.activeTierId === tier.id ? 'info' : 'neutral'"
                class="buff-tier-btn ui-tabular"
                :disabled="locked"
                :pressed="inspection.tierSpec.activeTierId === tier.id"
                :title="tier.summary"
                @click="selectTier(tier)"
              >{{ tier.label }}</UiButton>
            </div>

            <div v-if="hasCardFields" class="buff-fields">
              <UiField
                v-if="inspection.stackSpec"
                :for-id="factFieldId(inspection.stackSpec.key)"
                :label="inspection.stackSpec.label"
                :label-title="inspection.stackSpec.tooltip"
                class="buff-field"
              >
                <UiNumberStepper
                  :input-id="factFieldId(inspection.stackSpec.key)"
                  :label="inspection.stackSpec.label"
                  :model-value="inspection.stackSpec.value"
                  :minimum="inspection.stackSpec.mode === 'stacks' ? 1 : 0"
                  :maximum="inspection.stackSpec.max"
                  :step="1"
                  :disabled="locked"
                  @update:model-value="commitBuffStack(inspection.stackSpec, $event)"
                />
              </UiField>

              <template v-for="spec in inspection.factSpecs ?? []" :key="spec.key">
                <UiField
                  v-if="spec.type.kind === 'boolean'"
                  :for-id="factFieldId(spec.key)"
                  :label="spec.label"
                  :label-title="spec.tooltip"
                  class="buff-field"
                >
                  <select
                    :id="factFieldId(spec.key)"
                    :disabled="locked"
                    :value="spec.value.kind === 'boolean' && spec.value.value ? 'true' : 'false'"
                    @change="setFactBoolean(spec.key, ($event.target as HTMLSelectElement).value === 'true')"
                  >
                    <option value="true">是</option>
                    <option value="false">否</option>
                  </select>
                </UiField>

                <UiField
                  v-else-if="spec.type.kind === 'enum'"
                  :for-id="factFieldId(spec.key)"
                  :label="spec.label"
                  :label-title="spec.tooltip"
                  class="buff-field"
                >
                  <select
                    :id="factFieldId(spec.key)"
                    :disabled="locked"
                    :value="spec.value.kind === 'enum' ? spec.value.value : ''"
                    @change="setFactEnum(spec.key, ($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="option in spec.type.values" :key="option" :value="option">{{ buffEnumLabel(option) }}</option>
                  </select>
                </UiField>

                <UiField
                  v-else-if="spec.type.kind === 'quantity'"
                  :for-id="factFieldId(spec.key)"
                  :label="spec.label"
                  :label-title="spec.tooltip"
                  class="buff-field"
                >
                  <UiNumberStepper
                    :input-id="factFieldId(spec.key)"
                    :label="spec.label"
                    :model-value="factNumericDisplayValue(spec)"
                    :minimum="factNumericMin(spec)"
                    :maximum="factNumericMax(spec)"
                    :step="factNumericStep(spec)"
                    :allow-decimal="spec.isRatio || (!spec.type.integer && spec.type.unit !== 'count')"
                    :disabled="locked"
                    @update:model-value="commitFactQuantity(spec, $event)"
                  />
                </UiField>
              </template>
            </div>
          </div>
        </div>

        <div v-if="metaItems.length" class="inspector-meta-grid">
          <div v-for="item in metaItems" :key="item.label" class="inspector-meta-item ui-tabular">
            <span>{{ item.label }}</span>
            <strong>{{ item.value }}</strong>
          </div>
        </div>
      </div>
    </UiPanel>

    <!-- 2. 时间轴记录（与伤害/动作浮窗统一版式并排第二） -->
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
        <fieldset v-if="hasEditControls" class="buff-edit-fields" :disabled="locked">
          <legend class="sr-only">状态与区间控制</legend>

          <div v-if="isConfirmedEditable" class="buff-time-grid">
            <UiField :for-id="`${idPrefix}-start`" :label="`开始时刻（${unitName}）`">
              <input
                :id="`${idPrefix}-start`"
                class="axis-compact-input"
                type="number"
                min="0"
                :max="timeMax"
                :step="timeStep"
                :aria-label="`增益开始时刻（${unitName}）`"
                :value="formattedStart"
                @change="updateBuffStart"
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
                :aria-label="`增益结束时刻（${unitName}）`"
                :value="formattedEnd"
                @change="updateBuffEnd"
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
                :aria-label="`增益持续时长（${unitName}）`"
                :value="formattedDuration"
                @change="updateBuffDuration"
              >
            </UiField>
          </div>

          <div v-if="hasSecondaryControls" class="buff-params-grid">
            <UiField
              v-if="isConfirmedEditable && activeRecipientSpec"
              :for-id="`${idPrefix}-recipient`"
              :label="activeRecipientSpec.label"
            >
              <select
                :id="`${idPrefix}-recipient`"
                class="axis-compact-select"
                :aria-label="activeRecipientSpec.label"
                :value="activeRecipientSpec.recipientId"
                @change="updateBuffRecipient"
              >
                <option v-for="cand in activeRecipientSpec.candidates" :key="cand.id" :value="cand.id">
                  {{ cand.name }}
                </option>
              </select>
            </UiField>

            <UiField
              v-if="activeRecipientSpec?.canSplit && isConfirmedEditable"
              :for-id="splitSelectId"
              label="拆出后半段给"
            >
              <div class="buff-inline-control">
                <select
                  :id="splitSelectId"
                  v-model="splitTargetId"
                  class="axis-compact-select"
                  aria-label="拆分目标队员"
                >
                  <option
                    v-for="cand in activeRecipientSpec.candidates"
                    :key="`split-${cand.id}`"
                    :value="cand.id"
                  >
                    {{ cand.name }}
                  </option>
                </select>
                <UiButton
                  variant="soft"
                  tone="primary"
                  size="md"
                  title="从当前区间中点拆分为两段，后半段归属所选队员"
                  @click="splitBuffToTeammate"
                >
                  拆段
                </UiButton>
              </div>
            </UiField>

            <UiField
              v-if="inspection.revisionSpec"
              :for-id="revisionInputId"
              label="数值覆写（留空按规则）"
            >
              <div class="buff-inline-control">
                <input
                  :id="revisionInputId"
                  class="axis-compact-input"
                  type="number"
                  step="any"
                  placeholder="规则默认"
                  aria-label="效果修订数值"
                  :value="inspection.revisionSpec.currentValue ?? ''"
                  @change="updateRevisionValue(inspection.revisionSpec.instanceId, inspection.revisionSpec.unit, $event)"
                >
                <UiButton
                  v-if="inspection.revisionSpec.currentValue !== undefined"
                  variant="soft"
                  tone="info"
                  size="md"
                  @click="emit('buff-edit', { kind: 'set-revision-value', instanceId: inspection.revisionSpec.instanceId, value: null })"
                >
                  清除覆写
                </UiButton>
              </div>
            </UiField>
          </div>
        </fieldset>
        <span v-else class="axis-muted">常驻增益随全轴自动生效，无独立时间区间参数。</span>
      </div>
    </UiPanel>
  </div>
</template>
