<script setup lang="ts">
/**
 * Save / continue / discard prompt for dirty editors.
 * Ignores dialog close events while `busy` is true so an in-flight save cannot be abandoned.
 */
import OverlayDialog from './OverlayDialog.vue';
import UiButton from '../ui/UiButton.vue';

defineProps<{ busy?: boolean; saveDisabled?: boolean }>();
const emit = defineEmits<{
  save: [];
  continue: [];
  discard: [];
}>();
</script>

<template>
  <OverlayDialog compact title="有未保存的修改" @close="!busy && emit('continue')">
    <p class="ui-unsaved-message">保存后退出，还是放弃修改？</p>
    <template #footer>
      <div class="unsaved-actions">
        <UiButton tone="primary" :disabled="busy || saveDisabled" @click="emit('save')">保存</UiButton>
        <UiButton tone="primary" variant="soft" :disabled="busy" @click="emit('continue')">继续编辑</UiButton>
        <UiButton tone="danger" :disabled="busy" @click="emit('discard')">放弃修改</UiButton>
      </div>
    </template>
  </OverlayDialog>
</template>
