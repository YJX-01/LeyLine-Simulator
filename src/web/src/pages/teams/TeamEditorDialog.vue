<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, toRaw } from 'vue';
import type { Project } from '@leyline/schema';
import CharacterConfigurationCard from '../../components/account/CharacterConfigurationCard.vue';
import ConfirmationDialog from '../../components/ui/ConfirmationDialog.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import EditorActions from '../../components/ui/EditorActions.vue';
import EditorNameField from '../../components/ui/EditorNameField.vue';
import FavoriteControl from '../../components/library/FavoriteControl.vue';
import TeamMemberPicker, { type TeamMemberSource } from '../../components/account/TeamMemberPicker.vue';
import TeamMemberSlots from '../../components/account/TeamMemberSlots.vue';
import UnsavedChangesDialog from '../../components/ui/UnsavedChangesDialog.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import { useUnsavedChanges } from '../../composables/use-unsaved-changes';
import { accountConfigurations, hasLocalConfiguration } from '../../domain/account/account-configurations';
import { effectiveTotal } from '../../domain/account/artifact-combinations';
import { defaultEffectiveStats, equipmentConfigurationLabel } from '../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../domain/account/effective-roll-basis';
import { addActorFromBuild } from '../../domain/workbench/real-project';
import { hydrateProjectActionStates } from '../../domain/workbench/action-states-hydration';
import { matchingTeamConfiguration, prepareTeamMember, teamArtifactEntries, teamMemberName, teamSize, type TeamSlot } from '../../domain/account/team-members';
import { createEmptyProject, removeProjectActor } from '../../domain/workbench/workbench-project';
import { localDataErrorLabel } from '../../domain/shared/workbench-labels';
import { useAccountStore } from '../../stores/account';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import { teamNameLimit, useSavedTeamsStore, type SavedTeam } from '../../stores/saved-teams';

const props = defineProps<{ team?: SavedTeam }>();
const emit = defineEmits<{ close: []; deleted: []; inspect: [characterId: string, presetId: string] }>();
const original = shallowRef(props.team);
const accounts = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const preferences = useLibraryPreferencesStore();
const saved = useSavedTeamsStore();

interface TeamDraft { project: Project; roster: (TeamSlot | null)[] }
function teamDraft(team?: SavedTeam): TeamDraft {
  const project = team ? toRaw(team.project) : createEmptyProject(undefined, preferences.timelineTiming);
  const actors = project.candidate.actors;
  const roster = team?.slots ? toRaw(team.slots) : Array.from({ length: Math.max(teamSize, actors.length) }, (_, index) =>
    actors[index] ? { actorId: actors[index].id } : null);
  return { project, roster };
}
const savedDraft = shallowRef(teamDraft(props.team));
const draft = shallowRef(savedDraft.value);
const customName = ref(original.value?.name);
const members = computed(() => draft.value.project.candidate.actors);
const slots = computed(() => {
  const actors = new Map(members.value.map(member => [member.id, member]));
  return draft.value.roster.map(slot => {
    if (!slot) return undefined;
    const member = actors.get(slot.actorId)!;
    const name = teamMemberName(member);
    const configuration = slot.configuration;
    const build = member.build;
    const entries = teamArtifactEntries(build);
    const items = entries.flatMap(entry => entry.item ? [entry.item] : []);
    const basis = buildRollBasis(build);
    const stats = configuration ? loadouts.effectiveStats(configuration.accountId, configuration.characterId, name) : defaultEffectiveStats(name);
    const favorite = configuration?.accountId === accounts.account.id
      ? loadouts.favoriteLevel(configuration.accountId, configuration.characterId, configuration.presetId) : undefined;
    const label = build && equipmentConfigurationLabel(items, stats, build.sets, basis, build.weapon?.name ?? '未配武器', effectiveTotal(items, stats, basis) ?? 0);
    return { member, build, name, configuration, entries, basis, stats, label, favorite };
  });
});
type OccupiedSlot = NonNullable<typeof slots.value[number]>;
const name = computed({
  get: () => customName.value ?? members.value.map(teamMemberName).join(' / ').slice(0, teamNameLimit).trimEnd(),
  set: (value: string) => { customName.value = value; },
});
const dirty = computed(() => draft.value !== savedDraft.value || name.value !== (original.value?.name ?? ''));
const canSaveAs = computed(() => Boolean(name.value.trim()) && members.value.length > 0);
const canSave = computed(() => dirty.value && canSaveAs.value);
const { discardOpen, requestLeave, cancelDiscard, discardChanges, saveAndLeave } = useUnsavedChanges(dirty);
defineExpose({ requestLeave });

