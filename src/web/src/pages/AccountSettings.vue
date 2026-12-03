<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import ChoiceGroup from '../components/ChoiceGroup.vue';
import ConfirmationDialog from '../components/ConfirmationDialog.vue';
import ContextMenu from '../components/ContextMenu.vue';
import ImportActions from '../components/ImportActions.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../components/LibraryEmptyState.vue';
import LibraryToolbar from '../components/LibraryToolbar.vue';
import StatusBadge from '../components/StatusBadge.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';
import { accountNoteLimit, formatByteSize, type AccountImportConflictMode, type AccountImportPreview, type ClearAccountScope } from '../domain/account/account-bundle';
import { loadAccountGameData } from '../domain/account/account-presentation';
import { confirmMonaImport, previewMonaSetRepairs, type MonaImportPreview } from '../domain/imports/mona-import';
import { localDataErrorLabel } from '../domain/shared/workbench-labels';
import { getDesktopBridge } from '../platform/desktop';
import { useAccountStore } from '../stores/account';
import { useAccountVaultStore } from '../stores/account-vault';

type LibraryTarget = 'characters' | 'loadouts' | 'artifacts' | 'combinations' | 'team-library';

const EnkaImport = defineAsyncComponent(() => import('./EnkaImport.vue'));
const MonaImport = defineAsyncComponent(() => import('./MonaImport.vue'));

const emit = defineEmits<{ navigate: [page: LibraryTarget] }>();
const accountStore = useAccountStore();
const vault = useAccountVaultStore();

onMounted(() => {
  void vault.hydrate();
  void vault.preloadMonaExportData().catch(() => {});
});

const fileInput = ref<HTMLInputElement>();
const enkaImport = ref<InstanceType<typeof EnkaImport>>();
const monaImport = ref<InstanceType<typeof MonaImport>>();

const nameDraft = ref(accountStore.account.name);
const uidDraft = ref(accountStore.account.uid ?? '');
const noteDraft = ref(vault.activeProfile?.meta.note ?? '');
const fieldError = ref('');
const actionError = ref('');
const monaExportWarning = ref('');
const copiedMona = ref(false);
const monaBusy = ref(false);
const checkingSets = ref(false);
const accountSearch = ref('');

let copyTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  if (copyTimer !== undefined) clearTimeout(copyTimer);
});

const modal = ref<'' | 'accounts' | 'enka' | 'mona' | 'repair' | 'import' | 'clear' | 'delete' | 'clear-all'>('');
const repairPreview = ref<MonaImportPreview>();
const importPreview = ref<AccountImportPreview>();
const importScopeMode = ref<'merge' | 'replace-all'>('merge');
const importConflictMode = ref<AccountImportConflictMode>('overwrite');
const deleteTargetId = ref('');

const clearScope = reactive<ClearAccountScope>({
  artifacts: true,
  characters: true,
  showcase: true,
  combinations: true,
  teams: true,
});

const cardMenu = ref<{ id: string; x: number; y: number }>();

watch(
  [() => accountStore.account.id, () => accountStore.account.name, () => accountStore.account.uid, () => vault.activeProfile?.meta.note],
  ([nextId], [prevId]) => {
    nameDraft.value = accountStore.account.name;
    uidDraft.value = accountStore.account.uid ?? '';
    noteDraft.value = vault.activeProfile?.meta.note ?? '';
    fieldError.value = '';
    if (nextId !== prevId) monaExportWarning.value = '';
  },
  { immediate: true },
);

const isBusy = computed(() => vault.busy || accountStore.busy || monaBusy.value);
const summary = computed(() => vault.currentSummary);
const displayError = computed(() => actionError.value || vault.error || accountStore.error);

const filteredProfiles = computed(() => {
  const term = accountSearch.value.trim().toLowerCase();
  if (!term) return vault.sortedProfiles;
  return vault.sortedProfiles.filter(profile =>
    profile.meta.name.toLowerCase().includes(term)
    || (profile.meta.uid ?? '').includes(term)
    || (profile.meta.note ?? '').toLowerCase().includes(term));
});

const allTotals = computed(() => vault.profiles.reduce((totals, entry) => {
  const counts = entry.meta.id === accountStore.account.id ? summary.value : entry.summary;
  totals.characters += counts.characters;
  totals.artifacts += counts.artifacts;
  totals.teams += counts.teams;
  return totals;
}, { characters: 0, artifacts: 0, teams: 0 }));

const deleteTarget = computed(() => vault.profiles.find(entry => entry.meta.id === deleteTargetId.value));
const hasImportConflicts = computed(() => !!importPreview.value?.entries.some(entry => entry.conflictWith));
const canReplaceAllOnImport = computed(() =>
  importPreview.value?.sourceKind === 'account-bundle' && importPreview.value.scope === 'all');

