import { toRaw, type Ref } from 'vue';
import type { LocalAccount } from '../../domain/account/account';
import type { AccountSummaryCounts, FullAccountRecord } from '../../domain/account/account-record';
import { summarizeSnapshotInput } from '../../domain/account/vault-records';
import type { useArtifactCombinationsStore } from '../library/artifact-combinations';
import type { useCharacterLoadoutsStore } from '../library/character-loadouts';
import type { useSavedTeamsStore } from '../library/saved-teams';

type LoadoutsStore = ReturnType<typeof useCharacterLoadoutsStore>;
type CombinationsStore = ReturnType<typeof useArtifactCombinationsStore>;
type SavedTeamsStore = ReturnType<typeof useSavedTeamsStore>;

export interface AccountContentSnapshot {
  account: LocalAccount;
  loadouts: LoadoutsStore['loadouts'];
  combinations: CombinationsStore['combinations'];
  teams: SavedTeamsStore['teams'];
  characterFavorites: LoadoutsStore['favorites'];
  artifactFavorites: CombinationsStore['artifactFavorites'];
  effectiveStats: LoadoutsStore['effective'];
}

export interface AccountContentSnapshotCoordinator {
  read(): AccountContentSnapshot;
  summarize(): AccountSummaryCounts;
  apply(record: FullAccountRecord, options?: { savedSnapshot?: string | null; resetNotice?: boolean }): string | null;
}

export function createAccountContentSnapshotCoordinator(stores: {
  account: Ref<LocalAccount>;
  loadAccountSnapshot: (next: LocalAccount, options?: { savedSnapshot?: string | null; resetNotice?: boolean }) => string | null;
  loadouts: LoadoutsStore;
  combinations: CombinationsStore;
  teams: SavedTeamsStore;
}): AccountContentSnapshotCoordinator {
  function read(): AccountContentSnapshot {
    const account = toRaw(stores.account.value);
    return {
      account,
      loadouts: toRaw(stores.loadouts.loadouts).map(item => toRaw(item)),
      combinations: toRaw(stores.combinations.combinations).map(item => toRaw(item)),
      teams: stores.teams.teamsForAccount(account.id).map(team => toRaw(team)),
      characterFavorites: toRaw(stores.loadouts.favorites),
      artifactFavorites: toRaw(stores.combinations.artifactFavorites),
      effectiveStats: toRaw(stores.loadouts.effective),
    };
  }

  function summarize(): AccountSummaryCounts {
    const account = toRaw(stores.account.value);
    return summarizeSnapshotInput({
      account,
      loadouts: toRaw(stores.loadouts.loadouts),
      combinations: toRaw(stores.combinations.combinations),
      teams: stores.teams.teamsForAccount(account.id),
      characterFavorites: toRaw(stores.loadouts.favorites),
      artifactFavorites: toRaw(stores.combinations.artifactFavorites),
      effectiveStats: toRaw(stores.loadouts.effective),
    });
  }

  function apply(
    record: FullAccountRecord,
    options?: { savedSnapshot?: string | null; resetNotice?: boolean },
  ): string | null {
    const mirror = stores.loadAccountSnapshot(record.account, options);
    stores.loadouts.loadSnapshot({
      loadouts: record.extras.loadouts,
      favorites: record.extras.characterFavorites,
      effective: record.extras.effectiveStats,
    });
    stores.combinations.loadSnapshot(record.extras.combinations);
    stores.combinations.loadArtifactFavoritesSnapshot(record.extras.artifactFavorites);
    stores.teams.loadSnapshot(record.extras.teams.map(team => ({ ...team, accountId: record.account.id })));
    return mirror;
  }

  return { read, summarize, apply };
}
