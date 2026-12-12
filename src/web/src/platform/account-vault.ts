import { storageKeyFor } from '@leyline/schema/version';
import type { AccountProfileMeta, AccountSummaryCounts, FullAccountRecord } from '../domain/account/account-bundle';
import { packDocument, unpackDocument } from '../domain/shared/content-document';

export interface VaultProfileIndex {
  meta: AccountProfileMeta;
  byteSize: number;
  summary: AccountSummaryCounts;
}

export interface VaultRegistry {
  activeAccountId: string;
  mirrorHash: string | null;
  profiles: VaultProfileIndex[];
}

const encoder = new TextEncoder();
const registryKey = 'registry';

let memoryRegistry: VaultRegistry | undefined;
const memoryRecords = new Map<string, unknown>();

export function resetMemoryVaultForTests(): void {
  memoryRegistry = undefined;
  memoryRecords.clear();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function plainClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function serializeRecord(record: FullAccountRecord): { storable: unknown; byteSize: number } {
  const packedText = JSON.stringify(packDocument('account-bundle', record));
  return {
    storable: JSON.parse(packedText) as unknown,
    byteSize: encoder.encode(packedText).byteLength,
  };
}

function deserializeRecord(raw: unknown): FullAccountRecord {
  return unpackDocument('account-bundle', raw) as FullAccountRecord;
}

async function withDatabase<T>(action: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storageKeyFor('account-vault'), 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('meta')) open.result.createObjectStore('meta');
      if (!open.result.objectStoreNames.contains('records')) open.result.createObjectStore('records');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await action(db);
  } finally {
    db.close();
  }
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function writeTransaction(
  db: IDBDatabase,
  stores: ('meta' | 'records')[],
  update: (meta: IDBObjectStore, records: IDBObjectStore) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('账号仓库未能保存。'));
    tx.onerror = () => reject(tx.error ?? new Error('账号仓库写入失败。'));
    try {
      const meta = stores.includes('meta') ? tx.objectStore('meta') : (undefined as unknown as IDBObjectStore);
      const records = stores.includes('records') ? tx.objectStore('records') : (undefined as unknown as IDBObjectStore);
      update(meta, records);
    } catch (cause) {
      tx.abort();
      reject(cause);
    }
  });
}

function isValidRegistryShape(raw: unknown): raw is VaultRegistry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Record<string, unknown>;
  return typeof candidate.activeAccountId === 'string' && Array.isArray(candidate.profiles);
}

export async function loadVaultRegistry(): Promise<VaultRegistry | undefined> {
  if (!hasIndexedDb()) return isValidRegistryShape(memoryRegistry) ? plainClone(memoryRegistry) : undefined;
  try {
    const raw = await withDatabase(db => readRequest<unknown>(db.transaction('meta').objectStore('meta').get(registryKey)));
    if (raw === undefined) return undefined;
    if (!isValidRegistryShape(raw)) {
      await clearVault().catch(() => {});
      return undefined;
    }
    return plainClone(raw);
  } catch {
    return undefined;
  }
}

export async function saveVaultRegistry(registry: VaultRegistry): Promise<void> {
  const plain = plainClone(registry);
  if (!hasIndexedDb()) {
    memoryRegistry = plain;
    return;
  }
  await withDatabase(db => writeTransaction(db, ['meta'], meta => {
    meta.put(plain, registryKey);
  }));
}

export async function loadVaultRecord(accountId: string): Promise<FullAccountRecord | undefined> {
  if (!hasIndexedDb()) {
    const raw = memoryRecords.get(accountId);
    if (raw === undefined) return undefined;
    try {
      return deserializeRecord(plainClone(raw));
    } catch {
      memoryRecords.delete(accountId);
      return undefined;
    }
  }
  try {
    const raw = await withDatabase(db => readRequest<unknown>(db.transaction('records').objectStore('records').get(accountId)));
    if (raw === undefined) return undefined;
    try {
      return deserializeRecord(raw);
    } catch {
      await withDatabase(db => writeTransaction(db, ['records'], (_meta, records) => {
        records.delete(accountId);
      })).catch(() => {});
      return undefined;
    }
  } catch {
    return undefined;
  }
}

export async function loadAllVaultRecords(accountIds: readonly string[]): Promise<FullAccountRecord[]> {
  const loaded = await Promise.all(accountIds.map(id => loadVaultRecord(id)));
  return loaded.filter((entry): entry is FullAccountRecord => entry !== undefined);
}

export async function saveVaultBatch(
  registry: VaultRegistry,
  upserts: readonly FullAccountRecord[],
  deleteIds: readonly string[] = [],
): Promise<Map<string, number>> {
  const serialized = upserts.map(record => ({ id: record.meta.id, ...serializeRecord(record) }));
  const byteSizes = new Map(serialized.map(entry => [entry.id, entry.byteSize]));
  const nextRegistry: VaultRegistry = {
    ...plainClone(registry),
    profiles: registry.profiles.map(profile => ({
      ...plainClone(profile),
      byteSize: byteSizes.get(profile.meta.id) ?? profile.byteSize,
    })),
  };

  if (!hasIndexedDb()) {
    for (const id of deleteIds) memoryRecords.delete(id);
    for (const entry of serialized) memoryRecords.set(entry.id, entry.storable);
    memoryRegistry = nextRegistry;
    return byteSizes;
  }

  await withDatabase(db => writeTransaction(db, ['meta', 'records'], (meta, records) => {
    for (const id of deleteIds) records.delete(id);
    for (const entry of serialized) records.put(entry.storable, entry.id);
    meta.put(nextRegistry, registryKey);
  }));
  return byteSizes;
}

export async function clearVault(): Promise<void> {
  if (!hasIndexedDb()) {
    memoryRegistry = undefined;
    memoryRecords.clear();
    return;
  }
  await withDatabase(db => writeTransaction(db, ['meta', 'records'], (meta, records) => {
    meta.clear();
    records.clear();
  }));
}
