import { computed, ref, type Ref } from 'vue';
import {
  clampTimeMs,
  msToFrame,
  pxToTime,
  selectIdsInBox,
  snapTimeMs,
  TIMELINE_MAX_MS,
  TRACK_LEAD_PX,
  type EditableLayerId,
  type ProjectedBuffBar,
  type SelectableItemBox,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineProjection,
  type TimeUnit,
} from '../domain/timeline';
import type { TimelineMarker } from '../stores/axis-editor';

export interface RulerGhostState {
  posPx: number;
  label: string;
}

export interface MarqueeState {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DragHudState {
  guideMs: number | null;
  text: string;
  x: number;
  y: number;
  snapped: boolean;
}

export interface TimelineCanvasInteractionSource {
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  lockedLayers: Record<EditableLayerId, boolean>;
  selectedIds: readonly string[];
  markers: readonly TimelineMarker[];
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  snapEnabled: boolean;
}

export interface TimelineCanvasInteractionCallbacks {
  seek: (ms: number) => void;
  selectRecord: (id: string, actorId: string, additive: boolean, range: boolean) => void;
  selectBuff: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  moveRecord: (id: string, nextMs: number) => void;
  moveBuffToActor?: (buffId: string, nextStartMs: number, recipientId: string) => void;
  shiftSelection: (deltaMs: number) => void;
  resizeAction: (actionId: string, nextStartMs: number, nextDurationMs: number) => void;
  resizeInterval: (intervalId: string, edge: 'start' | 'end', nextMs: number) => void;
  resizeBuff: (buffId: string, edge: 'start' | 'end', nextMs: number) => void;
  contextLane: (event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) => void;
  contextRuler: (event: MouseEvent, timeMs: number) => void;
}

const SNAP_REASON: Record<string, string> = {
  playhead: '吸附播放头',
  'action-edge': '吸附动作边',
  marker: '吸附标记',
  grid: '',
  exact: '精确 1ms',
};

function findDropActorAtPoint(clientX: number, clientY: number): { id: string; name: string } | undefined {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return undefined;
  for (const node of document.elementsFromPoint(clientX, clientY)) {
    const el = (node as HTMLElement).closest?.('[data-actor-lane-id]') as HTMLElement | null;
    if (el?.dataset.actorLaneId) return { id: el.dataset.actorLaneId, name: el.dataset.actorLaneName || '' };
  }
  return undefined;
}

function clearNativeTextSelection() {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection?.();
  if (sel && sel.rangeCount > 0) sel.removeAllRanges();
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
  const dragPreview = ref<{ ids: Set<string>; deltaMs: number } | null>(null);
  const actionResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);
  const intervalResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);
  const buffResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);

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

  function snapCandidate(rawMs: number, bypass: boolean) {
    return snapTimeMs(rawMs, {
      enabled: source.snapEnabled,
      bypass,
      unit: source.timeUnit,
      fps: source.fps,
      scalePxPerSec: source.scale,
      playheadMs: source.cursorMs,
      actionEdgesMs: source.projection.actionEdgesMs,
      markersMs: source.markers.map(marker => marker.timeMs),
    });
  }

  function collectSelectableBoxes(scroller: HTMLElement): SelectableItemBox[] {
    const items: SelectableItemBox[] = [];
    scroller.querySelectorAll<HTMLElement>('[data-record-id]').forEach(node => {
      const id = node.dataset.recordId;
      if (!id || id.startsWith('state:')) return;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      items.push({ id, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    });
    return items;
  }

  function handleRecordClick(id: string, actorId: string, additive: boolean, range: boolean) {
    if (consumeSuppressedClick(id)) return;
    callbacks.selectRecord(id, actorId, additive, range);
  }

  function handleBuffClick(bar: ProjectedBuffBar, additive: boolean, range: boolean) {
    if (bar.recordId && consumeSuppressedClick(bar.recordId)) return;
    callbacks.selectBuff(bar, additive, range);
  }

  function handleRulerMove(event: MouseEvent, targetOverride?: HTMLElement) {
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    const rect = target.getBoundingClientRect();
    const rawOffset = source.orientation === 'horizontal' ? event.clientX - rect.left : event.clientY - rect.top;
    const ms = pxToTime(rawOffset, source.scale, TRACK_LEAD_PX);
    rulerGhost.value = {
      posPx: Math.max(TRACK_LEAD_PX, Math.round(rawOffset)),
      label: `${(ms / 1000).toFixed(2)}s / ${msToFrame(ms, source.fps)}f`,
    };
  }

  function clearRulerGhost() {
    rulerGhost.value = null;
  }

  function handleRulerPointerDown(event: PointerEvent, targetOverride?: HTMLElement) {
    if (event.button !== 0) return;
    event.preventDefault();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    target.setPointerCapture(event.pointerId);
    const update = (ev: PointerEvent) => {
      const raw = msFromClient(target, ev.clientX, ev.clientY);
      callbacks.seek(snapCandidate(raw, ev.altKey).timeMs);
    };
    update(event);
    const cleanup = () => {
      target.removeEventListener('pointermove', update);
      target.removeEventListener('pointerup', cleanup);
      target.removeEventListener('pointercancel', cleanup);
    };
    target.addEventListener('pointermove', update);
    target.addEventListener('pointerup', cleanup, { once: true });
    target.addEventListener('pointercancel', cleanup, { once: true });
  }

  function handleRulerContext(event: MouseEvent, targetOverride?: HTMLElement) {
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    callbacks.contextRuler(event, msFromClient(target, event.clientX, event.clientY));
  }

  function handleLaneContext(event: MouseEvent, actorId: string, layer: TimelineLayerId, targetOverride?: HTMLElement) {
    if ((event.target as HTMLElement).closest('[data-record-id], [data-buff-id]')) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    callbacks.contextLane(event, actorId, layer, msFromClient(target, event.clientX, event.clientY));
  }

  function handleLanePointerDown(event: PointerEvent, laneOverride?: HTMLElement) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('[data-record-id], [data-buff-id]')) return;
    event.preventDefault();
    clearNativeTextSelection();
    const lane = laneOverride ?? (event.currentTarget as HTMLElement);
    const scroller = scrollRef.value;
    if (!scroller) return;
    scroller.focus({ preventScroll: true });

    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const initialSelection = additive ? [...source.selectedIds] : [];
    const startX = event.clientX;
    const startY = event.clientY;
    const scrollRect = scroller.getBoundingClientRect();
    let dragged = false;

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
      ev.preventDefault();
      clearNativeTextSelection();
      const x1 = startX - scrollRect.left + scroller.scrollLeft;
      const y1 = startY - scrollRect.top + scroller.scrollTop;
      const x2 = ev.clientX - scrollRect.left + scroller.scrollLeft;
      const y2 = ev.clientY - scrollRect.top + scroller.scrollTop;
      marquee.value = {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        w: Math.abs(x2 - x1),
        h: Math.abs(y2 - y1),
      };
      const box = {
        left: Math.min(startX, ev.clientX),
        right: Math.max(startX, ev.clientX),
        top: Math.min(startY, ev.clientY),
        bottom: Math.max(startY, ev.clientY),
      };
      const hit = selectIdsInBox(collectSelectableBoxes(scroller), box);
      marqueePreviewIds.value = new Set(hit);
    };

    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      if (!dragged) {
        marqueePreviewIds.value = new Set();
        const raw = msFromClient(lane, ev.clientX, ev.clientY);
        callbacks.seek(ev.altKey ? raw : snapCandidate(raw, false).timeMs);
        if (!additive) callbacks.clearSelection();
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
    const target = (event.currentTarget as HTMLElement | null) ?? (event.target as HTMLElement);
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    target.setPointerCapture(event.pointerId);
    let nextMs = startTimeMs;
    let moved = false;

    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      if (!moved && Math.abs(curAxis - startAxis) < 4) return;
      moved = true;
      ev.preventDefault();
      clearNativeTextSelection();
      const rawDeltaMs = ((curAxis - startAxis) / source.scale) * 1000;
      const rawTarget = clampTimeMs(startTimeMs + rawDeltaMs);
      const snapped = snapCandidate(rawTarget, ev.altKey);
      nextMs = snapped.timeMs;

      const delta = nextMs - startTimeMs;
      dragPreview.value = {
        ids: multiDrag ? new Set(source.selectedIds) : new Set([id]),
        deltaMs: delta,
      };

      const showGuide = snapped.snappedTo === 'playhead' || snapped.snappedTo === 'action-edge' || snapped.snappedTo === 'marker';
      const note = SNAP_REASON[snapped.snappedTo];
      dragHud.value = {
        guideMs: showGuide ? nextMs : null,
        text: `${(nextMs / 1000).toFixed(2)}s Δ${delta >= 0 ? '+' : ''}${delta}ms${note ? ` ${note}` : ''}`,
        x: Math.min(window.innerWidth - 230, ev.clientX + 14),
        y: Math.max(10, ev.clientY - 38),
        snapped: showGuide,
      };
    };

    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', cancel);
      dragHud.value = null;
      dragPreview.value = null;
      if (moved) {
        armSuppressClick(id);
        if (nextMs !== startTimeMs) {
          if (multiDrag) callbacks.shiftSelection(nextMs - startTimeMs);
          else callbacks.moveRecord(id, nextMs);
        }
      }
    };

    const cancel = () => {
      nextMs = startTimeMs;
      moved = false;
      dragPreview.value = null;
      end();
    };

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
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    const startCross = source.orientation === 'horizontal' ? event.clientY : event.clientX;
    const startTimeMs = bar.startMs;
    const durationMs = Math.max(1, bar.endMs - bar.startMs);
    const maxStart = Math.max(0, TIMELINE_MAX_MS - durationMs);
    const canSwitchActor = Boolean(bar.supportsRecipient && !multiDrag && callbacks.moveBuffToActor);
    let nextMs = startTimeMs;
    let targetActorId: string | undefined = bar.laneId !== 'global' ? bar.laneId : undefined;
    let targetActorName = '';
    let moved = false;

    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      const curCross = source.orientation === 'horizontal' ? ev.clientY : ev.clientX;
      if (!moved && Math.abs(curAxis - startAxis) < 4 && (!canSwitchActor || Math.abs(curCross - startCross) < 6)) return;
      moved = true;
      ev.preventDefault();
      clearNativeTextSelection();
      const rawTarget = Math.max(0, Math.min(maxStart, Math.round(startTimeMs + ((curAxis - startAxis) / source.scale) * 1000)));
      const snapped = snapCandidate(rawTarget, ev.altKey);
      nextMs = Math.max(0, Math.min(maxStart, snapped.timeMs));
      const hovered = canSwitchActor ? findDropActorAtPoint(ev.clientX, ev.clientY) : undefined;
      if (hovered) {
        targetActorId = hovered.id;
        targetActorName = hovered.name;
      }
      const delta = nextMs - startTimeMs;
      dragPreview.value = { ids: multiDrag ? new Set(source.selectedIds) : new Set([buffId]), deltaMs: delta };
      const showGuide = snapped.snappedTo === 'playhead' || snapped.snappedTo === 'action-edge' || snapped.snappedTo === 'marker';
      const note = SNAP_REASON[snapped.snappedTo];
      const actorHint = canSwitchActor && targetActorId && targetActorId !== bar.laneId && targetActorName ? ` → ${targetActorName}` : '';
      dragHud.value = {
        guideMs: showGuide ? nextMs : null,
        text: `${(nextMs / 1000).toFixed(2)}s – ${((nextMs + durationMs) / 1000).toFixed(2)}s Δ${delta >= 0 ? '+' : ''}${delta}ms${note ? ` ${note}` : ''}${actorHint}`,
        x: Math.min(window.innerWidth - 260, ev.clientX + 14),
        y: Math.max(10, ev.clientY - 38),
        snapped: showGuide,
      };
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      dragHud.value = null;
      dragPreview.value = null;
    };

    const end = () => {
      const finalMs = nextMs;
      const finalActorId = targetActorId;
      const didMove = moved;
      cleanup();
      if (didMove) {
        armSuppressClick(buffId);
        if (canSwitchActor && finalActorId && finalActorId !== bar.laneId && callbacks.moveBuffToActor) {
          callbacks.moveBuffToActor(buffId, finalMs, finalActorId);
        } else if (finalMs !== startTimeMs) {
          if (multiDrag) callbacks.shiftSelection(finalMs - startTimeMs);
          else callbacks.moveRecord(buffId, finalMs);
        }
      }
    };

    const cancel = () => {
      cleanup();
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function runEdgeResize(options: {
    event: PointerEvent;
    id: string;
    initialStartMs: number;
    initialEndMs: number;
    minSpanMs: number;
    edge: 'start' | 'end';
    previewRef: Ref<{ id: string; startMs: number; endMs: number } | null>;
    formatHud: (startMs: number, endMs: number, note: string) => string;
    onCommit: (nextStartMs: number, nextEndMs: number) => void;
    suppressClickId?: string;
  }) {
    const { event, id, initialStartMs, initialEndMs, minSpanMs, edge, previewRef, formatHud, onCommit, suppressClickId } = options;
    event.preventDefault();
    event.stopPropagation();
    clearNativeTextSelection();
    scrollRef.value?.focus({ preventScroll: true });

    const initialMs = edge === 'start' ? initialStartMs : initialEndMs;
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    let nextStart = initialStartMs;
    let nextEnd = initialEndMs;
    let moved = false;

    const move = (ev: PointerEvent) => {
      ev.preventDefault();
      clearNativeTextSelection();
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      if (!moved && Math.abs(curAxis - startAxis) < 2) return;
      moved = true;
      const raw = clampTimeMs(initialMs + ((curAxis - startAxis) / source.scale) * 1000);
      const snapped = snapCandidate(raw, ev.altKey);
      nextStart = edge === 'start' ? Math.min(snapped.timeMs, initialEndMs - minSpanMs) : initialStartMs;
      nextEnd = edge === 'end' ? Math.max(snapped.timeMs, initialStartMs + minSpanMs) : initialEndMs;
      previewRef.value = { id, startMs: nextStart, endMs: nextEnd };
      const showGuide = snapped.snappedTo === 'playhead' || snapped.snappedTo === 'action-edge' || snapped.snappedTo === 'marker';
      const note = SNAP_REASON[snapped.snappedTo];
      dragHud.value = {
        guideMs: showGuide ? (edge === 'start' ? nextStart : nextEnd) : null,
        text: formatHud(nextStart, nextEnd, note),
        x: Math.min(window.innerWidth - 260, ev.clientX + 14),
        y: Math.max(10, ev.clientY - 38),
        snapped: showGuide,
      };
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      previewRef.value = null;
      dragHud.value = null;
    };

    const end = () => {
      const finalStart = nextStart;
      const finalEnd = nextEnd;
      const didMove = moved;
      cleanup();
      if (didMove) {
        if (suppressClickId) armSuppressClick(suppressClickId);
        if (finalStart !== initialStartMs || finalEnd !== initialEndMs) {
          onCommit(finalStart, finalEnd);
        }
      }
    };

    const cancel = () => { cleanup(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  function startActionResize(event: PointerEvent, id: string, _actorId: string, initialStartMs: number, initialWindupMs: number, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.action) return;
    runEdgeResize({
      event, id, initialStartMs, initialEndMs: initialStartMs + Math.max(50, initialWindupMs), minSpanMs: 50, edge,
      previewRef: actionResizePreview, suppressClickId: id,
      formatHud: (s, e, note) => `${(s / 1000).toFixed(2)}s – ${(e / 1000).toFixed(2)}s (${e - s}ms)${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeAction(id, nextStart, Math.max(50, nextEnd - nextStart)),
    });
  }

  function startBuffResize(event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end') {
    if (event.button !== 0 || source.lockedLayers.buffs || !bar.isConfirmedRecord || !bar.recordId) return;
    const buffId = bar.recordId;
    runEdgeResize({
      event, id: buffId, initialStartMs: bar.startMs, initialEndMs: bar.endMs, minSpanMs: 10, edge,
      previewRef: buffResizePreview, suppressClickId: buffId,
      formatHud: (s, e, note) => `${(s / 1000).toFixed(2)}s – ${(e / 1000).toFixed(2)}s (${((e - s) / 1000).toFixed(2)}s)${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeBuff(buffId, edge, edge === 'start' ? nextStart : nextEnd),
    });
  }

  function startIntervalResize(event: PointerEvent, intervalId: string, edge: 'start' | 'end', initialStartMs: number, initialEndMs: number) {
    if (event.button !== 0 || source.lockedLayers.state) return;
    runEdgeResize({
      event, id: intervalId, initialStartMs, initialEndMs, minSpanMs: 1, edge,
      previewRef: intervalResizePreview,
      formatHud: (s, e, note) => `${(s / 1000).toFixed(2)}s – ${(e / 1000).toFixed(2)}s${note ? ` ${note}` : ''}`,
      onCommit: (nextStart, nextEnd) => callbacks.resizeInterval(intervalId, edge, edge === 'start' ? nextStart : nextEnd),
    });
  }

  return {
    rulerGhost, marquee, dragHud, selectedSet, previewTimeMs, previewActionRange, previewIntervalRange, previewBuffRange,
    handleRecordClick, handleBuffClick, handleRulerMove, clearRulerGhost, handleRulerPointerDown, handleRulerContext,
    handleLaneContext, handleLanePointerDown, startRecordDrag, startActionResize, startBuffDrag, startBuffResize, startIntervalResize,
  };
}
