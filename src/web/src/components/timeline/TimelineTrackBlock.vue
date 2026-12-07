<script setup lang="ts">
import type { Element } from '@leyline/schema';
import CornerBadge from '../CornerBadge.vue';

defineProps<{
  id: string;
  kind: 'action' | 'damage' | 'energy' | 'state-event' | 'state-interval';
  orientation: 'horizontal' | 'vertical';
  element: Element;
  label: string;
  damageText?: string;
  hero?: boolean;
  variantBadge?: string;
  posPx: number;
  topPx?: number;
  windupPx?: number;
  activePx?: number;
  cooldownPx?: number;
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
</script>

<template>
  <button
    v-if="orientation === 'horizontal' && kind === 'action'"
    type="button"
    class="desk-record clip-action"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, alert: hasWarning, locked, estimated }"
    :style="{ left: `${posPx}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span
      class="clip-windup"
      :class="{ compact: (windupPx ?? 48) < 62, micro: (windupPx ?? 48) < 22 }"
      :style="{ width: `${Math.max(12, (windupPx ?? 48) - 2)}px` }"
    >
      <template v-if="(windupPx ?? 48) < 22">
        <span class="sr-only">{{ label }}</span>
      </template>
      <template v-else-if="(windupPx ?? 48) < 62">
        <span class="clip-title">{{ variantBadge || label }}</span>
      </template>
      <template v-else>
        <span class="clip-title">{{ label }}</span>
        <CornerBadge v-if="variantBadge" small>{{ variantBadge }}</CornerBadge>
        <CornerBadge v-if="estimated" small transparent>估</CornerBadge>
      </template>
    </span>
    <span
      v-if="activePx && activePx > 0"
      class="clip-active"
      :style="{ left: 'calc(100% - 2px)', width: `${activePx}px` }"
      aria-hidden="true"
    ></span>
    <span
      v-if="cooldownPx && cooldownPx > 0"
      class="clip-cd"
      :style="{ left: `calc(100% + ${(activePx && activePx > 0 ? activePx : 0) - 2}px)`, width: `${cooldownPx}px` }"
      aria-hidden="true"
    ></span>
  </button>

  <button
    v-else-if="orientation === 'horizontal' && kind === 'damage'"
    type="button"
    class="desk-record damage clip-damage-dot"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, locked, hero }"
    :style="{ left: `${posPx}px`, ...(topPx !== undefined ? { top: `${topPx}px`, bottom: 'auto', height: '20px', justifyContent: 'center' } : {}) }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
  >
    <span class="dmg-diamond" aria-hidden="true"></span>
    <span v-if="topPx === undefined" class="dmg-stem" :style="{ height: `${Math.max(4, Math.min(14, heightPx ?? 8))}px` }" aria-hidden="true"></span>
    <span class="sr-only">{{ label }} {{ damageText ?? '' }}</span>
  </button>

  <button
    v-else-if="orientation === 'horizontal' && kind === 'energy'"
    type="button"
    class="desk-record clip-energy"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, locked }"
    :style="{ left: `${posPx}px` }"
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
    v-else-if="orientation === 'horizontal' && kind === 'state-interval'"
    class="state-interval"
    :data-record-id="id"
    :class="{ selected, locked }"
    :style="{ left: `${posPx}px`, width: `${Math.max(44, spanPx ?? 64)}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    role="button"
    tabindex="0"
    @click.stop="emit('select', $event)"
  >
    <span v-if="!locked" class="resize-handle left" @pointerdown.stop="emit('resizestart', $event, 'start')"></span>
    <span class="clip-title">{{ label }}</span>
    <span v-if="!locked" class="resize-handle right" @pointerdown.stop="emit('resizestart', $event, 'end')"></span>
  </div>

  <button
    v-else-if="orientation === 'horizontal' && kind === 'state-event'"
    type="button"
    class="desk-record clip-state-event"
    :data-record-id="id"
    :class="{ selected, locked }"
    :style="{ left: `${posPx}px` }"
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
    v-else-if="kind === 'damage'"
    type="button"
    class="desk-record damage v-clip-dot"
    :data-record-id="id"
    :data-element="element"
    :class="{ selected, locked, hero }"
    :style="{ top: `${posPx}px` }"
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
    role="button"
    tabindex="0"
    @click.stop="emit('select', $event)"
  >
    <span v-if="!locked" class="resize-handle top" @pointerdown.stop="emit('resizestart', $event, 'start')"></span>
    <span class="clip-title">{{ label }}</span>
    <span v-if="!locked" class="resize-handle bottom" @pointerdown.stop="emit('resizestart', $event, 'end')"></span>
  </div>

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

.clip-action {
  position: absolute;
  top: 4px;
  height: 32px;
  min-height: 32px;
  display: inline-flex;
  align-items: stretch;
  border: 0;
  padding: 0;
  background: transparent;
  text-align: left;
  overflow: visible;
  touch-action: none;
  cursor: grab;
  z-index: 4;
}

