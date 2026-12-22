<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import {
  formatTimelineRange,
  resolveClipVisualSpans,
  type ProjectedStateItem,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../domain/timeline';

const props = withDefaults(defineProps<{
  orientation: TimelineOrientation;
  actorId: string;
  actorName: string;
  element: Element;
  items: readonly ProjectedStateItem[];
  selectedStateItemId?: string;
  locked?: boolean;
  timeUnit?: TimeUnit;
  fps?: number;
  pxAt: (ms: number) => number;
  previewIntervalRange: (key: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
}>(), {
  selectedStateItemId: '',
  locked: false,
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'select-state': [item: ProjectedStateItem];
  'state-dragstart': [event: PointerEvent, item: ProjectedStateItem];
  'state-resizestart': [event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end'];
  'context-state': [event: MouseEvent, item: ProjectedStateItem];
}>();

function previewKey(item: ProjectedStateItem): string {
  return item.overrideId ?? item.id;
}

function effectiveRange(item: ProjectedStateItem): { startMs: number; endMs: number } {
  return props.previewIntervalRange(previewKey(item), item.startMs, item.endMs);
}

const visualSpans = computed(() =>
  resolveClipVisualSpans(
    props.items.map(item => {
      const range = effectiveRange(item);
      return {
        id: item.id,
        row: item.row,
        startPx: props.pxAt(range.startMs),
        endPx: props.pxAt(range.endMs),
      };
    }),
    {
      minUnconstrainedPx: props.orientation === 'horizontal' ? 28 : 24,
      minCrowdedPx: 1,
    },
  ),
);

function posPx(item: ProjectedStateItem): number {
  return props.pxAt(effectiveRange(item).startMs);
}

function spanPx(item: ProjectedStateItem): number {
  return visualSpans.value.get(item.id) ?? (props.orientation === 'horizontal' ? 28 : 24);
}

function isSelected(item: ProjectedStateItem): boolean {
  return Boolean(props.selectedStateItemId && props.selectedStateItemId === item.id);
}

function showValueBadge(item: ProjectedStateItem): boolean {
  return item.variable.type.kind !== 'boolean' || item.value?.value !== true;
}

function itemTooltip(item: ProjectedStateItem): string {
  const range = effectiveRange(item);
  const timeText = formatTimelineRange(range.startMs, range.endMs, props.timeUnit, props.fps);
  const hint = props.locked ? '状态层已锁定' : '拖拽移动或拖动边缘调时长 (Alt 精确 1ms) 右键菜单';
  return `${props.actorName} ${item.label}\n${timeText}\n${hint}`;
}
</script>

<template>
  <template v-if="orientation === 'horizontal'">
    <div
      v-for="item in items"
      :key="item.id"
      class="state-bar interactive"
      :class="{
        selected: isSelected(item),
        editable: !locked,
        locked,
        compact: spanPx(item) < 62,
        micro: spanPx(item) < 22,
      }"
      :data-element="element"
      :data-state-id="item.id"
      :style="{
        left: `${posPx(item)}px`,
        top: `${8 + item.row * 34}px`,
        width: `${spanPx(item)}px`,
      }"
      role="button"
      tabindex="0"
      :aria-label="`选择状态 ${item.label}`"
      :aria-pressed="isSelected(item)"
      :title="itemTooltip(item)"
      @click.stop="emit('select-state', item)"
      @keydown.enter.prevent.stop="emit('select-state', item)"
      @keydown.space.prevent.stop="emit('select-state', item)"
      @pointerdown="!locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="!locked"
        class="state-resize-handle left"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="state-label">{{ item.variable.label }}</span>
      <span
        v-if="showValueBadge(item) && spanPx(item) >= 48"
        class="state-badge"
        data-ui-badge="mini"
      >{{ item.valueText }}</span>
      <span
        v-if="!locked"
        class="state-resize-handle right"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'end')"
      ></span>
    </div>
  </template>

  <template v-else>
    <div
      v-for="item in items"
      :key="item.id"
      class="state-strip-v interactive"
      :class="{
        selected: isSelected(item),
        editable: !locked,
        locked,
        compact: spanPx(item) < 42,
        micro: spanPx(item) < 22,
      }"
      :data-element="element"
      :data-state-id="item.id"
      :style="{
        top: `${posPx(item)}px`,
        left: `${6 + item.row * 30}px`,
        height: `${spanPx(item)}px`,
      }"
      role="button"
      tabindex="0"
      :aria-label="`选择状态 ${item.label}`"
      :aria-pressed="isSelected(item)"
      :title="itemTooltip(item)"
      @click.stop="emit('select-state', item)"
      @keydown.enter.prevent.stop="emit('select-state', item)"
      @keydown.space.prevent.stop="emit('select-state', item)"
      @pointerdown="!locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="!locked"
        class="state-resize-handle top"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="v-state-label">{{ item.label }}</span>
      <span
        v-if="!locked"
        class="state-resize-handle bottom"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'end')"
      ></span>
    </div>
  </template>
