export const TIMELINE_MAX_MS = 3600000;
export const MIN_FPS = 1;
export const MAX_FPS = 1000;
export const DEFAULT_FPS = 60;
export const MIN_SCALE_PX = 24;
export const MAX_SCALE_PX = 240;
export const DEFAULT_SCALE_PX = 72;
export const TRACK_LEAD_PX = 14;

export type TimeUnit = 's' | 'ms' | 'frame';
export type TimelineOrientation = 'horizontal' | 'vertical';
export type RulerTickKind = 'major' | 'medium' | 'minor';

export interface RulerTick {
  timeMs: number;
  posPx: number;
  label: string;
  major: boolean;
  kind: RulerTickKind;
}

export interface RulerSpec {
  majorStepMs: number;
  minorStepMs: number;
  mediumEvery: number;
  majorEvery: number;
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

export function timeToPx(ms: number, scalePxPerSec: number, leadPx = TRACK_LEAD_PX): number {
  return leadPx + Math.round((clampTimeMs(ms) * clampScale(scalePxPerSec)) / 1000);
}

export function spanToPx(ms: number, scalePxPerSec: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.round((ms * clampScale(scalePxPerSec)) / 1000);
}

export function pxToTime(offsetPx: number, scalePxPerSec: number, leadPx = TRACK_LEAD_PX): number {
  if (!Number.isFinite(offsetPx)) return 0;
  return clampTimeMs(((offsetPx - leadPx) * 1000) / clampScale(scalePxPerSec));
}

export function msToFrame(ms: number, fps: number): number {
  return Math.round((clampTimeMs(ms) * clampFps(fps)) / 1000);
}

export function frameToMs(frame: number, fps: number): number {
  if (!Number.isFinite(frame)) return 0;
  return clampTimeMs(Math.round((frame * 1000) / clampFps(fps)));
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

export function formatRulerTick(ms: number, unit: TimeUnit, fps: number, majorStepMs = 1000): string {
  const safe = clampTimeMs(ms);
  if (unit === 'ms') return `${safe}ms`;
  if (unit === 'frame') return `${msToFrame(safe, fps)}f`;
  const seconds = safe / 1000;
  if (Number.isInteger(seconds)) return `${seconds}s`;
  if (majorStepMs < 100) return `${Number(seconds.toFixed(2))}s`;
  return `${Number(seconds.toFixed(2))}s`;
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

interface MsStepCandidate {
  majorMs: number;
  subdivisions: readonly number[];
}

const MS_STEP_CANDIDATES: readonly MsStepCandidate[] = [
  { majorMs: 250, subdivisions: [5, 1] },
  { majorMs: 500, subdivisions: [5, 2, 1] },
  { majorMs: 1000, subdivisions: [10, 5, 4, 2, 1] },
  { majorMs: 2000, subdivisions: [8, 4, 2, 1] },
  { majorMs: 5000, subdivisions: [5, 2, 1] },
  { majorMs: 10000, subdivisions: [10, 5, 2, 1] },
  { majorMs: 15000, subdivisions: [3, 1] },
  { majorMs: 30000, subdivisions: [6, 3, 2, 1] },
  { majorMs: 60000, subdivisions: [6, 4, 2, 1] },
  { majorMs: 120000, subdivisions: [4, 2, 1] },
  { majorMs: 300000, subdivisions: [5, 1] },
];

function minMajorSpacingPx(unit: TimeUnit, orientation: TimelineOrientation, durationMs: number, fps: number): number {
  if (orientation === 'vertical') return 42;
  const maxLabel = formatRulerTick(durationMs, unit, fps, 1000);
  const estimatedWidth = maxLabel.length * 8 + 20;
  if (unit === 'ms') return Math.max(84, estimatedWidth);
  if (unit === 'frame') return Math.max(72, estimatedWidth);
  return Math.max(66, estimatedWidth);
}

function chooseDivisor(majorStep: number, majorPx: number, candidates: readonly number[], minMinorPx: number): number {
  for (const div of candidates) {
    if (div <= 1) continue;
    if (majorStep % div !== 0) continue;
    if (majorPx / div >= minMinorPx) return div;
  }
  return 1;
}

function buildFrameStepCandidates(fps: number): number[] {
  const base = [1, 2, 5, 10, 15, 20, 30, 60, 120, 150, 240, 300, 600, 1200, 1800, 3600, 7200, 18000, 36000];
  const extras = [
    Math.round(fps / 4),
    Math.round(fps / 2),
    fps,
    fps * 2,
    fps * 5,
    fps * 10,
    fps * 30,
    fps * 60,
  ].filter(v => v >= 1);
  return [...new Set([...base, ...extras])].sort((a, b) => a - b);
}

function frameSubdivisionCandidates(stepFrames: number): number[] {
  const divs = [10, 8, 6, 5, 4, 3, 2];
  return divs.filter(d => stepFrames % d === 0);
}

export function buildRulerTicks(
  durationMs: number,
  scalePxPerSec: number,
  unit: TimeUnit,
  fps: number,
  orientation: TimelineOrientation = 'horizontal',
  leadPx = TRACK_LEAD_PX,
): RulerTick[] {
  const safeDuration = Math.max(1000, clampTimeMs(durationMs));
  const safeScale = clampScale(scalePxPerSec);
  const safeFps = clampFps(fps);
  const minMajorPx = minMajorSpacingPx(unit, orientation, safeDuration, safeFps);
  const minMinorPx = orientation === 'vertical' ? 12 : 10;

  const ticks: RulerTick[] = [];

  if (unit === 'frame') {
    const candidates = buildFrameStepCandidates(safeFps);
    const majorFrames = candidates.find(frames => (frames / safeFps) * safeScale >= minMajorPx)
      ?? candidates[candidates.length - 1];
    const majorPx = (majorFrames / safeFps) * safeScale;
    const subDiv = chooseDivisor(majorFrames, majorPx, frameSubdivisionCandidates(majorFrames), minMinorPx);
    const minorFrames = Math.max(1, Math.round(majorFrames / subDiv));
    const majorEvery = Math.max(1, Math.round(majorFrames / minorFrames));
    const mediumEvery = majorEvery % 2 === 0 && majorEvery >= 4 ? majorEvery / 2 : 0;
    const totalFrames = Math.ceil((safeDuration * safeFps) / 1000);

    for (let idx = 0; ; idx++) {
      const frame = idx * minorFrames;
      const timeMs = Math.round((frame * 1000) / safeFps);
      if (timeMs > safeDuration && frame > totalFrames) break;
      if (timeMs > safeDuration) break;
      const major = idx % majorEvery === 0;
      const medium = !major && mediumEvery > 0 && idx % mediumEvery === 0;
      ticks.push({
        timeMs,
        posPx: timeToPx(timeMs, safeScale, leadPx),
        label: major ? `${frame}f` : '',
        major,
        kind: major ? 'major' : medium ? 'medium' : 'minor',
      });
    }
    return ticks;
  }

  const chosen = MS_STEP_CANDIDATES.find(item => (item.majorMs / 1000) * safeScale >= minMajorPx)
    ?? MS_STEP_CANDIDATES[MS_STEP_CANDIDATES.length - 1];
  const majorPx = (chosen.majorMs / 1000) * safeScale;
  const subDiv = chooseDivisor(chosen.majorMs, majorPx, chosen.subdivisions, minMinorPx);
  const minorStepMs = chosen.majorMs / subDiv;
  const majorEvery = subDiv;
  const mediumEvery = majorEvery % 2 === 0 && majorEvery >= 4 ? majorEvery / 2 : 0;

  const totalSteps = Math.floor(safeDuration / minorStepMs);
  for (let idx = 0; idx <= totalSteps; idx++) {
    const timeMs = Math.round(idx * minorStepMs);
    const major = idx % majorEvery === 0;
    const medium = !major && mediumEvery > 0 && idx % mediumEvery === 0;
    ticks.push({
      timeMs,
      posPx: timeToPx(timeMs, safeScale, leadPx),
      label: major ? formatRulerTick(timeMs, unit, safeFps, chosen.majorMs) : '',
      major,
      kind: major ? 'major' : medium ? 'medium' : 'minor',
    });
  }
  return ticks;
}

export function snapGridMs(rawMs: number, unit: TimeUnit, fps: number, scalePxPerSec: number): number {
  const safe = clampTimeMs(rawMs);
  if (unit === 'frame') {
    const safeFps = clampFps(fps);
    const frame = Math.round((safe * safeFps) / 1000);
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
  const thresholdMs = Math.max(12, Math.round((thresholdPx / clampScale(options.scalePxPerSec)) * 1000));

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
  const anchorOldPx = (anchorMs / 1000) * safeOld;
  const anchorNewPx = (anchorMs / 1000) * safeNew;
  const screenOffset = anchorOldPx - currentScroll;
  const clampedOffset = Math.max(0, Math.min(viewportSize, screenOffset));
  return Math.max(0, Math.round(anchorNewPx - clampedOffset));
}

export function zoomScrollOffsetForAnchor(
  anchorMs: number,
  newScale: number,
  viewportOffsetPx: number,
  leadPx = TRACK_LEAD_PX,
): number {
  const anchorNewPx = timeToPx(anchorMs, newScale, leadPx);
  return Math.max(0, Math.round(anchorNewPx - viewportOffsetPx));
}

export function fitScaleForDuration(durationMs: number, viewportSize: number): number {
  const seconds = Math.max(5, clampTimeMs(durationMs) / 1000);
  const usable = Math.max(240, viewportSize - 48);
  return clampScale(usable / seconds);
}
