<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import {
  deleteSavedTimeline,
  listSavedTimelines,
  type SavedTimelineSummary,
} from '../../account/storage/saved-timeline';
import { damageNumber } from '../../../shared/lib/formula-tree';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';

const props = defineProps<{ accountId: string }>();
const emit = defineEmits<{ close: []; open: [id: string]; deleted: [id: string] }>();
const rows = shallowRef<SavedTimelineSummary[]>();
const removing = shallowRef<SavedTimelineSummary>();
const error = ref('');
useErrorToast(error);
let loadRequest = 0;

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)}s`;
}

watch(() => props.accountId, async accountId => {
  const token = ++loadRequest;
  rows.value = undefined;
  error.value = '';
  try {
    const loaded = await listSavedTimelines(accountId);
    if (token === loadRequest) rows.value = loaded;
  } catch {
    if (token === loadRequest) error.value = '无法读取本机轴列表。';
  }
}, { immediate: true });

async function remove() {
  const row = removing.value;
  if (!row) return;
  removing.value = undefined;
  try {
    await deleteSavedTimeline(row.id);
    rows.value = rows.value?.filter(entry => entry.id !== row.id);
    emit('deleted', row.id);
  } catch {
    error.value = '删除失败，请重试。';
  }
}
</script>

<template>
  <OverlayDialog title="轴列表" center-title @close="emit('close')">
    <p v-if="!rows" role="status">正在读取…</p>
    <UiBanner v-else-if="!rows.length" variant="empty" as="p">还没有保存的时间轴</UiBanner>
    <ul v-if="rows?.length" class="ui-plain-list damage-list calc-damage-list">
      <li v-for="row in rows" :key="row.id">
        <button type="button" class="damage-entry" data-card-action="detail" @click="emit('open', row.id)">
          <strong>{{ row.name }}</strong>
          <span v-if="row.totalDamage != null && Number.isFinite(row.totalDamage) && row.totalDamage > 0">总伤 {{ damageNumber(row.totalDamage) }}</span>
          <span v-if="row.durationMs != null && row.durationMs > 0">时长 {{ formatDuration(row.durationMs) }}</span>
          <small>{{ [row.team, new Date(row.savedAt).toLocaleString('zh-CN')].filter(Boolean).join(' / ') }}</small>
        </button>
        <UiButton tone="danger" variant="soft" size="md" :aria-label="'删除 ' + row.name" @click="removing = row">删除</UiButton>
      </li>
    </ul>
    <ConfirmationDialog v-if="removing" title="删除已保存的时间轴？" confirm-label="删除" @cancel="removing = undefined" @confirm="remove">
      <p>{{ removing.name }}</p>
    </ConfirmationDialog>
  </OverlayDialog>
</template>
