<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import UiCancelButton from '../../../shared/ui/UiCancelButton.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import type { AccountSummaryCounts, ClearAccountScope } from '../../../entities/account/model/account-bundle';

defineProps<{
  accountName: string;
  summary: AccountSummaryCounts;
  timelineCount?: number;
  damageCount?: number;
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
  timelines: true,
  damages: true,
});

const canConfirmClear = computed(() =>
  clearScope.artifacts
  || clearScope.characters
  || clearScope.showcase
  || clearScope.combinations
  || clearScope.teams
  || Boolean(clearScope.timelines)
  || Boolean(clearScope.damages));

watch(() => clearScope.characters, checked => {
  if (checked) clearScope.showcase = true;
});

function handleConfirm() {
  if (!canConfirmClear.value) return;
  emit('confirm', { ...clearScope });
}
</script>

<template>
  <OverlayDialog compact :title="`清空「${accountName}」`" @close="emit('close')">
    <div class="clear-scope-dialog ui-stack" data-gap="xl">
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
        <label class="clear-scope-item">
          <input v-model="clearScope.timelines" type="checkbox">
          <span>时间轴（{{ timelineCount ?? 0 }} 条及当前暂存）</span>
        </label>
        <label class="clear-scope-item">
          <input v-model="clearScope.damages" type="checkbox">
          <span>伤害记录（{{ damageCount ?? 0 }} 条及当前暂存）</span>
        </label>
      </div>
      <p v-if="clearScope.artifacts && !clearScope.characters" class="clear-scope-note">
        未同时清空角色时，仍在使用的圣遗物会转为未入库快照。
      </p>
      <div class="confirmation-actions">
        <UiCancelButton :disabled="busy" @click="emit('close')" />
        <UiButton tone="danger" :disabled="busy || !canConfirmClear" @click="handleConfirm">确认清空</UiButton>
      </div>
    </div>
  </OverlayDialog>
</template>