</template>

<style scoped>
.state-bar,
.state-bar *,
.state-strip-v,
.state-strip-v * {
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
}

.state-bar {
  position: absolute;
  height: 30px;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  color: var(--el-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  pointer-events: auto;
  touch-action: none;
  z-index: 3;
}

.state-strip-v {
  position: absolute;
  width: 26px;
  padding: 6px 2px;
  border-radius: 4px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  color: var(--el-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  overflow: hidden;
  pointer-events: auto;
  touch-action: none;
  z-index: 3;
}

.state-bar.interactive,
.state-strip-v.interactive {
  cursor: pointer;
}

.state-bar.editable,
.state-strip-v.editable {
  cursor: grab;
}

.state-bar.editable:active,
.state-strip-v.editable:active {
  cursor: grabbing;
}

.state-bar.locked,
.state-strip-v.locked {
  cursor: default;
}

.state-bar.interactive:hover,
.state-strip-v.interactive:hover {
  filter: brightness(0.95);
}

.state-bar.selected,
.state-strip-v.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 5;
}

.state-bar:focus-visible,
.state-strip-v:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
  z-index: 8;
}

.state-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.state-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 15px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.v-state-label {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-height: 100%;
}

.state-resize-handle {
  position: absolute;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
}

.state-resize-handle.left,
.state-resize-handle.right {
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
}

.state-resize-handle.left { left: 0; }
.state-resize-handle.right { right: 0; }

.state-resize-handle.top,
.state-resize-handle.bottom {
  left: 0;
  right: 0;
  height: 8px;
  cursor: ns-resize;
}

.state-resize-handle.top { top: 0; border-radius: 3px 3px 0 0; }
.state-resize-handle.bottom { bottom: 0; border-radius: 0 0 3px 3px; }

.state-resize-handle.top::after,
.state-resize-handle.bottom::after {
  content: '';
  width: 14px;
  height: 2px;
  border-radius: 1px;
  background: currentColor;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.state-bar:hover .state-resize-handle.left,
.state-bar:hover .state-resize-handle.right,
.state-bar.selected .state-resize-handle.left,
.state-bar.selected .state-resize-handle.right {
  background: color-mix(in srgb, currentColor 20%, transparent);
}

.state-strip-v:hover .state-resize-handle.top,
.state-strip-v:hover .state-resize-handle.bottom,
.state-strip-v.selected .state-resize-handle.top,
.state-strip-v.selected .state-resize-handle.bottom {
  background: color-mix(in srgb, currentColor 26%, transparent);
}

.state-strip-v:hover .state-resize-handle.top::after,
.state-strip-v:hover .state-resize-handle.bottom::after,
.state-strip-v.selected .state-resize-handle.top::after,
.state-strip-v.selected .state-resize-handle.bottom::after {
  opacity: 0.92;
}

.state-strip-v .state-resize-handle:hover {
  background: color-mix(in srgb, var(--element-hydro-deep) 36%, transparent);
}

.state-bar.compact {
  padding: 0 4px;
}

.state-bar.micro {
  padding: 0;
  justify-content: center;
}

.state-bar.micro .state-label,
.state-bar.micro .state-badge {
  display: none;
}

.state-bar.micro .state-resize-handle.left,
.state-bar.micro .state-resize-handle.right {
  width: 3px;
}

.state-strip-v.compact {
  padding: 3px 1px;
}

.state-strip-v.micro {
  padding: 0;
  justify-content: center;
}

.state-strip-v.micro .v-state-label {
  display: none;
}

.state-strip-v.micro .state-resize-handle.top,
.state-strip-v.micro .state-resize-handle.bottom {
  height: 3px;
}

.state-bar.interactive:hover,
.state-strip-v.interactive:hover {
  z-index: 4;
}
</style>
