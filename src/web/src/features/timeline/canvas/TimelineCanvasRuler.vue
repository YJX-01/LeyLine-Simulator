<script setup lang="ts">
import type { SnapGuide } from '../domain';
import {
  formatTimelineTime,
  type RulerTick,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../entities/project/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../entities/project/timeline';
import type { RulerGhostState } from '../composables/use-timeline-canvas-interaction';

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
      <span v-if="rulerGhost" class="v-ghost-line" :style="{ top: `${rulerGhost.posPx}px` }" aria-hidden="true"></span>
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
