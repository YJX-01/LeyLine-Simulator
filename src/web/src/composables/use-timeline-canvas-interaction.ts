import { computed, onBeforeUnmount, ref, type Ref } from 'vue';
import type { Project } from '@leyline/schema';
import {
  clampTimeMs,
  collectDragGroupIds,
  collectTimelineSnapTargets,
  formatTimelineTime,
  pxToTime,
  selectIdsInBox,
  snapRangeDeltaMs,
  snapTimeMs,
  TIMELINE_MAX_MS,
  timeToPx,
  TRACK_LEAD_PX,
  type EditableLayerId,
  type FocusLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type SnapGuide,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineProjection,
  type TimeUnit,
} from '../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../stores/axis-editor';
import {
  attachAltKeyListener,
  clampHudPos,
  clearNativeTextSelection,
  collectSelectableBoxes,
  computeSelectionDragSpan,
  findDropActorAtPoint,
  formatGhostTime,
  formatSnapDelta,
  formatSnapNote,
  lookupItemRange,
  runEdgeResizeSession,
  runPlayheadScrubSession,
} from './timeline-canvas-snap-helpers';

export interface RulerGhostState {
  posPx: number;
  label: string;
  snapped?: boolean;
}

export interface MarqueeState {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DragHudState {
  text: string;
  x: number;
  y: number;
  snapped: boolean;
  bypassed: boolean;
}

export interface TimelineCanvasInteractionSource {
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  markers: readonly TimelineMarker[];
  timeRange?: TimelineTimeRange | null;
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
}

export interface TimelineCanvasInteractionCallbacks {
  seek: (ms: number) => void;
  selectRecord: (id: string, actorId: string, additive: boolean, range: boolean) => void;
  selectBuff: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  selectState: (item: ProjectedStateItem) => void;
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  moveRecord: (id: string, nextMs: number) => void;
  moveStateOverride: (item: ProjectedStateItem, nextStartMs: number) => void;
  moveBuffToActor?: (buffId: string, nextStartMs: number, recipientId: string) => void;
  shiftSelection: (deltaMs: number) => void;
  resizeAction: (actionId: string, nextStartMs: number, nextDurationMs: number) => void;
  resizeInterval: (item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number) => void;
  resizeBuff: (buffId: string, edge: 'start' | 'end', nextMs: number) => void;
  setTimeRange?: (range: TimelineTimeRange | null) => void;
  contextLane: (event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) => void;
  contextRuler: (event: MouseEvent, timeMs: number) => void;
  getGridTicksMs?: () => readonly number[];
}

export function useTimelineCanvasInteraction(
  source: TimelineCanvasInteractionSource,
  scrollRef: Ref<HTMLElement | undefined>,
  callbacks: TimelineCanvasInteractionCallbacks,
) {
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

  let activeTimeRangeCleanup: (() => void) | null = null;
  onBeforeUnmount(() => {
    activeTimeRangeCleanup?.();
    activeTimeRangeCleanup = null;
  });

  let suppressNextClickId: string | null = null;
  let suppressClickTimer = 0;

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
    suppressNextClickId = null;
    if (suppressClickTimer) {
      window.clearTimeout(suppressClickTimer);
      suppressClickTimer = 0;
    }
    return true;
  }

  const selectedSet = computed(() => {
    const merged = new Set(source.selectedIds);
    for (const id of marqueePreviewIds.value) merged.add(id);
    return merged;
  });

  const formatTime = (ms: number) => formatTimelineTime(ms, source.timeUnit, source.fps);
  const formatDelta = (deltaMs: number) => formatSnapDelta(deltaMs, source.timeUnit, source.fps);
  const gridTicksMs = () => callbacks.getGridTicksMs?.() ?? [];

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

  function previewIntervalRange(intervalId: string | undefined, baseStartMs: number, baseEndMs: number): { startMs: number; endMs: number } {
    const preview = intervalResizePreview.value;
    if (!intervalId || !preview || preview.id !== intervalId) return { startMs: baseStartMs, endMs: baseEndMs };
    return { startMs: preview.startMs, endMs: preview.endMs };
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
    callbacks.selectRecord(id, actorId, additive, range);
  }

