import { projectSchema, type Project, type StateOverride } from '@leyline/schema';

export function nextStateOverrideId(project: Project): string {
  const existing = new Set((project.stateOverrides ?? []).map(entry => entry.id));
  let index = existing.size + 1;
  while (existing.has(`state-ovr-${index}`)) index++;
  return `state-ovr-${index}`;
}

export function addStateOverride(project: Project, entry: StateOverride): StateOverride {
  const next = [...(project.stateOverrides ?? []), entry];
  const parsed = projectSchema.parse({ ...project, stateOverrides: next });
  project.stateOverrides = parsed.stateOverrides;
  return entry;
}

export function updateStateOverride(
  project: Project,
  id: string,
  patch: Partial<Omit<StateOverride, 'id' | 'actor'>> & { mode?: 'point' | 'interval' },
): StateOverride {
  const list = [...(project.stateOverrides ?? [])];
  const index = list.findIndex(entry => entry.id === id);
  if (index === -1) throw new Error('未找到对应的状态覆写记录。');
  const current = list[index];
  const { mode, ...rest } = patch;
  const updated: StateOverride = {
    ...current,
    ...rest,
  };
  if (mode === 'point') {
    delete updated.endMs;
  } else if (mode === 'interval' && updated.endMs === undefined) {
    updated.endMs = Math.max(updated.startMs + 1000, updated.startMs + 5000);
  }
  list[index] = updated;
  const parsed = projectSchema.parse({ ...project, stateOverrides: list });
  project.stateOverrides = parsed.stateOverrides;
  return updated;
}

export function removeStateOverride(project: Project, id: string): boolean {
  const list = project.stateOverrides ?? [];
  const next = list.filter(entry => entry.id !== id);
  if (next.length === list.length) return false;
  project.stateOverrides = next.length ? next : undefined;
  return true;
}