const importConfirmLabel = computed(() => {
  const preview = importPreview.value;
  if (!preview) return '确认导入';
  if (canReplaceAllOnImport.value && importScopeMode.value === 'replace-all') {
    return `确认替换为 ${preview.entries.length} 个账号`;
  }
  if (preview.entries.length === 1) {
    const [single] = preview.entries;
    if (single.conflictWith) {
      return importConflictMode.value === 'overwrite'
        ? `确认覆盖「${single.record.meta.name}」`
        : `确认另存副本「${single.record.meta.name}」`;
    }
    return `确认导入「${single.record.meta.name}」`;
  }
  return `确认导入 ${preview.entries.length} 个账号`;
});

const canConfirmClear = computed(() =>
  clearScope.artifacts || clearScope.characters || clearScope.showcase || clearScope.combinations || clearScope.teams);

const assetTiles = computed<{ id: LibraryTarget; label: string; count: number; detail?: string }[]>(() => [
  {
    id: 'characters',
    label: '角色',
    count: summary.value.characters,
    detail: summary.value.characters
      ? `${summary.value.readyCharacters} 就绪${summary.value.showcaseCharacters ? ` ${summary.value.showcaseCharacters} 展柜` : ''}`
      : undefined,
  },
  { id: 'loadouts', label: '角色配置', count: summary.value.configurations },
  { id: 'artifacts', label: '圣遗物', count: summary.value.artifacts },
  { id: 'combinations', label: '圣遗物组合', count: summary.value.combinations },
  { id: 'team-library', label: '队伍', count: summary.value.teams },
]);

function formatTimestamp(iso?: string): string {
  if (!iso) return '尚未备份';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '尚未备份';
  return new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function resetBrowserSelections() {
  accountStore.selectedCharacterId = '';
  accountStore.characterQuery = '';
  accountStore.characterElement = [];
  accountStore.characterWeapon = [];
  accountStore.characterRarity = [];
  accountStore.characterFavoriteFilter = [];
  accountStore.characterSort = 'release';
  accountStore.characterSortDirection = 'desc';
  accountStore.inventoryQuery = '';
  accountStore.inventorySlot = [];
  accountStore.inventoryStat = [];
  accountStore.inventoryOwner = [];
  accountStore.inventoryFavoriteFilter = [];
  accountStore.inventoryPage = 1;
  accountStore.inventorySet = [];
  accountStore.inventorySubstat = [];
  accountStore.inventoryLevel = [];
  accountStore.inventorySort = 'release';
  accountStore.inventorySortDirection = 'desc';
}

function setActionError(cause: unknown, fallback: string) {
  actionError.value = cause instanceof Error ? cause.message : fallback;
}

async function commitName() {
  const trimmed = nameDraft.value.trim();
  if (!trimmed || trimmed.length > 160) {
    fieldError.value = '请输入 1 至 160 字的账号名称。';
    return;
  }
  if (trimmed === accountStore.account.name) {
    fieldError.value = '';
    return;
  }
  try {
    await vault.updateProfileMeta(accountStore.account.id, { name: trimmed });
    fieldError.value = '';
  } catch (cause) {
    fieldError.value = cause instanceof Error ? cause.message : '账号名称保存失败。';
  }
}

async function commitUid() {
  const trimmed = uidDraft.value.trim();
  if (trimmed && !/^\d{9,10}$/.test(trimmed)) {
    fieldError.value = '请输入 9 至 10 位数字 UID。';
    return;
  }
  if (trimmed === (accountStore.account.uid ?? '')) {
    fieldError.value = '';
    return;
  }
  try {
    await vault.updateProfileMeta(accountStore.account.id, { uid: trimmed });
    fieldError.value = '';
  } catch (cause) {
    fieldError.value = cause instanceof Error ? cause.message : 'UID 保存失败。';
  }
}

async function commitNote() {
  const trimmed = noteDraft.value.trim().slice(0, accountNoteLimit);
  noteDraft.value = trimmed;
  if (trimmed === (vault.activeProfile?.meta.note ?? '')) {
    fieldError.value = '';
    return;
  }
  try {
    await vault.updateProfileMeta(accountStore.account.id, { note: trimmed });
    fieldError.value = '';
  } catch (cause) {
    fieldError.value = cause instanceof Error ? cause.message : '备注保存失败。';
  }
}

function openAccountListDialog() {
  accountSearch.value = '';
  modal.value = 'accounts';
}

async function handleCreateAccount() {
  if (isBusy.value) return;
  actionError.value = '';
  fieldError.value = '';
  try {
    await vault.createProfile();
    resetBrowserSelections();
    if (modal.value === 'accounts') modal.value = '';
  } catch (cause) {
    setActionError(cause, '新建账号失败。');
  }
}

async function handleSwitch(accountId: string) {
  if (isBusy.value) return;
  if (accountId === accountStore.account.id) {
    if (modal.value === 'accounts') modal.value = '';
    return;
  }
  actionError.value = '';
  fieldError.value = '';
  try {
    await vault.switchAccount(accountId);
    resetBrowserSelections();
    if (modal.value === 'accounts') modal.value = '';
  } catch (cause) {
    setActionError(cause, '切换账号失败。');
  }
}

async function handleClone(accountId: string) {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await vault.cloneProfile(accountId);
    resetBrowserSelections();
    if (modal.value === 'accounts') modal.value = '';
  } catch (cause) {
    setActionError(cause, '复制账号失败。');
  }
}

