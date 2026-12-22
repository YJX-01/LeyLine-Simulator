<script setup lang="ts">
withDefaults(defineProps<{
  dirty: boolean;
  busy?: boolean;
  allowSaveAs?: boolean;
  allowStage?: boolean;
  canSave?: boolean;
  canSaveAs?: boolean;
  canStage?: boolean;
  saveLabel?: string;
  saveAsLabel?: string;
  stageLabel?: string;
}>(), {
  canSave: undefined,
  canSaveAs: undefined,
  canStage: undefined,
  saveLabel: '保存',
  saveAsLabel: '另存',
  stageLabel: '暂存',
});
const emit = defineEmits<{ save: []; saveAs: []; restore: []; stage: [] }>();
</script>
<template>
  <div class="editor-actions">
    <button class="ui-action" data-accent="anemo" data-size="md" :disabled="!(canSave ?? dirty) || busy" @click="emit('save')">{{ saveLabel }}</button>
    <button v-if="allowSaveAs" class="ui-action soft" data-accent="anemo" data-size="md" :disabled="!(canSaveAs ?? dirty) || busy" @click="emit('saveAs')">{{ saveAsLabel }}</button>
    <button class="ui-action soft" data-accent="pyro" data-size="md" :disabled="!dirty || busy" @click="emit('restore')">还原</button>
    <button v-if="allowStage" class="ui-action" data-accent="hydro" data-size="md" :disabled="!(canStage ?? dirty) || busy" @click="emit('stage')">{{ stageLabel }}</button>
  </div>
</template>
<style scoped>
.editor-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
