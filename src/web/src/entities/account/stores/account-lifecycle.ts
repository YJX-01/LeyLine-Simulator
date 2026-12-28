import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

type AccountEvictionScope = 'all' | 'timeline' | 'calculator';

/** Minimal reactive bridge tracking active account identity and eviction epochs without heavy store coupling. */
export const useAccountLifecycleStore = defineStore('account-lifecycle', () => {
  const activeAccountId = ref('');
  const accountEpochs = ref<Record<string, number>>({});
  const evictedAccount = shallowRef<{ id: string; scope: AccountEvictionScope; seq: number }>();
  const clearedAllSeq = ref(0);
  let sequence = 0;

  function epochFor(accountId: string): number {
    return accountEpochs.value[accountId] ?? 0;
  }

  function sessionKeyFor(accountId: string): string {
    return `${clearedAllSeq.value}:${accountId}:${epochFor(accountId)}`;
  }

  function setActiveAccountId(id: string) {
    activeAccountId.value = id;
  }

  function notifyAccountEvicted(accountId: string, scope: AccountEvictionScope = 'all') {
    if (scope !== 'timeline') {
      accountEpochs.value = {
        ...accountEpochs.value,
        [accountId]: (accountEpochs.value[accountId] ?? 0) + 1,
      };
    }
    evictedAccount.value = { id: accountId, scope, seq: ++sequence };
  }

  function notifyAllEvicted() {
    accountEpochs.value = {};
    clearedAllSeq.value++;
  }

  return {
    activeAccountId,
    accountEpochs,
    evictedAccount,
    clearedAllSeq,
    epochFor,
    sessionKeyFor,
    setActiveAccountId,
    notifyAccountEvicted,
    notifyAllEvicted,
  };
});

/** KeepAlive retains old instances when a restored account reuses the same ID. */
export function useAccountSessionGuard(accountId: string) {
  const lifecycle = useAccountLifecycleStore();
  const ownerKey = lifecycle.sessionKeyFor(accountId);
  return () => lifecycle.sessionKeyFor(accountId) === ownerKey;
}
