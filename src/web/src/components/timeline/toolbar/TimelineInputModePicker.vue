<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import type { FocusLayerId } from '../../../domain/timeline';
import GameIcon from '../../ui/GameIcon.vue';

export interface InputModeOption {
  id: FocusLayerId;
  label: string;
  statIcon: string;
}

const INPUT_MODE_OPTIONS: readonly InputModeOption[] = [
  { id: 'action', label: '动作输入', statIcon: 'attack' },
  { id: 'damage', label: '伤害输入', statIcon: 'critDamage' },
  { id: 'buffs', label: '增益输入', statIcon: 'attackPercent' },
  { id: 'energy', label: '充能记录', statIcon: 'energyRecharge' },
  { id: 'monster', label: '怪物状态', statIcon: 'defense' },
  { id: 'state', label: '角色状态', statIcon: 'cooldownReduction' },
];

const props = defineProps<{
  focusLayer: FocusLayerId;
  cycleModes: readonly FocusLayerId[];
  cycleKey: string;
  cycleKeyLabel: string;
}>();

const emit = defineEmits<{
  'select-mode': [layer: FocusLayerId];
  'toggle-cycle': [layer: FocusLayerId];
}>();

const popoverId = `timeline-input-mode-${useId()}`;
const triggerRef = ref<HTMLButtonElement>();
const popoverRef = ref<HTMLDivElement>();
const open = ref(false);
const fallbackStyle = ref<Record<string, string>>({});
let focusOnOpen = false;

const cycleSet = computed(() => new Set(props.cycleModes));
const activeOption = computed(
  () => INPUT_MODE_OPTIONS.find(option => option.id === props.focusLayer) ?? INPUT_MODE_OPTIONS[0],
);

const cycleLabels = computed(() =>
  INPUT_MODE_OPTIONS.filter(option => cycleSet.value.has(option.id)).map(option => option.label),
);

const triggerTooltip = computed(() => {
  const keyText = props.cycleKeyLabel;
  if (!keyText) return `当前输入模式：${activeOption.value.label}`;
  if (!cycleLabels.value.length) {
    return `当前输入模式：${activeOption.value.label}\n在下拉中勾选需要按 ${keyText} 循环切换的模式`;
  }
  return `当前输入模式：${activeOption.value.label}\n按 ${keyText} 键在 ${cycleLabels.value.join(' / ')} 间循环切换`;
});

function supportsAnchorPositioning(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: block-end');
}

function updateFallbackPosition() {
  if (supportsAnchorPositioning()) {
    fallbackStyle.value = {};
    return;
  }
  const trigger = triggerRef.value;
  const menu = popoverRef.value;
  if (!trigger || !menu) return;
  const rect = trigger.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const width = menuRect.width || 196;
  const height = menuRect.height || 240;
  const gap = 5;
  const fitsBelow = rect.bottom + gap + height <= window.innerHeight - 8;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(8, rect.top - gap - height);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  fallbackStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
}

function close(restoreFocus = false) {
  const popover = popoverRef.value;
  if (popover && open.value) {
    if (typeof popover.hidePopover === 'function') popover.hidePopover();
    else open.value = false;
  }
  if (restoreFocus) {
    triggerRef.value?.focus({ preventScroll: true });
  }
}

function focusOption(index?: number) {
  const buttons = Array.from(popoverRef.value?.querySelectorAll<HTMLButtonElement>('.mode-option-btn') ?? []);
  if (!buttons.length) return;
  const targetIndex = index !== undefined
    ? (index + buttons.length) % buttons.length
    : Math.max(0, INPUT_MODE_OPTIONS.findIndex(option => option.id === props.focusLayer));
  buttons[targetIndex]?.focus({ preventScroll: true });
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!open.value) {
      focusOnOpen = true;
      popoverRef.value?.showPopover?.();
    } else {
      focusOption();
    }
  }
}

async function onPopoverToggle(event: Event) {
  const nextOpen = (event as ToggleEvent).newState === 'open';
  open.value = nextOpen;
  if (!nextOpen) {
    focusOnOpen = false;
    return;
  }
  await nextTick();
  updateFallbackPosition();
  if (focusOnOpen) {
    focusOnOpen = false;
    focusOption();
  }
}

function onMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(popoverRef.value?.querySelectorAll<HTMLButtonElement>('.mode-option-btn') ?? []);
  if (!buttons.length) return;
  const active = document.activeElement as HTMLElement | null;
  const currentRow = active?.closest('.mode-picker-row');
  const currentIndex = currentRow
    ? buttons.findIndex(button => button.closest('.mode-picker-row') === currentRow)
    : -1;
  event.preventDefault();
  if (event.key === 'Home') {
    focusOption(0);
  } else if (event.key === 'End') {
    focusOption(buttons.length - 1);
  } else {
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    focusOption(currentIndex < 0 ? 0 : currentIndex + delta);
  }
}

function onDocKeydown(event: KeyboardEvent) {
  if (open.value && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }
}

function selectMode(layer: FocusLayerId) {
  emit('select-mode', layer);
  close(false);
}

function toggleCycle(layer: FocusLayerId) {
  emit('toggle-cycle', layer);
}

onMounted(() => {
  document.addEventListener('keydown', onDocKeydown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocKeydown, true);
});

defineExpose({ close: () => close(false) });
</script>

