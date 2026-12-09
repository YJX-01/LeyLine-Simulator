<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AccountClearDialog from '../../components/account/AccountClearDialog.vue';
import AccountImportDialog from '../../components/account/AccountImportDialog.vue';
import AccountListDialog from '../../components/account/AccountListDialog.vue';
import AccountProfileCard from '../../components/account/AccountProfileCard.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import ImportActions from '../../components/ui/ImportActions.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import {
  formatByteSize,
  type AccountImportConflictMode,
  type AccountImportPreview,
  type ClearAccountScope,
} from '../../domain/account/account-bundle';
import { loadAccountGameData } from '../../domain/account/account-presentation';
import type { ProfileMetaPatch } from '../../domain/account/vault-helpers';
import { confirmMonaImport, previewMonaSetRepairs, type MonaImportPreview } from '../../domain/imports/mona-import';
import { localDataErrorLabel } from '../../domain/shared/workbench-labels';
import { getDesktopBridge } from '../../platform/desktop';
import { useAccountStore } from '../../stores/account';
import { useAccountVaultStore } from '../../stores/account-vault';

type LibraryTarget = 'characters' | 'loadouts' | 'artifacts' | 'combinations' | 'team';

const EnkaImport = defineAsyncComponent(() => import('../imports/EnkaImport.vue'));
const MonaImport = defineAsyncComponent(() => import('../imports/MonaImport.vue'));

const emit = defineEmits<{ navigate: [page: LibraryTarget] }>();
const accountStore = useAccountStore();
const vault = useAccountVaultStore();

onMounted(() => {
  void vault.hydrate();
  void vault.preloadMonaExportData().catch(() => {});
});

const fileInput = ref<HTMLInputElement>();
const profileCard = ref<InstanceType<typeof AccountProfileCard>>();
const enkaImport = ref<InstanceType<typeof EnkaImport>>();
const monaImport = ref<InstanceType<typeof MonaImport>>();

const actionError = ref('');
const monaExportWarning = ref('');
const copiedMona = ref(false);
const monaBusy = ref(false);
const checkingSets = ref(false);

let copyTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  if (copyTimer !== undefined) clearTimeout(copyTimer);
});

const modal = ref<'' | 'accounts' | 'enka' | 'mona' | 'repair' | 'import' | 'clear' | 'clear-all'>('');
const repairPreview = ref<MonaImportPreview>();
const importPreview = ref<AccountImportPreview>();
const deleteTargetId = ref('');

watch(() => accountStore.account.id, () => {
  monaExportWarning.value = '';
});

const isBusy = computed(() => vault.busy || accountStore.busy || monaBusy.value);
const summary = computed(() => vault.currentSummary);
const displayError = computed(() => actionError.value || vault.error || accountStore.error);

const allTotals = computed(() => vault.profiles.reduce((totals, entry) => {
  const counts = entry.meta.id === accountStore.account.id ? summary.value : entry.summary;
  totals.characters += counts.characters;
  totals.artifacts += counts.artifacts;
  totals.teams += counts.teams;
  return totals;
}, { characters: 0, artifacts: 0, teams: 0 }));

const deleteTarget = computed(() => vault.profiles.find(entry => entry.meta.id === deleteTargetId.value));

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

async function saveProfileMeta(patch: ProfileMetaPatch) {
  await vault.updateProfileMeta(accountStore.account.id, patch);
}

async function handleCreateAccount() {
  if (isBusy.value) return;
  actionError.value = '';
  profileCard.value?.clearFieldError();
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
  profileCard.value?.clearFieldError();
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

async function handleTogglePin(accountId: string, pinned: boolean) {
  actionError.value = '';
  try {
    await vault.updateProfileMeta(accountId, { pinned });
  } catch (cause) {
    setActionError(cause, '账号操作失败。');
  }
}

async function handleMoveProfile(accountId: string, direction: 'up' | 'down') {
  actionError.value = '';
  try {
    await vault.moveProfile(accountId, direction);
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
    importPreview.value = await vault.previewImport(content);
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

async function confirmImportPreview(options: { conflictMode: AccountImportConflictMode; replaceAll: boolean }) {
  if (!importPreview.value || isBusy.value) return;
  actionError.value = '';
  try {
    const beforeId = accountStore.account.id;
    await vault.applyImport(importPreview.value, options);
    if (accountStore.account.id !== beforeId) resetBrowserSelections();
    closeImportPreview();
  } catch (cause) {
    setActionError(cause, '导入未能完成，现有账号保持不变。');
  }
}

async function confirmClearCurrent(scope: ClearAccountScope) {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await vault.clearCurrentAccount(scope);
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

    <AccountProfileCard
      ref="profileCard"
      :account="accountStore.account"
      :active-profile="vault.activeProfile"
      :summary="summary"
      :profile-count="vault.sortedProfiles.length"
      :busy="isBusy"
      :checking-sets="checkingSets"
      :copied-mona="copiedMona"
      :mona-export-warning="monaExportWarning"
      :save-meta="saveProfileMeta"
      @navigate="emit('navigate', $event)"
      @open-accounts="modal = 'accounts'"
      @create-account="handleCreateAccount"
      @inspect-mona-sets="inspectMonaSets"
      @open-enka="modal = 'enka'"
      @open-mona="modal = 'mona'"
      @export-mona="handleMonaExport"
      @export-account="handleExportAccount"
      @clone-account="handleClone"
      @open-clear="modal = 'clear'"
      @request-delete="deleteTargetId = $event"
    />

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

    <AccountListDialog
      v-if="modal === 'accounts'"
      :profiles="vault.sortedProfiles"
      :current-account-id="accountStore.account.id"
      :current-summary="summary"
      :total-bytes="vault.totalBytes"
      :busy="isBusy"
      @close="modal = ''"
      @create="handleCreateAccount"
      @switch="handleSwitch"
      @pin="handleTogglePin"
      @move="handleMoveProfile"
      @clone="handleClone"
      @export="handleExportAccount"
      @delete="deleteTargetId = $event"
    />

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

    <AccountImportDialog
      v-if="modal === 'import' && importPreview"
      :preview="importPreview"
      :busy="isBusy"
      @close="closeImportPreview"
      @confirm="confirmImportPreview"
    />

    <AccountClearDialog
      v-if="modal === 'clear'"
      :account-name="accountStore.account.name"
      :summary="summary"
      :busy="isBusy"
      @close="modal = ''"
      @confirm="confirmClearCurrent"
    />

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
.section-heading h3 { margin:0; font-size:var(--font-control); }
.meta-chip { display:inline-flex; align-items:center; height:24px; padding:0 8px; border-radius:var(--control-radius); background:var(--neutral-canvas); border:1px solid var(--line); color:var(--muted); font-size:var(--font-body); font-weight:600; white-space:nowrap; }
.action-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.repair-list { display:grid; gap:14px; }
</style>
