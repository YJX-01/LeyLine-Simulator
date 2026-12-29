<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AccountClearDialog from './settings/AccountClearDialog.vue';
import AccountImportDialog from './import/AccountImportDialog.vue';
import AccountListDialog from './settings/AccountListDialog.vue';
import AccountProfileCard from './settings/AccountProfileCard.vue';
import ConfirmationDialog from '../../shared/overlays/ConfirmationDialog.vue';
import ImportActions from '../../shared/workbench/ImportActions.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import OverlayDialog from '../../shared/overlays/OverlayDialog.vue';
import {
  formatByteSize,
  type AccountImportConflictMode,
  type AccountImportPreview,
  type ClearAccountScope,
} from '../../entities/account/model/account-bundle';
import { loadAccountGameData } from '../../shared/lib/catalog-release';
import type { ProfileMetaPatch } from '../../entities/account/model/vault-records';
import { confirmMonaImport, previewMonaSetRepairs, type MonaImportPreview } from './import/mona-import';
import { localDataErrorLabel } from '../../shared/lib/workbench-labels';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import { getDesktopBridge } from '../../shared/platform/desktop';
import { listSavedDamage } from '../../entities/account/storage/saved-damage';
import { listSavedTimelines } from '../../entities/account/storage/saved-timeline';
import { useAccountStore } from '../../entities/account/stores/account';
import { useLibraryPreferencesStore } from '../../entities/account/stores/library-preferences';

type LibraryTarget = 'characters' | 'loadouts' | 'artifacts' | 'combinations' | 'team';

const EnkaImport = defineAsyncComponent(() => import('./import/EnkaImport.vue'));
const MonaImport = defineAsyncComponent(() => import('./import/MonaImport.vue'));

const emit = defineEmits<{ navigate: [page: LibraryTarget] }>();
const accountStore = useAccountStore();
const libraryPreferences = useLibraryPreferencesStore();

