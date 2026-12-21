import { contentHash } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { computed, ref, toRaw, watch, type Ref } from 'vue';
import type { LocalAccount } from '../../domain/account/account';
import {
  clearAccountRecord, cloneAccountRecord, previewAccountBundleImport,
  type AccountImportConflictMode, type AccountImportPreview, type AccountProfileMeta,
  type ClearAccountScope, type FullAccountRecord,
} from '../../domain/account/account-bundle';
import {
  applyProfileMetaPatch, assembleAccountRecord, buildProfileIndex, createFreshDefaultAccountRecord,
  createNewAccountRecord, markProfilesExported, nextProfileOrder, orderHydrationCandidates,
  overlayAllProfileMeta, overlayProfileMeta, planImportMerge, planImportReplaceAll,
  planProfileDeletion, reorderVaultProfiles, resolveFlushBaseMeta, sortVaultProfiles,
  upsertProfileIndex, type ProfileMetaPatch,
} from '../../domain/account/vault-records';
import {
  clearVault, loadAllVaultRecords, loadVaultRecord, loadVaultRegistry, saveVaultBatch,
  saveVaultRegistry, type VaultProfileIndex, type VaultRegistry,
} from '../../platform/account-vault';
import {
  exportMonaAccountJson, formatMonaExportNotice, loadMonaExportData, saveAccountBundleFile,
  type MonaDownloadResult,
} from '../../platform/mona-export-io';
import { deleteSavedDamageByAccount } from '../../platform/saved-damage';
import { useArtifactCombinationsStore } from '../library/artifact-combinations';
import { useCalculatorSessionStore } from '../workspace/calculator-session';
import { useCharacterLoadoutsStore } from '../library/character-loadouts';
import { useSavedTeamsStore } from '../library/saved-teams';
import { createAccountContentSnapshotCoordinator } from './content-snapshot';

export type { MonaDownloadResult };

const accountStorageKey = storageKeyFor('account');

function hashMirror(mirror: string | null): string | null {
  return mirror !== null ? contentHash(mirror) : null;
}

