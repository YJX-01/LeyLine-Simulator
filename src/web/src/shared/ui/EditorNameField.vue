<script setup lang="ts">
import UiButton from './UiButton.vue';

withDefaults(defineProps<{
  label: string;
  modelValue: string;
  automatic: boolean;
  canGenerate: boolean;
  maxLength?: number;
  required?: boolean;
  placeholder?: string;
}>(), { maxLength: 160 });
const emit = defineEmits<{ 'update:modelValue': [value: string]; generate: [] }>();
</script>

<template>
  <div class="editor-name-row">
    <label>{{ label }}
      <input :value="modelValue" :maxlength="maxLength" :required="required" :placeholder="placeholder" autocomplete="off"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)">
    </label>
    <UiButton tone="primary" variant="soft" :pressed="automatic" :disabled="!canGenerate" @click="emit('generate')">自动命名</UiButton>
  </div>
</template>