  function handleBuffClick(bar: ProjectedBuffBar, additive: boolean, range: boolean) {
    if (bar.recordId && consumeSuppressedClick(bar.recordId)) return;
    callbacks.selectBuff(bar, additive, range);
  }

  function handleStateClick(item: ProjectedStateItem) {
    if (consumeSuppressedClick(item.overrideId ?? item.id)) return;
    callbacks.selectState(item);
  }

  function handleRulerMove(event: MouseEvent, targetOverride?: HTMLElement) {
    if (dragHud.value !== null || timeRangePreview.value !== null) {
      rulerGhost.value = null;
      return;
    }
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    const rect = target.getBoundingClientRect();
    const rawOffset = source.orientation === 'horizontal' ? event.clientX - rect.left : event.clientY - rect.top;
    const rawMs = pxToTime(rawOffset, source.scale, TRACK_LEAD_PX);
    const snapped = snapTimeMs(rawMs, {
      bypass: event.altKey,
      unit: source.timeUnit,
      fps: source.fps,
      scalePxPerSec: source.scale,
      targets: buildSnapTargets({ includePlayhead: false }),
      gridTicksMs: gridTicksMs(),
    });
    const isSemanticSnap = snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid';
    const note = formatSnapNote(snapped.snappedTo, snapped.label, event.altKey);
    const primary = formatTime(snapped.timeMs);
    rulerGhost.value = {
      posPx: isSemanticSnap || snapped.snappedTo === 'grid'
        ? timeToPx(snapped.timeMs, source.scale, TRACK_LEAD_PX)
        : Math.max(TRACK_LEAD_PX, Math.round(rawOffset)),
      label: note ? `${primary} ${note}` : formatGhostTime(snapped.timeMs, source.timeUnit, source.fps),
      snapped: isSemanticSnap,
    };
  }

  function clearRulerGhost() {
    rulerGhost.value = null;
  }

