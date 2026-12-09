import type { ActionKind, Project } from '@leyline/schema';

export { resolveHitlagExtension } from '../../timeline/direct-hit-timing';

export interface ActorHitlagExtension {
  actorId: string;
  atMs: number;
  extensionMs: number;
}

/**
 * Extend a character-clock interval end timestamp by all non-deployable melee hitlag pauses
 * experienced by `actorId` while the interval is active (`startMs <= atMs < currentEndMs`).
 */
export function extendEndByActorHitlag(
  startMs: number,
  baseEndMs: number,
  until: number,
  actorId: string | undefined,
  extensions: readonly ActorHitlagExtension[] | undefined,
): number {
  let end = Math.min(until, baseEndMs);
  if (!actorId || !extensions?.length || end >= 3600001) return end;
  for (const ext of extensions) {
    if (ext.actorId !== actorId) continue;
    if (ext.atMs < startMs) continue;
    if (ext.atMs >= end) break;
    end = Math.min(until, end + ext.extensionMs);
  }
  return end;
}

type HitlagWorld = Pick<Project, 'candidate' | 'timeline' | 'actionStates' | 'timing'>;

/**
 * Hitlag extension coupling has been removed from the timeline hot path.
 * Kept as a no-op stub until Phase 4B removes the remaining project/cast-windows call sites.
 */
export function collectActorHitlagExtensions(
  _world: HitlagWorld,
  _rejected: ReadonlySet<string> = new Set(),
  _readSpeed?: (record: Project['timeline'][number], kind: ActionKind) => number,
): ActorHitlagExtension[] {
  return [];
}
