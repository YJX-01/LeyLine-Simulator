<script setup lang="ts">
import WorkbenchDialog from './WorkbenchDialog.vue';

defineProps<{ busy?: boolean }>();
const emit = defineEmits<{ save: []; continue: []; discard: [] }>();
</script>

<template>
  <WorkbenchDialog compact title="有未保存的修改" @close="!busy && emit('continue')">
    <p class="ui-unsaved-message">保存后退出，还是放弃修改？</p>
    <template #footer>
      <div class="unsaved-actions">
        <button class="ui-action" data-accent="anemo" :disabled="busy" @click="emit('save')">保存</button>
        <button class="ui-action soft" data-accent="anemo" :disabled="busy" @click="emit('continue')">继续编辑</button>
        <button class="ui-action" data-accent="pyro" :disabled="busy" @click="emit('discard')">放弃修改</button>
      </div>
    </template>
  </WorkbenchDialog>
</template>
