<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import type { AccountSummaryCounts, ClearAccountScope } from '../../../domain/account/account-bundle';

defineProps<{
  accountName: string;
  summary: AccountSummaryCounts;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [scope: ClearAccountScope];
}>();

const clearScope = reactive<ClearAccountScope>({
  artifacts: true,
  characters: true,
  showcase: true,
  combinations: true,
  teams: true,
});

const canConfirmClear = computed(() =>
  clearScope.artifacts || clearScope.characters || clearScope.showcase || clearScope.combinations || clearScope.teams);

watch(() => clearScope.characters, checked => {
  if (checked) clearScope.showcase = true;
});

function handleConfirm() {
  if (!canConfirmClear.value) return;
  emit('confirm', { ...clearScope });
}
</script>

<template>
  <WorkbenchDialog compact :title="`清空「${accountName}」`" @close="emit('close')">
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
        <button type="button" class="ui-action soft" data-accent="pyro" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="ui-action" data-accent="pyro" :disabled="busy || !canConfirmClear" @click="handleConfirm">确认清空</button>
      </div>
    </div>
  </WorkbenchDialog>
</template>

<style scoped>
.clear-scope-dialog { display:grid; gap:14px; }
.clear-scope-note { color:var(--element-pyro-deep); font-weight:600; }
.clear-scope-list { display:grid; gap:10px; }
.clear-scope-item {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--font-control);
  font-weight: 600;
  cursor: pointer;
}
.clear-scope-item.disabled { opacity:.6; cursor:default; }
</style>
