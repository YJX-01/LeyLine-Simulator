import type { Ref } from 'vue';
import type { Project } from '@leyline/schema';
import {
  clampTimeMs,
  formatTimelineTime,
  msToFrame,
  pxToTime,
  snapTimeMs,
  TIMELINE_MAX_MS,
  timeToPx,
  TRACK_LEAD_PX,
  type SelectableItemBox,
  type SnapGuide,
  type SnapKind,
  type SnapTarget,
  type TimelineOrientation,
  type TimelineProjection,
  type TimeUnit,
} from '../../domain/timeline';

const FALLBACK_SNAP_LABEL: Partial<Record<SnapKind, string>> = {
  origin: '轴起点',
  playhead: '播放头',
  marker: '标记',
  'action-edge': '动作边',
  'cooldown-ready': '冷却就绪',
  damage: '伤害点',
  'buff-edge': '增益边',
  energy: '充能点',
  'state-edge': '状态边',
  'enemy-edge': '抗性边',
  'aura-edge': '附着边',
  grid: '刻度',
};

export function formatSnapDelta(deltaMs: number, unit: TimeUnit, fps: number): string {
  const sign = deltaMs >= 0 ? '+' : '-';
  const abs = Math.abs(Math.round(deltaMs));
  if (unit === 'frame') return `${sign}${msToFrame(abs, fps)}f`;
  if (unit === 'ms') return `${sign}${abs}ms`;
  return `${sign}${(abs / 1000).toFixed(2)}s`;
}

export function formatSnapNote(snappedTo: SnapKind, label: string | undefined, bypass: boolean): string {
  if (bypass) return '自由 1ms';
  if (snappedTo === 'exact') return '';
  const targetLabel = label || FALLBACK_SNAP_LABEL[snappedTo] || '';
  return targetLabel ? `对齐 ${targetLabel}` : '';
}

export function formatGhostTime(ms: number, unit: TimeUnit, fps: number): string {
  return formatTimelineTime(ms, unit, fps);
}

export function findDropActorAtPoint(clientX: number, clientY: number): { id: string; name: string } | undefined {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return undefined;
  for (const node of document.elementsFromPoint(clientX, clientY)) {
    const el = (node as HTMLElement).closest?.('[data-actor-lane-id]') as HTMLElement | null;
    if (el?.dataset.actorLaneId) return { id: el.dataset.actorLaneId, name: el.dataset.actorLaneName || '' };
  }
  return undefined;
}

export function clearNativeTextSelection(): void {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection?.();
  if (sel && sel.rangeCount > 0) sel.removeAllRanges();
}

export function attachAltKeyListener(onToggle: (altKey: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handle = (event: KeyboardEvent) => {
    if (event.key === 'Alt') onToggle(event.altKey);
  };
  window.addEventListener('keydown', handle);
  window.addEventListener('keyup', handle);
  return () => {
    window.removeEventListener('keydown', handle);
    window.removeEventListener('keyup', handle);
  };
}

export function clampHudPos(clientX: number, clientY: number, approxWidth = 248): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: clientX + 14, y: Math.max(10, clientY - 38) };
  return {
    x: Math.max(8, Math.min(window.innerWidth - approxWidth, clientX + 14)),
    y: Math.max(10, Math.min(window.innerHeight - 40, clientY - 38)),
  };
}

