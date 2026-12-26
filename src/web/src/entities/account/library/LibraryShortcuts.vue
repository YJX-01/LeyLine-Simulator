<script setup lang="ts">
import '../../../shared/styles/domain-library.css';
import GameIcon from '../../../shared/ui/GameIcon.vue';

const props = defineProps<{
  modelValue: string[];
  label: string;
  allLabel: string;
  kind: 'elements' | 'artifactSlots' | 'characters';
  options?: { value: string; label: string; light?: string; deep?: string }[];
  mobileColumns?: number;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>();

function toggleOption(value: string) {
  const next = props.modelValue.includes(value)
    ? props.modelValue.filter(item => item !== value)
    : [...props.modelValue, value];
  emit('update:modelValue', next);
}
</script>

<template>
  <div
    class="library-shortcuts"
    :class="{ 'mobile-grid': mobileColumns }"
    role="group"
    :aria-label="label"
    :data-kind="kind"
    :style="{ '--shortcut-columns': mobileColumns }"
  >
    <button type="button" :aria-pressed="!modelValue.length" @click="emit('update:modelValue', [])">
      {{ allLabel }}
    </button>
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :aria-label="kind === 'elements' ? `${option.label}元素` : option.label"
      :aria-pressed="modelValue.includes(option.value)"
      :style="{ '--shortcut-light': option.light, '--shortcut-deep': option.deep }"
      @click="toggleOption(option.value)"
    >
      <GameIcon :kind="kind" :id="option.value" :size="24" />
      <span>{{ option.label }}</span>
    </button>
    <slot />
  </div>
</template>
