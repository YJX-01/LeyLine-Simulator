<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EvaluationResult, Project, Value } from '@leyline/schema';
import {
  cursorInputStep,
  defaultOverrideValueForVariable,
  formatCursorInputValue,
  listActorStateVariables,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../domain/timeline';
import { actorLabel } from '../../domain/shared/workbench-labels';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import NumberStepper from '../ui/NumberStepper.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  defaultActorId: string;
  defaultStateKey?: string;
  defaultStartMs: number;
  defaultMode?: 'point' | 'interval';
  timeUnit?: TimeUnit;
  fps?: number;
}>(), {
  defaultStateKey: undefined,
  defaultMode: 'interval',
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  close: [];
  submit: [payload: { actor: string; stateKey: string; mode: 'point' | 'interval'; startMs: number; endMs?: number; value: Value }];
}>();

const actors = computed(() => props.project.candidate.actors);
const initialActor = props.defaultActorId || props.project.candidate.actors[0]?.id || '';
const initialVars = listActorStateVariables(props.project, props.result, initialActor);
const initialPreferred = (props.defaultStateKey ? initialVars.find(v => v.key === props.defaultStateKey) : undefined)
  ?? initialVars.find(v => v.type.kind === 'quantity')
  ?? initialVars[0];

const actorId = ref(initialActor);
const stateKey = ref(initialPreferred?.key ?? '');
const mode = ref<'point' | 'interval'>(props.defaultMode);
const startInput = ref(formatCursorInputValue(props.defaultStartMs, props.timeUnit, props.fps));
const endInput = ref(formatCursorInputValue(props.defaultStartMs + 5000, props.timeUnit, props.fps));
const boolValue = ref(true);
const numValue = ref(1);
const error = ref('');

const unitName = computed(() => timeUnitLabel(props.timeUnit));
const timeStep = computed(() => cursorInputStep(props.timeUnit));
const timeMax = computed(() => timelineInputMax(props.timeUnit, props.fps));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));

const variables = computed(() => listActorStateVariables(props.project, props.result, actorId.value));
const activeVariable = computed(() => variables.value.find(v => v.key === stateKey.value));

function syncDefaultsForVariable() {
  const variable = activeVariable.value;
  if (!variable) return;
  const def = defaultOverrideValueForVariable(variable);
  if (def.kind === 'boolean') {
    boolValue.value = def.value;
  } else if (def.kind === 'quantity') {
    numValue.value = variable.isRatio ? Math.round(def.value * 100) : def.value;
  }
}

syncDefaultsForVariable();

watch(actorId, next => {
  const vars = listActorStateVariables(props.project, props.result, next);
  if (!vars.some(v => v.key === stateKey.value)) {
    const preferred = vars.find(v => v.type.kind === 'quantity') ?? vars[0];
    stateKey.value = preferred?.key ?? '';
    syncDefaultsForVariable();
  }
});

watch(stateKey, () => {
  syncDefaultsForVariable();
});

const sliderMax = computed(() => {
  const v = activeVariable.value;
  if (!v || v.type.kind !== 'quantity') return 10;
  if (v.capacity !== null) return v.isRatio ? Math.round(v.capacity * 100) : v.capacity;
  return v.isRatio ? 200 : 10;
});

const sliderStep = computed(() => {
  const v = activeVariable.value;
  if (!v || v.type.kind !== 'quantity') return 1;
  if (v.isRatio) return 5;
  return v.type.unit === 'count' ? 1 : 1;
});

