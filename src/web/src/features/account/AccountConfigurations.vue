<script setup lang="ts">
import { ref, watch } from 'vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import ManualCharacterImport from '../../entities/account/characters/ManualCharacterImport.vue';
import CharacterConfigurationList from '../../entities/account/characters/CharacterConfigurationList.vue';
import ArtifactCombinationLibrary from '../../entities/account/artifacts/ArtifactCombinationLibrary.vue';
import { useLibraryScroll } from '../../entities/account/library/use-library-scroll';
import { useAccountStore } from '../../entities/account/stores/account';

const props = defineProps<{ mode: 'characters' | 'artifacts' }>();
const emit = defineEmits<{ edit: [characterId: string, presetId: string] }>();

const combinations = ref<InstanceType<typeof ArtifactCombinationLibrary>>();
const manual = ref<InstanceType<typeof ManualCharacterImport>>();
const account = useAccountStore();
const creatingConfiguration = ref(false);

watch([() => account.account.id, () => props.mode], () => {
  creatingConfiguration.value = false;
});

function requestLeave(action: () => void) {
  const editor = manual.value ?? combinations.value;
  if (editor) editor.requestLeave(action);
  else action();
}

useLibraryScroll(() => (props.mode === 'characters' ? 'configurations' : 'combinations'));
defineExpose({ requestLeave });
</script>

<template>
  <WorkspacePageLayout variant="library" class="account-configurations" :label="mode === 'characters' ? '角色配置' : '圣遗物组合'">
    <CharacterConfigurationList
      v-if="mode === 'characters'"
      @create="creatingConfiguration = true"
      @select="(characterId, presetId) => emit('edit', characterId, presetId)"
    />
    <ArtifactCombinationLibrary v-else ref="combinations" />
    <ManualCharacterImport
      v-if="creatingConfiguration"
      ref="manual"
      @saved="id => emit('edit', id, '')"
      @close="creatingConfiguration = false"
    />
  </WorkspacePageLayout>
</template>
