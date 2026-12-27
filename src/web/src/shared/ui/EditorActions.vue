<script setup lang="ts">
import UiButton from './UiButton.vue';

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

const emit = defineEmits<{
  save: [];
  saveAs: [];
  restore: [];
  stage: [];
}>();
</script>

<template>
  <div class="editor-actions">
    <UiButton tone="primary" size="md" :disabled="!(canSave ?? dirty) || busy" @click="emit('save')">{{ saveLabel }}</UiButton>
    <UiButton v-if="allowSaveAs" tone="primary" variant="soft" size="md" :disabled="!(canSaveAs ?? dirty) || busy" @click="emit('saveAs')">{{ saveAsLabel }}</UiButton>
    <UiButton tone="danger" variant="soft" size="md" :disabled="!dirty || busy" @click="emit('restore')">还原</UiButton>
    <UiButton v-if="allowStage" tone="info" size="md" :disabled="!(canStage ?? dirty) || busy" @click="emit('stage')">{{ stageLabel }}</UiButton>
  </div>
</template>