const quickPresets = computed<{ label: string; displayValue: number }[]>(() => {
  const v = activeVariable.value;
  if (!v || v.type.kind !== 'quantity') return [];
  if (v.isRatio) {
    const maxPct = Math.round((v.capacity ?? 2) * 100);
    const list = [0, 30, 130, maxPct].filter((n, idx, arr) => n <= maxPct && arr.indexOf(n) === idx);
    return list.map(n => ({ label: n === maxPct ? `满 ${n}%` : `${n}%`, displayValue: n }));
  }
  const cap = v.capacity;
  if (cap !== null && cap > 0) {
    const raw = cap <= 4
      ? Array.from({ length: cap + 1 }, (_, i) => i)
      : [0, Math.round(cap / 2), cap];
    return [...new Set(raw)].map(n => ({ label: n === cap ? `满层 (${n})` : `${n}`, displayValue: n }));
  }
  return [
    { label: '0', displayValue: 0 },
    { label: '1', displayValue: 1 },
  ];
});

function setDurationSeconds(seconds: number) {
  const parsedStart = Number(startInput.value);
  const baseMs = Number.isFinite(parsedStart) && parsedStart >= 0
    ? parseCursorInputValue(parsedStart, props.timeUnit, props.fps)
    : props.defaultStartMs;
  endInput.value = formatCursorInputValue(baseMs + seconds * 1000, props.timeUnit, props.fps);
}

function submit() {
  const variable = activeVariable.value;
  if (!actorId.value || !variable) {
    error.value = '当前角色暂无可手动设定的专属状态。';
    return;
  }
  const parsedStart = Number(startInput.value);
  if (!Number.isFinite(parsedStart) || parsedStart < 0) {
    error.value = '请填写合法的开始时刻。';
    return;
  }
  const startMs = parseCursorInputValue(parsedStart, props.timeUnit, props.fps);
  let endMs: number | undefined;
  if (mode.value === 'interval') {
    const parsedEnd = Number(endInput.value);
    if (!Number.isFinite(parsedEnd) || parsedEnd < 0) {
      error.value = '请填写合法的结束时刻。';
      return;
    }
    endMs = parseCursorInputValue(parsedEnd, props.timeUnit, props.fps);
    if (endMs <= startMs) {
      error.value = '结束时刻必须大于开始时刻。';
      return;
    }
  }

  let value: Value;
  if (variable.type.kind === 'boolean') {
    value = { kind: 'boolean', value: boolValue.value };
  } else if (variable.type.kind === 'quantity') {
    if (!Number.isFinite(numValue.value) || numValue.value < 0) {
      error.value = '请填写非负数值。';
      return;
    }
    let raw = variable.isRatio ? numValue.value / 100 : numValue.value;
    if (variable.type.unit === 'count' || variable.type.integer) raw = Math.round(raw);
    if (variable.capacity !== null) raw = Math.min(variable.capacity, raw);
    value = { kind: 'quantity', unit: variable.type.unit, value: raw };
  } else {
    value = { kind: 'enum', value: variable.type.values[0] ?? 'default' };
  }

  error.value = '';
  emit('submit', {
    actor: actorId.value,
    stateKey: variable.key,
    mode: mode.value,
    startMs,
    ...(endMs !== undefined ? { endMs } : {}),
    value,
  });
}
</script>

