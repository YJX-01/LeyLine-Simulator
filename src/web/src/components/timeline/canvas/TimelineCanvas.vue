<script setup lang="ts">
import { ref } from 'vue';
import type { Project } from '@leyline/schema';
import type {
  EditableLayerId,
  FocusLayerId,
  ProjectedBuffBar,
  ProjectedStateItem,
  TimelineLayerId,
  TimelineOrientation,
  TimelineProjection,
  TimeUnit,
} from '../../../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../stores/axis/axis-editor';
import { useTimelineCanvasInteraction } from '../../../composables/timeline/use-timeline-canvas-interaction';
import { useTimelineCanvasViewport } from '../../../composables/timeline/use-timeline-canvas-viewport';
import TimelineCanvasHorizontalTracks from './TimelineCanvasHorizontalTracks.vue';
import TimelineCanvasVerticalTracks from './TimelineCanvasVerticalTracks.vue';

const props = defineProps<{
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  activeActorId: string;
  focusLayer: FocusLayerId;
  focusGlobalBuffs?: boolean;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  selectedBuffBarId?: string;
  selectedStateItemId?: string;
  markers: readonly TimelineMarker[];
  timeRange?: TimelineTimeRange | null;
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
}>();

const emit = defineEmits<{
  seek: [ms: number];
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'select-state': [item: ProjectedStateItem];
  'select-many': [ids: string[]];
  'clear-selection': [];
  'move-record': [id: string, nextMs: number];
  'move-state-override': [item: ProjectedStateItem, nextStartMs: number];
  'move-buff-to-actor': [buffId: string, nextStartMs: number, recipientId: string];
  'shift-selection': [deltaMs: number];
  'resize-action': [actionId: string, nextStartMs: number, nextDurationMs: number];
  'resize-interval': [item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number];
  'resize-buff': [buffId: string, edge: 'start' | 'end', nextMs: number];
  'set-time-range': [range: TimelineTimeRange | null];
  'inspect-time-range': [];
  'toggle-collapse': [actorId: string];
  'toggle-lock': [layer: EditableLayerId];
  'focus-layer': [layer: FocusLayerId, actorId?: string];
  'select-actor': [actorId: string];
  'open-monster-editor': [];
  'zoom-scale': [nextScale: number];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-state': [event: MouseEvent, item: ProjectedStateItem];
  'context-lane': [event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number];
  'context-ruler': [event: MouseEvent, timeMs: number];
}>();

const scrollRef = ref<HTMLElement>();

const {
  rulerGhost,
  marquee,
  dragHud,
  snapGuides,
  selectedSet,
  effectiveTimeRange,
  previewTimeMs,
  previewActionRange,
  previewIntervalRange,
  previewBuffRange,
  handleRecordClick,
  handleBuffClick,
  handleStateClick,
  handleRulerMove,
  clearRulerGhost,
  handleRulerPointerDown,
  startTimeRangeResize,
  handleRulerContext,
  handleLaneContext,
  handleLanePointerDown,
  startRecordDrag,
  startActionResize,
  startBuffDrag,
  startBuffResize,
  startStateDrag,
  startIntervalResize,
} = useTimelineCanvasInteraction(props, scrollRef, {
  canMoveBuffToActor: true,
  canSetTimeRange: true,
  getGridTicksMs: () => gridTicks.value.map(tick => tick.timeMs),
  onCanvasEvent: ev => {
    switch (ev.type) {
      case 'seek': emit('seek', ev.ms); break;
      case 'select-record': emit('select-record', ev.id, ev.actorId, ev.additive, ev.range); break;
      case 'select-buff': emit('select-buff', ev.bar, ev.additive, ev.range); break;
      case 'select-state': emit('select-state', ev.item); break;
      case 'select-many': emit('select-many', ev.ids); break;
      case 'clear-selection': emit('clear-selection'); break;
      case 'move-record': emit('move-record', ev.id, ev.nextMs); break;
      case 'move-state-override': emit('move-state-override', ev.item, ev.nextStartMs); break;
      case 'move-buff-to-actor': emit('move-buff-to-actor', ev.buffId, ev.nextStartMs, ev.recipientId); break;
      case 'shift-selection': emit('shift-selection', ev.deltaMs); break;
      case 'resize-action': emit('resize-action', ev.actionId, ev.nextStartMs, ev.nextDurationMs); break;
      case 'resize-interval': emit('resize-interval', ev.item, ev.edge, ev.nextMs); break;
      case 'resize-buff': emit('resize-buff', ev.buffId, ev.edge, ev.nextMs); break;
      case 'set-time-range': emit('set-time-range', ev.range); break;
      case 'context-lane': emit('context-lane', ev.event, ev.actorId, ev.layer, ev.timeMs); break;
      case 'context-ruler': emit('context-ruler', ev.event, ev.timeMs); break;
    }
  },
});

