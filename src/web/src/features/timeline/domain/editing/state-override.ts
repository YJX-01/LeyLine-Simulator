import { splitStateOverrideAt, upsertStateOverrideInterval } from '@leyline/engine';
import { safeParseProjectEdit, type Project, type StateOverride, type Value } from '@leyline/schema';
import { TIMELINE_MAX_MS } from '../../../../entities/project/timeline';

export type TimelineStateOverrideEdit =
  | { kind: 'create'; actor: string; stateKey: string; startMs: number; endMs?: number; disabled?: boolean; value: Value }
  | { kind: 'update'; id: string; patch: Partial<Omit<StateOverride, 'id' | 'actor'>> }
  | { kind: 'toggle-disabled'; id: string; disabled: boolean }
  | { kind: 'split'; id: string; splitMs: number }
  | { kind: 'trim-start'; id: string; startMs: number }
  | { kind: 'trim-end'; id: string; endMs: number }
  | { kind: 'ungroup'; id: string }
  | { kind: 'delete'; id: string };

function compareStateOverrides(a: StateOverride, b: StateOverride): number {
  return (
    a.startMs - b.startMs
    || (a.endMs ?? Number.POSITIVE_INFINITY) - (b.endMs ?? Number.POSITIVE_INFINITY)
    || (a.actor < b.actor ? -1 : a.actor > b.actor ? 1 : 0)
    || (a.stateKey < b.stateKey ? -1 : a.stateKey > b.stateKey ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Returns the earliest `startMs` strictly after `entry.startMs` among overrides sharing `(actor, stateKey)`.
 */
function findNextStateOverrideStartMs(
  overrides: readonly StateOverride[] | undefined,
  entry: Pick<StateOverride, 'actor' | 'stateKey' | 'startMs'>,
): number | undefined {
  let nextStart: number | undefined;
  for (const item of overrides ?? []) {
    if (item.actor !== entry.actor || item.stateKey !== entry.stateKey || item.startMs <= entry.startMs) continue;
    if (nextStart === undefined || item.startMs < nextStart) nextStart = item.startMs;
  }
  return nextStart;
}

/**
 * Resolves the effective exclusive right boundary of a state override, accounting for later same-key keyframes.
 */
export function effectiveStateOverrideEndMs(
  overrides: readonly StateOverride[] | undefined,
  entry: Pick<StateOverride, 'actor' | 'stateKey' | 'startMs' | 'endMs'>,
): number {
  return entry.endMs ?? findNextStateOverrideStartMs(overrides, entry) ?? TIMELINE_MAX_MS;
}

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

function trimStateOverrideEdge(
  project: Project,
  id: string,
  edge: 'start' | 'end',
  targetMs: number,
): boolean {
  const list = project.stateOverrides ?? [];
  const entry = list.find(item => item.id === id);
  if (!entry) return false;
  const cutMs = Math.round(targetMs);
  if (!Number.isFinite(cutMs) || cutMs <= entry.startMs || cutMs >= effectiveStateOverrideEndMs(list, entry)) {
    return false;
  }
  let candidate: Project;
  if (edge === 'start' && entry.endMs === undefined) {
    // Update open-ended keyframes in place so upsertStateOverrideInterval cannot wipe later same-key entries.
    const next = list.map(item => (item.id === id ? { ...item, startMs: cutMs } : { ...item }));
    next.sort(compareStateOverrides);
    candidate = { ...project, stateOverrides: next };
  } else {
    const updated: StateOverride = edge === 'start'
      ? { ...entry, startMs: cutMs }
      : { ...entry, endMs: cutMs };
    candidate = {
      ...project,
      stateOverrides: list.map(item => ({ ...item })),
    };
    upsertStateOverrideInterval(candidate, updated);
  }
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
    case 'trim-start':
      return { changed: trimStateOverrideEdge(project, edit.id, 'start', edit.startMs) };
    case 'trim-end':
      return { changed: trimStateOverrideEdge(project, edit.id, 'end', edit.endMs) };
    case 'ungroup':
      return { changed: ungroupStateOverride(project, edit.id) };
    case 'delete':
      return { changed: removeStateOverride(project, edit.id) };
  }
}
