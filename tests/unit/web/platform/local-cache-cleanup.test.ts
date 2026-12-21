import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { APP_VERSION, storageKeyFor } from '@leyline/schema/version';
import {
  isCurrentVersionStorageKey,
  purgeStaleIndexedDatabases,
  purgeStaleLocalStorage,
} from '../../../../src/web/src/platform/local-cache-cleanup';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { useArtifactCombinationsStore } from '../../../../src/web/src/stores/library/artifact-combinations';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis/axis-editor';
import { useCharacterLoadoutsStore } from '../../../../src/web/src/stores/library/character-loadouts';
import { useLibraryPreferencesStore } from '../../../../src/web/src/stores/library/library-preferences';
import { useSavedTeamsStore } from '../../../../src/web/src/stores/library/saved-teams';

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
  it('classifies current version keys, scoped suffixes, stale versions, and unrelated keys', () => {
    expect(isCurrentVersionStorageKey(`leyline-account-${APP_VERSION}`)).toBe(true);
    expect(isCurrentVersionStorageKey(`leyline-account-${APP_VERSION}-previous`)).toBe(true);
    expect(isCurrentVersionStorageKey(`leyline-axis-recovery-${APP_VERSION}:acc-1`)).toBe(true);
    expect(isCurrentVersionStorageKey('unrelated-third-party-key')).toBe(true);

    expect(isCurrentVersionStorageKey('leyline-account-0.5.0')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-account-0.5.0-previous')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-axis-recovery-0.5.0:acc-1')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-account-v1')).toBe(false);
    expect(isCurrentVersionStorageKey('leyline-saved-teams-0.4.0')).toBe(false);
  });

  it('purges only stale leyline-* localStorage keys and preserves current version and unrelated keys', () => {
    const currentAccountKey = storageKeyFor('account');
    const currentRecoveryScoped = `${storageKeyFor('axis-recovery')}:acc-1`;
    const storage = createMemoryStorage([
      ['leyline-account-0.5.0', '{"old":true}'],
      ['leyline-account-0.5.0-previous', '{"old":true}'],
      ['leyline-saved-teams-0.5.0', '[]'],
      ['leyline-axis-recovery-0.5.0:acc-1', '{}'],
      ['leyline-account-v1', '{}'],
      [currentAccountKey, '{"current":true}'],
      [`${currentAccountKey}-previous`, '{"currentBackup":true}'],
      [currentRecoveryScoped, '{"currentRecovery":true}'],
      ['external-app-token', 'keep-me'],
    ]);

    const removed = purgeStaleLocalStorage(storage.api);
    expect(removed.sort()).toEqual([
      'leyline-account-0.5.0',
      'leyline-account-0.5.0-previous',
      'leyline-account-v1',
      'leyline-axis-recovery-0.5.0:acc-1',
      'leyline-saved-teams-0.5.0',
    ]);
    expect(storage.map.has(currentAccountKey)).toBe(true);
    expect(storage.map.has(`${currentAccountKey}-previous`)).toBe(true);
    expect(storage.map.has(currentRecoveryScoped)).toBe(true);
    expect(storage.map.get('external-app-token')).toBe('keep-me');
  });

  it('purges stale leyline-* IndexedDB databases while keeping current and unrelated databases', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', {
      databases: vi.fn(async () => [
        { name: 'leyline-account-vault-0.5.0', version: 1 },
        { name: 'leyline-saved-damage-0.5.0', version: 1 },
        { name: storageKeyFor('account-vault'), version: 1 },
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

  it('auto-purges corrupt current-version cache across web stores without setting blocking errors', () => {
    const corruptKeys = [
      storageKeyFor('account'),
      `${storageKeyFor('account')}-previous`,
      storageKeyFor('inventory-density'),
      storageKeyFor('character-loadouts'),
      storageKeyFor('character-favorites'),
      storageKeyFor('effective-stats'),
      storageKeyFor('saved-teams'),
      storageKeyFor('artifact-favorites'),
      storageKeyFor('axis-editor-prefs'),
      storageKeyFor('library-page-rows'),
      storageKeyFor('axis-autosave'),
      storageKeyFor('timeline-timing'),
      storageKeyFor('timeline-shortcuts'),
    ];
    const storage = createMemoryStorage(corruptKeys.map(key => [key, '{corrupt']));
    vi.stubGlobal('localStorage', storage.api);

    const accountStore = useAccountStore();
    const loadoutsStore = useCharacterLoadoutsStore();
    const teamsStore = useSavedTeamsStore();
    const combinationsStore = useArtifactCombinationsStore();
    const editorStore = useAxisEditorStore();
    const preferencesStore = useLibraryPreferencesStore();

    expect(accountStore.error).toBe('');
    expect(accountStore.notice).toContain('已自动清理');
    expect(loadoutsStore.error).toBe('');
    expect(loadoutsStore.loadouts).toEqual([]);
    expect(teamsStore.error).toBe('');
    expect(teamsStore.teams).toEqual([]);
    expect(combinationsStore.artifactFavorites).toEqual({});
    expect(editorStore.orientation).toBe('horizontal');
    expect(preferencesStore.rows.characters).toBe(5);

    for (const key of corruptKeys) {
      expect(storage.map.has(key), `expected corrupt key ${key} to be removed`).toBe(false);
    }
  });
});
