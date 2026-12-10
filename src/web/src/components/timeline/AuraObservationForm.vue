<script setup lang="ts">
import { ref, watch } from 'vue';
import type { AuraObservation } from '@leyline/schema';
import { realElementLabel } from '../../domain/shared/workbench-labels';

const props = defineProps<{ members: { id: string; name?: string }[]; actor: string }>();
const emit = defineEmits<{ apply: [actor: string, aura: AuraObservation] }>();
const owner = ref(props.actor);
const element = ref<AuraObservation['element']>('pyro');
const seconds = ref<number | ''>('');
const elements = ['pyro', 'hydro', 'cryo', 'electro'] as const;
watch(() => props.actor, id => { owner.value = id; });
</script>

<template>
  <div class="aura-record">
    <label>
      受到附着的队员
      <select v-model="owner">
        <option v-for="m in members" :key="m.id" :value="m.id">{{ m.name ?? m.id }}</option>
      </select>
    </label>
    <label>
      附着元素
      <select v-model="element">
        <option v-for="e in elements" :key="e" :value="e">{{ realElementLabel(e) }}</option>
      </select>
    </label>
    <label>
      减时前剩余时间（秒）
      <input v-model.number="seconds" type="number" min="0" max="3600" step="0.001" placeholder="0 表示已清除">
    </label>
    <button
      class="ui-action"
      type="button"
      :disabled="seconds === '' || seconds < 0 || seconds > 3600"
      @click="emit('apply', owner, { element, baseDurationMs: Math.round(Number(seconds) * 1000) })"
    >
      记录附着
    </button>
  </div>
</template>

<style scoped>
.aura-record {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 10px;
}

.aura-record > label {
  flex: 1 1 160px;
  min-width: 0;
  display: grid;
  gap: 6px;
}
</style>
