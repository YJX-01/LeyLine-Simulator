/**
 * Sole authorized gateway for `localStorage` access in `src/web/src/`.
 *
 * Enforced by `LOCAL_STORAGE_OWNER_PATH` in `tools/scripts/checks/check-architecture.mjs`.
 * Intended strictly for lightweight UI display preferences (never authoritative account or
 * project documents); quota, privacy-mode, and parse errors degrade gracefully so editing
 * is never blocked.
 */
import { purgeStaleLocalStorage, removeInvalidStorageKey } from './local-cache-cleanup';

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

// Track the last purged Storage instance so stale-key cleanup runs once per instance.
let purgedStorage: Storage | undefined;

/** Run stale versioned localStorage key cleanup once per storage instance safely. */
export function purgeStalePreferences(): void {
  const storage = browserStorage();
  if (!storage || storage === purgedStorage) return;
  purgedStorage = storage;
  purgeStaleLocalStorage(storage);
}

/** Read a raw string preference value, returning `null` if missing or inaccessible. */
export function readStorageString(key: string): string | null {
  try {
    return browserStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Write a raw string preference value, ignoring quota and storage-access errors. */
export function writeStorageString(key: string, value: string): void {
  try {
    browserStorage()?.setItem(key, value);
  } catch {
    /* Display preferences never block editing. */
  }
}

/** Read and JSON-parse a preference key, removing it automatically if `JSON.parse` fails. */
export function readStorageJson(key: string): { exists: boolean; valid: boolean; value?: unknown } {
  const storage = browserStorage();
  if (!storage) return { exists: false, valid: true };
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return { exists: false, valid: false };
  }
  if (raw === null) return { exists: false, valid: true };
  try {
    return { exists: true, valid: true, value: JSON.parse(raw) as unknown };
  } catch {
    removeInvalidStorageKey(key, storage);
    return { exists: true, valid: false };
  }
}

/** Serialize and write a JSON preference value, ignoring quota and storage-access errors. */
export function writeStorageJson(key: string, value: unknown): void {
  try {
    browserStorage()?.setItem(key, JSON.stringify(value));
  } catch {
    /* Keep the in-memory preference. */
  }
}

/** Remove a preference key safely. */
export function removeStorageKey(key: string): void {
  removeInvalidStorageKey(key, browserStorage());
}