export function lookupItemRange(
  project: Project,
  projection: TimelineProjection,
  id: string,
  fallbackStartMs: number,
): { startMs: number; endMs: number } {
  for (const lane of projection.byActor.values()) {
    const action = lane.actions.find(item => item.id === id);
    if (action) return { startMs: action.timeMs, endMs: clampTimeMs(action.timeMs + Math.max(1, action.windupMs)) };
    const buff = lane.buffs.find(bar => bar.recordId === id);
    if (buff) return { startMs: buff.startMs, endMs: buff.endMs };
    const dmg = lane.damages.find(item => item.id === id);
    if (dmg) return { startMs: dmg.timeMs, endMs: dmg.timeMs };
    const energy = lane.energyItems.find(item => item.id === id);
    if (energy) return { startMs: energy.timeMs, endMs: energy.timeMs };
    const state = lane.states.find(item => item.id === id || item.overrideId === id);
    if (state) return { startMs: state.startMs, endMs: state.endMs };
  }
  const globalBuff = projection.globalBuffs.find(bar => bar.recordId === id);
  if (globalBuff) return { startMs: globalBuff.startMs, endMs: globalBuff.endMs };
  const projectBuff = project.buffs?.find(entry => entry.id === id);
  if (projectBuff) return { startMs: projectBuff.startMs, endMs: projectBuff.endMs };
  const record = project.timeline.find(entry => entry.id === id);
  if (record) return { startMs: record.timeMs, endMs: record.timeMs };
  return { startMs: fallbackStartMs, endMs: fallbackStartMs };
}

export function computeSelectionDragSpan(
  project: Project,
  projection: TimelineProjection,
  ids: readonly string[],
  fallbackStartMs: number,
  fallbackEndMs: number,
): { startMs: number; endMs: number } {
  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (const id of ids) {
    const range = lookupItemRange(project, projection, id, fallbackStartMs);
    if (range.startMs < minStart) minStart = range.startMs;
    if (range.endMs > maxEnd) maxEnd = range.endMs;
  }
  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) {
    return { startMs: fallbackStartMs, endMs: Math.max(fallbackStartMs, fallbackEndMs) };
  }
  return { startMs: minStart, endMs: Math.max(minStart, maxEnd) };
}

const SELECTABLE_BOX_EDGE_TOLERANCE_PX = 4;

export function collectSelectableBoxes(scroller: HTMLElement): SelectableItemBox[] {
  const items: SelectableItemBox[] = [];
  scroller.querySelectorAll<HTMLElement>('[data-record-id]').forEach(node => {
    const id = node.dataset.recordId;
    if (!id || id.startsWith('state:')) return;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    items.push({
      id,
      left: rect.left - SELECTABLE_BOX_EDGE_TOLERANCE_PX,
      top: rect.top - SELECTABLE_BOX_EDGE_TOLERANCE_PX,
      right: rect.right + SELECTABLE_BOX_EDGE_TOLERANCE_PX,
      bottom: rect.bottom + SELECTABLE_BOX_EDGE_TOLERANCE_PX,
    });
  });
  return items;
}

export interface CanvasSessionViewport {
  orientation: TimelineOrientation;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  targets: readonly SnapTarget[];
  gridTicksMs: readonly number[];
  scrollEl: HTMLElement | undefined;
}

export interface EdgeResizeTarget {
  event: PointerEvent;
  id: string;
  actorId?: string;
  initialStartMs: number;
  initialEndMs: number;
  minSpanMs: number;
  edge: 'start' | 'end';
}

export interface EdgeResizeRefs {
  preview: Ref<{ id: string; startMs: number; endMs: number } | null>;
  dragHud: Ref<{ text: string; x: number; y: number; snapped: boolean; bypassed: boolean } | null>;
  snapGuides: Ref<SnapGuide[]>;
}

export interface EdgeResizeHandlers {
  formatHud: (startMs: number, endMs: number, note: string) => string;
  onCommit: (nextStartMs: number, nextEndMs: number) => void;
  onMoved?: () => void;
  onCleanup?: () => void;
}

export interface EdgeResizeSessionOptions {
  target: EdgeResizeTarget;
  viewport: CanvasSessionViewport;
  refs: EdgeResizeRefs;
  handlers: EdgeResizeHandlers;
}

