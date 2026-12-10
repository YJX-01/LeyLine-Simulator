<script setup lang="ts">
import type { Element } from '@leyline/schema';
import CornerBadge from '../ui/CornerBadge.vue';

defineProps<{
  id: string;
  kind: 'action' | 'damage' | 'energy' | 'state-event' | 'state-interval';
  element: Element;
  label: string;
  damageText?: string;
  hero?: boolean;
  variantBadge?: string;
  posPx: number;
  rightPx?: number;
  windupPx?: number;
  activePx?: number;
  cooldownPx?: number;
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
</script>

<template>
  <button
    v-if="kind === 'damage'"
    type="button"
    class="desk-record damage v-clip-dot"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, locked, hero }"
    :style="{ top: `${posPx}px`, right: `${rightPx ?? 6}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span class="dmg-diamond" aria-hidden="true"></span>
    <span class="sr-only">{{ label }} {{ damageText ?? '' }}</span>
  </button>

  <button
    v-else-if="kind === 'energy'"
    type="button"
    class="desk-record v-clip-energy"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, locked }"
    :style="{ top: `${posPx}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span class="energy-dot" aria-hidden="true"></span>
    <span class="clip-title">{{ label }}</span>
  </button>

  <div
    v-else-if="kind === 'state-interval'"
    class="state-interval v-state-interval"
    :data-record-id="id"
    :class="{ selected, locked }"
    :style="{ top: `${posPx}px`, height: `${Math.max(24, spanPx ?? 40)}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span v-if="!locked" class="resize-handle top" @pointerdown.stop="emit('resizestart', $event, 'start')"></span>
    <span class="clip-title">{{ label }}</span>
    <span v-if="!locked" class="resize-handle bottom" @pointerdown.stop="emit('resizestart', $event, 'end')"></span>
  </div>

  <button
    v-else-if="kind === 'state-event'"
    type="button"
    class="desk-record v-clip-state-event"
    :data-record-id="id"
    :class="{ selected, locked }"
    :style="{ top: `${posPx}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span class="diamond-mark" aria-hidden="true"></span>
    <span class="clip-title">{{ label }}</span>
  </button>

  <button
    v-else
    type="button"
    class="desk-record v-clip"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, alert: hasWarning, locked, estimated, hero, slim: (spanPx ?? windupPx ?? 24) < 24 }"
    :style="{ top: `${posPx}px`, height: `${Math.max(16, (spanPx ?? windupPx ?? 24) - 2)}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span class="clip-title">{{ label }}</span>
    <span v-if="damageText" class="dmg-short">{{ damageText }}</span>
    <CornerBadge v-if="variantBadge" small>{{ variantBadge }}</CornerBadge>
    <span
      v-if="activePx && activePx > 0"
      class="v-clip-active"
      :style="{ top: 'calc(100% - 2px)', height: `${activePx}px` }"
      aria-hidden="true"
    ></span>
    <span
      v-if="cooldownPx && cooldownPx > 0"
      class="v-clip-cd"
      :style="{ top: `calc(100% + ${(activePx && activePx > 0 ? activePx : 0) - 2}px)`, height: `${cooldownPx}px` }"
      aria-hidden="true"
    ></span>
  </button>
</template>

<style scoped>
.desk-record,
.desk-record *,
.state-interval,
.state-interval * {
  box-sizing: border-box;
}

.desk-record,
.state-interval {
  font-size: var(--font-timeline-compact);
  line-height: 1;
}

.desk-record:focus-visible,
.state-interval:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
  z-index: 8;
}

.v-clip-energy:active,
.v-clip-state-event:active,
.v-clip:active {
  cursor: grabbing;
}

