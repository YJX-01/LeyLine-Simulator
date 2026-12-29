import { computed, ref, toRaw, watch, type Ref } from 'vue';
import type { LocalAccount } from '../model/account';
import {
  clearAccountRecord,
  cloneAccountRecord,
  previewAccountBundleImport,
  summarizeAccountRecord,
  type AccountImportConflictMode,
  type AccountImportPreview,
  type AccountProfileMeta,
  type ClearAccountScope,
  type FullAccountRecord,
} from '../model/account-bundle';
import {
  applyProfileMetaPatch,
  assembleAccountRecord,
  buildProfileIndex,
  createFreshDefaultAccountRecord,
  createNewAccountRecord,
  markProfilesExported,
  nextProfileOrder,
  overlayAllProfileMeta,
  overlayProfileMeta,
  planImportMerge,
  planImportReplaceAll,
  planProfileDeletion,
  reorderVaultProfiles,
  sortVaultProfiles,
  upsertProfileIndex,
  type ProfileMetaPatch,
} from '../model/vault-records';
import {
  clearAxisRecoveries,
  clearCalculatorDrafts,
  clearVault,
  deleteAxisRecovery,
  deleteCalculatorDraft,
  hydrateAxisRecoveries,
  loadAllVaultRecords,
  loadVaultRecord,
  loadVaultRegistry,
  saveVaultBatch,
  saveVaultRegistry,
  seedVaultIfEmpty,
  type VaultProfileIndex,
} from '../storage/account-vault';
import {
  exportMonaAccountJson,
  formatMonaExportNotice,
  loadMonaExportData,
  saveAccountBundleFile,
  type MonaDownloadResult,
} from '../storage/mona-export-io';
import {
  clearAllSavedDamages,
  deleteSavedDamageByAccount,
  exportAccountDamages,
  restoreAccountDamages,
} from '../storage/saved-damage';
import {
  clearAllSavedTimelines,
  deleteSavedTimelinesByAccount,
  exportAccountTimelines,
  restoreAccountTimelines,
} from '../storage/saved-timeline';
import {
  clearAllTimelineSnippets,
  deleteTimelineSnippetsByAccount,
  exportAccountTimelineSnippets,
  importAccountTimelineSnippets,
} from '../storage/saved-timeline-snippets';
import { useArtifactCombinationsStore } from './artifact-combinations';
import { useCharacterLoadoutsStore } from './character-loadouts';
import { useSavedTeamsStore } from './saved-teams';
import { useAccountLifecycleStore } from './account-lifecycle';

export type { MonaDownloadResult };

type AccountDeps = {
  account: Ref<LocalAccount>;
  revision: Ref<number>;
  loadAccountSnapshot: (next: LocalAccount, options?: { savedSnapshot?: string | null; resetNotice?: boolean }) => void;
  updateMetadata: (patch: { name?: string; uid?: string }) => void;
};

