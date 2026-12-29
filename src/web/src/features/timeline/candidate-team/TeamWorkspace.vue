<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import type { Build, Project } from '@leyline/schema';
import { accountConfigurations } from '../../../entities/account/model/loadouts';
import { matchingTeamConfiguration, teamSize, type TeamSlot } from '../../../entities/account/model/team-members';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import { commitTeamDraftActors } from '../../../entities/combat/project/mutations';
import { hydrateProjectActorActions } from '../../../entities/combat/project/hydration';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';
import { useUnsavedChanges } from '../../../shared/overlays/use-unsaved-changes';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useTimelineEditorStore } from '../../../entities/project/stores/timeline-editor';
import { useTimelineProjectStore } from '../../../entities/project/stores/timeline-project';
import { useCharacterLoadoutsStore } from '../../../entities/account/stores/character-loadouts';
import { useSavedTeamsStore, type SavedTeam } from '../../../entities/account/stores/saved-teams';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import EditorActions from '../../../shared/workbench/EditorActions.vue';
import TeamDraftBody, { type TeamSlotMenuOption } from '../../../entities/project/teams/TeamDraftBody.vue';
import TeamMemberPicker, { type TeamMemberSource } from '../../../entities/project/teams/TeamMemberPicker.vue';
import { useTeamDraft, type TeamDraft, type TeamPickedMember } from '../../../entities/project/teams/use-team-draft';
import TeamWorkspaceMemberEditor from './TeamWorkspaceMemberEditor.vue';
import UnsavedChangesDialog from '../../../shared/overlays/UnsavedChangesDialog.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';

const emit = defineEmits<{ close: []; 'team-library': [] }>();
const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const axis = useTimelineProjectStore();
const axisEditor = useTimelineEditorStore();
const saved = useSavedTeamsStore();

function resolveLinkedTeam(): SavedTeam | undefined {
  if (!axisEditor.linkedTeamId) return undefined;
  return saved.teamsForAccount(accounts.account.id).find(entry => entry.id === axisEditor.linkedTeamId);
}

function buildBaselineDraft(): TeamDraft {
  const project = unwrapReactivePlain(axis.project) as Project;
  const actors = project.candidate.actors;
  const configurations = accountConfigurations(accounts.account, loadouts.loadouts);
  const roster: (TeamSlot | null)[] = Array.from({ length: Math.max(teamSize, actors.length) }, (_, index) => {
    const actor = actors[index];
    if (!actor) return null;
    const matched = matchingTeamConfiguration(actor.build, configurations);
    return { actorId: actor.id, ...(matched ? { configuration: matched } : {}) };
  });
  return { project, roster };
}

const linkedTeam = shallowRef<SavedTeam | undefined>(resolveLinkedTeam());
const {
  savedDraft, draft, customName, members, slotEntries, slotCards, name, canSaveAs,
  picker, pickedEntry, adding, pickError, otherOccupiedCharacterIds,
  openPicker, closePicker, clearSlot, updateSlotBuild,
  selectLocalMember, selectDetachedMember, resetDraft, commitSavedBaseline,
} = useTeamDraft({
  initialDraft: buildBaselineDraft,
  initialCustomName: linkedTeam.value?.name,
  matchConfiguration: true,
  includeAccountForArtifactNames: true,
  missingBuildLabel: '配装资料待补全',
  openLabel: memberName => `查看并调整${memberName}的临时配装`,
  preserveSameCharacterActorId: true,
  staleSelectionMessage: '账号或队伍已变化，请重新选择。',
});

const bodyRef = ref<InstanceType<typeof TeamDraftBody>>();
const pickerRef = ref<InstanceType<typeof TeamMemberPicker>>();
const memberEditorRef = ref<InstanceType<typeof TeamWorkspaceMemberEditor>>();
const memberEditorSlot = ref<number>();
const error = ref('');
useErrorToast(() => error.value || saved.error);

const menuOptions: TeamSlotMenuOption[] = [
  { id: 'edit', label: '调整临时配装', tone: 'primary' },
  { id: 'replace', label: '替换队员' },
  { id: 'remove', label: '移除队员', danger: true },
];

const editingEntry = computed(() => (memberEditorSlot.value !== undefined ? slotEntries.value[memberEditorSlot.value] : undefined));

const dirty = computed(() =>
  draft.value !== savedDraft.value
  || (linkedTeam.value
    ? name.value !== linkedTeam.value.name
    : customName.value !== undefined && customName.value !== ''),
);
const canSaveLocal = computed(() => canSaveAs.value && (!linkedTeam.value || dirty.value));

