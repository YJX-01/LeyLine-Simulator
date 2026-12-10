import { computed, ref, type Ref } from 'vue';
import {
  clampTimeMs,
  msToFrame,
  selectIdsInBox,
  snapTimeMs,
  type EditableLayerId,
  type SelectableItemBox,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineProjection,
  type TimeUnit,
} from '../domain/timeline';
import type { TimelineMarker } from '../stores/axis-editor';
import { TRACK_LEAD_PX } from './use-timeline-canvas-viewport';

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
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  moveRecord: (id: string, nextMs: number) => void;
  shiftSelection: (deltaMs: number) => void;
  resizeInterval: (intervalId: string, edge: 'start' | 'end', nextMs: number) => void;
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

export function useTimelineCanvasInteraction(
  source: TimelineCanvasInteractionSource,
  scrollRef: Ref<HTMLElement | undefined>,
  callbacks: TimelineCanvasInteractionCallbacks,
) {
  const rulerGhost = ref<RulerGhostState | null>(null);
  const marquee = ref<MarqueeState | null>(null);
  const dragHud = ref<DragHudState | null>(null);
  const dragPreview = ref<{ ids: Set<string>; deltaMs: number } | null>(null);
  const intervalResizePreview = ref<{ id: string; startMs: number; endMs: number } | null>(null);

  const selectedSet = computed(() => new Set(source.selectedIds));

  function previewTimeMs(id: string, baseMs: number): number {
    const preview = dragPreview.value;
    if (!preview || !preview.ids.has(id)) return baseMs;
    return clampTimeMs(baseMs + preview.deltaMs);
  }

  function previewIntervalRange(intervalId: string | undefined, baseStartMs: number, baseEndMs: number): { startMs: number; endMs: number } {
    const preview = intervalResizePreview.value;
    if (!intervalId || !preview || preview.id !== intervalId) return { startMs: baseStartMs, endMs: baseEndMs };
    return { startMs: preview.startMs, endMs: preview.endMs };
  }

  function msFromClient(container: HTMLElement, clientX: number, clientY: number): number {
    const rect = container.getBoundingClientRect();
    const offset = (source.orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top) - TRACK_LEAD_PX;
    return clampTimeMs(offset / source.scale * 1000);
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

  function handleRulerMove(event: MouseEvent, targetOverride?: HTMLElement) {
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    const rect = target.getBoundingClientRect();
    const rawOffset = source.orientation === 'horizontal' ? event.clientX - rect.left : event.clientY - rect.top;
    const ms = clampTimeMs((rawOffset - TRACK_LEAD_PX) / source.scale * 1000);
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
    if ((event.target as HTMLElement).closest('[data-record-id]')) return;
    const target = targetOverride ?? (event.currentTarget as HTMLElement);
    callbacks.contextLane(event, actorId, layer, msFromClient(target, event.clientX, event.clientY));
  }

  function handleLanePointerDown(event: PointerEvent, laneOverride?: HTMLElement) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('[data-record-id]')) return;
    const lane = laneOverride ?? (event.currentTarget as HTMLElement);
    const scroller = scrollRef.value;
    if (!scroller) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const scrollRect = scroller.getBoundingClientRect();
    let dragged = false;

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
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
    };

    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      if (!dragged) {
        const raw = msFromClient(lane, ev.clientX, ev.clientY);
        callbacks.seek(ev.altKey ? raw : snapCandidate(raw, false).timeMs);
        callbacks.clearSelection();
        return;
      }
      const box = {
        left: Math.min(startX, ev.clientX),
        right: Math.max(startX, ev.clientX),
        top: Math.min(startY, ev.clientY),
        bottom: Math.max(startY, ev.clientY),
      };
      const items: SelectableItemBox[] = [];
      scroller.querySelectorAll<HTMLElement>('[data-record-id]').forEach(node => {
        const id = node.dataset.recordId;
        if (!id || id.startsWith('state:')) return;
        const rect = node.getBoundingClientRect();
        items.push({ id, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      });
      const hit = selectIdsInBox(items, box);
      if (hit.length) callbacks.selectMany(hit);
      marquee.value = null;
    };

    const cancel = () => {
      marquee.value = null;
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
    event.stopPropagation();
    const isSelected = selectedSet.value.has(id);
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
      const rawDeltaMs = (curAxis - startAxis) / source.scale * 1000;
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
      if (moved && nextMs !== startTimeMs) {
        if (multiDrag) callbacks.shiftSelection(nextMs - startTimeMs);
        else callbacks.moveRecord(id, nextMs);
      }
    };

    const cancel = () => {
      nextMs = startTimeMs;
      dragPreview.value = null;
      end();
    };

    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end, { once: true });
    target.addEventListener('pointercancel', cancel, { once: true });
  }

  function startIntervalResize(
    event: PointerEvent,
    intervalId: string,
    edge: 'start' | 'end',
    initialStartMs: number,
    initialEndMs: number,
  ) {
    if (event.button !== 0 || source.lockedLayers.state) return;
    event.stopPropagation();
    const initialMs = edge === 'start' ? initialStartMs : initialEndMs;
    const startAxis = source.orientation === 'horizontal' ? event.clientX : event.clientY;
    let nextMs = initialMs;
    const move = (ev: PointerEvent) => {
      const curAxis = source.orientation === 'horizontal' ? ev.clientX : ev.clientY;
      const raw = clampTimeMs(initialMs + (curAxis - startAxis) / source.scale * 1000);
      const snapped = snapCandidate(raw, ev.altKey);
      nextMs = snapped.timeMs;
      const previewStart = edge === 'start' ? Math.min(nextMs, initialEndMs - 1) : initialStartMs;
      const previewEnd = edge === 'end' ? Math.max(nextMs, initialStartMs + 1) : initialEndMs;
      intervalResizePreview.value = { id: intervalId, startMs: previewStart, endMs: previewEnd };
      const showGuide = snapped.snappedTo === 'playhead' || snapped.snappedTo === 'action-edge' || snapped.snappedTo === 'marker';
      const note = SNAP_REASON[snapped.snappedTo];
      const shownMs = edge === 'start' ? previewStart : previewEnd;
      dragHud.value = {
        guideMs: showGuide ? shownMs : null,
        text: `${(previewStart / 1000).toFixed(2)}s – ${(previewEnd / 1000).toFixed(2)}s${note ? ` ${note}` : ''}`,
        x: Math.min(window.innerWidth - 230, ev.clientX + 14),
        y: Math.max(10, ev.clientY - 38),
        snapped: showGuide,
      };
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      intervalResizePreview.value = null;
      dragHud.value = null;
    };
    const end = () => {
      const finalMs = nextMs;
      cleanup();
      if (finalMs !== initialMs) callbacks.resizeInterval(intervalId, edge, finalMs);
    };
    const cancel = () => {
      cleanup();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', cancel, { once: true });
  }

  return {
    rulerGhost,
    marquee,
    dragHud,
    selectedSet,
    previewTimeMs,
    previewIntervalRange,
    handleRulerMove,
    clearRulerGhost,
    handleRulerPointerDown,
    handleRulerContext,
    handleLaneContext,
    handleLanePointerDown,
    startRecordDrag,
    startIntervalResize,
  };
}
