<script setup lang="ts">
import { computed, ref } from 'vue';
import ChoiceGroup from '../../ui/ChoiceGroup.vue';
import ImportActions from '../../ui/ImportActions.vue';
import StatusBadge from '../../ui/StatusBadge.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import type {
  AccountImportConflictMode,
  AccountImportPreview,
} from '../../../domain/account/account-bundle';

const props = defineProps<{
  preview: AccountImportPreview;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [options: { conflictMode: AccountImportConflictMode; replaceAll: boolean }];
}>();

const importScopeMode = ref<'merge' | 'replace-all'>('merge');
const importConflictMode = ref<AccountImportConflictMode>('overwrite');

const hasImportConflicts = computed(() => !!props.preview.entries.some(entry => entry.conflictWith));
const canReplaceAllOnImport = computed(() =>
  props.preview.sourceKind === 'account-bundle' && props.preview.scope === 'all');

const importConfirmLabel = computed(() => {
  if (canReplaceAllOnImport.value && importScopeMode.value === 'replace-all') {
    return `确认替换为 ${props.preview.entries.length} 个账号`;
  }
  if (props.preview.entries.length === 1) {
    const [single] = props.preview.entries;
    if (single.conflictWith) {
      return importConflictMode.value === 'overwrite'
        ? `确认覆盖「${single.record.meta.name}」`
        : `确认另存副本「${single.record.meta.name}」`;
    }
    return `确认导入「${single.record.meta.name}」`;
  }
  return `确认导入 ${props.preview.entries.length} 个账号`;
});

function handleConfirm() {
  emit('confirm', {
    conflictMode: importConflictMode.value,
    replaceAll: canReplaceAllOnImport.value && importScopeMode.value === 'replace-all',
  });
}
</script>

<template>
  <WorkbenchDialog title="导入账号" sticky-footer @close="emit('close')">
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
        确认后将清空当前全部本地账号并替换为备份中的 {{ preview.entries.length }} 个账号。
      </p>
      <ul class="import-account-list">
        <li v-for="entry in preview.entries" :key="entry.record.meta.id" class="import-account-item">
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
      <ImportActions tone="anemo" :label="importConfirmLabel" :ready="true" :busy="busy" @cancel="emit('close')" @confirm="handleConfirm" />
    </template>
  </WorkbenchDialog>
</template>

<style scoped>
.meta-chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}
.import-preview-dialog { display:grid; gap:14px; }
.import-strategy-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.import-danger-note { color:var(--element-pyro-deep); font-weight:600; }
.import-account-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.import-account-item {
  display: grid;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-raised);
}
.import-account-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.import-account-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  color: var(--muted);
  font-size: var(--font-body);
}
</style>
