<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import CharacterConfigurationCard from '../../account/characters/CharacterConfigurationCard.vue';
import ConfirmationDialog from '../../../shared/overlays/ConfirmationDialog.vue';
import EditorActions from '../../../shared/workbench/EditorActions.vue';
import FavoriteControl from '../../account/library/FavoriteControl.vue';
import TeamDraftBody, { type TeamSlotMenuOption } from './TeamDraftBody.vue';
import TeamMemberPicker, { type TeamMemberSource } from './TeamMemberPicker.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UnsavedChangesDialog from '../../../shared/overlays/UnsavedChangesDialog.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import { useUnsavedChanges } from '../../../shared/overlays/use-unsaved-changes';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { accountConfigurations, hasLocalConfiguration } from '../../account/model/loadouts';
import { matchingTeamConfiguration, teamSize } from '../../account/model/team-members';
import { createEmptyProject } from '../../combat/project/mutations';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import { useAccountStore } from '../../account/stores/account';
import { useCharacterLoadoutsStore } from '../../account/stores/character-loadouts';
import { useTimelinePreferencesStore } from '../stores/timeline-preferences';
import { useSavedTeamsStore, type SavedTeam } from '../../account/stores/saved-teams';
import { useTeamDraft, type TeamDraft, type TeamDraftSlotEntry } from './use-team-draft';

const props = defineProps<{ team?: SavedTeam }>();
const emit = defineEmits<{ close: []; deleted: []; inspect: [characterId: string, presetId: string] }>();
const original = shallowRef(props.team);
const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const preferences = useTimelinePreferencesStore();
const saved = useSavedTeamsStore();

function teamDraft(team?: SavedTeam): TeamDraft {
  const project = team ? unwrapReactivePlain(team.project) : createEmptyProject(undefined, preferences.timelineTiming);
  const actors = project.candidate.actors;
  const roster = team?.slots
    ? unwrapReactivePlain(team.slots)
    : Array.from({ length: Math.max(teamSize, actors.length) }, (_, index) => (
      actors[index] ? { actorId: actors[index].id } : null
    ));
  return { project, roster };
}

const {
  savedDraft, draft, customName, members, slotEntries, slotCards, name, canSaveAs,
  picker, pickedEntry, pickError, otherOccupiedCharacterIds,
  openPicker, closePicker, clearSlot, selectLocalMember, resetDraft, commitSavedBaseline,
} = useTeamDraft({
  initialDraft: () => teamDraft(props.team),
  initialCustomName: original.value?.name,
});

