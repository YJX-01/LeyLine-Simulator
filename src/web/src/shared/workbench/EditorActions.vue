<script setup lang="ts">
/**
 * Standard save, save-as, restore, and stage action row for editors.
 *
 * `canSave`, `canSaveAs`, and `canStage` fall back to `dirty` when omitted so callers
 * can gate actions on validation separately; `restore` follows `dirty` directly, and
 * `busy` disables every button while an operation is in flight.
 */
import UiButton from '../ui/UiButton.vue';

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
