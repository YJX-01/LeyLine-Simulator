<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import '../../shared/styles/domain-account.css';
import WorkspacePageLayout from '../../shared/ui/WorkspacePageLayout.vue';
import ManualCharacterImport from '../../entities/account/characters/ManualCharacterImport.vue';
import CharacterSelectionDialog from '../../entities/account/characters/CharacterSelectionDialog.vue';
import CharacterConfigurationList from '../../entities/account/characters/CharacterConfigurationList.vue';
import ArtifactCombinationLibrary from '../../entities/account/artifacts/ArtifactCombinationLibrary.vue';
import { useLibraryScroll } from '../../entities/account/library/use-library-scroll';
import { useAccountStore } from '../../entities/account/stores/account';
import { useLibraryPreferencesStore } from '../../entities/account/stores/library-preferences';

const props = defineProps<{ mode: 'characters' | 'artifacts' }>();
const emit = defineEmits<{ edit: [characterId: string, presetId: string] }>();

const combinations = ref<InstanceType<typeof ArtifactCombinationLibrary>>();
const manual = ref<InstanceType<typeof ManualCharacterImport>>();
const account = useAccountStore();
const views = useLibraryPreferencesStore();
const configurations = computed(() => views.forAccount(account.account.id).configurations);
const rolePickerOpen = ref(false);
const creatingConfiguration = ref(false);

watch([() => account.account.id, () => props.mode], () => {
  rolePickerOpen.value = false;
  creatingConfiguration.value = false;
});

function requestLeave(action: () => void) {
  const editor = manual.value ?? combinations.value;
  if (editor) editor.requestLeave(action);
  else action();
}

function selectRole(id: string) {
  configurations.value.roleId = id;
  configurations.value.page = 1;
  rolePickerOpen.value = false;
}

useLibraryScroll(() => (props.mode === 'characters' ? 'configurations' : 'combinations'));
defineExpose({ requestLeave });
</script>

<template>
  <WorkspacePageLayout variant="library" class="account-configurations" :label="mode === 'characters' ? '角色配置' : '圣遗物组合'">
    <CharacterConfigurationList
      v-if="mode === 'characters'"
      @pick-role="rolePickerOpen = true"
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
    <CharacterSelectionDialog
      v-if="rolePickerOpen"
      allow-all
      :selected-id="configurations.roleId"
      @close="rolePickerOpen = false"
      @select="selectRole"
    />
  </WorkspacePageLayout>
</template>
