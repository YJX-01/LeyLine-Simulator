<script setup lang="ts">
/**
 * Native `<details>` multi-select dropdown with optional substring search.
 * Passes `selectedSelector: null` to `useDetailsDropdown` so opening stays anchored at
 * the top search box instead of jumping scroll down to a checked item.
 * Summarizes multiple selections as a count and skips icons for synthetic `free`/`equipped` IDs.
 */
import { computed, ref } from 'vue';
import { useDetailsDropdown } from './use-details-dropdown';
import GameIcon from '../game/GameIcon.vue';
import UiButton from '../ui/UiButton.vue';

const props = defineProps<{
  modelValue: string[];
  label: string;
  options: { id: string; name: string; icon?: string; rarity?: number }[];
  imageKind?: 'characters' | 'artifacts' | 'stats';
  searchable?: boolean;
  placeholder?: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

const { menuRef, closeDropdown, onToggle, onEscape } = useDetailsDropdown({ selectedSelector: null });
const search = ref('');
const options = computed(() => props.options.filter(option => option.name.includes(search.value.trim())));
const selected = computed(() => props.options.filter(option => props.modelValue.includes(option.id)));

function toggle(id: string) {
  emit(
    'update:modelValue',
    props.modelValue.includes(id)
      ? props.modelValue.filter(value => value !== id)
      : [...props.modelValue, id],
  );
}
</script>

<template>
  <details ref="menuRef" class="multi-select-picker" @toggle="onToggle" @keydown.esc="onEscape">
    <summary class="picker-trigger ui-control" :aria-label="label">
      <GameIcon
        v-if="imageKind && selected.length === 1"
        :kind="imageKind"
        :id="selected[0].icon ?? selected[0].id"
        :name="selected[0].name"
        :rarity="selected[0].rarity"
        :size="24"
      />
      <span class="ui-truncate">
        {{ selected.length ? (selected.length === 1 ? selected[0].name : `已选 ${selected.length} 项`) : (placeholder ?? '全部') }}
      </span>
      <svg class="picker-arrow" viewBox="0 0 16 16" aria-hidden="true">
        <path d="m4 6 4 4 4-4" />
      </svg>
    </summary>
    <div class="picker-menu">
      <input
        v-if="searchable"
        v-model="search"
        :aria-label="`搜索${label}`"
        placeholder="输入名称…"
        autocomplete="off"
      >
      <div class="picker-options" role="group" :aria-label="`${label}选项`">
        <button
          v-for="option in options"
          :key="option.id"
          type="button"
          :data-option-id="option.id"
          :data-rarity="option.rarity"
          :aria-label="option.name"
          :aria-pressed="modelValue.includes(option.id)"
          @click="toggle(option.id)"
        >
          <GameIcon
            v-if="imageKind && !['free', 'equipped'].includes(option.id)"
            :kind="imageKind"
            :id="option.icon ?? option.id"
            :name="option.name"
            :rarity="option.rarity"
            :size="24"
          />
          <span>{{ option.name }}</span>
        </button>
        <p v-if="!options.length">没有匹配项</p>
      </div>
      <div class="picker-actions">
        <UiButton variant="soft" size="md" @click="emit('update:modelValue', [])">清除</UiButton>
        <UiButton size="md" @click="closeDropdown()">完成选择</UiButton>
      </div>
    </div>
  </details>
</template>
