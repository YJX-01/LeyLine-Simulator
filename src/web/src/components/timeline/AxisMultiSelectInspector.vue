<script setup lang="ts">
import { ref } from 'vue';

withDefaults(defineProps<{
  damageCount: number;
  dock?: 'bottom' | 'right' | 'floating';
}>(), {
  dock: 'floating',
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
  <div class="axis-dock-grid" :class="`dock-${dock}`">
    <div class="axis-dock-col">
      <label>
        平移步长（毫秒）
        <input v-model.number="shiftStepMs" class="axis-compact-input" type="number" step="10">
      </label>
      <div class="axis-two-col">
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', -Math.abs(shiftStepMs || 100))">提前</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('batch-shift', Math.abs(shiftStepMs || 100))">延后</button>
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
