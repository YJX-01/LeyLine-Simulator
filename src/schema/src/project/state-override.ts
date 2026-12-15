import { z } from 'zod';
import { idSchema, millisecondsSchema } from '../common/values';
import { calculationValueSchema } from '../calculation/values';

export const stateOverrideSchema = z.object({
  id: idSchema,
  actor: idSchema,
  stateKey: idSchema,
  startMs: millisecondsSchema,
  endMs: millisecondsSchema.optional(),
  value: calculationValueSchema,
}).strict().refine(
  entry => entry.endMs === undefined || entry.endMs > entry.startMs,
  '状态覆写区间必须为非空左闭右开区间。',
);

export type StateOverride = z.infer<typeof stateOverrideSchema>;

export interface ResolvedStateOverrideSpan {
  override: StateOverride;
  kind: 'point' | 'interval';
  startMs: number;
  endMs: number;
  openEnded: boolean;
}

interface StateOverrideProject {
  candidate: { actors: { id: string }[] };
  stateOverrides?: StateOverride[];
}

/** Validate manual state overrides (interval or point keyframes) per actor and state key. */
export function validateStateOverrides(project: StateOverrideProject, context: z.RefinementCtx): void {
  const actors = new Set(project.candidate.actors.map(actor => actor.id));
  const ids = new Set<string>();
  const groups = new Map<string, { entry: StateOverride; index: number }[]>();

  for (const [index, entry] of (project.stateOverrides ?? []).entries()) {
    if (ids.has(entry.id)) {
      context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'id'], message: '状态覆写标识重复。' });
    }
    ids.add(entry.id);
    if (!actors.has(entry.actor)) {
      context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'actor'], message: '状态覆写引用的队员不存在。' });
    }
    const key = JSON.stringify([entry.actor, entry.stateKey]);
    const list = groups.get(key) ?? [];
    list.push({ entry, index });
    groups.set(key, list);
  }

  for (const list of groups.values()) {
    list.sort((a, b) => a.entry.startMs - b.entry.startMs || (a.entry.endMs ?? a.entry.startMs) - (b.entry.endMs ?? b.entry.startMs));
    let prevStart = -1;
    let prevIntervalEnd = -1;
    for (const { entry, index } of list) {
      if (entry.startMs === prevStart) {
        context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'startMs'], message: '同一队员、同一状态在相同起点不能重复覆写。' });
      }
      if (entry.startMs < prevIntervalEnd) {
        context.addIssue({ code: 'custom', path: ['stateOverrides', index], message: '同一队员、同一状态的覆写区间不能重叠。' });
      }
      prevStart = entry.startMs;
      if (entry.endMs !== undefined && entry.endMs > prevIntervalEnd) {
        prevIntervalEnd = entry.endMs;
      }
    }
  }
}

/**
 * Expand manual overrides into non-overlapping half-open spans `[startMs, endMs)`.
 * Point overrides (`endMs === undefined`) stay active until the next override for the same `(actor, stateKey)`
 * or until `horizonMs` (whichever comes first).
 */
export function resolveStateOverrideSpans(
  overrides: readonly StateOverride[],
  horizonMs: number,
): ResolvedStateOverrideSpan[] {
  const groups = new Map<string, StateOverride[]>();
  for (const entry of overrides) {
    const key = JSON.stringify([entry.actor, entry.stateKey]);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }

  const resolved: ResolvedStateOverrideSpan[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.startMs - b.startMs || (a.endMs ?? a.startMs) - (b.endMs ?? b.startMs));
    for (let i = 0; i < list.length; i++) {
      const current = list[i];
      if (current.endMs !== undefined) {
        resolved.push({
          override: current,
          kind: 'interval',
          startMs: current.startMs,
          endMs: current.endMs,
          openEnded: false,
        });
      } else {
        const next = list[i + 1];
        const openEnded = !next;
        const endMs = next
          ? Math.max(current.startMs + 1, next.startMs)
          : Math.max(current.startMs + 1, horizonMs);
        resolved.push({
          override: current,
          kind: 'point',
          startMs: current.startMs,
          endMs,
          openEnded,
        });
      }
    }
  }
  return resolved;
}
