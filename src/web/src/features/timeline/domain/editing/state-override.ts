import { safeParseProjectEdit, type Project, type StateOverride, type Value } from '@leyline/schema';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; startMs: number; endMs: number; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> }
  | { kind: 'delete'; id: string };

export function nextStateOverrideId(project: Project): string {
  const existing = new Set((project.stateOverrides ?? []).map(entry => entry.id));
  let index = existing.size + 1;
  while (existing.has(`state-ovr-${index}`)) index++;
  return `state-ovr-${index}`;
}

/**
 * Insert a state interval `[startMs, endMs)` and trim/split any overlapping existing overrides
 * for the same `(actor, stateKey)` so interactive insertion never fails due to overlap.
 */
export function upsertStateOverrideInterval(
  project: Project,
  entry: Omit<StateOverride, 'endMs'> & { endMs: number },
): StateOverride {
  const existing = project.stateOverrides ?? [];
  const next: StateOverride[] = [];
  const usedIds = new Set(existing.map(item => item.id));
  usedIds.add(entry.id);
  const allocSplitId = (): string => {
    let idx = usedIds.size + 1;
    while (usedIds.has(`state-ovr-${idx}`)) idx++;
    const id = `state-ovr-${idx}`;
    usedIds.add(id);
    return id;
  };

  for (const item of existing) {
    if (item.actor !== entry.actor || item.stateKey !== entry.stateKey) {
      next.push(item);
      continue;
    }
    const itemEnd = item.endMs;
    if (itemEnd === undefined) {
      if (item.startMs < entry.startMs) {
        next.push({ ...item, endMs: entry.startMs });
      } else if (item.startMs >= entry.endMs) {
        next.push(item);
      }
      continue;
    }
    if (itemEnd <= entry.startMs || item.startMs >= entry.endMs) {
      next.push(item);
      continue;
    }
    if (item.startMs < entry.startMs) {
      next.push({ ...item, endMs: entry.startMs });
    }
    if (itemEnd > entry.endMs) {
      next.push({ ...item, id: item.startMs < entry.startMs ? allocSplitId() : item.id, startMs: entry.endMs });
    }
  }
  next.push(entry);
  const parsed = safeParseProjectEdit(project, { ...project, stateOverrides: next });
  if (!parsed.success) throw parsed.error;
  project.stateOverrides = parsed.data.stateOverrides;
  return entry;
}

export function updateStateOverride(
  project: Project,
  id: string,
  patch: Partial<Omit<StateOverride, 'id' | 'actor'>>,
): StateOverride {
  const list = [...(project.stateOverrides ?? [])];
  const index = list.findIndex(entry => entry.id === id);
  if (index === -1) throw new Error('未找到对应的状态记录。');
  const current = list[index];
  const updated: StateOverride = {
    ...current,
    ...patch,
  };
  list[index] = updated;
  const parsed = safeParseProjectEdit(project, { ...project, stateOverrides: list });
  if (!parsed.success) throw parsed.error;
  project.stateOverrides = parsed.data.stateOverrides;
  return updated;
}

export function removeStateOverride(project: Project, id: string): boolean {
  const list = project.stateOverrides ?? [];
  const next = list.filter(entry => entry.id !== id);
  if (next.length === list.length) return false;
  project.stateOverrides = next.length ? next : undefined;
  return true;
}
