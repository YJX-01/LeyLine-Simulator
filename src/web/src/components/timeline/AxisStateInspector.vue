<script setup lang="ts">
import { computed } from 'vue';
import type { EvaluationResult, Project, StateOverride, Value } from '@leyline/schema';
import {
  cursorInputStep,
  defaultOverrideValueForVariable,
  formatCursorInputValue,
  formatTimelineRange,
  formatTimelineTime,
  listActorStateVariables,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type ProjectedStateItem,
  type TimeUnit,
} from '../../domain/timeline';
import { actorLabel } from '../../domain/shared/workbench-labels';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import NumberStepper from '../ui/NumberStepper.vue';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; mode: 'point' | 'interval'; startMs: number; endMs?: number; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> & { mode?: 'point' | 'interval' } }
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

const overrideRecord = computed(() =>
  props.item.overrideId
    ? props.project.stateOverrides?.find(entry => entry.id === props.item.overrideId)
    : undefined,
);

const actorName = computed(() => actorLabel(props.project, props.item.actorId));
const variables = computed(() => listActorStateVariables(props.project, props.result, props.item.actorId));
const currentVariable = computed(() =>
  variables.value.find(entry => entry.key === (overrideRecord.value?.stateKey ?? props.item.stateKey)),
);

const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));

const startInput = computed(() =>
  formatCursorInputValue(overrideRecord.value?.startMs ?? props.item.startMs, props.timeUnit, props.fps),
);
const endInput = computed(() =>
  overrideRecord.value?.endMs !== undefined
    ? formatCursorInputValue(overrideRecord.value.endMs, props.timeUnit, props.fps)
    : '',
);

const timeSummary = computed(() => {
  if (props.item.openEnded) {
    return `${formatTimelineTime(props.item.startMs, props.timeUnit, props.fps)} 起（延续至轴末）`;
  }
  return formatTimelineRange(props.item.startMs, props.item.endMs, props.timeUnit, props.fps);
});

const isRatio = computed(() => currentVariable.value?.isRatio ?? props.item.isRatio);
const capacity = computed(() => currentVariable.value?.capacity ?? props.item.capacity);
const valueType = computed(() => currentVariable.value?.type ?? props.item.valueType);

const numericDisplayValue = computed(() => {
  const val = overrideRecord.value?.value ?? props.item.value;
  if (!val || val.kind !== 'quantity') return 0;
  return isRatio.value ? Number((val.value * 100).toFixed(1)) : Number(val.value.toFixed(2));
});

const sliderMax = computed(() => {
  if (capacity.value !== null) return isRatio.value ? Math.round(capacity.value * 100) : capacity.value;
  return isRatio.value ? 200 : 10;
});

const quickPresets = computed<{ label: string; value: Value }[]>(() => {
  const type = valueType.value;
  if (type.kind !== 'quantity') return [];
  const unit = type.unit;
  if (isRatio.value) {
    const cap = capacity.value ?? 2;
    const raw = [0, 0.3, 1.3, cap].filter((v, idx, arr) => v <= cap && arr.indexOf(v) === idx);
    return raw.map(v => ({
      label: v === cap ? `满 ${Math.round(v * 100)}%` : `${Math.round(v * 100)}%`,
      value: { kind: 'quantity', unit, value: v },
    }));
  }
  const cap = capacity.value;
  if (cap !== null && cap > 0) {
    const raw = cap <= 4
      ? Array.from({ length: cap + 1 }, (_, i) => i)
      : [0, Math.round(cap / 2), cap];
    return [...new Set(raw)].map(v => ({
      label: v === cap ? `满层 (${v})` : `${v}`,
      value: { kind: 'quantity', unit, value: v },
    }));
  }
  return [
    { label: '0', value: { kind: 'quantity', unit, value: 0 } },
    { label: '1', value: { kind: 'quantity', unit, value: 1 } },
  ];
});