const form = ref<HTMLFormElement>();
const pickerRef = ref<InstanceType<typeof TeamMemberPicker>>();
const picker = shallowRef<{ index: number; characterId?: string }>();
const adding = ref(false);
const pickError = ref('');
const error = ref('');
const deleting = ref(false);
const menu = ref<{ index: number; x: number; y: number }>();
const inspecting = shallowRef<OccupiedSlot>();
const pickedSlot = computed(() => picker.value && slots.value[picker.value.index]);
const otherOccupiedCharacterIds = computed(() => {
  const index = picker.value?.index;
  return slots.value.flatMap((slot, slotIndex) =>
    slotIndex !== index && slot?.member.build?.character.id ? [slot.member.build.character.id] : [],
  );
});

function matchingCharacterId(slot: OccupiedSlot) {
  const account = accounts.account;
  const reference = slot.configuration ?? slot.member.accountSnapshot;
  if (reference?.accountId === account.id && account.characters.some(character => character.id === reference.characterId)) return reference.characterId;
  const character = slot.member.build?.character;
  if (!character) return undefined;
  return accountConfigurations(account, loadouts.loadouts).find(configuration => {
    const candidate = configuration.character.build?.character;
    return candidate?.id === character.id && candidate.namespace === character.namespace;
  })?.character.id;
}
function openPicker(index: number) {
  const slot = slots.value[index];
  pickError.value = '';
  picker.value = { index, characterId: slot && matchingCharacterId(slot) };
}
function closePicker() {
  pickError.value = '';
  picker.value = undefined;
}
function focusSlot(index: number) {
  void nextTick(() => requestAnimationFrame(() => {
    const target = form.value?.querySelector<HTMLButtonElement>(`.team-slot[data-slot="${index + 1}"] :is(.team-add-slot, .replace-portrait)`);
    // Nested native dialogs finish restoring focus before the edited slot takes it back.
    if (target && target.closest('dialog') === Array.from(document.querySelectorAll('dialog[open]')).at(-1)) {
      target.focus({ preventScroll: true });
    }
  }));
}
function projectWithoutSlot(current: TeamDraft, index: number) {
  const project = structuredClone(current.project);
  const slot = current.roster[index];
  if (slot) {
    const id = slot.actorId;
    removeProjectActor(project, id);
    if (slot.configuration) {
      const generated = new Set([`${id}-character`, `${id}-weapon`, `${id}-real-damage`]);
      project.definitions = project.definitions.filter(definition => !generated.has(definition.id));
    }
  }
  return project;
}
async function selectMember(characterId: string, presetId = '', sourceAtSelection?: TeamMemberSource) {
  const selection = picker.value;
  if (!selection || adding.value) return;
  const current = draft.value;
  const account = accounts.account;
  const preset = presetId ? loadouts.loadouts.find(item => item.id === presetId && item.accountId === account.id && item.characterId === characterId) : undefined;
  adding.value = true;
  pickError.value = '';
  try {
    if (presetId && !preset) throw new Error('配置已变化，请重新选择。');
    const source = preset?.snapshot ?? account;
    const character = source.characters.find(entry => entry.id === characterId);
    if (character && !character.build) {
      emit('inspect', characterId, presetId);
      return;
    }
    const excludedActorId = current.roster[selection.index]?.actorId;
    const otherActors = current.project.candidate.actors.filter(actor => actor.id !== excludedActorId);
    const member = await prepareTeamMember(otherActors, account, characterId, source);
    if (picker.value !== selection || pickerRef.value?.currentSource() !== sourceAtSelection) return;
    if (accounts.account !== account || draft.value !== current || (preset && !loadouts.loadouts.includes(preset))) throw new Error('资料已变化，请重新选择队员。');
    const project = projectWithoutSlot(current, selection.index);
    const actorId = addActorFromBuild(project, member.build, member.name);
    await hydrateProjectActionStates(project, new Set([actorId]));
    if (picker.value !== selection || pickerRef.value?.currentSource() !== sourceAtSelection) return;
    if (accounts.account !== account || draft.value !== current || (preset && !loadouts.loadouts.includes(preset))) throw new Error('资料已变化，请重新选择队员。');
    const roster = [...current.roster];
    roster[selection.index] = { actorId, configuration: { accountId: account.id, characterId, presetId } };
    const actors = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
    project.candidate.actors = roster.flatMap(slot => slot ? [actors.get(slot.actorId)!] : []);
    draft.value = { project, roster };
    closePicker();
    focusSlot(selection.index);
  } catch (cause) {
    if (picker.value === selection && pickerRef.value?.currentSource() === sourceAtSelection) pickError.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队员未能添加，请重试。';
  } finally {
    adding.value = false;
  }
}
function clearSlot(index: number) {
  const current = draft.value;
  const roster = [...current.roster];
  roster[index] = null;
  draft.value = { project: projectWithoutSlot(current, index), roster };
  closePicker();
  focusSlot(index);
}
function openMenu(event: MouseEvent | KeyboardEvent, index: number) {
  const trigger = (event.target as HTMLElement).closest('button') ?? (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('.configuration-open');
  if (!trigger) return;
  event.preventDefault();
  trigger.focus({ preventScroll: true });
  const bounds = trigger.getBoundingClientRect();
  menu.value = { index, x: 'clientX' in event ? event.clientX : bounds.left + 12, y: 'clientY' in event ? event.clientY : bounds.top + 12 };
}
function menuKey(event: KeyboardEvent, index: number) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, index);
}
async function menuAction(action: string) {
  const index = menu.value?.index;
  menu.value = undefined;
  if (index === undefined) return;
  await nextTick();
  if (action === 'replace') {
    openPicker(index);
    return;
  }
  inspectSlot(index);
}
function inspectSlot(index: number) {
  const slot = slots.value[index];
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
  draft.value = savedDraft.value;
  customName.value = original.value?.name;
  error.value = '';
}
function save(asCopy = false) {
  error.value = '';
  try {
    const team = saved.save(name.value, draft.value.project, asCopy ? undefined : original.value, draft.value.roster, accounts.account.id);
    original.value = team;
    savedDraft.value = teamDraft(team);
    restore();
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
    saved.remove(original.value);
    emit('deleted');
  } catch (cause) {
    error.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队伍未能删除，请重试。';
  }
}
</script>

