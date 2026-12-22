import type { Ref } from 'vue';
import {
  clampTimeMs,
  collectDragGroupIds,
  snapRangeDeltaMs,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type SnapTarget,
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
  computeSelectionDragSpan,
  findDropActorAtPoint,
  formatSnapNote,
  lookupItemRange,
  runEdgeResizeSession,
} from './canvas-snap';

type TimelineCanvasDragContext = {
  source: TimelineCanvasInteractionSource;
  scrollRef: Ref<HTMLElement | undefined>;
  options: CanvasInteractionOptions;
  state: CanvasInteractionState;
};

type RangeDragFrame = {
  deltaMs: number;
  nextSnapMs: number | null;
  startMs: number;
  endMs: number;
  guides: ReturnType<typeof snapRangeDeltaMs>['guides'];
  note: string;
  snapped: boolean;
};

function computeMovedItemRange(baseStartMs: number, baseEndMs: number, deltaMs: number, minDurationMs: number) {
  const durationMs = Math.max(minDurationMs, baseEndMs - baseStartMs);
  const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
  const startMs = Math.max(0, Math.min(maxStart, Math.round(baseStartMs + deltaMs)));
  return { startMs, endMs: clampTimeMs(Math.max(startMs + minDurationMs, startMs + durationMs)), durationMs };
}

function computeRangeDragFrame(params: {
  source: TimelineCanvasInteractionSource;
  span: { startMs: number; endMs: number };
  rawDeltaMs: number;
  altKey: boolean;
  targets: readonly SnapTarget[];
  gridTicksMs: readonly number[];
  activeActorId?: string;
  previousSnapMs: number | null;
}): RangeDragFrame {
  const { source, span, rawDeltaMs, altKey, targets, gridTicksMs, activeActorId, previousSnapMs } = params;
  const snapped = snapRangeDeltaMs({
    baseStartMs: span.startMs,
    baseEndMs: span.endMs,
    rawDeltaMs,
    bypass: altKey,
    unit: source.timeUnit,
    fps: source.fps,
    scalePxPerSec: source.scale,
    targets,
    gridTicksMs,
    activeActorId,
    previousSnapMs: altKey ? null : previousSnapMs,
  });
  return {
    deltaMs: snapped.deltaMs,
    nextSnapMs: altKey || snapped.snappedTo === 'exact' ? null : snapped.guideMs,
    startMs: snapped.startMs,
    endMs: snapped.endMs,
    guides: snapped.guides,
    note: formatSnapNote(snapped.snappedTo, snapped.label, altKey),
    snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
  };
}

function attachDragLifecycle(params: {
  listenTarget: EventTarget;
  startX: number;
  startY: number;
  orientation: TimelineCanvasInteractionSource['orientation'];
  shouldStart?: (curAxis: number, curCross: number) => boolean;
  onFrame: (clientX: number, clientY: number, altKey: boolean) => void;
  onReset: () => void;
  onFinish: (didMove: boolean) => void;
  trackCleanup: (cleanup: () => void) => () => void;
}): void {
  const { listenTarget, startX, startY, orientation, shouldStart, onFrame, onReset, onFinish, trackCleanup } = params;
  const startAxis = orientation === 'horizontal' ? startX : startY;
  const startCross = orientation === 'horizontal' ? startY : startX;
  let moved = false;
  let lastX = startX;
  let lastY = startY;

  const move = (ev: PointerEvent) => {
    const curAxis = orientation === 'horizontal' ? ev.clientX : ev.clientY;
    const curCross = orientation === 'horizontal' ? ev.clientY : ev.clientX;
    const passedThreshold = shouldStart
      ? shouldStart(curAxis - startAxis, curCross - startCross)
      : Math.abs(curAxis - startAxis) >= 4;
    if (!moved && !passedThreshold) return;
    moved = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    ev.preventDefault();
    clearNativeTextSelection();
    onFrame(ev.clientX, ev.clientY, ev.altKey);
  };

  const detachAlt = attachAltKeyListener(altKey => { if (moved) onFrame(lastX, lastY, altKey); });
  let untrack = () => {};
  const cleanup = () => {
    listenTarget.removeEventListener('pointermove', move as EventListener);
    listenTarget.removeEventListener('pointerup', end as EventListener);
    listenTarget.removeEventListener('pointercancel', cancel as EventListener);
    detachAlt();
    untrack();
    onReset();
  };
  const end = () => {
    const didMove = moved;
    cleanup();
    onFinish(didMove);
  };
  const cancel = () => { cleanup(); };
  untrack = trackCleanup(cleanup);
  listenTarget.addEventListener('pointermove', move as EventListener);
  listenTarget.addEventListener('pointerup', end as EventListener, { once: true });
  listenTarget.addEventListener('pointercancel', cancel as EventListener, { once: true });
}

