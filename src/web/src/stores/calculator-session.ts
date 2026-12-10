import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import type { AxisResponse, Build, DamageCalculatorDocument, Project, StatKey } from '@leyline/schema';
import type { TeamConfigurationRef } from '../domain/account/team-members';
import type { CalculatorBuff } from '../domain/calculator/buffs';

export interface CalculatorSessionSnapshot {
  revision: number;
  accountId: string;
  document: DamageCalculatorDocument;
  selectedLabel: string;
  roleName?: string;
  teamName?: string;
  standalone?: Project['timeline'][number]['reactionEvent'];
  buffs: readonly CalculatorBuff[];
  criticalPoint?: AxisResponse['result']['points'][number];
  expectedPoint?: AxisResponse['result']['points'][number];
  baselineCriticalPoint?: AxisResponse['result']['points'][number];
  baselineExpectedPoint?: AxisResponse['result']['points'][number];
  working: boolean;
  effectiveStats: readonly StatKey[];
  linkedConfiguration?: TeamConfigurationRef;
  applyBuild?: (build: Build) => void;
}

/** Bridge each account's active calculator draft to analysis pages as an isolated read-only session snapshot. */
export const useCalculatorSessionStore = defineStore('calculator-session', () => {
  const activeAccountId = ref('');
  const snapshots = shallowRef<Record<string, CalculatorSessionSnapshot>>({});
  const lastAccountId = ref('');
  const revision = ref(0);
  const accountEpochs = ref<Record<string, number>>({});
  const evictedAccount = shallowRef<{ id: string; seq: number }>();
  const clearedAllSeq = ref(0);
  let sequence = 0;

  function setActiveAccountId(id: string) {
    activeAccountId.value = id;
  }

  const snapshot = computed(() => (lastAccountId.value ? snapshots.value[lastAccountId.value] : undefined));

  function snapshotFor(accountId: string): CalculatorSessionSnapshot | undefined {
    return accountId ? snapshots.value[accountId] : undefined;
  }

  function epochFor(accountId: string): number {
    return accountEpochs.value[accountId] ?? 0;
  }

  function publish(data: Omit<CalculatorSessionSnapshot, 'revision'>) {
    const nextRevision = ++sequence;
    revision.value = nextRevision;
    lastAccountId.value = data.accountId;
    snapshots.value = {
      ...snapshots.value,
      [data.accountId]: { ...data, revision: nextRevision },
    };
  }

  function clear(accountId?: string) {
    if (!accountId) {
      snapshots.value = {};
      lastAccountId.value = '';
      return;
    }
    if (!Object.hasOwn(snapshots.value, accountId)) return;
    const next = { ...snapshots.value };
    delete next[accountId];
    snapshots.value = next;
    if (lastAccountId.value === accountId) lastAccountId.value = '';
  }

  function evictAccount(accountId: string) {
    clear(accountId);
    accountEpochs.value = {
      ...accountEpochs.value,
      [accountId]: (accountEpochs.value[accountId] ?? 0) + 1,
    };
    evictedAccount.value = { id: accountId, seq: ++sequence };
  }

  function evictAll() {
    clear();
    accountEpochs.value = {};
    clearedAllSeq.value++;
  }

  return {
    activeAccountId,
    snapshot,
    snapshots,
    revision,
    evictedAccount,
    clearedAllSeq,
    setActiveAccountId,
    snapshotFor,
    epochFor,
    publish,
    clear,
    evictAccount,
    evictAll,
  };
});
