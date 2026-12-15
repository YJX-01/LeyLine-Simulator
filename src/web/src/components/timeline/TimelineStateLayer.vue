<script setup lang="ts">
import type { Element } from '@leyline/schema';
import {
  formatTimelineRange,
  formatTimelineTime,
  type ProjectedStateItem,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/timeline';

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
  previewIntervalRange: (overrideId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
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

function effectiveRange(item: ProjectedStateItem): { startMs: number; endMs: number } {
  if (item.kind !== 'override' || !item.overrideId) {
    return { startMs: item.startMs, endMs: item.endMs };
  }
  return props.previewIntervalRange(item.overrideId, item.startMs, item.endMs);
}

function posPx(item: ProjectedStateItem): number {
  return props.pxAt(effectiveRange(item).startMs);
}

function spanPx(item: ProjectedStateItem): number {
  const range = effectiveRange(item);
  return Math.max(20, props.pxAt(range.endMs) - props.pxAt(range.startMs));
}

function isSelected(item: ProjectedStateItem): boolean {
  return Boolean(props.selectedStateItemId && props.selectedStateItemId === item.id);
}

function itemTooltip(item: ProjectedStateItem): string {
  const range = effectiveRange(item);
  const timeText = item.openEnded
    ? `${formatTimelineTime(range.startMs, props.timeUnit, props.fps)} 起（延续至轴末）`
    : formatTimelineRange(range.startMs, range.endMs, props.timeUnit, props.fps);
  const sourceText = item.kind === 'override'
    ? (item.overrideKind === 'point' ? '手动设定（从此起）· 拖动调整时刻，右键可切换或删除' : '手动设定（时间段）· 拖动平移或拉边缘调时长，右键可切换或删除')
    : '由动作自动推演 · 点击查看或手动调整数值';
  return `${props.actorName} ${item.label}\n${timeText}\n${sourceText}`;
}
</script>

<template>
  <template v-if="orientation === 'horizontal'">
    <div
      v-for="item in items"
      :key="item.id"
      class="state-bar"
      :class="{
        'is-override': item.kind === 'override',
        'is-point': item.kind === 'override' && item.overrideKind === 'point',
        'is-derived': item.kind === 'derived',
        'is-open': item.openEnded,
        'is-selected': isSelected(item),
        'is-locked': locked,
      }"
      :data-element="element"
      :data-state-id="item.id"
      :style="{
        left: `${posPx(item)}px`,
        top: `${6 + item.row * 30}px`,
        width: `${spanPx(item)}px`,
      }"
      role="button"
      tabindex="0"
      :aria-label="`选择角色状态 ${item.label}`"
      :title="itemTooltip(item)"
      @click.stop="emit('select-state', item)"
      @keydown.enter.prevent.stop="emit('select-state', item)"
      @keydown.space.prevent.stop="emit('select-state', item)"
      @pointerdown="item.kind === 'override' && !locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="item.fillRatio !== undefined"
        class="state-fill"
        :style="{ width: `${Math.round(item.fillRatio * 100)}%` }"
        aria-hidden="true"
      ></span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'point'"
        class="state-pin"
        aria-hidden="true"
      ></span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'interval' && !locked"
        class="state-handle left"
        title="拖动调整开始时刻"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="state-content">
        <span class="state-name">{{ item.stateLabel }}</span>
        <span v-if="item.valueType.kind !== 'boolean' || item.value?.value !== true" class="state-val">{{ item.valueText }}</span>
        <span v-if="item.kind === 'override'" class="state-badge">手动</span>
      </span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'interval' && !locked"
        class="state-handle right"
        title="拖动调整结束时刻"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'end')"
      ></span>
    </div>
  </template>

  <template v-else>
    <div
      v-for="item in items"
      :key="item.id"
      class="state-bar vertical"
      :class="{
        'is-override': item.kind === 'override',
        'is-point': item.kind === 'override' && item.overrideKind === 'point',
        'is-derived': item.kind === 'derived',
        'is-open': item.openEnded,
        'is-selected': isSelected(item),
        'is-locked': locked,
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
      :aria-label="`选择角色状态 ${item.label}`"
      :title="itemTooltip(item)"
      @click.stop="emit('select-state', item)"
      @keydown.enter.prevent.stop="emit('select-state', item)"
      @keydown.space.prevent.stop="emit('select-state', item)"
      @pointerdown="item.kind === 'override' && !locked ? emit('state-dragstart', $event, item) : undefined"
      @contextmenu.prevent.stop="emit('context-state', $event, item)"
      @dragstart.prevent
    >
      <span
        v-if="item.fillRatio !== undefined"
        class="state-fill vertical"
        :style="{ height: `${Math.round(item.fillRatio * 100)}%` }"
        aria-hidden="true"
      ></span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'point'"
        class="state-pin vertical"
        aria-hidden="true"
      ></span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'interval' && !locked"
        class="state-handle top"
        title="拖动调整开始时刻"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'start')"
      ></span>
      <span class="state-content vertical">
        <span class="state-name">{{ item.label }}</span>
      </span>
      <span
        v-if="item.kind === 'override' && item.overrideKind === 'interval' && !locked"
        class="state-handle bottom"
        title="拖动调整结束时刻"
        @pointerdown.stop="emit('state-resizestart', $event, item, 'end')"
      ></span>
    </div>
  </template>