onMounted(() => {
  void accountStore.hydrate();
  void accountStore.preloadMonaExportData().catch(() => {});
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
const clearTimelineCount = ref(0);
const clearDamageCount = ref(0);

watch(modal, async next => {
  if (next !== 'clear') return;
  clearTimelineCount.value = 0;
  clearDamageCount.value = 0;
  const accountId = accountStore.account.id;
  const [timelines, damages] = await Promise.all([
    listSavedTimelines(accountId).catch(() => []),
    listSavedDamage(accountId).catch(() => []),
  ]);
  if (modal.value === 'clear' && accountStore.account.id === accountId) {
    clearTimelineCount.value = timelines.length;
    clearDamageCount.value = damages.filter(row => row.accountId === accountId).length;
  }
});

watch(() => accountStore.account.id, () => {
  monaExportWarning.value = '';
});

const isBusy = computed(() => accountStore.vaultBusy || accountStore.busy || monaBusy.value);
const summary = computed(() => accountStore.currentSummary);
useErrorToast(actionError, { format: localDataErrorLabel });
useErrorToast(() => accountStore.vaultError, { key: 'account-vault-error', format: localDataErrorLabel });
useErrorToast(() => accountStore.error, { key: 'account-store-error', format: localDataErrorLabel });

const allTotals = computed(() => accountStore.profiles.reduce((totals, entry) => {
  const counts = entry.meta.id === accountStore.account.id ? summary.value : entry.summary;
  totals.characters += counts.characters;
  totals.artifacts += counts.artifacts;
  totals.teams += counts.teams;
  return totals;
}, { characters: 0, artifacts: 0, teams: 0 }));

const deleteTarget = computed(() => accountStore.profiles.find(entry => entry.meta.id === deleteTargetId.value));

function resetBrowserSelections() {
  libraryPreferences.resetFiltersForAccount(accountStore.account.id);
}

function setActionError(cause: unknown, fallback: string) {
  actionError.value = cause instanceof Error ? cause.message : fallback;
}

async function saveProfileMeta(patch: ProfileMetaPatch) {
  await accountStore.updateProfileMeta(accountStore.account.id, patch);
}

async function handleCreateAccount() {
  if (isBusy.value) return;
  actionError.value = '';
  profileCard.value?.clearFieldError();
  try {
    await accountStore.createProfile();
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
  if (modal.value === 'accounts') modal.value = '';
  try {
    await accountStore.switchAccount(accountId);
    resetBrowserSelections();
  } catch (cause) {
    setActionError(cause, '切换账号失败。');
  }
}

async function handleClone(accountId: string) {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await accountStore.cloneProfile(accountId);
    resetBrowserSelections();
    if (modal.value === 'accounts') modal.value = '';
  } catch (cause) {
    setActionError(cause, '复制账号失败。');
  }
}

async function handleTogglePin(accountId: string, pinned: boolean) {
  actionError.value = '';
  try {
    await accountStore.updateProfileMeta(accountId, { pinned });
  } catch (cause) {
    setActionError(cause, '账号操作失败。');
  }
}

async function handleMoveProfile(accountId: string, direction: 'up' | 'down') {
  actionError.value = '';
  try {
    await accountStore.moveProfile(accountId, direction);
  } catch (cause) {
    setActionError(cause, '账号操作失败。');
  }
}

async function handleExportAccount(accountId: string) {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await accountStore.exportAccount(accountId);
  } catch (cause) {
    setActionError(cause, '导出此账号失败。');
  }
}

async function handleExportAll() {
  if (isBusy.value) return;
  actionError.value = '';
  try {
    await accountStore.exportAllAccounts();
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
    const result = await accountStore.exportCurrentMona(mode);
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
    importPreview.value = await accountStore.previewImport(content);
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
    await accountStore.applyImport(importPreview.value, options);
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
    await accountStore.clearCurrentAccount(scope);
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
    await accountStore.deleteProfile(targetId);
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
    await accountStore.clearAllAccounts();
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
  <WorkspacePageLayout variant="settings" class="account-settings" label="账号管理">
    <AccountProfileCard
      ref="profileCard"
      :account="accountStore.account"
      :active-profile="accountStore.activeProfile"
      :summary="summary"
      :profile-count="accountStore.sortedProfiles.length"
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

    <UiPanel aria-label="全部账号备份">
      <template #header>
        <div class="ui-cluster">
          <h3>全部账号</h3>
          <UiBadge tone="neutral">共 {{ accountStore.sortedProfiles.length }} 个账号</UiBadge>
          <UiBadge tone="neutral">{{ allTotals.characters }} 位角色</UiBadge>
          <UiBadge tone="neutral">{{ allTotals.artifacts }} 件圣遗物</UiBadge>
          <UiBadge tone="neutral">{{ allTotals.teams }} 支队伍</UiBadge>
          <UiBadge tone="neutral">{{ formatByteSize(accountStore.totalBytes) }}</UiBadge>
        </div>
      </template>
      <div class="ui-cluster">
        <UiButton tone="primary" :disabled="isBusy" @click="handleOpenImport">导入账号</UiButton>
        <UiButton tone="primary" variant="soft" :disabled="isBusy" @click="handleExportAll">导出全部账号</UiButton>
        <UiButton tone="danger" :disabled="isBusy" @click="modal = 'clear-all'">清空全部账号</UiButton>
      </div>
      <input ref="fileInput" type="file" accept=".json,application/json" aria-label="导入账号资料文件" hidden @change="handleFileSelected">
    </UiPanel>

    <AccountListDialog
      v-if="modal === 'accounts'"
      :profiles="accountStore.sortedProfiles"
      :current-account-id="accountStore.account.id"
      :current-summary="summary"
      :total-bytes="accountStore.totalBytes"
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

    <OverlayDialog v-if="modal === 'enka'" title="从角色展柜导入" sticky-footer @close="modal = ''">
      <EnkaImport ref="enkaImport" @imported="modal = ''" @close="modal = ''" />
      <template #footer>
        <ImportActions
          tone="special"
          :label="enkaImport?.confirmLabel"
          :ready="enkaImport?.canConfirm"
          :show-confirm="!!enkaImport?.hasPreview"
          :busy="enkaImport?.busy"
          @cancel="modal = ''"
          @confirm="enkaImport?.confirm()"
        />
      </template>
    </OverlayDialog>

    <OverlayDialog v-if="modal === 'mona'" title="导入莫娜圣遗物" sticky-footer @close="modal = ''">
      <MonaImport ref="monaImport" automatic @imported="modal = ''" />
      <template #footer>
        <ImportActions
          tone="info"
          :label="monaImport?.confirmLabel"
          :ready="monaImport?.canConfirm"
          :show-confirm="!!monaImport?.hasPreview"
          :busy="monaImport?.busy"
          @cancel="modal = ''"
          @confirm="monaImport?.confirm()"
        />
      </template>
    </OverlayDialog>

    <OverlayDialog v-if="modal === 'repair' && repairPreview" title="核对已导入套装" @close="modal = ''">
      <div class="ui-stack">
        <p v-for="update in repairPreview.updates" :key="update.item.id">{{ update.item.mona?.sourceSetName }} → {{ update.item.name }}</p>
        <p v-for="message in repairPreview.skipped" :key="message">{{ message }}</p>
        <p v-if="!repairPreview.updates.length">没有可以直接补全的物品。</p>
        <UiButton tone="info" :disabled="!repairPreview.updates.length" @click="confirmRepairSets">确认补全 {{ repairPreview.updates.length }} 件套装身份</UiButton>
      </div>
    </OverlayDialog>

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
      :timeline-count="clearTimelineCount"
      :damage-count="clearDamageCount"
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
      <p>永久删除「{{ deleteTarget.meta.name }}」及其角色、圣遗物、配置、组合、队伍、时间轴、轴片段、伤害记录与本地暂存。</p>
    </ConfirmationDialog>

    <ConfirmationDialog
      v-if="modal === 'clear-all'"
      title="清空全部账号？"
      confirm-label="确认清空全部"
      :busy="isBusy"
      @cancel="modal = ''"
      @confirm="confirmClearAll"
    >
      <p>清空全部 {{ accountStore.sortedProfiles.length }} 个账号（{{ allTotals.characters }} 位角色、{{ allTotals.artifacts }} 件圣遗物、{{ allTotals.teams }} 支队伍）并重置为空白账号。</p>
      <p>所有账号的时间轴、轴片段、伤害记录与本地暂存将一并清空，仅界面设置保持不变。</p>
    </ConfirmationDialog>
  </WorkspacePageLayout>
</template>
