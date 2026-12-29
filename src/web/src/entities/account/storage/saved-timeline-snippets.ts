import { timelineSnippetSchema, type TimelineSnippet } from '@leyline/schema';
import { createIndexedSnapshotStore } from './indexed-snapshot-store';

export interface TimelineSnippetSummary {
  id: string;
  accountId: string;
  name: string;
  createdAt: number;
  durationMs: number;
  actorCount: number;
  characterIds: string[];
  recordCount: number;
  buffCount: number;
  stateCount: number;
}

const store = createIndexedSnapshotStore<TimelineSnippetSummary>('timeline-snippet', '轴片段未能保存。');

/** Reset in-memory timeline-snippet storage in headless Node/Vitest runs without IndexedDB. */
export function resetMemoryTimelineSnippetsForTests(): void {
  store.resetMemory();
}

function toTimelineSnippetSummary(snippet: TimelineSnippet): TimelineSnippetSummary {
  return {
    id: snippet.id,
    accountId: snippet.accountId,
    name: snippet.name,
    createdAt: snippet.createdAt,
    durationMs: snippet.durationMs,
    actorCount: snippet.actors.length,
    characterIds: [...new Set(snippet.actors.map(actor => actor.characterId))],
    recordCount: snippet.records.length,
    buffCount: snippet.buffs?.length ?? 0,
    stateCount: snippet.stateOverrides?.length ?? 0,
  };
}

export async function listTimelineSnippets(accountId?: string): Promise<TimelineSnippetSummary[]> {
  const rows = await store.listAll();
  const visible = accountId ? rows.filter(row => row.accountId === accountId) : rows;
  return visible.sort((a, b) => b.createdAt - a.createdAt);
}

export async function loadTimelineSnippet(id: string): Promise<TimelineSnippet> {
  const raw = await store.getDocument(id);
  if (raw === undefined) throw new Error('这个轴片段已被删除，请重新打开列表。');
  try {
    return timelineSnippetSchema.parse(raw);
  } catch {
    await deleteTimelineSnippet(id).catch(() => {});
    throw new Error('这个轴片段缓存已失效，已自动清理。');
  }
}

export async function saveTimelineSnippet(snippet: TimelineSnippet): Promise<TimelineSnippetSummary> {
  const parsed = timelineSnippetSchema.parse(snippet);
  const summary = toTimelineSnippetSummary(parsed);
  await store.putEntry(summary, parsed);
  return summary;
}

export async function renameTimelineSnippet(id: string, name: string): Promise<TimelineSnippetSummary> {
  const existing = await loadTimelineSnippet(id);
  const parsed = timelineSnippetSchema.parse({ ...existing, name });
  const summary = toTimelineSnippetSummary(parsed);
  await store.putEntry(summary, parsed);
  return summary;
}

export async function deleteTimelineSnippet(id: string): Promise<void> {
  await store.deleteIds([id]);
}

export async function deleteTimelineSnippetsByAccount(accountId: string): Promise<void> {
  const rows = await listTimelineSnippets(accountId);
  await store.deleteIds(rows.map(row => row.id));
}

export async function clearAllTimelineSnippets(): Promise<void> {
  await store.clear();
}

export async function exportAccountTimelineSnippets(accountId: string): Promise<TimelineSnippet[]> {
  const summaries = await listTimelineSnippets(accountId);
  const docs = await store.getDocuments(summaries.map(row => row.id));
  const exported: TimelineSnippet[] = [];
  for (const raw of docs) {
    if (raw === undefined) continue;
    try {
      exported.push(timelineSnippetSchema.parse(raw));
    } catch {
      /* Skip corrupted cache entry during export. */
    }
  }
  return exported;
}

export async function importAccountTimelineSnippets(
  accountId: string,
  entries: readonly TimelineSnippet[],
): Promise<void> {
  const existing = await store.listAll();
  const occupiedIds = new Set(existing.filter(row => row.accountId !== accountId).map(row => row.id));
  const batch = entries.map(entry => {
    const validated = timelineSnippetSchema.parse({ ...entry, accountId });
    let id = validated.id;
    while (occupiedIds.has(id)) id = crypto.randomUUID();
    occupiedIds.add(id);
    const parsed = id === validated.id ? validated : { ...validated, id };
    return {
      summary: toTimelineSnippetSummary(parsed),
      packed: parsed,
    };
  });
  await store.deleteIds(existing.filter(row => row.accountId === accountId).map(row => row.id));
  await store.putBatch(batch);
}
