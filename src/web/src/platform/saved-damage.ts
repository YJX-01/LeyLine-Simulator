import { storageKeyFor } from '@leyline/schema/version';
import { damageCalculatorSchema, type DamageCalculatorDocument } from '@leyline/schema';
import { syncCalculatorDocumentBuiltins } from '../domain/workbench/action-states-hydration';
import { pruneObsoleteProjectFacts } from '../domain/workbench/workbench-project';
import { packDocument, readWorkbenchDocument } from '../domain/shared/content-document';

export interface SavedDamageSummary {
  id: string;
  accountId?: string;
  name: string;
  team?: string;
  savedAt: number;
  value?: number;
  criticalValue?: number;
  expectedValue?: number;
}

const memorySummaries = new Map<string, SavedDamageSummary>();
const memoryDocuments = new Map<string, unknown>();

/** Reset in-memory saved-damage storage in headless Node/Vitest runs without IndexedDB. */
export function resetMemorySavedDamageForTests(): void {
  memorySummaries.clear();
  memoryDocuments.clear();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function inferDocumentAccountId(packed: unknown): string | undefined {
  try {
    const document = readWorkbenchDocument('damage-calculator', packed, data => damageCalculatorSchema.parse(data));
    for (const actor of document.project.candidate.actors) {
      if (actor.accountSnapshot?.accountId) return actor.accountSnapshot.accountId;
      const pieceAccount = actor.build?.artifacts.find(piece => piece.inventory?.accountId)?.inventory?.accountId;
      if (pieceAccount) return pieceAccount;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// Keep the list cheap to open, even when each entry carries a whole team's definitions.
async function withDatabase<T>(action: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storageKeyFor('saved-damage'), 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('summaries', { keyPath: 'id' });
      open.result.createObjectStore('documents');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try { return await action(db); } finally { db.close(); }
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function write(db: IDBDatabase, update: (summaries: IDBObjectStore, documents: IDBObjectStore) => void) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['summaries', 'documents'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('伤害列表未能保存。'));
    try { update(tx.objectStore('summaries'), tx.objectStore('documents')); }
    catch (error) { tx.abort(); reject(error); }
  });
}

async function loadAllSummariesWithBackfill(db?: IDBDatabase): Promise<SavedDamageSummary[]> {
  if (!db) {
    const rows = [...memorySummaries.values()].map(row => ({ ...row }));
    for (const row of rows) {
      if (row.accountId) continue;
      const inferred = inferDocumentAccountId(memoryDocuments.get(row.id));
      if (!inferred) continue;
      row.accountId = inferred;
      memorySummaries.set(row.id, { ...row });
    }
    return rows;
  }

  const rows = await read<SavedDamageSummary[]>(db.transaction('summaries').objectStore('summaries').getAll());
  const missing = rows.filter(row => !row.accountId);
  if (missing.length) {
    const docStore = db.transaction('documents').objectStore('documents');
    const docs = await Promise.all(missing.map(row => read(docStore.get(row.id))));
    const updates: SavedDamageSummary[] = [];
    missing.forEach((row, index) => {
      const inferred = inferDocumentAccountId(docs[index]);
      if (!inferred) return;
      row.accountId = inferred;
      updates.push(row);
    });
    if (updates.length) {
      await write(db, summaryStore => {
        for (const row of updates) summaryStore.put(row);
      });
    }
  }
  return rows;
}

export async function listSavedDamage(accountId?: string): Promise<SavedDamageSummary[]> {
  const rows = hasIndexedDb()
    ? await withDatabase(db => loadAllSummariesWithBackfill(db))
    : await loadAllSummariesWithBackfill();
  const visible = accountId ? rows.filter(row => row.accountId === accountId || !row.accountId) : rows;
  return visible.sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveDamageSnapshot(info: Omit<SavedDamageSummary, 'id' | 'savedAt'>, document: DamageCalculatorDocument) {
  const summary: SavedDamageSummary = { ...info, id: crypto.randomUUID(), savedAt: Date.now() };
  const packed = packDocument('damage-calculator', document);
  if (!hasIndexedDb()) {
    memoryDocuments.set(summary.id, JSON.parse(JSON.stringify(packed)) as unknown);
    memorySummaries.set(summary.id, { ...summary });
    return summary.id;
  }
  await withDatabase(db => write(db, (summaries, documents) => {
    documents.add(packed, summary.id);
    summaries.add(summary);
  }));
  return summary.id;
}

export async function loadSavedDamage(id: string) {
  const packed = !hasIndexedDb()
    ? memoryDocuments.get(id)
    : await withDatabase(db => read(db.transaction('documents').objectStore('documents').get(id)));
  if (packed === undefined) throw new Error('这条伤害已被删除，请重新打开列表。');
  let parsed: DamageCalculatorDocument;
  try {
    parsed = readWorkbenchDocument('damage-calculator', packed, data => {
      if (data && typeof data === 'object' && 'project' in data) {
        const doc = data as Partial<DamageCalculatorDocument>;
        if (doc.project?.candidate?.actors && Array.isArray(doc.project.timeline)) pruneObsoleteProjectFacts(doc.project);
        if (doc.baseline?.candidate?.actors && Array.isArray(doc.baseline.timeline)) pruneObsoleteProjectFacts(doc.baseline);
      }
      return damageCalculatorSchema.parse(data);
    });
  } catch {
    await deleteSavedDamage(id).catch(() => {});
    throw new Error('这条已保存的伤害缓存已失效，已自动清理。');
  }
  return (await syncCalculatorDocumentBuiltins(parsed)).document;
}

export async function deleteSavedDamage(id: string) {
  if (!hasIndexedDb()) {
    memorySummaries.delete(id);
    memoryDocuments.delete(id);
    return;
  }
  await withDatabase(db => write(db, (summaries, documents) => {
    summaries.delete(id);
    documents.delete(id);
  }));
}

export async function deleteSavedDamageByAccount(accountId: string): Promise<void> {
  if (!hasIndexedDb()) {
    const rows = await loadAllSummariesWithBackfill();
    for (const row of rows) {
      if (row.accountId !== accountId) continue;
      memorySummaries.delete(row.id);
      memoryDocuments.delete(row.id);
    }
    return;
  }
  await withDatabase(async db => {
    const rows = await loadAllSummariesWithBackfill(db);
    const ids = rows.filter(row => row.accountId === accountId).map(row => row.id);
    if (!ids.length) return;
    await write(db, (summaries, documents) => {
      for (const id of ids) {
        summaries.delete(id);
        documents.delete(id);
      }
    });
  });
}
