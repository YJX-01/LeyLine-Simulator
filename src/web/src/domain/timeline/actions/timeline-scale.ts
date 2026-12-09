export const TIMELINE_MAX_MS = 3600000;
export const MIN_FPS = 1;
export const MAX_FPS = 1000;
export const DEFAULT_FPS = 60;
export const MIN_SCALE_PX = 24;
export const MAX_SCALE_PX = 240;
export const DEFAULT_SCALE_PX = 72;

export type TimeUnit = 's' | 'ms' | 'frame';
export type TimelineOrientation = 'horizontal' | 'vertical';

export interface RulerTick {
  timeMs: number;
  label: string;
  major: boolean;
}

export type SnapKind = 'playhead' | 'action-edge' | 'marker' | 'grid' | 'exact';

export interface SnapOptions {
  enabled: boolean;
  bypass?: boolean;
  unit: TimeUnit;
  fps: number;
  scalePxPerSec: number;
  playheadMs: number;
  actionEdgesMs: readonly number[];
  markersMs?: readonly number[];
  thresholdPx?: number;
}

export interface SnapResult {
  timeMs: number;
  snappedTo: SnapKind;
}

export function clampTimeMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.min(TIMELINE_MAX_MS, Math.round(ms)));
}

export function clampFps(fps: number): number {
  if (!Number.isFinite(fps)) return DEFAULT_FPS;
  return Math.max(MIN_FPS, Math.min(MAX_FPS, Math.round(fps)));
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return DEFAULT_SCALE_PX;
  return Math.max(MIN_SCALE_PX, Math.min(MAX_SCALE_PX, Math.round(scale)));
}

export function msToFrame(ms: number, fps: number): number {
  return Math.round(clampTimeMs(ms) * clampFps(fps) / 1000);
}

export function frameToMs(frame: number, fps: number): number {
  if (!Number.isFinite(frame)) return 0;
  return clampTimeMs(Math.round(frame * 1000 / clampFps(fps)));
}

export function stepMsForNavigation(unit: TimeUnit, fps: number, large: boolean): number {
  if (large) return 1000;
  if (unit === 'ms') return 10;
  return Math.max(1, Math.round(1000 / clampFps(fps)));
}

export function formatTimelineTime(ms: number, unit: TimeUnit, fps: number): string {
  const safe = clampTimeMs(ms);
  if (unit === 'ms') return `${safe}ms`;
  if (unit === 'frame') return `${msToFrame(safe, fps)}f`;
  return `${(safe / 1000).toFixed(2)}s`;
}

export function formatRulerTick(ms: number, unit: TimeUnit, fps: number): string {
  const safe = clampTimeMs(ms);
  if (unit === 'ms') return `${safe}ms`;
  if (unit === 'frame') return `${msToFrame(safe, fps)}f`;
  const seconds = safe / 1000;
  return Number.isInteger(seconds) ? `${seconds}s` : `${seconds.toFixed(1)}s`;
}

export function formatHoverTime(ms: number, fps: number): string {
  const safe = clampTimeMs(ms);
  return `${(safe / 1000).toFixed(2)}s (${safe}ms / ${msToFrame(safe, fps)}f)`;
}

export function formatCursorInputValue(ms: number, unit: TimeUnit, fps: number): string {
  const safe = clampTimeMs(ms);
  if (unit === 'ms') return String(safe);
  if (unit === 'frame') return String(msToFrame(safe, fps));
  return (safe / 1000).toFixed(2);
}

export function parseCursorInputValue(value: number, unit: TimeUnit, fps: number): number {
  if (!Number.isFinite(value)) return 0;
  if (unit === 'ms') return clampTimeMs(value);
  if (unit === 'frame') return frameToMs(value, fps);
  return clampTimeMs(Math.round(value * 1000));
}

export function cursorInputStep(unit: TimeUnit): string {
  if (unit === 's') return '0.01';
  if (unit === 'ms') return '10';
  return '1';
}

