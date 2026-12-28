<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { LocalAccount } from '../../../entities/account/model/account';
import {
  accountNoteLimit,
  formatByteSize,
  type AccountSummaryCounts,
} from '../../../entities/account/model/account-bundle';
import type { ProfileMetaPatch } from '../../../entities/account/model/vault-records';
import type { VaultProfileIndex } from '../../../entities/account/storage/account-vault';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

type LibraryTarget = 'characters' | 'loadouts' | 'artifacts' | 'combinations' | 'team';

const props = defineProps<{
  account: LocalAccount;
  activeProfile?: VaultProfileIndex;
  summary: AccountSummaryCounts;
  profileCount: number;
  busy: boolean;
  checkingSets: boolean;
  copiedMona: boolean;
  monaExportWarning: string;
  saveMeta: (patch: ProfileMetaPatch) => Promise<void>;
}>();

const emit = defineEmits<{
  navigate: [page: LibraryTarget];
  'open-accounts': [];
  'create-account': [];
  'inspect-mona-sets': [];
  'open-enka': [];
  'open-mona': [];
  'export-mona': [mode: 'download' | 'copy'];
  'export-account': [accountId: string];
  'clone-account': [accountId: string];
  'open-clear': [];
  'request-delete': [accountId: string];
}>();

const nameDraft = ref(props.account.name);
const uidDraft = ref(props.account.uid ?? '');
const noteDraft = ref(props.activeProfile?.meta.note ?? '');
const fieldError = ref('');
const nameId = useId();
const uidId = useId();
const noteId = useId();
useErrorToast(fieldError);

watch(
  [
    () => props.account.id,
    () => props.account.name,
    () => props.account.uid,
    () => props.activeProfile?.meta.note,
  ],
  () => {
    nameDraft.value = props.account.name;
    uidDraft.value = props.account.uid ?? '';
    noteDraft.value = props.activeProfile?.meta.note ?? '';
    fieldError.value = '';
  },
  { immediate: true },
);

