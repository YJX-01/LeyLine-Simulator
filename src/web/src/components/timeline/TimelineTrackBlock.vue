<script setup lang="ts">
import type { Element } from '@leyline/schema';
import CornerBadge from '../ui/CornerBadge.vue';
import TimelineVerticalTrackBlock from './TimelineVerticalTrackBlock.vue';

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
  leftPx?: number;
  rightPx?: number;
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
    @dragstart.prevent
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
    :style="{ left: `${posPx}px`, ...(topPx !== undefined ? { top: `${topPx}px`, bottom: 'auto', height: '18px', justifyContent: 'center' } : {}) }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop="emit('select', $event)"
    @pointerdown="emit('dragstart', $event)"
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
    @dragstart.prevent
  >
    <span class="dmg-diamond" aria-hidden="true"></span>
    <span v-if="topPx === undefined" class="dmg-stem" :style="{ height: `${Math.max(3, Math.min(11, heightPx ?? 6))}px` }" aria-hidden="true"></span>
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
    @dragstart.prevent
  >
    <span class="energy-dot" aria-hidden="true"></span>
    <span class="clip-title">{{ label }}</span>
  </button>

  <div
    v-else-if="orientation === 'horizontal' && kind === 'state-interval'"
    class="state-interval"
    :data-record-id="id"
    :class="{ selected, locked }"
    :style="{ left: `${posPx}px`, width: `${Math.max(40, spanPx ?? 60)}px` }"
    :aria-label="accessibleLabel"
    :title="tooltip"
    @click.stop
    @contextmenu.prevent.stop="emit('contextmenu', $event)"
    @dragstart.prevent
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
    @dragstart.prevent
  >
    <span class="diamond-mark" aria-hidden="true"></span>
    <span class="clip-title">{{ label }}</span>
  </button>

  <TimelineVerticalTrackBlock
    v-else
    :id="id"
    :kind="kind"
    :element="element"
    :label="label"
    :damage-text="damageText"
    :hero="hero"
    :variant-badge="variantBadge"
    :pos-px="posPx"
    :left-px="leftPx"
    :right-px="rightPx"
    :windup-px="windupPx"
    :active-px="activePx"
    :cooldown-px="cooldownPx"
    :span-px="spanPx"
    :selected="selected"
    :estimated="estimated"
    :has-warning="hasWarning"
    :tooltip="tooltip"
    :locked="locked"
    :accessible-label="accessibleLabel"
    @select="emit('select', $event)"
    @dragstart="emit('dragstart', $event)"
    @resizestart="(ev, edge) => emit('resizestart', ev, edge)"
    @contextmenu="emit('contextmenu', $event)"
  />
</template>

<style scoped>
.desk-record,
.desk-record *,
.state-interval,
.state-interval * {
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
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
  top: 5px;
  height: 28px;
  min-height: 28px;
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
.clip-energy:active {
  cursor: grabbing;
}

.clip-action.locked,
.clip-damage-dot.locked,
.clip-energy.locked,
.clip-state-event.locked {
  cursor: default;
}

.clip-windup {
  height: 100%;
  padding: 0 6px;
  border-radius: 4px;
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
  height: 14px;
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
  height: 7px;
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
  margin-bottom: 1px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--el-primary) 75%, transparent);
  flex-shrink: 0;
  pointer-events: none;
}

.clip-damage-dot .dmg-diamond {
  position: relative;
  z-index: 2;
  width: 9px;
  height: 9px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: var(--el-primary);
  border: 1.5px solid var(--surface-raised);
  box-shadow: 0 0 0 1px var(--el-deep), 0 1px 3px color-mix(in srgb, var(--ink) 22%, transparent);
  flex-shrink: 0;
  transition: transform 0.1s ease, box-shadow 0.1s ease;
  pointer-events: none;
}

.clip-damage-dot.hero .dmg-diamond {
  width: 11px;
  height: 11px;
  box-shadow: 0 0 0 1.5px var(--el-deep), 0 0 7px color-mix(in srgb, var(--el-primary) 55%, transparent);
}

.clip-damage-dot:hover .dmg-diamond {
  transform: rotate(45deg) scale(1.24);
}

.clip-damage-dot.selected {
  z-index: 7;
}

.clip-damage-dot.selected .dmg-diamond {
  background: var(--element-hydro-deep);
  box-shadow: 0 0 0 2px var(--surface-raised), 0 0 0 4px var(--element-hydro-primary);
}

.clip-energy {
  position: absolute;
  top: 7px;
  height: 24px;
  padding: 0 6px;
  border-radius: 11px;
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

.clip-energy.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 6;
}

.energy-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-primary);
  flex-shrink: 0;
}

.state-interval {
  position: absolute;
  top: 7px;
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--element-dendro-light) 85%, transparent);
  border: 1px solid var(--element-dendro-primary);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  overflow: hidden;
  z-index: 4;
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

.clip-state-event {
  --button-hover-border: var(--element-dendro-deep);
  position: absolute;
  top: 7px;
  height: 24px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--element-dendro-primary);
  background: var(--surface-raised);
  color: var(--element-dendro-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 4px;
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

.clip-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