const {
  displayDurationMs,
  trackLengthPx,
  ticks,
  gridTicks,
  cursorPx,
  monsterLaneInfo,
  pxAt,
  spanPx,
  handleWheel,
  computeFitScale,
  ensureCursorVisible,
  visibleSubTracks,
  damageLayoutByActor,
  laneDynamicStyle,
  globalBuffLaneStyle,
  globalBuffVerticalWidth,
  verticalLaneWidth,
} = useTimelineCanvasViewport(props, scrollRef, previewTimeMs, nextScale => emit('zoom-scale', nextScale));

defineExpose({ computeFitScale, ensureCursorVisible });
</script>

<template>
  <div class="canvas-shell" :class="`mode-${orientation}`">
    <div
      ref="scrollRef"
      class="canvas-scroll"
      role="region"
      aria-label="时间轴轨道"
      tabindex="0"
      @wheel="handleWheel"
      @mouseleave="clearRulerGhost"
      @dragstart.prevent
    >
      <TimelineCanvasHorizontalTracks
        v-if="orientation === 'horizontal'"
        :project="project"
        :projection="projection"
        :active-actor-id="activeActorId"
        :focus-layer="focusLayer"
        :focus-global-buffs="focusGlobalBuffs"
        :visible-layers="visibleLayers"
        :locked-layers="lockedLayers"
        :collapsed-actors="collapsedActors"
        :selected-ids="selectedIds"
        :selected-set="selectedSet"
        :selected-buff-bar-id="selectedBuffBarId"
        :selected-state-item-id="selectedStateItemId"
        :markers="markers"
        :time-range="effectiveTimeRange"
        :scale="scale"
        :time-unit="timeUnit"
        :fps="fps"
        :display-duration-ms="displayDurationMs"
        :track-length-px="trackLengthPx"
        :cursor-px="cursorPx"
        :ticks="ticks"
        :grid-ticks="gridTicks"
        :monster-lane-info="monsterLaneInfo"
        :ruler-ghost="rulerGhost"
        :snap-guides="snapGuides"
        :damage-layout-by-actor="damageLayoutByActor"
        :px-at="pxAt"
        :span-px="spanPx"
        :preview-time-ms="previewTimeMs"
        :preview-action-range="previewActionRange"
        :preview-interval-range="previewIntervalRange"
        :preview-buff-range="previewBuffRange"
        :visible-sub-tracks="visibleSubTracks"
        :lane-dynamic-style="laneDynamicStyle"
        :global-buff-lane-style="globalBuffLaneStyle"
        @focus-layer="(layer, actorId) => emit('focus-layer', layer, actorId)"
        @select-actor="emit('select-actor', $event)"
        @toggle-collapse="emit('toggle-collapse', $event)"
        @toggle-lock="emit('toggle-lock', $event)"
        @open-monster-editor="emit('open-monster-editor')"
        @ruler-pointerdown="handleRulerPointerDown"
        @ruler-move="handleRulerMove"
        @ruler-leave="clearRulerGhost"
        @ruler-context="handleRulerContext"
        @time-range-resizestart="startTimeRangeResize"
        @inspect-time-range="emit('inspect-time-range')"
        @lane-pointerdown="handleLanePointerDown"
        @lane-context="(ev, actorId, layer, lane) => handleLaneContext(ev, actorId, layer, lane)"
        @select-record="handleRecordClick"
        @select-buff="handleBuffClick"
        @select-state="handleStateClick"
        @record-dragstart="startRecordDrag"
        @action-resizestart="startActionResize"
        @buff-dragstart="startBuffDrag"
        @buff-resizestart="startBuffResize"
        @state-dragstart="startStateDrag"
        @interval-resizestart="startIntervalResize"
        @context-record="(ev, id) => emit('context-record', ev, id)"
        @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
        @context-state="(ev, item) => emit('context-state', ev, item)"
      />

      <TimelineCanvasVerticalTracks
        v-else
        :project="project"
        :projection="projection"
        :active-actor-id="activeActorId"
        :focus-layer="focusLayer"
        :focus-global-buffs="focusGlobalBuffs"
        :visible-layers="visibleLayers"
        :locked-layers="lockedLayers"
        :collapsed-actors="collapsedActors"
        :selected-ids="selectedIds"
        :selected-set="selectedSet"
        :selected-buff-bar-id="selectedBuffBarId"
        :selected-state-item-id="selectedStateItemId"
        :markers="markers"
        :time-range="effectiveTimeRange"
        :scale="scale"
        :time-unit="timeUnit"
        :fps="fps"
        :display-duration-ms="displayDurationMs"
        :track-length-px="trackLengthPx"
        :cursor-px="cursorPx"
        :ticks="ticks"
        :grid-ticks="gridTicks"
        :monster-lane-info="monsterLaneInfo"
        :ruler-ghost="rulerGhost"
        :snap-guides="snapGuides"
        :damage-layout-by-actor="damageLayoutByActor"
        :visible-sub-tracks="visibleSubTracks"
        :vertical-lane-width="verticalLaneWidth"
        :global-buff-vertical-width="globalBuffVerticalWidth"
        :px-at="pxAt"
        :span-px="spanPx"
        :preview-time-ms="previewTimeMs"
        :preview-action-range="previewActionRange"
        :preview-interval-range="previewIntervalRange"
        :preview-buff-range="previewBuffRange"
        @focus-layer="(layer, actorId) => emit('focus-layer', layer, actorId)"
        @select-actor="emit('select-actor', $event)"
        @toggle-collapse="emit('toggle-collapse', $event)"
        @toggle-lock="emit('toggle-lock', $event)"
        @open-monster-editor="emit('open-monster-editor')"
        @ruler-pointerdown="handleRulerPointerDown"
        @ruler-move="handleRulerMove"
        @ruler-leave="clearRulerGhost"
        @ruler-context="handleRulerContext"
        @time-range-resizestart="startTimeRangeResize"
        @inspect-time-range="emit('inspect-time-range')"
        @lane-pointerdown="handleLanePointerDown"
        @lane-context="(ev, actorId, layer, lane) => handleLaneContext(ev, actorId, layer, lane)"
        @select-record="handleRecordClick"
        @select-buff="handleBuffClick"
        @select-state="handleStateClick"
        @record-dragstart="startRecordDrag"
        @action-resizestart="startActionResize"
        @buff-dragstart="startBuffDrag"
        @buff-resizestart="startBuffResize"
        @state-dragstart="startStateDrag"
        @interval-resizestart="startIntervalResize"
        @context-record="(ev, id) => emit('context-record', ev, id)"
        @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
        @context-state="(ev, item) => emit('context-state', ev, item)"
      />

      <div
        v-if="marquee"
        class="marquee-box"
        :style="{ left: `${marquee.x}px`, top: `${marquee.y}px`, width: `${marquee.w}px`, height: `${marquee.h}px` }"
      ></div>
    </div>

    <div
      v-if="dragHud"
      class="drag-hud"
      :class="{ snapped: dragHud.snapped, bypassed: dragHud.bypassed }"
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
  user-select: none;
  -webkit-user-select: none;
}

.canvas-shell {
  --head-l1-w: 40px;
  --head-l2-w: 68px;
  --head-w: 108px;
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
  height: clamp(460px, calc(100dvh - 205px), 940px);
  position: relative;
  font-variant-numeric: tabular-nums;
  background: var(--surface-subtle);
  outline: none;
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

.drag-hud.bypassed {
  background: var(--element-geo-deep);
}

@media (max-width: 700px) {
  .canvas-shell {
    --head-l1-w: 36px;
    --head-l2-w: 58px;
    --head-w: 94px;
  }
}
</style>
