import { useAccountStore } from '../../stores/account/account';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import { cloneAccount, type AccountArtifact, type LocalAccount } from '../../domain/account/account';
import { detachAccountArtifact, detachArtifact, removeInventoryArtifact } from '../../domain/account/artifact-references';
import { mergeShowcaseRolls, orderedArtifactContent } from '../../domain/account/showcase-inventory';

function useInventoryMutationStores() {
  return {
    account: useAccountStore(),
    loadouts: useCharacterLoadoutsStore(),
    combinations: useArtifactCombinationsStore(),
  };
}

function commitInventoryMutation(
  stores: ReturnType<typeof useInventoryMutationStores>,
  configurations: ReturnType<typeof useCharacterLoadoutsStore>['loadouts'],
  groups: ReturnType<typeof useArtifactCombinationsStore>['combinations'],
  next: LocalAccount,
  beforeAccountCommit?: (commit: () => void) => void,
) {
  const commitAccount = () => stores.account.commitEdit(next);
  stores.loadouts.replaceAll(configurations, () =>
    stores.combinations.replaceAll(groups, () => {
      if (beforeAccountCommit) beforeAccountCommit(commitAccount);
      else commitAccount();
    }),
  );
}

/** Inventory deletion detaches saved references in one rollback-protected operation. */
export function useArtifactRemoval() {
  const stores = useInventoryMutationStores();
  return (id: string) => {
    const owner = stores.account.account.id;
    const next = removeInventoryArtifact(stores.account.account, id);
    const configurations = stores.loadouts.loadouts.map(item =>
      item.accountId === owner ? { ...item, snapshot: detachAccountArtifact(item.snapshot, id) } : item,
    );
    const groups = stores.combinations.combinations.map(item =>
      item.accountId === owner ? { ...item, items: item.items.map(piece => (piece.id === id ? detachArtifact(piece) : piece)) } : item,
    );
    commitInventoryMutation(
      stores,
      configurations,
      groups,
      next,
      commit => stores.combinations.removeArtifactFavorite(owner, id, commit),
    );
  };
}

/** Share verified enhancement metadata with unchanged references, never changed equipment. */
export function useInventoryHistoryMerge() {
  const stores = useInventoryMutationStores();
  return (next: LocalAccount) => {
    const index = new Map(next.artifacts.map(item => [item.id, item]));
    function merge(item: AccountArtifact) {
      const current = index.get(item.id);
      if (
        item.inventoryId === null
        || !item.real
        || current?.rollSource !== 'showcase'
        || orderedArtifactContent(item) !== orderedArtifactContent(current)
      ) {
        return item;
      }
      return mergeShowcaseRolls(item, current);
    }
    const configurations = stores.loadouts.loadouts.map(item => {
      if (item.accountId !== next.id) return item;
      const snapshot = cloneAccount(item.snapshot);
      snapshot.artifacts = snapshot.artifacts.map(merge);
      return { ...item, snapshot };
    });
    const combinations = stores.combinations.combinations.map(item =>
      item.accountId === next.id ? { ...item, items: item.items.map(merge) } : item,
    );
    commitInventoryMutation(stores, configurations, combinations, next);
  };
}