</template>

<style scoped>
.state-bar {
  position: absolute;
  height: 24px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  padding: 0 7px;
  font-size: 11px;
  line-height: 1;
  color: var(--ink);
  background: color-mix(in srgb, var(--el-color, var(--accent)) 14%, var(--surface-raised));
  border: 1px solid color-mix(in srgb, var(--el-color, var(--accent)) 42%, var(--line));
  cursor: pointer;
  user-select: none;
  overflow: visible;
  z-index: 2;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.state-bar:hover {
  border-color: color-mix(in srgb, var(--el-color, var(--accent)) 75%, var(--ink));
  z-index: 4;
}

.state-bar.is-override {
  border-style: dashed;
  border-width: 1.5px;
  background: color-mix(in srgb, var(--el-color, var(--accent)) 20%, var(--surface-raised));
  cursor: grab;
}

.state-bar.is-override.is-locked {
  cursor: pointer;
}

.state-bar.is-open {
  border-right-style: dotted;
}

.state-bar.is-selected {
  border-style: solid;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 28%, transparent);
  z-index: 6;
}

.state-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-color, var(--accent)) 26%, transparent);
  pointer-events: none;
}

.state-fill.vertical {
  left: 0;
  right: 0;
  top: 0;
  bottom: auto;
}

.state-pin {
  position: absolute;
  left: -5px;
  top: 50%;
  width: 9px;
  height: 9px;
  transform: translateY(-50%) rotate(45deg);
  background: var(--el-color, var(--accent));
  border: 1.5px solid var(--surface-raised);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--el-color, var(--accent)) 60%, transparent);
  pointer-events: none;
}

.state-pin.vertical {
  left: 50%;
  top: -5px;
  transform: translateX(-50%) rotate(45deg);
}

.state-content {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  z-index: 1;
}

.state-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
}

.state-val {
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: color-mix(in srgb, var(--el-color, var(--accent)) 75%, var(--ink));
}

.state-badge {
  font-size: 9px;
  padding: 1px 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--accent) 18%, var(--surface-subtle));
  color: var(--ink);
  font-weight: 600;
  flex-shrink: 0;
}

.state-handle {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 8px;
  cursor: ew-resize;
  z-index: 3;
  border-radius: 3px;
  transition: background-color 120ms ease;
}

.state-bar:hover .state-handle {
  background: color-mix(in srgb, var(--el-color, var(--accent)) 28%, transparent);
}

.state-handle.left { left: -2px; }
.state-handle.right { right: -2px; }

.state-bar.vertical {
  width: 24px;
  height: auto;
  padding: 6px 2px;
  justify-content: center;
  align-items: flex-start;
}

.state-bar.vertical.is-open {
  border-right-style: solid;
  border-bottom-style: dotted;
}

.state-content.vertical {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  max-height: 100%;
}

.state-handle.top,
.state-handle.bottom {
  left: 0;
  right: 0;
  top: auto;
  bottom: auto;
  width: auto;
  height: 7px;
  cursor: ns-resize;
}

.state-handle.top { top: -2px; }
.state-handle.bottom { bottom: -2px; }

[data-element='pyro'] { --el-color: var(--el-pyro, #d95d39); }
[data-element='hydro'] { --el-color: var(--el-hydro, #3a82d6); }
[data-element='anemo'] { --el-color: var(--el-anemo, #3ca88a); }
[data-element='electro'] { --el-color: var(--el-electro, #8e5cd9); }
[data-element='dendro'] { --el-color: var(--el-dendro, #5c9e31); }
[data-element='cryo'] { --el-color: var(--el-cryo, #4da6c8); }
[data-element='geo'] { --el-color: var(--el-geo, #c79428); }
[data-element='physical'] { --el-color: var(--muted); }
</style>