<template>
  <WorkbenchDialog :title="original ? '队伍详情' : '新建队伍'" class="team-editor" editor center-title
    :dirty="dirty" :before-close="requestLeave" @close="emit('close')">
    <template #header-leading>
      <EditorActions :dirty="dirty" :can-save="canSave" :allow-save-as="!!original" :can-save-as="canSaveAs"
        @save="save()" @save-as="save(true)" @restore="restore" />
      <button v-if="original" type="button" class="ui-action soft" data-size="md" data-accent="pyro" @click="deleting = true">删除</button>
    </template>
    <template v-if="original" #header-trailing>
      <FavoriteControl label="设置队伍收藏" :level="original.favorite ?? 0" @change="setFavorite" />
    </template>
    <form ref="form" class="team-form" @submit.prevent="canSave && save()">
      <EditorNameField v-model="name" label="队伍名称" placeholder="输入队伍名称" :max-length="teamNameLimit" required
        :automatic="customName === undefined" :can-generate="!!members.length" @generate="customName = undefined" />
      <p v-if="error" role="alert">{{ error }}</p>
      <TeamMemberSlots
        :slots="slots"
        @open="inspectSlot"
        @replace="openPicker"
        @add="openPicker"
        @contextmenu="openMenu"
        @open-keydown="menuKey"
      />
    </form>

    <TeamMemberPicker
      v-if="picker"
      ref="pickerRef"
      :occupied-name="pickedSlot?.name"
      :character-id="picker.characterId"
      :occupied-character-ids="otherOccupiedCharacterIds"
      :error="pickError"
      @select="selectMember"
      @remove="clearSlot(picker.index)"
      @close="closePicker"
      @clear-error="pickError = ''"
    />
    <ContextMenu v-if="menu" :x="menu.x" :y="menu.y" label="队员操作"
      :options="[{ id: 'details', label: '查看详情' }, { id: 'replace', label: '替换' }]" @close="menu = undefined" @select="menuAction" />
    <WorkbenchDialog v-if="inspecting" :title="`${inspecting.name}的配装快照`" editor center-title @close="inspecting = undefined">
      <CharacterConfigurationCard :character-name="inspecting.name" :configuration-name="inspecting.label"
        :build="inspecting.member.build" :entries="inspecting.entries" :basis="inspecting.basis" :effective-stats="inspecting.stats" />
    </WorkbenchDialog>
    <ConfirmationDialog v-if="deleting && original" title="删除队伍？" confirm-label="删除" @cancel="deleting = false" @confirm="removeTeam">
      <p>将删除已保存的「{{ original.name }}」。</p>
      <p v-if="dirty">此队伍的编辑草稿也会一并删除。</p>
    </ConfirmationDialog>
    <UnsavedChangesDialog v-if="discardOpen" @save="saveAndLeave(save)" @continue="cancelDiscard" @discard="discardChanges" />
  </WorkbenchDialog>
</template>

<style scoped>
.team-form { display:grid; gap:16px; min-width:0; }
@media(max-width:850px) {
  .team-editor > :deep(header) { grid-template-columns:72px minmax(0,1fr) 72px; }
  .team-editor > :deep(header .dialog-trailing) { display:flex; }
}
</style>
