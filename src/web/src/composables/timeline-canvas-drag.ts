import type { Ref } from 'vue';
import {
  clampTimeMs,
  collectDragGroupIds,
  snapRangeDeltaMs,
  TIMELINE_MAX_MS,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedStateItem,
  type SnapGuide,
  type SnapTarget,
} from '../domain/timeline';
import type {
  DragHudState,
  TimelineCanvasInteractionCallbacks,
  TimelineCanvasInteractionSource,
} from './timeline-canvas-types';
import {
  attachAltKeyListener,
  clampHudPos,
  clearNativeTextSelection,
  computeSelectionDragSpan,
  findDropActorAtPoint,
  formatSnapNote,
  lookupItemRange,
  runEdgeResizeSession,
} from './timeline-canvas-snap-helpers';

export interface TimelineCanvasDragContext {
  source: TimelineCanvasInteractionSource;
  scrollRef: Ref<HTMLElement | undefined>;
  callbacks: TimelineCanvasInteractionCallbacks;
  dragHud: Ref<DragHudState | null>;
  snapGuides: Ref<SnapGuide[]>;
  dragPreview: Ref<{ ids: Set<string>; deltaMs: number } | null>;
  actionResizePreview: Ref<{ id: string; startMs: number; endMs: number } | null>;
  intervalResizePreview: Ref<{ id: string; startMs: number; endMs: number } | null>;
  buffResizePreview: Ref<{ id: string; startMs: number; endMs: number } | null>;
  formatTime: (ms: number) => string;
  formatDelta: (deltaMs: number) => string;
  gridTicksMs: () => readonly number[];
  buildSnapTargets: (options: { includePlayhead: boolean; excludeIds?: ReadonlySet<string> }) => SnapTarget[];
  armSuppressClick: (id: string) => void;
  trackCleanup: (cleanup: () => void) => () => void;
}

export function createCanvasDragHandlers(ctx: TimelineCanvasDragContext) {
  const {
    source,
    scrollRef,
    callbacks,
    dragHud,
    snapGuides,
    dragPreview,
    actionResizePreview,
    intervalResizePreview,
    buffResizePreview,
    formatTime,
    formatDelta,
    gridTicksMs,
    buildSnapTargets,
    armSuppressClick,
    trackCleanup,
  } = ctx;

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
    let untrack: () => void = () => {};

    const cleanup = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', cancel);
      detachAlt();
      untrack();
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
    untrack = trackCleanup(cleanup);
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
    let untrack: () => void = () => {};

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      detachAlt();
      untrack();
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
    untrack = trackCleanup(cleanup);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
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
    let untrack: () => void = () => {};
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      detachAlt();
      untrack();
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
    untrack = trackCleanup(cleanup);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function startActionResize(event: PointerEvent, id: string, actorId: string, initialStartMs: number, initialWindupMs: number, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.action) return;
    let untrack: () => void = () => {};
    const cleanup = runEdgeResizeSession({
      event, id, actorId, initialStartMs, initialEndMs: initialStartMs + Math.max(50, initialWindupMs), minSpanMs: 50, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds: new Set([id]) }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: actionResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeAction(id, nextStart, Math.max(50, nextEnd - nextStart)),
      onMoved: () => armSuppressClick(id),
      onCleanup: () => untrack(),
    });
    untrack = trackCleanup(cleanup);
  }

  function startBuffResize(event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.buffs || !bar.isConfirmedRecord || !bar.recordId) return;
    const buffId = bar.recordId;
    let untrack: () => void = () => {};
    const cleanup = runEdgeResizeSession({
      event, id: buffId, actorId: bar.laneId !== 'global' ? bar.laneId : undefined,
      initialStartMs: bar.startMs, initialEndMs: bar.endMs, minSpanMs: 10, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds: new Set([buffId]) }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: buffResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeBuff(buffId, edge, edge === 'start' ? nextStart : nextEnd),
      onMoved: () => armSuppressClick(buffId),
      onCleanup: () => untrack(),
    });
    untrack = trackCleanup(cleanup);
  }

  function startIntervalResize(event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.state) return;
    const previewKey = item.overrideId ?? item.id;
    const excludeIds = new Set(item.overrideId ? [item.id, item.overrideId] : [item.id]);
    let untrack: () => void = () => {};
    const cleanup = runEdgeResizeSession({
      event, id: previewKey, actorId: item.actorId, initialStartMs: item.startMs, initialEndMs: item.endMs, minSpanMs: 10, edge,
      orientation: source.orientation, scale: source.scale, timeUnit: source.timeUnit, fps: source.fps,
      targets: buildSnapTargets({ includePlayhead: true, excludeIds }), gridTicksMs: gridTicksMs(),
      scrollEl: scrollRef.value, previewRef: intervalResizePreview, dragHudRef: dragHud, snapGuidesRef: snapGuides,
      formatHud: (s, e, note) => `${formatTime(s)} – ${formatTime(e)} (${formatTime(e - s)})${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeInterval(item, edge, edge === 'start' ? nextStart : nextEnd),
      onMoved: () => armSuppressClick(previewKey),
      onCleanup: () => untrack(),
    });
    untrack = trackCleanup(cleanup);
  }

  return {
    startRecordDrag,
    startActionResize,
    startBuffDrag,
    startBuffResize,
    startStateDrag,
    startIntervalResize,
  };
}
