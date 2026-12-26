<script setup lang="ts">
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import TimelineShortcutEditor from '../../../entities/project/ui/TimelineShortcutEditor.vue';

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
      <div class="tl-shortcuts-footer shortcuts-footer">
        <button
          v-if="props.showSettingsLink"
          type="button"
          class="ui-action soft"
          data-size="md"
          data-accent="hydro"
          @click="emit('open-settings')"
        >
          前往设置页
        </button>
        <button
          type="button"
          class="ui-action"
          data-size="md"
          data-accent="anemo"
          @click="emit('close')"
        >
          完成
        </button>
      </div>
    </template>
  </WorkbenchDialog>
</template>