function canMove(accountId: string, direction: 'up' | 'down'): boolean {
  const target = vault.sortedProfiles.find(entry => entry.meta.id === accountId);
  if (!target) return false;
  const group = vault.sortedProfiles.filter(entry => Boolean(entry.meta.pinned) === Boolean(target.meta.pinned));
  const index = group.findIndex(entry => entry.meta.id === accountId);
  return direction === 'up' ? index > 0 : index >= 0 && index < group.length - 1;
}

function openCardMenu(event: MouseEvent, accountId: string) {
  event.preventDefault();
  const trigger = event.currentTarget as HTMLElement;
  trigger.focus({ preventScroll: true });
  const bounds = trigger.getBoundingClientRect();
  cardMenu.value = {
    id: accountId,
    x: event.clientX || bounds.left + 16,
    y: event.clientY || bounds.bottom + 4,
  };
}

const cardMenuOptions = computed(() => {
  const id = cardMenu.value?.id;
  if (!id) return [];
  const profile = vault.sortedProfiles.find(entry => entry.meta.id === id);
  const pinned = Boolean(profile?.meta.pinned);
  return [
    { id: 'pin', label: pinned ? '取消置顶' : '置顶账号', accent: 'anemo' as const },
    { id: 'up', label: '上移', disabled: !canMove(id, 'up') },
    { id: 'down', label: '下移', disabled: !canMove(id, 'down') },
    { id: 'clone', label: '复制此账号' },
    { id: 'export', label: '导出此账号' },
    { id: 'delete', label: '删除此账号', danger: true, disabled: vault.profiles.length <= 1 },
  ];
});

async function handleCardMenuSelect(action: string) {
  const targetId = cardMenu.value?.id;
  cardMenu.value = undefined;
  if (!targetId) return;
  const profile = vault.profiles.find(entry => entry.meta.id === targetId);
  if (!profile) return;
  try {
    actionError.value = '';
    if (action === 'pin') await vault.updateProfileMeta(targetId, { pinned: !profile.meta.pinned });
    else if (action === 'up') await vault.moveProfile(targetId, 'up');
    else if (action === 'down') await vault.moveProfile(targetId, 'down');
    else if (action === 'clone') await handleClone(targetId);
    else if (action === 'export') await vault.exportAccount(targetId);
    else if (action === 'delete') deleteTargetId.value = targetId;
  } catch (cause) {
    setActionError(cause, '账号操作失败。');
  }
}

async function handleExportAccount(accountId: string) {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await vault.exportAccount(accountId);
  } catch (cause) {
    setActionError(cause, '导出此账号失败。');
  }
}

async function handleExportAll() {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await vault.exportAllAccounts();
  } catch (cause) {
    setActionError(cause, '导出全部账号失败。');
  }
}

async function handleMonaExport(mode: 'download' | 'copy') {
  if (isBusy.value) return;
  actionError.value = '';
  monaExportWarning.value = '';
  monaBusy.value = true;
  try {
    const result = await vault.exportCurrentMona(mode);
    if (!result.canceled && result.unmappedCount > 0) {
      monaExportWarning.value = `含 ${result.unmappedCount} 件莫娜未收录套装，已按原名或英文标识导出：${result.unmappedSetNames.join('、')}`;
    }
    if (mode === 'copy' && !result.canceled) {
      copiedMona.value = true;
      if (copyTimer !== undefined) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copiedMona.value = false; }, 1800);
    }
  } catch (cause) {
    setActionError(cause, mode === 'copy' ? '复制圣遗物失败。' : '导出圣遗物失败。');
  } finally {
    monaBusy.value = false;
  }
}

async function openImportPreviewFromText(content: string) {
  actionError.value = '';
  try {
    const preview = await vault.previewImport(content);
    importPreview.value = preview;
    importScopeMode.value = 'merge';
    importConflictMode.value = 'overwrite';
    modal.value = 'import';
  } catch (cause) {
    setActionError(cause, '账号文件无效或格式不受支持，现有账号保持不变。');
  }
}

async function handleOpenImport() {
  if (isBusy.value) return;
  actionError.value = '';
  const bridge = getDesktopBridge();
  if (bridge) {
    try {
      const content = await bridge.openProject();
      if (content !== null) await openImportPreviewFromText(content);
    } catch (cause) {
      setActionError(cause, '账号文件打开失败，现有账号保持不变。');
    }
    return;
  }
  fileInput.value?.click();
}

async function handleFileSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 32 * 1024 * 1024) {
    setActionError(new Error('导入文件超过 32 MiB 上限，现有账号保持不变。'), '导入文件过大。');
    return;
  }
  try {
    await openImportPreviewFromText(await file.text());
  } catch (cause) {
    setActionError(cause, '读取账号文件失败。');
  }
}

function closeImportPreview() {
  modal.value = '';
  importPreview.value = undefined;
}

