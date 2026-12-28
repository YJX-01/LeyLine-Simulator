<script setup lang="ts">
/**
 * Shared search, filter, sort, and reset toolbar with an optional `#actions` slot.
 *
 * `searchOnly` hides filter, sort, and reset buttons; `hideSort` removes only the sort
 * button and adjusts reset disabled state and aria copy. `clear()` refocuses the search
 * input, while exposed `focusSearch()` uses `preventScroll: true` for dialog entry.
 */
import { ref } from 'vue';
import UiButton from '../ui/UiButton.vue';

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
    <UiButton
      v-if="!searchOnly"
      variant="outline"
      tone="primary"
      class="library-filter"
      :class="{ applied: filterCount }"
      @click="emit('filter')"
    >
      筛选<span v-if="filterCount">{{ filterCount }}</span>
    </UiButton>
    <UiButton
      v-if="!searchOnly && !hideSort"
      variant="outline"
      tone="primary"
      class="library-filter"
      :class="{ applied: sorted }"
      @click="emit('sort')"
    >
      排序
    </UiButton>
    <UiButton
      v-if="!searchOnly"
      variant="outline"
      tone="primary"
      class="library-filter library-reset"
      :aria-label="hideSort ? '清除搜索和筛选条件' : '清除筛选和排序条件'"
      :disabled="!modelValue && !filterCount && (!sorted || hideSort)"
      @click="reset"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10a8 8 0 1 1 1 7M4 4v6h6" /></svg>
      <span>清除条件</span>
    </UiButton>
    <div v-if="$slots.actions" class="library-actions">
      <slot name="actions" />
    </div>
  </div>
</template>