function createRecordDragStarter(ctx: TimelineCanvasDragContext) {
  const { source, scrollRef, options: { onCanvasEvent }, state } = ctx;
  const { previews, formatters, armSuppressClick, trackCleanup } = state;
  return function startRecordDrag(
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
      onCanvasEvent({ type: 'select-record', id, actorId, additive: false, range: false });
    }
    const multiDrag = isSelected && source.selectedIds.length > 1;
    const seedIds = multiDrag ? [...source.selectedIds] : [id];
    const { excludeIds, previewIds } = collectDragGroupIds(source.project, seedIds, source.lockedLayers);
    const activePreviewIds = previewIds.size ? previewIds : new Set(seedIds);
    const itemRange = lookupItemRange(source.project, source.projection, id, startTimeMs);
    const dragSpan = multiDrag
      ? computeSelectionDragSpan(source.project, source.projection, seedIds, itemRange.startMs, itemRange.endMs)
      : itemRange;
    const targets = formatters.buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = formatters.gridTicksMs();
    const target = (event.currentTarget as HTMLElement | null) ?? (event.target as HTMLElement);
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    target.setPointerCapture(event.pointerId);
    let deltaMs = 0;
    let lastSnapMs: number | null = null;

    attachDragLifecycle({
      listenTarget: target,
      startX: event.clientX,
      startY: event.clientY,
      orientation: source.orientation,
      trackCleanup,
      onFrame: (clientX, clientY, altKey) => {
        const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
        const frame = computeRangeDragFrame({
          source,
          span: dragSpan,
          rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
          altKey,
          targets,
          gridTicksMs: ticks,
          activeActorId: actorId,
          previousSnapMs: lastSnapMs,
        });
        deltaMs = frame.deltaMs;
        lastSnapMs = frame.nextSnapMs;
        previews.drag.value = { ids: activePreviewIds, deltaMs };
        previews.snapGuides.value = frame.guides;
        const readout = dragSpan.endMs > dragSpan.startMs && !multiDrag
          ? `${formatters.formatTime(frame.startMs)} – ${formatters.formatTime(frame.endMs)}`
          : formatters.formatTime(clampTimeMs(startTimeMs + deltaMs));
        const pos = clampHudPos(clientX, clientY, 260);
        previews.dragHud.value = {
          text: `${readout} Δ${formatters.formatDelta(deltaMs)}${frame.note ? ` ${frame.note}` : ''}`,
          x: pos.x,
          y: pos.y,
          snapped: frame.snapped,
          bypassed: altKey,
        };
      },
      onReset: () => {
        previews.dragHud.value = null;
        previews.snapGuides.value = [];
        previews.drag.value = null;
      },
      onFinish: didMove => {
        if (!didMove) return;
        armSuppressClick(id);
        if (deltaMs === 0) return;
        if (multiDrag) onCanvasEvent({ type: 'shift-selection', deltaMs });
        else onCanvasEvent({ type: 'move-record', id, nextMs: clampTimeMs(startTimeMs + deltaMs) });
      },
    });
  };
}

