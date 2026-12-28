<script setup lang="ts">
import type {
  CalculatorFactField,
  CalculatorFactSetting,
  SingleContributorReaction,
} from '@leyline/engine';
import { defineAsyncComponent, ref } from 'vue';
import type {
  AttributePanel,
  CharacterMetadata,
  CombatConditions,
  DamageCalculatorDocument,
  DamageRequest,
  DamageResult,
  Project,
  ProjectReaction,
  StatKey,
} from '@leyline/schema';
import type { LocalAccount } from '../../entities/account/model/account';
import {
  defaultTransformativeElement,
  type CalculatorBuff,
  type CalculatorHitChoice,
} from '../../entities/combat';
import type { SavedTeam } from '../../entities/account/stores/saved-teams';
import type {
  CalculatorCatalogSession,
  CalculatorCharacterSource,
  CalculatorEditorSession,
  CalculatorPicker,
} from '../../entities/project/ui/use-calculator-sources';
import CalculatorBuffPicker from '../../entities/combat/ui/CalculatorBuffPicker.vue';
import CalculatorDamagePicker from '../../entities/combat/ui/CalculatorDamagePicker.vue';
import CharacterCatalogBrowser from '../../entities/account/library/CharacterCatalogBrowser.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import UnsavedChangesDialog from '../../shared/overlays/UnsavedChangesDialog.vue';
import OverlayDialog from '../../shared/overlays/OverlayDialog.vue';
import UiButton from '../../shared/ui/UiButton.vue';