<template>
  <div class="mode-picker">
    <button
      ref="triggerRef"
      type="button"
      class="mode-picker-trigger"
      :popovertarget="popoverId"
      aria-label="当前快捷输入模式"
      :aria-expanded="open"
      :data-value="focusLayer"
      :title="triggerTooltip"
      @keydown="onTriggerKeydown"
    >
      <span class="mode-picker-main">
        <span class="mode-picker-label">{{ activeOption.label }}</span>
        <svg class="mode-picker-arrow" :class="{ open }" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </span>
      <span v-if="cycleKey" class="mode-key-slot" aria-hidden="true">
        <kbd class="axis-kbd" data-ui-badge="normal">{{ cycleKey }}</kbd>
      </span>
    </button>

    <div
      :id="popoverId"
      ref="popoverRef"
      popover="auto"
      class="picker-menu mode-picker-menu"
      role="group"
      aria-label="快捷输入模式选项"
      :style="fallbackStyle"
      @toggle="onPopoverToggle"
      @keydown="onMenuKeydown"
    >
      <div class="mode-picker-head" aria-hidden="true">
        <span>输入模式</span>
        <span class="mode-picker-head-cycle">{{ cycleKeyLabel ? `${cycleKeyLabel} 循环` : '循环' }}</span>
      </div>

      <div class="mode-picker-list">
        <div
          v-for="option in INPUT_MODE_OPTIONS"
          :key="option.id"
          class="mode-picker-row"
        >
          <button
            type="button"
            class="mode-option-btn"
            :data-mode-id="option.id"
            :aria-pressed="option.id === focusLayer"
            @click="selectMode(option.id)"
          >
            <GameIcon kind="stats" :id="option.statIcon" :size="14" />
            <span>{{ option.label }}</span>
          </button>
          <label
            class="mode-cycle-check"
            :title="cycleSet.has(option.id) ? `${option.label}：参与循环切换` : `${option.label}：不参与循环切换`"
          >
            <input
              type="checkbox"
              :checked="cycleSet.has(option.id)"
              :aria-label="`${option.label}参与循环切换`"
              @change="toggleCycle(option.id)"
            >
          </label>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mode-picker {
  position: relative;
  display: inline-flex;
  min-width: 0;
}

.mode-picker-trigger {
  --button-hover-border: var(--element-anemo-primary);
  display: inline-flex;
  align-items: stretch;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0;
  border: 1px solid var(--element-anemo-primary);
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  overflow: hidden;
  cursor: pointer;
}

.mode-picker-trigger:hover,
.mode-picker-trigger[aria-expanded='true'] {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--element-anemo-primary) 20%, transparent);
}

.mode-picker-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 7px 0 9px;
  min-width: 84px;
}

.mode-picker-label {
  white-space: nowrap;
}

.mode-picker-arrow {
  width: 14px;
  height: 14px;
  margin-left: auto;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
  transition: transform 0.14s ease;
}

.mode-picker-arrow.open {
  transform: rotate(180deg);
}

.mode-key-slot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  border-left: 1px solid color-mix(in srgb, var(--element-anemo-primary) 45%, transparent);
  color: var(--element-anemo-deep);
  pointer-events: none;
}

.mode-picker-menu {
  width: 196px;
  min-width: 196px;
  max-width: calc(100vw - 16px);
  padding: 5px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-raised);
  color: var(--ink);
  box-shadow: 0 10px 26px color-mix(in srgb, var(--ink) 16%, transparent);
  font-size: var(--font-timeline-compact);
  overflow: visible;
}

@supports (position-area: block-end) {
  .mode-picker-menu {
    position-area: block-end span-inline-end;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    inset: auto;
    margin: 5px 0;
  }
}

@supports not (position-area: block-end) {
  .mode-picker-menu {
    position: fixed;
    inset: auto;
    margin: 0;
  }
}

@media (prefers-reduced-motion: no-preference) {
  @supports selector(:popover-open) {
    .mode-picker-menu {
      opacity: 0;
      translate: 0 -4px;
      transition: opacity 0.12s ease, translate 0.12s ease, display 0.12s, overlay 0.12s;
      transition-behavior: allow-discrete;
    }

    .mode-picker-menu:popover-open {
      opacity: 1;
      translate: 0 0;
      transition-duration: 0.1s;
    }

    @starting-style {
      .mode-picker-menu:popover-open {
        opacity: 0;
        translate: 0 -4px;
      }
    }
  }
}

.mode-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 6px 5px 8px;
  margin-bottom: 3px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1.2;
}

.mode-picker-head-cycle {
  text-align: center;
  min-width: 32px;
}

.mode-picker-list {
  display: grid;
  gap: 3px;
}

.mode-picker-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 32px;
  align-items: center;
  gap: 4px;
}

.mode-option-btn {
  --button-hover-border: var(--element-anemo-primary);
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  text-align: left;
  cursor: pointer;
}

.mode-option-btn :deep(.stats) {
  color: var(--muted);
  flex-shrink: 0;
}

.mode-option-btn:hover {
  background: var(--surface-subtle);
  border-color: var(--line);
}

.mode-option-btn[aria-pressed='true'] {
  color: var(--element-anemo-deep);
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
}

.mode-option-btn[aria-pressed='true'] :deep(.stats) {
  color: var(--element-anemo-deep);
}

.mode-cycle-check {
  display: grid;
  place-items: center;
  width: 32px;
  height: var(--control-height-md);
  border-radius: 5px;
  cursor: pointer;
}

.mode-cycle-check:hover {
  background: var(--surface-subtle);
}

.mode-cycle-check input[type='checkbox'] {
  width: 15px;
  height: 15px;
  cursor: pointer;
}
</style>
