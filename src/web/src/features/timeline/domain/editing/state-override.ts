import { splitStateOverrideAt, upsertStateOverrideInterval } from '@leyline/engine';
import { safeParseProjectEdit, type Project, type StateOverride, type Value } from '@leyline/schema';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; startMs: number; endMs?: number; disabled?: boolean; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> }
  | { kind: 'toggle-disabled'; id: string; disabled: boolean }
  | { kind: 'split'; id: string; splitMs: number }
  | { kind: 'trim-end'; id: string; endMs: number }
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
  if ('disabled' in patch) {
    if (patch.disabled) updated.disabled = true;
    else delete updated.disabled;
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

function toggleStateOverrideDisabled(project: Project, id: string, disabled: boolean): boolean {
  const list = project.stateOverrides ?? [];
  const index = list.findIndex(entry => entry.id === id);
  if (index === -1) return false;
  const current = list[index];
  const nextDisabled = disabled === true;
  if (Boolean(current.disabled) === nextDisabled) return false;
  const updated: StateOverride = { ...current };
  if (nextDisabled) updated.disabled = true;
  else delete updated.disabled;
  const next = [...list];
  next[index] = updated;
  const parsed = safeParseProjectEdit(project, { ...project, stateOverrides: next });
  if (!parsed.success) throw parsed.error;
  if (parsed.data.stateOverrides?.length) project.stateOverrides = parsed.data.stateOverrides;
  else delete project.stateOverrides;
  return true;
}

function splitStateOverride(project: Project, id: string, splitMs: number): StateOverride | null {
  const list = project.stateOverrides;
  if (!list?.length) return null;
  const candidate: Project = {
    ...project,
    stateOverrides: list.map(entry => ({ ...entry })),
  };
  const tail = splitStateOverrideAt(candidate, id, splitMs);
  if (!tail) return null;
  const parsed = safeParseProjectEdit(project, candidate);
  if (!parsed.success) throw parsed.error;
  if (parsed.data.stateOverrides?.length) project.stateOverrides = parsed.data.stateOverrides;
  else delete project.stateOverrides;
  return tail;
}

function trimStateOverrideEnd(project: Project, id: string, endMs: number): boolean {
  const list = project.stateOverrides ?? [];
  const entry = list.find(item => item.id === id);
  if (!entry) return false;
  const cutMs = Math.round(endMs);
  if (!Number.isFinite(cutMs) || cutMs <= entry.startMs || (entry.endMs !== undefined && cutMs >= entry.endMs)) {
    return false;
  }
  const updated: StateOverride = { ...entry, endMs: cutMs };
  const candidate: Project = {
    ...project,
    stateOverrides: list.map(item => ({ ...item })),
  };
  upsertStateOverrideInterval(candidate, updated);
  const parsed = safeParseProjectEdit(project, candidate);
  if (!parsed.success) throw parsed.error;
  if (parsed.data.stateOverrides?.length) project.stateOverrides = parsed.data.stateOverrides;
  else delete project.stateOverrides;
  return true;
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
        ...(edit.disabled === true ? { disabled: true } : {}),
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
    case 'toggle-disabled':
      return { changed: toggleStateOverrideDisabled(project, edit.id, edit.disabled) };
    case 'split': {
      const tail = splitStateOverride(project, edit.id, edit.splitMs);
      return tail ? { createdId: tail.id, changed: true } : { changed: false };
    }
    case 'trim-end':
      return { changed: trimStateOverrideEnd(project, edit.id, edit.endMs) };
    case 'ungroup':
      return { changed: ungroupStateOverride(project, edit.id) };
    case 'delete':
      return { changed: removeStateOverride(project, edit.id) };
  }
}