async function confirmImportPreview() {
  if (!importPreview.value || isBusy.value) return;
  actionError.value = '';
  try {
    const beforeId = accountStore.account.id;
    await vault.applyImport(importPreview.value, {
      conflictMode: importConflictMode.value,
      replaceAll: canReplaceAllOnImport.value && importScopeMode.value === 'replace-all',
    });
    if (accountStore.account.id !== beforeId) resetBrowserSelections();
    closeImportPreview();
  } catch (cause) {
    setActionError(cause, '导入未能完成，现有账号保持不变。');
  }
}

function openClearDialog() {
  clearScope.artifacts = true;
  clearScope.characters = true;
  clearScope.showcase = true;
  clearScope.combinations = true;
  clearScope.teams = true;
  modal.value = 'clear';
}

watch(() => clearScope.characters, checked => {
  if (checked) clearScope.showcase = true;
});

async function confirmClearCurrent() {
  if (!canConfirmClear.value || isBusy.value) return;
  actionError.value = '';
  try {
    await vault.clearCurrentAccount({ ...clearScope });
    resetBrowserSelections();
    modal.value = '';
  } catch (cause) {
    setActionError(cause, '清空此账号失败。');
  }
}

async function confirmDeleteAccount() {
  if (!deleteTargetId.value || isBusy.value) return;
  actionError.value = '';
  try {
    const targetId = deleteTargetId.value;
    const wasActive = targetId === accountStore.account.id;
    await vault.deleteProfile(targetId);
    if (wasActive) resetBrowserSelections();
    deleteTargetId.value = '';
  } catch (cause) {
    deleteTargetId.value = '';
    setActionError(cause, '删除此账号失败。');
  }
}

async function confirmClearAll() {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await vault.clearAllAccounts();
    resetBrowserSelections();
    modal.value = '';
  } catch (cause) {
    modal.value = '';
    setActionError(cause, '清空全部账号失败。');
  }
}

async function inspectMonaSets() {
  if (checkingSets.value) return;
  checkingSets.value = true;
  const owner = accountStore.account;
  try {
    const data = await loadAccountGameData();
    const preview = await previewMonaSetRepairs(owner, data.catalog.sets);
    if (owner !== accountStore.account) return;
    repairPreview.value = preview;
    modal.value = 'repair';
  } catch (cause) {
    setActionError(cause, '核对套装身份失败。');
  } finally {
    checkingSets.value = false;
  }
}

function confirmRepairSets() {
  if (!repairPreview.value) return;
  try {
    confirmMonaImport(accountStore.account, repairPreview.value, true);
    modal.value = '';
  } catch (cause) {
    setActionError(cause, '套装身份未能补全。');
  }
}
</script>

