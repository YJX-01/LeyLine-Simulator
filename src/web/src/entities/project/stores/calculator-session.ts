import { defineStore, storeToRefs } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import type { AxisResponse, Build, DamageCalculatorDocument, Project, StatKey } from '@leyline/schema';
import type { TeamConfigurationRef } from '../../account/model/team-members';
import type { TimelineAnalysisScope } from '../analysis/types';
import type { CalculatorBuff } from '../../combat';
import { useAccountLifecycleStore } from '../../account/stores/account-lifecycle';

interface PendingTimelineAnalysisIntent {
  accountId: string;
  scope: TimelineAnalysisScope;
  recordIds?: string[];
  timeRange?: { startMs: number; endMs: number };
  seq: number;
}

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
  working: boolean;
  effectiveStats: readonly StatKey[];
  linkedConfiguration?: TeamConfigurationRef;
}

/** Bridge each account's active calculator draft to analysis pages as an isolated read-only session snapshot. */
export const useCalculatorSessionStore = defineStore('calculator-session', () => {
  const accountLifecycle = useAccountLifecycleStore();
  const { activeAccountId, evictedAccount, clearedAllSeq } = storeToRefs(accountLifecycle);
  const snapshots = shallowRef<Record<string, CalculatorSessionSnapshot>>({});
  const lastAccountId = ref('');
  const revision = ref(0);
  const pendingImport = shallowRef<{ accountId: string; document: DamageCalculatorDocument; seq: number }>();
  const pendingBuild = shallowRef<{ accountId: string; build: Build; seq: number }>();
  const pendingTimelineAnalysis = shallowRef<PendingTimelineAnalysisIntent>();
  let sequence = 0;

  const snapshot = computed(() => (lastAccountId.value ? snapshots.value[lastAccountId.value] : undefined));

  function snapshotFor(accountId: string): CalculatorSessionSnapshot | undefined {
    return accountId ? snapshots.value[accountId] : undefined;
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

  function clearSnapshot(accountId?: string) {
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

  watch(
    evictedAccount,
    entry => {
      if (!entry) return;
      if (entry.scope !== 'timeline') {
        clearSnapshot(entry.id);
        if (pendingImport.value?.accountId === entry.id) pendingImport.value = undefined;
        if (pendingBuild.value?.accountId === entry.id) pendingBuild.value = undefined;
      }
      if (entry.scope !== 'calculator' && pendingTimelineAnalysis.value?.accountId === entry.id) {
        pendingTimelineAnalysis.value = undefined;
      }
    },
    { flush: 'sync' },
  );

  watch(
    clearedAllSeq,
    () => {
      clearSnapshot();
      pendingImport.value = undefined;
      pendingBuild.value = undefined;
      pendingTimelineAnalysis.value = undefined;
    },
    { flush: 'sync' },
  );

  function requestImport(accountId: string, document: DamageCalculatorDocument) {
    if (!accountId) return;
    pendingImport.value = { accountId, document, seq: ++sequence };
  }

  function consumePendingImport(accountId: string): DamageCalculatorDocument | undefined {
    const current = pendingImport.value;
    if (!current || current.accountId !== accountId) return undefined;
    pendingImport.value = undefined;
    return current.document;
  }

  function requestApplyBuild(accountId: string, build: Build) {
    if (!accountId) return;
    pendingBuild.value = { accountId, build, seq: ++sequence };
  }

  function consumePendingBuild(accountId: string): Build | undefined {
    const current = pendingBuild.value;
    if (!current || current.accountId !== accountId) return undefined;
    pendingBuild.value = undefined;
    return current.build;
  }

  function requestTimelineAnalysis(
    accountId: string,
    payload: Omit<PendingTimelineAnalysisIntent, 'accountId' | 'seq'>,
  ) {
    if (!accountId) return;
    pendingTimelineAnalysis.value = {
      accountId,
      scope: payload.scope,
      ...(payload.recordIds ? { recordIds: [...new Set(payload.recordIds)] } : {}),
      ...(payload.timeRange ? { timeRange: { ...payload.timeRange } } : {}),
      seq: ++sequence,
    };
  }

  function consumePendingTimelineAnalysis(accountId: string): PendingTimelineAnalysisIntent | undefined {
    const current = pendingTimelineAnalysis.value;
    if (!current || current.accountId !== accountId) return undefined;
    pendingTimelineAnalysis.value = undefined;
    return current;
  }

  return {
    activeAccountId,
    snapshot,
    snapshots,
    revision,
    evictedAccount,
    clearedAllSeq,
    pendingImport,
    pendingBuild,
    pendingTimelineAnalysis,
    snapshotFor,
    epochFor: accountLifecycle.epochFor,
    publish,
    clearSnapshot,
    requestImport,
    consumePendingImport,
    requestApplyBuild,
    consumePendingBuild,
    requestTimelineAnalysis,
    consumePendingTimelineAnalysis,
  };
});
