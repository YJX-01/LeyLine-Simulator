<script setup lang="ts">
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import WorkspacePageLayout from '../../../shared/ui/WorkspacePageLayout.vue';
import CharacterLibraryPanel from './CharacterLibraryPanel.vue';
import type { TeamMember } from '../model/team-members';

withDefaults(defineProps<{
  selectedId?: string;
  title?: string;
  allowAll?: boolean;
  members?: readonly TeamMember[];
  showcaseOnly?: boolean;
}>(), { title: '选择角色' });
const emit = defineEmits<{ select: [id: string]; close: [] }>();
</script>

<template>
  <WorkbenchDialog :title="title" center-title @close="emit('close')">
    <template v-if="allowAll || $slots['header-leading']" #header-leading>
      <button v-if="allowAll" type="button" class="ui-action soft" data-size="md" @click="emit('select', '')">全部角色</button>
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
  </WorkbenchDialog>
</template>
