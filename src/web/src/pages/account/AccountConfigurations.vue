<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import '../../styles/domain-account.css';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import ManualCharacterImport from '../../components/account/import/ManualCharacterImport.vue';
import CharacterSelectionDialog from '../../components/account/characters/CharacterSelectionDialog.vue';
import CharacterConfigurationList from '../../components/account/characters/CharacterConfigurationList.vue';
import ArtifactCombinationLibrary from '../../components/account/artifacts/ArtifactCombinationLibrary.vue';
import { useLibraryScroll } from '../../composables/ui/use-library-scroll';
import { useAccountStore } from '../../stores/account/account';
import { useLibraryPreferencesStore } from '../../stores/library/library-preferences';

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
