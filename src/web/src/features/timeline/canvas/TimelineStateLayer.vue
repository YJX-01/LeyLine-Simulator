<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import type { ProjectedStateItem } from '../domain';
import {
  formatTimelineRange,
  formatTimelineTime,
  resolveClipVisualSpans,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../entities/project/timeline';

const props = withDefaults(defineProps<{
  orientation: TimelineOrientation;
  actorId: string;
  actorName: string;
  element: Element;
  items: readonly ProjectedStateItem[];
  selectedIds?: readonly string[];
  selectedStateItemId?: string;
  locked?: boolean;
  timeUnit?: TimeUnit;
  fps?: number;
  pxAt: (ms: number) => number;
  previewIntervalRange: (key: string | undefined, baseStartMs: number, baseEndMs: number, openEnded?: boolean) => { startMs: number; endMs: number };
}>(), {
  selectedIds: () => [],
  selectedStateItemId: '',
  locked: false,
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'select-state': [item: ProjectedStateItem, additive: boolean, range: boolean];
  'state-dragstart': [event: PointerEvent, item: ProjectedStateItem];
  'state-resizestart': [event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end'];
  'context-state': [event: MouseEvent, item: ProjectedStateItem];
}>();

const selectedSet = computed(() => new Set(props.selectedIds));

function effectiveRange(item: ProjectedStateItem): { startMs: number; endMs: number } {
  return props.previewIntervalRange(item.overrideId, item.startMs, item.endMs, item.openEnded);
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
      minUnconstrainedPx: 6,
      minCrowdedPx: 2,
      gapPx: 1,
    },
  ),
);

function posPx(item: ProjectedStateItem): number {
  return props.pxAt(effectiveRange(item).startMs);
}

function spanPx(item: ProjectedStateItem): number {
  return visualSpans.value.get(item.id) ?? 6;
}

function isSelected(item: ProjectedStateItem): boolean {
  if (props.selectedStateItemId && props.selectedStateItemId === item.id) return true;
  return selectedSet.value.has(item.overrideId);
}

function isDisabledState(item: ProjectedStateItem): boolean {
  return Boolean(item.disabled);
}

function showValueBadge(item: ProjectedStateItem): boolean {
  return item.variable.type.kind !== 'boolean';
}

function itemTooltip(item: ProjectedStateItem): string {
  const range = effectiveRange(item);
  const timeText = item.openEnded
    ? `${formatTimelineTime(range.startMs, props.timeUnit, props.fps)} 起（持续生效）`
    : formatTimelineRange(range.startMs, range.endMs, props.timeUnit, props.fps);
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
        disabled: isDisabledState(item),
        selected: isSelected(item),
        editable: !locked,
        locked,
        compact: spanPx(item) < 62,
        micro: spanPx(item) < 22,
        sliver: spanPx(item) < 10,
      }"
      :data-element="element"
      :data-state-id="item.id"
      :data-record-id="item.overrideId"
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
      @click.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @keydown.enter.prevent.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @keydown.space.prevent.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @pointerdown="!locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="!locked && spanPx(item) >= 10"
        class="state-resize-handle left"
        title="调整开始时间&#10;拖动边缘修改起点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="state-label">{{ item.variable.label }}</span>
      <span
        v-if="isDisabledState(item) && spanPx(item) >= 48"
        class="state-badge off-tag"
        data-ui-badge="mini"
      >禁用</span>
      <span
        v-else-if="showValueBadge(item) && spanPx(item) >= 48"
        class="state-badge"
        data-ui-badge="mini"
      >{{ item.valueText }}</span>
      <span
        v-if="!locked && spanPx(item) >= 10"
        class="state-resize-handle right"
        title="调整结束时间&#10;拖动边缘修改终点（按住 Alt 精确到 1ms）"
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
        disabled: isDisabledState(item),
        selected: isSelected(item),
        editable: !locked,
        locked,
        compact: spanPx(item) < 42,
        micro: spanPx(item) < 22,
        sliver: spanPx(item) < 10,
      }"
      :data-element="element"
      :data-state-id="item.id"
      :data-record-id="item.overrideId"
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
      @click.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @keydown.enter.prevent.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @keydown.space.prevent.stop="emit('select-state', item, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @pointerdown="!locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="!locked && spanPx(item) >= 10"
        class="state-resize-handle top"
        title="调整开始时间&#10;拖动边缘修改起点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="v-state-label">{{ item.label }}</span>
      <span
        v-if="!locked && spanPx(item) >= 10"
        class="state-resize-handle bottom"
        title="调整结束时间&#10;拖动边缘修改终点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'end')"
      ></span>
    </div>
  </template>
</template>
