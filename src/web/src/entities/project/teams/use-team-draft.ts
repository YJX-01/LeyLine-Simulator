import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import type { Build, Project } from '@leyline/schema';
import { effectiveTotal } from '../../account/model/artifact-combinations';
import { buildRollBasis } from '../../account/model/artifacts';
import { accountConfigurations, defaultEffectiveStats, equipmentConfigurationLabel } from '../../account/model/loadouts';
import {
  matchingTeamConfiguration,
  prepareTeamMember,
  teamArtifactEntries,
  teamMemberName,
  teamNameLimit,
  type TeamConfigurationRef,
  type TeamMember,
  type TeamSlot,
} from '../../account/model/team-members';
import { useAccountStore } from '../../account/stores/account';
import { useCharacterLoadoutsStore } from '../../account/stores/character-loadouts';
import { hydrateProjectActorActions } from '../../combat/project/hydration';
import { addActorFromBuild, removeProjectActor } from '../../combat/project/mutations';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import { localDataErrorLabel } from '../../../shared/lib/workbench-labels';
import type { TeamMemberSlotItem } from './TeamMemberSlots.vue';

export interface TeamDraft {
  project: Project;
  roster: (TeamSlot | null)[];
}

export interface TeamPickedMember {
  index: number;
  build: Build;
  name: string;
  configuration?: TeamConfigurationRef;
}

export interface TeamDraftSlotEntry {
  member: TeamMember;
  configuration?: TeamConfigurationRef;
  card: TeamMemberSlotItem;
}

interface TeamDraftOptions {
  initialDraft: () => TeamDraft;
  initialCustomName?: string;
  matchConfiguration?: boolean;
  includeAccountForArtifactNames?: boolean;
  missingBuildLabel?: string;
  openLabel?: (name: string) => string;
  preserveSameCharacterActorId?: boolean;
  staleSelectionMessage?: string;
}

interface SelectLocalParams {
  characterId: string;
  presetId?: string;
  sourceAtSelection?: string;
  currentSource: () => string | undefined;
  onIncompleteCharacter?: (characterId: string, presetId: string) => void;
  onFocus?: (index: number) => void;
}

function cloneDraftProject(current: TeamDraft): Project {
  return unwrapReactivePlain(current.project) as Project;
}

function projectWithoutSlot(current: TeamDraft, index: number): Project {
  const project = cloneDraftProject(current);
  const slot = current.roster[index];
  if (slot) removeProjectActor(project, slot.actorId);
  return project;
}