function createBuffDragStarter(ctx: TimelineCanvasDragContext) {
  const { source, scrollRef, options: { onCanvasEvent, canMoveBuffToActor }, state } = ctx;
  const { previews, formatters, armSuppressClick, trackCleanup } = state;
  return function startBuffDrag(event: PointerEvent, bar: ProjectedBuffBar) {
    if (event.button !== 0 || source.lockedLayers.buffs || !bar.meta.isConfirmedRecord || !bar.recordId) return;
    if ((event.target as HTMLElement | null)?.closest('.buff-resize-handle')) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const buffId = bar.recordId;
    const isSelected = source.selectedIds.includes(buffId);
    if (!isSelected && !event.ctrlKey && !event.metaKey && !event.shiftKey) onCanvasEvent({ type: 'select-buff', bar, additive: false, range: false });
    const multiDrag = isSelected && source.selectedIds.length > 1;
    const seedIds = multiDrag ? [...source.selectedIds] : [buffId];
    const { excludeIds, previewIds } = collectDragGroupIds(source.project, seedIds, source.lockedLayers);
    const activePreviewIds = previewIds.size ? previewIds : new Set(seedIds);
    const dragSpan = multiDrag
      ? computeSelectionDragSpan(source.project, source.projection, seedIds, bar.startMs, bar.endMs)
      : { startMs: bar.startMs, endMs: bar.endMs };
    const targets = formatters.buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = formatters.gridTicksMs();
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    const canSwitchActor = Boolean(bar.meta.supportsRecipient && !multiDrag && canMoveBuffToActor);
    let deltaMs = 0;
    let lastSnapMs: number | null = null;
    let targetActorId: string | undefined = bar.laneId !== 'global' ? bar.laneId : undefined;
    let targetActorName = '';

    attachDragLifecycle({
      listenTarget: window,
      startX: event.clientX,
      startY: event.clientY,
      orientation: source.orientation,
      shouldStart: (dAxis, dCross) => Math.abs(dAxis) >= 4 || (canSwitchActor && Math.abs(dCross) >= 6),
      trackCleanup,
      onFrame: (clientX, clientY, altKey) => {
        const hovered = canSwitchActor ? findDropActorAtPoint(clientX, clientY) : undefined;
        if (hovered) { targetActorId = hovered.id; targetActorName = hovered.name; }
        const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
        const frame = computeRangeDragFrame({
          source,
          span: dragSpan,
          rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
          altKey,
          targets,
          gridTicksMs: ticks,
          activeActorId: targetActorId,
          previousSnapMs: lastSnapMs,
        });
        deltaMs = frame.deltaMs;
        lastSnapMs = frame.nextSnapMs;
        const moved = computeMovedItemRange(bar.startMs, bar.endMs, deltaMs, 1);
        previews.drag.value = { ids: activePreviewIds, deltaMs };
        previews.snapGuides.value = frame.guides;
        const actorHint = canSwitchActor && targetActorId && targetActorId !== bar.laneId && targetActorName ? ` → ${targetActorName}` : '';
        const pos = clampHudPos(clientX, clientY, 276);
        const rangeText = `${formatters.formatTime(moved.startMs)} – ${formatters.formatTime(moved.startMs + moved.durationMs)}`;
        const noteText = frame.note ? ` ${frame.note}` : '';
        previews.dragHud.value = {
          text: `${rangeText} Δ${formatters.formatDelta(deltaMs)}${noteText}${actorHint}`,
          x: pos.x,
          y: pos.y,
          snapped: frame.snapped,
          bypassed: altKey,
        };
      },
      onReset: () => {
        previews.dragHud.value = null;
        previews.snapGuides.value = [];
        previews.drag.value = null;
      },
      onFinish: didMove => {
        if (!didMove) return;
        armSuppressClick(buffId);
        const moved = computeMovedItemRange(bar.startMs, bar.endMs, deltaMs, 1);
        if (canSwitchActor && targetActorId && targetActorId !== bar.laneId) {
          onCanvasEvent({ type: 'move-buff-to-actor', buffId, nextStartMs: moved.startMs, recipientId: targetActorId });
        } else if (deltaMs !== 0) {
          if (multiDrag) onCanvasEvent({ type: 'shift-selection', deltaMs });
          else onCanvasEvent({ type: 'move-record', id: buffId, nextMs: moved.startMs });
        }
      },
    });
  };
}

function createStateDragStarter(ctx: TimelineCanvasDragContext) {
  const { source, scrollRef, options: { onCanvasEvent }, state } = ctx;
  const { previews, formatters, armSuppressClick, trackCleanup } = state;
  return function startStateDrag(event: PointerEvent, item: ProjectedStateItem) {
    if (event.button !== 0 || source.lockedLayers.state) return;
    if ((event.target as HTMLElement | null)?.closest('.state-resize-handle')) return;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const previewKey = item.overrideId ?? item.id;
    onCanvasEvent({ type: 'select-state', item });
    const excludeIds = new Set(item.overrideId ? [item.id, item.overrideId] : [item.id]);
    const targets = formatters.buildSnapTargets({ includePlayhead: true, excludeIds });
    const ticks = formatters.gridTicksMs();
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    let deltaMs = 0;
    let lastSnapMs: number | null = null;

    attachDragLifecycle({
      listenTarget: window,
      startX: event.clientX,
      startY: event.clientY,
      orientation: source.orientation,
      trackCleanup,
      onFrame: (clientX, clientY, altKey) => {
        const curAxis = source.orientation === 'horizontal' ? clientX : clientY;
        const frame = computeRangeDragFrame({
          source,
          span: { startMs: item.startMs, endMs: item.endMs },
          rawDeltaMs: ((curAxis - startAxis) / source.scale) * 1000,
          altKey,
          targets,
          gridTicksMs: ticks,
          activeActorId: item.actorId,
          previousSnapMs: lastSnapMs,
        });
        deltaMs = frame.deltaMs;
        lastSnapMs = frame.nextSnapMs;
        const moved = computeMovedItemRange(item.startMs, item.endMs, deltaMs, 10);
        previews.intervalResize.value = { id: previewKey, startMs: moved.startMs, endMs: moved.endMs };
        previews.snapGuides.value = frame.guides;
        const pos = clampHudPos(clientX, clientY, 260);
        const rangeText = `${formatters.formatTime(moved.startMs)} – ${formatters.formatTime(moved.endMs)}`;
        const noteText = frame.note ? ` ${frame.note}` : '';
        previews.dragHud.value = {
          text: `${rangeText} Δ${formatters.formatDelta(deltaMs)}${noteText}`,
          x: pos.x,
          y: pos.y,
          snapped: frame.snapped,
          bypassed: altKey,
        };
      },
      onReset: () => {
        previews.dragHud.value = null;
        previews.snapGuides.value = [];
        previews.intervalResize.value = null;
      },
      onFinish: didMove => {
        if (!didMove) return;
        armSuppressClick(previewKey);
        const moved = computeMovedItemRange(item.startMs, item.endMs, deltaMs, 10);
        if (moved.startMs !== item.startMs) onCanvasEvent({ type: 'move-state-override', item, nextStartMs: moved.startMs });
      },
    });
  };
}

