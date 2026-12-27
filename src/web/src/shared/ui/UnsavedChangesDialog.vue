<script setup lang="ts">
import WorkbenchDialog from './WorkbenchDialog.vue';
import UiButton from './UiButton.vue';

defineProps<{ busy?: boolean }>();
const emit = defineEmits<{
  save: [];
  continue: [];
  discard: [];
}>();
</script>

<template>
  <WorkbenchDialog compact title="有未保存的修改" @close="!busy && emit('continue')">
    <p class="ui-unsaved-message">保存后退出，还是放弃修改？</p>
    <template #footer>
      <div class="unsaved-actions">
        <UiButton tone="primary" :disabled="busy" @click="emit('save')">保存</UiButton>
        <UiButton tone="primary" variant="soft" :disabled="busy" @click="emit('continue')">继续编辑</UiButton>
        <UiButton tone="danger" :disabled="busy" @click="emit('discard')">放弃修改</UiButton>
      </div>
    </template>
  </WorkbenchDialog>
</template>
