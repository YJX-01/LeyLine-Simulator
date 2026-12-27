<script setup lang="ts">
import { ref } from 'vue';
import type { Project } from '@leyline/schema';
import type { ProjectedBuffBar, ProjectedStateItem, TimelineProjection } from '../domain';
import type {
  EditableLayerId,
  FocusLayerId,
  TimelineLayerId,
  TimelineOrientation,
  TimeUnit,
} from '../../../entities/project/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../entities/project/timeline';
import { provideTimelineCanvasContext } from '../composables/use-timeline-canvas-context';
import { useTimelineCanvasInteraction } from '../composables/use-timeline-canvas-interaction';
import { useTimelineCanvasViewport } from '../composables/use-timeline-canvas-viewport';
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

const interaction = useTimelineCanvasInteraction(props, scrollRef, {
  canMoveBuffToActor: true,
  canSetTimeRange: true,
  getGridTicksMs: () => viewport.gridTicks.value.map(tick => tick.timeMs),
  onCanvasEvent: ev => {
    switch (ev.type) {
      case 'seek':
        emit('seek', ev.ms);
        break;
      case 'select-record':
        emit('select-record', ev.id, ev.actorId, ev.additive, ev.range);
        break;
      case 'select-buff':
        emit('select-buff', ev.bar, ev.additive, ev.range);
        break;
      case 'select-state':
        emit('select-state', ev.item);
        break;
      case 'select-many':
        emit('select-many', ev.ids);
        break;
      case 'clear-selection':
        emit('clear-selection');
        break;
      case 'move-record':
        emit('move-record', ev.id, ev.nextMs);
        break;
      case 'move-state-override':
        emit('move-state-override', ev.item, ev.nextStartMs);
        break;
      case 'move-buff-to-actor':
        emit('move-buff-to-actor', ev.buffId, ev.nextStartMs, ev.recipientId);
        break;
      case 'shift-selection':
        emit('shift-selection', ev.deltaMs);
        break;
      case 'resize-action':
        emit('resize-action', ev.actionId, ev.nextStartMs, ev.nextDurationMs);
        break;
      case 'resize-interval':
        emit('resize-interval', ev.item, ev.edge, ev.nextMs);
        break;
      case 'resize-buff':
        emit('resize-buff', ev.buffId, ev.edge, ev.nextMs);
        break;
      case 'set-time-range':
        emit('set-time-range', ev.range);
        break;
      case 'context-lane':
        emit('context-lane', ev.event, ev.actorId, ev.layer, ev.timeMs);
        break;
      case 'context-ruler':
        emit('context-ruler', ev.event, ev.timeMs);
        break;
    }
  },
});

const viewport = useTimelineCanvasViewport(
  props,
  scrollRef,
  interaction.previewTimeMs,
  nextScale => emit('zoom-scale', nextScale),
);

provideTimelineCanvasContext({
  props,
  interaction,
  viewport,
  host: {
    focusLayer: (layer, actorId) => emit('focus-layer', layer, actorId),
    selectActor: actorId => emit('select-actor', actorId),
    toggleCollapse: actorId => emit('toggle-collapse', actorId),
    toggleLock: layer => emit('toggle-lock', layer),
    openMonsterEditor: () => emit('open-monster-editor'),
    inspectTimeRange: () => emit('inspect-time-range'),
    contextRecord: (ev, id) => emit('context-record', ev, id),
    contextBuff: (ev, bar) => emit('context-buff', ev, bar),
    contextState: (ev, item) => emit('context-state', ev, item),
  },
});

const { marquee, dragHud, clearRulerGhost } = interaction;

defineExpose({
  computeFitScale: viewport.computeFitScale,
  ensureCursorVisible: viewport.ensureCursorVisible,
});
</script>

<template>
  <div class="canvas-shell" :class="`mode-${orientation}`">
    <div
      ref="scrollRef"
      class="canvas-scroll"
      data-testid="timeline-canvas-scroll"
      role="region"
      aria-label="时间轴轨道"
      tabindex="0"
      @wheel="viewport.handleWheel"
      @mouseleave="clearRulerGhost"
      @dragstart.prevent
    >
      <TimelineCanvasHorizontalTracks v-if="orientation === 'horizontal'" />
      <TimelineCanvasVerticalTracks v-else />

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