function createManualFromDerived(mode: 'point' | 'interval') {
  if (props.locked) return;
  const fallbackVal = props.item.value
    ?? (currentVariable.value ? defaultOverrideValueForVariable(currentVariable.value) : { kind: 'boolean' as const, value: true });
  emit('state-edit', {
    kind: 'create',
    actor: props.item.actorId,
    stateKey: props.item.stateKey,
    mode,
    startMs: props.item.startMs,
    ...(mode === 'interval' ? { endMs: Math.max(props.item.startMs + 500, props.item.endMs) } : {}),
    value: fallbackVal,
  });
}

function updateStateKey(event: Event) {
  if (props.locked || !overrideRecord.value) return;
  const nextKey = (event.target as HTMLSelectElement).value;
  const targetVar = variables.value.find(entry => entry.key === nextKey);
  const nextVal = targetVar ? defaultOverrideValueForVariable(targetVar) : overrideRecord.value.value;
  emit('state-edit', {
    kind: 'update',
    id: overrideRecord.value.id,
    patch: { stateKey: nextKey, value: nextVal },
  });
}

function updateMode(mode: 'point' | 'interval') {
  if (props.locked || !overrideRecord.value) return;
  emit('state-edit', {
    kind: 'update',
    id: overrideRecord.value.id,
    patch: {
      mode,
      ...(mode === 'interval' && overrideRecord.value.endMs === undefined
        ? { endMs: Math.max(overrideRecord.value.startMs + 1000, overrideRecord.value.startMs + 5000) }
        : {}),
    },
  });
}

function updateStart(event: Event) {
  if (props.locked || !overrideRecord.value) return;
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) return;
  const startMs = parseCursorInputValue(raw, props.timeUnit, props.fps);
  const patch: Partial<Omit<StateOverride, 'id' | 'actor'>> = { startMs };
  if (overrideRecord.value.endMs !== undefined && overrideRecord.value.endMs <= startMs) {
    patch.endMs = startMs + 500;
  }
  emit('state-edit', { kind: 'update', id: overrideRecord.value.id, patch });
}

function updateEnd(event: Event) {
  if (props.locked || !overrideRecord.value) return;
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) return;
  const endMs = Math.max(overrideRecord.value.startMs + 1, parseCursorInputValue(raw, props.timeUnit, props.fps));
  emit('state-edit', { kind: 'update', id: overrideRecord.value.id, patch: { endMs } });
}

function setBooleanValue(next: boolean) {
  if (props.locked || !overrideRecord.value) return;
  emit('state-edit', {
    kind: 'update',
    id: overrideRecord.value.id,
    patch: { value: { kind: 'boolean', value: next } },
  });
}

function commitNumericRaw(rawDisplay: number) {
  if (props.locked || !overrideRecord.value) return;
  const type = valueType.value;
  if (type.kind !== 'quantity' || !Number.isFinite(rawDisplay) || rawDisplay < 0) return;
  let value = isRatio.value ? rawDisplay / 100 : rawDisplay;
  if (type.unit === 'count' || type.integer) value = Math.round(value);
  if (capacity.value !== null) value = Math.min(capacity.value, value);
  emit('state-edit', {
    kind: 'update',
    id: overrideRecord.value.id,
    patch: { value: { kind: 'quantity', unit: type.unit, value } },
  });
}

function applyPreset(value: Value) {
  if (props.locked || !overrideRecord.value) return;
  emit('state-edit', { kind: 'update', id: overrideRecord.value.id, patch: { value } });
}

function removeCurrent() {
  if (props.locked || !overrideRecord.value) return;
  emit('state-edit', { kind: 'delete', id: overrideRecord.value.id });
}
</script>