const { discardOpen, requestLeave: requestTeamLeave, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(dirty);

function requestLeave(action: () => void) {
  if (memberEditorRef.value) {
    memberEditorRef.value.requestLeave(() => {
      memberEditorSlot.value = undefined;
      requestTeamLeave(action);
    });
    return;
  }
  requestTeamLeave(action);
}
defineExpose({ requestLeave });

function focusSlot(index: number) {
  bodyRef.value?.focusSlot(index);
}

function openMemberDetail(index: number) {
  if (!slotEntries.value[index]?.member.build) return;
  memberEditorSlot.value = index;
}

function openMemberPicker(index: number) {
  error.value = '';
  openPicker(index);
}

function handleMenuAction(action: string, index: number) {
  if (action === 'edit') openMemberDetail(index);
  else if (action === 'replace') openMemberPicker(index);
  else if (action === 'remove') clearSlot(index, focusSlot);
}

function handleSelectMember(characterId: string, presetId = '', sourceAtSelection?: TeamMemberSource) {
  void selectLocalMember({
    characterId,
    presetId,
    sourceAtSelection,
    currentSource: () => pickerRef.value?.currentSource(),
    onFocus: focusSlot,
  });
}

function handleSelectDetached(build: Build, memberName: string) {
  void selectDetachedMember(build, memberName, focusSlot);
}

async function applyEditedMemberBuild(payload: TeamPickedMember): Promise<boolean> {
  updateSlotBuild(payload.index, payload.build, payload.name, payload.configuration);
  const draftAtHydrate = draft.value;
  const updatedActorId = draftAtHydrate.roster[payload.index]?.actorId;
  if (updatedActorId) {
    await hydrateProjectActorActions(draftAtHydrate.project, new Set([updatedActorId]));
    if (draft.value !== draftAtHydrate) return false;
  }
  return true;
}

function restore() {
  resetDraft(savedDraft.value, linkedTeam.value?.name);
  error.value = '';
}

function commitDraftToAxis() {
  const desired = draft.value;
  const desiredActors = desired.roster.flatMap(slot => {
    if (!slot) return [];
    const actor = desired.project.candidate.actors.find(entry => entry.id === slot.actorId);
    return actor ? [actor] : [];
  });
  const desiredActorActions = new Map((desired.project.actorActions ?? []).map(entry => [entry.actorId, entry]));

  axis.command(target => {
    commitTeamDraftActors(target, desiredActors, desiredActorActions);
  });

  if (!axis.project.candidate.actors.some(actor => actor.id === axis.actorId)) {
    axis.actorId = axis.project.candidate.actors[0]?.id ?? '';
  }
}

function stageTeam() {
  error.value = '';
  commitDraftToAxis();
  commitSavedBaseline(buildBaselineDraft(), customName.value);
  return true;
}

function stageAndClose() {
  if (stageTeam()) emit('close');
}

function saveTeam(mode: 'local' | 'save-as') {
  error.value = '';
  try {
    const team = saved.saveTeam(
      name.value,
      draft.value.project,
      mode === 'save-as' ? undefined : linkedTeam.value,
      draft.value.roster,
      accounts.account.id,
    );
    linkedTeam.value = team;
    axisEditor.linkedTeamId = team.id;
    commitDraftToAxis();
    commitSavedBaseline(buildBaselineDraft(), team.name);
    emit('close');
    return true;
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队伍未能保存，请重试。';
    return false;
  }
}
</script>

<template>
  <OverlayDialog
    class="team-editor"
    title="调整当前队伍"
    editor
    center-title
    :dirty="dirty"
    :before-close="requestLeave"
    @close="emit('close')"
  >
    <template #header-leading>
      <EditorActions
        :dirty="dirty"
        :busy="adding"
        allow-save-as
        allow-stage
        save-label="保存到本地"
        save-as-label="另存到本地"
        stage-label="暂存"
        :can-save="canSaveLocal"
        :can-save-as="canSaveAs"
        :can-stage="dirty"
        @save="saveTeam('local')"
        @save-as="saveTeam('save-as')"
        @restore="restore"
        @stage="stageAndClose"
      />
    </template>

    <TeamDraftBody
      ref="bodyRef"
      v-model:name="name"
      :automatic-name="customName === undefined"
      :can-generate-name="members.length > 0"
      :slots="slotCards"
      :can-submit="dirty"
      aria-label="当前队伍队员槽"
      :menu-options="menuOptions"
      @generate-name="customName = undefined"
      @submit="stageAndClose"
      @open="openMemberDetail"
      @replace="openMemberPicker"
      @add="openMemberPicker"
      @menu-action="handleMenuAction"
    />

    <TeamMemberPicker
      v-if="picker"
      :key="picker.index"
      ref="pickerRef"
      detached-catalog
      :occupied-name="pickedEntry?.card.name"
      :character-id="picker.characterId"
      :occupied-character-ids="otherOccupiedCharacterIds"
      :error="pickError"
      @select="handleSelectMember"
      @select-detached="handleSelectDetached"
      @remove="clearSlot(picker.index, focusSlot)"
      @close="closePicker"
      @clear-error="pickError = ''"
    />

    <TeamWorkspaceMemberEditor
      v-if="memberEditorSlot !== undefined && editingEntry?.member.build"
      ref="memberEditorRef"
      :key="`${memberEditorSlot}-${editingEntry.member.id}`"
      :slot-index="memberEditorSlot"
      :build="editingEntry.member.build"
      :configuration="editingEntry.configuration"
      :effective-stats="editingEntry.card.stats"
      :draft-token="draft"
      :apply-build="applyEditedMemberBuild"
      @close="memberEditorSlot = undefined"
      @error="error = $event"
    />

    <UnsavedChangesDialog
      v-if="discardOpen"
      :busy="adding"
      @save="saveAndLeave(stageTeam)"
      @continue="cancelDiscard"
      @discard="discardChanges"
    />
  </OverlayDialog>
</template>
