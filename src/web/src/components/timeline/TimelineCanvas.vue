<script setup lang="ts">
import { ref } from 'vue';
import type { Project } from '@leyline/schema';
import type {
  EditableLayerId,
  FocusLayerId,
  ProjectedBuffBar,
  TimelineLayerId,
  TimelineOrientation,
  TimelineProjection,
  TimeUnit,
} from '../../domain/timeline';
import type { TimelineMarker } from '../../stores/axis-editor';
import { useTimelineCanvasInteraction } from '../../composables/use-timeline-canvas-interaction';
import { useTimelineCanvasViewport } from '../../composables/use-timeline-canvas-viewport';
import TimelineCanvasHorizontalTracks from './TimelineCanvasHorizontalTracks.vue';
import TimelineCanvasVerticalTracks from './TimelineCanvasVerticalTracks.vue';

const props = defineProps<{
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  dockCollapsed?: boolean;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  selectedBuffBarId?: string;
  markers: readonly TimelineMarker[];
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  snapEnabled: boolean;
}>();

const emit = defineEmits<{
  seek: [ms: number];
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'select-many': [ids: string[]];
  'clear-selection': [];
  'move-record': [id: string, nextMs: number];
  'shift-selection': [deltaMs: number];
  'resize-interval': [intervalId: string, edge: 'start' | 'end', nextMs: number];
  'toggle-collapse': [actorId: string];
  'toggle-lock': [layer: EditableLayerId];
  'focus-layer': [layer: FocusLayerId];
  'open-monster-editor': [];
  'zoom-scale': [nextScale: number];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-interval': [event: MouseEvent, intervalId: string];
  'context-lane': [event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number];
  'context-ruler': [event: MouseEvent, timeMs: number];
}>();

const scrollRef = ref<HTMLElement>();

const {
  rulerGhost,
  marquee,
  dragHud,
  selectedSet,
  previewTimeMs,
  previewIntervalRange,
  handleRulerMove,
  clearRulerGhost,
  handleRulerPointerDown,
  handleRulerContext,
  handleLaneContext,
  handleLanePointerDown,
  startRecordDrag,
  startIntervalResize,
} = useTimelineCanvasInteraction(props, scrollRef, {
  seek: ms => emit('seek', ms),
  selectRecord: (id, actorId, additive, range) => emit('select-record', id, actorId, additive, range),
  selectMany: ids => emit('select-many', ids),
  clearSelection: () => emit('clear-selection'),
  moveRecord: (id, nextMs) => emit('move-record', id, nextMs),
  shiftSelection: deltaMs => emit('shift-selection', deltaMs),
  resizeInterval: (intervalId, edge, nextMs) => emit('resize-interval', intervalId, edge, nextMs),
  contextLane: (event, actorId, layer, timeMs) => emit('context-lane', event, actorId, layer, timeMs),
  contextRuler: (event, timeMs) => emit('context-ruler', event, timeMs),
});

const {
  displayDurationMs,
  trackLengthPx,
  ticks,
  cursorPx,
  subStepPx,
  showVerticalSubCol,
  monsterLaneInfo,
  pxAt,
  spanPx,
  handleWheel,
  computeFitScale,
  visibleSubTracks,
  isSlimLane,
  damageLayoutByActor,
  verticalSubColWidth,
  laneDynamicStyle,
} = useTimelineCanvasViewport(props, scrollRef, previewTimeMs, nextScale => emit('zoom-scale', nextScale));

defineExpose({ computeFitScale });
</script>

