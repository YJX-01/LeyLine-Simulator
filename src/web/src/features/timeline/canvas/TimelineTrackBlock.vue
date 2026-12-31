<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import CornerBadge from '../../../shared/game/CornerBadge.vue';

const props = defineProps<{
  id: string;
  kind: 'action' | 'damage' | 'energy';
  orientation: 'horizontal' | 'vertical';
  element: Element;
  label: string;
  energyDisplay?: 'full' | 'compact' | 'dot';
  shortEnergyLabel?: string;
  damageText?: string;
  hero?: boolean;
  snapshot?: boolean;
  variantBadge?: string;
  actionRow?: number;
  posPx: number;
  topPx?: number;
  leftPx?: number;
  widthPx?: number;
  windupPx?: number;
  activePx?: number;
  heightPx?: number;
  spanPx?: number;
  selected: boolean;
  estimated?: boolean;
  hasWarning?: boolean;
  tooltip: string;
  locked: boolean;
  accessibleLabel: string;
}>();

const emit = defineEmits<{
  select: [event: MouseEvent];
  dragstart: [event: PointerEvent];
  resizestart: [event: PointerEvent, edge: 'start' | 'end'];
  contextmenu: [event: MouseEvent];
}>();

const isHorizontal = computed(() => props.orientation === 'horizontal');
const actionSpanPx = computed(() => Math.max(1, props.spanPx ?? props.windupPx ?? 48));
const isCompactAction = computed(() => actionSpanPx.value < (isHorizontal.value ? 62 : 44));
const isMicroAction = computed(() => actionSpanPx.value < 22);
const isSliverAction = computed(() => actionSpanPx.value < 10);

const recordClasses = computed(() => {
  if (props.kind === 'damage') {
    return [
      isHorizontal.value ? 'damage clip-damage-dot' : 'damage v-clip-dot',
      { selected: props.selected, locked: props.locked, hero: props.hero, snapshot: props.snapshot },
    ];
  }
  if (props.kind === 'energy') {
    return [
      isHorizontal.value ? 'clip-energy' : 'v-clip-energy',
      {
        selected: props.selected,
        locked: props.locked,
        'is-compact': props.energyDisplay === 'compact',
        'is-dot': props.energyDisplay === 'dot',
      },
    ];
  }
  return [
    'clip-action',
    isHorizontal.value ? 'is-h' : 'is-v',
    { selected: props.selected, alert: props.hasWarning, locked: props.locked, estimated: props.estimated },
  ];
});

const recordStyle = computed<Record<string, string>>(() => {
  if (props.kind === 'damage') {
    if (isHorizontal.value) {
      return {
        left: `${props.posPx}px`,
        ...(props.topPx !== undefined ? { top: `${props.topPx}px`, bottom: 'auto', height: '18px', justifyContent: 'center' } : {}),
      };
    }
    return {
      top: `${props.posPx}px`,
      ...(props.leftPx !== undefined ? { left: `${props.leftPx}px`, right: 'auto' } : { left: '40px' }),
    };
  }
  if (props.kind === 'energy') {
    return isHorizontal.value ? { left: `${props.posPx}px` } : { top: `${props.posPx}px` };
  }
  if (isHorizontal.value) {
    return {
      left: `${props.posPx}px`,
      ...(props.topPx !== undefined ? { top: `${props.topPx}px` } : {}),
    };
  }
  return {
    top: `${props.posPx}px`,
    ...(props.leftPx !== undefined ? { left: `${props.leftPx}px`, right: 'auto' } : {}),
    ...(props.widthPx !== undefined ? { width: `${props.widthPx}px` } : {}),
  };
});

const startEdgeClass = computed(() => (isHorizontal.value ? 'left' : 'top'));
const endEdgeClass = computed(() => (isHorizontal.value ? 'right' : 'bottom'));
const showVariantBadge = computed(() => Boolean(props.variantBadge && !isCompactAction.value));
const showEstimatedBadge = computed(() =>
  Boolean(props.estimated && !isCompactAction.value && (isHorizontal.value || !showVariantBadge.value || actionSpanPx.value >= 62)),
);
</script>

<template>
  <button
    v-if="kind === 'action'"
    type="button"
    class="desk-record"
    :class="recordClasses"
    data-testid="timeline-record"
    :data-record-id="id"
    :data-record-kind="kind"
    :data-element="element"
    :data-action-row="actionRow"
    :style="recordStyle"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
    @dragstart.prevent
  >
    <span
      class="clip-windup"
      :class="{
        compact: isCompactAction,
        micro: isMicroAction,
        sliver: isSliverAction,
      }"
      :style="isHorizontal ? { width: `${actionSpanPx}px` } : { height: `${actionSpanPx}px` }"
    >
      <span
        v-if="!locked && !isSliverAction"
        class="resize-handle"
        :class="startEdgeClass"
        title="调整开始时间&#10;拖动边缘修改起点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('resizestart', $event, 'start')"
      ></span>
      <span v-if="isMicroAction" class="sr-only">{{ label }}</span>
      <span v-else class="clip-title">{{ label }}</span>
      <CornerBadge v-if="showVariantBadge" small>{{ variantBadge }}</CornerBadge>
      <CornerBadge v-if="showEstimatedBadge" small transparent>通</CornerBadge>
      <span
        v-if="!locked && !isSliverAction"
        class="resize-handle"
        :class="endEdgeClass"
        title="调整结束时间&#10;拖动边缘修改终点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('resizestart', $event, 'end')"
      ></span>
    </span>
    <span
      v-if="activePx && activePx > 0"
      class="clip-active"
      :style="isHorizontal ? { left: '100%', width: `${activePx}px` } : { top: '100%', height: `${activePx}px` }"
      aria-hidden="true"
    ></span>
  </button>

  <button
    v-else
    type="button"
    class="desk-record"
    :class="recordClasses"
    data-testid="timeline-record"
    :data-record-id="id"
    :data-record-kind="kind"
    :data-element="element"
    :data-snapshot="kind === 'damage' && snapshot ? 'true' : undefined"
    :style="recordStyle"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
    @dragstart.prevent
  >
    <template v-if="kind === 'damage'">
      <span class="dmg-diamond" aria-hidden="true"></span>
      <span class="sr-only">{{ label }} {{ damageText ?? '' }}</span>
    </template>
    <template v-else>
      <span class="energy-dot" aria-hidden="true"></span>
      <span v-if="energyDisplay === 'dot'" class="sr-only">{{ label }}</span>
      <span v-else class="clip-title">{{ energyDisplay === 'compact' && shortEnergyLabel ? shortEnergyLabel : label }}</span>
    </template>
  </button>
</template>
