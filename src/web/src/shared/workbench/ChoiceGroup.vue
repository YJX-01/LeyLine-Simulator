<script setup lang="ts">
/**
 * Toggle button group supporting single- or multi-select mode inferred from whether
 * `modelValue` is an array. Publishes `--choice-count` for CSS layout sizing and uses
 * `aria-pressed` semantics within `role="group"`.
 */
import GameIcon from '../game/GameIcon.vue';
import type { UiTone } from '../ui/ui-types';

type Value = string | number;
interface ChoiceOption {
  value: Value;
  label: string;
  accessibleLabel?: string;
  icon?: string;
  title?: string;
}

const props = withDefaults(defineProps<{
  modelValue: Value | Value[];
  options: ChoiceOption[];
  label: string;
  joined?: boolean;
  stretch?: boolean;
  tone?: UiTone;
  disabled?: boolean;
  small?: boolean;
}>(), {
  tone: 'primary',
});

const emit = defineEmits<{
  'update:modelValue': [value: Value | Value[]];
}>();

function selected(value: Value) {
  return Array.isArray(props.modelValue)
    ? props.modelValue.includes(value)
    : props.modelValue === value;
}

function choose(value: Value) {
  const next = Array.isArray(props.modelValue)
    ? (selected(value)
      ? props.modelValue.filter(item => item !== value)
      : [...props.modelValue, value])
    : value;
  emit('update:modelValue', next);
}
</script>

<template>
  <div
    class="choice-group"
    :class="{ joined, small, stretch }"
    :data-tone="tone"
    role="group"
    :aria-label="label"
    :style="{ '--choice-count': options.length }"
  >
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :aria-label="option.accessibleLabel ?? option.label"
      :title="option.title"
      :aria-pressed="selected(option.value)"
      :disabled="disabled"
      @click="choose(option.value)"
    >
      <GameIcon v-if="option.icon" kind="stats" :id="option.icon" :size="22" />
      <span>{{ option.label }}</span>
    </button>
  </div>
</template>