<template>
  <section class="account-settings panel library-page" aria-label="账号管理">
    <LibraryCornerOrnaments />

    <div v-if="displayError" class="account-error" role="alert">
      <p>{{ localDataErrorLabel(displayError) }}</p>
      <details><summary>技术详情</summary>{{ displayError }}</details>
    </div>

    <section class="library-section account-section" aria-label="当前账号详情">
      <header class="section-header">
        <div class="section-heading">
          <h2>{{ accountStore.account.name }}</h2>
          <span class="meta-chip">上次备份 {{ formatTimestamp(vault.activeProfile?.meta.lastExportedAt) }}</span>
          <span v-if="summary.lastShowcaseSyncAt" class="meta-chip" data-tone="electro">展柜同步 {{ formatTimestamp(summary.lastShowcaseSyncAt) }}</span>
          <span class="meta-chip">{{ formatByteSize(vault.activeProfile?.byteSize ?? 0) }}</span>
        </div>
        <div class="header-actions">
          <button type="button" class="ui-action soft" data-accent="anemo" :disabled="isBusy" @click="openAccountListDialog">
            切换账号（{{ vault.sortedProfiles.length }}）
          </button>
          <button type="button" class="ui-action" data-accent="anemo" :disabled="isBusy" @click="handleCreateAccount">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建账号
          </button>
        </div>
      </header>

      <div class="account-profile-form">
        <label>账号名称
          <input v-model="nameDraft" class="ui-control" aria-label="账号名称" maxlength="160" @change="commitName" @keydown.enter.prevent="commitName">
        </label>
        <label>游戏 UID
          <input v-model="uidDraft" class="ui-control" aria-label="账号游戏 UID" inputmode="numeric" maxlength="10" placeholder="9 至 10 位数字" @change="commitUid" @keydown.enter.prevent="commitUid">
        </label>
        <label>账号备注
          <input v-model="noteDraft" class="ui-control" aria-label="账号备注" :maxlength="accountNoteLimit" placeholder="可选短备注" @change="commitNote" @keydown.enter.prevent="commitNote">
        </label>
      </div>
      <p v-if="fieldError" class="field-error" role="alert">{{ fieldError }}</p>

      <div class="asset-overview" aria-label="账号资产概览">
        <button
          v-for="tile in assetTiles"
          :key="tile.id"
          type="button"
          class="asset-tile"
          data-card-action="detail"
          @click="emit('navigate', tile.id)"
        >
          <span class="asset-tile-label">{{ tile.label }}</span>
          <strong class="asset-tile-count">{{ tile.count }}</strong>
          <span v-if="tile.detail" class="asset-tile-detail">{{ tile.detail }}</span>
        </button>
      </div>

      <div v-if="summary.pendingMonaSets > 0 || summary.detachedReferences > 0" class="maintenance-bar" role="status">
        <div v-if="summary.pendingMonaSets > 0" class="maintenance-item">
          <span>{{ summary.pendingMonaSets }} 件圣遗物套装待核对</span>
          <button type="button" class="ui-action soft" data-accent="hydro" data-size="md" :disabled="checkingSets" @click="inspectMonaSets">核对套装</button>
        </div>
        <div v-if="summary.detachedReferences > 0" class="maintenance-item">
          <span>{{ summary.detachedReferences }} 处配装或组合引用未入库圣遗物</span>
          <button type="button" class="ui-action soft" data-accent="anemo" data-size="md" @click="emit('navigate', 'loadouts')">查看配置</button>
        </div>
      </div>

      <div class="account-operations" aria-label="当前账号操作">
        <div class="operation-row">
          <span class="operation-label">角色展柜</span>
          <div class="action-row">
            <button type="button" class="ui-action soft" data-accent="electro" :disabled="isBusy" @click="modal = 'enka'">导入展柜</button>
          </div>
        </div>
        <div class="operation-row">
          <span class="operation-label">圣遗物库</span>
          <div class="operation-content">
            <div class="action-row">
              <button type="button" class="ui-action soft" data-accent="hydro" :disabled="isBusy" @click="modal = 'mona'">导入圣遗物</button>
              <button type="button" class="ui-action soft" data-accent="hydro" :disabled="isBusy || summary.artifacts === 0" @click="handleMonaExport('download')">导出圣遗物</button>
              <button type="button" class="ui-action soft" data-accent="hydro" :disabled="isBusy || summary.artifacts === 0" aria-label="复制圣遗物" @click="handleMonaExport('copy')">{{ copiedMona ? '已复制' : '复制圣遗物' }}</button>
            </div>
            <p v-if="monaExportWarning" class="operation-warning" role="status">{{ monaExportWarning }}</p>
          </div>
        </div>
        <div class="operation-row">
          <span class="operation-label">当前账号</span>
          <div class="action-row">
            <button type="button" class="ui-action soft" data-accent="anemo" :disabled="isBusy" @click="handleExportAccount(accountStore.account.id)">导出此账号</button>
            <button type="button" class="ui-action soft" data-accent="anemo" :disabled="isBusy" @click="handleClone(accountStore.account.id)">复制此账号</button>
            <button type="button" class="ui-action soft" data-accent="pyro" :disabled="isBusy" @click="openClearDialog">清空此账号</button>
            <button type="button" class="ui-action soft" data-accent="pyro" :disabled="isBusy || vault.sortedProfiles.length <= 1" @click="deleteTargetId = accountStore.account.id">删除此账号</button>
          </div>
        </div>
      </div>
    </section>

    <section class="library-section account-section" aria-label="全部账号备份">
      <header class="section-header">
        <div class="section-heading">
          <h3>全部账号</h3>
          <span class="meta-chip">共 {{ vault.sortedProfiles.length }} 个账号</span>
          <span class="meta-chip">{{ allTotals.characters }} 位角色</span>
          <span class="meta-chip">{{ allTotals.artifacts }} 件圣遗物</span>
          <span class="meta-chip">{{ allTotals.teams }} 支队伍</span>
          <span class="meta-chip">{{ formatByteSize(vault.totalBytes) }}</span>
        </div>
      </header>
      <div class="action-row">
        <button type="button" class="ui-action" data-accent="anemo" :disabled="isBusy" @click="handleOpenImport">导入账号</button>
        <button type="button" class="ui-action soft" data-accent="anemo" :disabled="isBusy" @click="handleExportAll">导出全部账号</button>
        <button type="button" class="ui-action" data-accent="pyro" :disabled="isBusy" @click="modal = 'clear-all'">清空全部账号</button>
      </div>
      <input ref="fileInput" type="file" accept=".json,application/json" aria-label="导入账号资料文件" hidden @change="handleFileSelected">
    </section>

    <WorkbenchDialog v-if="modal === 'accounts'" title="账号列表" @close="modal = ''">
      <template #header-leading>
        <button type="button" class="ui-action" data-size="md" data-accent="anemo" :disabled="isBusy" @click="handleCreateAccount">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建账号
        </button>
      </template>
      <div class="account-picker-dialog">
        <LibraryToolbar v-model="accountSearch" label="搜索账号" placeholder="搜索账号名、UID 或备注…" search-only>
          <template #actions>
            <span class="meta-chip">{{ vault.sortedProfiles.length }} 个账号</span>
            <span class="meta-chip">{{ formatByteSize(vault.totalBytes) }}</span>
          </template>
        </LibraryToolbar>
        <div v-if="filteredProfiles.length" class="account-cards">
          <article
            v-for="profile in filteredProfiles"
            :key="profile.meta.id"
            class="account-card"
            data-card-action="detail"
            :data-current="profile.meta.id === accountStore.account.id"
            :data-account-id="profile.meta.id"
            @contextmenu="openCardMenu($event, profile.meta.id)"
          >
            <button
              type="button"
              class="card-detail-target"
              :aria-label="`切换账号 ${profile.meta.name}`"
              :aria-current="profile.meta.id === accountStore.account.id ? 'true' : undefined"
              @click="handleSwitch(profile.meta.id)"
            />
            <div class="account-card-top">
              <div class="account-card-title">
                <strong :title="profile.meta.name">{{ profile.meta.name }}</strong>
                <StatusBadge v-if="profile.meta.id === accountStore.account.id" label="当前" state="complete" description="当前正在使用的账号" accessible-name="当前使用账号" />
                <StatusBadge v-if="profile.meta.pinned" label="置顶" state="pending" description="已置顶显示" accessible-name="已置顶" />
              </div>
              <button
                type="button"
                class="ui-action soft card-menu-trigger"
                data-size="md"
                data-accent="anemo"
                :aria-label="`管理账号 ${profile.meta.name}`"
                @click.stop="openCardMenu($event, profile.meta.id)"
              >操作</button>
            </div>
            <div class="account-card-meta">
              <span>{{ profile.meta.uid ? `UID ${profile.meta.uid}` : '未绑定 UID' }}</span>
              <span>{{ formatByteSize(profile.byteSize) }}</span>
            </div>
            <p v-if="profile.meta.note" class="account-card-note">{{ profile.meta.note }}</p>
            <dl class="account-card-stats">
              <div><dt>角色</dt><dd>{{ (profile.meta.id === accountStore.account.id ? summary : profile.summary).characters }}</dd></div>
              <div><dt>配置</dt><dd>{{ (profile.meta.id === accountStore.account.id ? summary : profile.summary).configurations }}</dd></div>
              <div><dt>圣遗物</dt><dd>{{ (profile.meta.id === accountStore.account.id ? summary : profile.summary).artifacts }}</dd></div>
              <div><dt>队伍</dt><dd>{{ (profile.meta.id === accountStore.account.id ? summary : profile.summary).teams }}</dd></div>
            </dl>
          </article>
        </div>
        <LibraryEmptyState v-else title="没有匹配的账号" action="清除搜索" @action="accountSearch = ''" />
      </div>
    </WorkbenchDialog>

    <ContextMenu v-if="cardMenu" :x="cardMenu.x" :y="cardMenu.y" label="账号操作" :options="cardMenuOptions" @close="cardMenu = undefined" @select="handleCardMenuSelect" />

    <WorkbenchDialog v-if="modal === 'enka'" title="从角色展柜导入" sticky-footer @close="modal = ''">
      <EnkaImport ref="enkaImport" @imported="modal = ''" @close="modal = ''" />
      <template #footer>
        <ImportActions tone="electro" :label="enkaImport?.confirmLabel" :ready="enkaImport?.canConfirm" :show-confirm="!!enkaImport?.hasPreview" :busy="enkaImport?.busy" @cancel="modal = ''" @confirm="enkaImport?.confirm()" />
      </template>
    </WorkbenchDialog>

    <WorkbenchDialog v-if="modal === 'mona'" title="导入莫娜圣遗物" sticky-footer @close="modal = ''">
      <MonaImport ref="monaImport" automatic @imported="modal = ''" />
      <template #footer>
        <ImportActions tone="hydro" :label="monaImport?.confirmLabel" :ready="monaImport?.canConfirm" :show-confirm="!!monaImport?.hasPreview" :busy="monaImport?.busy" @cancel="modal = ''" @confirm="monaImport?.confirm()" />
      </template>
    </WorkbenchDialog>

    <WorkbenchDialog v-if="modal === 'repair' && repairPreview" title="核对已导入套装" @close="modal = ''">
      <div class="repair-list">
        <p v-for="update in repairPreview.updates" :key="update.item.id">{{ update.item.mona?.sourceSetName }} → {{ update.item.name }}</p>
        <p v-for="message in repairPreview.skipped" :key="message">{{ message }}</p>
        <p v-if="!repairPreview.updates.length">没有可以直接补全的物品。</p>
        <button type="button" class="ui-action" data-accent="hydro" :disabled="!repairPreview.updates.length" @click="confirmRepairSets">确认补全 {{ repairPreview.updates.length }} 件套装身份</button>
      </div>
    </WorkbenchDialog>

    <WorkbenchDialog v-if="modal === 'import' && importPreview" title="导入账号" sticky-footer @close="closeImportPreview">
      <div class="import-preview-dialog">
        <div v-if="canReplaceAllOnImport" class="import-strategy-row">
          <ChoiceGroup
            v-model="importScopeMode"
            label="导入方式"
            :options="[{ value: 'merge', label: '合并到本地' }, { value: 'replace-all', label: '替换全部本地账号' }]"
          />
        </div>
        <div v-if="hasImportConflicts && !(canReplaceAllOnImport && importScopeMode === 'replace-all')" class="import-strategy-row">
          <ChoiceGroup
            v-model="importConflictMode"
            label="同标识账号处理"
            :options="[{ value: 'overwrite', label: '覆盖现有账号' }, { value: 'copy', label: '另存为副本' }]"
          />
        </div>
        <p v-if="canReplaceAllOnImport && importScopeMode === 'replace-all'" class="import-danger-note">
          确认后将清空当前全部本地账号并替换为备份中的 {{ importPreview.entries.length }} 个账号。
        </p>
        <ul class="import-account-list">
          <li v-for="entry in importPreview.entries" :key="entry.record.meta.id" class="import-account-item">
            <div class="import-account-title">
              <strong>{{ entry.record.meta.name }}</strong>
              <span v-if="entry.record.meta.uid" class="meta-chip">UID {{ entry.record.meta.uid }}</span>
              <StatusBadge v-if="entry.conflictWith" label="已有同标识账号" state="pending" :description="`与现有账号「${entry.conflictWith.name}」标识相同`" accessible-name="标识冲突" />
            </div>
            <div class="import-account-counts">
              <span>{{ entry.summary.characters }} 位角色</span>
              <span>{{ entry.summary.configurations }} 套配置</span>
              <span>{{ entry.summary.artifacts }} 件圣遗物</span>
              <span>{{ entry.summary.combinations }} 个组合</span>
              <span>{{ entry.summary.teams }} 支队伍</span>
            </div>
          </li>
        </ul>
      </div>
      <template #footer>
        <ImportActions tone="anemo" :label="importConfirmLabel" :ready="true" :busy="isBusy" @cancel="closeImportPreview" @confirm="confirmImportPreview" />
      </template>
    </WorkbenchDialog>

    <WorkbenchDialog v-if="modal === 'clear'" compact :title="`清空「${accountStore.account.name}」`" @close="modal = ''">
      <div class="clear-scope-dialog">
        <div class="clear-scope-list" role="group" aria-label="选择清空范围">
          <label class="clear-scope-item">
            <input v-model="clearScope.artifacts" type="checkbox">
            <span>圣遗物库存（{{ summary.artifacts }} 件）</span>
          </label>
          <label class="clear-scope-item">
            <input v-model="clearScope.characters" type="checkbox">
            <span>角色与备选配置（{{ summary.characters }} 位角色，{{ summary.configurations }} 套配置）</span>
          </label>
          <label class="clear-scope-item" :class="{ disabled: clearScope.characters }">
            <input v-model="clearScope.showcase" type="checkbox" :disabled="clearScope.characters">
            <span>展柜快照（{{ summary.showcaseCharacters }} 位角色）</span>
          </label>
          <label class="clear-scope-item">
            <input v-model="clearScope.combinations" type="checkbox">
            <span>圣遗物组合（{{ summary.combinations }} 个）</span>
          </label>
          <label class="clear-scope-item">
            <input v-model="clearScope.teams" type="checkbox">
            <span>队伍（{{ summary.teams }} 支）</span>
          </label>
        </div>
        <p v-if="clearScope.artifacts && !clearScope.characters" class="clear-scope-note">
          未同时清空角色时，仍在使用的圣遗物会转为未入库快照。
        </p>
        <div class="confirmation-actions">
          <button type="button" class="ui-action soft" data-accent="pyro" :disabled="isBusy" @click="modal = ''">取消</button>
          <button type="button" class="ui-action" data-accent="pyro" :disabled="isBusy || !canConfirmClear" @click="confirmClearCurrent">确认清空</button>
        </div>
      </div>
    </WorkbenchDialog>

    <ConfirmationDialog
      v-if="deleteTarget"
      title="删除此账号？"
      confirm-label="确认删除"
      :busy="isBusy"
      @cancel="deleteTargetId = ''"
      @confirm="confirmDeleteAccount"
    >
      <p>永久删除「{{ deleteTarget.meta.name }}」及其角色、圣遗物、配置、组合与队伍。</p>
    </ConfirmationDialog>

    <ConfirmationDialog
      v-if="modal === 'clear-all'"
      title="清空全部账号？"
      confirm-label="确认清空全部"
      :busy="isBusy"
      @cancel="modal = ''"
      @confirm="confirmClearAll"
    >
      <p>清空全部 {{ vault.sortedProfiles.length }} 个账号（{{ allTotals.characters }} 位角色、{{ allTotals.artifacts }} 件圣遗物、{{ allTotals.teams }} 支队伍）并重置为空白账号。</p>
      <p>独立伤害记录、轴项目与界面设置保持不变。</p>
    </ConfirmationDialog>
  </section>
