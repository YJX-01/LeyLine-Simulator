import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { useArtifactCombinationsStore } from '../../../../src/web/src/stores/library/artifact-combinations';

let pinia: ReturnType<typeof createPinia>;
const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('artifact favorites in the combinations store', () => {
  it('persists account-scoped levels and rolls back failed removal commits', () => {
    const store = useArtifactCombinationsStore();
    store.setArtifactFavorite('first', 'artifact', 3);
    expect(store.artifactFavoriteLevel('first', 'artifact')).toBe(3);
    expect(store.artifactFavoriteLevel('second', 'artifact')).toBe(0);

    expect(() => store.removeArtifactFavorite('first', 'artifact', () => { throw new Error('commit failed'); })).toThrow('commit failed');
    expect(store.artifactFavoriteLevel('first', 'artifact')).toBe(3);

    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);
    expect(useArtifactCombinationsStore().artifactFavoriteLevel('first', 'artifact')).toBe(3);
  });
});
