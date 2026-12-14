<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  cursorInputStep,
  formatCursorInputValue,
  parseCursorInputValue,
  timelineMinPositiveInput,
  timeUnitLabel,
  type TimeUnit,
} from '../../domain/timeline';

const props = withDefaults(defineProps<{
  damageCount: number;
  timeUnit?: TimeUnit;
  fps?: number;
  dock?: 'bottom' | 'right' | 'floating';
}>(), {
  timeUnit: 's',
  fps: 60,
  dock: 'floating',
});

const emit = defineEmits<{
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
}>();

const shiftStepMs = ref(100);
const unitName = computed(() => timeUnitLabel(props.timeUnit));
const stepAttr = computed(() => cursorInputStep(props.timeUnit));
const minPositive = computed(() => timelineMinPositiveInput(props.timeUnit));
const shiftInput = ref(formatCursorInputValue(shiftStepMs.value, props.timeUnit, props.fps));

watch(() => [props.timeUnit, props.fps] as const, ([unit, fps]) => {
  shiftInput.value = formatCursorInputValue(shiftStepMs.value, unit, fps);
});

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
  <div class="axis-dock-grid" :class="`dock-${dock}`">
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
</template>

<style scoped>
label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
  min-width: 0;
}
</style>
