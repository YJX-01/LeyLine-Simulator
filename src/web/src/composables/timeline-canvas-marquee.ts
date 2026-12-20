import type { Ref } from 'vue';
import {
  pxToTime,
  selectIdsInBox,
  snapTimeMs,
  timeToPx,
  TRACK_LEAD_PX,
  type SnapGuide,
  type SnapTarget,
} from '../domain/timeline';
import type {
  DragHudState,
  MarqueeState,
  RulerGhostState,
  TimelineCanvasInteractionCallbacks,
  TimelineCanvasInteractionSource,
} from './timeline-canvas-types';
import {
  attachAltKeyListener,
  clampHudPos,
  clearNativeTextSelection,
  collectSelectableBoxes,
  formatGhostTime,
  formatSnapNote,
  runEdgeResizeSession,
  runPlayheadScrubSession,
} from './timeline-canvas-snap-helpers';

export interface TimelineCanvasMarqueeContext {
  source: TimelineCanvasInteractionSource;
  scrollRef: Ref<HTMLElement | undefined>;
  callbacks: TimelineCanvasInteractionCallbacks;
  rulerGhost: Ref<RulerGhostState | null>;
  marquee: Ref<MarqueeState | null>;
  marqueePreviewIds: Ref<Set<string>>;
  dragHud: Ref<DragHudState | null>;
  snapGuides: Ref<SnapGuide[]>;
  timeRangePreview: Ref<{ id: string; startMs: number; endMs: number } | null>;
  formatTime: (ms: number) => string;
  msFromClient: (container: HTMLElement, clientX: number, clientY: number) => number;
  gridTicksMs: () => readonly number[];
  buildSnapTargets: (options: { includePlayhead: boolean; excludeIds?: ReadonlySet<string> }) => SnapTarget[];
  trackCleanup: (cleanup: () => void) => () => void;
}

export function createCanvasMarqueeHandlers(ctx: TimelineCanvasMarqueeContext) {
  const {
    source,
    scrollRef,
    callbacks,
    rulerGhost,
    marquee,
    marqueePreviewIds,
    dragHud,
    snapGuides,
    timeRangePreview,
    formatTime,
    msFromClient,
    gridTicksMs,
    buildSnapTargets,
    trackCleanup,
  } = ctx;

  let activeTimeRangeCleanup: (() => void) | null = null;

  function disposeTimeRangeSession() {
    activeTimeRangeCleanup?.();
    activeTimeRangeCleanup = null;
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

  function startRulerTimeRangeDrag(event: PointerEvent, target: HTMLElement) {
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
  }

  function handleRulerPointerDown(event: PointerEvent, targetOverride?: HTMLElement) {
    if (event.button !== 0) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    if (event.shiftKey && callbacks.setTimeRange) {
      startRulerTimeRangeDrag(event, target);
      return;
    }

    let untrack: () => void = () => {};
    const cleanup = runPlayheadScrubSession({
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
      onCleanup: () => untrack(),
    });
    untrack = trackCleanup(cleanup);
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
      let untrack: () => void = () => {};
      const cleanup = runPlayheadScrubSession({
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
        onCleanup: () => untrack(),
      });
      untrack = trackCleanup(cleanup);
      return;
    }

    const initialSelection = additive ? [...source.selectedIds] : [];
    const startX = event.clientX;
    const startY = event.clientY;
    const scrollRect = scroller.getBoundingClientRect();
    let dragged = false;
    let untrack: () => void = () => {};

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

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      untrack();
      marquee.value = null;
      marqueePreviewIds.value = new Set();
    };

    const end = (ev: PointerEvent) => {
      if (!dragged) {
        cleanup();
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
      cleanup();
      if (merged.length) callbacks.selectMany(merged);
      else if (!additive) callbacks.clearSelection();
    };

    const cancel = () => { cleanup(); };
    untrack = trackCleanup(cleanup);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  return {
    handleRulerMove,
    clearRulerGhost,
    handleRulerPointerDown,
    startTimeRangeResize,
    handleLanePointerDown,
    disposeTimeRangeSession,
  };
}