export function runEdgeResizeSession(options: EdgeResizeSessionOptions): () => void {
  const { event, id, actorId, initialStartMs, initialEndMs, minSpanMs, edge } = options.target;
  const { orientation, scale, timeUnit, fps, targets, gridTicksMs, scrollEl } = options.viewport;
  const { preview: previewRef, dragHud: dragHudRef, snapGuides: snapGuidesRef } = options.refs;
  const { formatHud, onCommit, onMoved, onCleanup } = options.handlers;
  event.preventDefault();
  event.stopPropagation();
  clearNativeTextSelection();
  scrollEl?.focus({ preventScroll: true });

  const initialMs = edge === 'start' ? initialStartMs : initialEndMs;
  const minMs = edge === 'start' ? 0 : Math.min(TIMELINE_MAX_MS, initialStartMs + minSpanMs);
  const maxMs = edge === 'start' ? Math.max(0, initialEndMs - minSpanMs) : TIMELINE_MAX_MS;
  const startAxis = orientation === 'horizontal' ? event.clientX : event.clientY;
  let nextStart = initialStartMs;
  let nextEnd = initialEndMs;
  let moved = false;
  let lastSnapMs: number | null = null;
  let lastClientX = event.clientX;
  let lastClientY = event.clientY;

  const applyAt = (clientX: number, clientY: number, altKey: boolean) => {
    lastClientX = clientX;
    lastClientY = clientY;
    const curAxis = orientation === 'horizontal' ? clientX : clientY;
    const raw = clampTimeMs(initialMs + ((curAxis - startAxis) / scale) * 1000);
    const snapped = snapTimeMs(raw, {
      bypass: altKey,
      unit: timeUnit,
      fps,
      scalePxPerSec: scale,
      targets,
      gridTicksMs,
      activeActorId: actorId,
      previousSnapMs: altKey ? null : lastSnapMs,
      minMs,
      maxMs,
    });
    lastSnapMs = altKey || snapped.snappedTo === 'exact' ? null : snapped.timeMs;

    nextStart = edge === 'start' ? Math.min(snapped.timeMs, initialEndMs - minSpanMs) : initialStartMs;
    nextEnd = edge === 'end' ? Math.max(snapped.timeMs, initialStartMs + minSpanMs) : initialEndMs;
    previewRef.value = { id, startMs: nextStart, endMs: nextEnd };
    snapGuidesRef.value = snapped.guides;
    const note = formatSnapNote(snapped.snappedTo, snapped.label, altKey);
    const hudPos = clampHudPos(clientX, clientY, 276);
    dragHudRef.value = {
      text: formatHud(nextStart, nextEnd, note),
      x: hudPos.x,
      y: hudPos.y,
      snapped: snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid',
      bypassed: altKey,
    };
  };

  const move = (ev: PointerEvent) => {
    ev.preventDefault();
    clearNativeTextSelection();
    const curAxis = orientation === 'horizontal' ? ev.clientX : ev.clientY;
    if (!moved && Math.abs(curAxis - startAxis) < 2) return;
    moved = true;
    applyAt(ev.clientX, ev.clientY, ev.altKey);
  };

  const detachAlt = attachAltKeyListener(altKey => { if (moved) applyAt(lastClientX, lastClientY, altKey); });

  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    detachAlt();
    previewRef.value = null;
    dragHudRef.value = null;
    snapGuidesRef.value = [];
    onCleanup?.();
  };

  const end = () => {
    const finalStart = nextStart;
    const finalEnd = nextEnd;
    const didMove = moved;
    cleanup();
    if (didMove) {
      onMoved?.();
      if (finalStart !== initialStartMs || finalEnd !== initialEndMs) onCommit(finalStart, finalEnd);
    }
  };

  const cancel = () => { cleanup(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
  return cleanup;
}

export interface PlayheadScrubTarget {
  event: PointerEvent;
  container: HTMLElement;
  captureTarget?: HTMLElement;
  immediate?: boolean;
}

export interface PlayheadScrubRefs {
  dragHud: Ref<{ text: string; x: number; y: number; snapped: boolean; bypassed: boolean } | null>;
  snapGuides: Ref<SnapGuide[]>;
  rulerGhost?: Ref<{ posPx: number; label: string; snapped?: boolean } | null>;
}

export interface PlayheadScrubHandlers {
  onSeek: (ms: number) => void;
  onEndWithoutDrag?: (ev: PointerEvent) => void;
  onCleanup?: () => void;
}

export interface PlayheadScrubSessionOptions {
  target: PlayheadScrubTarget;
  viewport: CanvasSessionViewport;
  refs: PlayheadScrubRefs;
  handlers: PlayheadScrubHandlers;
}

export function runPlayheadScrubSession(options: PlayheadScrubSessionOptions): () => void {
  const { event, container, captureTarget, immediate = true } = options.target;
  const { orientation, scale, timeUnit, fps, targets, gridTicksMs, scrollEl } = options.viewport;
  const { dragHud: dragHudRef, snapGuides: snapGuidesRef, rulerGhost: rulerGhostRef } = options.refs;
  const { onSeek, onEndWithoutDrag, onCleanup } = options.handlers;
  event.preventDefault();
  clearNativeTextSelection();
  scrollEl?.focus({ preventScroll: true });
  captureTarget?.setPointerCapture(event.pointerId);

  const startAxis = orientation === 'horizontal' ? event.clientX : event.clientY;
  let moved = immediate;
  let lastSnapMs: number | null = null;
  let lastClientX = event.clientX;
  let lastClientY = event.clientY;

  const applyAt = (clientX: number, clientY: number, altKey: boolean) => {
    lastClientX = clientX;
    lastClientY = clientY;
    const rect = container.getBoundingClientRect();
    const offset = orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top;
    const raw = pxToTime(offset, scale, TRACK_LEAD_PX);
    const snapped = snapTimeMs(raw, {
      bypass: altKey,
      unit: timeUnit,
      fps,
      scalePxPerSec: scale,
      targets,
      gridTicksMs,
      previousSnapMs: altKey ? null : lastSnapMs,
    });
    lastSnapMs = altKey || snapped.snappedTo === 'exact' ? null : snapped.timeMs;
    onSeek(snapped.timeMs);
    snapGuidesRef.value = snapped.guides;

    const isSemanticSnap = snapped.snappedTo !== 'exact' && snapped.snappedTo !== 'grid';
    const note = formatSnapNote(snapped.snappedTo, snapped.label, altKey);
    const primary = formatTimelineTime(snapped.timeMs, timeUnit, fps);
    if (rulerGhostRef) {
      rulerGhostRef.value = {
        posPx: timeToPx(snapped.timeMs, scale, TRACK_LEAD_PX),
        label: note ? `${primary} ${note}` : formatGhostTime(snapped.timeMs, timeUnit, fps),
        snapped: isSemanticSnap,
      };
    }
    const hudPos = clampHudPos(clientX, clientY, 240);
    dragHudRef.value = {
      text: note ? `${primary} ${note}` : primary,
      x: hudPos.x,
      y: hudPos.y,
      snapped: isSemanticSnap,
      bypassed: altKey,
    };
  };

  const move = (ev: PointerEvent) => {
    const curAxis = orientation === 'horizontal' ? ev.clientX : ev.clientY;
    if (!moved && Math.abs(curAxis - startAxis) < 3) return;
    moved = true;
    ev.preventDefault();
    clearNativeTextSelection();
    applyAt(ev.clientX, ev.clientY, ev.altKey);
  };

  const detachAlt = attachAltKeyListener(altKey => { if (moved) applyAt(lastClientX, lastClientY, altKey); });

  const listenTarget: EventTarget = captureTarget ?? window;
  const cleanup = () => {
    listenTarget.removeEventListener('pointermove', move as EventListener);
    listenTarget.removeEventListener('pointerup', end as EventListener);
    listenTarget.removeEventListener('pointercancel', cancel as EventListener);
    detachAlt();
    dragHudRef.value = null;
    snapGuidesRef.value = [];
    if (rulerGhostRef) rulerGhostRef.value = null;
    onCleanup?.();
  };

  const end = (ev: PointerEvent) => {
    const didMove = moved;
    cleanup();
    if (!didMove) onEndWithoutDrag?.(ev);
  };

  const cancel = () => { cleanup(); };
  if (immediate) applyAt(event.clientX, event.clientY, event.altKey);
  listenTarget.addEventListener('pointermove', move as EventListener);
  listenTarget.addEventListener('pointerup', end as EventListener, { once: true });
  listenTarget.addEventListener('pointercancel', cancel as EventListener, { once: true });
  return cleanup;
}
