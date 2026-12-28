<script setup lang="ts">
/**
 * Native `<details>` single-select dropdown wired to `useDetailsDropdown` for Escape
 * interception, outside click dismissal, focus restoration, and active-item scroll.
 * Supports optional clearing (`allowEmpty`), `artifactSlots` styling, and icon slot overrides.
 */
import { computed } from 'vue';
import { useDetailsDropdown } from './use-details-dropdown';
import GameIcon from '../game/GameIcon.vue';

const props = withDefaults(defineProps<{
  modelValue?: string;
  options: { id: string; name: string; title?: string; icon?: string }[];
  label: string;
  allowEmpty?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
  imageKind?: 'artifactSlots' | 'elements' | 'stats' | 'characters' | 'weapons' | 'artifacts';
}>(), { emptyLabel: '未选择' });

const emit = defineEmits<{ 'update:modelValue': [value: string]; clear: [] }>();
const { menuRef, closeDropdown, onToggle, onSummaryClick, onEscape } = useDetailsDropdown({
  disabled: () => props.disabled,
});
const selected = computed(() => props.options.find(item => item.id === props.modelValue));

function select(id: string) {
  if (props.disabled) return;
  emit('update:modelValue', id);
  closeDropdown();
}

function clear() {
  if (props.disabled) return;
  emit('clear');
  closeDropdown();
}
</script>
<template>
  <details ref="menuRef" class="single-select-picker" :class="{ 'slot-picker': imageKind === 'artifactSlots' }" data-testid="single-select-picker" :data-disabled="disabled || undefined" @toggle="onToggle" @keydown.esc="onEscape">
    <summary
      class="picker-trigger ui-control"
      :aria-label="label"
      :aria-description="selected?.name ?? emptyLabel"
      :aria-disabled="disabled || undefined"
      :tabindex="disabled ? -1 : undefined"
      :title="selected?.title ?? selected?.name ?? emptyLabel"
      @click="onSummaryClick"
    >
      <slot name="selected-icon" :option="selected">
        <GameIcon v-if="imageKind && selected" :kind="imageKind" :id="selected.icon ?? selected.id" :name="selected.name" :size="20" />
      </slot>
      <span class="ui-truncate">{{ selected?.name ?? emptyLabel }}</span>
      <svg class="picker-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </summary>
    <div v-if="!disabled" class="picker-menu" role="group" :aria-label="label + '选项'">
      <button v-if="allowEmpty" type="button" :aria-pressed="!modelValue" @click="clear">{{ emptyLabel }}</button>
      <button v-for="option in options" :key="option.id" type="button" :aria-label="option.title ?? option.name" :aria-pressed="option.id === modelValue" @click="select(option.id)">
        <slot name="option-icon" :option="option">
          <GameIcon v-if="imageKind" :kind="imageKind" :id="option.icon ?? option.id" :name="option.name" :size="20" />
        </slot>
        {{ option.title ?? option.name }}
      </button>
    </div>
  </details>
</template>
