/**
 * Version-scoped cleanup utilities for legacy `leyline-*` browser caches.
 *
 * Safety invariants: keys and IndexedDB databases without the `leyline-` prefix or matching
 * the active `APP_VERSION` suffix are never removed. All storage/IDB failures are swallowed
 * so cleanup can never block application startup or reset user data in other apps.
 */
import { APP_VERSION } from '@leyline/schema/version';

const LEYLINE_PREFIX = 'leyline-';

/** Return whether a preference key or IndexedDB name belongs to the active version (or is not LeyLine-managed). */
export function isCurrentVersionStorageKey(key: string, version = APP_VERSION): boolean {
  if (!key.startsWith(LEYLINE_PREFIX)) return true;
  return key.endsWith(`-${version}`);
}

/** Delete `leyline-*` browser key-value storage keys whose version suffix no longer matches `version`. */
export function purgeStaleLocalStorage(
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'>,
  version = APP_VERSION,
): string[] {
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function' || typeof storage.removeItem !== 'function') {
    return [];
  }
  const staleKeys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && key.startsWith(LEYLINE_PREFIX) && !isCurrentVersionStorageKey(key, version)) {
        staleKeys.push(key);
      }
    }
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const key of staleKeys) {
    try {
      storage.removeItem(key);
      removed.push(key);
    } catch {
      /* Ignore per-key deletion failures so app startup is never blocked. */
    }
  }
  return removed;
}

/** Delete `leyline-*` IndexedDB databases whose version suffix no longer matches `version`. */
export async function purgeStaleIndexedDatabases(version = APP_VERSION): Promise<string[]> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function' || typeof indexedDB.deleteDatabase !== 'function') {
    return [];
  }
  let databases: IDBDatabaseInfo[];
  try {
    databases = await indexedDB.databases();
  } catch {
    return [];
  }
  const staleNames = databases
    .map(entry => entry.name)
    .filter((name): name is string => typeof name === 'string' && name.startsWith(LEYLINE_PREFIX) && !isCurrentVersionStorageKey(name, version));
  const removed: string[] = [];
  await Promise.all(staleNames.map(name => new Promise<void>(resolve => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => {
        removed.push(name);
        resolve();
      };
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  })));
  return removed;
}

/** Safely remove a single invalid or corrupted UI preference key. */
export function removeInvalidStorageKey(
  storageKey: string,
  storage?: Pick<Storage, 'removeItem'>,
): void {
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(storageKey);
  } catch {
    /* Ignore cleanup errors so callers can always fall back to defaults. */
  }
}

/** Startup helper: purge stale versioned `leyline-*` keys synchronously and IndexedDB databases asynchronously. */
export function purgeStaleLocalCaches(
  version = APP_VERSION,
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'>,
): {
  localStorageKeys: string[];
  indexedDbCleanup: Promise<string[]>;
} {
  const localStorageKeys = purgeStaleLocalStorage(storage, version);
  const indexedDbCleanup = purgeStaleIndexedDatabases(version).catch(() => []);
  return { localStorageKeys, indexedDbCleanup };
}
