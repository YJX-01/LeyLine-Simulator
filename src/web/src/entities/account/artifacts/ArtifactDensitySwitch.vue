<script setup lang="ts">
import UiButton from '../../../shared/ui/UiButton.vue';

defineProps<{ modelValue: 'relaxed' | 'compact' }>();
const emit = defineEmits<{ 'update:modelValue': [value: 'relaxed' | 'compact'] }>();
</script>

<template>
  <div class="artifact-density-switch" role="group" aria-label="卡片密度">
    <UiButton
      tone="info"
      variant="ghost"
      :pressed="modelValue === 'relaxed'"
      @click="emit('update:modelValue', 'relaxed')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="7" height="14" rx="1" />
        <path d="M14 7h7M14 12h7M14 17h7" />
      </svg>
      疏松
    </UiButton>
    <UiButton
      tone="special"
      variant="ghost"
      :pressed="modelValue === 'compact'"
      @click="emit('update:modelValue', 'compact')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="7" height="6" rx="1" />
        <rect x="14" y="4" width="7" height="6" rx="1" />
        <rect x="3" y="14" width="7" height="6" rx="1" />
        <rect x="14" y="14" width="7" height="6" rx="1" />
      </svg>
      紧凑
    </UiButton>
  </div>
</template>