const SavedDamageList = defineAsyncComponent(() => import('../../entities/project/ui/SavedDamageList.vue'));
const TeamLibraryPanel = defineAsyncComponent(() => import('../../entities/project/teams/TeamLibraryPanel.vue'));
const CharacterSelectionDialog = defineAsyncComponent(() => import('../../entities/account/characters/CharacterSelectionDialog.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('../../entities/account/characters/CharacterDetailDialog.vue'));

defineProps<{
  picker?: CalculatorPicker;
  accountId: string;
  hasLocalCharacters: boolean;
  document?: DamageCalculatorDocument;
  selectedTeam?: { id: string; name: string };
  teamProject?: Project;
  actorId?: string;
  hitOwnerId?: string;
  characterName?: string;
  queryCharacterId?: string;
  source: string;
  characterSource: CalculatorCharacterSource;
  sourceChoices: { value: string; label: string }[];
  hitChoices: CalculatorHitChoice[];
  damageGroupSettings?: NonNullable<CharacterMetadata['calculator']>['groups'];
  selectedChoice?: CalculatorHitChoice;
  standalone?: ProjectReaction;
  buffs: CalculatorBuff[];
  damage: DamageRequest;
  actorNames: ReadonlyMap<string, string>;
  intervals: CombatConditions;
  factFields: (CalculatorFactField & { label: string })[];
  hitFacts: CalculatorFactSetting[];
  mainPageFactKeys: Set<string>;
  realResult?: DamageResult;
  actorPanels?: ReadonlyMap<string, AttributePanel>;
  editor?: CalculatorEditorSession;
  catalogSession?: CalculatorCatalogSession;
  discardOpen: boolean;
  effectiveStats: (name: string) => readonly StatKey[];
  saveSnapshotDraft: (draft: LocalAccount, stats: readonly StatKey[]) => Promise<void>;
  saveCatalogSnapshotDraft: (draft: LocalAccount, stats: readonly StatKey[]) => Promise<void>;
}>();

const emit = defineEmits<{
  'close-picker': [];
  'reopen-damage': [id: string];
  'deleted-damage': [id: string];
  'choose-team': [team?: SavedTeam];
  'inspect-team-member': [characterId: string, presetId?: string];
  'choose-character': [id: string];
  'update:characterSource': [source: CalculatorCharacterSource];
  'choose-catalog-character': [entry: { id: string; name: string }];
  'close-catalog-session': [];
  'use-saved-catalog-configuration': [characterId: string, presetId: string];
  'select-damage': [choice: CalculatorHitChoice];
  'select-reaction': [family: SingleContributorReaction];
  'apply-buffs': [changes: Map<string, boolean>, draft: DamageRequest];
  'switch-actor': [id: string];
  'use-saved-configuration': [characterId: string, presetId: string];
  'close-editor': [];
  'cancel-discard': [];
  'discard-changes': [];
  'save-and-leave': [];
}>();

const editorDialog = ref<InstanceType<typeof CharacterDetailDialog>>();
const catalogEditor = ref<InstanceType<typeof CharacterDetailDialog>>();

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
  <SavedDamageList v-if="picker === 'list'" :account-id="accountId" @close="emit('close-picker')" @open="emit('reopen-damage', $event)" @deleted="emit('deleted-damage', $event)" />
  <OverlayDialog v-if="picker === 'team'" title="选择队伍" center-title @close="emit('close-picker')">
    <template v-if="selectedTeam" #header-leading><UiButton tone="primary" variant="soft" size="md" @click="emit('choose-team')">清除队伍</UiButton></template>
    <WorkspacePageLayout variant="library" bare class="team-library" label="队伍">
      <TeamLibraryPanel pick :selected-id="selectedTeam?.id" @select="emit('choose-team', $event)" @inspect="(characterId, presetId) => emit('inspect-team-member', characterId, presetId)" />
    </WorkspacePageLayout>
  </OverlayDialog>
  <CharacterSelectionDialog v-if="picker === 'character'" :members="teamProject?.candidate.actors" :showcase-only="!teamProject && characterSource === 'showcase'"
    :selected-id="teamProject ? actorId : source.startsWith(characterSource + ':') ? source.slice(characterSource.length + 1) : undefined" @close="emit('close-picker')" @select="emit('choose-character', $event)">
    <template v-if="!teamProject && hasLocalCharacters" #header-leading>
      <ChoiceGroup joined small label="角色资料来源" :tone="characterSource === 'showcase' ? 'special' : 'info'" :model-value="characterSource" :options="sourceChoices"
        @update:model-value="emit('update:characterSource', $event as CalculatorCharacterSource)" />
    </template>
    <template v-if="!teamProject && characterSource === 'catalog'" #browser>
      <CharacterCatalogBrowser :selected-id="queryCharacterId" @select="emit('choose-catalog-character', $event)" />
      <CharacterDetailDialog v-if="catalogSession" ref="catalogEditor" :key="catalogSession.characterId"
        :character-id="catalogSession.characterId" :catalog-character="catalogSession.character"
        :detached="{ account: catalogSession.snapshot, effectiveStats: effectiveStats(catalogSession.character.name), linked: catalogSession.linked, apply: saveCatalogSnapshotDraft }"
        @back="emit('close-catalog-session')" @configuration-saved="(characterId, presetId) => emit('use-saved-catalog-configuration', characterId, presetId)" @close="emit('close-catalog-session')" />
    </template>
  </CharacterSelectionDialog>
  <CalculatorDamagePicker v-if="picker === 'damage'" :choices="hitChoices" :group-settings="damageGroupSettings" :selected="selectedChoice"
    :swirl-element="standalone?.family === 'swirl' ? standalone.element : defaultTransformativeElement(document?.project.candidate.actors ?? [], 'swirl')" :selected-reaction="standalone?.family" :reaction-rules="document?.project.reactionRules"
    @close="emit('close-picker')" @select="emit('select-damage', $event)" @reaction="emit('select-reaction', $event)" />
  <CalculatorBuffPicker v-if="picker === 'buff' && hitOwnerId" :choices="buffs" :damage="damage" :actor-id="hitOwnerId" :actor-names="actorNames" :intervals="intervals"
    :fields="factFields" :hit-facts="hitFacts" :main-page-fact-keys="mainPageFactKeys" :real-result="realResult" :actor-panels="actorPanels" @close="emit('close-picker')" @apply="(changes, draft) => emit('apply-buffs', changes, draft)" />
  <CharacterSelectionDialog v-if="picker === 'candidate' && document" title="试配队员" :members="document.project.candidate.actors" :selected-id="document.actorId" @close="emit('close-picker')" @select="emit('switch-actor', $event)" />
  <CharacterDetailDialog v-if="editor" ref="editorDialog" :character-id="editor.characterId" :preset-id="editor.presetId" :complete="editor.complete"
    :detached="editor.snapshot && { account: editor.snapshot, effectiveStats: effectiveStats(characterName ?? ''), linked: editor.linked, apply: saveSnapshotDraft }"
    @configuration-saved="(characterId, presetId) => emit('use-saved-configuration', characterId, presetId)" @close="emit('close-editor')" />
  <UnsavedChangesDialog v-if="discardOpen" @continue="emit('cancel-discard')" @discard="emit('discard-changes')" @save="emit('save-and-leave')" />
</template>
