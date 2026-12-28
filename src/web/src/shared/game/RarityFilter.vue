<script setup lang="ts">
/**
 * Multi-select star-rarity filter toggle group.
 * Deduplicates `rarities`, filters to 1..5, and orders descending (5★ to 1★);
 * an empty `modelValue` represents "all rarities". Binds per-rarity CSS variables.
 */
import { computed } from 'vue';

const props = defineProps<{
  modelValue: string[];
  rarities: readonly number[];
  label?: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

const options = computed(() =>
  [...new Set(props.rarities)].filter(value => value >= 1 && value <= 5).sort((a, b) => b - a),
);
const labels = ['', '一星', '二星', '三星', '四星', '五星'];

function toggle(value: number) {
  const key = String(value);
  emit(
    'update:modelValue',
    props.modelValue.includes(key)
      ? props.modelValue.filter(item => item !== key)
      : [...props.modelValue, key],
  );
}
</script>

<template>
  <div class="rarity-filter" role="group" :aria-label="label ?? '星级'">
    <button
      type="button"
      :aria-pressed="!modelValue.length"
      @click="emit('update:modelValue', [])"
    >全部</button>
    <button
      v-for="value in options"
      :key="value"
      type="button"
      class="rarity-option"
      :data-rarity="value"
      :aria-pressed="modelValue.includes(String(value))"
      :style="{
        '--rarity-background': `var(--rarity-${value}-background)`,
        '--rarity-ink': `var(--rarity-${value}-ink)`,
        '--rarity-border': `var(--rarity-${value}-border)`,
      }"
      @click="toggle(value)"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z" />
      </svg>
      {{ labels[value] }}
    </button>
  </div>
</template>