export function buildRulerTicks(durationMs: number, scalePxPerSec: number, unit: TimeUnit, fps: number): RulerTick[] {
  const safeDuration = Math.max(1000, clampTimeMs(durationMs));
  const safeScale = clampScale(scalePxPerSec);
  const majorStepMs = safeScale >= 120 ? 1000 : safeScale >= 56 ? 1000 : safeScale >= 34 ? 2000 : 5000;
  const minorStepMs = safeScale >= 120 ? 250 : safeScale >= 72 ? 500 : majorStepMs;
  const ticks: RulerTick[] = [];
  for (let t = 0; t <= safeDuration; t += minorStepMs) {
    const major = t % majorStepMs === 0;
    ticks.push({
      timeMs: t,
      label: major ? formatRulerTick(t, unit, fps) : '',
      major,
    });
  }
  return ticks;
}

export function snapGridMs(rawMs: number, unit: TimeUnit, fps: number, scalePxPerSec: number): number {
  const safe = clampTimeMs(rawMs);
  if (unit === 'frame') {
    const safeFps = clampFps(fps);
    const frame = Math.round(safe * safeFps / 1000);
    return frameToMs(frame, safeFps);
  }
  if (unit === 'ms') {
    return clampTimeMs(Math.round(safe / 10) * 10);
  }
  const step = scalePxPerSec >= 130 ? 50 : scalePxPerSec >= 60 ? 100 : 250;
  return clampTimeMs(Math.round(safe / step) * step);
}

export function snapTimeMs(rawMs: number, options: SnapOptions): SnapResult {
  const exact = clampTimeMs(rawMs);
  if (!options.enabled || options.bypass) {
    return { timeMs: exact, snappedTo: 'exact' };
  }
  const thresholdPx = options.thresholdPx ?? 8;
  const thresholdMs = Math.max(12, Math.round(thresholdPx / clampScale(options.scalePxPerSec) * 1000));

  if (Math.abs(exact - options.playheadMs) <= thresholdMs) {
    return { timeMs: clampTimeMs(options.playheadMs), snappedTo: 'playhead' };
  }

  let bestEdge: number | undefined;
  let bestEdgeDist = thresholdMs + 1;
  for (const edge of options.actionEdgesMs) {
    const dist = Math.abs(exact - edge);
    if (dist < bestEdgeDist) {
      bestEdgeDist = dist;
      bestEdge = edge;
    }
  }
  if (bestEdge !== undefined) {
    return { timeMs: clampTimeMs(bestEdge), snappedTo: 'action-edge' };
  }

  if (options.markersMs?.length) {
    let bestMarker: number | undefined;
    let bestMarkerDist = thresholdMs + 1;
    for (const marker of options.markersMs) {
      const dist = Math.abs(exact - marker);
      if (dist < bestMarkerDist) {
        bestMarkerDist = dist;
        bestMarker = marker;
      }
    }
    if (bestMarker !== undefined) {
      return { timeMs: clampTimeMs(bestMarker), snappedTo: 'marker' };
    }
  }

  return {
    timeMs: snapGridMs(exact, options.unit, options.fps, options.scalePxPerSec),
    snappedTo: 'grid',
  };
}

export function zoomScrollOffset(
  anchorMs: number,
  oldScale: number,
  newScale: number,
  currentScroll: number,
  viewportSize: number,
): number {
  const safeOld = clampScale(oldScale);
  const safeNew = clampScale(newScale);
  const anchorOldPx = anchorMs / 1000 * safeOld;
  const anchorNewPx = anchorMs / 1000 * safeNew;
  const screenOffset = anchorOldPx - currentScroll;
  const clampedOffset = Math.max(0, Math.min(viewportSize, screenOffset));
  return Math.max(0, Math.round(anchorNewPx - clampedOffset));
}

export function fitScaleForDuration(durationMs: number, viewportSize: number): number {
  const seconds = Math.max(5, clampTimeMs(durationMs) / 1000);
  const usable = Math.max(240, viewportSize - 48);
  return clampScale(usable / seconds);
}
