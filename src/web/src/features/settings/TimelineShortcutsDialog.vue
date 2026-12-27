<script setup lang="ts">
import WorkbenchDialog from '../../shared/ui/WorkbenchDialog.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import TimelineShortcutEditor from '../../entities/project/ui/TimelineShortcutEditor.vue';

const props = withDefaults(defineProps<{
  showSettingsLink?: boolean;
}>(), {
  showSettingsLink: true,
});

const emit = defineEmits<{
  close: [];
  'open-settings': [];
}>();
</script>

<template>
  <WorkbenchDialog title="快捷键调试与设置" sticky-footer @close="emit('close')">
    <TimelineShortcutEditor />
    <template #footer>
      <div class="tl-shortcuts-footer">
        <UiButton
          v-if="props.showSettingsLink"
          variant="soft"
          tone="info"
          size="md"
          @click="emit('open-settings')"
        >前往设置页</UiButton>
        <UiButton
          variant="solid"
          tone="primary"
          size="md"
          @click="emit('close')"
        >完成</UiButton>
      </div>
    </template>
  </WorkbenchDialog>
</template>
