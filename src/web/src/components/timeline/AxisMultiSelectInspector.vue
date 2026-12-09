<script setup lang="ts">
import { ref } from 'vue';

withDefaults(defineProps<{
  damageCount: number;
  dock?: 'bottom' | 'right';
}>(), {
  dock: 'bottom',
});

const emit = defineEmits<{
  'batch-shift': [deltaMs: number];
  'batch-clone': [];
  'batch-delete': [];
  'batch-target': [checked: boolean];
}>();

const shiftStepMs = ref(100);
</script>

<template>
  <div class="dock-grid" :class="`dock-${dock}`">
    <div class="dock-col">
      <label>
        平移步长（毫秒）
        <input v-model.number="shiftStepMs" class="compact-input" type="number" step="10">
      </label>
      <div class="two-col">
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', -Math.abs(shiftStepMs || 100))">提前</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', Math.abs(shiftStepMs || 100))">延后</button>
      </div>
    </div>
    <div class="dock-col">
      <div v-if="damageCount > 0" class="two-col">
        <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', true)">计入目标</button>
        <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-target', false)">移出目标</button>
      </div>
      <div class="two-col">
        <button type="button" class="ui-action soft" data-size="md" @click="emit('batch-clone')">克隆选区</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="pyro" @click="emit('batch-delete')">删除选区</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dock-grid {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.dock-grid.dock-bottom {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  align-items: start;
}

.dock-grid.dock-right {
  grid-template-columns: minmax(0, 1fr);
}

.dock-col {
  display: grid;
  gap: 8px;
  min-width: 0;
  align-content: start;
}

.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

label {
  display: grid;
  font-size: var(--font-timeline-compact);
  gap: 4px;
  min-width: 0;
}

input.compact-input {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-timeline-compact);
  padding: 0 8px;
}

@media (max-width: 480px) {
  .two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
