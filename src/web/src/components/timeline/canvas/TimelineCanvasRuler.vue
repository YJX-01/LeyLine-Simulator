<script setup lang="ts">
import { formatTimelineTime, type RulerTick, type SnapGuide, type TimelineOrientation, type TimeUnit } from '../../../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../stores/axis/axis-editor';
import type { RulerGhostState } from '../../../composables/timeline/use-timeline-canvas-interaction';

defineProps<{
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  trackLengthPx: number;
  cursorPx: number;
  ticks: readonly RulerTick[];
  markers: readonly TimelineMarker[];
  timeRange?: TimelineTimeRange | null;
  rulerGhost: RulerGhostState | null;
  snapGuides?: readonly SnapGuide[];
  pxAt: (ms: number) => number;
}>();

const emit = defineEmits<{
  'ruler-pointerdown': [event: PointerEvent, target: HTMLElement];
  'ruler-move': [event: MouseEvent, target: HTMLElement];
  'ruler-leave': [];
  'ruler-context': [event: MouseEvent, target: HTMLElement];
  'time-range-resizestart': [event: PointerEvent, edge: 'start' | 'end'];
  'inspect-time-range': [];
}>();
</script>

<template>
  <div v-if="orientation === 'horizontal'" class="h-ruler-row">
    <div class="h-sticky-head ruler-head" title="时间标尺（拖动搓轴 / Shift+拖动框选区间 / 右键菜单）">
      <svg class="head-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      <span class="ruler-unit-tag">{{ timeUnit === 'ms' ? 'ms' : timeUnit === 'frame' ? `${fps}f` : 's' }}</span>
    </div>
    <div
      class="h-ruler-scale"
      @pointerdown="emit('ruler-pointerdown', $event, $event.currentTarget as HTMLElement)"
      @mousemove="emit('ruler-move', $event, $event.currentTarget as HTMLElement)"
      @mouseleave="emit('ruler-leave')"
      @contextmenu.prevent="emit('ruler-context', $event, $event.currentTarget as HTMLElement)"
    >
      <div
        v-if="timeRange && timeRange.endMs > timeRange.startMs"
        class="h-time-range"
        :style="{ left: `${pxAt(timeRange.startMs)}px`, width: `${Math.max(4, pxAt(timeRange.endMs) - pxAt(timeRange.startMs))}px` }"
        :title="`时间区间 ${formatTimelineTime(timeRange.startMs, timeUnit, fps)} – ${formatTimelineTime(timeRange.endMs, timeUnit, fps)}（${formatTimelineTime(timeRange.endMs - timeRange.startMs, timeUnit, fps)}）`"
      >
        <span
          class="h-range-handle is-start"
          aria-label="调整时间区间起点"
          @pointerdown.stop="emit('time-range-resizestart', $event, 'start')"
        ></span>
        <button
          v-if="pxAt(timeRange.endMs) - pxAt(timeRange.startMs) >= 44"
          type="button"
          class="h-range-label"
          data-ui-badge="mini"
          title="查看区间伤害汇总"
          @pointerdown.stop
          @click.stop="emit('inspect-time-range')"
        >{{ formatTimelineTime(timeRange.endMs - timeRange.startMs, timeUnit, fps) }}</button>
        <span
          class="h-range-handle is-end"
          aria-label="调整时间区间终点"
          @pointerdown.stop="emit('time-range-resizestart', $event, 'end')"
        ></span>
      </div>
      <span
        v-for="tick in ticks"
        :key="`h-${tick.kind}-${tick.timeMs}`"
        :class="`h-tick-${tick.kind}`"
        :style="{ left: `${tick.posPx}px` }"
      >
        <span v-if="tick.major" class="tick-lbl">{{ tick.label }}</span>
      </span>
      <span
        v-for="marker in markers"
        :key="marker.id"
        class="marker-flag"
        data-ui-badge="normal"
        :style="{ left: `${pxAt(marker.timeMs)}px` }"
      >
        {{ marker.label }}
      </span>
      <span v-if="rulerGhost" class="ruler-ghost-line" :style="{ left: `${rulerGhost.posPx}px` }" aria-hidden="true"></span>
      <span v-if="rulerGhost" class="ruler-ghost-pill" :class="{ snapped: rulerGhost.snapped }" data-ui-badge="normal" :style="{ left: `${rulerGhost.posPx}px` }">{{ rulerGhost.label }}</span>
      <span
        v-for="(guide, idx) in snapGuides ?? []"
        :key="`h-ruler-snap-${idx}-${guide.timeMs}`"
        class="h-ruler-snap"
        :class="guide.kind === 'grid' ? 'is-grid' : 'is-semantic'"
        :style="{ left: `${pxAt(guide.timeMs)}px` }"
        aria-hidden="true"
      ></span>
      <span class="h-playhead" :style="{ left: `${cursorPx}px` }" aria-hidden="true"></span>
    </div>
  </div>

  <div v-else class="v-ruler-col">
    <div class="v-col-head v-ruler-head" title="时间标尺（拖动搓轴 / Shift+拖动框选区间 / 右键菜单）">
      <svg class="head-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      <span class="ruler-unit-tag">{{ timeUnit === 'ms' ? 'ms' : timeUnit === 'frame' ? `${fps}f` : 's' }}</span>
    </div>
    <div
      class="v-ruler-body"
      :style="{ height: `${trackLengthPx}px` }"
      @pointerdown="emit('ruler-pointerdown', $event, $event.currentTarget as HTMLElement)"
      @mousemove="emit('ruler-move', $event, $event.currentTarget as HTMLElement)"
      @mouseleave="emit('ruler-leave')"
      @contextmenu.prevent="emit('ruler-context', $event, $event.currentTarget as HTMLElement)"
    >
      <div
        v-if="timeRange && timeRange.endMs > timeRange.startMs"
        class="v-time-range"
        :style="{ top: `${pxAt(timeRange.startMs)}px`, height: `${Math.max(4, pxAt(timeRange.endMs) - pxAt(timeRange.startMs))}px` }"
        :title="`时间区间 ${formatTimelineTime(timeRange.startMs, timeUnit, fps)} – ${formatTimelineTime(timeRange.endMs, timeUnit, fps)}（${formatTimelineTime(timeRange.endMs - timeRange.startMs, timeUnit, fps)}）`"
      >
        <span
          class="v-range-handle is-start"
          aria-label="调整时间区间起点"
          @pointerdown.stop="emit('time-range-resizestart', $event, 'start')"
        ></span>
        <button
          v-if="pxAt(timeRange.endMs) - pxAt(timeRange.startMs) >= 24"
          type="button"
          class="v-range-label"
          data-ui-badge="mini"
          title="查看区间伤害汇总"
          @pointerdown.stop
          @click.stop="emit('inspect-time-range')"
        >{{ formatTimelineTime(timeRange.endMs - timeRange.startMs, timeUnit, fps) }}</button>
        <span
          class="v-range-handle is-end"
          aria-label="调整时间区间终点"
          @pointerdown.stop="emit('time-range-resizestart', $event, 'end')"
        ></span>
      </div>
      <div
        v-for="tick in ticks"
        :key="`v-${tick.kind}-${tick.timeMs}`"
        :class="`v-tick-${tick.kind}`"
        :style="{ top: `${tick.posPx}px` }"
      >
        <span v-if="tick.major" class="v-tick-lbl">{{ tick.label }}</span>
      </div>
      <span
        v-for="marker in markers"
        :key="marker.id"
        class="v-marker-flag"
        data-ui-badge="mini"
        :style="{ top: `${pxAt(marker.timeMs)}px` }"
      >
        {{ marker.label }}
      </span>
      <span v-if="rulerGhost" class="v-ghost-pill" :class="{ snapped: rulerGhost.snapped }" data-ui-badge="mini" :style="{ top: `${rulerGhost.posPx}px` }">{{ rulerGhost.label }}</span>
      <span
        v-for="(guide, idx) in snapGuides ?? []"
        :key="`v-ruler-snap-${idx}-${guide.timeMs}`"
        class="v-ruler-snap"
        :class="guide.kind === 'grid' ? 'is-grid' : 'is-semantic'"
        :style="{ top: `${pxAt(guide.timeMs)}px` }"
        aria-hidden="true"
      ></span>
      <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
    </div>
  </div>
