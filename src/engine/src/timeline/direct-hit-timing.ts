import type { HitlagDeclaration, TimingSource } from '@leyline/schema';
import type { MergedActionSpec } from '../calculation/project/action-resolution';
import { framesToMs, type ResolvedActionTiming } from './generic-timing';

export function resolveHitlagExtension(
  _hitlag: HitlagDeclaration | null | undefined,
  _fps = 60,
): { ms: number; unmeasured: boolean } {
  return { ms: 0, unmeasured: false };
}

export interface DirectHitTiming {
  hitId: string;
  ordinal: number;
  offsetMs: number;
  timingSource: TimingSource;
}

export function declaredHitTimings(
  spec: MergedActionSpec,
  timing: ResolvedActionTiming,
  durationMs: number,
): DirectHitTiming[] {
  let cursor = 0;
  return spec.hits.flatMap(hit => hit.offsetsMs.map((offset, ordinal) => {
    const frame = spec.frames?.lands?.[cursor] ?? (cursor === 0 ? spec.frames?.hit : undefined);
    cursor++;
    const measured = offset ?? (typeof frame === 'number' ? framesToMs(frame, timing.fps) : undefined);
    const fallback = (timing.genericHitOffsetMs ?? Math.round(durationMs / 2)) + ordinal * 120;
    return {
      hitId: hit.hitId,
      ordinal,
      offsetMs: Math.max(0, Math.round(measured ?? fallback)),
      timingSource: measured === undefined ? 'estimated' : 'measured',
    };
  }));
}
