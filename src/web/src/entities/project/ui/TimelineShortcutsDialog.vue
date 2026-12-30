<script setup lang="ts">
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import TimelineShortcutEditor from './TimelineShortcutEditor.vue';

const props = withDefaults(defineProps<{
  title?: string;
  showSettingsLink?: boolean;
}>(), {
  title: '时间轴快捷键',
  showSettingsLink: true,
});

const emit = defineEmits<{
  close: [];
  'open-settings': [];
}>();
</script>

<template>
  <OverlayDialog :title="props.title" sticky-footer @close="emit('close')">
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
  </OverlayDialog>
</template>