function createVaultState(deps: AccountDeps) {
  const loadouts = useCharacterLoadoutsStore();
  const combinations = useArtifactCombinationsStore();
  const accountLifecycle = useAccountLifecycleStore();
  const teams = useSavedTeamsStore();
  const profiles = ref<VaultProfileIndex[]>([]);
  const activeAccountId = ref(deps.account.value.id);
  const hydrated = ref(false);
  const vaultBusy = ref(false);
  const vaultError = ref('');
  const vaultNotice = ref('');
  const flags = { applying: false, dirty: false };
  let writeQueue: Promise<void> = Promise.resolve();

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueue.then(task, task);
    writeQueue = run.then(() => undefined, () => undefined);
    return run;
  };

  const readSnapshot = () => {
    const account = toRaw(deps.account.value);
    return {
      account,
      loadouts: toRaw(loadouts.loadouts).map(toRaw),
      combinations: toRaw(combinations.combinations).map(toRaw),
      teams: teams.teamsForAccount(account.id).map(toRaw),
      characterFavorites: toRaw(loadouts.favorites),
      artifactFavorites: toRaw(combinations.artifactFavorites),
      effectiveStats: toRaw(loadouts.effective),
    };
  };

  const captureActive = (baseMeta?: AccountProfileMeta) =>
    assembleAccountRecord({ ...readSnapshot(), baseMeta, fallbackOrder: profiles.value.length });

  const applyRecord = (record: FullAccountRecord, resetNotice = true) => {
    flags.applying = true;
    try {
      deps.loadAccountSnapshot(record.account, { resetNotice });
      loadouts.loadSnapshot({
        loadouts: record.extras.loadouts,
        favorites: record.extras.characterFavorites,
        effective: record.extras.effectiveStats,
      });
      combinations.loadSnapshot(record.extras.combinations);
      combinations.loadArtifactFavoritesSnapshot(record.extras.artifactFavorites);
      teams.loadSnapshot(record.extras.teams.map(team => ({ ...team, accountId: record.account.id })));
    } finally {
      flags.applying = false;
    }
  };

  const persistRegistry = async (nextProfiles: VaultProfileIndex[], nextActiveId = activeAccountId.value) => {
    await saveVaultRegistry({ activeAccountId: nextActiveId, profiles: nextProfiles });
    activeAccountId.value = nextActiveId;
    profiles.value = nextProfiles;
  };

  const persistBatch = async (
    nextActiveId: string,
    nextProfiles: VaultProfileIndex[],
    upserts: readonly FullAccountRecord[],
    deleteIds: readonly string[] = [],
  ) => {
    const sizes = await saveVaultBatch({ activeAccountId: nextActiveId, profiles: nextProfiles }, upserts, deleteIds);
    activeAccountId.value = nextActiveId;
    profiles.value = nextProfiles.map(p => ({ ...p, byteSize: sizes.get(p.meta.id) ?? p.byteSize }));
  };

  const activate = async (
    record: FullAccountRecord,
    nextProfiles: VaultProfileIndex[],
    notice: string,
    upserts: readonly FullAccountRecord[] = [record],
    deleteIds: readonly string[] = [],
  ) => {
    applyRecord(record, true);
    await persistBatch(record.meta.id, nextProfiles, upserts, deleteIds);
    flags.dirty = false;
    vaultNotice.value = notice;
  };

  const loadRecord = async (accountId: string, missingError: string) => {
    const meta = profiles.value.find(p => p.meta.id === accountId)?.meta;
    const loaded = accountId === activeAccountId.value ? captureActive(meta) : await loadVaultRecord(accountId);
    if (!loaded) throw new Error(missingError);
    return overlayProfileMeta(loaded, meta);
  };

  return {
    deps,
    loadouts,
    combinations,
    accountLifecycle,
    teams,
    profiles,
    activeAccountId,
    hydrated,
    vaultBusy,
    vaultError,
    vaultNotice,
    flags,
    enqueue,
    readSnapshot,
    captureActive,
    applyRecord,
    persistRegistry,
    persistBatch,
    activate,
    loadRecord,
  };
}

type VaultState = ReturnType<typeof createVaultState>;

