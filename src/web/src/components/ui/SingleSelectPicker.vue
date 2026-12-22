<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import GameIcon from './GameIcon.vue';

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
const menu = ref<HTMLDetailsElement>();
const selected = computed(() => props.options.find(item => item.id === props.modelValue));
watch(() => props.disabled, isDisabled => { if (isDisabled && menu.value) menu.value.open = false; });
function close() {
  if (menu.value) {
    menu.value.open = false;
    menu.value.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
  }
}
function onSummaryClick(event: MouseEvent) {
  if (props.disabled) event.preventDefault();
}
async function onToggle() {
  if (!menu.value?.open) return;
  await nextTick();
  menu.value?.querySelector('.picker-menu')?.scrollIntoView({ block: 'nearest' });
}
function select(id: string) {
  if (props.disabled) return;
  emit('update:modelValue', id);
  close();
}
function clear() {
  if (props.disabled) return;
  emit('clear');
  close();
}
function escape(event: KeyboardEvent) {
  if (menu.value?.open) {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}
function outside(event: PointerEvent) {
  if (menu.value && !menu.value.contains(event.target as Node)) menu.value.open = false;
}
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
</script>
<template>
  <details ref="menu" class="single-select-picker" :class="{ 'slot-picker': imageKind === 'artifactSlots' }" :data-disabled="disabled || undefined" @toggle="onToggle" @keydown.esc="escape">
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
      <span>{{ selected?.name ?? emptyLabel }}</span>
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
<style scoped>
.single-select-picker { position:relative; min-width:0; }
.single-select-picker[open] { z-index:12; }
.single-select-picker[data-disabled=true] .picker-trigger { opacity:.6; cursor:default; }
.picker-trigger {
  justify-content: flex-start;
  padding: 0 30px 0 10px;
  gap: 8px;
}
.picker-trigger > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-menu {
  display: grid;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
  overscroll-behavior: contain;
  min-width: 220px;
}
.slot-picker .picker-menu { left:auto; right:0; }
.picker-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 8px;
  font-size: var(--font-control);
  font-weight: 700;
}
.picker-menu button[aria-pressed=true] {
  color: var(--element-hydro-deep);
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
}
</style>
