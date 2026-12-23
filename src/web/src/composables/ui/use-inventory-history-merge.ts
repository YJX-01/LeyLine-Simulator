import { useAccountStore } from '../../stores/account/account';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import { cloneAccount, type AccountArtifact, type LocalAccount } from '../../domain/account/account';
import { orderedArtifactContent, mergeShowcaseRolls } from '../../domain/account/showcase-inventory';

/** Share verified enhancement metadata with unchanged references, never changed equipment. */
export function useInventoryHistoryMerge() {
  const account = useAccountStore();
  const loadouts = useCharacterLoadoutsStore();
  const groups = useArtifactCombinationsStore();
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
    const configurations = loadouts.loadouts.map(item => {
      if (item.accountId !== next.id) return item;
      const snapshot = cloneAccount(item.snapshot);
      snapshot.artifacts = snapshot.artifacts.map(merge);
      return { ...item, snapshot };
    });
    const combinations = groups.combinations.map(item =>
      item.accountId === next.id ? { ...item, items: item.items.map(merge) } : item,
    );
    loadouts.replaceAll(configurations, () => groups.replaceAll(combinations, () => account.commitEdit(next)));
  };
}