<template>
  <div class="state-inspector" :class="`dock-${dock}`">
    <div class="axis-kv-grid">
      <div class="axis-kv-line"><span>角色</span><strong>{{ actorName }}</strong></div>
      <div class="axis-kv-line"><span>状态</span><strong>{{ item.stateLabel }}</strong></div>
      <div class="axis-kv-line"><span>当前数值</span><strong>{{ item.valueText }}</strong></div>
      <div class="axis-kv-line"><span>生效时间</span><strong>{{ timeSummary }}</strong></div>
      <div class="axis-kv-line">
        <span>来源</span>
        <strong>{{ item.kind === 'override' ? (item.overrideKind === 'point' ? '手动设定（从此起）' : '手动设定（时间段）') : '由动作自动推演' }}</strong>
      </div>
    </div>

    <div v-if="item.kind === 'derived'" class="state-actions">
      <p class="state-hint">这段状态是根据动作自动算出来的。如果想改层数或提前结束，可以直接转成手动设定。</p>
      <div class="state-btn-row">
        <button type="button" class="ui-action" data-size="md" :disabled="locked" @click="createManualFromDerived('interval')">
          手动调整此段
        </button>
        <button type="button" class="ui-action soft" data-size="md" :disabled="locked" @click="createManualFromDerived('point')">
          从此点改数值
        </button>
      </div>
    </div>

    <div v-else-if="overrideRecord" class="state-editor">
      <label class="axis-field">
        <span>要设定的状态</span>
        <select :value="overrideRecord.stateKey" :disabled="locked" @change="updateStateKey">
          <option v-for="variable in variables" :key="variable.key" :value="variable.key">
            {{ variable.label }}
          </option>
        </select>
      </label>

      <div class="axis-field">
        <span>生效方式</span>
        <ChoiceGroup
          joined
          small
          label="状态生效方式"
          tone="anemo"
          :disabled="locked"
          :model-value="overrideRecord.endMs === undefined ? 'point' : 'interval'"
          :options="[
            { value: 'interval', label: '按时间段' },
            { value: 'point', label: '从此刻起' },
          ]"
          @update:model-value="updateMode($event as 'point' | 'interval')"
        />
      </div>

      <div class="state-time-grid">
        <label class="axis-field">
          <span>开始时刻（{{ unitName }}）</span>
          <input
            type="number"
            :value="startInput"
            min="0"
            :max="timeMax"
            :step="timeStep"
            :disabled="locked"
            @change="updateStart"
          >
        </label>
        <label v-if="overrideRecord.endMs !== undefined" class="axis-field">
          <span>结束时刻（{{ unitName }}）</span>
          <input
            type="number"
            :value="endInput"
            :min="minPositive"
            :max="timeMax"
            :step="timeStep"
            :disabled="locked"
            @change="updateEnd"
          >
        </label>
      </div>

      <div class="axis-field">
        <span>{{ isRatio ? '目标数值（%）' : '目标数值' }}</span>
        <ChoiceGroup
          v-if="valueType.kind === 'boolean'"
          joined
          small
          label="状态开关"
          tone="hydro"
          :disabled="locked"
          :model-value="overrideRecord.value.kind === 'boolean' && overrideRecord.value.value ? 'on' : 'off'"
          :options="[
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]"
          @update:model-value="setBooleanValue($event === 'on')"
        />
        <template v-else-if="valueType.kind === 'quantity'">
          <NumberStepper
            :label="isRatio ? `${item.stateLabel}（%）` : item.stateLabel"
            :model-value="numericDisplayValue"
            :minimum="0"
            :maximum="capacity !== null ? sliderMax : undefined"
            :step="isRatio ? 5 : 1"
            :allow-decimal="!valueType.integer && valueType.unit !== 'count'"
            :disabled="locked"
            @update:model-value="commitNumericRaw($event)"
          />
          <div v-if="quickPresets.length" class="state-presets">
            <button
              v-for="preset in quickPresets"
              :key="preset.label"
              type="button"
              class="ui-action soft"
              data-size="sm"
              :disabled="locked"
              @click="applyPreset(preset.value)"
            >
              {{ preset.label }}
            </button>
          </div>
        </template>
      </div>

      <div class="state-footer">
        <button type="button" class="ui-action danger soft" data-size="sm" :disabled="locked" @click="removeCurrent">
          恢复自动（删除手动设定）
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.state-inspector {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.state-hint {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}

.state-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.state-time-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px;
}

.state-btn-row,
.state-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.state-presets {
  margin-top: 6px;
}

.state-footer {
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
}
</style>