</template>

<style scoped>
.account-settings { position:relative; display:grid; gap:16px; margin:0 var(--library-page-margin); }
.account-error { padding:10px 14px; border-radius:var(--control-radius); background:var(--element-pyro-light); color:var(--element-pyro-deep); display:grid; gap:6px; }
.account-section { display:grid; gap:16px; min-width:0; }
.section-header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; }
.section-heading { display:flex; align-items:center; flex-wrap:wrap; gap:8px 10px; min-width:0; }
.section-heading h2, .section-heading h3 { margin:0; font-size:var(--font-dialog); }
.section-heading h3 { font-size:var(--font-control); }
.header-actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-inline-start:auto; }
.meta-chip { display:inline-flex; align-items:center; height:24px; padding:0 8px; border-radius:var(--control-radius); background:var(--neutral-canvas); border:1px solid var(--line); color:var(--muted); font-size:var(--font-body); font-weight:600; white-space:nowrap; }
.meta-chip[data-tone=electro] { background:var(--element-electro-light); border-color:var(--element-electro-primary); color:var(--element-electro-deep); }

.account-picker-dialog { display:grid; gap:14px; }
.account-cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr)); gap:12px; min-width:0; }
.account-card { position:relative; display:grid; align-content:start; gap:10px; padding:14px; background:var(--surface); min-width:0; }
.account-card:has(> .card-detail-target:focus-visible) { outline:2px solid var(--focus); outline-offset:2px; }
.account-card[data-current=true] { background:var(--element-anemo-light); }
.account-card-top { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; }
.account-card-title { display:flex; align-items:center; flex-wrap:wrap; gap:6px; min-width:0; }
.account-card-title strong { font-size:var(--font-control); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:152px; }
.card-menu-trigger { position:relative; z-index:2; flex-shrink:0; }
.account-card-meta { display:flex; align-items:center; justify-content:space-between; gap:8px; color:var(--muted); font-size:var(--font-body); }
.account-card-note { color:var(--element-geo-deep); background:var(--element-geo-light); border-radius:var(--control-radius); padding:4px 8px; font-size:var(--font-body); overflow-wrap:anywhere; }
.account-card-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:6px; margin:0; padding-top:8px; border-top:1px solid var(--line); }
.account-card-stats > div { display:grid; gap:2px; min-width:0; }
.account-card-stats dt { color:var(--muted); font-size:var(--font-body); }
.account-card-stats dd { margin:0; font-size:var(--font-control); font-weight:700; font-variant-numeric:tabular-nums; }

