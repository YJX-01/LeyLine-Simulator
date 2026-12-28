<script setup lang="ts">
import { ref } from 'vue';
import type { SavedTeam } from '../../../entities/account/stores/saved-teams';
import TeamLibraryPanel from '../../../entities/project/teams/TeamLibraryPanel.vue';
import WorkspacePageLayout from '../../../shared/workbench/WorkspacePageLayout.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const props = defineProps<{
  hasExistingTimeline: boolean;
}>();

const emit = defineEmits<{
  close: [];
  load: [team: SavedTeam];
  'navigate-team': [];
}>();

const pendingTeam = ref<SavedTeam>();

function handleSelect(team: SavedTeam) {
  if (props.hasExistingTimeline) {
    pendingTeam.value = team;
  } else {
    emit('load', team);
    emit('close');
  }
}

function confirmLoad() {
  if (!pendingTeam.value) return;
  emit('load', pendingTeam.value);
  pendingTeam.value = undefined;
  emit('close');
}
</script>

<template>
  <OverlayDialog title="从队伍载入" @close="emit('close')">
    <WorkspacePageLayout variant="library" bare class="team-library" label="队伍">
      <TeamLibraryPanel pick @select="handleSelect" />
    </WorkspacePageLayout>
    <template #footer>
      <div class="ui-cluster" data-justify="end">
        <UiButton variant="soft" size="md" @click="emit('close'); emit('navigate-team')">前往队伍编辑</UiButton>
      </div>
    </template>
  </OverlayDialog>
  <ConfirmationDialog
    v-if="pendingTeam"
    title="替换当前时间轴队伍"
    :danger="false"
    confirm-label="载入并新建独立轴"
    @cancel="pendingTeam = undefined"
    @confirm="confirmLoad"
  >
    <p>载入「{{ pendingTeam.name }}」将以该队伍创建新的独立轴，当前未保存的记录将被替换。</p>
  </ConfirmationDialog>
</template>