</template>

<style scoped>
.h-ruler-row {
  display: flex;
  width: 100%;
  position: sticky;
  top: 0;
  z-index: 12;
  height: 34px;
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 34%, var(--line));
  box-shadow: 0 2px 6px color-mix(in srgb, var(--ink) 6%, transparent);
  user-select: none;
  -webkit-user-select: none;
}

.h-sticky-head {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 22%, var(--line));
  padding: 0 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 4%, transparent);
}

.ruler-head {
  z-index: 14;
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  color: var(--muted);
  justify-content: center;
  gap: 5px;
  font-weight: 700;
}

.ruler-unit-tag {
  font-size: var(--font-timeline-compact);
  color: var(--element-hydro-deep);
}

.head-svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.h-ruler-scale {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  cursor: ew-resize;
  overflow: hidden;
}

.h-tick-major {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
}

.h-tick-major::before {
  content: '';
  position: absolute;
  left: 0;
  bottom: 0;
  width: 1px;
  height: 12px;
  background: color-mix(in srgb, var(--muted) 62%, transparent);
}

.tick-lbl {
  position: absolute;
  top: 3px;
  left: 4px;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1.1;
  white-space: nowrap;
}

.h-tick-medium {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 8px;
  background: color-mix(in srgb, var(--muted) 42%, transparent);
  pointer-events: none;
}

