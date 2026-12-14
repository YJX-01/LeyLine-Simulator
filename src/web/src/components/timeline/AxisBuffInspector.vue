<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { Value } from '@leyline/schema';
import {
  cursorInputStep,
  formatCursorInputValue,
  formatTimelineRange,
  formatTimelineTime,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimelineBuffInspection,
  type TimelineProjectBuffEdit,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../domain/timeline';
import CalculatorChoiceCard from '../calculator/CalculatorChoiceCard.vue';
import DisclosureHeading from '../ui/DisclosureHeading.vue';
import GameIcon from '../ui/GameIcon.vue';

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
  edit: [id: string, edit: TimelineRecordEdit];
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
  const info = props.inspection;
  if (!info.parentRecordId || !info.bar.recordId) return;
  emit('buff-edit', { kind: 'ungroup', id: info.bar.recordId });
}

const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));
const formattedStart = computed(() => formatCursorInputValue(props.inspection.startMs, props.timeUnit, props.fps));
const formattedEnd = computed(() => formatCursorInputValue(props.inspection.endMs, props.timeUnit, props.fps));
const formattedDuration = computed(() => formatCursorInputValue(props.inspection.durationMs, props.timeUnit, props.fps));
const minEndInput = computed(() => {
  const startVal = Number(formattedStart.value);
  return Number.isFinite(startVal) ? Number((startVal + minPositive.value).toFixed(2)) : minPositive.value;
});

function updateBuffStart(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val) || val < 0) return;
  emit('move-time', info.bar.recordId, parseCursorInputValue(val, props.timeUnit, props.fps));
}

function updateBuffEnd(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val) || val < 0) return;
  const nextEndMs = Math.max(info.startMs + 1, parseCursorInputValue(val, props.timeUnit, props.fps));
  emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, endMs: nextEndMs });
}

function updateBuffDuration(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const raw = (event.target as HTMLInputElement).value.trim();
  if (!raw) {
    emit('buff-edit', { kind: 'set-range', id: info.bar.recordId, durationMs: undefined });
    return;
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0) return;
  emit('buff-edit', {
    kind: 'set-range',
    id: info.bar.recordId,
    durationMs: Math.max(1, parseCursorInputValue(val, props.timeUnit, props.fps)),
  });
}

function updateBuffStack(key: string, max: number, event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  const val = parseInputNumber(event);
  if (!info.isConfirmedRecord || !info.bar.recordId || !Number.isFinite(val)) return;
  const clamped = Math.max(0, Math.min(max, Math.round(val)));
  emit('buff-edit', {
    kind: 'set-fact',
    id: info.bar.recordId,
    key,
    value: { kind: 'quantity', unit: 'count', value: clamped },
  });
}

const idPrefix = useId();
const splitSelectId = useId();
const revisionInputId = useId();
const infoExpanded = ref(true);
const timelineExpanded = ref(true);

const activeRecipientSpec = computed(() => props.inspection.recipientSpec ?? (
  props.inspection.handoffSpec
    ? { ...props.inspection.handoffSpec, label: '接力受益队员', canSplit: false }
    : undefined
));

const isConfirmedEditable = computed(() => Boolean(props.inspection.isConfirmedRecord && props.inspection.bar.recordId));

const hasSecondaryControls = computed(() => Boolean(
  (isConfirmedEditable.value && (props.inspection.stackSpec || activeRecipientSpec.value))
  || props.inspection.revisionSpec,
));

const hasEditControls = computed(() => isConfirmedEditable.value || Boolean(props.inspection.revisionSpec));

