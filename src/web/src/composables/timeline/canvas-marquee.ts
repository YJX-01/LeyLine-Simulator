import type { Ref } from 'vue';
import {
  pxToTime,
  selectIdsInBox,
  snapTimeMs,
  timeToPx,
  TRACK_LEAD_PX,
} from '../../domain/timeline';
import type {
  CanvasInteractionOptions,
  CanvasInteractionState,
  TimelineCanvasInteractionSource,
} from './canvas-types';
import {
  attachAltKeyListener,
  clampHudPos,
  clearNativeTextSelection,
  collectSelectableBoxes,
  formatGhostTime,
  formatSnapNote,
  runEdgeResizeSession,
  runPlayheadScrubSession,
  type CanvasSessionViewport,
} from './canvas-snap';

function buildViewport(
  ctx: {
    source: TimelineCanvasInteractionSource;
    scrollRef: Ref<HTMLElement | undefined>;
    options: CanvasInteractionOptions;
    state: CanvasInteractionState;
  },
  includePlayhead: boolean,
  scrollEl: HTMLElement | undefined,
): CanvasSessionViewport {
  const { source, state } = ctx;
  return {
    orientation: source.orientation,
    scale: source.scale,
    timeUnit: source.timeUnit,
    fps: source.fps,
    targets: state.formatters.buildSnapTargets({ includePlayhead }),
    gridTicksMs: state.formatters.gridTicksMs(),
    scrollEl,
  };
}