<template>
  <div class="canvas-shell" :class="[`mode-${orientation}`, { 'dock-collapsed': dockCollapsed }]">
    <div
      ref="scrollRef"
      class="canvas-scroll"
      role="region"
      aria-label="时间轴轨道"
      tabindex="0"
      @wheel="handleWheel"
      @mouseleave="clearRulerGhost"
    >
      <TimelineCanvasHorizontalTracks
        v-if="orientation === 'horizontal'"
        :project="project"
        :projection="projection"
        :focus-layer="focusLayer"
        :visible-layers="visibleLayers"
        :locked-layers="lockedLayers"
        :collapsed-actors="collapsedActors"
        :selected-ids="selectedIds"
        :selected-set="selectedSet"
        :selected-buff-bar-id="selectedBuffBarId"
        :markers="markers"
        :scale="scale"
        :time-unit="timeUnit"
        :fps="fps"
        :display-duration-ms="displayDurationMs"
        :track-length-px="trackLengthPx"
        :cursor-px="cursorPx"
        :sub-step-px="subStepPx"
        :ticks="ticks"
        :monster-lane-info="monsterLaneInfo"
        :ruler-ghost="rulerGhost"
        :drag-hud="dragHud"
        :damage-layout-by-actor="damageLayoutByActor"
        :px-at="pxAt"
        :span-px="spanPx"
        :preview-time-ms="previewTimeMs"
        :preview-interval-range="previewIntervalRange"
        :visible-sub-tracks="visibleSubTracks"
        :is-slim-lane="isSlimLane"
        :lane-dynamic-style="laneDynamicStyle"
        @focus-layer="emit('focus-layer', $event)"
        @toggle-collapse="emit('toggle-collapse', $event)"
        @toggle-lock="emit('toggle-lock', $event)"
        @open-monster-editor="emit('open-monster-editor')"
        @ruler-pointerdown="handleRulerPointerDown"
        @ruler-move="handleRulerMove"
        @ruler-leave="clearRulerGhost"
        @ruler-context="handleRulerContext"
        @lane-pointerdown="handleLanePointerDown"
        @lane-context="(ev, actorId, layer, lane) => handleLaneContext(ev, actorId, layer, lane)"
        @select-record="(id, actorId, additive, range) => emit('select-record', id, actorId, additive, range)"
        @select-buff="(bar, additive, range) => emit('select-buff', bar, additive, range)"
        @record-dragstart="startRecordDrag"
        @interval-resizestart="startIntervalResize"
        @context-record="(ev, id) => emit('context-record', ev, id)"
        @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
        @context-interval="(ev, intervalId) => emit('context-interval', ev, intervalId)"
      />

      <TimelineCanvasVerticalTracks
        v-else
        :project="project"
        :projection="projection"
        :focus-layer="focusLayer"
        :visible-layers="visibleLayers"
        :locked-layers="lockedLayers"
        :selected-ids="selectedIds"
        :selected-set="selectedSet"
        :selected-buff-bar-id="selectedBuffBarId"
        :markers="markers"
        :scale="scale"
        :time-unit="timeUnit"
        :fps="fps"
        :display-duration-ms="displayDurationMs"
        :track-length-px="trackLengthPx"
        :cursor-px="cursorPx"
        :ticks="ticks"
        :show-vertical-sub-col="showVerticalSubCol"
        :monster-lane-info="monsterLaneInfo"
        :ruler-ghost="rulerGhost"
        :drag-hud="dragHud"
        :damage-layout-by-actor="damageLayoutByActor"
        :vertical-sub-col-width="verticalSubColWidth"
        :px-at="pxAt"
        :span-px="spanPx"
        :preview-time-ms="previewTimeMs"
        :preview-interval-range="previewIntervalRange"
        @focus-layer="emit('focus-layer', $event)"
        @open-monster-editor="emit('open-monster-editor')"
        @ruler-pointerdown="handleRulerPointerDown"
        @ruler-move="handleRulerMove"
        @ruler-leave="clearRulerGhost"
        @ruler-context="handleRulerContext"
        @lane-pointerdown="handleLanePointerDown"
        @lane-context="(ev, actorId, layer, lane) => handleLaneContext(ev, actorId, layer, lane)"
        @select-record="(id, actorId, additive, range) => emit('select-record', id, actorId, additive, range)"
        @select-buff="(bar, additive, range) => emit('select-buff', bar, additive, range)"
        @record-dragstart="startRecordDrag"
        @interval-resizestart="startIntervalResize"
        @context-record="(ev, id) => emit('context-record', ev, id)"
        @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
        @context-interval="(ev, intervalId) => emit('context-interval', ev, intervalId)"
      />

      <!-- Marquee selection overlay -->
      <div
        v-if="marquee"
        class="marquee-box"
        :style="{ left: `${marquee.x}px`, top: `${marquee.y}px`, width: `${marquee.w}px`, height: `${marquee.h}px` }"
      ></div>
    </div>

    <!-- Live Drag Delta & Snap HUD -->
    <div
      v-if="dragHud"
      class="drag-hud"
      :class="{ snapped: dragHud.snapped }"
      :style="{ left: `${dragHud.x}px`, top: `${dragHud.y}px` }"
    >
      {{ dragHud.text }}
    </div>
  </div>
</template>

<style scoped>
.canvas-shell,
.canvas-shell *,
.canvas-shell *::before,
.canvas-shell *::after {
  box-sizing: border-box;
}

.canvas-shell {
  --head-w: 112px;
  --track-lead: 14px;
  position: relative;
  min-width: 0;
  overflow: hidden;
  border-radius: 0 0 9px 9px;
  background: var(--surface-raised);
  font-size: var(--font-timeline-compact);
}

.canvas-scroll {
  overflow: auto;
  height: clamp(360px, calc(100dvh - 300px), 840px);
  position: relative;
  font-variant-numeric: tabular-nums;
  background: var(--surface-subtle);
  outline: none;
}

.canvas-shell.dock-collapsed .canvas-scroll {
  height: clamp(460px, calc(100dvh - 220px), 940px);
}

.canvas-shell.mode-vertical .canvas-scroll {
  height: clamp(460px, calc(100dvh - 220px), 940px);
}

.canvas-scroll:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.marquee-box {
  position: absolute;
  border: 1px solid var(--element-hydro-deep);
  background: color-mix(in srgb, var(--element-hydro-light) 45%, transparent);
  pointer-events: none;
  z-index: 14;
}

.drag-hud {
  position: fixed;
  z-index: 60;
  padding: 4px 10px;
  border-radius: var(--control-radius);
  background: var(--ink);
  color: var(--surface-raised);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  white-space: nowrap;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--ink) 26%, transparent);
}

.drag-hud.snapped {
  background: var(--element-hydro-deep);
}

@media (max-width: 700px) {
  .canvas-shell {
    --head-w: 92px;
  }
}
</style>