export function useTeamDraft(options: TeamDraftOptions) {
  const accounts = useAccountStore();
  const loadouts = useCharacterLoadoutsStore();
  const savedDraft = shallowRef<TeamDraft>(options.initialDraft());
  const draft = shallowRef<TeamDraft>(savedDraft.value);
  const customName = ref<string | undefined>(options.initialCustomName);
  const picker = shallowRef<{ index: number; characterId?: string }>();
  const adding = ref(false);
  const pickError = ref('');
  let active = true;

  onScopeDispose(() => {
    active = false;
  });

  const members = computed(() => draft.value.project.candidate.actors);
  const slotEntries = computed<(TeamDraftSlotEntry | undefined)[]>(() => {
    const actors = new Map(members.value.map(member => [member.id, member]));
    const configurations = options.matchConfiguration ? accountConfigurations(accounts.account, loadouts.loadouts) : undefined;
    const artifactAccount = options.includeAccountForArtifactNames ? accounts.account : undefined;
    return draft.value.roster.map(slot => {
      if (!slot) return undefined;
      const member = actors.get(slot.actorId);
      if (!member) return undefined;
      const name = teamMemberName(member);
      const build = member.build;
      const configuration = slot.configuration ?? (configurations ? matchingTeamConfiguration(build, configurations) : undefined);
      const entries = teamArtifactEntries(build, artifactAccount);
      const items = entries.flatMap(entry => (entry.item ? [entry.item] : []));
      const basis = buildRollBasis(build);
      const stats = configuration ? loadouts.effectiveStats(configuration.accountId, configuration.characterId, name) : defaultEffectiveStats(name);
      const favorite = configuration?.accountId === accounts.account.id
        ? loadouts.favoriteLevel(configuration.accountId, configuration.characterId, configuration.presetId)
        : undefined;
      const label = build
        ? equipmentConfigurationLabel(items, stats, build.sets, basis, build.weapon?.name ?? '未配武器', effectiveTotal(items, stats, basis) ?? 0)
        : options.missingBuildLabel;
      const labels = options.openLabel ? { openLabel: options.openLabel(name), replaceLabel: `选择${name}的角色配置` } : undefined;
      return { member, configuration, card: { name, label, favorite, build, entries, basis, stats, ...labels } };
    });
  });

  const slotCards = computed(() => slotEntries.value.map(entry => entry?.card));
  const pickedEntry = computed(() => (picker.value ? slotEntries.value[picker.value.index] : undefined));
  const otherOccupiedCharacterIds = computed(() => {
    const index = picker.value?.index;
    return slotEntries.value.flatMap((entry, slotIndex) =>
      slotIndex !== index && entry?.member.build?.character.id ? [entry.member.build.character.id] : [],
    );
  });
  const name = computed({
    get: () => customName.value ?? members.value.map(teamMemberName).join(' / ').slice(0, teamNameLimit).trimEnd(),
    set: (value: string) => { customName.value = value; },
  });
  const canSaveAs = computed(() => Boolean(name.value.trim()) && members.value.length > 0);

  function matchingCharacterId(entry: TeamDraftSlotEntry): string | undefined {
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

  function openPicker(index: number) {
    const entry = slotEntries.value[index];
    pickError.value = '';
    picker.value = { index, characterId: entry && matchingCharacterId(entry) };
  }

  function closePicker() {
    pickError.value = '';
    picker.value = undefined;
  }

  function placeBuildInSlot(current: TeamDraft, index: number, build: Build, memberName: string, configuration?: TeamConfigurationRef): TeamDraft {
    const existingSlot = current.roster[index];
    const project = cloneDraftProject(current);
    const existingActor = existingSlot ? project.candidate.actors.find(actor => actor.id === existingSlot.actorId) : undefined;
    const roster = [...current.roster];
    if (options.preserveSameCharacterActorId && existingActor && existingActor.build?.character.id === build.character.id) {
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
    return { project, roster };
  }

  async function commitHydratedSlot(
    selection: { index: number; characterId?: string },
    next: TeamDraft,
    guard: () => boolean,
    onFocus?: (index: number) => void,
  ) {
    const placedActorId = next.roster[selection.index]?.actorId;
    if (placedActorId) {
      await hydrateProjectActorActions(next.project, new Set([placedActorId]));
      if (!active || picker.value !== selection || !guard()) return;
    }
    draft.value = next;
    closePicker();
    onFocus?.(selection.index);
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
    roster[index] = { actorId: slot.actorId, ...(configuration ? { configuration } : {}) };
    draft.value = { project, roster };
  }

  function clearSlot(index: number, onFocus?: (index: number) => void) {
    const current = draft.value;
    const roster = [...current.roster];
    roster[index] = null;
    draft.value = { project: projectWithoutSlot(current, index), roster };
    closePicker();
    onFocus?.(index);
  }

  async function selectLocalMember(params: SelectLocalParams) {
    const selection = picker.value;
    if (!selection || adding.value) return;
    const presetId = params.presetId ?? '';
    const current = draft.value;
    const account = accounts.account;
    const preset = presetId
      ? loadouts.loadouts.find(item => item.id === presetId && item.accountId === account.id && item.characterId === params.characterId)
      : undefined;
    const staleError = () => options.staleSelectionMessage ?? '资料已变化，请重新选择队员。';
    const assertFresh = () => {
      if (accounts.account !== account || draft.value !== current || (preset && !loadouts.loadouts.includes(preset))) {
        throw new Error(staleError());
      }
      return true;
    };
    adding.value = true;
    pickError.value = '';
    try {
      if (presetId && !preset) throw new Error('配置已变化，请重新选择。');
      const source = preset?.snapshot ?? account;
      const character = source.characters.find(entry => entry.id === params.characterId);
      if (character && !character.build && params.onIncompleteCharacter) {
        params.onIncompleteCharacter(params.characterId, presetId);
        return;
      }
      const excludedActorId = current.roster[selection.index]?.actorId;
      const otherActors = current.project.candidate.actors.filter(actor => actor.id !== excludedActorId);
      const member = await prepareTeamMember(otherActors, account, params.characterId, source);
      if (!active || picker.value !== selection || params.currentSource() !== params.sourceAtSelection) return;
      assertFresh();
      const next = placeBuildInSlot(current, selection.index, member.build, member.name, {
        accountId: account.id,
        characterId: params.characterId,
        presetId,
      });
      await commitHydratedSlot(selection, next, () => params.currentSource() === params.sourceAtSelection && assertFresh(), params.onFocus);
    } catch (cause) {
      if (active && picker.value === selection && params.currentSource() === params.sourceAtSelection) {
        pickError.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队员未能添加，请重试。';
      }
    } finally {
      adding.value = false;
    }
  }

  async function selectDetachedMember(build: Build, memberName: string, onFocus?: (index: number) => void) {
    const selection = picker.value;
    if (!selection || adding.value) return;
    const current = draft.value;
    adding.value = true;
    pickError.value = '';
    try {
      const next = placeBuildInSlot(current, selection.index, build, memberName);
      await commitHydratedSlot(selection, next, () => draft.value === current, onFocus);
    } catch (cause) {
      if (active && picker.value === selection) {
        pickError.value = cause instanceof Error ? localDataErrorLabel(cause.message) : '队员未能添加，请重试。';
      }
    } finally {
      adding.value = false;
    }
  }

  function resetDraft(nextDraft: TeamDraft = savedDraft.value, nextCustomName?: string) {
    draft.value = nextDraft;
    customName.value = nextCustomName;
  }

  function commitSavedBaseline(nextDraft: TeamDraft, nextCustomName?: string) {
    savedDraft.value = nextDraft;
    draft.value = nextDraft;
    customName.value = nextCustomName;
  }

  return {
    savedDraft, draft, customName, members, slotEntries, slotCards, name, canSaveAs,
    picker, pickedEntry, adding, pickError, otherOccupiedCharacterIds,
    openPicker, closePicker, clearSlot, updateSlotBuild,
    selectLocalMember, selectDetachedMember, resetDraft, commitSavedBaseline,
  };
}
