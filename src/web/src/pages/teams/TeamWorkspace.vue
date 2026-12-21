<script setup lang="ts">
import { computed, ref, shallowRef, toRaw } from 'vue';
import type { Build, Project } from '@leyline/schema';
import { accountConfigurations } from '../../domain/account/account-configurations';
import { effectiveTotal } from '../../domain/account/artifact-combinations';
import { defaultEffectiveStats, equipmentConfigurationLabel } from '../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../domain/account/effective-roll-basis';
import {
  matchingTeamConfiguration,
  teamArtifactEntries,
  teamMemberName,
  teamSize,
  type TeamConfigurationRef,
  type TeamSlot,
} from '../../domain/account/team-members';
import { localDataErrorLabel } from '../../domain/shared/workbench-labels';
import { addActorFromBuild, commitTeamDraftActors } from '../../domain/workbench/real-project';
import { hydrateProjectActionStates } from '../../domain/workbench/action-states-hydration';
import { removeProjectActor } from '../../domain/workbench/workbench-project';
import { useUnsavedChanges } from '../../composables/ui/use-unsaved-changes';
import { useAccountStore } from '../../stores/account/account';
import { useAxisEditorStore } from '../../stores/axis/axis-editor';
import { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import { teamNameLimit, useSavedTeamsStore, type SavedTeam } from '../../stores/library/saved-teams';
import EditorActions from '../../components/ui/EditorActions.vue';
import type { TeamMemberSlotItem } from '../../components/account/characters/TeamMemberSlots.vue';
import TeamWorkspaceMemberEditor from '../../components/account/characters/TeamWorkspaceMemberEditor.vue';
import TeamWorkspacePicker, { type TeamPickedMember } from '../../components/account/characters/TeamWorkspacePicker.vue';
import TeamWorkspaceSlotsPanel from '../../components/account/characters/TeamWorkspaceSlotsPanel.vue';
import UnsavedChangesDialog from '../../components/ui/UnsavedChangesDialog.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';

const emit = defineEmits<{ close: []; 'team-library': [] }>();
const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const axis = useAxisWorkspaceStore();
const axisEditor = useAxisEditorStore();
const saved = useSavedTeamsStore();

interface TeamDraft {
  project: Project;
  roster: (TeamSlot | null)[];
}

function resolveLinkedTeam(): SavedTeam | undefined {
  if (!axisEditor.linkedTeamId) return undefined;
  return saved.teamsForAccount(accounts.account.id).find(entry => entry.id === axisEditor.linkedTeamId);
}

function buildBaselineDraft(): TeamDraft {
  const project = JSON.parse(JSON.stringify(toRaw(axis.project))) as Project;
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
const savedDraft = shallowRef<TeamDraft>(buildBaselineDraft());
const draft = shallowRef<TeamDraft>(savedDraft.value);
const customName = ref<string | undefined>(linkedTeam.value?.name);

const slotsPanelRef = ref<InstanceType<typeof TeamWorkspaceSlotsPanel>>();
const memberEditorRef = ref<InstanceType<typeof TeamWorkspaceMemberEditor>>();
const picker = shallowRef<{ index: number; characterId?: string }>();
const memberEditorSlot = ref<number>();
const adding = ref(false);
const error = ref('');

const members = computed(() => draft.value.project.candidate.actors);

const slotEntries = computed(() => {
  const actors = new Map(members.value.map(member => [member.id, member]));
  const configurations = accountConfigurations(accounts.account, loadouts.loadouts);
  return draft.value.roster.map(slot => {
    if (!slot) return undefined;
    const member = actors.get(slot.actorId);
    if (!member) return undefined;
    const name = teamMemberName(member);
    const build = member.build;
    const configuration = slot.configuration ?? matchingTeamConfiguration(build, configurations);
    const entries = teamArtifactEntries(build, accounts.account);
    const items = entries.flatMap(entry => (entry.item ? [entry.item] : []));
    const basis = buildRollBasis(build);
    const stats = configuration
      ? loadouts.effectiveStats(configuration.accountId, configuration.characterId, name)
      : defaultEffectiveStats(name);
    const favorite = configuration?.accountId === accounts.account.id
      ? loadouts.favoriteLevel(configuration.accountId, configuration.characterId, configuration.presetId)
      : undefined;
    const label = build
      ? equipmentConfigurationLabel(items, stats, build.sets, basis, build.weapon?.name ?? '未配武器', effectiveTotal(items, stats, basis) ?? 0)
      : '配装资料待补全';
    return {
      member,
      configuration,
      stats,
      card: {
        name,
        label,
        favorite,
        build,
        entries,
        basis,
        stats,
        openLabel: `查看并调整${name}的临时配装`,
        replaceLabel: `选择${name}的角色配置`,
      } satisfies TeamMemberSlotItem,
    };
  });
});

const slotCards = computed(() => slotEntries.value.map(entry => entry?.card));
const pickedEntry = computed(() => picker.value && slotEntries.value[picker.value.index]);
const editingEntry = computed(() => (memberEditorSlot.value !== undefined ? slotEntries.value[memberEditorSlot.value] : undefined));
const otherOccupiedCharacterIds = computed(() => {
  const index = picker.value?.index;
  return slotEntries.value.flatMap((entry, slotIndex) =>
    slotIndex !== index && entry?.member.build?.character.id ? [entry.member.build.character.id] : [],
  );
});
const otherActorsForPicker = computed(() => {
  const index = picker.value?.index;
  const excludedActorId = index !== undefined ? draft.value.roster[index]?.actorId : undefined;
  return draft.value.project.candidate.actors.filter(actor => actor.id !== excludedActorId);
});

const name = computed({
  get: () => customName.value
    ?? members.value.map(teamMemberName).join(' / ').slice(0, teamNameLimit).trimEnd(),
  set: (value: string) => { customName.value = value; },
});

const dirty = computed(() =>
  draft.value !== savedDraft.value
  || (linkedTeam.value
    ? name.value !== linkedTeam.value.name
    : customName.value !== undefined && customName.value !== ''),
);
const canSaveAs = computed(() => Boolean(name.value.trim()) && members.value.length > 0);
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

function matchingCharacterId(entry: NonNullable<typeof slotEntries.value[number]>) {
  const account = accounts.account;
  const reference = entry.configuration ?? entry.member.accountSnapshot;
  if (reference?.accountId === account.id && account.characters.some(character => character.id === reference.characterId)) {
    return reference.characterId;
  }
  const character = entry.member.build?.character;
  if (!character) return undefined;
  return accountConfigurations(account, loadouts.loadouts).find(item => {
    const candidate = item.character.build?.character;
    return candidate?.id === character.id && candidate.namespace === character.namespace;
  })?.character.id;
}

function cloneDraftProject(current: TeamDraft): Project {
  return JSON.parse(JSON.stringify(toRaw(current.project))) as Project;
}

function projectWithoutSlot(current: TeamDraft, index: number): Project {
  const project = cloneDraftProject(current);
  const slot = current.roster[index];
  if (slot) removeProjectActor(project, slot.actorId);
  return project;
}

function openMemberDetail(index: number) {
  if (!slotEntries.value[index]?.member.build) return;
  memberEditorSlot.value = index;
}

function updateSlotBuild(index: number, build: Build, displayName?: string, configuration?: TeamConfigurationRef) {
  const current = draft.value;
  const slot = current.roster[index];
  if (!slot) return;
  const project = cloneDraftProject(current);
  const target = project.candidate.actors.find(actor => actor.id === slot.actorId);
  if (!target) return;
  target.build = build;
  if (displayName) target.name = displayName;
  const roster = [...current.roster];
  roster[index] = {
    actorId: slot.actorId,
    ...(configuration ? { configuration } : {}),
  };
  draft.value = { project, roster };
}

async function applyEditedMemberBuild(payload: TeamPickedMember): Promise<boolean> {
  updateSlotBuild(payload.index, payload.build, payload.name, payload.configuration);
  const draftAtHydrate = draft.value;
  const updatedActorId = draftAtHydrate.roster[payload.index]?.actorId;
  if (updatedActorId) {
    await hydrateProjectActionStates(draftAtHydrate.project, new Set([updatedActorId]));
    if (draft.value !== draftAtHydrate) return false;
  }
  return true;
}

function openPicker(index: number) {
  const entry = slotEntries.value[index];
  error.value = '';
  picker.value = { index, characterId: entry && matchingCharacterId(entry) };
}

function closePicker() {
  picker.value = undefined;
}

function applySelectedBuildToSlot(
  index: number,
  build: Build,
  memberName: string,
  configuration?: TeamConfigurationRef,
) {
  const current = draft.value;
  const existingSlot = current.roster[index];
  const project = cloneDraftProject(current);
  const existingActor = existingSlot ? project.candidate.actors.find(actor => actor.id === existingSlot.actorId) : undefined;
  const roster = [...current.roster];

  if (existingActor && existingActor.build?.character.id === build.character.id) {
    existingActor.name = memberName;
    existingActor.build = build;
    roster[index] = { actorId: existingActor.id, ...(configuration ? { configuration } : {}) };
  } else {
    if (existingActor) removeProjectActor(project, existingActor.id);
    const actorId = addActorFromBuild(project, build, memberName);
    roster[index] = { actorId, ...(configuration ? { configuration } : {}) };
    const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
    project.candidate.actors = roster.flatMap(slot => (slot && actorsById.has(slot.actorId) ? [actorsById.get(slot.actorId)!] : []));
  }
  draft.value = { project, roster };
}

async function applyPickedMember(payload: TeamPickedMember) {
  applySelectedBuildToSlot(payload.index, payload.build, payload.name, payload.configuration);
  const draftAtPlace = draft.value;
  const placedActorId = draftAtPlace.roster[payload.index]?.actorId;
  if (placedActorId) {
    await hydrateProjectActionStates(draftAtPlace.project, new Set([placedActorId]));
    if (draft.value !== draftAtPlace) return;
  }
  closePicker();
  slotsPanelRef.value?.focusSlot(payload.index);
}

function clearSlot(index: number) {
  const current = draft.value;
  const roster = [...current.roster];
  roster[index] = null;
  draft.value = { project: projectWithoutSlot(current, index), roster };
  closePicker();
  slotsPanelRef.value?.focusSlot(index);
}

function restore() {
  draft.value = savedDraft.value;
  customName.value = linkedTeam.value?.name;
  error.value = '';
}

function commitDraftToAxis() {
  const desired = draft.value;
  const desiredActors = desired.roster.flatMap(slot => {
    if (!slot) return [];
    const actor = desired.project.candidate.actors.find(entry => entry.id === slot.actorId);
    return actor ? [actor] : [];
  });
  const desiredActionStates = new Map((desired.project.actionStates ?? []).map(state => [state.actorId, state]));

  axis.command(target => {
    commitTeamDraftActors(target, desiredActors, desiredActionStates);
  });

  if (!axis.project.candidate.actors.some(actor => actor.id === axis.actorId)) {
    axis.actorId = axis.project.candidate.actors[0]?.id ?? '';
  }
}

function stageTeam() {
  error.value = '';
  commitDraftToAxis();
  savedDraft.value = buildBaselineDraft();
  draft.value = savedDraft.value;
  return true;
}

function stageAndClose() {
  if (stageTeam()) emit('close');
}

function saveTeam(mode: 'local' | 'save-as') {
  error.value = '';
  try {
    const team = saved.save(
      name.value,
      draft.value.project,
      mode === 'save-as' ? undefined : linkedTeam.value,
      draft.value.roster,
      accounts.account.id,
    );
    linkedTeam.value = team;
    axisEditor.linkedTeamId = team.id;
    commitDraftToAxis();
    savedDraft.value = buildBaselineDraft();
    draft.value = savedDraft.value;
    customName.value = team.name;
    emit('close');
    return true;
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队伍未能保存，请重试。';
    return false;
  }
}
</script>

<template>
  <WorkbenchDialog
    class="team-editor axis-team-dialog"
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

    <TeamWorkspaceSlotsPanel
      ref="slotsPanelRef"
      v-model:name="name"
      :automatic-name="customName === undefined"
      :can-generate-name="members.length > 0"
      :error="error || saved.error"
      :slots="slotCards"
      :can-submit="dirty"
      @generate-name="customName = undefined"
      @submit="stageAndClose"
      @open="openMemberDetail"
      @replace="openPicker"
      @add="openPicker"
      @remove="clearSlot"
    />

    <TeamWorkspacePicker
      v-if="picker"
      :key="picker.index"
      :slot-index="picker.index"
      :occupied-name="pickedEntry?.card.name"
      :character-id="picker.characterId"
      :other-occupied-character-ids="otherOccupiedCharacterIds"
      :other-actors="otherActorsForPicker"
      :draft-token="draft"
      :apply-member="applyPickedMember"
      @remove="clearSlot"
      @close="closePicker"
      @busy-change="adding = $event"
    />

    <TeamWorkspaceMemberEditor
      v-if="memberEditorSlot !== undefined && editingEntry?.member.build"
      ref="memberEditorRef"
      :key="`${memberEditorSlot}-${editingEntry.member.id}`"
      :slot-index="memberEditorSlot"
      :build="editingEntry.member.build"
      :configuration="editingEntry.configuration"
      :effective-stats="editingEntry.stats"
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
  </WorkbenchDialog>
</template>

<style scoped>
@media (max-width: 850px) {
  .team-editor > :deep(header) {
    grid-template-columns: 72px minmax(0, 1fr) 72px;
  }

  .team-editor > :deep(header .dialog-trailing) {
    display: flex;
  }
}
</style>