function createVaultSync(s: VaultState) {
  let hydratePromise: Promise<void> | undefined;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (syncTimer !== undefined) {
      clearTimeout(syncTimer);
      syncTimer = undefined;
    }
  };

  const loadFromRegistry = async (
    registry: NonNullable<Awaited<ReturnType<typeof loadVaultRegistry>>>,
  ): Promise<boolean> => {
    const ordered = [
      ...registry.profiles.filter(p => p.meta.id === registry.activeAccountId),
      ...registry.profiles.filter(p => p.meta.id !== registry.activeAccountId),
    ];
    let target: VaultProfileIndex | undefined;
    let loaded: FullAccountRecord | undefined;
    for (const candidate of ordered) {
      loaded = await loadVaultRecord(candidate.meta.id);
      if (loaded) {
        target = candidate;
        break;
      }
    }
    if (!loaded || !target) return false;
    const active = overlayProfileMeta(loaded, target.meta);
    s.applyRecord(active, false);
    if (registry.activeAccountId !== active.meta.id) {
      await s.persistRegistry(registry.profiles, active.meta.id);
    } else {
      s.profiles.value = registry.profiles;
      s.activeAccountId.value = active.meta.id;
    }
    s.flags.dirty = false;
    s.hydrated.value = true;
    return true;
  };

  const seedFresh = async () => {
    const id = s.deps.account.value.id;
    if (!s.teams.error && s.teams.teams.some(t => !t.accountId)) {
      s.teams.assignMissingAccountIds(id, new Set([id]));
    }
    const record = s.captureActive();
    const initialProfiles = [buildProfileIndex(record)];
    const { seeded, byteSize } = await seedVaultIfEmpty(
      { activeAccountId: record.meta.id, profiles: initialProfiles },
      record,
    );
    if (!seeded) {
      const concurrent = await loadVaultRegistry();
      if (concurrent?.profiles.length && await loadFromRegistry(concurrent)) return;
      await s.persistBatch(record.meta.id, initialProfiles, [record]);
    } else {
      s.activeAccountId.value = record.meta.id;
      s.profiles.value = initialProfiles.map(p => ({ ...p, byteSize }));
    }
    s.flags.dirty = false;
    s.hydrated.value = true;
  };

  const hydrate = () => (
    s.hydrated.value
      ? Promise.resolve()
      : (hydratePromise ??= s.enqueue(async () => {
        const [registry] = await Promise.all([loadVaultRegistry(), hydrateAxisRecoveries()]);
        if (!registry?.profiles.length) return seedFresh();
        if (await loadFromRegistry(registry)) return;
        await clearVault();
        return seedFresh();
      }).finally(() => {
        hydratePromise = undefined;
      }))
  );

  const flushNow = async () => {
    clearTimer();
    if (!s.hydrated.value || !s.flags.dirty) return;
    const existing = s.profiles.value.find(p => p.meta.id === toRaw(s.deps.account.value).id);
    const record = s.captureActive(existing?.meta);
    await s.persistBatch(
      record.meta.id,
      upsertProfileIndex(s.profiles.value, buildProfileIndex(record, existing?.byteSize ?? 0)),
      [record],
    );
    s.flags.dirty = false;
  };

  const flushActive = () => {
    clearTimer();
    return s.enqueue(flushNow);
  };

  const runExclusive = async <T>(task: () => Promise<T>, flush = true): Promise<T> => {
    await hydrate();
    if (s.vaultBusy.value) throw new Error('正在处理其他账号操作，请稍候。');
    s.vaultBusy.value = true;
    s.vaultError.value = '';
    s.vaultNotice.value = '';
    try {
      return await s.enqueue(async () => {
        if (flush) await flushNow();
        return task();
      });
    } finally {
      s.vaultBusy.value = false;
    }
  };

  watch(
    [
      () => s.deps.revision.value,
      () => s.loadouts.loadouts,
      () => s.loadouts.favorites,
      () => s.loadouts.effective,
      () => s.combinations.combinations,
      () => s.combinations.artifactFavorites,
      () => s.teams.teams,
    ],
    () => {
      if (s.flags.applying || !s.hydrated.value) return;
      s.flags.dirty = true;
      clearTimer();
      syncTimer = setTimeout(() => {
        syncTimer = undefined;
        void flushActive().catch(() => {});
      }, 150);
    },
    { flush: 'sync' },
  );

  return { hydrate, flushActive, clearTimer, runExclusive };
}

type VaultSync = ReturnType<typeof createVaultSync>;

function stripSidecarExtras(record: FullAccountRecord): FullAccountRecord {
  if (!record.extras.savedTimelines && !record.extras.savedTimelineSnippets && !record.extras.savedDamages && !record.extras.drafts) return record;
  const { savedTimelines: _t, savedTimelineSnippets: _s, savedDamages: _d, drafts: _w, ...coreExtras } = record.extras;
  return { ...record, extras: coreExtras };
}

async function attachSidecarForExport(record: FullAccountRecord, includeDrafts = true): Promise<FullAccountRecord> {
  const [timelines, snippets, damages] = await Promise.all([
    exportAccountTimelines(record.meta.id, includeDrafts),
    exportAccountTimelineSnippets(record.meta.id),
    exportAccountDamages(record.meta.id, includeDrafts),
  ]);
  const drafts = timelines.draft || damages.draft
    ? { ...(timelines.draft ? { timeline: timelines.draft } : {}), ...(damages.draft ? { calculator: damages.draft } : {}) }
    : undefined;
  return {
    ...record,
    extras: {
      ...record.extras,
      ...(timelines.saved.length ? { savedTimelines: timelines.saved } : {}),
      ...(snippets.length ? { savedTimelineSnippets: snippets } : {}),
      ...(damages.saved.length ? { savedDamages: damages.saved } : {}),
      ...(drafts ? { drafts } : {}),
    },
  };
}