export function createCanvasDragHandlers(ctx: TimelineCanvasDragContext) {
  const { source, scrollRef, options: { onCanvasEvent }, state } = ctx;
  const { previews, formatters, armSuppressClick, trackCleanup } = state;

  const baseViewport = (excludeIds: ReadonlySet<string>) => ({
    orientation: source.orientation,
    scale: source.scale,
    timeUnit: source.timeUnit,
    fps: source.fps,
    targets: formatters.buildSnapTargets({ includePlayhead: true, excludeIds }),
    gridTicksMs: formatters.gridTicksMs(),
    scrollEl: scrollRef.value,
  });

  const formatResizeHud = (s: number, e: number, note: string) =>
    `${formatters.formatTime(s)} – ${formatters.formatTime(e)} (${formatters.formatTime(e - s)})${note ? ` ${note}` : ''}`;

  function startActionResize(event: PointerEvent, id: string, actorId: string, initialStartMs: number, initialWindupMs: number, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.action) return;
    let untrack = () => {};
    untrack = trackCleanup(runEdgeResizeSession({
      target: { event, id, actorId, initialStartMs, initialEndMs: initialStartMs + Math.max(50, initialWindupMs), minSpanMs: 50, edge },
      viewport: baseViewport(new Set([id])),
      refs: { preview: previews.actionResize, dragHud: previews.dragHud, snapGuides: previews.snapGuides },
      handlers: {
        formatHud: formatResizeHud,
        onCommit: (nextStart, nextEnd) => onCanvasEvent({
          type: 'resize-action',
          actionId: id,
          nextStartMs: nextStart,
          nextDurationMs: Math.max(50, nextEnd - nextStart),
        }),
        onMoved: () => armSuppressClick(id),
        onCleanup: () => untrack(),
      },
    }));
  }

  function startBuffResize(event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.buffs || !bar.meta.isConfirmedRecord || !bar.recordId) return;
    const buffId = bar.recordId;
    let untrack = () => {};
    untrack = trackCleanup(runEdgeResizeSession({
      target: {
        event,
        id: buffId,
        actorId: bar.laneId !== 'global' ? bar.laneId : undefined,
        initialStartMs: bar.startMs,
        initialEndMs: bar.endMs,
        minSpanMs: 10,
        edge,
      },
      viewport: baseViewport(new Set([buffId])),
      refs: { preview: previews.buffResize, dragHud: previews.dragHud, snapGuides: previews.snapGuides },
      handlers: {
        formatHud: formatResizeHud,
        onCommit: (nextStart, nextEnd) => onCanvasEvent({ type: 'resize-buff', buffId, edge, nextMs: edge === 'start' ? nextStart : nextEnd }),
        onMoved: () => armSuppressClick(buffId),
        onCleanup: () => untrack(),
      },
    }));
  }

  function startIntervalResize(event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.state) return;
    const previewKey = item.overrideId ?? item.id;
    const excludeIds = new Set(item.overrideId ? [item.id, item.overrideId] : [item.id]);
    let untrack = () => {};
    untrack = trackCleanup(runEdgeResizeSession({
      target: { event, id: previewKey, actorId: item.actorId, initialStartMs: item.startMs, initialEndMs: item.endMs, minSpanMs: 10, edge },
      viewport: baseViewport(excludeIds),
      refs: { preview: previews.intervalResize, dragHud: previews.dragHud, snapGuides: previews.snapGuides },
      handlers: {
        formatHud: formatResizeHud,
        onCommit: (nextStart, nextEnd) => onCanvasEvent({ type: 'resize-interval', item, edge, nextMs: edge === 'start' ? nextStart : nextEnd }),
        onMoved: () => armSuppressClick(previewKey),
        onCleanup: () => untrack(),
      },
    }));
  }

  return {
    startRecordDrag: createRecordDragStarter(ctx),
    startActionResize,
    startBuffDrag: createBuffDragStarter(ctx),
    startBuffResize,
    startStateDrag: createStateDragStarter(ctx),
    startIntervalResize,
  };
}