const metaItems = computed<readonly { label: string; value: string }[]>(() => {
  const info = props.inspection;
  const items: { label: string; value: string }[] = [
    { label: '来源', value: info.sourceLabel },
    { label: '受益者', value: info.recipientSummary },
    {
      label: '覆盖区间',
      value: info.bar.permanent
        ? '常驻生效（全轴覆盖）'
        : formatTimelineRange(info.startMs, info.endMs, props.timeUnit, props.fps),
    },
  ];
  if (!info.bar.permanent) {
    items.push({
      label: '持续时长',
      value: `${formatTimelineTime(info.durationMs, props.timeUnit, props.fps)}${info.maxDurationMs ? `（默认 ${formatTimelineTime(info.maxDurationMs, props.timeUnit, props.fps)}）` : ''}`,
    });
  }
  if (info.parentRecordId && info.parentRecordLabel) {
    items.push({ label: '所属组合', value: info.parentRecordLabel });
  }
  if (info.bar.snapshot) {
    items.push({ label: '快照状态', value: '已锁面板' });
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
  const info = props.inspection;
  const target = splitTargetId.value;
  if (!info.isConfirmedRecord || !info.bar.recordId || !target) return;
  const splitMs = Math.round((info.startMs + info.endMs) / 2);
  emit('buff-edit', {
    kind: 'split',
    id: info.bar.recordId,
    splitMs,
    recipientId: target,
  });
}

function updateBuffRecipient(event: Event) {
  if (props.locked) return;
  const info = props.inspection;
  if (!info.isConfirmedRecord || !info.bar.recordId) return;
  const val = (event.target as HTMLSelectElement).value;
  if (!val) return;
  emit('buff-edit', { kind: 'set-recipient', id: info.bar.recordId, recipientId: val });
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
  <div class="buff-inspector-stack">
    <!-- 1. 增益信息 -->
    <section class="library-section buff-info-card" :aria-labelledby="`${idPrefix}-info-title`">
      <header class="inspector-section-head">
        <DisclosureHeading
          title="增益信息"
          :title-id="`${idPrefix}-info-title`"
          :controls="`${idPrefix}-info-body`"
          :expanded="infoExpanded"
          @toggle="infoExpanded = !infoExpanded"
        />
        <div v-if="inspection.canToggleDisable || (inspection.parentRecordId && inspection.bar.recordId)" class="inspector-section-actions">
          <button
            v-if="inspection.canToggleDisable"
            type="button"
            class="ui-action soft buff-head-btn"
            data-size="sm"
            :data-accent="inspection.disabled ? 'anemo' : 'pyro'"
            :disabled="locked"
            @click="toggleRevision(
              inspection.bar.instanceIds,
              !inspection.disabled,
              inspection.isConfirmedRecord ? inspection.bar.recordId : undefined,
            )"
          >
            {{ inspection.disabled ? '启用增益' : '禁用增益' }}
          </button>
          <button
            v-if="inspection.parentRecordId && inspection.bar.recordId"
            type="button"
            class="ui-action soft buff-head-btn"
            data-size="sm"
            data-accent="hydro"
            :disabled="locked"
            title="解除与上级的联动，改为独立增益"
            @click="ungroupBuff"
          >
            移出组
          </button>
        </div>
      </header>

      <div :id="`${idPrefix}-info-body`" v-show="infoExpanded" class="inspector-section-body">
        <div class="buff-card-shell" :class="{ chosen: !inspection.disabled, muted: inspection.disabled }">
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
            :note="inspection.card.note"
            :note-tone="inspection.card.valueTone"
            :value="inspection.card.valueText"
            :value-tone="inspection.card.valueTone"
            :muted="inspection.disabled"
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
                :checked="!inspection.disabled"
                :disabled="locked"
                :aria-label="inspection.disabled ? '启用增益' : '禁用增益'"
                @change="toggleRevision(
                  inspection.bar.instanceIds,
                  !($event.target as HTMLInputElement).checked,
                  inspection.isConfirmedRecord ? inspection.bar.recordId : undefined,
                )"
              >
            </template>
          </CalculatorChoiceCard>
        </div>

        <div v-if="metaItems.length" class="inspector-meta-grid">
          <div v-for="item in metaItems" :key="item.label" class="inspector-meta-item">
            <span>{{ item.label }}</span>
            <strong>{{ item.value }}</strong>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. 时间轴记录（与伤害/动作浮窗统一版式并排第二） -->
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
        <fieldset v-if="hasEditControls" class="buff-edit-fields" :disabled="locked">
      <legend class="axis-sr-only">状态与区间控制</legend>

      <div v-if="isConfirmedEditable" class="buff-time-grid">
        <label>
          开始时刻（{{ unitName }}）
          <input
            class="axis-compact-input"
            type="number"
            min="0"
            :max="timeMax"
            :step="timeStep"
            :aria-label="`增益开始时刻（${unitName}）`"
            :value="formattedStart"
            @change="updateBuffStart"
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
            :aria-label="`增益结束时刻（${unitName}）`"
            :value="formattedEnd"
            @change="updateBuffEnd"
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
            :aria-label="`增益持续时长（${unitName}）`"
            :value="formattedDuration"
            @change="updateBuffDuration"
          >
        </label>
      </div>

      <div v-if="hasSecondaryControls" class="buff-params-grid">
        <label v-if="isConfirmedEditable && inspection.stackSpec">
          {{ inspection.stackSpec.label }}（0 ~ {{ inspection.stackSpec.max }}）
          <input
            class="axis-compact-input"
            type="number"
            min="0"
            :max="inspection.stackSpec.max"
            step="1"
            aria-label="增益层数"
            :value="inspection.stackSpec.value"
            @change="updateBuffStack(inspection.stackSpec.key, inspection.stackSpec.max, $event)"
          >
        </label>

        <label v-if="isConfirmedEditable && activeRecipientSpec">
          {{ activeRecipientSpec.label }}
          <select
            class="axis-compact-select"
            :aria-label="activeRecipientSpec.label"
            :value="activeRecipientSpec.recipientId"
            @change="updateBuffRecipient"
          >
            <option v-for="cand in activeRecipientSpec.candidates" :key="cand.id" :value="cand.id">
              {{ cand.name }}
            </option>
          </select>
        </label>

        <div v-if="activeRecipientSpec?.canSplit && isConfirmedEditable" class="buff-inline-field">
          <label class="buff-inline-label" :for="splitSelectId">拆出后半段给</label>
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
            <button
              type="button"
              class="ui-action soft"
              data-size="md"
              data-accent="anemo"
              title="从当前区间中点拆分为两段，后半段归属所选队员"
              @click="splitBuffToTeammate"
            >
              拆段
            </button>
          </div>
        </div>

        <div v-if="inspection.revisionSpec" class="buff-inline-field">
          <label class="buff-inline-label" :for="revisionInputId">数值覆写（留空按规则）</label>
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
            <button
              v-if="inspection.revisionSpec.currentValue !== undefined"
              type="button"
              class="ui-action soft"
              data-size="md"
              data-accent="hydro"
              @click="emit('buff-edit', { kind: 'set-revision-value', instanceId: inspection.revisionSpec.instanceId, value: null })"
            >
              清除覆写
            </button>
          </div>
        </div>
      </div>
        </fieldset>
        <span v-else class="axis-muted">常驻增益随全轴自动生效，无独立时间区间参数。</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.buff-inspector-stack {
  display: grid;
  gap: 8px;
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.buff-inspector-stack :deep(.library-section) {
  display: grid;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--control-radius);
  font-size: var(--font-timeline-compact);
  min-width: 0;
}

.buff-inspector-stack :deep(.disclosure-heading h3) {
  font-size: var(--font-body);
  line-height: 22px;
}

.inspector-section-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 8px;
}

