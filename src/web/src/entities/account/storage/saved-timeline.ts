import { canonicalJson as fileSignature, projectSchema, type Project } from '@leyline/schema';
import { hydrateProjectActorActions, syncProjectBuiltinDefinitions } from '../../combat/project/hydration';
import { parseValidatedProject } from '../model/account-bundle';
import type { AccountWorkDrafts, StoredTimelineEntry } from '../model/account-record';
import { packDocument, readWorkbenchDocument } from '../../../shared/lib/content-document';
import { deleteAxisRecovery, getAxisRecovery, setAxisRecovery } from './account-vault';
import { createIndexedSnapshotStore } from './indexed-snapshot-store';

export interface SavedTimelineSummary {
  id: string;
  accountId: string;
  name: string;
  team?: string;
  savedAt: number;
  durationMs?: number;
  totalDamage?: number;
}

const MAX_RECOVERY_BYTES = 8 * 1024 * 1024;
const store = createIndexedSnapshotStore<SavedTimelineSummary>('saved-timeline', '轴列表未能保存。');

export function hasTimelineContent(project: Project): boolean {
  return project.timeline.length > 0
    || (project.buffs?.length ?? 0) > 0
    || (project.stateOverrides?.length ?? 0) > 0
    || project.candidate.actors.length > 0
    || Boolean(project.name);
}

export function packAxisRecoveryContent(options: {
  accountId: string;
  project: Project;
  savedProject: Project | null;
  savedTimelineId?: string | null;
}): string {
  return JSON.stringify(packDocument('axis-recovery', {
    accountId: options.accountId,
    project: options.project,
    savedProject: options.savedProject,
    ...(options.savedTimelineId ? { savedTimelineId: options.savedTimelineId } : {}),
  }));
}

export function parseAxisRecoveryContent(content: string): {
  project: Project;
  previousSaved: string | null;
  savedTimelineId: string | null;
} {
  if (new TextEncoder().encode(content).byteLength > MAX_RECOVERY_BYTES) {
    throw new Error('暂存副本超过大小限制。');
  }
  return readWorkbenchDocument('axis-recovery', JSON.parse(content), data => {
    const input = data as { project: unknown; savedProject?: unknown; savedTimelineId?: unknown };
    const project = parseValidatedProject(input.project);
    const previousSaved = input.savedProject ? fileSignature(parseValidatedProject(input.savedProject)) : null;
    const savedTimelineId = typeof input.savedTimelineId === 'string' && input.savedTimelineId.trim()
      ? input.savedTimelineId.trim()
      : null;
    return { project, previousSaved, savedTimelineId };
  }, content);
}

export async function listSavedTimelines(accountId?: string): Promise<SavedTimelineSummary[]> {
  const rows = await store.listAll();
  const visible = accountId ? rows.filter(row => row.accountId === accountId) : rows;
  return visible.sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveTimelineSnapshot(
  info: Omit<SavedTimelineSummary, 'id' | 'savedAt'> & { id?: string; savedAt?: number },
  project: Project,
): Promise<SavedTimelineSummary> {
  const parsed = projectSchema.parse(project);
  const summary: SavedTimelineSummary = {
    id: info.id || crypto.randomUUID(),
    accountId: info.accountId,
    name: info.name.trim() || '未命名轴项目',
    ...(info.team ? { team: info.team } : {}),
    savedAt: info.savedAt ?? Date.now(),
    ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
    ...(info.totalDamage !== undefined ? { totalDamage: info.totalDamage } : {}),
  };
  await store.putEntry(summary, packDocument('axis', parsed));
  return summary;
}

export async function loadSavedTimeline(id: string): Promise<Project> {
  const packed = await store.getDocument(id);
  if (packed === undefined) throw new Error('这条时间轴已被删除，请重新打开列表。');
  let parsed: Project;
  try {
    parsed = readWorkbenchDocument('axis', packed, parseValidatedProject);
  } catch {
    await deleteSavedTimeline(id).catch(() => {});
    throw new Error('这条已保存的时间轴缓存已失效，已自动清理。');
  }
  const { project: synced } = await syncProjectBuiltinDefinitions(parsed);
  return hydrateProjectActorActions(synced);
}

export async function deleteSavedTimeline(id: string): Promise<void> {
  await store.deleteIds([id]);
}

export async function deleteSavedTimelinesByAccount(accountId: string): Promise<void> {
  const rows = await listSavedTimelines(accountId);
  await store.deleteIds(rows.map(row => row.id));
}

export async function clearAllSavedTimelines(): Promise<void> {
  await store.clear();
}

export async function exportAccountTimelines(
  accountId: string,
  includeDraft = true,
): Promise<{ saved: StoredTimelineEntry[]; draft?: AccountWorkDrafts['timeline'] }> {
  const summaries = await listSavedTimelines(accountId);
  const docs = await store.getDocuments(summaries.map(row => row.id));
  const saved: StoredTimelineEntry[] = [];
  summaries.forEach((row, index) => {
    const packed = docs[index];
    if (packed === undefined) return;
    try {
      const project = readWorkbenchDocument('axis', packed, parseValidatedProject);
      saved.push({
        id: row.id,
        name: row.name,
        ...(row.team ? { team: row.team } : {}),
        savedAt: row.savedAt,
        ...(row.durationMs !== undefined ? { durationMs: row.durationMs } : {}),
        ...(row.totalDamage !== undefined ? { totalDamage: row.totalDamage } : {}),
        project,
      });
    } catch {
      /* Skip corrupted cache entry during export. */
    }
  });
  let draft: AccountWorkDrafts['timeline'];
  if (includeDraft) {
    const raw = getAxisRecovery(accountId);
    if (raw) {
      try {
        const parsed = parseAxisRecoveryContent(raw);
        if (hasTimelineContent(parsed.project)) {
          const saved = parsed.previousSaved !== null && parsed.previousSaved === fileSignature(parsed.project);
          draft = {
            project: parsed.project,
            ...(parsed.savedTimelineId ? { savedTimelineId: parsed.savedTimelineId } : {}),
            saved,
          };
        }
      } catch {
        /* Ignore unreadable local recovery cache during export. */
      }
    }
  }
  return { saved, draft };
}

export async function restoreAccountTimelines(
  accountId: string,
  entries: readonly StoredTimelineEntry[],
  draft?: AccountWorkDrafts['timeline'],
): Promise<void> {
  await deleteSavedTimelinesByAccount(accountId);
  const existing = await store.listAll();
  const occupiedIds = new Set(existing.filter(row => row.accountId !== accountId).map(row => row.id));
  const idMap = new Map<string, string>();
  await store.putBatch(entries.map(entry => {
    let id = entry.id;
    while (occupiedIds.has(id)) id = crypto.randomUUID();
    occupiedIds.add(id);
    if (id !== entry.id) idMap.set(entry.id, id);
    return {
      summary: {
        id,
        accountId,
        name: entry.name,
        ...(entry.team ? { team: entry.team } : {}),
        savedAt: entry.savedAt,
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
        ...(entry.totalDamage !== undefined ? { totalDamage: entry.totalDamage } : {}),
      },
      packed: packDocument('axis', projectSchema.parse(entry.project)),
    };
  }));
  if (draft) {
    const mappedTimelineId = draft.savedTimelineId ? (idMap.get(draft.savedTimelineId) ?? draft.savedTimelineId) : null;
    setAxisRecovery(accountId, packAxisRecoveryContent({
      accountId,
      project: draft.project,
      savedProject: draft.saved ? draft.project : null,
      savedTimelineId: mappedTimelineId,
    }));
  } else {
    deleteAxisRecovery(accountId);
  }
}
