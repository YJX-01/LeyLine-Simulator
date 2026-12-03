import { contentHash, formatJson, type StatKey } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { computed, ref, toRaw, watch } from 'vue';
import { createAccount, parseAccount } from '../domain/account/account';
import {
  accountNoteLimit,
  clearAccountRecord,
  cloneAccountRecord,
  emptyAccountExtras,
  packAccountBundle,
  previewAccountBundleImport,
  summarizeAccountRecord,
  type AccountImportConflictMode,
  type AccountImportPreview,
  type AccountProfileMeta,
  type ClearAccountScope,
  type FullAccountRecord,
} from '../domain/account/account-bundle';
import { exportMonaArtifacts, type MonaExportResult } from '../domain/imports/mona-export';
import { downloadJson } from '../domain/shared/download';
import { writeClipboardText } from '../platform/clipboard';
import { getDesktopBridge } from '../platform/desktop';
import {
  clearVault,
  loadAllVaultRecords,
  loadVaultRecord,
  loadVaultRegistry,
  saveVaultBatch,
  saveVaultRegistry,
  type VaultProfileIndex,
  type VaultRegistry,
} from '../platform/account-vault';
import { deleteSavedDamageByAccount } from '../platform/saved-damage';
import { useAccountStore } from './account';
import { useArtifactCombinationsStore } from './artifact-combinations';
import { useArtifactFavoritesStore } from './artifact-favorites';
import { useCharacterLoadoutsStore } from './character-loadouts';
import { useSavedTeamsStore } from './saved-teams';

const accountStorageKey = storageKeyFor('account');

function isSameAccountKey(key: string, accountId: string): boolean {
  if (key.startsWith(`${accountId}/`)) return true;
  if (!key.startsWith('[')) return false;
  try {
    const parsed = JSON.parse(key) as unknown;
    return Array.isArray(parsed) && parsed[0] === accountId;
  } catch {
    return false;
  }
}

function uniqueNewAccountName(existingNames: readonly string[], requested?: string): string {
  const names = new Set(existingNames);
  const trimmed = requested?.trim().slice(0, 160);
  if (trimmed) {
    if (!names.has(trimmed)) return trimmed;
    let index = 2;
    while (names.has(`${trimmed.slice(0, 150)} ${index}`)) index++;
    return `${trimmed.slice(0, 150)} ${index}`;
  }
  const base = '新账号';
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index++;
  return `${base} ${index}`;
}

function overlayProfileMeta(record: FullAccountRecord, meta?: AccountProfileMeta): FullAccountRecord {
  if (!meta) return record;
  const nextAccount = { ...record.account, name: meta.name };
  if (meta.uid) nextAccount.uid = meta.uid;
  else delete nextAccount.uid;
  const loadouts = record.extras.loadouts.map(entry => {
    const snapshot = { ...entry.snapshot, name: meta.name };
    if (meta.uid) snapshot.uid = meta.uid;
    else delete snapshot.uid;
    return { ...entry, snapshot };
  });
  return {
    meta: { ...meta },
    account: nextAccount,
    extras: { ...record.extras, loadouts },
  };
}

export interface MonaDownloadResult extends MonaExportResult {
  canceled: boolean;
}

interface MonaExportData {
  main: Parameters<typeof exportMonaArtifacts>[1];
  sets: Parameters<typeof exportMonaArtifacts>[2];
}

let cachedMonaExportData: MonaExportData | null = null;
let monaExportDataPromise: Promise<MonaExportData> | null = null;

async function loadMonaExportData(): Promise<MonaExportData> {
  if (cachedMonaExportData) return cachedMonaExportData;
  if (!monaExportDataPromise) {
    monaExportDataPromise = (async () => {
      const { getArtifactMain, loadCatalog } = await import('@leyline/game-data');
      const [catalog, main] = await Promise.all([loadCatalog(), getArtifactMain()]);
      const loaded: MonaExportData = { main, sets: catalog.sets };
      cachedMonaExportData = loaded;
      return loaded;
    })().catch(cause => {
      monaExportDataPromise = null;
      throw cause;
    });
  }
  return monaExportDataPromise;
}