const dirty = computed(() => draft.value !== savedDraft.value || name.value !== (original.value?.name ?? ''));
const canSave = computed(() => dirty.value && canSaveAs.value);
const { discardOpen, requestLeave, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(dirty);
defineExpose({ requestLeave });

const bodyRef = ref<InstanceType<typeof TeamDraftBody>>();
const pickerRef = ref<InstanceType<typeof TeamMemberPicker>>();
const error = ref('');
useErrorToast(error);
const deleting = ref(false);
const inspecting = shallowRef<TeamDraftSlotEntry>();
const menuOptions: TeamSlotMenuOption[] = [
  { id: 'details', label: '查看详情' },
  { id: 'replace', label: '替换' },
];

function focusSlot(index: number) {
  bodyRef.value?.focusSlot(index);
}

function selectMember(characterId: string, presetId = '', sourceAtSelection?: TeamMemberSource) {
  void selectLocalMember({
    characterId,
    presetId,
    sourceAtSelection,
    currentSource: () => pickerRef.value?.currentSource(),
    onIncompleteCharacter: (id, preset) => emit('inspect', id, preset),
    onFocus: focusSlot,
  });
}

function handleMenuAction(action: string, index: number) {
  if (action === 'replace') {
    openPicker(index);
    return;
  }
  inspectSlot(index);
}

function inspectSlot(index: number) {
  const slot = slotEntries.value[index];
  if (!slot) return;
  const account = accounts.account;
  const reference = slot.configuration ?? matchingTeamConfiguration(slot.member.build, accountConfigurations(account, loadouts.loadouts));
  const character = reference?.accountId === account.id && account.characters.find(item => item.id === reference.characterId);
  if (character && reference && (reference.presetId
    ? loadouts.loadouts.some(item => item.id === reference.presetId && item.accountId === account.id && item.characterId === character.id)
    : hasLocalConfiguration(character))) {
    emit('inspect', reference.characterId, reference.presetId);
  } else {
    inspecting.value = slot;
  }
}

function restore() {
  resetDraft(savedDraft.value, original.value?.name);
  error.value = '';
}

function save(asCopy = false) {
  error.value = '';
  try {
    const team = saved.saveTeam(name.value, draft.value.project, asCopy ? undefined : original.value, draft.value.roster, accounts.account.id);
    original.value = team;
    commitSavedBaseline(teamDraft(team), team.name);
    error.value = '';
    return true;
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队伍未能保存，请重试。';
    return false;
  }
}

function setFavorite(level: number) {
  if (!original.value) return;
  try {
    original.value = saved.setFavorite(original.value, level);
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '收藏未保存。';
  }
}

function removeTeam() {
  if (!original.value) return;
  deleting.value = false;
  try {
    saved.removeTeam(original.value);
    emit('deleted');
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队伍未能删除，请重试。';
  }
}
</script>

<template>
  <OverlayDialog :title="original ? '队伍详情' : '新建队伍'" class="team-editor" editor center-title
    :dirty="dirty" :before-close="requestLeave" @close="emit('close')">
    <template #header-leading>
      <EditorActions :dirty="dirty" :can-save="canSave" :allow-save-as="!!original" :can-save-as="canSaveAs"
        @save="save()" @save-as="save(true)" @restore="restore" />
      <UiButton v-if="original" tone="danger" variant="soft" size="md" @click="deleting = true">删除</UiButton>
    </template>
    <template v-if="original" #header-trailing>
      <FavoriteControl label="设置队伍收藏" :level="original.favorite ?? 0" @change="setFavorite" />
    </template>

    <TeamDraftBody
      ref="bodyRef"
      v-model:name="name"
      :automatic-name="customName === undefined"
      :can-generate-name="!!members.length"
      :slots="slotCards"
      :can-submit="canSave"
      :menu-options="menuOptions"
      @generate-name="customName = undefined"
      @submit="save()"
      @open="inspectSlot"
      @replace="openPicker"
      @add="openPicker"
      @menu-action="handleMenuAction"
    />

    <TeamMemberPicker
      v-if="picker"
      ref="pickerRef"
      :occupied-name="pickedEntry?.card.name"
      :character-id="picker.characterId"
      :occupied-character-ids="otherOccupiedCharacterIds"
      :error="pickError"
      @select="selectMember"
      @remove="clearSlot(picker.index, focusSlot)"
      @close="closePicker"
      @clear-error="pickError = ''"
    />
    <OverlayDialog v-if="inspecting" :title="`${inspecting.card.name}的配装快照`" editor center-title @close="inspecting = undefined">
      <CharacterConfigurationCard :character-name="inspecting.card.name" :configuration-name="inspecting.card.label"
        :build="inspecting.member.build" :entries="inspecting.card.entries" :basis="inspecting.card.basis" :effective-stats="inspecting.card.stats" />
    </OverlayDialog>
    <ConfirmationDialog v-if="deleting && original" title="删除队伍？" confirm-label="删除" @cancel="deleting = false" @confirm="removeTeam">
      <p>将删除已保存的「{{ original.name }}」。</p>
      <p v-if="dirty">此队伍的编辑草稿也会一并删除。</p>
    </ConfirmationDialog>
    <UnsavedChangesDialog v-if="discardOpen" @save="saveAndLeave(save)" @continue="cancelDiscard" @discard="discardChanges" />
  </OverlayDialog>
</template>