async function persistImportedSidecars(records: readonly FullAccountRecord[]): Promise<void> {
  for (const record of records) {
    await Promise.all([
      restoreAccountTimelines(record.meta.id, record.extras.savedTimelines ?? [], record.extras.drafts?.timeline),
      importAccountTimelineSnippets(record.meta.id, record.extras.savedTimelineSnippets ?? []),
      restoreAccountDamages(record.meta.id, record.extras.savedDamages ?? [], record.extras.drafts?.calculator),
    ]);
  }
}

function createAccountActions(s: VaultState, sync: VaultSync) {
  const appendRecord = async (record: FullAccountRecord, notice: string) => {
    await s.activate(record, [...s.profiles.value, buildProfileIndex(record)], notice);
    return record.meta.id;
  };

  const loadAndApply = async (target: VaultProfileIndex, errMsg: string) => {
    const loaded = await loadVaultRecord(target.meta.id);
    if (!loaded) throw new Error(errMsg);
    const record = overlayProfileMeta(loaded, target.meta);
    s.applyRecord(record, true);
    return record;
  };

  return {
    createProfile: (input?: { name?: string; uid?: string; note?: string }) =>
      sync.runExclusive(() => {
        const created = createNewAccountRecord(s.profiles.value, input);
        return appendRecord(created, `已新建并切换至账号「${created.meta.name}」。`);
      }),

    cloneProfile: (sourceId: string) =>
      sync.runExclusive(async () => {
        const source = await attachSidecarForExport(
          await s.loadRecord(sourceId, '源账号资料读取失败，未能复制。'),
          false,
        );
        const cloned = cloneAccountRecord(
          source,
          s.profiles.value.map(p => p.meta.name),
          nextProfileOrder(s.profiles.value),
        );
        await persistImportedSidecars([cloned]);
        return appendRecord(stripSidecarExtras(cloned), `已复制账号并切换至「${cloned.meta.name}」。`);
      }),

    switchAccount: (targetId: string) =>
      sync.runExclusive(async () => {
        if (targetId === s.activeAccountId.value) return;
        const target = s.profiles.value.find(p => p.meta.id === targetId);
        if (!target) throw new Error('目标账号已不存在，请刷新后重试。');
        const record = await loadAndApply(target, '目标账号资料读取失败，当前账号保持不变。');
        await s.persistRegistry(s.profiles.value, targetId);
        s.flags.dirty = false;
        s.vaultNotice.value = `已切换至账号「${record.meta.name}」。`;
      }),

    updateProfileMeta: (accountId: string, patch: ProfileMetaPatch) =>
      sync.runExclusive(async () => {
        const idx = s.profiles.value.findIndex(p => p.meta.id === accountId);
        if (idx < 0) throw new Error('账号已不存在。');
        const nextMeta = applyProfileMetaPatch(s.profiles.value[idx].meta, patch);
        if (accountId === s.activeAccountId.value && (patch.name !== undefined || patch.uid !== undefined)) {
          s.deps.updateMetadata({
            ...(patch.name !== undefined ? { name: nextMeta.name } : {}),
            ...(patch.uid !== undefined ? { uid: nextMeta.uid ?? '' } : {}),
          });
          s.flags.dirty = true;
        }
        await s.persistRegistry(s.profiles.value.map((entry, i) => (i === idx ? { ...entry, meta: nextMeta } : entry)));
      }, false),

    moveProfile: (accountId: string, direction: 'up' | 'down') =>
      sync.runExclusive(async () => {
        const next = reorderVaultProfiles(s.profiles.value, accountId, direction);
        if (next) await s.persistRegistry(next);
      }, false),

    clearCurrentAccount: (scope: ClearAccountScope) =>
      sync.runExclusive(async () => {
        const activeId = s.activeAccountId.value;
        const activeMeta = s.profiles.value.find(p => p.meta.id === activeId)?.meta;
        const cleared = clearAccountRecord(s.captureActive(activeMeta), scope);
        if (scope.timelines) {
          await Promise.all([
            deleteSavedTimelinesByAccount(activeId).catch(() => {}),
            deleteTimelineSnippetsByAccount(activeId).catch(() => {}),
          ]);
          deleteAxisRecovery(activeId);
        }
        if (scope.damages) {
          await deleteSavedDamageByAccount(activeId).catch(() => {});
          deleteCalculatorDraft(activeId);
        }
        await s.activate(
          cleared,
          s.profiles.value.map(p => (p.meta.id === cleared.meta.id ? buildProfileIndex(cleared) : p)),
          `已按所选范围清空账号「${cleared.meta.name}」。`,
        );
        if (scope.timelines || scope.damages) {
          const evictionScope = scope.timelines && scope.damages
            ? 'all'
            : scope.timelines
              ? 'timeline'
              : 'calculator';
          s.accountLifecycle.notifyAccountEvicted(activeId, evictionScope);
        }
      }),

    deleteProfile: (targetId: string) =>
      sync.runExclusive(async () => {
        const { target, remaining, fallback } = planProfileDeletion(s.profiles.value, targetId);
        const nextActiveId = targetId === s.activeAccountId.value
          ? (await loadAndApply(fallback, '切换下一个账号失败，原账号未删除。')).meta.id
          : s.activeAccountId.value;
        await s.persistBatch(nextActiveId, remaining, [], [targetId]);
        await Promise.all([
          deleteSavedDamageByAccount(targetId).catch(() => {}),
          deleteSavedTimelinesByAccount(targetId).catch(() => {}),
          deleteTimelineSnippetsByAccount(targetId).catch(() => {}),
        ]);
        deleteAxisRecovery(targetId);
        deleteCalculatorDraft(targetId);
        s.accountLifecycle.notifyAccountEvicted(targetId);
        s.flags.dirty = false;
        s.vaultNotice.value = `已删除账号「${target.meta.name}」。`;
      }),

    clearAllAccounts: () =>
      sync.runExclusive(async () => {
        sync.clearTimer();
        await Promise.all([
          clearVault(),
          clearAllSavedDamages().catch(() => {}),
          clearAllSavedTimelines().catch(() => {}),
          clearAllTimelineSnippets().catch(() => {}),
        ]);
        s.accountLifecycle.notifyAllEvicted();
        const fresh = createFreshDefaultAccountRecord();
        await s.activate(fresh, [buildProfileIndex(fresh)], '已清空全部账号资料，界面设置保持不变。');
      }, false),
  };
}

