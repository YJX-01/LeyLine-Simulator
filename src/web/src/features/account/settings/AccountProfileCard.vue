<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import '../../../shared/styles/domain-account.css';
import type { LocalAccount } from '../../../entities/account/model/account';
import {
  accountNoteLimit,
  formatByteSize,
  type AccountSummaryCounts,
} from '../../../entities/account/model/account-bundle';
import type { ProfileMetaPatch } from '../../../entities/account/model/vault-records';
import type { VaultProfileIndex } from '../../../entities/account/storage/account-vault';
import { useErrorToast } from '../../../shared/ui/use-error-toast';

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
  <section class="ui-panel-section account-profile-section" aria-label="当前账号详情">
    <header class="ui-panel-head">
      <div class="ui-panel-title-group section-heading">
        <h2>{{ account.name }}</h2>
        <span class="ui-meta-pill">上次备份 {{ formatTimestamp(activeProfile?.meta.lastExportedAt) }}</span>
        <span v-if="summary.lastShowcaseSyncAt" class="ui-meta-pill" data-tone="electro">展柜同步 {{ formatTimestamp(summary.lastShowcaseSyncAt) }}</span>
        <span class="ui-meta-pill">{{ formatByteSize(activeProfile?.byteSize ?? 0) }}</span>
      </div>
      <div class="ui-panel-controls header-actions">
        <button type="button" class="ui-action soft" data-accent="anemo" :disabled="busy" @click="emit('open-accounts')">
          切换账号（{{ profileCount }}）
        </button>
        <button type="button" class="ui-action" data-accent="anemo" :disabled="busy" @click="emit('create-account')">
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

    <div v-if="summary.pendingMonaSets > 0 || summary.detachedReferences > 0" class="ui-status-banner maintenance-bar" data-tone="geo" role="status">
      <div v-if="summary.pendingMonaSets > 0" class="maintenance-item">
        <span>{{ summary.pendingMonaSets }} 件圣遗物套装待核对</span>
        <button type="button" class="ui-action soft" data-accent="hydro" data-size="md" :disabled="checkingSets" @click="emit('inspect-mona-sets')">核对套装</button>
      </div>
      <div v-if="summary.detachedReferences > 0" class="maintenance-item">
        <span>{{ summary.detachedReferences }} 处配装或组合引用未入库圣遗物</span>
        <button type="button" class="ui-action soft" data-accent="anemo" data-size="md" @click="emit('navigate', 'loadouts')">查看配置</button>
      </div>
    </div>

    <div class="account-operations" aria-label="当前账号操作">
      <div class="operation-row">
        <span class="operation-label">角色展柜</span>
        <div class="ui-control-row">
          <button type="button" class="ui-action soft" data-accent="electro" :disabled="busy" @click="emit('open-enka')">导入展柜</button>
        </div>
      </div>
      <div class="operation-row">
        <span class="operation-label">圣遗物库</span>
        <div class="operation-content">
          <div class="ui-control-row">
            <button type="button" class="ui-action soft" data-accent="hydro" :disabled="busy" @click="emit('open-mona')">导入圣遗物</button>
            <button type="button" class="ui-action soft" data-accent="hydro" :disabled="busy || summary.artifacts === 0" @click="emit('export-mona', 'download')">导出圣遗物</button>
            <button type="button" class="ui-action soft" data-accent="hydro" :disabled="busy || summary.artifacts === 0" aria-label="复制圣遗物" @click="emit('export-mona', 'copy')">{{ copiedMona ? '已复制' : '复制圣遗物' }}</button>
          </div>
          <p v-if="monaExportWarning" class="operation-warning" role="status">{{ monaExportWarning }}</p>
        </div>
      </div>
      <div class="operation-row">
        <span class="operation-label">当前账号</span>
        <div class="ui-control-row">
          <button type="button" class="ui-action soft" data-accent="anemo" :disabled="busy" @click="emit('export-account', account.id)">导出此账号</button>
          <button type="button" class="ui-action soft" data-accent="anemo" :disabled="busy" @click="emit('clone-account', account.id)">复制此账号</button>
          <button type="button" class="ui-action soft" data-accent="pyro" :disabled="busy" @click="emit('open-clear')">清空此账号</button>
          <button type="button" class="ui-action soft" data-accent="pyro" :disabled="busy || profileCount <= 1" @click="emit('request-delete', account.id)">删除此账号</button>
        </div>
      </div>
    </div>
  </section>
</template>
