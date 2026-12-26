import type { Ref } from 'vue';
import { snapTimeMs } from '../domain';
import { pxToTime, selectIdsInBox, timeToPx, TRACK_LEAD_PX } from '../../../entities/project/timeline';
import type {
  CanvasInteractionOptions,
  CanvasInteractionState,
  TimelineCanvasInteractionSource,
} from './canvas-types';
import {
  clampHudPos,
  collectSelectableBoxes,
  formatGhostTime,
  formatSnapNote,
  runEdgeResizeSession,
  runPlayheadScrubSession,
  type CanvasSessionViewport,
} from './canvas-snap';
import { runPointerSession } from './pointer-session';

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

  rulerGhost.value = null;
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

  let sessionCleanup: () => void = () => {};
  sessionCleanup = runPointerSession(
    event,
    {
      listenTarget: window,
      captureTarget: target,
      focusEl: scrollRef.value,
      orientation: source.orientation,
      activation: 4,
    },
    {
      onFrame: (clientX, clientY, bypass) => {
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
      },
      onReset: () => {
        onClearActive(sessionCleanup);
        dragHud.value = null;
        snapGuides.value = [];
        rulerGhost.value = null;
        timeRangePreview.value = null;
      },
      onFinish: didDrag => {
        const s = Math.min(anchorMs, curMs);
        const e = Math.max(anchorMs, curMs);
        if (didDrag && e - s >= 10) {
          onCanvasEvent({ type: 'set-time-range', range: { startMs: s, endMs: e } });
        }
      },
    },
  );
  return sessionCleanup;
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

  runPointerSession(
    event,
    {
      listenTarget: window,
      focusEl: scroller,
      listenAlt: false,
      activation: (_dAxis, _dCross, ev) => Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 6,
    },
    {
      trackCleanup: state.trackCleanup,
      onFrame: (clientX, clientY) => {
        const x1 = startX - scrollRect.left + scroller.scrollLeft;
        const y1 = startY - scrollRect.top + scroller.scrollTop;
        const x2 = clientX - scrollRect.left + scroller.scrollLeft;
        const y2 = clientY - scrollRect.top + scroller.scrollTop;
        marquee.value = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
        const box = {
          left: Math.min(startX, clientX),
          right: Math.max(startX, clientX),
          top: Math.min(startY, clientY),
          bottom: Math.max(startY, clientY),
        };
        marqueePreviewIds.value = new Set(selectIdsInBox(collectSelectableBoxes(scroller), box));
      },
      onReset: () => {
        marquee.value = null;
        marqueePreviewIds.value = new Set();
      },
      onFinish: (didDrag, ev) => {
        if (!didDrag) {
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
        const box = {
          left: Math.min(startX, ev.clientX),
          right: Math.max(startX, ev.clientX),
          top: Math.min(startY, ev.clientY),
          bottom: Math.max(startY, ev.clientY),
        };
        const hit = selectIdsInBox(collectSelectableBoxes(scroller), box);
        const merged = additive ? [...new Set([...initialSelection, ...hit])] : hit;
        if (merged.length) onCanvasEvent({ type: 'select-many', ids: merged });
        else if (!additive) onCanvasEvent({ type: 'clear-selection' });
      },
    },
  );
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
        onCommit: (nextStart, nextEnd) => onCanvasEvent({
          type: 'set-time-range',
          range: { startMs: nextStart, endMs: nextEnd },
        }),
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
    const lane = laneOverride ?? (event.currentTarget as HTMLElement);
    const scroller = scrollRef.value;
    if (!scroller) return;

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
    clearRulerGhost: () => {
      rulerGhost.value = null;
    },
    handleRulerPointerDown,
    startTimeRangeResize,
    handleLanePointerDown,
    disposeTimeRangeSession,
  };
}
