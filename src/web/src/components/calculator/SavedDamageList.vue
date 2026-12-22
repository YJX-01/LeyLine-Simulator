<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue';
import { deleteSavedDamage, listSavedDamage, type SavedDamageSummary } from '../../platform/saved-damage';
import { damageNumber } from '../../domain/calculator/factors';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';
import ConfirmationDialog from '../ui/ConfirmationDialog.vue';
import { useErrorToast } from '../../composables/ui/use-error-toast';

const props = defineProps<{ accountId: string }>();
const emit = defineEmits<{ close: []; open: [id: string]; deleted: [id: string] }>();
const criticalFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const expectedFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatCritical = (value: number) => Number.isFinite(value) ? criticalFormat.format(value) : '—';
const formatExpected = (value: number) => Number.isFinite(value) ? expectedFormat.format(value) : '—';
const rows = shallowRef<SavedDamageSummary[]>();
const removing = shallowRef<SavedDamageSummary>();
const error = ref('');
useErrorToast(error, { onDismiss: () => { error.value = ''; } });
let loadRequest = 0;

watch(() => props.accountId, async accountId => {
  const token = ++loadRequest;
  rows.value = undefined;
  error.value = '';
  try {
    const loaded = await listSavedDamage(accountId);
    if (token === loadRequest) rows.value = loaded;
  } catch {
    if (token === loadRequest) error.value = '无法读取本机伤害列表。';
  }
}, { immediate: true });
async function remove() {
  const row = removing.value;
  if (!row) return;
  removing.value = undefined;
  try {
    await deleteSavedDamage(row.id);
    rows.value = rows.value?.filter(entry => entry.id !== row.id);
    emit('deleted', row.id);
  } catch { error.value = '删除失败，请重试。'; }
}
</script>

<template>
  <WorkbenchDialog title="伤害列表" center-title @close="emit('close')">
    <p v-if="!rows" role="status">正在读取…</p>
    <p v-else-if="!rows.length">还没有保存的伤害</p>
    <ul v-if="rows?.length" class="damage-list">
      <li v-for="row in rows" :key="row.id">
        <button type="button" class="damage-entry" data-card-action="detail" @click="emit('open', row.id)">
          <strong>{{ row.name }}</strong>
          <template v-if="row.criticalValue != null || row.expectedValue != null">
            <span v-if="row.criticalValue != null">暴击 {{ formatCritical(row.criticalValue) }}</span>
            <span v-if="row.expectedValue != null">期望 {{ formatExpected(row.expectedValue) }}</span>
          </template>
          <span v-else-if="row.value != null">伤害 {{ damageNumber(row.value) }}</span>
          <small>{{ [row.team, !row.accountId ? '旧记录（未区分账号）' : '', new Date(row.savedAt).toLocaleString('zh-CN')].filter(Boolean).join(' / ') }}</small>
        </button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="pyro" :aria-label="'删除 ' + row.name" @click="removing = row">删除</button>
      </li>
    </ul>
    <ConfirmationDialog v-if="removing" title="删除已保存的伤害？" confirm-label="删除" @cancel="removing = undefined" @confirm="remove">
      <p>{{ removing.name }}</p>
    </ConfirmationDialog>
  </WorkbenchDialog>
</template>

<style scoped>
.damage-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.damage-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.damage-entry {
  flex: 1;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  padding: 12px;
  text-align: left;
}
.damage-entry strong { flex:1 1 auto; overflow-wrap:anywhere; }
.damage-entry small {
  width: 100%;
  color: var(--muted);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}
.damage-entry span { font-variant-numeric:tabular-nums; }
</style>
