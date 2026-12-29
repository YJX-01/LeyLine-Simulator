<script setup lang="ts">
import { computed, ref } from 'vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import ImportActions from '../../../shared/workbench/ImportActions.vue';
import UiStatusBadge from '../../../shared/ui/UiStatusBadge.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiCard from '../../../shared/ui/UiCard.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import type {
  AccountImportConflictMode,
  AccountImportPreview,
} from '../../../entities/account/model/account-bundle';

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
  <OverlayDialog title="导入账号" sticky-footer @close="emit('close')">
    <div class="account-import-preview-dialog ui-stack" data-gap="xl">
      <div v-if="canReplaceAllOnImport" class="ui-cluster">
        <ChoiceGroup
          v-model="importScopeMode"
          label="导入方式"
          :options="[{ value: 'merge', label: '合并到本地' }, { value: 'replace-all', label: '替换全部本地账号' }]"
        />
      </div>
      <div v-if="hasImportConflicts && !(canReplaceAllOnImport && importScopeMode === 'replace-all')" class="ui-cluster">
        <ChoiceGroup
          v-model="importConflictMode"
          label="同标识账号处理"
          :options="[{ value: 'overwrite', label: '覆盖现有账号' }, { value: 'copy', label: '另存为副本' }]"
        />
      </div>
      <p v-if="canReplaceAllOnImport && importScopeMode === 'replace-all'" class="import-danger-note">
        确认后将清空当前全部本地账号并替换为备份中的 {{ preview.entries.length }} 个账号。
      </p>
      <ul class="ui-plain-list ui-stack">
        <UiCard v-for="entry in preview.entries" :key="entry.record.meta.id" as="li" surface="raised" padding="md">
          <div class="ui-cluster">
            <strong>{{ entry.record.meta.name }}</strong>
            <UiBadge v-if="entry.record.meta.uid" tone="neutral">UID {{ entry.record.meta.uid }}</UiBadge>
            <UiStatusBadge v-if="entry.conflictWith" label="已有同标识账号" state="pending" :description="`与现有账号「${entry.conflictWith.name}」标识相同`" accessible-name="标识冲突" />
          </div>
          <div class="ui-cluster import-account-counts">
            <span>{{ entry.summary.characters }} 位角色</span>
            <span>{{ entry.summary.configurations }} 套配置</span>
            <span>{{ entry.summary.artifacts }} 件圣遗物</span>
            <span>{{ entry.summary.combinations }} 个组合</span>
            <span>{{ entry.summary.teams }} 支队伍</span>
            <span v-if="entry.summary.timelines">{{ entry.summary.timelines }} 条时间轴</span>
            <span v-if="entry.summary.snippets">{{ entry.summary.snippets }} 个轴片段</span>
            <span v-if="entry.summary.damages">{{ entry.summary.damages }} 条伤害记录</span>
          </div>
        </UiCard>
      </ul>
    </div>
    <template #footer>
      <ImportActions tone="primary" :label="importConfirmLabel" :ready="true" :busy="busy" @cancel="emit('close')" @confirm="handleConfirm" />
    </template>
  </OverlayDialog>
</template>
