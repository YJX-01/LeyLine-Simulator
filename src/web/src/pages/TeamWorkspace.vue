<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, shallowRef, toRaw } from 'vue';
import type { Build, Project, StatKey } from '@leyline/schema';
import type { LocalAccount } from '../domain/account/account';
import { accountConfigurations, hasLocalConfiguration } from '../domain/account/account-configurations';
import { effectiveTotal } from '../domain/account/artifact-combinations';
import { defaultEffectiveStats, equipmentConfigurationLabel } from '../domain/account/character-loadout-name';
import { buildRollBasis } from '../domain/account/effective-roll-basis';
import {
  matchingTeamConfiguration,
  prepareTeamMember,
  teamArtifactEntries,
  teamMemberName,
  teamSize,
  type TeamConfigurationRef,
  type TeamSlot,
} from '../domain/account/team-members';
import {
  calculatorSnapshotDraft,
  readCalculatorSource,
  resolveSnapshotDraftBuild,
} from '../domain/calculator/damage-calculator';
import { localDataErrorLabel } from '../domain/shared/workbench-labels';
import { addActorFromBuild, commitTeamDraftActors } from '../domain/workbench/real-project';
import { hydrateProjectActionStates } from '../domain/workbench/action-states-hydration';
import { removeProjectActor } from '../domain/workbench/workbench-project';
import { useUnsavedChanges } from '../composables/use-unsaved-changes';
import { useAccountStore } from '../stores/account';
import { useAxisEditorStore } from '../stores/axis-editor';
import { useAxisWorkspaceStore } from '../stores/axis-workspace';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import { teamNameLimit, useSavedTeamsStore, type SavedTeam } from '../stores/saved-teams';
import ContextMenu from '../components/ContextMenu.vue';
import EditorActions from '../components/EditorActions.vue';
import EditorNameField from '../components/EditorNameField.vue';
import TeamMemberPicker, { type TeamMemberSource } from '../components/TeamMemberPicker.vue';
import TeamMemberSlots, { type TeamMemberSlotItem } from '../components/TeamMemberSlots.vue';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';

const CharacterDetailDialog = defineAsyncComponent(() => import('./CharacterDetailDialog.vue'));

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
const initialName = linkedTeam.value?.name;
const customName = ref<string | undefined>(initialName);