const assetTiles = computed<{ id: LibraryTarget; label: string; count: number; detail?: string }[]>(() => [
  {
    id: 'characters',
    label: '角色',
    count: props.summary.characters,
    detail: props.summary.characters
      ? `${props.summary.readyCharacters} 就绪${props.summary.showcaseCharacters ? ` ${props.summary.showcaseCharacters} 展柜` : ''}`
      : undefined,
  },
  { id: 'loadouts', label: '角色配置', count: props.summary.configurations },
  { id: 'artifacts', label: '圣遗物', count: props.summary.artifacts },
  { id: 'combinations', label: '圣遗物组合', count: props.summary.combinations },
  { id: 'team', label: '队伍', count: props.summary.teams },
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

async function commitName() {
  const trimmed = nameDraft.value.trim();
  if (!trimmed || trimmed.length > 160) {
    fieldError.value = '请输入 1 至 160 字的账号名称。';
    return;
  }
  if (trimmed === props.account.name) {
    fieldError.value = '';
    return;
  }
  try {
    await props.saveMeta({ name: trimmed });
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
  if (trimmed === (props.account.uid ?? '')) {
    fieldError.value = '';
    return;
  }
  try {
    await props.saveMeta({ uid: trimmed });
    fieldError.value = '';
  } catch (cause) {
    fieldError.value = cause instanceof Error ? cause.message : 'UID 保存失败。';
  }
}

async function commitNote() {
  const trimmed = noteDraft.value.trim().slice(0, accountNoteLimit);
  noteDraft.value = trimmed;
  if (trimmed === (props.activeProfile?.meta.note ?? '')) {
    fieldError.value = '';
    return;
  }
  try {
    await props.saveMeta({ note: trimmed });
    fieldError.value = '';
  } catch (cause) {
    fieldError.value = cause instanceof Error ? cause.message : '备注保存失败。';
  }
}

function clearFieldError() {
  fieldError.value = '';
}

defineExpose({ clearFieldError });
</script>

<template>
  <UiPanel :title="account.name" class="account-profile-section" aria-label="当前账号详情">
    <template #title-extra>
      <UiBadge tone="neutral">上次备份 {{ formatTimestamp(activeProfile?.meta.lastExportedAt) }}</UiBadge>
      <UiBadge v-if="summary.lastShowcaseSyncAt" tone="special">展柜同步 {{ formatTimestamp(summary.lastShowcaseSyncAt) }}</UiBadge>
      <UiBadge tone="neutral">{{ formatByteSize(activeProfile?.byteSize ?? 0) }}</UiBadge>
    </template>
    <template #actions>
      <UiButton tone="primary" variant="soft" :disabled="busy" @click="emit('open-accounts')">
        切换账号（{{ profileCount }}）
      </UiButton>
      <UiButton tone="primary" :disabled="busy" @click="emit('create-account')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建账号
      </UiButton>
    </template>

    <div class="account-profile-form">
      <UiField label="账号名称" :for-id="nameId">
        <input :id="nameId" v-model="nameDraft" class="ui-control" aria-label="账号名称" maxlength="160" @change="commitName" @keydown.enter.prevent="commitName">
      </UiField>
      <UiField label="游戏 UID" :for-id="uidId">
        <input :id="uidId" v-model="uidDraft" class="ui-control" aria-label="账号游戏 UID" inputmode="numeric" maxlength="10" placeholder="9 至 10 位数字" @change="commitUid" @keydown.enter.prevent="commitUid">
      </UiField>
      <UiField label="账号备注" :for-id="noteId">
        <input :id="noteId" v-model="noteDraft" class="ui-control" aria-label="账号备注" :maxlength="accountNoteLimit" placeholder="可选短备注" @change="commitNote" @keydown.enter.prevent="commitNote">
      </UiField>
    </div>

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

    <UiBanner v-if="summary.pendingMonaSets > 0 || summary.detachedReferences > 0" tone="warning" class="maintenance-bar" role="status">
      <div v-if="summary.pendingMonaSets > 0" class="maintenance-item">
        <span>{{ summary.pendingMonaSets }} 件圣遗物套装待核对</span>
        <UiButton tone="info" variant="soft" size="md" :disabled="checkingSets" @click="emit('inspect-mona-sets')">核对套装</UiButton>
      </div>
      <div v-if="summary.detachedReferences > 0" class="maintenance-item">
        <span>{{ summary.detachedReferences }} 处配装或组合引用未入库圣遗物</span>
        <UiButton tone="primary" variant="soft" size="md" @click="emit('navigate', 'loadouts')">查看配置</UiButton>
      </div>
    </UiBanner>

    <div class="account-operations" aria-label="当前账号操作">
      <div class="operation-row">
        <span class="operation-label">角色展柜</span>
        <div class="ui-cluster">
          <UiButton tone="special" variant="soft" :disabled="busy" @click="emit('open-enka')">导入展柜</UiButton>
        </div>
      </div>
      <div class="operation-row">
        <span class="operation-label">圣遗物库</span>
        <div class="operation-content">
          <div class="ui-cluster">
            <UiButton tone="info" variant="soft" :disabled="busy" @click="emit('open-mona')">导入圣遗物</UiButton>
            <UiButton tone="info" variant="soft" :disabled="busy || summary.artifacts === 0" @click="emit('export-mona', 'download')">导出圣遗物</UiButton>
            <UiButton tone="info" variant="soft" :disabled="busy || summary.artifacts === 0" aria-label="复制圣遗物" @click="emit('export-mona', 'copy')">{{ copiedMona ? '已复制' : '复制圣遗物' }}</UiButton>
          </div>
          <p v-if="monaExportWarning" class="operation-warning" role="status">{{ monaExportWarning }}</p>
        </div>
      </div>
      <div class="operation-row">
        <span class="operation-label">当前账号</span>
        <div class="ui-cluster">
          <UiButton tone="primary" variant="soft" :disabled="busy" @click="emit('export-account', account.id)">导出此账号</UiButton>
          <UiButton tone="primary" variant="soft" :disabled="busy" @click="emit('clone-account', account.id)">复制此账号</UiButton>
          <UiButton tone="danger" variant="soft" :disabled="busy" @click="emit('open-clear')">清空此账号</UiButton>
          <UiButton tone="danger" variant="soft" :disabled="busy || profileCount <= 1" @click="emit('request-delete', account.id)">删除此账号</UiButton>
        </div>
      </div>
    </div>
  </UiPanel>
</template>
