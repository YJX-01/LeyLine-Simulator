import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { APP_VERSION, storageKeyFor } from '@leyline/schema/version';
import {
  isCurrentVersionStorageKey,
  purgeStaleIndexedDatabases,
  purgeStaleLocalStorage,
} from '../../../../src/web/src/platform/local-cache-cleanup';
import { useLibraryPreferencesStore } from '../../../../src/web/src/stores/library/library-preferences';

function createMemoryStorage(initial: Iterable<[string, string]> = []) {
  const map = new Map<string, string>(initial);
  const api = {
    get length() { return map.size; },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
  return { map, api };
}

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('local cache version & corruption cleanup', () => {
  it('classifies current version preference/DB keys, stale versions, legacy mirror suffixes, and unrelated keys', () => {
    expect(isCurrentVersionStorageKey(`leyline-library-page-rows-${APP_VERSION}`)).toBe(true);
    expect(isCurrentVersionStorageKey(`leyline-account-vault-${APP_VERSION}`)).toBe(true);
    expect(isCurrentVersionStorageKey('unrelated-third-party-key')).toBe(true);

    expect(isCurrentVersionStorageKey(`leyline-account-${APP_VERSION}-previous`)).toBe(false);
    expect(isCurrentVersionStorageKey(`leyline-axis-recovery-${APP_VERSION}:acc-1`)).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-account-0.5.0')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-account-v1')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-saved-teams-0.4.0')).toBe(false);
  });

  it('purges stale and legacy leyline-* preference keys while preserving current version and unrelated keys', () => {
    const currentRowsKey = storageKeyFor('library-page-rows');
    const storage = createMemoryStorage([
      ['leyline-account-0.5.0', '{"old":true}'],
      [`leyline-account-${APP_VERSION}-previous`, '{"legacyBackup":true}'],
      ['leyline-saved-teams-0.5.0', '[]'],
      [`leyline-axis-recovery-${APP_VERSION}:acc-1`, '{}'],
      ['leyline-account-v1', '{}'],
      [currentRowsKey, '{"characters":5}'],
      ['external-app-token', 'keep-me'],
    ]);

    const removed = purgeStaleLocalStorage(storage.api);
    expect(removed.sort()).toEqual([
      'leyline-account-0.5.0',
      `leyline-account-${APP_VERSION}-previous`,
      'leyline-account-v1',
      `leyline-axis-recovery-${APP_VERSION}:acc-1`,
      'leyline-saved-teams-0.5.0',
    ]);
    expect(storage.map.has(currentRowsKey)).toBe(true);
    expect(storage.map.get('external-app-token')).toBe('keep-me');
  });

  it('purges stale leyline-* IndexedDB databases while keeping current and unrelated databases', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', {
      databases: vi.fn(async () => [
        { name: 'leyline-account-vault-0.5.0', version: 1 },
        { name: 'leyline-saved-damage-0.5.0', version: 1 },
        { name: storageKeyFor('account-vault'), version: 2 },
        { name: storageKeyFor('saved-damage'), version: 1 },
        { name: 'other-app-db', version: 1 },
      ]),
      deleteDatabase: vi.fn((name: string) => {
        deleted.push(name);
        const request: { onsuccess?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      }),
    });

    const removed = await purgeStaleIndexedDatabases();
    expect(removed.sort()).toEqual(['leyline-account-vault-0.5.0', 'leyline-saved-damage-0.5.0']);
    expect(deleted.sort()).toEqual(['leyline-account-vault-0.5.0', 'leyline-saved-damage-0.5.0']);
  });

  it('auto-purges corrupt current-version UI preference keys without setting blocking errors', () => {
    const corruptKeys = [
      storageKeyFor('inventory-density'),
      storageKeyFor('library-page-rows'),
      storageKeyFor('axis-autosave'),
      storageKeyFor('timeline-timing'),
      storageKeyFor('timeline-shortcuts'),
      storageKeyFor('analysis-panel-order'),
    ];
    const storage = createMemoryStorage(corruptKeys.map(key => [key, '{corrupt']));
    vi.stubGlobal('localStorage', storage.api);

    const preferencesStore = useLibraryPreferencesStore();
    expect(preferencesStore.rows.characters).toBe(5);
    expect(preferencesStore.inventoryDensity).toBe('compact');

    for (const key of corruptKeys) {
      expect(storage.map.has(key), `expected corrupt key ${key} to be removed`).toBe(false);
    }
  });
});