  function handleRulerPointerDown(event: PointerEvent, targetOverride?: HTMLElement) {
    if (event.button !== 0) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    if (event.shiftKey && callbacks.setTimeRange) {
      event.preventDefault();
      clearNativeTextSelection();
      scrollRef.value?.focus({ preventScroll: true });
      rulerGhost.value = null;
      try { target.setPointerCapture(event.pointerId); } catch { /* Synthetic PointerEvent in tests may lack an active pointerId. */ }
      const snapTargets = buildSnapTargets({ includePlayhead: true });
      let lastSnapMs: number | null = null;
      const snapAt = (clientX: number, clientY: number, bypass: boolean) => {
        const raw = msFromClient(target, clientX, clientY);
        const snapped = snapTimeMs(raw, {
          bypass,
          unit: source.timeUnit,
          fps: source.fps,
          scalePxPerSec: source.scale,
          targets: snapTargets,
          gridTicksMs: gridTicksMs(),
          previousSnapMs: bypass ? null : lastSnapMs,
        });
        lastSnapMs = bypass || snapped.snappedTo === 'exact' ? null : snapped.timeMs;
        return snapped;
      };
      const anchor = snapAt(event.clientX, event.clientY, event.altKey);
      const anchorMs = anchor.timeMs;
      let curMs = anchorMs;
      let dragged = false;
      let lastX = event.clientX;
      let lastY = event.clientY;
      const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;

      const apply = (clientX: number, clientY: number, bypass: boolean) => {
        lastX = clientX;
        lastY = clientY;
        const snapped = snapAt(clientX, clientY, bypass);
        curMs = snapped.timeMs;
        const s = Math.min(anchorMs, curMs);
        const e = Math.max(anchorMs, curMs);
        timeRangePreview.value = { id: 'time-range', startMs: s, endMs: e };
        snapGuides.value = snapped.guides;
        const note = formatSnapNote(snapped.snappedTo, snapped.label, bypass);
        const pos = clampHudPos(clientX, clientY, 276);
        dragHud.value = {
          text: `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
          x: pos.x,
          y: pos.y,
          snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
          bypassed: bypass,
        };
      };

      const move = (ev: PointerEvent) => {
        const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
        if (!dragged && Math.abs(curAxis - startAxis) < 4) return;
        dragged = true;
        ev.preventDefault();
        clearNativeTextSelection();
        apply(ev.clientX, ev.clientY, ev.altKey);
      };

      const detachAlt = attachAltKeyListener(altKey => { if (dragged) apply(lastX, lastY, altKey); });
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', cancel);
        detachAlt();
        try { if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId); } catch { /* Ignore release errors. */ }
        if (activeTimeRangeCleanup === cleanup) activeTimeRangeCleanup = null;
        dragHud.value = null;
        snapGuides.value = [];
        rulerGhost.value = null;
        timeRangePreview.value = null;
      };
      const end = () => {
        const didDrag = dragged;
        const s = Math.min(anchorMs, curMs);
        const e = Math.max(anchorMs, curMs);
        cleanup();
        if (didDrag && e - s >= 10) {
          callbacks.setTimeRange?.({ startMs: s, endMs: e });
        }
      };
      const cancel = () => { cleanup(); };
      activeTimeRangeCleanup?.();
      activeTimeRangeCleanup = cleanup;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end, { once: true });
      window.addEventListener('pointercancel', cancel, { once: true });
      return;
    }

    runPlayheadScrubSession({
      event,
      container: target,
      captureTarget: target,
      orientation: source.orientation,
      scale: source.scale,
      timeUnit: source.timeUnit,
      fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: false }),
      gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value,
      dragHudRef: dragHud,
      snapGuidesRef: snapGuides,
      rulerGhostRef: rulerGhost,
      immediate: true,
      onSeek: callbacks.seek,
    });
  }

  function startTimeRangeResize(event: PointerEvent, edge: 'start' | 'end') {
    if (event.button !== 0 || !callbacks.setTimeRange) return;
    const current = source.timeRange;
    if (!current || current.endMs <= current.startMs) return;
    rulerGhost.value = null;
    activeTimeRangeCleanup?.();
    let sessionCleanup: (() => void) | null = null;
    const wrappedCleanup = () => {
      const fn = sessionCleanup;
      sessionCleanup = null;
      if (activeTimeRangeCleanup === wrappedCleanup) activeTimeRangeCleanup = null;
      fn?.();
    };
    activeTimeRangeCleanup = wrappedCleanup;
    sessionCleanup = runEdgeResizeSession({
      event,
      id: 'time-range',
      actorId: '',
      initialStartMs: current.startMs,
      initialEndMs: current.endMs,
      minSpanMs: 10,
      edge,
      orientation: source.orientation,
      scale: source.scale,
      timeUnit: source.timeUnit,
      fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true }),
      gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value,
      previewRef: timeRangePreview,
      dragHudRef: dragHud,
      snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.setTimeRange?.({ startMs: nextStart, endMs: nextEnd }),
      onCleanup: () => {
        sessionCleanup = null;
        if (activeTimeRangeCleanup === wrappedCleanup) activeTimeRangeCleanup = null;
      },
    });
  }

  function handleRulerContext(event: MouseEvent, targetOverride?: HTMLElement) {
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    callbacks.contextRuler(event, msFromClient(target, event.clientX, event.clientY));
  }

  function handleLaneContext(event: MouseEvent, actorId: string, layer: TimelineLayerId, targetOverride?: HTMLElement) {
    if ((event.target as HTMLElement).closest('[data-record-id], [data-buff-id], [data-state-id]')) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    callbacks.contextLane(event, actorId, layer, msFromClient(target, event.clientX, event.clientY));
  }

  function handleLanePointerDown(event: PointerEvent, laneOverride?: HTMLElement) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('[data-record-id], [data-buff-id], [data-state-id]')) return;
    event.preventDefault();
    clearNativeTextSelection();
    const lane = laneOverride ?? (event.currentTarget as HTMLElement);
    const scroller = scrollRef.value;
    if (!scroller) return;
    scroller.focus({ preventScroll: true });

    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const laneRect = lane.getBoundingClientRect();
    const pointerPosPx = source.orientation === 'horizontal' ? event.clientX - laneRect.left : event.clientY - laneRect.top;
    const cursorPosPx = timeToPx(source.cursorMs, source.scale, TRACK_LEAD_PX);

    // Grabbing directly on/near the playhead line in empty lane space drags the playhead with full magnetic snap.
    if (!additive && Math.abs(pointerPosPx - cursorPosPx) <= 7) {
      runPlayheadScrubSession({
        event,
        container: lane,
        orientation: source.orientation,
        scale: source.scale,
        timeUnit: source.timeUnit,
        fps: source.fps,
        targets: buildSnapTargets({ includePlayhead: false }),
        gridTicksMs: gridTicksMs(),
        scrollEl: scroller,
        dragHudRef: dragHud,
        snapGuidesRef: snapGuides,
        immediate: false,
        onSeek: callbacks.seek,
        onEndWithoutDrag: () => callbacks.clearSelection(),
      });
      return;
    }

    const initialSelection = additive ? [...source.selectedIds] : [];
    const startX = event.clientX;
    const startY = event.clientY;
    const scrollRect = scroller.getBoundingClientRect();
    let dragged = false;

    const move = (ev: PointerEvent) => {
      if (!dragged && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      dragged = true;
      ev.preventDefault();
      clearNativeTextSelection();
      const x1 = startX - scrollRect.left + scroller.scrollLeft;
      const y1 = startY - scrollRect.top + scroller.scrollTop;
      const x2 = ev.clientX - scrollRect.left + scroller.scrollLeft;
      const y2 = ev.clientY - scrollRect.top + scroller.scrollTop;
      marquee.value = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
      const box = { left: Math.min(startX, ev.clientX), right: Math.max(startX, ev.clientX), top: Math.min(startY, ev.clientY), bottom: Math.max(startY, ev.clientY) };
      marqueePreviewIds.value = new Set(selectIdsInBox(collectSelectableBoxes(scroller), box));
    };

    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      if (!dragged) {
        marqueePreviewIds.value = new Set();
        const raw = msFromClient(lane, ev.clientX, ev.clientY);
        const snapped = snapTimeMs(raw, {
          bypass: ev.altKey,
          unit: source.timeUnit,
          fps: source.fps,
          scalePxPerSec: source.scale,
          targets: buildSnapTargets({ includePlayhead: false }),
          gridTicksMs: gridTicksMs(),
        });
        callbacks.seek(snapped.timeMs);
        if (!additive) callbacks.clearSelection();
        return;
      }
      const box = { left: Math.min(startX, ev.clientX), right: Math.max(startX, ev.clientX), top: Math.min(startY, ev.clientY), bottom: Math.max(startY, ev.clientY) };
      const hit = selectIdsInBox(collectSelectableBoxes(scroller), box);
      const merged = additive ? [...new Set([...initialSelection, ...hit])] : hit;
      marquee.value = null;
      marqueePreviewIds.value = new Set();
      if (merged.length) callbacks.selectMany(merged);
      else if (!additive) callbacks.clearSelection();
    };

    const cancel = () => {
      marquee.value = null;
      marqueePreviewIds.value = new Set();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function startRecordDrag(
    event: PointerEvent,
    id: string,
    actorId: string,
    startTimeMs: number,
    layer: EditableLayerId,
  ) {
    if (event.button !== 0 || source.lockedLayers[layer]) return;
    if ((event.target as HTMLElement | null)?.closest('.resize-handle')) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const isSelected = source.selectedIds.includes(id);
    if (!isSelected && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      callbacks.selectRecord(id, actorId, false, false);
    }
    const multiDrag = isSelected && source.selectedIds.length > 1;
    const seedIds = multiDrag ? [...source.selectedIds] : [id];
    const { excludeIds, previewIds } = collectDragGroupIds(source.project, seedIds, source.lockedLayers);
    const activePreviewIds = previewIds.size ? previewIds : new Set(seedIds);
    const itemRange = lookupItemRange(source.project, source.projection, id, startTimeMs);
    const dragSpan = multiDrag
      ? computeSelectionDragSpan(source.project, source.projection, seedIds, itemRange.startMs, itemRange.endMs)
      : itemRange;

    const targets = buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = gridTicksMs();
    const target = (event.currentTarget as HTMLElement | null) ?? (event.target as HTMLElement);
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    target.setPointerCapture(event.pointerId);
    let deltaMs = 0;
    let moved = false;
    let lastSnapMs: number | null = null;
    let lastClientX = event.clientX;
    let lastClientY = event.clientY;

    const applyAt = (clientX: number, clientY: number, altKey: boolean) => {
      lastClientX = clientX;
      lastClientY = clientY;
      const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
      const snapped = snapRangeDeltaMs({
        baseStartMs: dragSpan.startMs,
        baseEndMs: dragSpan.endMs,
        rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
        bypass: altKey,
        unit: source.timeUnit,
        fps: source.fps,
        scalePxPerSec: source.scale,
        targets,
        gridTicksMs: ticks,
        activeActorId: actorId,
        previousSnapMs: altKey ? null : lastSnapMs,
      });
      deltaMs = snapped.deltaMs;
      lastSnapMs = altKey || snapped.snappedTo === 'exact' ? null : snapped.guideMs;

      dragPreview.value = { ids: activePreviewIds, deltaMs };
      snapGuides.value = snapped.guides;
      const note = formatSnapNote(snapped.snappedTo, snapped.label, altKey);
      const timeReadout = dragSpan.endMs > dragSpan.startMs && !multiDrag
        ? `${formatTime(snapped.startMs)} – ${formatTime(snapped.endMs)}`
        : formatTime(clampTimeMs(startTimeMs + deltaMs));
      const hudPos = clampHudPos(clientX, clientY, 260);
      dragHud.value = {
        text: `${timeReadout} Δ${formatDelta(deltaMs)}${note ? ` ${note}` : ''}`,
        x: hudPos.x,
        y: hudPos.y,
        snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
        bypassed: altKey,
      };
    };

    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      if (!moved && Math.abs(curAxis - startAxis) < 4) return;
      moved = true;
      ev.preventDefault();
      clearNativeTextSelection();
      applyAt(ev.clientX, ev.clientY, ev.altKey);
    };

    const detachAlt = attachAltKeyListener(altKey => { if (moved) applyAt(lastClientX, lastClientY, altKey); });

    const cleanup = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', cancel);
      detachAlt();
      dragHud.value = null;
      snapGuides.value = [];
      dragPreview.value = null;
    };

    const end = () => {
      const finalDelta = deltaMs;
      const didMove = moved;
      cleanup();
      if (didMove) {
        armSuppressClick(id);
        if (finalDelta !== 0) {
          if (multiDrag) callbacks.shiftSelection(finalDelta);
          else callbacks.moveRecord(id, clampTimeMs(startTimeMs + finalDelta));
        }
      }
    };

    const cancel = () => { deltaMs = 0; moved = false; cleanup(); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end, { once: true });
    target.addEventListener('pointercancel', cancel, { once: true });
  }

  function startBuffDrag(event: PointerEvent, bar: ProjectedBuffBar) {
    if (event.button !== 0 || source.lockedLayers.buffs) return;
    if (!bar.isConfirmedRecord || !bar.recordId) return;
    if ((event.target as HTMLElement | null)?.closest('.buff-resize-handle')) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const buffId = bar.recordId;
    const isSelected = source.selectedIds.includes(buffId);
    if (!isSelected && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      callbacks.selectBuff(bar, false, false);
    }
    const multiDrag = isSelected && source.selectedIds.length > 1;
    const seedIds = multiDrag ? [...source.selectedIds] : [buffId];
    const { excludeIds, previewIds } = collectDragGroupIds(source.project, seedIds, source.lockedLayers);
    const activePreviewIds = previewIds.size ? previewIds : new Set(seedIds);
    const dragSpan = multiDrag
      ? computeSelectionDragSpan(source.project, source.projection, seedIds, bar.startMs, bar.endMs)
      : { startMs: bar.startMs, endMs: bar.endMs };

    const targets = buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = gridTicksMs();
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    const startCross = source.orientation === 'horizontal' ? event.clientY : event.clientX;
    const startTimeMs = bar.startMs;
    const durationMs = Math.max(1, bar.endMs - bar.startMs);
    const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
    const canSwitchActor = Boolean(bar.supportsRecipient && !multiDrag && callbacks.moveBuffToActor);
    let deltaMs = 0;
    let targetActorId: string | undefined = bar.laneId !== 'global' ? bar.laneId : undefined;
    let targetActorName = '';
    let moved = false;
    let lastSnapMs: number | null = null;
    let lastClientX = event.clientX;
    let lastClientY = event.clientY;

    const applyAt = (clientX: number, clientY: number, altKey: boolean) => {
      lastClientX = clientX;
      lastClientY = clientY;
      const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
      const hovered = canSwitchActor ? findDropActorAtPoint(clientX, clientY) : undefined;
      if (hovered) {
        targetActorId = hovered.id;
        targetActorName = hovered.name;
      }
      const snapped = snapRangeDeltaMs({
        baseStartMs: dragSpan.startMs,
        baseEndMs: dragSpan.endMs,
        rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
        bypass: altKey,
        unit: source.timeUnit,
        fps: source.fps,
        scalePxPerSec: source.scale,
        targets,
        gridTicksMs: ticks,
        activeActorId: targetActorId,
        previousSnapMs: altKey ? null : lastSnapMs,
      });
      deltaMs = snapped.deltaMs;
      lastSnapMs = altKey || snapped.snappedTo === 'exact' ? null : snapped.guideMs;

      const nextStart = Math.max(0, Math.min(maxStart, Math.round(startTimeMs + deltaMs)));
      dragPreview.value = { ids: activePreviewIds, deltaMs };
      snapGuides.value = snapped.guides;
      const note = formatSnapNote(snapped.snappedTo, snapped.label, altKey);
      const actorHint = canSwitchActor && targetActorId && targetActorId !== bar.laneId && targetActorName ? ` → ${targetActorName}` : '';
      const hudPos = clampHudPos(clientX, clientY, 276);
      dragHud.value = {
        text: `${formatTime(nextStart)} – ${formatTime(nextStart + durationMs)} Δ${formatDelta(deltaMs)}${note ? ` ${note}` : ''}${actorHint}`,
        x: hudPos.x,
        y: hudPos.y,
        snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
        bypassed: altKey,
      };
    };

    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      const curCross = source.orientation === 'horizontal' ? ev.clientY : ev.clientX;
      if (!moved && Math.abs(curAxis - startAxis) < 4 && (!canSwitchActor || Math.abs(curCross - startCross) < 6)) return;
      moved = true;
      ev.preventDefault();
      clearNativeTextSelection();
      applyAt(ev.clientX, ev.clientY, ev.altKey);
    };

    const detachAlt = attachAltKeyListener(altKey => { if (moved) applyAt(lastClientX, lastClientY, altKey); });

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      detachAlt();
      dragHud.value = null;
      snapGuides.value = [];
      dragPreview.value = null;
    };

    const end = () => {
      const finalDelta = deltaMs;
      const finalStart = Math.max(0, Math.min(maxStart, Math.round(startTimeMs + finalDelta)));
      const finalActorId = targetActorId;
      const didMove = moved;
      cleanup();
      if (didMove) {
        armSuppressClick(buffId);
        if (canSwitchActor && finalActorId && finalActorId !== bar.laneId && callbacks.moveBuffToActor) {
          callbacks.moveBuffToActor(buffId, finalStart, finalActorId);
        } else if (finalDelta !== 0) {
          if (multiDrag) callbacks.shiftSelection(finalDelta);
          else callbacks.moveRecord(buffId, finalStart);
        }
      }
    };

    const cancel = () => { cleanup(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function startActionResize(event: PointerEvent, id: string, actorId: string, initialStartMs: number, initialWindupMs: number, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.action) return;
    runEdgeResizeSession({
      event, id, actorId, initialStartMs, initialEndMs: initialStartMs + Math.max(50, initialWindupMs), minSpanMs: 50, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds: new Set([id]) }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: actionResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeAction(id, nextStart, Math.max(50, nextEnd - nextStart)),
      onMoved: () => armSuppressClick(id),
    });
  }

  function startBuffResize(event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.buffs || !bar.isConfirmedRecord || !bar.recordId) return;
    const buffId = bar.recordId;
    runEdgeResizeSession({
      event, id: buffId, actorId: bar.laneId !== 'global' ? bar.laneId : undefined,
      initialStartMs: bar.startMs, initialEndMs: bar.endMs, minSpanMs: 10, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds: new Set([buffId]) }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: buffResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeBuff(buffId, edge, edge === 'start' ? nextStart : nextEnd),
      onMoved: () => armSuppressClick(buffId),
    });
  }

  function startStateDrag(event: PointerEvent, item: ProjectedStateItem) {
    if (event.button !== 0 || source.lockedLayers.state) return;
    if ((event.target as HTMLElement | null)?.closest('.state-resize-handle')) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const previewKey = item.overrideId ?? item.id;
    callbacks.selectState(item);
    const excludeIds = new Set(item.overrideId ? [item.id, item.overrideId] : [item.id]);
    const targets = buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = gridTicksMs();
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    const baseStart = item.startMs;
    const baseEnd = item.endMs;
    const durationMs = Math.max(10, baseEnd - baseStart);
    const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
    let deltaMs = 0;
    let moved = false;
    let lastSnapMs: number | null = null;
    let lastClientX = event.clientX;
    let lastClientY = event.clientY;

    const applyAt = (clientX: number, clientY: number, altKey: boolean) => {
      lastClientX = clientX;
      lastClientY = clientY;
      const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
      const snapped = snapRangeDeltaMs({
        baseStartMs: baseStart,
        baseEndMs: baseEnd,
        rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
        bypass: altKey,
        unit: source.timeUnit,
        fps: source.fps,
        scalePxPerSec: source.scale,
        targets,
        gridTicksMs: ticks,
        activeActorId: item.actorId,
        previousSnapMs: altKey ? null : lastSnapMs,
      });
      deltaMs = snapped.deltaMs;
      lastSnapMs = altKey || snapped.snappedTo === 'exact' ? null : snapped.guideMs;
      const nextStart = Math.max(0, Math.min(maxStart, Math.round(baseStart + deltaMs)));
      const nextEnd = clampTimeMs(Math.max(nextStart + 10, nextStart + durationMs));
      intervalResizePreview.value = { id: previewKey, startMs: nextStart, endMs: nextEnd };
      snapGuides.value = snapped.guides;
      const note = formatSnapNote(snapped.snappedTo, snapped.label, altKey);
      const hudPos = clampHudPos(clientX, clientY, 260);
      dragHud.value = {
        text: `${formatTime(nextStart)} – ${formatTime(nextEnd)} Δ${formatDelta(deltaMs)}${note ? ` ${note}` : ''}`,
        x: hudPos.x,
        y: hudPos.y,
        snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
        bypassed: altKey,
      };
    };

    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      if (!moved && Math.abs(curAxis - startAxis) < 4) return;
      moved = true;
      ev.preventDefault();
      clearNativeTextSelection();
      applyAt(ev.clientX, ev.clientY, ev.altKey);
    };

    const detachAlt = attachAltKeyListener(altKey => { if (moved) applyAt(lastClientX, lastClientY, altKey); });
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      detachAlt();
      dragHud.value = null;
      snapGuides.value = [];
      intervalResizePreview.value = null;
    };
    const end = () => {
      const finalStart = Math.max(0, Math.min(maxStart, Math.round(baseStart + deltaMs)));
      const didMove = moved;
      cleanup();
      if (didMove) {
        armSuppressClick(previewKey);
        if (finalStart !== baseStart) callbacks.moveStateOverride(item, finalStart);
      }
    };
    const cancel = () => { cleanup(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function startIntervalResize(event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.state) return;
    const previewKey = item.overrideId ?? item.id;
    const excludeIds = new Set(item.overrideId ? [item.id, item.overrideId] : [item.id]);
    runEdgeResizeSession({
      event, id: previewKey, actorId: item.actorId, initialStartMs: item.startMs, initialEndMs: item.endMs, minSpanMs: 10, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: intervalResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeInterval(item, edge, edge === 'start' ? nextStart : nextEnd),
      onMoved: () => armSuppressClick(previewKey),
    });
  }

  return {
    rulerGhost, marquee, dragHud, snapGuides, selectedSet, effectiveTimeRange, previewTimeMs, previewActionRange, previewIntervalRange, previewBuffRange,
    handleRecordClick, handleBuffClick, handleStateClick, handleRulerMove, clearRulerGhost, handleRulerPointerDown, startTimeRangeResize, handleRulerContext,
    handleLaneContext, handleLanePointerDown, startRecordDrag, startActionResize, startBuffDrag, startBuffResize, startStateDrag, startIntervalResize,
  };
}