<template>
  <WorkbenchDialog
    title="手动设定角色状态"
    size="filter"
    sticky-footer
    @close="emit('close')"
  >
    <div class="state-dialog-body">
      <div class="dialog-grid">
        <label class="dialog-field">
          <span>角色</span>
          <select v-model="actorId">
            <option v-for="actor in actors" :key="actor.id" :value="actor.id">
              {{ actorLabel(project, actor.id) }}
            </option>
          </select>
        </label>

        <label class="dialog-field">
          <span>要设定的状态</span>
          <select v-model="stateKey" :disabled="!variables.length">
            <option v-if="!variables.length" value="">当前角色暂无专属状态</option>
            <option v-for="variable in variables" :key="variable.key" :value="variable.key">
              {{ variable.label }}{{ variable.capacity !== null ? `（上限 ${variable.isRatio ? `${Math.round(variable.capacity * 100)}%` : variable.capacity}）` : '' }}
            </option>
          </select>
        </label>
      </div>

      <div class="dialog-field">
        <span>生效方式</span>
        <ChoiceGroup
          joined
          small
          label="状态生效方式"
          tone="anemo"
          :model-value="mode"
          :options="[
            { value: 'interval', label: '按时间段' },
            { value: 'point', label: '从此刻起' },
          ]"
          @update:model-value="mode = $event as 'point' | 'interval'"
        />
        <p class="field-tip">
          {{ mode === 'interval' ? '只在起止时间段内按此数值计算，结束后恢复动作自动推演。' : '从这个时刻开始改成此数值，一直延续到下一次手动设定或轴末。' }}
        </p>
      </div>

      <div class="dialog-grid">
        <label class="dialog-field">
          <span>开始时刻（{{ unitName }}）</span>
          <input v-model="startInput" type="number" min="0" :max="timeMax" :step="timeStep">
        </label>
        <label v-if="mode === 'interval'" class="dialog-field">
          <span>结束时刻（{{ unitName }}）</span>
          <input v-model="endInput" type="number" :min="minPositive" :max="timeMax" :step="timeStep">
        </label>
      </div>

      <div v-if="mode === 'interval'" class="chip-row">
        <span class="chip-caption">快速时长</span>
        <button type="button" class="ui-action soft" data-size="sm" @click="setDurationSeconds(3)">3秒</button>
        <button type="button" class="ui-action soft" data-size="sm" @click="setDurationSeconds(5)">5秒</button>
        <button type="button" class="ui-action soft" data-size="sm" @click="setDurationSeconds(10)">10秒</button>
        <button type="button" class="ui-action soft" data-size="sm" @click="setDurationSeconds(15)">15秒</button>
      </div>

      <div v-if="activeVariable" class="dialog-field">
        <div class="value-head">
          <span>{{ activeVariable.isRatio ? '目标数值（%）' : '目标数值' }}</span>
          <strong v-if="activeVariable.type.kind === 'quantity'" class="value-readout">
            {{ numValue }}{{ activeVariable.isRatio ? '%' : (activeVariable.capacity !== null ? ` / ${activeVariable.capacity}` : '') }}
          </strong>
        </div>

        <ChoiceGroup
          v-if="activeVariable.type.kind === 'boolean'"
          joined
          small
          label="状态开关"
          tone="hydro"
          :model-value="boolValue ? 'on' : 'off'"
          :options="[
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]"
          @update:model-value="boolValue = $event === 'on'"
        />

        <template v-else-if="activeVariable.type.kind === 'quantity'">
          <NumberStepper
            :label="activeVariable.isRatio ? `${activeVariable.label}（%）` : activeVariable.label"
            :model-value="numValue"
            :minimum="0"
            :maximum="activeVariable.capacity !== null ? sliderMax : undefined"
            :step="sliderStep"
            :allow-decimal="!activeVariable.type.integer && activeVariable.type.unit !== 'count'"
            @update:model-value="numValue = $event"
          />
          <div v-if="quickPresets.length" class="chip-row">
            <button
              v-for="preset in quickPresets"
              :key="preset.label"
              type="button"
              class="ui-action soft"
              data-size="sm"
              @click="numValue = preset.displayValue"
            >
              {{ preset.label }}
            </button>
          </div>
        </template>
      </div>

      <p v-if="error" class="dialog-error" role="alert">{{ error }}</p>
    </div>

    <template #footer>
      <div class="dialog-footer-actions">
        <button type="button" class="ui-action soft" data-size="md" @click="emit('close')">取消</button>
        <button type="button" class="ui-action" data-size="md" :disabled="!activeVariable" @click="submit">确定设定</button>
      </div>
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.state-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dialog-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.dialog-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--font-control);
}

.dialog-field > span,
.value-head > span {
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}

.value-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.value-readout {
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  color: var(--ink);
}

.field-tip {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.45;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.chip-caption {
  font-size: 12px;
  color: var(--muted);
  margin-right: 2px;
}

.dialog-error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}

.dialog-footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