function createTransferActions(s: VaultState, sync: VaultSync) {
  const saveExport = async (
    records: readonly FullAccountRecord[],
    scope: 'single' | 'all',
    activeId: string,
    filename: string,
    cancelMsg: string,
    okMsg: string,
  ) => {
    if (!await saveAccountBundleFile(records, scope, activeId, filename)) {
      s.vaultNotice.value = cancelMsg;
      return false;
    }
    const ids = records.map(entry => entry.meta.id);
    await s.persistRegistry(markProfilesExported(s.profiles.value, ids));
    if (ids.includes(s.activeAccountId.value)) s.flags.dirty = true;
    s.vaultNotice.value = okMsg;
    return true;
  };

  return {
    exportAccount: (accountId = s.activeAccountId.value) =>
      sync.runExclusive(async () => {
        await hydrateAxisRecoveries();
        const record = await attachSidecarForExport(
          await s.loadRecord(accountId, '未能读取目标账号资料。'),
        );
        return saveExport(
          [record],
          'single',
          accountId,
          `${record.meta.name}.account.json`,
          '已取消导出，当前账号资料保留。',
          `已导出账号「${record.meta.name}」完整备份（含圣遗物库、时间轴与伤害记录）。`,
        );
      }),

    exportAllAccounts: () =>
      sync.runExclusive(async () => {
        await hydrateAxisRecoveries();
        const loaded = await loadAllVaultRecords(sortVaultProfiles(s.profiles.value).map(p => p.meta.id));
        if (!loaded.length) throw new Error('没有可导出的账号资料。');
        const enriched = await Promise.all(
          overlayAllProfileMeta(loaded, s.profiles.value).map(entry => attachSidecarForExport(entry)),
        );
        return saveExport(
          enriched,
          'all',
          s.activeAccountId.value,
          `地脉全部账号备份-${new Date().toISOString().slice(0, 10)}.accounts.json`,
          '已取消全部账号导出。',
          `已导出全部 ${loaded.length} 个账号完整备份。`,
        );
      }),

    previewImport: async (rawText: string): Promise<AccountImportPreview> => {
      await sync.hydrate();
      return previewAccountBundleImport(rawText, s.profiles.value.map(p => p.meta));
    },

    applyImport: (
      preview: AccountImportPreview,
      options: { conflictMode: AccountImportConflictMode; replaceAll?: boolean },
    ) =>
      sync.runExclusive(async () => {
        if (options.replaceAll) {
          const plan = planImportReplaceAll(preview, s.profiles.value);
          await Promise.all([
            clearAllSavedTimelines().catch(() => {}),
            clearAllTimelineSnippets().catch(() => {}),
            clearAllSavedDamages().catch(() => {}),
          ]);
          clearAxisRecoveries();
          clearCalculatorDrafts();
          await persistImportedSidecars(plan.records);
          const stripped = plan.records.map(stripSidecarExtras);
          const strippedTarget = stripSidecarExtras(plan.targetRecord);
          const nextProfiles = stripped.map(record => buildProfileIndex(record));
          s.accountLifecycle.notifyAllEvicted();
          await s.activate(
            strippedTarget,
            nextProfiles,
            `已导入并替换为 ${plan.records.length} 个账号。`,
            stripped,
            plan.deleteIds,
          );
          return { added: plan.added, updated: plan.updated };
        }
        const existingIds = new Set(s.profiles.value.map(p => p.meta.id));
        const plan = planImportMerge(preview, s.profiles.value, s.activeAccountId.value, options.conflictMode);
        await persistImportedSidecars(plan.upserts);
        const strippedUpserts = plan.upserts.map(stripSidecarExtras);
        const strippedById = new Map(strippedUpserts.map(r => [r.meta.id, r]));
        const nextProfiles = plan.nextProfiles.map(entry => {
          const updated = strippedById.get(entry.meta.id);
          return updated ? buildProfileIndex(updated, entry.byteSize) : entry;
        });
        const nextActiveId = plan.targetRecordToActivate ? plan.targetRecordToActivate.meta.id : s.activeAccountId.value;
        for (const rec of strippedUpserts) {
          if (existingIds.has(rec.meta.id)) s.accountLifecycle.notifyAccountEvicted(rec.meta.id);
        }
        if (plan.targetRecordToActivate) s.applyRecord(stripSidecarExtras(plan.targetRecordToActivate), true);
        await s.persistBatch(nextActiveId, nextProfiles, strippedUpserts);
        s.flags.dirty = false;
        s.vaultNotice.value = `导入完成：新增 ${plan.added} 个账号${plan.updated ? `，更新 ${plan.updated} 个账号` : ''}。`;
        return { added: plan.added, updated: plan.updated };
      }),

    preloadMonaExportData: () => loadMonaExportData().then(() => undefined),

    exportCurrentMona: async (mode: 'download' | 'copy'): Promise<MonaDownloadResult> => {
      if (!s.hydrated.value) await sync.hydrate();
      s.vaultError.value = '';
      s.vaultNotice.value = '';
      const result = await exportMonaAccountJson(toRaw(s.deps.account.value), mode);
      if (!result.canceled) s.vaultNotice.value = formatMonaExportNotice(result, mode);
      return result;
    },
  };
}

