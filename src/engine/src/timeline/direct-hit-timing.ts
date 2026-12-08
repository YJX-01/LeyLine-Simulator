import type { HitlagDeclaration, TimingSource } from '@leyline/schema';
import type { MergedActionSpec } from '../calculation/project/action-resolution';
import { framesToMs, type ResolvedActionTiming } from './generic-timing';

export function resolveHitlagExtension(
  hitlag: HitlagDeclaration | null | undefined,
  fps: number,
): { ms: number; unmeasured: boolean } {
  if (!hitlag || hitlag.deployable || hitlag.canBeDefenseHalted === false) return { ms: 0, unmeasured: false };
  if (hitlag.canBeDefenseHalted === null || hitlag.haltFrames === null || hitlag.factor === null) return { ms: 0, unmeasured: true };
  if (hitlag.haltFrames <= 0 || hitlag.factor >= 1) return { ms: 0, unmeasured: false };
  return {
    ms: Math.max(0, Math.round(hitlag.haltFrames * (1 - hitlag.factor) * 1000 / Math.max(1, fps))),
    unmeasured: false,
  };
}

export interface DirectHitTiming {
  hitId: string;
  ordinal: number;
  offsetMs: number;
  timingSource: TimingSource;
  hitlag: HitlagDeclaration | null;
}

export function declaredHitTimings(spec: MergedActionSpec, timing: ResolvedActionTiming, speed: number, durationMs: number): DirectHitTiming[] {
  let cursor = 0;
  return spec.hits.flatMap(hit => hit.offsetsMs.map((offset, ordinal) => {
    const frame = spec.frames?.lands?.[cursor] ?? (cursor === 0 ? spec.frames?.hit : undefined);
    cursor++;
    const measured = offset ?? (typeof frame === 'number' ? framesToMs(frame, timing.fps) : undefined);
    const fallback = (timing.genericHitOffsetMs ?? Math.round(durationMs / 2)) + ordinal * 120;
    return { hitId: hit.hitId, ordinal, offsetMs: Math.max(0, Math.round((measured ?? fallback) / speed)),
      timingSource: measured === undefined ? 'estimated' : 'measured', hitlag: hit.hitlag ?? timing.hitlag };
  }));
}

/** Hits at one character-clock offset all land before their combined pause shifts later offsets. */
export function timeDirectHits(entries: DirectHitTiming[], startMs: number, fps: number, enabled: boolean, cancelMs: number) {
  let totalHitlagMs = 0, cancelHitlagMs = 0, priorLag = 0, lastOffset = -1, unmeasured = false;
  const slots = entries.sort((a, b) => a.offsetMs - b.offsetMs).map(entry => {
    if (entry.offsetMs !== lastOffset) {
      priorLag = totalHitlagMs;
      lastOffset = entry.offsetMs;
    }
    const landTimeMs = Math.min(3600000, startMs + entry.offsetMs + (entry.hitlag?.deployable ? 0 : priorLag));
    const lag = resolveHitlagExtension(enabled ? entry.hitlag : null, fps);
    totalHitlagMs += lag.ms;
    if (entry.offsetMs <= cancelMs) cancelHitlagMs += lag.ms;
    unmeasured ||= lag.unmeasured;
    return { ...entry, landTimeMs, extensionMs: lag.ms, slotKey: `hit:${entry.hitId}` };
  });
  return { slots, totalHitlagMs, cancelHitlagMs, unmeasured };
}