export function createAccountVaultController(deps: {
  account: Ref<LocalAccount>;
  revision: Ref<number>;
  setVaultManaged: (managed: boolean) => void;
  loadAccountSnapshot: (next: LocalAccount, options?: { savedSnapshot?: string | null; resetNotice?: boolean }) => string | null;
  updateMetadata: (patch: { name?: string; uid?: string }) => string | null;
  writeMirror: (next: LocalAccount) => string | null;
}) {
  const loadoutsStore = useCharacterLoadoutsStore();
  const combinationsStore = useArtifactCombinationsStore();
  const calculatorSessionStore = useCalculatorSessionStore();
  const savedTeamsStore = useSavedTeamsStore();
  const contentSnapshot = createAccountContentSnapshotCoordinator({
    account: deps.account,
    loadAccountSnapshot: deps.loadAccountSnapshot,
    loadouts: loadoutsStore,
    combinations: combinationsStore,
    teams: savedTeamsStore,
  });

  const profiles = ref<VaultProfileIndex[]>([]);
  const activeAccountId = ref(deps.account.value.id);
  const hydrated = ref(false);
  const vaultBusy = ref(false);
  const vaultError = ref('');
  const vaultNotice = ref('');

  let mirrorHash: string | null = null;
  let applyingSnapshot = false;
  let activeRecordDirty = false;
  let hydratePromise: Promise<void> | undefined;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let writeQueue: Promise<void> = Promise.resolve();

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = writeQueue.then(task, task);
    writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  function clearSyncTimer(): void {
    if (syncTimer === undefined) return;
    clearTimeout(syncTimer);
    syncTimer = undefined;
  }

  function readCurrentMirror(): string | null {
    try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(accountStorageKey); }
    catch { return null; }
  }

  function captureActiveRecord(baseMeta?: AccountProfileMeta): FullAccountRecord {
    return assembleAccountRecord({ ...contentSnapshot.read(), baseMeta, fallbackOrder: profiles.value.length });
  }

  function applyRecordToLeafStores(
    record: FullAccountRecord,
    options?: { savedSnapshot?: string | null; resetNotice?: boolean },
  ): string | null {
    applyingSnapshot = true;
    try { return contentSnapshot.apply(record, options); }
    finally { applyingSnapshot = false; }
  }

  function buildRegistry(nextActiveId: string, nextMirrorHash: string | null, nextProfiles: VaultProfileIndex[]): VaultRegistry {
    return { activeAccountId: nextActiveId, mirrorHash: nextMirrorHash, profiles: nextProfiles };
  }

  async function persistRegistry(
    nextProfiles: VaultProfileIndex[],
    nextActiveId = activeAccountId.value,
    nextMirrorHash = mirrorHash,
  ): Promise<void> {
    await saveVaultRegistry(buildRegistry(nextActiveId, nextMirrorHash, nextProfiles));
    mirrorHash = nextMirrorHash;
    activeAccountId.value = nextActiveId;
    profiles.value = nextProfiles;
  }

  async function persistBatch(
    nextActiveId: string,
    nextMirrorHash: string | null,
    nextProfiles: VaultProfileIndex[],
    upserts: readonly FullAccountRecord[],
    deleteIds: readonly string[] = [],
  ): Promise<void> {
    const sizes = await saveVaultBatch(buildRegistry(nextActiveId, nextMirrorHash, nextProfiles), upserts, deleteIds);
    mirrorHash = nextMirrorHash;
    activeAccountId.value = nextActiveId;
    profiles.value = nextProfiles.map(profile => ({
      ...profile,
      byteSize: sizes.get(profile.meta.id) ?? profile.byteSize,
    }));
  }

  async function activateAndPersist(
    record: FullAccountRecord,
    nextProfiles: VaultProfileIndex[],
    noticeText: string,
    upserts: readonly FullAccountRecord[] = [record],
    deleteIds: readonly string[] = [],
  ): Promise<void> {
    const mirror = applyRecordToLeafStores(record, { resetNotice: true });
    await persistBatch(record.meta.id, hashMirror(mirror), nextProfiles, upserts, deleteIds);
    activeRecordDirty = false;
    vaultNotice.value = noticeText;
  }

  function ensureLegacyTeamAccountIds(accountId: string): void {
    if (!savedTeamsStore.error && savedTeamsStore.teams.some(team => !team.accountId)) {
      savedTeamsStore.assignMissingAccountIds(accountId, new Set([accountId]));
    }
  }

  async function loadRecordWithMeta(accountId: string, missingError: string): Promise<FullAccountRecord> {
    const meta = profiles.value.find(profile => profile.meta.id === accountId)?.meta;
    const loaded = accountId === activeAccountId.value ? captureActiveRecord(meta) : await loadVaultRecord(accountId);
    if (!loaded) throw new Error(missingError);
    return overlayProfileMeta(loaded, meta);
  }

  async function seedFreshVault(): Promise<void> {
    ensureLegacyTeamAccountIds(deps.account.value.id);
    const record = captureActiveRecord();
    const nextMirrorHash = hashMirror(readCurrentMirror());
    const index = buildProfileIndex(record);
    await persistBatch(record.meta.id, nextMirrorHash, [index], [record]);
    activeRecordDirty = false;
  }

  async function finishHydrateWithFreshVault(): Promise<void> {
    await seedFreshVault();
    hydrated.value = true;
  }

  async function performHydrate(): Promise<void> {
    deps.setVaultManaged(true);
    const rawMirror = readCurrentMirror();
    const registry = await loadVaultRegistry();

    if (!registry || !registry.profiles.length) return finishHydrateWithFreshVault();
    if (registry.mirrorHash !== null && rawMirror === null) {
      await clearVault();
      return finishHydrateWithFreshVault();
    }

    if (registry.mirrorHash !== null && rawMirror !== null && contentHash(rawMirror) !== registry.mirrorHash) {
      const externalId = deps.account.value.id;
      ensureLegacyTeamAccountIds(externalId);
      const existingMeta = registry.profiles.find(profile => profile.meta.id === externalId)?.meta;
      const existingRecord = existingMeta ? await loadVaultRecord(externalId) : undefined;
      const captured = captureActiveRecord(existingMeta);
      if (existingRecord && externalId !== registry.activeAccountId) captured.extras = existingRecord.extras;
      const nextProfiles = upsertProfileIndex(registry.profiles, buildProfileIndex(captured));
      await persistBatch(captured.meta.id, contentHash(rawMirror), nextProfiles, [captured]);
      activeRecordDirty = false;
      hydrated.value = true;
      return;
    }

    let targetProfile: VaultProfileIndex | undefined;
    let loadedRecord: FullAccountRecord | undefined;
    for (const candidate of orderHydrationCandidates(registry.profiles, registry.activeAccountId)) {
      loadedRecord = await loadVaultRecord(candidate.meta.id);
      if (loadedRecord) {
        targetProfile = candidate;
        break;
      }
    }
    if (!loadedRecord || !targetProfile) {
      await clearVault();
      return finishHydrateWithFreshVault();
    }

    const activeRecord = overlayProfileMeta(loadedRecord, targetProfile.meta);
    const nextMirrorHash = hashMirror(applyRecordToLeafStores(activeRecord, { resetNotice: false }));
    if (registry.activeAccountId !== activeRecord.meta.id || registry.mirrorHash !== nextMirrorHash) {
      await persistRegistry(registry.profiles, activeRecord.meta.id, nextMirrorHash);
    } else {
      profiles.value = registry.profiles;
      activeAccountId.value = activeRecord.meta.id;
      mirrorHash = nextMirrorHash;
    }
    activeRecordDirty = false;
    hydrated.value = true;
  }

  async function hydrate(): Promise<void> {
    if (hydrated.value) return;
    if (!hydratePromise) {
      hydratePromise = enqueueWrite(performHydrate).finally(() => {
        hydratePromise = undefined;
      });
    }
    return hydratePromise;
  }

  async function flushActiveNow(force = false): Promise<void> {
    clearSyncTimer();
    if (!hydrated.value || (!force && !activeRecordDirty)) return;
    const existing = profiles.value.find(profile => profile.meta.id === activeAccountId.value);
    const baseMeta = resolveFlushBaseMeta(profiles.value, activeAccountId.value, toRaw(deps.account.value).id);
    const record = captureActiveRecord(baseMeta);
    const nextMirrorHash = hashMirror(readCurrentMirror() ?? deps.writeMirror(record.account));
    const nextProfiles = upsertProfileIndex(profiles.value, buildProfileIndex(record, existing?.byteSize ?? 0));
    await persistBatch(record.meta.id, nextMirrorHash, nextProfiles, [record]);
    activeRecordDirty = false;
  }

  function flushActive(): Promise<void> {
    clearSyncTimer();
    return enqueueWrite(() => flushActiveNow());
  }

  function scheduleSync() {
    if (applyingSnapshot || !hydrated.value) return;
    activeRecordDirty = true;
    clearSyncTimer();
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      void flushActive().catch(() => { /* Errors surface on explicit actions; keep draft reactive. */ });
    }, 150);
  }

  watch(
    [
      () => deps.revision.value, () => loadoutsStore.loadouts, () => loadoutsStore.favorites,
      () => loadoutsStore.effective, () => combinationsStore.combinations,
      () => combinationsStore.artifactFavorites, () => savedTeamsStore.teams,
    ],
    () => scheduleSync(),
    { flush: 'sync' },
  );

  const sortedProfiles = computed(() => sortVaultProfiles(profiles.value));
  const activeProfile = computed(() => profiles.value.find(profile => profile.meta.id === activeAccountId.value));
  const totalBytes = computed(() => profiles.value.reduce((sum, profile) => sum + profile.byteSize, 0));
  const currentSummary = computed(() => {
    void deps.revision.value;
    return contentSnapshot.summarize();
  });

  async function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    await hydrate();
    if (vaultBusy.value) throw new Error('正在处理其他账号操作，请稍候。');
    vaultBusy.value = true;
    vaultError.value = '';
    vaultNotice.value = '';
    try {
      return await enqueueWrite(task);
    } finally {
      vaultBusy.value = false;
    }
  }

  async function createProfile(input?: { name?: string; uid?: string; note?: string }): Promise<string> {
    return runExclusive(async () => {
      await flushActiveNow();
      const record = createNewAccountRecord(profiles.value, input);
      await activateAndPersist(record, [...profiles.value, buildProfileIndex(record)], `已新建并切换至账号「${record.meta.name}」。`);
      return record.meta.id;
    });
  }

  async function switchAccount(targetId: string): Promise<void> {
    return runExclusive(async () => {
      await flushActiveNow();
      if (targetId === activeAccountId.value) return;
      const targetIndex = profiles.value.find(profile => profile.meta.id === targetId);
      if (!targetIndex) throw new Error('目标账号已不存在，请刷新后重试。');
      const loaded = await loadVaultRecord(targetId);
      if (!loaded) throw new Error('目标账号资料读取失败，当前账号保持不变。');
      const record = overlayProfileMeta(loaded, targetIndex.meta);
      const nextMirrorHash = hashMirror(applyRecordToLeafStores(record, { resetNotice: true }));
      await persistRegistry(profiles.value, targetId, nextMirrorHash);
      activeRecordDirty = false;
      vaultNotice.value = `已切换至账号「${record.meta.name}」。`;
    });
  }

  async function updateProfileMeta(accountId: string, patch: ProfileMetaPatch): Promise<void> {
    return runExclusive(async () => {
      const index = profiles.value.findIndex(profile => profile.meta.id === accountId);
      if (index < 0) throw new Error('账号已不存在。');
      const nextMeta = applyProfileMetaPatch(profiles.value[index].meta, patch);

      let nextMirrorHash = mirrorHash;
      if (accountId === activeAccountId.value && (patch.name !== undefined || patch.uid !== undefined)) {
        const mirror = deps.updateMetadata({
          ...(patch.name !== undefined ? { name: nextMeta.name } : {}),
          ...(patch.uid !== undefined ? { uid: nextMeta.uid ?? '' } : {}),
        });
        nextMirrorHash = hashMirror(mirror);
        activeRecordDirty = true;
      }

      const nextProfiles = profiles.value.map((entry, idx) => idx === index ? { ...entry, meta: nextMeta } : entry);
      await persistRegistry(nextProfiles, activeAccountId.value, nextMirrorHash);
    });
  }

  async function moveProfile(accountId: string, direction: 'up' | 'down'): Promise<void> {
    return runExclusive(async () => {
      const nextProfiles = reorderVaultProfiles(profiles.value, accountId, direction);
      if (!nextProfiles) return;
      await persistRegistry(nextProfiles);
    });
  }

  async function cloneProfile(sourceId: string): Promise<string> {
    return runExclusive(async () => {
      await flushActiveNow();
      const source = await loadRecordWithMeta(sourceId, '源账号资料读取失败，未能复制。');
      const cloned = cloneAccountRecord(source, profiles.value.map(profile => profile.meta.name), nextProfileOrder(profiles.value));
      await activateAndPersist(cloned, [...profiles.value, buildProfileIndex(cloned)], `已复制账号并切换至「${cloned.meta.name}」。`);
      return cloned.meta.id;
    });
  }

  async function clearCurrentAccount(scope: ClearAccountScope): Promise<void> {
    return runExclusive(async () => {
      await flushActiveNow();
      const cleared = clearAccountRecord(captureActiveRecord(activeProfile.value?.meta), scope);
      const nextProfiles = profiles.value.map(profile =>
        profile.meta.id === cleared.meta.id ? buildProfileIndex(cleared) : profile);
      await activateAndPersist(cleared, nextProfiles, `已按所选范围清空账号「${cleared.meta.name}」。`);
    });
  }

  async function deleteProfile(targetId: string): Promise<void> {
    return runExclusive(async () => {
      await flushActiveNow();
      const { target, remaining, fallback } = planProfileDeletion(profiles.value, targetId);
      let nextActiveId = activeAccountId.value;
      let nextMirrorHash = mirrorHash;

      if (targetId === activeAccountId.value) {
        const loaded = await loadVaultRecord(fallback.meta.id);
        if (!loaded) throw new Error('切换下一个账号失败，原账号未删除。');
        const nextRecord = overlayProfileMeta(loaded, fallback.meta);
        nextActiveId = nextRecord.meta.id;
        nextMirrorHash = hashMirror(applyRecordToLeafStores(nextRecord, { resetNotice: true }));
      }

      await persistBatch(nextActiveId, nextMirrorHash, remaining, [], [targetId]);
      await deleteSavedDamageByAccount(targetId).catch(() => {});
      calculatorSessionStore.evictAccount(targetId);
      activeRecordDirty = false;
      vaultNotice.value = `已删除账号「${target.meta.name}」。`;
    });
  }

  async function clearAllAccounts(): Promise<void> {
    return runExclusive(async () => {
      clearSyncTimer();
      await clearVault();
      calculatorSessionStore.evictAll();
      const record = createFreshDefaultAccountRecord();
      await activateAndPersist(record, [buildProfileIndex(record)], '已清空全部账号资料，独立计算与界面设置保持不变。');
    });
  }

  async function markExported(ids: readonly string[]): Promise<void> {
    await persistRegistry(markProfilesExported(profiles.value, ids));
    if (ids.includes(activeAccountId.value)) activeRecordDirty = true;
  }

  async function exportAccount(accountId = activeAccountId.value): Promise<boolean> {
    return runExclusive(async () => {
      await flushActiveNow();
      const record = await loadRecordWithMeta(accountId, '未能读取目标账号资料。');
      if (!await saveAccountBundleFile([record], 'single', accountId, `${record.meta.name}.account.json`)) {
        vaultNotice.value = '已取消导出，当前账号资料保留。';
        return false;
      }
      await markExported([accountId]);
      vaultNotice.value = `已导出账号「${record.meta.name}」完整备份，轴项目保持独立。`;
      return true;
    });
  }

  async function exportAllAccounts(): Promise<boolean> {
    return runExclusive(async () => {
      await flushActiveNow();
      const loaded = await loadAllVaultRecords(sortedProfiles.value.map(profile => profile.meta.id));
      if (!loaded.length) throw new Error('没有可导出的账号资料。');
      const records = overlayAllProfileMeta(loaded, profiles.value);
      const filename = `地脉全部账号备份-${new Date().toISOString().slice(0, 10)}.accounts.json`;
      if (!await saveAccountBundleFile(records, 'all', activeAccountId.value, filename)) {
        vaultNotice.value = '已取消全部账号导出。';
        return false;
      }
      await markExported(records.map(entry => entry.meta.id));
      vaultNotice.value = `已导出全部 ${records.length} 个账号完整备份。`;
      return true;
    });
  }

  async function previewImport(rawText: string): Promise<AccountImportPreview> {
    await hydrate();
    return previewAccountBundleImport(rawText, profiles.value.map(profile => profile.meta));
  }

  async function applyImport(
    preview: AccountImportPreview,
    options: { conflictMode: AccountImportConflictMode; replaceAll?: boolean },
  ): Promise<{ added: number; updated: number }> {
    return runExclusive(async () => {
      await flushActiveNow();
      if (options.replaceAll) {
        const plan = planImportReplaceAll(preview, profiles.value);
        const message = `已导入并替换为 ${plan.records.length} 个账号。`;
        calculatorSessionStore.evictAll();
        await activateAndPersist(plan.targetRecord, plan.nextProfiles, message, plan.records, plan.deleteIds);
        return { added: plan.added, updated: plan.updated };
      }

      const plan = planImportMerge(preview, profiles.value, activeAccountId.value, options.conflictMode);
      let nextActiveId = activeAccountId.value;
      let nextMirrorHash = mirrorHash;
      if (plan.targetRecordToActivate) {
        nextActiveId = plan.targetRecordToActivate.meta.id;
        nextMirrorHash = hashMirror(applyRecordToLeafStores(plan.targetRecordToActivate, { resetNotice: true }));
      }
      await persistBatch(nextActiveId, nextMirrorHash, plan.nextProfiles, plan.upserts);
      activeRecordDirty = false;
      vaultNotice.value = `导入完成：新增 ${plan.added} 个账号${plan.updated ? `，更新 ${plan.updated} 个账号` : ''}。`;
      return { added: plan.added, updated: plan.updated };
    });
  }

  async function preloadMonaExportData(): Promise<void> {
    await loadMonaExportData();
  }

  async function exportCurrentMona(mode: 'download' | 'copy'): Promise<MonaDownloadResult> {
    if (!hydrated.value) await hydrate();
    vaultError.value = '';
    vaultNotice.value = '';
    const result = await exportMonaAccountJson(toRaw(deps.account.value), mode);
    if (result.canceled) return result;
    vaultNotice.value = formatMonaExportNotice(result, mode);
    return result;
  }

  return {
    profiles, sortedProfiles, activeAccountId, activeProfile, totalBytes, currentSummary,
    hydrated, vaultBusy, vaultError, vaultNotice, hydrate, preloadMonaExportData, flushActive, createProfile,
    switchAccount, updateProfileMeta, moveProfile, cloneProfile, clearCurrentAccount,
    deleteProfile, clearAllAccounts, exportAccount, exportAllAccounts, previewImport,
    applyImport, exportCurrentMona,
  };
}
