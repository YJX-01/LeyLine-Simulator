<script setup lang="ts">
import type { StatKey } from '@leyline/schema';
import StatLabel from '../../../shared/game/StatLabel.vue';

const props = defineProps<{
  modelValue: string[];
  label: string;
  options: { stat: string; label: string }[];
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

function iconStat(stat: string): StatKey {
  return ({ hp: 'hpPercent', attack: 'attackPercent', defense: 'defensePercent' }[stat] ?? stat) as StatKey;
}

function toggle(stat: string) {
  emit(
    'update:modelValue',
    props.modelValue.includes(stat)
      ? props.modelValue.filter(value => value !== stat)
      : [...props.modelValue, stat],
  );
}
</script>

<template>
  <div class="stat-filter-choices" role="group" :aria-label="label">
    <button
      :aria-pressed="!modelValue.length"
      @click="emit('update:modelValue', [])"
    >全部</button>
    <button
      v-for="option in options"
      :key="option.stat"
      :aria-label="option.label"
      :aria-pressed="modelValue.includes(option.stat)"
      @click="toggle(option.stat)"
    >
      <StatLabel :stat="iconStat(option.stat)" icon-only />
      <span>{{ option.label }}</span>
    </button>
  </div>
</template>