.account-profile-form { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
.field-error { color:var(--element-pyro-deep); font-weight:600; }

.asset-overview { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:10px; }
.asset-tile { display:grid; align-content:center; justify-items:start; gap:4px; padding:12px 14px; min-height:76px; background:var(--surface); text-align:left; }
.asset-tile-label { color:var(--muted); font-size:var(--font-body); font-weight:600; }
.asset-tile-count { font-size:var(--font-dialog); line-height:1.2; font-variant-numeric:tabular-nums; color:var(--ink); }
.asset-tile-detail { color:var(--element-anemo-deep); font-size:var(--font-body); }

.maintenance-bar { display:flex; flex-wrap:wrap; align-items:center; gap:12px 20px; padding:10px 14px; border:1px solid var(--element-geo-primary); border-radius:var(--control-radius); background:var(--element-geo-light); color:var(--element-geo-deep); font-weight:600; }
.maintenance-item { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }

.account-operations { display:grid; border-top:1px solid var(--line); }
.operation-row { display:grid; grid-template-columns:108px minmax(0,1fr); align-items:start; gap:12px; padding:12px 0; border-bottom:1px solid var(--line); }
.operation-row:last-child { padding-bottom:0; border-bottom:0; }
.operation-label { line-height:var(--control-height-lg); color:var(--muted); font-size:var(--font-body); font-weight:700; }
.operation-content { display:grid; gap:8px; min-width:0; }
.operation-warning { color:var(--element-geo-deep); font-size:var(--font-body); font-weight:600; }
.action-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }

.repair-list, .import-preview-dialog, .clear-scope-dialog { display:grid; gap:14px; }
.import-strategy-row { display:flex; flex-wrap:wrap; gap:10px; }
.import-danger-note, .clear-scope-note { color:var(--element-pyro-deep); font-weight:600; }
.import-account-list { list-style:none; margin:0; padding:0; display:grid; gap:10px; }
.import-account-item { display:grid; gap:8px; padding:12px 14px; border:1px solid var(--line); border-radius:10px; background:var(--surface-raised); }
.import-account-title { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.import-account-counts { display:flex; flex-wrap:wrap; gap:8px 14px; color:var(--muted); font-size:var(--font-body); }

.clear-scope-list { display:grid; gap:10px; }
.clear-scope-item { display:flex; align-items:center; gap:10px; font-size:var(--font-control); font-weight:600; cursor:pointer; }
.clear-scope-item.disabled { opacity:.6; cursor:default; }

@media(max-width:960px) {
  .account-profile-form { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .asset-overview { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@media(max-width:620px) {
  .account-profile-form { grid-template-columns:minmax(0,1fr); }
  .asset-overview { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .operation-row { grid-template-columns:minmax(0,1fr); gap:8px; }
  .operation-label { line-height:1.4; }
}
</style>