const form = ref<HTMLFormElement>();
const pickerRef = ref<InstanceType<typeof TeamMemberPicker>>();
const memberEditorRef = ref<InstanceType<typeof CharacterDetailDialog>>();
const picker = shallowRef<{ index: number; characterId?: string }>();
const memberEditor = shallowRef<{
  index: number;
  characterId: string;
  presetId?: string;
  snapshot: LocalAccount;
  linked: boolean;
  effectiveStats: readonly StatKey[];
}>();
const adding = ref(false);
const pickError = ref('');
const error = ref('');
const menu = ref<{ index: number; x: number; y: number }>();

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
const otherOccupiedCharacterIds = computed(() => {
  const index = picker.value?.index;
  return slotEntries.value.flatMap((entry, slotIndex) =>
    slotIndex !== index && entry?.member.build?.character.id ? [entry.member.build.character.id] : [],
  );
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
      memberEditor.value = undefined;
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

function configurationAccount(link: TeamConfigurationRef) {
  if (link.accountId !== accounts.account.id) return undefined;
  return link.presetId
    ? loadouts.loadouts.find(entry =>
        entry.id === link.presetId
        && entry.accountId === link.accountId
        && entry.characterId === link.characterId,
      )?.snapshot
    : accounts.account;
}

function focusSlot(index: number) {
  void nextTick(() => requestAnimationFrame(() => {
    const target = form.value?.querySelector<HTMLButtonElement>(`.team-slot[data-slot="${index + 1}"] :is(.team-add-slot, .replace-portrait)`);
    if (target && target.closest('dialog') === Array.from(document.querySelectorAll('dialog[open]')).at(-1)) {
      target.focus({ preventScroll: true });
    }
  }));
}

function cloneDraftProject(current: TeamDraft): Project {
  return JSON.parse(JSON.stringify(toRaw(current.project))) as Project;
}

function projectWithoutSlot(current: TeamDraft, index: number): Project {
  const project = cloneDraftProject(current);
  const slot = current.roster[index];
  if (slot) {
    removeProjectActor(project, slot.actorId);
  }
  return project;
}

function openMemberDetail(index: number) {
  const entry = slotEntries.value[index];
  if (!entry?.member.build) return;
  const linked = entry.configuration;
  const linkedAccount = linked ? configurationAccount(linked) : undefined;
  const hasLinkedLocal = Boolean(
    linked
    && linkedAccount?.characters.some(item => item.id === linked.characterId && item.build && hasLocalConfiguration(item)),
  );
  const snapshotDraft = calculatorSnapshotDraft(
    accounts.account,
    entry.member.build,
    hasLinkedLocal ? linked!.characterId : undefined,
  );
  memberEditor.value = {
    index,
    characterId: snapshotDraft.character.id,
    ...(hasLinkedLocal && linked!.presetId ? { presetId: linked!.presetId } : {}),
    snapshot: snapshotDraft.account,
    linked: hasLinkedLocal,
    effectiveStats: entry.stats,
  };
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

async function applyMemberSnapshotDraft(nextDraft: LocalAccount, _stats: readonly StatKey[]) {
  const session = memberEditor.value;
  const owner = accounts.account;
  if (!session) throw new Error('请重新打开角色详情。');
  const build = await resolveSnapshotDraftBuild(nextDraft, session.snapshot, session.characterId, owner);
  if (session !== memberEditor.value || owner !== accounts.account) {
    throw new Error('编辑对象已变化，未保存。');
  }
  updateSlotBuild(session.index, build, build.character.identity.name);
  const draftAtHydrate = draft.value;
  const updatedActorId = draftAtHydrate.roster[session.index]?.actorId;
  if (updatedActorId) {
    await hydrateProjectActionStates(draftAtHydrate.project, new Set([updatedActorId]));
    if (draft.value !== draftAtHydrate) return;
  }
  memberEditor.value = undefined;
}

async function handleMemberSavedLocal(characterId: string, presetId: string) {
  const session = memberEditor.value;
  if (!session) return;
  const slotIndex = session.index;
  const draftAtStart = draft.value;
  const link: TeamConfigurationRef = { accountId: accounts.account.id, characterId, presetId };
  const source = configurationAccount(link);
  if (!source) return;
  try {
    const { character: resolved } = await readCalculatorSource(source, characterId, 'local');
    if (draft.value !== draftAtStart || !resolved.build) return;
    updateSlotBuild(slotIndex, resolved.build, resolved.build.character.identity.name, link);
    const updatedActorId = draft.value.roster[slotIndex]?.actorId;
    if (updatedActorId) {
      await hydrateProjectActionStates(draftAtStart.project, new Set([updatedActorId]));
      if (draft.value !== draftAtStart) return;
    }
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '角色配装同步失败。';
  }
}

function openPicker(index: number) {
  const entry = slotEntries.value[index];
  pickError.value = '';
  error.value = '';
  picker.value = {
    index,
    characterId: entry && matchingCharacterId(entry),
  };
}

function closePicker() {
  pickError.value = '';
  picker.value = undefined;
}

function openMenu(event: MouseEvent | KeyboardEvent, index: number) {
  const trigger = (event.target as HTMLElement).closest('button')
    ?? (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('.configuration-open');
  if (!trigger) return;
  event.preventDefault();
  trigger.focus({ preventScroll: true });
  const bounds = trigger.getBoundingClientRect();
  menu.value = {
    index,
    x: 'clientX' in event ? event.clientX : bounds.left + 12,
    y: 'clientY' in event ? event.clientY : bounds.top + 12,
  };
}

function menuKey(event: KeyboardEvent, index: number) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, index);
}

async function handleMenuAction(action: string) {
  const index = menu.value?.index;
  menu.value = undefined;
  if (index === undefined) return;
  await nextTick();
  if (action === 'edit') openMemberDetail(index);
  else if (action === 'replace') openPicker(index);
  else if (action === 'remove') clearSlot(index);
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
    roster[index] = {
      actorId: existingActor.id,
      ...(configuration ? { configuration } : {}),
    };
  } else {
    if (existingActor) removeProjectActor(project, existingActor.id);
    const actorId = addActorFromBuild(project, build, memberName);
    roster[index] = {
      actorId,
      ...(configuration ? { configuration } : {}),
    };
    const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
    project.candidate.actors = roster.flatMap(slot => (slot && actorsById.has(slot.actorId) ? [actorsById.get(slot.actorId)!] : []));
  }
  draft.value = { project, roster };
}

async function selectMember(characterId: string, presetId = '', sourceAtSelection?: TeamMemberSource) {
  const selection = picker.value;
  if (!selection || adding.value) return;
  const current = draft.value;
  const account = accounts.account;
  const preset = presetId
    ? loadouts.loadouts.find(item => item.id === presetId && item.accountId === account.id && item.characterId === characterId)
    : undefined;
  adding.value = true;
  pickError.value = '';
  try {
    if (presetId && !preset) throw new Error('配置已变化，请重新选择。');
    const source = preset?.snapshot ?? account;
    const excludedActorId = current.roster[selection.index]?.actorId;
    const otherActors = current.project.candidate.actors.filter(actor => actor.id !== excludedActorId);
    const member = await prepareTeamMember(otherActors, account, characterId, source);
    if (picker.value !== selection || pickerRef.value?.currentSource() !== sourceAtSelection) return;
    if (accounts.account !== account || draft.value !== current || (preset && !loadouts.loadouts.includes(preset))) {
      throw new Error('账号或队伍已变化，请重新选择。');
    }
    applySelectedBuildToSlot(selection.index, member.build, member.name, {
      accountId: account.id,
      characterId,
      presetId,
    });
    const draftAtPlace = draft.value;
    const placedActorId = draftAtPlace.roster[selection.index]?.actorId;
    if (placedActorId) {
      await hydrateProjectActionStates(draftAtPlace.project, new Set([placedActorId]));
      if (draft.value !== draftAtPlace) return;
    }
    closePicker();
    focusSlot(selection.index);
  } catch (cause) {
    if (picker.value === selection && pickerRef.value?.currentSource() === sourceAtSelection) {
      pickError.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队员未能添加，请重试。';
    }
  } finally {
    adding.value = false;
  }
}

async function selectDetachedMember(build: Build, memberName: string) {
  const selection = picker.value;
  if (!selection) return;
  const draftAtPlace = draft.value;
  applySelectedBuildToSlot(selection.index, build, memberName);
  const placedActorId = draftAtPlace.roster[selection.index]?.actorId;
  if (placedActorId) {
    await hydrateProjectActionStates(draftAtPlace.project, new Set([placedActorId]));
    if (draft.value !== draftAtPlace) return;
  }
  closePicker();
  focusSlot(selection.index);
}

function clearSlot(index: number) {
  const current = draft.value;
  const roster = [...current.roster];
  roster[index] = null;
  draft.value = { project: projectWithoutSlot(current, index), roster };
  closePicker();
  focusSlot(index);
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

    <form ref="form" class="team-form" @submit.prevent="dirty && stageAndClose()">
      <EditorNameField
        v-model="name"
        label="队伍名称"
        placeholder="输入队伍名称"
        :max-length="teamNameLimit"
        required
        :automatic="customName === undefined"
        :can-generate="members.length > 0"
        @generate="customName = undefined"
      />
      <p v-if="error || saved.error" role="alert">{{ error || saved.error }}</p>
      <TeamMemberSlots
        :slots="slotCards"
        aria-label="当前队伍队员槽"
        @open="openMemberDetail"
        @replace="openPicker"
        @add="openPicker"
        @contextmenu="openMenu"
        @open-keydown="menuKey"
      />
    </form>

    <ContextMenu
      v-if="menu"
      :x="menu.x"
      :y="menu.y"
      label="队员操作"
      :options="[
        { id: 'edit', label: '调整临时配装', accent: 'anemo' },
        { id: 'replace', label: '替换队员' },
        { id: 'remove', label: '移除队员', danger: true },
      ]"
      @close="menu = undefined"
      @select="handleMenuAction"
    />

    <TeamMemberPicker
      v-if="picker"
      ref="pickerRef"
      detached-catalog
      :occupied-name="pickedEntry?.card.name"
      :character-id="picker.characterId"
      :occupied-character-ids="otherOccupiedCharacterIds"
      :error="pickError"
      @select="selectMember"
      @select-detached="selectDetachedMember"
      @remove="clearSlot(picker.index)"
      @close="closePicker"
      @clear-error="pickError = ''"
    />

    <CharacterDetailDialog
      v-if="memberEditor"
      ref="memberEditorRef"
      :key="`${memberEditor.index}-${memberEditor.characterId}`"
      :character-id="memberEditor.characterId"
      :preset-id="memberEditor.presetId"
      :detached="{
        account: memberEditor.snapshot,
        effectiveStats: memberEditor.effectiveStats,
        linked: memberEditor.linked,
        apply: applyMemberSnapshotDraft,
      }"
      @close="memberEditor = undefined"
      @configuration-saved="handleMemberSavedLocal"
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
.team-form {
  display: grid;
  gap: 16px;
  min-width: 0;
}

@media (max-width: 850px) {
  .team-editor > :deep(header) {
    grid-template-columns: 72px minmax(0, 1fr) 72px;
  }

  .team-editor > :deep(header .dialog-trailing) {
    display: flex;
  }
}
</style>
