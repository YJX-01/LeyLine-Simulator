import { upsertStateOverrideInterval } from '@leyline/engine';
import { safeParseProjectEdit, type Project, type StateOverride, type Value } from '@leyline/schema';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; startMs: number; endMs?: number; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> }
  | { kind: 'ungroup'; id: string }
  | { kind: 'delete'; id: string };

function nextStateOverrideId(project: Project): string {
  const existing = new Set<string>([
    ...project.timeline.map(entry => entry.id),
    ...(project.buffs ?? []).map(entry => entry.id),
    ...(project.stateOverrides ?? []).map(entry => entry.id),
  ]);
  let index = (project.stateOverrides?.length ?? 0) + 1;
  while (existing.has(`state-ovr-${index}`)) index++;
  return `state-ovr-${index}`;
}

function updateStateOverride(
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
  if ('endMs' in patch && patch.endMs === undefined) {
    delete updated.endMs;
  }
  if ('parentId' in patch && patch.parentId === undefined) {
    delete updated.parentId;
  }

  const rangeChanged = (
    ('startMs' in patch && patch.startMs !== current.startMs)
    || ('endMs' in patch && patch.endMs !== current.endMs)
    || ('stateKey' in patch && patch.stateKey !== current.stateKey)
  );

  let nextOverrides: StateOverride[] | undefined;
  let result: StateOverride;
  if (rangeChanged) {
    const candidate: Project = { ...project, stateOverrides: list };
    result = upsertStateOverrideInterval(candidate, updated);
    nextOverrides = candidate.stateOverrides;
  } else {
    list[index] = updated;
    result = updated;
    nextOverrides = list;
  }

  const parsed = safeParseProjectEdit(project, { ...project, stateOverrides: nextOverrides });
  if (!parsed.success) throw parsed.error;
  if (parsed.data.stateOverrides?.length) project.stateOverrides = parsed.data.stateOverrides;
  else delete project.stateOverrides;
  return result;
}

function ungroupStateOverride(project: Project, id: string): boolean {
  const list = project.stateOverrides ?? [];
  const index = list.findIndex(entry => entry.id === id);
  if (index === -1 || list[index].parentId === undefined) return false;
  const { parentId: _removed, ...rest } = list[index];
  const next = [...list];
  next[index] = rest;
  const parsed = safeParseProjectEdit(project, { ...project, stateOverrides: next });
  if (!parsed.success) throw parsed.error;
  project.stateOverrides = parsed.data.stateOverrides;
  return true;
}

export function removeStateOverride(project: Project, id: string): boolean {
  const list = project.stateOverrides ?? [];
  const next = list.filter(entry => entry.id !== id);
  if (next.length === list.length) return false;
  project.stateOverrides = next.length ? next : undefined;
  return true;
}

export function applyStateOverrideEdit(
  project: Project,
  edit: TimelineStateOverrideEdit,
): { createdId?: string; changed: boolean } {
  switch (edit.kind) {
    case 'create': {
      const startMs = Math.max(0, Math.round(edit.startMs));
      const endMs = edit.endMs !== undefined ? Math.max(startMs + 1, Math.round(edit.endMs)) : undefined;
      const entry: StateOverride = {
        id: nextStateOverrideId(project),
        actor: edit.actor,
        stateKey: edit.stateKey,
        startMs,
        ...(endMs !== undefined ? { endMs } : {}),
        value: edit.value,
      };
      const candidate: Project = { ...project, stateOverrides: [...(project.stateOverrides ?? [])] };
      const created = upsertStateOverrideInterval(candidate, entry);
      const parsed = safeParseProjectEdit(project, candidate);
      if (!parsed.success) throw parsed.error;
      if (parsed.data.stateOverrides?.length) project.stateOverrides = parsed.data.stateOverrides;
      else delete project.stateOverrides;
      return { createdId: created.id, changed: true };
    }
    case 'update':
      updateStateOverride(project, edit.id, edit.patch);
      return { changed: true };
    case 'ungroup':
      return { changed: ungroupStateOverride(project, edit.id) };
    case 'delete':
      return { changed: removeStateOverride(project, edit.id) };
  }
}