export const useAccountVaultStore = defineStore('account-vault', () => {
  const accountStore = useAccountStore();
  const loadoutsStore = useCharacterLoadoutsStore();
  const combinationsStore = useArtifactCombinationsStore();
  const favoritesStore = useArtifactFavoritesStore();
  const savedTeamsStore = useSavedTeamsStore();

  const profiles = ref<VaultProfileIndex[]>([]);
  const activeAccountId = ref(accountStore.account.id);
  const hydrated = ref(false);
  const busy = ref(false);
  const error = ref('');
  const notice = ref('');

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

  function readCurrentMirror(): string | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(accountStorageKey);
    } catch {
      return null;
    }
  }

  function captureActiveRecord(baseMeta?: AccountProfileMeta): FullAccountRecord {
    const account = parseAccount(toRaw(accountStore.account));
    const id = account.id;
    const now = new Date().toISOString();
    const characterFavorites: Record<string, number> = {};
    for (const [key, level] of Object.entries(toRaw(loadoutsStore.favorites))) {
      if (isSameAccountKey(key, id)) characterFavorites[key] = level;
    }
    const artifactFavorites: Record<string, number> = {};
    for (const [key, level] of Object.entries(toRaw(favoritesStore.levels))) {
      if (key.startsWith(`${id}/`)) artifactFavorites[key] = level;
    }
    const effectiveStats: Record<string, StatKey[]> = {};
    for (const [key, stats] of Object.entries(toRaw(loadoutsStore.effective))) {
      if (key.startsWith(`${id}/`)) effectiveStats[key] = [...stats];
    }

    const meta: AccountProfileMeta = {
      id,
      name: account.name,
      ...(account.uid ? { uid: account.uid } : {}),
      ...(baseMeta?.note ? { note: baseMeta.note } : {}),
      ...(baseMeta?.pinned ? { pinned: true } : {}),
      order: baseMeta?.order ?? profiles.value.length,
      createdAt: baseMeta?.createdAt ?? now,
      updatedAt: now,
      ...(baseMeta?.lastExportedAt ? { lastExportedAt: baseMeta.lastExportedAt } : {}),
    };

    return {
      meta,
      account,
      extras: {
        loadouts: toRaw(loadoutsStore.loadouts).filter(item => item.accountId === id).map(item => toRaw(item)),
        combinations: toRaw(combinationsStore.combinations).filter(item => item.accountId === id).map(item => toRaw(item)),
        teams: savedTeamsStore.teamsForAccount(id).map(team => ({ ...toRaw(team), accountId: id })),
        characterFavorites,
        artifactFavorites,
        effectiveStats,
      },
    };
  }

  function applyRecordToLeafStores(
    record: FullAccountRecord,
    options?: { savedSnapshot?: string | null; resetNotice?: boolean },
  ): string | null {
    applyingSnapshot = true;
    try {
      savedTeamsStore.setActiveAccountId(record.account.id);
      const mirror = accountStore.loadAccountSnapshot(record.account, options);
      loadoutsStore.loadSnapshot({
        loadouts: record.extras.loadouts,
        favorites: record.extras.characterFavorites,
        effective: record.extras.effectiveStats,
      });
      combinationsStore.loadSnapshot(record.extras.combinations);
      favoritesStore.loadSnapshot(record.extras.artifactFavorites);
      savedTeamsStore.loadSnapshot(record.extras.teams.map(team => ({ ...team, accountId: record.account.id })));
      return mirror;
    } finally {
      applyingSnapshot = false;
    }
  }

  function buildRegistry(nextActiveId: string, nextMirrorHash: string | null, nextProfiles: VaultProfileIndex[]): VaultRegistry {
    return {
      activeAccountId: nextActiveId,
      mirrorHash: nextMirrorHash,
      profiles: nextProfiles,
    };
  }

  async function persistBatch(
    nextActiveId: string,
    nextMirrorHash: string | null,
    nextProfiles: VaultProfileIndex[],
    upserts: readonly FullAccountRecord[],
    deleteIds: readonly string[] = [],
  ): Promise<void> {
    const registry = buildRegistry(nextActiveId, nextMirrorHash, nextProfiles);
    const sizes = await saveVaultBatch(registry, upserts, deleteIds);
    mirrorHash = nextMirrorHash;
    activeAccountId.value = nextActiveId;
    profiles.value = nextProfiles.map(profile => ({
      ...profile,
      byteSize: sizes.get(profile.meta.id) ?? profile.byteSize,
    }));
  }

  async function seedFreshVault(): Promise<void> {
    const initialId = accountStore.account.id;
    savedTeamsStore.setActiveAccountId(initialId);
    if (!savedTeamsStore.error && savedTeamsStore.teams.some(team => !team.accountId)) {
      savedTeamsStore.assignMissingAccountIds(initialId, new Set([initialId]));
    }
    const record = captureActiveRecord();
    const rawMirror = readCurrentMirror();
    const nextMirrorHash = rawMirror !== null ? contentHash(rawMirror) : null;
    const index: VaultProfileIndex = {
      meta: record.meta,
      byteSize: 0,
      summary: summarizeAccountRecord(record),
    };
    if (accountStore.hasUnreadableDraft()) {
      mirrorHash = nextMirrorHash;
      activeAccountId.value = record.meta.id;
      profiles.value = [index];
      activeRecordDirty = false;
      return;
    }
    await persistBatch(record.meta.id, nextMirrorHash, [index], [record]);
    activeRecordDirty = false;
  }

  async function performHydrate(): Promise<void> {
    accountStore.setVaultManaged(true);
    savedTeamsStore.setActiveAccountId(accountStore.account.id);
    const rawMirror = readCurrentMirror();
    const registry = await loadVaultRegistry();

    if (!registry || !registry.profiles.length) {
      await seedFreshVault();
      hydrated.value = true;
      return;
    }

    if (registry.mirrorHash !== null && rawMirror === null && !accountStore.hasUnreadableDraft()) {
      await clearVault();
      await seedFreshVault();
      hydrated.value = true;
      return;
    }

    if (registry.mirrorHash !== null && rawMirror !== null && contentHash(rawMirror) !== registry.mirrorHash
      && !accountStore.hasUnreadableDraft()) {
      const externalId = accountStore.account.id;
      savedTeamsStore.setActiveAccountId(externalId);
      if (!savedTeamsStore.error && savedTeamsStore.teams.some(team => !team.accountId)) {
        savedTeamsStore.assignMissingAccountIds(externalId, new Set([externalId]));
      }
      const existingIndex = registry.profiles.findIndex(profile => profile.meta.id === externalId);
      const existingMeta = existingIndex >= 0 ? registry.profiles[existingIndex].meta : undefined;
      const existingRecord = existingMeta ? await loadVaultRecord(externalId) : undefined;
      const captured = captureActiveRecord(existingMeta);
      if (existingRecord && externalId !== registry.activeAccountId) {
        captured.extras = existingRecord.extras;
      }
      const nextIndex: VaultProfileIndex = {
        meta: captured.meta,
        byteSize: 0,
        summary: summarizeAccountRecord(captured),
      };
      const nextProfiles = existingIndex >= 0
        ? registry.profiles.map((entry, idx) => idx === existingIndex ? nextIndex : entry)
        : [...registry.profiles, nextIndex];
      await persistBatch(captured.meta.id, contentHash(rawMirror), nextProfiles, [captured]);
      activeRecordDirty = false;
      hydrated.value = true;
      return;
    }

    let targetProfile = registry.profiles.find(profile => profile.meta.id === registry.activeAccountId) ?? registry.profiles[0];
    let loadedRecord = await loadVaultRecord(targetProfile.meta.id);
    if (!loadedRecord) {
      for (const candidate of registry.profiles) {
        const loaded = await loadVaultRecord(candidate.meta.id);
        if (loaded) {
          targetProfile = candidate;
          loadedRecord = loaded;
          break;
        }
      }
    }
    if (!loadedRecord) {
      await seedFreshVault();
      hydrated.value = true;
      return;
    }

    const activeRecord = overlayProfileMeta(loadedRecord, targetProfile.meta);
    const mirror = applyRecordToLeafStores(activeRecord, { resetNotice: false });
    const nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
    profiles.value = registry.profiles;
    activeAccountId.value = activeRecord.meta.id;
    mirrorHash = nextMirrorHash;
    activeRecordDirty = false;
    if (registry.activeAccountId !== activeRecord.meta.id || registry.mirrorHash !== nextMirrorHash) {
      await saveVaultRegistry(buildRegistry(activeRecord.meta.id, nextMirrorHash, registry.profiles));
    }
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
    if (syncTimer !== undefined) {
      clearTimeout(syncTimer);
      syncTimer = undefined;
    }
    if (!hydrated.value || (!force && !activeRecordDirty) || accountStore.hasUnreadableDraft()) return;
    const existing = profiles.value.find(profile => profile.meta.id === activeAccountId.value);
    const currentId = toRaw(accountStore.account).id;
    const baseMeta = currentId === activeAccountId.value
      ? existing?.meta
      : profiles.value.find(profile => profile.meta.id === currentId)?.meta;

    const record = captureActiveRecord(baseMeta);
    savedTeamsStore.setActiveAccountId(record.meta.id);
    const rawMirror = readCurrentMirror() ?? accountStore.writeMirror(record.account);
    const nextMirrorHash = rawMirror !== null ? contentHash(rawMirror) : null;
    const nextIndex: VaultProfileIndex = {
      meta: record.meta,
      byteSize: existing?.byteSize ?? 0,
      summary: summarizeAccountRecord(record),
    };
    const matchIndex = profiles.value.findIndex(profile => profile.meta.id === record.meta.id);
    const nextProfiles = matchIndex >= 0
      ? profiles.value.map((profile, idx) => idx === matchIndex ? nextIndex : profile)
      : [...profiles.value, nextIndex];
    await persistBatch(record.meta.id, nextMirrorHash, nextProfiles, [record]);
    activeRecordDirty = false;
  }

  function flushActive(): Promise<void> {
    if (syncTimer !== undefined) {
      clearTimeout(syncTimer);
      syncTimer = undefined;
    }
    return enqueueWrite(() => flushActiveNow());
  }

  function scheduleSync() {
    if (applyingSnapshot || !hydrated.value || accountStore.hasUnreadableDraft()) return;
    activeRecordDirty = true;
    if (syncTimer !== undefined) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      void flushActive().catch(() => { /* Errors surface on explicit actions; keep draft reactive. */ });
    }, 150);
  }

  watch(
    [
      () => accountStore.revision,
      () => loadoutsStore.loadouts,
      () => loadoutsStore.favorites,
      () => loadoutsStore.effective,
      () => combinationsStore.combinations,
      () => favoritesStore.levels,
      () => savedTeamsStore.teams,
    ],
    () => scheduleSync(),
    { flush: 'sync' },
  );

  const sortedProfiles = computed(() => [...profiles.value].sort((a, b) => {
    const pinnedDiff = Number(Boolean(b.meta.pinned)) - Number(Boolean(a.meta.pinned));
    if (pinnedDiff !== 0) return pinnedDiff;
    return a.meta.order - b.meta.order || a.meta.createdAt.localeCompare(b.meta.createdAt);
  }));

  const activeProfile = computed(() => profiles.value.find(profile => profile.meta.id === activeAccountId.value));
  const totalBytes = computed(() => profiles.value.reduce((sum, profile) => sum + profile.byteSize, 0));

  const currentSummary = computed(() => {
    void accountStore.revision;
    const rawAccount = toRaw(accountStore.account);
    const id = rawAccount.id;
    return summarizeAccountRecord({
      account: rawAccount,
      extras: {
        loadouts: toRaw(loadoutsStore.loadouts).filter(item => item.accountId === id),
        combinations: toRaw(combinationsStore.combinations).filter(item => item.accountId === id),
        teams: savedTeamsStore.teamsForAccount(id).map(team => toRaw(team)),
        characterFavorites: toRaw(loadoutsStore.favorites),
        artifactFavorites: toRaw(favoritesStore.levels),
        effectiveStats: toRaw(loadoutsStore.effective),
      },
    });
  });

  async function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    await hydrate();
    if (busy.value) throw new Error('正在处理其他账号操作，请稍候。');
    busy.value = true;
    error.value = '';
    notice.value = '';
    try {
      return await enqueueWrite(task);
    } finally {
      busy.value = false;
    }
  }

  async function createProfile(input?: { name?: string; uid?: string; note?: string }): Promise<string> {
    return runExclusive(async () => {
      await flushActiveNow();
      const name = uniqueNewAccountName(profiles.value.map(profile => profile.meta.name), input?.name);
      const nextUid = input?.uid?.trim();
      if (nextUid && !/^\d{9,10}$/.test(nextUid)) throw new Error('请输入 9 至 10 位数字 UID。');
      const nextNote = input?.note?.trim().slice(0, accountNoteLimit);
      const now = new Date().toISOString();
      const maxOrder = profiles.value.reduce((max, entry) => Math.max(max, entry.meta.order), -1);
      const account = createAccount(name);
      if (nextUid) account.uid = nextUid;
      const record: FullAccountRecord = {
        meta: {
          id: account.id,
          name,
          ...(nextUid ? { uid: nextUid } : {}),
          ...(nextNote ? { note: nextNote } : {}),
          order: maxOrder + 1,
          createdAt: now,
          updatedAt: now,
        },
        account,
        extras: emptyAccountExtras(),
      };
      const mirror = applyRecordToLeafStores(record, { resetNotice: true });
      const nextIndex: VaultProfileIndex = {
        meta: record.meta,
        byteSize: 0,
        summary: summarizeAccountRecord(record),
      };
      await persistBatch(
        record.meta.id,
        mirror !== null ? contentHash(mirror) : null,
        [...profiles.value, nextIndex],
        [record],
      );
      activeRecordDirty = false;
      notice.value = `已新建并切换至账号「${name}」。`;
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
      const mirror = applyRecordToLeafStores(record, { resetNotice: true });
      const nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
      await saveVaultRegistry(buildRegistry(targetId, nextMirrorHash, profiles.value));
      mirrorHash = nextMirrorHash;
      activeAccountId.value = targetId;
      activeRecordDirty = false;
      notice.value = `已切换至账号「${record.meta.name}」。`;
    });
  }

  async function updateProfileMeta(
    accountId: string,
    patch: { name?: string; uid?: string; note?: string; pinned?: boolean },
  ): Promise<void> {
    return runExclusive(async () => {
      const index = profiles.value.findIndex(profile => profile.meta.id === accountId);
      if (index < 0) throw new Error('账号已不存在。');
      const currentMeta = profiles.value[index].meta;
      const nextMeta: AccountProfileMeta = { ...currentMeta, updatedAt: new Date().toISOString() };

      if (patch.name !== undefined) {
        const trimmed = patch.name.trim();
        if (!trimmed || trimmed.length > 160) throw new Error('请输入 1 至 160 字的账号名称。');
        nextMeta.name = trimmed;
      }
      if (patch.uid !== undefined) {
        const trimmed = patch.uid.trim();
        if (trimmed && !/^\d{9,10}$/.test(trimmed)) throw new Error('请输入 9 至 10 位数字 UID。');
        if (trimmed) nextMeta.uid = trimmed;
        else delete nextMeta.uid;
      }
      if (patch.note !== undefined) {
        const trimmed = patch.note.trim().slice(0, accountNoteLimit);
        if (trimmed) nextMeta.note = trimmed;
        else delete nextMeta.note;
      }
      if (patch.pinned !== undefined) {
        if (patch.pinned) nextMeta.pinned = true;
        else delete nextMeta.pinned;
      }

      let nextMirrorHash = mirrorHash;
      if (accountId === activeAccountId.value && (patch.name !== undefined || patch.uid !== undefined)) {
        const mirror = accountStore.updateMetadata({
          ...(patch.name !== undefined ? { name: nextMeta.name } : {}),
          ...(patch.uid !== undefined ? { uid: nextMeta.uid ?? '' } : {}),
        });
        nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
        activeRecordDirty = true;
      }

      const nextProfiles = profiles.value.map((entry, idx) =>
        idx === index ? { ...entry, meta: nextMeta } : entry);
      await saveVaultRegistry(buildRegistry(activeAccountId.value, nextMirrorHash, nextProfiles));
      mirrorHash = nextMirrorHash;
      profiles.value = nextProfiles;
    });
  }

  async function moveProfile(accountId: string, direction: 'up' | 'down'): Promise<void> {
    return runExclusive(async () => {
      const target = sortedProfiles.value.find(entry => entry.meta.id === accountId);
      if (!target) return;
      const group = sortedProfiles.value.filter(entry => Boolean(entry.meta.pinned) === Boolean(target.meta.pinned));
      const pos = group.findIndex(entry => entry.meta.id === accountId);
      const swapPos = direction === 'up' ? pos - 1 : pos + 1;
      if (pos < 0 || swapPos < 0 || swapPos >= group.length) return;

      const reordered = [...group];
      [reordered[pos], reordered[swapPos]] = [reordered[swapPos], reordered[pos]];
      const baseOrders = reordered.map(entry => entry.meta.order).sort((a, b) => a - b);
      const orderMap = new Map<string, number>();
      reordered.forEach((entry, idx) => orderMap.set(entry.meta.id, baseOrders[idx] ?? idx));

      const nextProfiles = profiles.value.map(entry => {
        const nextOrder = orderMap.get(entry.meta.id);
        return nextOrder === undefined || nextOrder === entry.meta.order
          ? entry
          : { ...entry, meta: { ...entry.meta, order: nextOrder } };
      });
      await saveVaultRegistry(buildRegistry(activeAccountId.value, mirrorHash, nextProfiles));
      profiles.value = nextProfiles;
    });
  }

  async function cloneProfile(sourceId: string): Promise<string> {
    return runExclusive(async () => {
      await flushActiveNow();
      const sourceMeta = profiles.value.find(profile => profile.meta.id === sourceId)?.meta;
      const loaded = sourceId === activeAccountId.value
        ? captureActiveRecord(sourceMeta)
        : await loadVaultRecord(sourceId);
      if (!loaded) throw new Error('源账号资料读取失败，未能复制。');
      const source = overlayProfileMeta(loaded, sourceMeta);
      const maxOrder = profiles.value.reduce((max, entry) => Math.max(max, entry.meta.order), -1);
      const cloned = cloneAccountRecord(source, profiles.value.map(profile => profile.meta.name), maxOrder + 1);
      const mirror = applyRecordToLeafStores(cloned, { resetNotice: true });
      const nextIndex: VaultProfileIndex = {
        meta: cloned.meta,
        byteSize: 0,
        summary: summarizeAccountRecord(cloned),
      };
      await persistBatch(
        cloned.meta.id,
        mirror !== null ? contentHash(mirror) : null,
        [...profiles.value, nextIndex],
        [cloned],
      );
      activeRecordDirty = false;
      notice.value = `已复制账号并切换至「${cloned.meta.name}」。`;
      return cloned.meta.id;
    });
  }

  async function clearCurrentAccount(scope: ClearAccountScope): Promise<void> {
    return runExclusive(async () => {
      await flushActiveNow();
      const current = captureActiveRecord(activeProfile.value?.meta);
      const cleared = clearAccountRecord(current, scope);
      const mirror = applyRecordToLeafStores(cleared, { resetNotice: true });
      const nextIndex: VaultProfileIndex = {
        meta: cleared.meta,
        byteSize: 0,
        summary: summarizeAccountRecord(cleared),
      };
      const nextProfiles = profiles.value.map(profile => profile.meta.id === cleared.meta.id ? nextIndex : profile);
      await persistBatch(
        cleared.meta.id,
        mirror !== null ? contentHash(mirror) : null,
        nextProfiles,
        [cleared],
      );
      activeRecordDirty = false;
      notice.value = `已按所选范围清空账号「${cleared.meta.name}」。`;
    });
  }

  async function deleteProfile(targetId: string): Promise<void> {
    return runExclusive(async () => {
      await flushActiveNow();
      if (profiles.value.length <= 1) throw new Error('至少保留一个账号，如需重置请使用清空功能。');
      const target = profiles.value.find(profile => profile.meta.id === targetId);
      if (!target) throw new Error('目标账号已不存在。');
      const remaining = profiles.value.filter(profile => profile.meta.id !== targetId);
      let nextActiveId = activeAccountId.value;
      let nextMirrorHash = mirrorHash;

      if (targetId === activeAccountId.value) {
        const fallback = sortedProfiles.value.find(profile => profile.meta.id !== targetId)!;
        const loaded = await loadVaultRecord(fallback.meta.id);
        if (!loaded) throw new Error('切换下一个账号失败，原账号未删除。');
        const nextRecord = overlayProfileMeta(loaded, fallback.meta);
        const mirror = applyRecordToLeafStores(nextRecord, { resetNotice: true });
        nextActiveId = nextRecord.meta.id;
        nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
      }

      await persistBatch(nextActiveId, nextMirrorHash, remaining, [], [targetId]);
      await deleteSavedDamageByAccount(targetId).catch(() => {});
      activeRecordDirty = false;
      notice.value = `已删除账号「${target.meta.name}」。`;
    });
  }

  async function clearAllAccounts(): Promise<void> {
    return runExclusive(async () => {
      if (syncTimer !== undefined) {
        clearTimeout(syncTimer);
        syncTimer = undefined;
      }
      await clearVault();
      const fresh = createAccount();
      const now = new Date().toISOString();
      const record: FullAccountRecord = {
        meta: { id: fresh.id, name: fresh.name, order: 0, createdAt: now, updatedAt: now },
        account: fresh,
        extras: emptyAccountExtras(),
      };
      const mirror = applyRecordToLeafStores(record, { resetNotice: true });
      const nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
      const index: VaultProfileIndex = {
        meta: record.meta,
        byteSize: 0,
        summary: summarizeAccountRecord(record),
      };
      await persistBatch(record.meta.id, nextMirrorHash, [index], [record]);
      activeRecordDirty = false;
      notice.value = '已清空全部账号资料，独立计算与界面设置保持不变。';
    });
  }

  async function markExported(ids: readonly string[]): Promise<void> {
    const exportedAt = new Date().toISOString();
    const idSet = new Set(ids);
    const nextProfiles = profiles.value.map(profile =>
      idSet.has(profile.meta.id)
        ? { ...profile, meta: { ...profile.meta, lastExportedAt: exportedAt } }
        : profile);
    await saveVaultRegistry(buildRegistry(activeAccountId.value, mirrorHash, nextProfiles));
    profiles.value = nextProfiles;
    if (idSet.has(activeAccountId.value)) activeRecordDirty = true;
  }

  async function exportAccount(accountId = activeAccountId.value): Promise<boolean> {
    return runExclusive(async () => {
      await flushActiveNow();
      const meta = profiles.value.find(profile => profile.meta.id === accountId)?.meta;
      const loaded = accountId === activeAccountId.value
        ? captureActiveRecord(meta)
        : await loadVaultRecord(accountId);
      if (!loaded) throw new Error('未能读取目标账号资料。');
      const record = overlayProfileMeta(loaded, meta);
      const bundle = packAccountBundle([record], 'single', accountId);
      const text = formatJson(bundle);
      const filename = `${record.meta.name}.account.json`;
      const bridge = getDesktopBridge();
      if (bridge) {
        if (!await bridge.saveProject(text, filename)) {
          notice.value = '已取消导出，当前账号资料保留。';
          return false;
        }
      } else {
        downloadJson(bundle, filename);
      }
      await markExported([accountId]);
      notice.value = `已导出账号「${record.meta.name}」完整备份，轴项目保持独立。`;
      return true;
    });
  }

  async function exportAllAccounts(): Promise<boolean> {
    return runExclusive(async () => {
      await flushActiveNow();
      const orderedIds = sortedProfiles.value.map(profile => profile.meta.id);
      const loaded = await loadAllVaultRecords(orderedIds);
      if (!loaded.length) throw new Error('没有可导出的账号资料。');
      const metaById = new Map(profiles.value.map(profile => [profile.meta.id, profile.meta]));
      const records = loaded.map(entry => overlayProfileMeta(entry, metaById.get(entry.meta.id)));
      const bundle = packAccountBundle(records, 'all', activeAccountId.value);
      const text = formatJson(bundle);
      const filename = `地脉全部账号备份-${new Date().toISOString().slice(0, 10)}.accounts.json`;
      const bridge = getDesktopBridge();
      if (bridge) {
        if (!await bridge.saveProject(text, filename)) {
          notice.value = '已取消全部账号导出。';
          return false;
        }
      } else {
        downloadJson(bundle, filename);
      }
      await markExported(records.map(entry => entry.meta.id));
      notice.value = `已导出全部 ${records.length} 个账号完整备份。`;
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
        const records = preview.entries.map((entry, index) => ({
          ...entry.record,
          meta: { ...entry.record.meta, order: index },
        }));
        const targetId = preview.activeAccountId ?? records[0].meta.id;
        const targetRecord = records.find(entry => entry.meta.id === targetId) ?? records[0];
        const deleteIds = profiles.value
          .map(profile => profile.meta.id)
          .filter(id => !records.some(entry => entry.meta.id === id));
        const mirror = applyRecordToLeafStores(targetRecord, { resetNotice: true });
        const nextProfiles: VaultProfileIndex[] = records.map(record => ({
          meta: record.meta,
          byteSize: 0,
          summary: summarizeAccountRecord(record),
        }));
        await persistBatch(
          targetRecord.meta.id,
          mirror !== null ? contentHash(mirror) : null,
          nextProfiles,
          records,
          deleteIds,
        );
        activeRecordDirty = false;
        notice.value = `已导入并替换为 ${records.length} 个账号。`;
        return { added: records.length, updated: 0 };
      }

      const nextProfiles = [...profiles.value];
      const upserts: FullAccountRecord[] = [];
      let nextOrder = nextProfiles.reduce((max, entry) => Math.max(max, entry.meta.order), -1) + 1;
      let added = 0;
      let updated = 0;
      let lastImportedId = '';

      for (const entry of preview.entries) {
        if (!entry.conflictWith) {
          const record: FullAccountRecord = {
            ...entry.record,
            meta: { ...entry.record.meta, order: nextOrder++ },
          };
          upserts.push(record);
          nextProfiles.push({ meta: record.meta, byteSize: 0, summary: summarizeAccountRecord(record) });
          added++;
          lastImportedId = record.meta.id;
          continue;
        }
        if (options.conflictMode === 'overwrite') {
          const idx = nextProfiles.findIndex(profile => profile.meta.id === entry.conflictWith!.id);
          const existingOrder = idx >= 0 ? nextProfiles[idx].meta.order : nextOrder++;
          const record: FullAccountRecord = {
            ...entry.record,
            meta: { ...entry.record.meta, order: existingOrder },
          };
          upserts.push(record);
          const indexEntry: VaultProfileIndex = { meta: record.meta, byteSize: 0, summary: summarizeAccountRecord(record) };
          if (idx >= 0) nextProfiles[idx] = indexEntry;
          else nextProfiles.push(indexEntry);
          updated++;
          lastImportedId = record.meta.id;
        } else {
          const copy = cloneAccountRecord(entry.record, nextProfiles.map(profile => profile.meta.name), nextOrder++);
          upserts.push(copy);
          nextProfiles.push({ meta: copy.meta, byteSize: 0, summary: summarizeAccountRecord(copy) });
          added++;
          lastImportedId = copy.meta.id;
        }
      }

      let nextActiveId = activeAccountId.value;
      let nextMirrorHash = mirrorHash;
      const shouldActivate = preview.entries.length === 1 && !!lastImportedId
        ? lastImportedId
        : upserts.some(record => record.meta.id === activeAccountId.value)
          ? activeAccountId.value
          : '';
      if (shouldActivate) {
        const targetRecord = upserts.find(record => record.meta.id === shouldActivate)!;
        const mirror = applyRecordToLeafStores(targetRecord, { resetNotice: true });
        nextActiveId = targetRecord.meta.id;
        nextMirrorHash = mirror !== null ? contentHash(mirror) : null;
      }

      await persistBatch(nextActiveId, nextMirrorHash, nextProfiles, upserts);
      activeRecordDirty = false;
      notice.value = `导入完成：新增 ${added} 个账号${updated ? `，更新 ${updated} 个账号` : ''}。`;
      return { added, updated };
    });
  }

  async function preloadMonaExportData(): Promise<void> {
    await loadMonaExportData();
  }

  async function exportCurrentMona(mode: 'download' | 'copy'): Promise<MonaDownloadResult> {
    if (!hydrated.value) await hydrate();
    error.value = '';
    notice.value = '';
    const exportData = cachedMonaExportData ?? await loadMonaExportData();
    const result = exportMonaArtifacts(toRaw(accountStore.account), exportData.main, exportData.sets);
    if (result.exportedCount === 0) throw new Error('当前账号没有可导出的圣遗物库存。');
    const text = formatJson(result.document);
    if (mode === 'copy') {
      await writeClipboardText(text);
    } else {
      const filename = `${accountStore.account.name || '账号'}-mona.json`;
      const bridge = getDesktopBridge();
      if (bridge) {
        if (!await bridge.saveProject(text, filename)) {
          return { ...result, canceled: true };
        }
      } else {
        downloadJson(result.document, filename);
      }
    }
    const unmappedNote = result.unmappedCount > 0
      ? `（含 ${result.unmappedCount} 件莫娜未收录套装，已按原名或英文标识导出：${result.unmappedSetNames.join('、')}）`
      : '';
    notice.value = mode === 'copy'
      ? `已复制 ${result.exportedCount} 件莫娜圣遗物 JSON${unmappedNote}。`
      : `已导出 ${result.exportedCount} 件莫娜圣遗物 JSON${unmappedNote}。`;
    return { ...result, canceled: false };
  }

  return {
    profiles,
    sortedProfiles,
    activeAccountId,
    activeProfile,
    totalBytes,
    currentSummary,
    hydrated,
    busy,
    error,
    notice,
    hydrate,
    preloadMonaExportData,
    flushActive,
    createProfile,
    switchAccount,
    updateProfileMeta,
    moveProfile,
    cloneProfile,
    clearCurrentAccount,
    deleteProfile,
    clearAllAccounts,
    exportAccount,
    exportAllAccounts,
    previewImport,
    applyImport,
    exportCurrentMona,
  };
});