.h-tick-minor {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 4px;
  background: color-mix(in srgb, var(--muted) 26%, transparent);
  pointer-events: none;
}

.marker-flag {
  position: absolute;
  bottom: 2px;
  padding: 0 5px;
  height: 17px;
  border-radius: 3px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-badge);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  z-index: 10;
  pointer-events: none;
}

.ruler-ghost-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: color-mix(in srgb, var(--element-hydro-deep) 65%, transparent);
  pointer-events: none;
  z-index: 10;
}

.ruler-ghost-pill {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge);
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
  z-index: 11;
}

.h-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--ink);
  pointer-events: none;
  z-index: 12;
}

.h-ruler-snap {
  position: absolute;
  bottom: 0;
  pointer-events: none;
  z-index: 13;
}

.h-ruler-snap.is-semantic {
  top: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--element-hydro-primary);
}

.h-ruler-snap.is-grid {
  height: 12px;
  border-left: 1px dashed var(--element-hydro-deep);
}

.v-ruler-col {
  width: 64px;
  flex-shrink: 0;
  position: sticky;
  left: 0;
  z-index: 11;
  background: linear-gradient(90deg, var(--surface) 0%, var(--surface-subtle) 100%);
  border-right: 1px solid color-mix(in srgb, var(--muted) 32%, var(--line));
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 5%, transparent);
  user-select: none;
  -webkit-user-select: none;
}

.v-col-head.v-ruler-head {
  position: sticky;
  top: var(--v-sticky-top, 0px);
  z-index: 13;
  height: 56px;
  padding: 0 4px;
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 28%, var(--line));
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-weight: 700;
  white-space: nowrap;
  color: var(--muted);
}

.v-ruler-body {
  position: relative;
  cursor: ns-resize;
  overflow: hidden;
}

.v-tick-major {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px solid color-mix(in srgb, var(--muted) 52%, transparent);
  pointer-events: none;
}

.v-tick-lbl {
  display: block;
  padding: 2px 4px 0;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1.1;
  white-space: nowrap;
}

.v-tick-medium {
  position: absolute;
  right: 0;
  width: 11px;
  border-top: 1px solid color-mix(in srgb, var(--muted) 38%, transparent);
  pointer-events: none;
}

.v-tick-minor {
  position: absolute;
  right: 0;
  width: 6px;
  border-top: 1px solid color-mix(in srgb, var(--muted) 24%, transparent);
  pointer-events: none;
}

.v-marker-flag {
  position: absolute;
  right: 2px;
  transform: translateY(-50%);
  padding: 0 4px;
  height: 15px;
  border-radius: 3px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  pointer-events: none;
  z-index: 9;
}

.v-ghost-pill {
  position: absolute;
  right: 2px;
  transform: translateY(-50%);
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
  z-index: 11;
}

.v-playhead {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  margin-top: -1px;
  background: var(--ink);
  pointer-events: none;
  z-index: 12;
}

.v-ruler-snap {
  position: absolute;
  right: 0;
  pointer-events: none;
  z-index: 13;
}

.v-ruler-snap.is-semantic {
  left: 0;
  height: 2px;
  margin-top: -1px;
  background: var(--element-hydro-primary);
}

.v-ruler-snap.is-grid {
  width: 12px;
  border-top: 1px dashed var(--element-hydro-deep);
}

.h-time-range {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--element-hydro-primary) 26%, transparent);
  border-left: 2px solid var(--element-hydro-deep);
  border-right: 2px solid var(--element-hydro-deep);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 2px;
  z-index: 8;
}

.h-range-label,
.v-range-label {
  border: 0;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
}

.h-range-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 8px;
  cursor: ew-resize;
  z-index: 9;
}

.h-range-handle.is-start {
  left: -5px;
}

.h-range-handle.is-end {
  right: -5px;
}

.v-time-range {
  position: absolute;
  left: 0;
  right: 0;
  background: color-mix(in srgb, var(--element-hydro-primary) 26%, transparent);
  border-top: 2px solid var(--element-hydro-deep);
  border-bottom: 2px solid var(--element-hydro-deep);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 8;
}

.v-range-handle {
  position: absolute;
  left: 0;
  right: 0;
  height: 8px;
  cursor: ns-resize;
  z-index: 9;
}

.v-range-handle.is-start {
  top: -5px;
}

.v-range-handle.is-end {
  bottom: -5px;
}
</style>