function runRulerTimeRangeDrag(
  ctx: Parameters<typeof buildViewport>[0],
  event: PointerEvent,
  target: HTMLElement,
  onClearActive: (cleanup: () => void) => void,
): () => void {
  const { source, scrollRef, options: { onCanvasEvent }, state } = ctx;
  const { dragHud, snapGuides, timeRange: timeRangePreview } = state.previews;
  const { rulerGhost } = state.overlay;
  const { formatTime, msFromClient, gridTicksMs, buildSnapTargets } = state.formatters;

  event.preventDefault();
  clearNativeTextSelection();
  scrollRef.value?.focus({ preventScroll: true });
  rulerGhost.value = null;
  try { target.setPointerCapture(event.pointerId); } catch { /* Synthetic PointerEvent in tests may lack an active pointerId. */ }
  const snapTargets = buildSnapTargets({ includePlayhead: true });
  let lastSnapMs: number | null = null;
  const snapAt = (clientX: number, clientY: number, bypass: boolean) => {
    const snapped = snapTimeMs(msFromClient(target, clientX, clientY), {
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
  const anchorMs = snapAt(event.clientX, event.clientY, event.altKey).timeMs;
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
    onClearActive(cleanup);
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
    if (didDrag && e - s >= 10) onCanvasEvent({ type: 'set-time-range', range: { startMs: s, endMs: e } });
  };
  const cancel = () => { cleanup(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
  return cleanup;
}

function attachLaneMarqueeSession(
  ctx: Parameters<typeof buildViewport>[0],
  event: PointerEvent,
  lane: HTMLElement,
  scroller: HTMLElement,
  additive: boolean,
): void {
  const { source, options: { onCanvasEvent }, state } = ctx;
  const { marquee, marqueePreviewIds } = state.overlay;
  const { msFromClient, gridTicksMs, buildSnapTargets } = state.formatters;
  const initialSelection = additive ? [...source.selectedIds] : [];
  const startX = event.clientX;
  const startY = event.clientY;
  const scrollRect = scroller.getBoundingClientRect();
  let dragged = false;
  let untrack = () => {};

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
      const snapped = snapTimeMs(msFromClient(lane, ev.clientX, ev.clientY), {
        bypass: ev.altKey,
        unit: source.timeUnit,
        fps: source.fps,
        scalePxPerSec: source.scale,
        targets: buildSnapTargets({ includePlayhead: false }),
        gridTicksMs: gridTicksMs(),
      });
      onCanvasEvent({ type: 'seek', ms: snapped.timeMs });
      if (!additive) onCanvasEvent({ type: 'clear-selection' });
      return;
    }
    const box = { left: Math.min(startX, ev.clientX), right: Math.max(startX, ev.clientX), top: Math.min(startY, ev.clientY), bottom: Math.max(startY, ev.clientY) };
    const hit = selectIdsInBox(collectSelectableBoxes(scroller), box);
    const merged = additive ? [...new Set([...initialSelection, ...hit])] : hit;
    cleanup();
    if (merged.length) onCanvasEvent({ type: 'select-many', ids: merged });
    else if (!additive) onCanvasEvent({ type: 'clear-selection' });
  };

  const cancel = () => { cleanup(); };
  untrack = state.trackCleanup(cleanup);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
}

export function createCanvasMarqueeHandlers(ctx: {
  source: TimelineCanvasInteractionSource;
  scrollRef: Ref<HTMLElement | undefined>;
  options: CanvasInteractionOptions;
  state: CanvasInteractionState;
}) {
  const { source, scrollRef, options: { onCanvasEvent, canSetTimeRange }, state } = ctx;
  const { dragHud, snapGuides, timeRange: timeRangePreview } = state.previews;
  const { rulerGhost } = state.overlay;
  const { formatTime, gridTicksMs, buildSnapTargets } = state.formatters;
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
    const snapped = snapTimeMs(pxToTime(rawOffset, source.scale, TRACK_LEAD_PX), {
      bypass: event.altKey,
      unit: source.timeUnit,
      fps: source.fps,
      scalePxPerSec: source.scale,
      targets: buildSnapTargets({ includePlayhead: false }),
      gridTicksMs: gridTicksMs(),
    });
    const isSemanticSnap = snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid';
    const note = formatSnapNote(snapped.snappedTo, snapped.label, event.altKey);
    rulerGhost.value = {
      posPx: isSemanticSnap || snapped.snappedTo === 'grid'
        ? timeToPx(snapped.timeMs, source.scale, TRACK_LEAD_PX)
        : Math.max(TRACK_LEAD_PX, Math.round(rawOffset)),
      label: note ? `${formatTime(snapped.timeMs)} ${note}` : formatGhostTime(snapped.timeMs, source.timeUnit, source.fps),
      snapped: isSemanticSnap,
    };
  }

  function handleRulerPointerDown(event: PointerEvent, targetOverride?: HTMLElement) {
    if (event.button !== 0) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    if (event.shiftKey && canSetTimeRange) {
      activeTimeRangeCleanup?.();
      activeTimeRangeCleanup = runRulerTimeRangeDrag(ctx, event, target, fn => {
        if (activeTimeRangeCleanup === fn) activeTimeRangeCleanup = null;
      });
      return;
    }
    let untrack = () => {};
    untrack = state.trackCleanup(runPlayheadScrubSession({
      target: { event, container: target, captureTarget: target, immediate: true },
      viewport: buildViewport(ctx, false, scrollRef.value),
      refs: { dragHud, snapGuides, rulerGhost },
      handlers: { onSeek: ms => onCanvasEvent({ type: 'seek', ms }), onCleanup: () => untrack() },
    }));
  }

  function startTimeRangeResize(event: PointerEvent, edge: 'start' | 'end') {
    if (event.button !== 0 || !canSetTimeRange) return;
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
      target: { event, id: 'time-range', actorId: '', initialStartMs: current.startMs, initialEndMs: current.endMs, minSpanMs: 10, edge },
      viewport: buildViewport(ctx, true, scrollRef.value),
      refs: { preview: timeRangePreview, dragHud, snapGuides },
      handlers: {
        formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
        onCommit: (nextStart, nextEnd) => onCanvasEvent({ type: 'set-time-range', range: { startMs: nextStart, endMs: nextEnd } }),
        onCleanup: () => {
          sessionCleanup = null;
          if (activeTimeRangeCleanup === wrappedCleanup) activeTimeRangeCleanup = null;
        },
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

    if (!additive && Math.abs(pointerPosPx - cursorPosPx) <= 7) {
      let untrack = () => {};
      untrack = state.trackCleanup(runPlayheadScrubSession({
        target: { event, container: lane, immediate: false },
        viewport: buildViewport(ctx, false, scroller),
        refs: { dragHud, snapGuides },
        handlers: {
          onSeek: ms => onCanvasEvent({ type: 'seek', ms }),
          onEndWithoutDrag: () => onCanvasEvent({ type: 'clear-selection' }),
          onCleanup: () => untrack(),
        },
      }));
      return;
    }
    attachLaneMarqueeSession(ctx, event, lane, scroller, additive);
  }

  return {
    handleRulerMove,
    clearRulerGhost: () => { rulerGhost.value = null; },
    handleRulerPointerDown,
    startTimeRangeResize,
    handleLanePointerDown,
    disposeTimeRangeSession,
  };
}
