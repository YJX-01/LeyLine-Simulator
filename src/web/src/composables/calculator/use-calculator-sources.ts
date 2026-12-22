import { computed, ref, shallowRef, toRaw, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import {
  DEFAULT_COMBAT_BASELINE,
  definitionKey,
  projectSchema,
  type Build,
  type CharacterDefinition,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { cloneAccount, type LocalAccount } from '../../domain/account/account';
import { defaultEffectiveStats } from '../../domain/account/character-loadout-name';
import type { TeamConfigurationRef } from '../../domain/account/team-members';
import {
  calculatorSnapshotDraft,
  readCalculatorSource,
  resolveSnapshotDraftBuild as resolveDetachedSnapshotBuild,
} from '../../domain/account/calculator-snapshot';
import { reconcileCalculatorHitState } from '../../domain/calculator';
import { fileSignature } from '../../domain/shared/file-signature';
import { syncProjectBuiltinDefinitions } from '../../domain/workbench/action-states-hydration';
import { addActorFromBuild, createEmptyProject } from '../../domain/workbench/project-mutations';
import type { useAccountStore } from '../../stores/account/account';
import type { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import type { SavedTeam } from '../../stores/library/saved-teams';
import type { BeforeDialogClose } from '../ui/use-workbench-dialog-close';
import type { CalculatorPicker } from './use-calculator-actions';

export type CalculatorCharacterSource = 'local' | 'showcase' | 'catalog';

export type CalculatorEditorSession = {
  characterId: string;
  presetId?: string;
  complete?: boolean;
  snapshot?: LocalAccount;
  linked?: boolean;
};

export type CalculatorCatalogSession = {
  character: { id: string; name: string };
  characterId: string;
  snapshot: LocalAccount;
  linked: boolean;
};

/** Coordinate team, character, catalog, saved configuration, and detached build snapshot sources. */
export function useCalculatorSources(options: {
  stores: { account: ReturnType<typeof useAccountStore>; loadouts: ReturnType<typeof useCharacterLoadoutsStore> };
  draft: { document: ShallowRef<DamageCalculatorDocument | undefined>; damage: Ref<DamageRequest>; hitTime: Ref<number> };
  feedback: { error: Ref<string>; picker: Ref<CalculatorPicker | undefined> };
  target: {
    actor: ComputedRef<Project['candidate']['actors'][number] | undefined>;
    hitOwner: ComputedRef<Project['candidate']['actors'][number] | undefined>;
    queryCharacter: ComputedRef<CharacterDefinition | undefined>;
    selectedLabel: ComputedRef<string>;
  };
  persistence: { requestLeave: BeforeDialogClose; bumpSourceRead: () => number; getSourceRead: () => number };
  actions: {
    prepareDocument: () => DamageCalculatorDocument | undefined;
    install: (next: DamageCalculatorDocument, saved?: boolean) => void;
    clearCalculation: () => void;
    calculate: () => Promise<void>;
    showError: (cause: unknown) => void;
  };
}) {
  const { account, loadouts } = options.stores;
  const { document, damage, hitTime } = options.draft;
  const { error, picker } = options.feedback;
  const { actor, hitOwner, queryCharacter, selectedLabel } = options.target;
  const { requestLeave, bumpSourceRead, getSourceRead } = options.persistence;
  const { prepareDocument, install, clearCalculation, calculate, showError } = options.actions;

  const source = ref('');
  const characterSource = ref<CalculatorCharacterSource>('local');
  const sourceChoices = computed(() => [
    { value: 'local', label: '本地' },
    ...(account.account.characters.some(entry => entry.showcase) ? [{ value: 'showcase', label: '展柜' }] : []),
    { value: 'catalog', label: '游戏目录' },
  ]);
  const pendingTeam = shallowRef<Pick<SavedTeam, 'id' | 'name' | 'project'>>();
  const selectedTeam = computed(() => document.value?.team ?? pendingTeam.value);
  const teamProject = computed(() => document.value?.team ? document.value.project : pendingTeam.value?.project);
  const linkedConfiguration = shallowRef<TeamConfigurationRef>();
  const editor = shallowRef<CalculatorEditorSession>();
  const catalogSession = shallowRef<CalculatorCatalogSession>();
  const calculationStats = ref<Record<string, readonly StatKey[]>>({});

  function clearActorLink() {
    linkedConfiguration.value = undefined;
    source.value = '';
  }

  function clearPendingTeam() {
    pendingTeam.value = undefined;
  }

  function clearSourceState() {
    pendingTeam.value = undefined;
    editor.value = undefined;
    linkedConfiguration.value = undefined;
    source.value = '';
  }

  function effectiveStats(name: string) {
    const linked = linkedConfiguration.value;
    if (linked?.accountId === account.account.id) return loadouts.effectiveStats(linked.accountId, linked.characterId, name);
    const definition = actor.value?.build?.character;
    const selected = definition?.identity.name === name ? calculationStats.value[definitionKey(definition)] : undefined;
    if (selected) return selected;
    const entry = account.account.characters.find(member => member.name === name);
    return entry ? loadouts.effectiveStats(account.account.id, entry.id, name) : defaultEffectiveStats(name);
  }

  function configurationAccount(link: TeamConfigurationRef) {
    if (link.accountId !== account.account.id) return;
    return link.presetId ? loadouts.loadouts.find(entry => entry.id === link.presetId
      && entry.accountId === link.accountId && entry.characterId === link.characterId)?.snapshot : account.account;
  }

  function openCharacters() {
    characterSource.value = !account.account.characters.length ? 'catalog' : source.value.startsWith('showcase:') ? 'showcase' : 'local';
    picker.value = 'character';
  }

  function openCharacterDetails() {
    if (!actor.value?.build) return;
    const linked = linkedConfiguration.value;
    const hasLinkedLocal = Boolean(
      !document.value?.baseline
      && linked
      && configurationAccount(linked)?.characters.some(entry => entry.id === linked.characterId && entry.build),
    );
    const draft = calculatorSnapshotDraft(account.account, actor.value.build, hasLinkedLocal ? linked!.characterId : undefined);
    editor.value = {
      characterId: draft.character.id,
      ...(hasLinkedLocal && linked!.presetId ? { presetId: linked!.presetId } : {}),
      snapshot: draft.account,
      linked: hasLinkedLocal,
    };
  }

  function chooseTeam(team?: SavedTeam) {
    picker.value = undefined;
    if (team?.id === selectedTeam.value?.id) return;
    const role = queryCharacter.value?.id;
    requestLeave(async () => {
      clearCalculation();
      if (!team) return;
      const read = bumpSourceRead();
      try {
        const parsed = projectSchema.parse(toRaw(team.project));
        const { project } = await syncProjectBuiltinDefinitions(parsed);
        if (read !== getSourceRead()) return;
        project.combatBaseline ??= { ...DEFAULT_COMBAT_BASELINE };
        project.buffs ??= [];
        if (project.timing) project.timing.autoExpand = false;
        const member = project.candidate.actors.find(entry => entry.build && entry.build.character.id === role);
        const identity = { id: team.id, name: team.name };
        if (member) {
          const record = project.timeline.find(entry => entry.actor === member.id && entry.damage);
          install({ kind: 'damage-calculator', team: identity, project, actorId: member.id, recordId: record?.id });
          if (record) void calculate();
        } else pendingTeam.value = { ...identity, project };
      } catch (cause) {
        if (read === getSourceRead()) showError(cause);
      }
    });
  }

  function chooseCharacter(id: string) {
    const team = selectedTeam.value;
    const roster = teamProject.value;
    picker.value = undefined;
    if (team && roster) {
      const member = roster.candidate.actors.find(entry => entry.id === id);
      if (!member?.build) { error.value = '该队员缺少计算配装。'; return; }
      if (actor.value?.id === id) return;
      try {
        const current = document.value ? prepareDocument() : undefined;
        if (document.value && !current) return;
        const project = current?.project ?? roster;
        const record = project.timeline.find(entry => entry.actor === id && entry.damage);
        install({ kind: 'damage-calculator', team: { id: team.id, name: team.name }, project, actorId: id, recordId: record?.id });
        if (record) void calculate();
      } catch (cause) { showError(cause); }
      return;
    }
    const kind = characterSource.value;
    if (kind !== 'catalog') requestLeave(() => { void loadSource(kind, id); });
  }

  function chooseCatalogCharacter(entry: { id: string; name: string }) {
    requestLeave(() => {
      const owner = account.account;
      const existing = owner.characters.find(member => {
        const identity = member.build?.character.id ?? member.showcase?.build.character.id;
        return identity ? identity === entry.id : member.name === entry.name;
      });
      const characterId = existing?.id ?? crypto.randomUUID();
      const snapshot = cloneAccount(owner);
      if (!existing) {
        snapshot.characters.push({ id: characterId, name: entry.name, attack: 0, weapon: '', equipment: {} });
      }
      catalogSession.value = { character: entry, characterId, snapshot, linked: Boolean(existing?.build) };
    });
  }

  async function loadSource(kind: 'local' | 'showcase', id: string) {
    const read = bumpSourceRead();
    const owner = account.account;
    const entry = owner.characters.find(member => member.id === id);
    if (!entry) return;
    try {
      if (kind === 'local' && !entry.build) {
        editor.value = { characterId: id, complete: true };
        return;
      }
      const next = await readCalculatorSource(owner, id, kind);
      if (read !== getSourceRead()) return;
      if (owner !== account.account) throw new Error('账号已切换，请重新选择。');
      startWithBuild(next.character.build!);
      source.value = kind + ':' + id;
      if (kind === 'local') linkedConfiguration.value = { accountId: owner.id, characterId: id, presetId: '' };
    } catch (cause) { if (read === getSourceRead()) showError(cause); }
  }

  async function useSavedConfiguration(characterId: string, presetId: string) {
    const session = editor.value;
    const current = document.value;
    const link = { accountId: account.account.id, characterId, presetId };
    const saved = configurationAccount(link);
    if (!saved) return;
    try {
      const { character: resolved } = await readCalculatorSource(saved, characterId, 'local');
      if (document.value !== current || configurationAccount(link) !== saved || !resolved.build) return;
      if (session?.complete) { startWithBuild(resolved.build); editor.value = undefined; }
      else applyBuild(resolved.build);
      if (!document.value?.baseline) {
        linkedConfiguration.value = link;
        source.value = 'local:' + characterId;
      }
    } catch (cause) { showError(cause); }
  }

  async function resolveSnapshotDraftBuild(draft: LocalAccount, snapshot: LocalAccount, characterId: string, owner: LocalAccount) {
    const build = await resolveDetachedSnapshotBuild(draft, snapshot, characterId, owner);
    if (owner !== account.account) throw new Error('编辑对象已变化，未保存。');
    return build;
  }

  async function saveSnapshotDraft(draft: LocalAccount, stats: readonly StatKey[]) {
    const session = editor.value;
    const snapshot = session?.snapshot;
    const owner = account.account;
    if (!snapshot) throw new Error('请重新打开角色详情。');
    const build = await resolveSnapshotDraftBuild(draft, snapshot, session.characterId, owner);
    if (session !== editor.value || owner !== account.account) throw new Error('编辑对象已变化，未保存。');
    applyBuild(build);
    calculationStats.value[definitionKey(build.character)] = [...stats];
    editor.value = undefined;
  }

  async function saveCatalogSnapshotDraft(draft: LocalAccount, stats: readonly StatKey[]) {
    const session = catalogSession.value;
    const owner = account.account;
    if (!session) throw new Error('请重新选择游戏角色。');
    const build = await resolveSnapshotDraftBuild(draft, session.snapshot, session.characterId, owner);
    if (session !== catalogSession.value || owner !== account.account) throw new Error('编辑对象已变化，未保存。');
    startWithBuild(build);
    calculationStats.value[definitionKey(build.character)] = [...stats];
    linkedConfiguration.value = undefined;
    source.value = '';
    catalogSession.value = undefined;
    picker.value = undefined;
  }

  async function useSavedCatalogConfiguration(characterId: string, presetId: string) {
    const current = document.value;
    const owner = account.account;
    const link = { accountId: owner.id, characterId, presetId };
    const saved = configurationAccount(link);
    if (!saved) return;
    try {
      const { character: resolved } = await readCalculatorSource(saved, characterId, 'local');
      if (document.value !== current || owner !== account.account || configurationAccount(link) !== saved || !resolved.build) return;
      startWithBuild(resolved.build);
      linkedConfiguration.value = link;
      source.value = 'local:' + characterId;
      catalogSession.value = undefined;
      picker.value = undefined;
    } catch (cause) { showError(cause); }
  }

  function startWithBuild(build: Build) {
    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.buffs = [];
    const actorId = addActorFromBuild(project, build);
    install({ kind: 'damage-calculator', project, actorId });
  }

  function applyBuild(build: Build) {
    const current = document.value;
    if (!current) return;
    if (fileSignature(actor.value?.build) === fileSignature(build)) return;
    linkedConfiguration.value = undefined;
    const { project } = current;
    const actors = project.candidate.actors.map(member => member.id === current.actorId ? { ...member, build } : member);
    let nextProject = { ...project, candidate: { ...project.candidate, actors } };
    if (!current.baseline && damage.value.hit.hitId) {
      const timeMs = Math.round(hitTime.value * 1000);
      const ownerId = hitOwner.value?.id ?? current.actorId;
      const reconciled = reconcileCalculatorHitState(nextProject, ownerId, damage.value, timeMs, current.recordId);
      nextProject = reconciled.project;
      damage.value = reconciled.damage;
    }
    document.value = { ...current, project: nextProject };
    if (selectedLabel.value) void calculate();
  }

  return {
    source,
    characterSource,
    sourceChoices,
    selectedTeam,
    teamProject,
    linkedConfiguration,
    editor,
    catalogSession,
    clearActorLink,
    clearPendingTeam,
    clearSourceState,
    effectiveStats,
    openCharacters,
    openCharacterDetails,
    chooseTeam,
    chooseCharacter,
    chooseCatalogCharacter,
    useSavedConfiguration,
    saveSnapshotDraft,
    saveCatalogSnapshotDraft,
    useSavedCatalogConfiguration,
    applyBuild,
  };
}
