<script setup lang="ts">
import { ref } from 'vue';
import TeamLibraryPanel from '../../entities/project/teams/TeamLibraryPanel.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import { useLibraryScroll } from '../../entities/account/library/use-library-scroll';

const emit = defineEmits<{ inspect: [characterId: string, presetId: string] }>();
const panel = ref<InstanceType<typeof TeamLibraryPanel>>();
useLibraryScroll(() => 'teams', true);

function requestLeave(action: () => void) {
  if (panel.value) panel.value.requestLeave(action);
  else action();
}

defineExpose({ requestLeave });
</script>

<template>
  <WorkspacePageLayout variant="library" class="team-library" label="队伍">
    <TeamLibraryPanel ref="panel" @inspect="(characterId, presetId) => emit('inspect', characterId, presetId)" />
  </WorkspacePageLayout>
</template>
