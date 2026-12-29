import { computed, onBeforeUnmount, ref, type Ref } from 'vue';
import { collectTimelineSnapTargets, type ProjectedBuffBar, type ProjectedStateItem, type SnapGuide } from '../domain';
import {
  clampTimeMs,
  formatTimelineTime,
  pxToTime,
  TIMELINE_MAX_MS,
  TRACK_LEAD_PX,
  type TimelineLayerId,
} from '../../../entities/project/timeline';
import type { TimelineTimeRange } from '../../../entities/project/timeline';
import { formatSnapDelta } from './canvas-snap';
import { createCanvasDragHandlers } from './canvas-drag';
import { createCanvasMarqueeHandlers } from './canvas-marquee';
import type {
  CanvasInteractionEvent,
  CanvasInteractionOptions,
  CanvasInteractionState,
  DragHudState,
  MarqueeState,
  RulerGhostState,
  TimelineCanvasInteractionSource,
} from './canvas-types';

export type {
  RulerGhostState,
} from './canvas-types';

export function useTimelineCanvasInteraction(
  source: TimelineCanvasInteractionSource,
  scrollRef: Ref<HTMLElement | undefined>,
  options: CanvasInteractionOptions,
) {
  const { onCanvasEvent } = options;
  const rulerGhost = ref<RulerGhostState | null>(null);
  const marquee = ref<MarqueeState | null>(null);
  const marqueePreviewIds = ref<Set<string>>(new Set());
  const dragHud = ref<DragHudState | null>(null);
  const snapGuides = ref<SnapGuide[]>([]);
  const dragPreview = ref<{ ids: Set<string>; deltaMs: number } | null>(null);
  const actionResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);
  const intervalResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);
  const buffResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);
  const timeRangePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);

  const effectiveTimeRange = computed<TimelineTimeRange | null>(() => {
    const preview = timeRangePreview.value;
    if (preview) {
      return preview.endMs > preview.startMs ? { startMs: preview.startMs, endMs: preview.endMs } : null;
    }
    return source.timeRange ?? null;
  });

  const activeSessionCleanups = new Set<() => void>();
  function trackCleanup(cleanup: () => void): () => void {
    activeSessionCleanups.add(cleanup);
    return () => {
      activeSessionCleanups.delete(cleanup);
    };
  }

  let suppressNextClickId: string | null = null;
  let suppressClickTimer = 0;

  function clearSuppressClickTimer() {
    if (suppressClickTimer) {
      window.clearTimeout(suppressClickTimer);
      suppressClickTimer = 0;
    }
    suppressNextClickId = null;
  }

  function armSuppressClick(id: string) {
    suppressNextClickId = id;
    if (suppressClickTimer) window.clearTimeout(suppressClickTimer);
    suppressClickTimer = window.setTimeout(() => {
      suppressNextClickId = null;
      suppressClickTimer = 0;
    }, 140);
  }

  function consumeSuppressedClick(id: string): boolean {
    if (suppressNextClickId !== id) return false;
    clearSuppressClickTimer();
    return true;
  }

  const selectedSet = computed(() => {
    const merged = new Set(source.selectedIds);
    for (const id of marqueePreviewIds.value) merged.add(id);
    return merged;
  });

  const formatTime = (ms: number) => formatTimelineTime(ms, source.timeUnit, source.fps);
  const formatDelta = (deltaMs: number) => formatSnapDelta(deltaMs, source.timeUnit, source.fps);
  const gridTicksMs = () => options.getGridTicksMs?.() ?? [];

  function previewTimeMs(id: string, baseMs: number): number {
    const preview = dragPreview.value;
    if (!preview || !preview.ids.has(id)) return baseMs;
    return clampTimeMs(baseMs + preview.deltaMs);
  }

  function previewActionRange(actionId: string, baseStartMs: number, baseWindupMs: number): { startMs: number; windupMs: number } {
    const resize = actionResizePreview.value;
    if (resize && resize.id === actionId) {
      return { startMs: resize.startMs, windupMs: Math.max(50, resize.endMs - resize.startMs) };
    }
    return { startMs: previewTimeMs(actionId, baseStartMs), windupMs: baseWindupMs };
  }

  function previewIntervalRange(
    intervalId: string | undefined,
    baseStartMs: number,
    baseEndMs: number,
    openEnded?: boolean,
  ): { startMs: number; endMs: number } {
    if (!intervalId) return { startMs: baseStartMs, endMs: baseEndMs };
    const resize = intervalResizePreview.value;
    if (resize && resize.id === intervalId) {
      return { startMs: resize.startMs, endMs: resize.endMs };
    }
    const drag = dragPreview.value;
    if (drag && drag.ids.has(intervalId)) {
      if (openEnded) {
        const nextStart = clampTimeMs(baseStartMs + drag.deltaMs);
        return { startMs: nextStart, endMs: Math.max(nextStart + 10, baseEndMs) };
      }
      const durationMs = Math.max(1, baseEndMs - baseStartMs);
      const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
      const nextStart = Math.max(0, Math.min(maxStart, Math.round(baseStartMs + drag.deltaMs)));
      return { startMs: nextStart, endMs: clampTimeMs(Math.max(nextStart + 1, nextStart + durationMs)) };
    }
    return { startMs: baseStartMs, endMs: baseEndMs };
  }

  function previewBuffRange(recordId: string | undefined, baseStartMs: number, baseEndMs: number): { startMs: number; endMs: number } {
    if (!recordId) return { startMs: baseStartMs, endMs: baseEndMs };
    const resize = buffResizePreview.value;
    if (resize && resize.id === recordId) {
      return { startMs: resize.startMs, endMs: resize.endMs };
    }
    const drag = dragPreview.value;
    if (drag && drag.ids.has(recordId)) {
      const durationMs = Math.max(1, baseEndMs - baseStartMs);
      const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
      const nextStart = Math.max(0, Math.min(maxStart, Math.round(baseStartMs + drag.deltaMs)));
      return { startMs: nextStart, endMs: clampTimeMs(Math.max(nextStart + 1, nextStart + durationMs)) };
    }
    return { startMs: baseStartMs, endMs: baseEndMs };
  }

  function msFromClient(container: HTMLElement, clientX: number, clientY: number): number {
    const rect = container.getBoundingClientRect();
    const offset = source.orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top;
    return pxToTime(offset, source.scale, TRACK_LEAD_PX);
  }

  function buildSnapTargets(options: { includePlayhead: boolean; excludeIds?: ReadonlySet<string> }) {
    return collectTimelineSnapTargets({
      projection: source.projection,
      visibleLayers: source.visibleLayers,
      collapsedActors: source.collapsedActors,
      focusLayer: source.focusLayer,
      cursorMs: options.includePlayhead ? source.cursorMs : undefined,
      markers: source.markers,
      excludeIds: options.excludeIds,
    });
  }

  function handleRecordClick(id: string, actorId: string, additive: boolean, range: boolean) {
    if (consumeSuppressedClick(id)) return;
    onCanvasEvent({ type: 'select-record', id, actorId, additive, range });
  }

  function handleBuffClick(bar: ProjectedBuffBar, additive: boolean, range: boolean) {
    if (bar.recordId && consumeSuppressedClick(bar.recordId)) return;
    onCanvasEvent({ type: 'select-buff', bar, additive, range });
  }

  function handleStateClick(item: ProjectedStateItem, additive: boolean, range: boolean) {
    if (consumeSuppressedClick(item.overrideId)) return;
    onCanvasEvent({ type: 'select-state', item, additive, range });
  }

  function handleRulerContext(event: MouseEvent, targetOverride?: HTMLElement) {
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    onCanvasEvent({ type: 'context-ruler', event, timeMs: msFromClient(target, event.clientX, event.clientY) });
  }

  function handleLaneContext(event: MouseEvent, actorId: string, layer: TimelineLayerId, targetOverride?: HTMLElement) {
    if ((event.target as HTMLElement).closest('[data-record-id], [data-buff-id], [data-state-id]')) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    onCanvasEvent({ type: 'context-lane', event, actorId, layer, timeMs: msFromClient(target, event.clientX, event.clientY) });
  }

  const state: CanvasInteractionState = {
    previews: {
      dragHud,
      snapGuides,
      drag: dragPreview,
      actionResize: actionResizePreview,
      intervalResize: intervalResizePreview,
      buffResize: buffResizePreview,
      timeRange: timeRangePreview,
    },
    overlay: {
      rulerGhost,
      marquee,
      marqueePreviewIds,
    },
    formatters: {
      formatTime,
      formatDelta,
      msFromClient,
      gridTicksMs,
      buildSnapTargets,
    },
    armSuppressClick,
    trackCleanup,
  };

  const marqueeHandlers = createCanvasMarqueeHandlers({ source, scrollRef, options, state });
  const dragHandlers = createCanvasDragHandlers({ source, scrollRef, options, state });

  onBeforeUnmount(() => {
    marqueeHandlers.disposeTimeRangeSession();
    for (const cleanup of [...activeSessionCleanups]) cleanup();
    activeSessionCleanups.clear();
    clearSuppressClickTimer();
  });

  return {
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
    handleRulerMove: marqueeHandlers.handleRulerMove,
    clearRulerGhost: marqueeHandlers.clearRulerGhost,
    handleRulerPointerDown: marqueeHandlers.handleRulerPointerDown,
    startTimeRangeResize: marqueeHandlers.startTimeRangeResize,
    handleRulerContext,
    handleLaneContext,
    handleLanePointerDown: marqueeHandlers.handleLanePointerDown,
    startRecordDrag: dragHandlers.startRecordDrag,
    startActionResize: dragHandlers.startActionResize,
    startBuffDrag: dragHandlers.startBuffDrag,
    startBuffResize: dragHandlers.startBuffResize,
    startStateDrag: dragHandlers.startStateDrag,
    startIntervalResize: dragHandlers.startIntervalResize,
  };
}
