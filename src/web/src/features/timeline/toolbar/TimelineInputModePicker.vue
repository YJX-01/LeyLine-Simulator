<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import type { FocusLayerId } from '../../../entities/project/timeline';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';

const INPUT_MODE_OPTIONS: readonly { id: FocusLayerId; label: string; statIcon: string }[] = [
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
  if (!keyText) return `当前输入模式：${activeOption.value.label}\n点击切换动作、伤害、增益、充能、怪物或状态录入`;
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
        <UiBadge variant="kbd">{{ cycleKey }}</UiBadge>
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
            :title="`${option.label}：${cycleSet.has(option.id) ? '参与循环切换' : '不参与循环切换'}\n勾选后按切换键时包含此模式`"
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