.clip-action.selected {
  z-index: 6;
}

.clip-action:active,
.clip-damage-dot:active,
.clip-energy:active,
.v-clip-energy:active,
.v-clip:active {
  cursor: grabbing;
}

.clip-action.locked,
.clip-damage-dot.locked,
.clip-energy.locked,
.v-clip-energy.locked,
.clip-state-event.locked,
.v-clip-dot.locked,
.v-clip.locked {
  cursor: default;
}

.clip-windup {
  height: 100%;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  border-left: 4px solid var(--el-primary);
  color: var(--el-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  position: relative;
  z-index: 2;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--ink) 7%, transparent);
}

.clip-windup.compact {
  padding: 0 2px;
  border-left-width: 3px;
  justify-content: center;
}

.clip-windup.micro {
  padding: 0;
  border-left-width: 3px;
  justify-content: center;
}

.clip-action:hover .clip-windup {
  border-top-color: var(--element-anemo-primary);
}

.clip-action.selected .clip-windup {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
}

.clip-action.alert .clip-windup {
  border-color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.clip-action.estimated .clip-windup {
  border-style: dashed;
  border-left-style: solid;
}

.clip-active {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  height: 16px;
  background: color-mix(in srgb, var(--el-primary) 18%, transparent);
  border: 1px solid color-mix(in srgb, var(--el-primary) 42%, transparent);
  border-left: 0;
  border-radius: 0 4px 4px 0;
  pointer-events: none;
  z-index: 1;
}

.clip-cd {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  height: 8px;
  background: repeating-linear-gradient(-45deg, transparent 0 4px, color-mix(in srgb, var(--muted) 14%, transparent) 4px 8px);
  border: 1px dashed color-mix(in srgb, var(--muted) 32%, transparent);
  border-left: 0;
  border-radius: 0 3px 3px 0;
  pointer-events: none;
  z-index: 0;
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

/* Precision textless damage point marker (diamond perched cleanly above stem) */
.clip-damage-dot {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 16px;
  min-height: 0;
  transform: translateX(-50%);
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 0;
  touch-action: none;
  cursor: grab;
  z-index: 5;
}

.clip-damage-dot .dmg-stem {
  width: 2px;
  margin-top: -1px;
  margin-bottom: 2px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--el-primary) 75%, transparent);
  flex-shrink: 0;
  pointer-events: none;
}

.clip-damage-dot .dmg-diamond,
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

.clip-damage-dot.hero .dmg-diamond,
.v-clip-dot.hero .dmg-diamond {
  width: 12px;
  height: 12px;
  box-shadow: 0 0 0 1.5px var(--el-deep), 0 0 7px color-mix(in srgb, var(--el-primary) 55%, transparent);
}

.clip-damage-dot:hover .dmg-diamond,
.v-clip-dot:hover .dmg-diamond {
  transform: rotate(45deg) scale(1.24);
}

.clip-damage-dot.selected,
.v-clip-dot.selected {
  z-index: 7;
}

.clip-damage-dot.selected .dmg-diamond,
.v-clip-dot.selected .dmg-diamond {
  background: var(--element-hydro-deep);
  box-shadow: 0 0 0 2px var(--surface-raised), 0 0 0 4px var(--element-hydro-primary);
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

.dmg-short {
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.clip-energy,
.v-clip-energy {
  position: absolute;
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

.clip-energy {
  top: 6px;
}

.v-clip-energy {
  left: 8px;
  right: 8px;
  transform: translateY(-50%);
}

.clip-energy.selected,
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
  padding: 0 9px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--element-dendro-light) 85%, transparent);
  border: 1px solid var(--element-dendro-primary);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  overflow: hidden;
  z-index: 4;
}

.v-state-interval {
  left: 6px;
  right: 6px;
  padding: 4px 8px;
  align-items: flex-start;
}

.state-interval.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 5;
}

.resize-handle {
  position: absolute;
  z-index: 2;
}

.resize-handle.left,
.resize-handle.right {
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
}

.resize-handle.left { left: 0; }
.resize-handle.right { right: 0; }

.resize-handle.top,
.resize-handle.bottom {
  left: 0;
  right: 0;
  height: 7px;
  cursor: ns-resize;
}

.resize-handle.top { top: 0; }
.resize-handle.bottom { bottom: 0; }

.clip-state-event {
  position: absolute;
  top: 5px;
  height: 24px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid var(--element-dendro-primary);
  background: var(--surface-raised);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  touch-action: none;
  cursor: grab;
  z-index: 4;
}

.clip-state-event.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 5;
}

.diamond-mark {
  width: 7px;
  height: 7px;
  transform: rotate(45deg);
  background: var(--element-dendro-primary);
  flex-shrink: 0;
}

.v-clip {
  position: absolute;
  left: 5px;
  right: 5px;
  padding: 0 7px;
  border-radius: 5px;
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
