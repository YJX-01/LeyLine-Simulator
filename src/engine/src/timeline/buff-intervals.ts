import {
  definitionKey,
  type CalculationBundle,
  type EffectDefinition,
  type Project,
  type TimelineBuff,
} from '@leyline/schema';
import { clonePlain } from '../calculation/project/project-primitives';
import { stackChoice } from '../calculation/runtime/condition-presets';

const buffLaneKey = (entry: Pick<TimelineBuff, 'actorId' | 'buff' | 'recipientId'>): string => {
  const buffKey = definitionKey(entry.buff);
  const recipient = entry.recipientId ?? '';
  return `${entry.actorId.length}:${entry.actorId}|${buffKey.length}:${buffKey}|${recipient}`;
};

function compareTimelineBuffs(a: TimelineBuff, b: TimelineBuff): number {
  return a.startMs - b.startMs;
}

function normalizeTimelineBuff(entry: TimelineBuff): TimelineBuff {
  const clonedFacts = entry.facts && Object.keys(entry.facts).length > 0
    ? clonePlain(entry.facts)
    : undefined;
  return {
    id: entry.id,
    actorId: entry.actorId,
    buff: { namespace: entry.buff.namespace, id: entry.buff.id },
    startMs: entry.startMs,
    endMs: entry.endMs,
    ...(entry.parentId !== undefined ? { parentId: entry.parentId } : {}),
    ...(entry.recipientId !== undefined ? { recipientId: entry.recipientId } : {}),
    ...(entry.disabled === true ? { disabled: true } : {}),
    ...(entry.stacks !== undefined && entry.stacks >= 1 ? { stacks: entry.stacks } : {}),
    ...(clonedFacts ? { facts: clonedFacts } : {}),
  };
}

function collectUsedIds(project: Project, extraId?: string): Set<string> {
  const usedIds = new Set<string>();
  for (const record of project.timeline) usedIds.add(record.id);
  for (const item of project.buffs ?? []) usedIds.add(item.id);
  for (const item of project.stateOverrides ?? []) usedIds.add(item.id);
  if (extraId !== undefined) usedIds.add(extraId);
  return usedIds;
}

function allocateBuffId(usedIds: Set<string>): string {
  let index = 1;
  while (usedIds.has(`buff-${index}`)) index++;
  const id = `buff-${index}`;
  usedIds.add(id);
  return id;
}

/**
 * Determine whether any effect grant in a buff group uses multi-instance additive stacking
 * (`policy === 'add' && maxStacks > 1`) without an existing `facts`-based stack control.
 */
export function isMultiInstanceAdditiveBuff(
  grants: readonly { effect: EffectDefinition; entity: { calculation: { bundle: CalculationBundle } } }[],
  ownerId?: string,
): { multi: true; maxStacks: number } | { multi: false } {
  let maxStacks = 0;
  for (const grant of grants) {
    const { effect, entity } = grant;
    if (effect.stacking.policy !== 'add' || effect.stacking.maxStacks <= 1) continue;
    const bundle = entity.calculation.bundle;
    if (stackChoice(effect.value, bundle, ownerId) ?? stackChoice(effect.predicate, bundle, ownerId)) {
      continue;
    }
    if (effect.stacking.maxStacks > maxStacks) {
      maxStacks = effect.stacking.maxStacks;
    }
  }
  return maxStacks > 1 ? { multi: true, maxStacks } : { multi: false };
}

/**
 * Insert `[entry.startMs, entry.endMs)` into `project.buffs`, clipping or splitting all overlapping
 * entries (including `disabled: true` entries) sharing `(actorId, definitionKey(buff), recipientId ?? '')`.
 *
 * When an entry is split around the inserted interval, the left segment retains its original `id`
 * and `parentId`, while the right tail gets a fresh non-colliding `buff-N` ID and omits `parentId`.
 */
export function upsertTimelineBuffInterval(project: Project, entry: TimelineBuff): TimelineBuff {
  if (entry.endMs <= entry.startMs) {
    throw new Error('增益区间必须为非空左闭右开区间。');
  }
  const normalized = normalizeTimelineBuff(entry);
  const existing = project.buffs ?? [];
  const usedIds = collectUsedIds(project, normalized.id);
  const targetKey = buffLaneKey(normalized);
  const newStart = normalized.startMs;
  const newEnd = normalized.endMs;
  const next: TimelineBuff[] = [];

  for (const ex of existing) {
    if (ex.id === normalized.id) continue;
    if (buffLaneKey(ex) !== targetKey) {
      next.push(ex);
      continue;
    }
    if (ex.endMs <= newStart || ex.startMs >= newEnd) {
      next.push(ex);
      continue;
    }
    if (ex.startMs < newStart && ex.endMs > newEnd) {
      next.push(normalizeTimelineBuff({ ...ex, endMs: newStart }));
      const rightTail = normalizeTimelineBuff({
        ...ex,
        id: allocateBuffId(usedIds),
        startMs: newEnd,
        endMs: ex.endMs,
      });
      delete rightTail.parentId;
      next.push(rightTail);
      continue;
    }
    if (ex.startMs < newStart) {
      next.push(normalizeTimelineBuff({ ...ex, endMs: newStart }));
      continue;
    }
    if (ex.endMs > newEnd) {
      next.push(normalizeTimelineBuff({ ...ex, startMs: newEnd }));
    }
  }

  next.push(normalized);
  next.sort(compareTimelineBuffs);
  project.buffs = next;
  return normalized;
}

/**
 * Split an existing `TimelineBuff` interval at `splitMs` into a left segment (retaining `id` and `parentId`)
 * and a fresh right tail (omitting `parentId`, copying `facts`, `stacks`, and `disabled`).
 *
 * When `options.recipientId` is provided, it must reference an actor in `project.candidate.actors`;
 * the right tail is routed through `upsertTimelineBuffInterval` so switching recipient clips destination overlaps.
 */
export function splitTimelineBuffInterval(
  project: Project,
  id: string,
  splitMs: number,
  options?: { recipientId?: string },
): TimelineBuff | null {
  const buffs = project.buffs;
  if (!buffs?.length) return null;
  const entry = buffs.find(item => item.id === id);
  if (!entry || entry.endMs - entry.startMs < 2) return null;
  const cutMs = Math.round(splitMs);
  if (!Number.isFinite(cutMs) || cutMs <= entry.startMs || cutMs >= entry.endMs) return null;

  let recipientId = entry.recipientId;
  if (options?.recipientId !== undefined) {
    if (!project.candidate.actors.some(actor => actor.id === options.recipientId)) {
      return null;
    }
    recipientId = options.recipientId;
  }

  const originalEndMs = entry.endMs;
  const usedIds = collectUsedIds(project);
  entry.endMs = cutMs;

  const tail = normalizeTimelineBuff({
    ...entry,
    id: allocateBuffId(usedIds),
    startMs: cutMs,
    endMs: originalEndMs,
    ...(recipientId !== undefined ? { recipientId } : {}),
  });
  delete tail.parentId;
  return upsertTimelineBuffInterval(project, tail);
}
