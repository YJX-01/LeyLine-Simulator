<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import type { Project, StatKey } from '@leyline/schema';
import type { LocalAccount } from '../../account/model/account';
import type { SavedTeam } from '../../account/stores/saved-teams';
import type {
  CalculatorCatalogSession,
  CalculatorCharacterSource,
  CalculatorEditorSession,
  CalculatorPicker,
} from './use-calculator-sources';
import CharacterCatalogBrowser from '../../account/library/CharacterCatalogBrowser.vue';
import WorkspacePageLayout from '../../../shared/workbench/WorkspacePageLayout.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiButton from '../../../shared/ui/UiButton.vue';

const TeamLibraryPanel = defineAsyncComponent(() => import('../teams/TeamLibraryPanel.vue'));
const CharacterSelectionDialog = defineAsyncComponent(
  () => import('../../account/characters/CharacterSelectionDialog.vue'),
);
const CharacterDetailDialog = defineAsyncComponent(
  () => import('../../account/characters/CharacterDetailDialog.vue'),
);

const props = defineProps<{
  picker?: CalculatorPicker;
  hasLocalCharacters: boolean;
  selectedTeam?: { id: string; name: string };
  teamProject?: Project;
  actorId?: string;
  characterName?: string;
  queryCharacterId?: string;
  source: string;
  characterSource: CalculatorCharacterSource;
  sourceChoices: { value: string; label: string }[];
  editor?: CalculatorEditorSession;
  catalogSession?: CalculatorCatalogSession;
  effectiveStats: (name: string) => readonly StatKey[];
  saveSnapshotDraft: (draft: LocalAccount, stats: readonly StatKey[]) => Promise<void>;
  saveCatalogSnapshotDraft: (draft: LocalAccount, stats: readonly StatKey[]) => Promise<void>;
}>();

const emit = defineEmits<{
  'close-picker': [];
  'choose-team': [team?: SavedTeam];
  'inspect-team-member': [characterId: string, presetId?: string];
  'choose-character': [id: string];
  'update:characterSource': [source: CalculatorCharacterSource];
  'choose-catalog-character': [entry: { id: string; name: string }];
  'close-catalog-session': [];
  'use-saved-catalog-configuration': [characterId: string, presetId: string];
  'use-saved-configuration': [characterId: string, presetId: string];
  'close-editor': [];
}>();

const editorDialog = ref<InstanceType<typeof CharacterDetailDialog>>();
const catalogEditor = ref<InstanceType<typeof CharacterDetailDialog>>();

const characterSelectedId = computed(() => {
  if (props.teamProject) return props.actorId;
  const prefix = `${props.characterSource}:`;
  return props.source.startsWith(prefix) ? props.source.slice(prefix.length) : undefined;
});

const detachedEditor = computed(() => {
  const editor = props.editor;
  if (!editor?.snapshot) return undefined;
  return {
    account: editor.snapshot,
    effectiveStats: props.effectiveStats(props.characterName ?? ''),
    linked: editor.linked,
    apply: props.saveSnapshotDraft,
  };
});

const detachedCatalog = computed(() => {
  const session = props.catalogSession;
  if (!session) return undefined;
  return {
    account: session.snapshot,
    effectiveStats: props.effectiveStats(session.character.name),
    linked: session.linked,
    apply: props.saveCatalogSnapshotDraft,
  };
});

function requestLeave(proceed: () => void) {
  if (catalogEditor.value) {
    catalogEditor.value.requestLeave(() => {
      emit('close-catalog-session');
      proceed();
    });
  } else if (editorDialog.value) {
    editorDialog.value.requestLeave(() => {
      emit('close-editor');
      proceed();
    });
  } else {
    proceed();
  }
}

defineExpose({ requestLeave });
</script>

<template>
  <OverlayDialog v-if="picker === 'team'" title="选择队伍" center-title @close="emit('close-picker')">
    <template v-if="selectedTeam" #header-leading>
      <UiButton tone="primary" variant="soft" size="md" @click="emit('choose-team')">清除队伍</UiButton>
    </template>
    <WorkspacePageLayout variant="library" bare class="team-library" label="队伍">
      <TeamLibraryPanel
        pick
        :selected-id="selectedTeam?.id"
        @select="emit('choose-team', $event)"
        @inspect="(characterId, presetId) => emit('inspect-team-member', characterId, presetId)"
      />
    </WorkspacePageLayout>
  </OverlayDialog>

  <CharacterSelectionDialog
    v-if="picker === 'character'"
    :members="teamProject?.candidate.actors"
    :showcase-only="!teamProject && characterSource === 'showcase'"
    :selected-id="characterSelectedId"
    @close="emit('close-picker')"
    @select="emit('choose-character', $event)"
  >
    <template v-if="!teamProject && hasLocalCharacters" #header-leading>
      <ChoiceGroup
        joined
        small
        label="角色资料来源"
        :tone="characterSource === 'showcase' ? 'special' : 'info'"
        :model-value="characterSource"
        :options="sourceChoices"
        @update:model-value="emit('update:characterSource', $event as CalculatorCharacterSource)"
      />
    </template>
    <template v-if="!teamProject && characterSource === 'catalog'" #browser>
      <CharacterCatalogBrowser
        :selected-id="queryCharacterId"
        @select="emit('choose-catalog-character', $event)"
      />
      <CharacterDetailDialog
        v-if="catalogSession"
        ref="catalogEditor"
        :key="catalogSession.characterId"
        :character-id="catalogSession.characterId"
        :catalog-character="catalogSession.character"
        :detached="detachedCatalog"
        @back="emit('close-catalog-session')"
        @configuration-saved="(characterId, presetId) => emit('use-saved-catalog-configuration', characterId, presetId)"
        @close="emit('close-catalog-session')"
      />
    </template>
  </CharacterSelectionDialog>

  <CharacterDetailDialog
    v-if="editor"
    ref="editorDialog"
    :character-id="editor.characterId"
    :preset-id="editor.presetId"
    :complete="editor.complete"
    :detached="detachedEditor"
    @configuration-saved="(characterId, presetId) => emit('use-saved-configuration', characterId, presetId)"
    @close="emit('close-editor')"
  />
</template>