.v-clip-energy.locked,
.v-clip-dot.locked,
.v-clip-state-event.locked,
.v-clip.locked {
  cursor: default;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.v-clip-dot {
  position: absolute;
  right: 6px;
  width: 18px;
  height: 18px;
  min-height: 18px;
  transform: translateY(-50%);
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  cursor: grab;
  z-index: 6;
}

.v-clip-dot .dmg-diamond {
  position: relative;
  z-index: 2;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: var(--el-primary);
  border: 1.5px solid var(--surface-raised);
  box-shadow: 0 0 0 1px var(--el-deep), 0 1px 3px color-mix(in srgb, var(--ink) 22%, transparent);
  flex-shrink: 0;
  transition: transform 0.1s ease, box-shadow 0.1s ease;
  pointer-events: none;
}

.v-clip-dot.hero .dmg-diamond {
  width: 12px;
  height: 12px;
  box-shadow: 0 0 0 1.5px var(--el-deep), 0 0 7px color-mix(in srgb, var(--el-primary) 55%, transparent);
}

.v-clip-dot:hover .dmg-diamond {
  transform: rotate(45deg) scale(1.24);
}

.v-clip-dot.selected {
  z-index: 7;
}

.v-clip-dot.selected .dmg-diamond {
  background: var(--element-hydro-deep);
  box-shadow: 0 0 0 2px var(--surface-raised), 0 0 0 4px var(--element-hydro-primary);
}

.dmg-short {
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.v-clip-energy {
  position: absolute;
  left: 8px;
  right: 8px;
  transform: translateY(-50%);
  height: 24px;
  padding: 0 7px;
  border-radius: 12px;
  border: 1px solid var(--el-primary);
  background: var(--surface-raised);
  color: var(--el-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  touch-action: none;
  cursor: grab;
  z-index: 5;
}

.v-clip-energy.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 6;
}

.energy-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-primary);
  flex-shrink: 0;
}

.state-interval {
  position: absolute;
  top: 5px;
  height: 24px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--element-dendro-light) 85%, transparent);
  border: 1px solid var(--element-dendro-primary);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  overflow: hidden;
  z-index: 4;
}

.v-state-interval {
  left: 6px;
  right: 6px;
  padding: 4px 8px;
  align-items: flex-start;
}

.v-clip-state-event {
  --button-hover-border: var(--element-dendro-deep);
  position: absolute;
  left: 6px;
  right: 6px;
  transform: translateY(-50%);
  height: 24px;
  min-height: 24px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--element-dendro-primary);
  background: var(--surface-raised);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  touch-action: none;
  cursor: grab;
  z-index: 5;
}

.v-clip-state-event.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 6;
}

.diamond-mark {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  background: var(--element-dendro-primary);
  flex-shrink: 0;
}

.state-interval.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 5;
}

.resize-handle {
  position: absolute;
  z-index: 2;
}

.resize-handle.top,
.resize-handle.bottom {
  left: 0;
  right: 0;
  height: 7px;
  cursor: ns-resize;
}

.resize-handle.top { top: 0; }
.resize-handle.bottom { bottom: 0; }

.v-clip {
  --button-hover-border: var(--el-deep);
  position: absolute;
  left: 5px;
  right: 5px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--el-primary);
  border-left: 4px solid var(--el-primary);
  background: var(--el-light);
  color: var(--el-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  text-align: left;
  overflow: visible;
  touch-action: none;
  cursor: grab;
  z-index: 4;
}

.v-clip.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 6;
}

.v-clip.alert {
  border-color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.v-clip.estimated {
  border-style: dashed;
  border-left-style: solid;
}

.v-clip-active {
  position: absolute;
  left: 4px;
  width: 10px;
  background: color-mix(in srgb, var(--el-primary) 20%, transparent);
  border: 1px solid color-mix(in srgb, var(--el-primary) 42%, transparent);
  border-top: 0;
  border-radius: 0 0 4px 4px;
  pointer-events: none;
  z-index: 1;
}

.v-clip-cd {
  position: absolute;
  left: 6px;
  width: 6px;
  background: repeating-linear-gradient(-45deg, transparent 0 4px, color-mix(in srgb, var(--muted) 16%, transparent) 4px 8px);
  border: 1px dashed color-mix(in srgb, var(--muted) 32%, transparent);
  border-top: 0;
  border-radius: 0 0 3px 3px;
  pointer-events: none;
  z-index: 0;
}

.clip-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
