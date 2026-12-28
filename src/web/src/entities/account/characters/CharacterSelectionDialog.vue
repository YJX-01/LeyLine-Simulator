<script setup lang="ts">
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import WorkspacePageLayout from '../../../shared/workbench/WorkspacePageLayout.vue';
import CharacterLibraryPanel from './CharacterLibraryPanel.vue';
import type { TeamMember } from '../model/team-members';

withDefaults(defineProps<{
  selectedId?: string;
  title?: string;
  members?: readonly TeamMember[];
  showcaseOnly?: boolean;
}>(), { title: '选择角色' });
const emit = defineEmits<{ select: [id: string]; close: [] }>();
</script>

<template>
  <OverlayDialog :title="title" center-title @close="emit('close')">
    <template v-if="$slots['header-leading']" #header-leading>
      <slot name="header-leading" />
    </template>
    <slot />
    <slot name="browser">
      <WorkspacePageLayout variant="library" bare class="account-library pick-mode" label="角色">
        <CharacterLibraryPanel
          :pick="true"
          :pick-members="members"
          :pick-showcase="showcaseOnly"
          :selected-id="selectedId"
          @select="emit('select', $event)"
        />
      </WorkspacePageLayout>
    </slot>
  </OverlayDialog>
</template>