export function createAccountVaultController(deps: AccountDeps) {
  const s = createVaultState(deps);
  const sync = createVaultSync(s);
  const sortedProfiles = computed(() => sortVaultProfiles(s.profiles.value));
  const activeProfile = computed(() => s.profiles.value.find(p => p.meta.id === s.activeAccountId.value));
  const totalBytes = computed(() => s.profiles.value.reduce((sum, p) => sum + p.byteSize, 0));
  const currentSummary = computed(() => {
    void deps.revision.value;
    const snap = s.readSnapshot();
    const id = snap.account.id;
    return summarizeAccountRecord({
      account: snap.account,
      extras: {
        loadouts: snap.loadouts.filter(i => i.accountId === id),
        combinations: snap.combinations.filter(i => i.accountId === id),
        teams: snap.teams,
        characterFavorites: snap.characterFavorites,
        artifactFavorites: snap.artifactFavorites,
        effectiveStats: snap.effectiveStats,
      },
    });
  });

  return {
    profiles: s.profiles,
    sortedProfiles,
    activeAccountId: s.activeAccountId,
    activeProfile,
    totalBytes,
    currentSummary,
    hydrated: s.hydrated,
    vaultBusy: s.vaultBusy,
    vaultError: s.vaultError,
    vaultNotice: s.vaultNotice,
    hydrate: sync.hydrate,
    flushActive: sync.flushActive,
    ...createAccountActions(s, sync),
    ...createTransferActions(s, sync),
  };
}
