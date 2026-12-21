import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { resetMemoryVaultForTests } from '../../../../src/web/src/platform/account-vault';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { useArtifactCombinationsStore } from '../../../../src/web/src/stores/library/artifact-combinations';

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  resetMemoryVaultForTests();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
});

describe('artifact favorites in the combinations store', () => {
  it('persists account-scoped levels via vault and rolls back failed removal commits', async () => {
    const accountStore = useAccountStore();
    await accountStore.hydrate();
    const accountId = accountStore.account.id;
    const store = useArtifactCombinationsStore();
    store.setArtifactFavorite(accountId, 'artifact', 3);
    expect(store.artifactFavoriteLevel(accountId, 'artifact')).toBe(3);
    expect(store.artifactFavoriteLevel('second', 'artifact')).toBe(0);

    expect(() => store.removeArtifactFavorite(accountId, 'artifact', () => { throw new Error('commit failed'); })).toThrow('commit failed');
    expect(store.artifactFavoriteLevel(accountId, 'artifact')).toBe(3);
    await accountStore.flushActive();

    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);
    await useAccountStore().hydrate();
    expect(useArtifactCombinationsStore().artifactFavoriteLevel(accountId, 'artifact')).toBe(3);
  });
});
