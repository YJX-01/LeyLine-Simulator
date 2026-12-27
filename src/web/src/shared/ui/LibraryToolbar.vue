<script setup lang="ts">
import { ref } from 'vue';
import '../styles/domain-library.css';

defineProps<{
  modelValue: string;
  label: string;
  placeholder: string;
  filterCount?: number;
  sorted?: boolean;
  searchOnly?: boolean;
  hideSort?: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  filter: [];
  sort: [];
  reset: [];
}>();
const input = ref<HTMLInputElement>();

function reset() {
  emit('update:modelValue', '');
  emit('reset');
}

function clear() {
  emit('update:modelValue', '');
  input.value?.focus();
}

function focusSearch() {
  input.value?.focus({ preventScroll: true });
}

defineExpose({ focusSearch });
</script>

<template>
  <div class="library-toolbar" data-testid="library-toolbar">
    <div class="library-search">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10" cy="10" r="6" />
        <path d="m15 15 5 5" />
      </svg>
      <input
        ref="input"
        autocomplete="off"
        name="library-search"
        :value="modelValue"
        :aria-label="label"
        :placeholder="placeholder"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
      >
      <button
        v-if="modelValue"
        type="button"
        class="library-search-clear"
        :aria-label="`清除${label}`"
        @click="clear"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
    <button
      v-if="!searchOnly"
      type="button"
      class="library-filter ui-muted-button"
      :class="{ applied: filterCount }"
      @click="emit('filter')"
    >
      筛选<span v-if="filterCount">{{ filterCount }}</span>
    </button>
    <button
      v-if="!searchOnly && !hideSort"
      type="button"
      class="library-filter ui-muted-button"
      :class="{ applied: sorted }"
      @click="emit('sort')"
    >
      排序
    </button>
    <button
      v-if="!searchOnly"
      type="button"
      class="library-filter library-reset ui-muted-button"
      :aria-label="hideSort ? '清除搜索和筛选条件' : '清除筛选和排序条件'"
      :disabled="!modelValue && !filterCount && (!sorted || hideSort)"
      @click="reset"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" /></svg>
      <span>清除条件</span>
    </button>
    <div v-if="$slots.actions" class="library-actions">
      <slot name="actions" />
    </div>
  </div>
</template>
