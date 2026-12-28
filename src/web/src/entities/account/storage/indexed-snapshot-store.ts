import { storageKeyFor } from '@leyline/schema/version';

interface IndexedSnapshotStore<TSummary extends { id: string }> {
  listAll(): Promise<TSummary[]>;
  getDocument(id: string): Promise<unknown>;
  getDocuments(ids: readonly string[]): Promise<unknown[]>;
  putEntry(summary: TSummary, packed: unknown): Promise<void>;
  putSummaries(summaries: readonly TSummary[]): Promise<void>;
  putBatch(entries: readonly { summary: TSummary; packed: unknown }[]): Promise<void>;
  deleteIds(ids: readonly string[]): Promise<void>;
  clear(): Promise<void>;
  resetMemory(): void;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Shared summary/document IndexedDB store (with in-memory Node fallback) for saved timelines and saved damages. */
export function createIndexedSnapshotStore<TSummary extends { id: string }>(
  keyName: string,
  saveErrorMessage: string,
): IndexedSnapshotStore<TSummary> {
  const memorySummaries = new Map<string, TSummary>();
  const memoryDocuments = new Map<string, unknown>();

  async function withDatabase<T>(action: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(storageKeyFor(keyName), 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('summaries', { keyPath: 'id' });
        open.result.createObjectStore('documents');
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try { return await action(db); } finally { db.close(); }
  }

  function write(db: IDBDatabase, update: (summaries: IDBObjectStore, documents: IDBObjectStore) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['summaries', 'documents'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error(saveErrorMessage));
      try {
        update(tx.objectStore('summaries'), tx.objectStore('documents'));
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  return {
    async listAll() {
      if (!hasIndexedDb()) return [...memorySummaries.values()].map(row => ({ ...row }));
      return withDatabase(db => read<TSummary[]>(db.transaction('summaries').objectStore('summaries').getAll()));
    },

    async getDocument(id) {
      if (!hasIndexedDb()) return memoryDocuments.get(id);
      return withDatabase(db => read(db.transaction('documents').objectStore('documents').get(id)));
    },

    async getDocuments(ids) {
      if (!ids.length) return [];
      if (!hasIndexedDb()) return ids.map(id => memoryDocuments.get(id));
      return withDatabase(db => {
        const store = db.transaction('documents').objectStore('documents');
        return Promise.all(ids.map(id => read(store.get(id))));
      });
    },

    async putEntry(summary, packed) {
      if (!hasIndexedDb()) {
        memoryDocuments.set(summary.id, structuredClone(packed));
        memorySummaries.set(summary.id, { ...summary });
        return;
      }
      await withDatabase(db => write(db, (summaries, documents) => {
        documents.put(packed, summary.id);
        summaries.put(summary);
      }));
    },

    async putSummaries(rows) {
      if (!rows.length) return;
      if (!hasIndexedDb()) {
        for (const row of rows) memorySummaries.set(row.id, { ...row });
        return;
      }
      await withDatabase(db => write(db, summaries => {
        for (const row of rows) summaries.put(row);
      }));
    },

    async putBatch(entries) {
      if (!entries.length) return;
      if (!hasIndexedDb()) {
        for (const item of entries) {
          memoryDocuments.set(item.summary.id, structuredClone(item.packed));
          memorySummaries.set(item.summary.id, { ...item.summary });
        }
        return;
      }
      await withDatabase(db => write(db, (summaries, documents) => {
        for (const item of entries) {
          documents.put(item.packed, item.summary.id);
          summaries.put(item.summary);
        }
      }));
    },

    async deleteIds(ids) {
      if (!ids.length) return;
      if (!hasIndexedDb()) {
        for (const id of ids) {
          memorySummaries.delete(id);
          memoryDocuments.delete(id);
        }
        return;
      }
      await withDatabase(db => write(db, (summaries, documents) => {
        for (const id of ids) {
          summaries.delete(id);
          documents.delete(id);
        }
      }));
    },

    async clear() {
      memorySummaries.clear();
      memoryDocuments.clear();
      if (!hasIndexedDb()) return;
      await withDatabase(db => write(db, (summaries, documents) => {
        summaries.clear();
        documents.clear();
      }));
    },

    resetMemory() {
      memorySummaries.clear();
      memoryDocuments.clear();
    },
  };
}