.inspector-section-head > :deep(.disclosure-heading):only-child {
  flex: 1;
}

.inspector-section-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.inspector-section-body {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.inspector-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 14px;
  min-width: 0;
}

.inspector-meta-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
  border-top: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.inspector-meta-item > span {
  color: var(--muted);
  flex-shrink: 0;
}

.inspector-meta-item > strong {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  overflow-wrap: anywhere;
}

.buff-card-shell {
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-top: 2px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.buff-card-shell.chosen {
  border-top-color: var(--element-hydro-primary);
}

.buff-card-shell.muted {
  background: color-mix(in srgb, var(--neutral-canvas) 72%, var(--surface));
}

.buff-card-shell :deep(.choice-card) {
  min-height: 0;
}

.buff-card-shell :deep(.choice-head) {
  grid-template-columns: 36px minmax(0, 1fr);
  gap: 8px;
}

.buff-card-shell :deep(.portrait) {
  width: 36px;
  height: 36px;
}

.buff-card-shell :deep(.title),
.buff-card-shell :deep(.title strong) {
  font-size: 13px;
}

.buff-card-shell :deep(.official),
.buff-card-shell :deep(.meta-row),
.buff-card-shell :deep(.note),
.buff-card-shell :deep(.value),
.buff-card-shell :deep(.code),
.buff-card-shell :deep(.scope-tag),
.buff-card-shell :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
}

.buff-check-input {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 20px;
  height: 20px;
  min-height: 20px;
  padding: 0;
  border: 1.5px solid var(--muted);
  border-radius: 6px;
  background: var(--surface-raised);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.buff-check-input:checked {
  border-color: var(--element-hydro-deep);
  background: var(--element-hydro-deep);
}

.buff-check-input:checked::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg) translate(-1px, -1px);
}

.buff-head-btn {
  padding-inline: 8px;
}

.buff-edit-fields {
  display: grid;
  gap: 10px;
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

label,
.buff-inline-field {
  display: grid;
  font-size: var(--font-timeline-compact);
  color: var(--muted);
  gap: 4px;
  min-width: 0;
}

.buff-inline-label {
  display: block;
}

.buff-time-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

.buff-params-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: 8px;
  align-items: end;
  min-width: 0;
}

.buff-inline-control {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.buff-inline-control > :is(input, select) {
  flex: 1 1 0;
  min-width: 0;
}

.buff-inline-control > button {
  flex-shrink: 0;
}

@media (max-width: 480px) {
  .inspector-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .buff-time-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .buff-time-grid > :last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}
</style>
