<script setup lang="ts">
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

defineProps<{
  inline: boolean;
  title: string;
}>();

const emit = defineEmits<{
  close: [];
}>();
</script>

<template>
  <div v-if="inline" class="buff-picker-inline-shell">
    <slot />
  </div>
  <WorkbenchDialog v-else :title="title" center-title sticky-footer @close="emit('close')">
    <slot />
    <template #footer>
      <slot name="footer" />
    </template>
  </WorkbenchDialog>
</template>
