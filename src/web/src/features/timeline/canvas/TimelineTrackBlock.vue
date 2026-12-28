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
const actionSpanPx = computed(() => Math.max(1, props.spanPx ?? props.windupPx ?? (isHorizontal.value ? 48 : 24)));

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
      { selected: props.selected, locked: props.locked },
    ];
  }
  if (isHorizontal.value) {
    return ['clip-action', { selected: props.selected, alert: props.hasWarning, locked: props.locked, estimated: props.estimated }];
  }
  return [
    'v-clip',
    {
      selected: props.selected,
      alert: props.hasWarning,
      locked: props.locked,
      estimated: props.estimated,
      hero: props.hero,
      slim: actionSpanPx.value < 26,
      micro: actionSpanPx.value < 18,
    },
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
    height: `${actionSpanPx.value}px`,
    ...(props.leftPx !== undefined ? { left: `${props.leftPx}px`, right: 'auto' } : {}),
    ...(props.widthPx !== undefined ? { width: `${props.widthPx}px` } : {}),
  };
});

const startEdgeClass = computed(() => (isHorizontal.value ? 'left' : 'top'));
const endEdgeClass = computed(() => (isHorizontal.value ? 'right' : 'bottom'));
const showVariantBadge = computed(() =>
  Boolean(props.variantBadge && (isHorizontal.value ? (props.windupPx ?? 48) >= 62 : actionSpanPx.value >= 34)),
);
</script>

<template>
  <button
    v-if="kind === 'action' && isHorizontal"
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
        compact: (windupPx ?? 48) < 62,
        micro: (windupPx ?? 48) < 22,
      }"
      :style="{ width: `${Math.max(1, windupPx ?? 48)}px` }"
    >
      <span
        v-if="!locked"
        class="resize-handle left"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('resizestart', $event, 'start')"
      ></span>
      <span v-if="(windupPx ?? 48) < 22" class="sr-only">{{ label }}</span>
      <span v-else class="clip-title">{{ label }}</span>
      <template v-if="(windupPx ?? 48) >= 62">
        <CornerBadge v-if="showVariantBadge" small>{{ variantBadge }}</CornerBadge>
        <CornerBadge v-if="estimated" small transparent>通</CornerBadge>
      </template>
      <span
        v-if="!locked"
        class="resize-handle right"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('resizestart', $event, 'end')"
      ></span>
    </span>
    <span
      v-if="activePx && activePx > 0"
      class="clip-active"
      :style="{ left: '100%', width: `${activePx}px` }"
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
    :data-action-row="kind === 'action' ? actionRow : undefined"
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
    <template v-else-if="kind === 'energy'">
      <span class="energy-dot" aria-hidden="true"></span>
      <span class="clip-title">{{ label }}</span>
    </template>
    <template v-else>
      <span
        v-if="!locked"
        class="resize-handle"
        :class="startEdgeClass"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('resizestart', $event, 'start')"
      ></span>
      <span class="clip-title">{{ label }}</span>
      <CornerBadge v-if="showVariantBadge" small>{{ variantBadge }}</CornerBadge>
      <span
        v-if="!locked"
        class="resize-handle"
        :class="endEdgeClass"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('resizestart', $event, 'end')"
      ></span>
      <span
        v-if="activePx && activePx > 0"
        class="v-clip-active"
        :style="{ top: '100%', height: `${activePx}px` }"
        aria-hidden="true"
      ></span>
    </template>
  </button>
</template>
