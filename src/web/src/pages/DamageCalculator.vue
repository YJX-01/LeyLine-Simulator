<script setup lang="ts">
import { resolveEquipmentPanel } from '@leyline/engine';
import {
  createTalentRankReader,
  damageCalculatorSchema,
  definitionKey,
  findBuildHit,
  isTransformative,
  projectSchema,
  putHitFact,
  subjectFacts,
  type AttributePanel,
  type ArtifactSetDefinition,
  type AxisResponse,
  type Build,
  type CharacterDefinition,
  type DamageCalculatorDocument,
  type DamageRequest,
  type DamageResult,
  type Enemy,
  type StatKey,
  type WeaponDefinition,
} from '@leyline/schema';
import { APP_VERSION } from '@leyline/schema/version';
import { getArtifactSet, getCharacter, getReactionCalculationBundle, getWeapon, stellarSwirlCoefficients } from '@leyline/game-data';
import { computed, defineAsyncComponent, onDeactivated, ref, shallowRef, toRaw, watch, watchEffect } from 'vue';
import { cloneAccount, type AccountArtifact, type AccountCharacter, type LocalAccount } from '../domain/account/account';
import { physicalArtifact } from '../domain/account/build-snapshot';
import { defaultEffectiveStats, equipmentConfigurationLabel } from '../domain/account/character-loadout-name';
import { buildRollBasis } from '../domain/account/effective-roll-basis';
import { teamArtifactEntries, type TeamConfigurationRef } from '../domain/account/team-members';
import { applyCalculatorBuffs, buffDisplayName, calculatorBuffChoices, type CalculatorBuff } from '../domain/calculator/buffs';
import {
  calculatorIntervals,
  calculatorMainPageFactKeys,
  missingCalculatorPresets,
  selectionFacts,
} from '../domain/calculator/conditions';
import { calculatorSnapshotDraft, characterCalculationSignature, readCalculatorSource, reconcileCalculatorHitState } from '../domain/calculator/damage-calculator';
import { emptyDamageRequest, prepareCalculatorDocument } from '../domain/calculator/document';
import { calculatorBuffReadouts } from '../domain/calculator/factors';
import { calculatorHitChoices, type CalculatorHitChoice } from '../domain/calculator/hits';
import {
  buildCalculatorFactFields,
  defaultTransformativeElement,
  formatCalculatorUnavailable,
  radianceLabels,
} from '../domain/calculator/presentation';
import { buffOriginTone } from '../domain/calculator/tones';
import { DocumentReadError } from '../domain/shared/content-document';
import { downloadJsonText } from '../domain/shared/download';
import { fileSignature } from '../domain/shared/file-signature';
import { stripRichText } from '../domain/shared/rich-text';
import { damageFamilyLabel } from '../domain/shared/workbench-labels';
import {
  addActorFromBuild,
  addSingleContributorReaction,
  defaultEnemy,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../domain/workbench/real-project';
import { createEmptyProject } from '../domain/workbench/workbench-project';
import { useAccountStore } from '../stores/account';
import { useCalculatorSessionStore } from '../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import type { SavedTeam } from '../stores/saved-teams';
import { useCalculatorEvaluation } from '../composables/use-calculator-evaluation';
import { useCalculatorHitConditions } from '../composables/use-calculator-hit-conditions';
import { useCalculatorPersistence } from '../composables/use-calculator-persistence';
import CalculatorBasicsSection from '../components/CalculatorBasicsSection.vue';
import CalculatorBuffPicker from '../components/CalculatorBuffPicker.vue';
import CalculatorBuildSection from '../components/CalculatorBuildSection.vue';
import CalculatorDamagePicker from '../components/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../components/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../components/CalculatorHitConditions.vue';
import CalculatorResultSection from '../components/CalculatorResultSection.vue';
import CharacterCatalogBrowser from '../components/CharacterCatalogBrowser.vue';
import ChoiceGroup from '../components/ChoiceGroup.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog.vue';
import WorkbenchDialog from '../components/WorkbenchDialog.vue';

const SavedDamageList = defineAsyncComponent(() => import('../components/SavedDamageList.vue'));
const TeamLibrary = defineAsyncComponent(() => import('./TeamLibrary.vue'));
const CharacterSelectionDialog = defineAsyncComponent(() => import('../components/CharacterSelectionDialog.vue'));
const ArtifactDetail = defineAsyncComponent(() => import('./ArtifactDetail.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('./CharacterDetailDialog.vue'));

const account = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const document = shallowRef<DamageCalculatorDocument>();
const {
  working,
  criticalResult,
  expectedResult,
  baselineCriticalResult,
  baselineExpectedResult,
  result,
  disposeWorker,
  invalidate,
  waitForCalculation,
  isCalculating,
  evaluate,
} = useCalculatorEvaluation();

const error = ref('');
const unreadDocument = ref('');
const file = ref<HTMLInputElement>();
const source = ref('');
const basicsExpanded = ref(true);
const resultExpanded = ref(true);
const buildExpanded = ref(true);
const inspectedArtifact = shallowRef<AccountArtifact>();
const picker = ref<'team' | 'character' | 'candidate' | 'damage' | 'buff' | 'list'>();
const characterSource = ref<'local' | 'showcase' | 'catalog'>('local');
const sourceChoices = computed(() => [
  { value: 'local', label: '本地' },
  ...(account.account.characters.some(entry => entry.showcase) ? [{ value: 'showcase', label: '展柜' }] : []),
  { value: 'catalog', label: '游戏目录' },
]);
const pendingTeam = shallowRef<Pick<SavedTeam, 'id' | 'name' | 'project'>>();
const selectedTeam = computed(() => document.value?.team ?? pendingTeam.value);
const teamProject = computed(() => document.value?.team ? document.value.project : pendingTeam.value?.project);
const linkedConfiguration = shallowRef<TeamConfigurationRef>();
const editor = shallowRef<{ characterId: string; presetId?: string; complete?: boolean; snapshot?: LocalAccount; linked?: boolean }>();
const editorDialog = ref<InstanceType<typeof CharacterDetailDialog>>();
const catalogSession = shallowRef<{
  character: { id: string; name: string };
  characterId: string;
  snapshot: LocalAccount;
  linked: boolean;
}>();
const catalogEditor = ref<InstanceType<typeof CharacterDetailDialog>>();

const damage = ref<DamageRequest>(emptyDamageRequest());
const enemy = ref(defaultEnemy(100));
const hitTime = ref(0);

const actor = computed(() => document.value?.project.candidate.actors.find(entry => entry.id === document.value!.actorId));
const hitOwner = computed(() => {
  const record = document.value?.project.timeline.find(entry => entry.id === document.value?.recordId);
  return record ? document.value?.project.candidate.actors.find(entry => entry.id === record.actor) : actor.value;
});
const character = computed<AccountCharacter | undefined>(() => actor.value?.build ? {
  id: actor.value.id,
  name: actor.value.build.character.identity.name,
  attack: 0,
  weapon: actor.value.build.weapon?.name ?? '',
  equipment: {},
  build: actor.value.build,
} : undefined);
const queryCharacter = computed(() => hitOwner.value?.build?.character);
const roleName = computed(() => queryCharacter.value?.identity.name);

const latestBuiltinCharacters = shallowRef<Record<string, CharacterDefinition>>({});
const latestBuiltinWeapons = shallowRef<Record<string, WeaponDefinition>>({});
const latestBuiltinSets = shallowRef<Record<string, ArtifactSetDefinition>>({});

function syncLatestBuiltins<T extends { id: string; namespace?: string; origin?: string }>(
  entities: readonly (T | null | undefined)[],
  store: { value: Record<string, T> },
  load: (id: string) => Promise<T>,
) {
  for (const entity of entities) {
    if (!entity || (entity.origin !== undefined && entity.origin !== 'builtin') || entity.namespace !== 'builtin') continue;
    if (Object.hasOwn(store.value, entity.id)) continue;
    const id = entity.id;
    void load(id).then(latest => {
      if (Object.hasOwn(store.value, id)) return;
      store.value = { ...store.value, [id]: latest };
    }, () => {});
  }
}

watch(() => [
  queryCharacter.value,
  actor.value?.build,
  ...(document.value?.project.candidate.actors ?? []).map(entry => entry.build),
] as const, () => {
  const actorBuilds = (document.value?.project.candidate.actors ?? []).flatMap(entry => (entry.build ? [entry.build] : []));
  syncLatestBuiltins(
    [queryCharacter.value, actor.value?.build?.character, ...actorBuilds.map(build => build.character)],
    latestBuiltinCharacters,
    getCharacter,
  );
  syncLatestBuiltins(
    [actor.value?.build?.weapon, ...actorBuilds.map(build => build.weapon)],
    latestBuiltinWeapons,
    getWeapon,
  );
  syncLatestBuiltins(
    [...(actor.value?.build?.sets ?? []), ...actorBuilds.flatMap(build => build.sets)],
    latestBuiltinSets,
    getArtifactSet,
  );
}, { immediate: true });

const activeCalculatorDisplay = computed(() => {
  const char = queryCharacter.value;
  if (!char) return undefined;
  if (char.origin === 'builtin' && char.namespace === 'builtin' && Object.hasOwn(latestBuiltinCharacters.value, char.id)) {
    return latestBuiltinCharacters.value[char.id]?.metadata.calculator ?? char.metadata.calculator;
  }
  return char.metadata.calculator;
});
const builtinUpdateInfo = computed(() => {
  if (document.value?.baseline) return undefined;
  const char = actor.value?.build?.character;
  if (!char || char.origin !== 'builtin' || char.namespace !== 'builtin') return undefined;
  const latest = latestBuiltinCharacters.value[char.id];
  if (!latest || characterCalculationSignature(latest) === characterCalculationSignature(char)) return undefined;
  return { name: char.identity.name };
});

const skill = computed(() => findBuildHit(hitOwner.value?.build, damage.value.hit)?.talent);
const selectedBinding = computed(() => findBuildHit(hitOwner.value?.build, damage.value.hit));
const selectedHit = computed(() => selectedBinding.value?.hit);
const hitInputs = computed(() => (skill.value?.inputs ?? []).filter(input => input.usage !== 'healing'));
const selectedOutput = computed(() => Object.values(selectedHit.value?.damage ?? {})[0]);
const hitFacts = computed(() => selectedBinding.value ? selectionFacts(selectedOutput.value?.predicate, selectedBinding.value.entity.calculation.bundle) : []);
const hitChoices = computed(() => queryCharacter.value && document.value ? calculatorHitChoices(
  queryCharacter.value,
  hitOwner.value?.build,
  createTalentRankReader(document.value.project.candidate.actors),
  activeCalculatorDisplay.value,
  document.value.project.candidate.actors,
  hitOwner.value?.id,
) : []);
const selectedChoice = computed(() => hitChoices.value.find(choice => choice.ref.definition.group === damage.value.hit.definition.group
  && choice.ref.definition.namespace === damage.value.hit.definition.namespace
  && choice.ref.definition.id === damage.value.hit.definition.id && choice.hitId === damage.value.hit.hitId));
const standalone = computed(() => !damage.value.hit.hitId
  ? document.value?.project.timeline.find(row => row.id === document.value?.recordId)?.reactionEvent
  : undefined);
const hasDamageCard = computed(() => Boolean(selectedChoice.value || standalone.value));
const editableStandaloneCrit = computed(() => standalone.value?.contributors.length === 1 && !standalone.value.jointCrit);
const selectedLabel = computed(() => {
  if (standalone.value) return damageFamilyLabel(standalone.value.family);
  const row = selectedChoice.value;
  if (!row) return '';
  const name = row.alias && row.alias !== row.name ? row.alias + '（' + row.name + '）' : row.name;
  return row.code + ' ' + name;
});

const criticalPoint = computed(() => criticalResult.value?.points.find(entry => entry.id === document.value?.recordId));
const expectedPoint = computed(() => expectedResult.value?.points.find(entry => entry.id === document.value?.recordId));
const point = computed(() => criticalPoint.value ?? expectedPoint.value);
const baselineCriticalPoint = computed(() => baselineCriticalResult.value?.points.find(entry => entry.id === document.value?.recordId));
const baselineExpectedPoint = computed(() => baselineExpectedResult.value?.points.find(entry => entry.id === document.value?.recordId));
const criticalDelta = computed(() => criticalPoint.value?.value != null && baselineCriticalPoint.value?.value != null
  ? criticalPoint.value.value - baselineCriticalPoint.value.value : undefined);
const expectedDelta = computed(() => expectedPoint.value?.value != null && baselineExpectedPoint.value?.value != null
  ? expectedPoint.value.value - baselineExpectedPoint.value.value : undefined);

const intervals = computed(() => document.value && hitOwner.value
  ? calculatorIntervals(document.value.project, hitOwner.value.id, Math.round(hitTime.value * 1000), document.value.recordId)
  : {});
const actorNames = computed(() => {
  const map = new Map<string, string>();
  for (const member of document.value?.project.candidate.actors ?? []) {
    map.set(member.id, member.build?.character.identity.name ?? member.name ?? member.id);
  }
  return map;
});
const rawBuffs = computed(() => document.value && hitOwner.value ? calculatorBuffChoices(
  document.value.project,
  hitOwner.value.id,
  damage.value,
  Math.round(hitTime.value * 1000),
  document.value.recordId,
  intervals.value,
) : []);
const buffs = computed<CalculatorBuff[]>(() => {
  const actorBuilds = new Map<string, Build>();
  for (const entry of document.value?.project.candidate.actors ?? []) {
    if (entry.build) actorBuilds.set(entry.id, entry.build);
  }
  const chars = latestBuiltinCharacters.value;
  const weapons = latestBuiltinWeapons.value;
  const sets = latestBuiltinSets.value;
  return rawBuffs.value.map(buff => {
    const ownerBuild = actorBuilds.get(buff.ownerId);
    if (!ownerBuild) return buff;
    let latestCard: { alias?: string; code?: string; note?: string } | undefined;
    if (buff.category === 'character') {
      const char = ownerBuild.character;
      if (char.origin === 'builtin' && char.namespace === 'builtin') {
        latestCard = chars[char.id]?.metadata.calculator?.buffs?.[buff.effect.id];
      }
    } else if (buff.category === 'weapon') {
      const weapon = ownerBuild.weapon;
      if (weapon?.namespace === 'builtin') {
        latestCard = weapons[weapon.id]?.metadata.calculator?.buffs?.[buff.effect.id];
      }
    } else if (buff.category === 'artifact') {
      for (const set of ownerBuild.sets) {
        if (set.namespace !== 'builtin') continue;
        latestCard = sets[set.id]?.metadata.calculator?.buffs?.[buff.effect.id];
        if (latestCard) break;
      }
    }
    if (!latestCard) return buff;
    return {
      ...buff,
      alias: latestCard.alias ?? buff.alias,
      code: latestCard.code ?? buff.code,
      intro: latestCard.note ?? buff.intro,
    };
  });
});
const buffIcons = computed(() => {
  const values = calculatorBuffReadouts(point.value?.real, buffs.value);
  return buffs.value.filter(buff => buff.checked).map(buff => {
    const detailText = buff.intro || buff.autoNote || buff.description;
    return {
      id: buff.id,
      icon: buff.icon,
      tone: buffOriginTone(buff),
      label: [buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' '),
      rows: values.get(buff.id) ?? [],
    };
  });
});
const mainPageFactKeys = computed(() => calculatorMainPageFactKeys(selectedBinding.value, hitOwner.value?.build?.constellation ?? 0));
const factFields = computed(() => buildCalculatorFactFields({
  project: document.value?.project,
  selectedBinding: selectedBinding.value,
  hitOwner: hitOwner.value,
  damage: damage.value,
  hitTimeMs: Math.round(hitTime.value * 1000),
  recordId: document.value?.recordId,
  buffs: buffs.value,
  mainPageFactKeys: mainPageFactKeys.value,
}));

const {
  reactionType,
  infusionChoices,
  partyInfusion,
  personalInfusionSpec,
  personalInfusion,
  radianceSpec,
  radianceMode,
  absorbedElement,
  hitElement,
  reactionChoices,
  extraEventFields,
  hasCoordinatedDealer,
  coordinatedDealerId,
  hasHitConditions,
  stellarStage,
  setReactionElement,
  setStellarStage,
  setInput,
  setExtraEventField,
  setCoordinatedDealer,
  setHitOrdinal,
} = useCalculatorHitConditions({
  document,
  damage,
  hitTime,
  hitOwner,
  selectedBinding,
  selectedHit,
  selectedChoice,
  hitInputs,
  standalone,
  onCalculate: () => { void calculate(); },
});

const radianceStatus = computed(() => {
  if (!result.value || !radianceSpec.value) return;
  const fact = point.value?.real?.structured?.trace.find(node => node.nodeId === 'radiance'
    && node.state === 'known' && node.value?.kind === 'enum');
  if (fact?.value?.kind !== 'enum') return undefined;
  if (fact.value.value === 'none' && radianceSpec.value.validOptions.includes('none')) return undefined;
  return radianceLabels[fact.value.value];
});

const candidateBuild = computed(() => actor.value?.build);
const equipmentPanel = computed(() => candidateBuild.value && resolveEquipmentPanel(candidateBuild.value));
const candidatePanel = computed(() => {
  if (hitOwner.value?.id === actor.value?.id && point.value?.real) return point.value.real.panel;
  return equipmentPanel.value;
});
const actorPanels = computed(() => {
  const map = new Map<string, AttributePanel>();
  for (const entry of document.value?.project.candidate.actors ?? []) {
    if (entry.id === hitOwner.value?.id && point.value?.real?.panel) {
      map.set(entry.id, point.value.real.panel);
    } else if (entry.id === actor.value?.id && equipmentPanel.value) {
      map.set(entry.id, equipmentPanel.value);
    } else if (entry.build) {
      map.set(entry.id, resolveEquipmentPanel(entry.build));
    }
  }
  return map;
});
const buildsByActorId = computed(() => {
  const map = new Map<string, Build>();
  for (const entry of document.value?.project.candidate.actors ?? []) {
    if (entry.build) map.set(entry.id, entry.build);
  }
  return map;
});
const unavailable = (assessment: AxisResponse['result'] | undefined, record: typeof point.value) =>
  formatCalculatorUnavailable(assessment, record, {
    actors: document.value?.project.candidate.actors ?? [],
    factFields: factFields.value,
  });

const entries = computed(() => teamArtifactEntries(actor.value?.build, account.account));
const basis = computed(() => buildRollBasis(actor.value?.build));
const calculationStats = ref<Record<string, readonly StatKey[]>>({});
function effectiveStats(name: string) {
  const linked = linkedConfiguration.value;
  if (linked?.accountId === account.account.id) return loadouts.effectiveStats(linked.accountId, linked.characterId, name);
  const definition = actor.value?.build?.character;
  const selected = definition?.identity.name === name ? calculationStats.value[definitionKey(definition)] : undefined;
  if (selected) return selected;
  const entry = account.account.characters.find(member => member.name === name);
  return entry ? loadouts.effectiveStats(account.account.id, entry.id, name) : defaultEffectiveStats(name);
}
const configurationName = computed(() => {
  const build = actor.value?.build;
  return build && equipmentConfigurationLabel(entries.value.flatMap(entry => entry.item ?? []), effectiveStats(build.character.identity.name), build.sets, basis.value, build.weapon?.name ?? '未配武器');
});

watch(document, invalidate, { flush: 'sync' });
watch([damage, enemy, hitTime], invalidate, { deep: true, flush: 'sync' });

const {
  listed,
  savingDamage,
  contentReview,
  documentSignature,
  signature,
  dirty,
  discardOpen,
  requestLeave,
  cancelDiscard,
  discardChanges,
  saveAndLeave,
  markReset,
  markSaved,
  bumpSourceRead,
  getSourceRead,
  clearListedIfMatch,
  exportMetadata,
  importMetadata,
  reviewContent,
  applyContent,
  save,
  saveDamage,
  reopenDamage,
  openFile,
} = useCalculatorPersistence({
  accountId: computed(() => account.account.id),
  document,
  damage,
  enemy,
  hitTime,
  actor,
  roleName,
  selectedLabel,
  standalone,
  result,
  criticalPoint,
  expectedPoint,
  error,
  prepareDocument,
  install,
  calculate,
  waitForCalculation,
  isCalculating,
  showError,
  closePicker: () => { picker.value = undefined; },
});

function showError(cause: unknown) {
  unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
  error.value = cause instanceof Error ? cause.message : '计算未完成。';
}

function prepareDocument() {
  const current = document.value;
  if (!current) return undefined;
  return prepareCalculatorDocument({
    document: current,
    damage: damage.value,
    enemy: enemy.value,
    hitTimeSec: hitTime.value,
    hitOwner: hitOwner.value,
    hitInputs: hitInputs.value,
    selectedHit: selectedHit.value,
    skill: skill.value,
    standalone: standalone.value,
    editableStandaloneCrit: editableStandaloneCrit.value,
  });
}

function install(next: DamageCalculatorDocument, saved = false) {
  unreadDocument.value = '';
  let parsed = damageCalculatorSchema.parse(next);
  let record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
  if (!parsed.baseline && record?.damage) {
    const reconciled = reconcileCalculatorHitState(parsed.project, record.actor, record.damage, record.timeMs, record.id);
    parsed = { ...parsed, project: reconciled.project };
    record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
  }
  const keepsActor = !saved && parsed.project.id === document.value?.project.id && parsed.actorId === document.value.actorId
    && fileSignature(parsed.project.candidate.actors.find(member => member.id === parsed.actorId)?.build) === fileSignature(actor.value?.build);
  if (!keepsActor) { linkedConfiguration.value = undefined; source.value = ''; }
  markReset(false);
  invalidate();
  pendingTeam.value = undefined;
  document.value = parsed;
  damage.value = record?.damage ? JSON.parse(JSON.stringify(record.damage)) : emptyDamageRequest();
  if (record?.reactionEvent) {
    const reaction = structuredClone(toRaw(record.reactionEvent));
    const contributor = reaction.contributors.length === 1 && !reaction.jointCrit ? reaction.contributors[0] : undefined;
    const crit = isTransformative(reaction.family) ? contributor?.crit ?? 'noncritical' : contributor?.crit ?? null;
    damage.value = { ...damage.value, crit, facts: reaction.facts, effectApplications: reaction.effectApplications };
  }
  hitTime.value = (record?.timeMs ?? 0) / 1000;
  enemy.value = parsed.project.enemy ? JSON.parse(JSON.stringify(parsed.project.enemy)) : defaultEnemy(100);
  error.value = '';
  markSaved(saved);
}

function clearCalculation() {
  markReset(false);
  invalidate();
  pendingTeam.value = undefined;
  document.value = undefined;
  damage.value = emptyDamageRequest();
  enemy.value = defaultEnemy(100);
  hitTime.value = 0;
  editor.value = undefined;
  linkedConfiguration.value = undefined;
  error.value = '';
  source.value = '';
}

function newCalculation() { requestLeave(clearCalculation); }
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
  requestLeave(() => {
    clearCalculation();
    if (!team) return;
    const project = projectSchema.parse(toRaw(team.project));
    const member = project.candidate.actors.find(entry => entry.build && entry.build.character.id === role);
    const identity = { id: team.id, name: team.name };
    if (member) {
      const record = project.timeline.find(entry => entry.actor === member.id && entry.damage);
      install({ schemaVersion: APP_VERSION, kind: 'damage-calculator', team: identity, project, actorId: member.id, recordId: record?.id });
      if (record) void calculate();
    } else pendingTeam.value = { ...identity, project };
  });
}

function chooseCharacter(id: string) {
  const team = selectedTeam.value, roster = teamProject.value;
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
      install({ schemaVersion: APP_VERSION, kind: 'damage-calculator', team: { id: team.id, name: team.name }, project, actorId: id, recordId: record?.id });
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

function selectDamage(choice: CalculatorHitChoice) {
  if (!choice.available) return;
  picker.value = undefined;
  if (JSON.stringify(damage.value.hit) === JSON.stringify(choice.ref) && selectedChoice.value) {
    if (!result.value && !working.value) void calculate();
    return;
  }
  const previousInputs = hitInputs.value;
  const previousSkill = skill.value?.id;
  const previousReaction = reactionType.value;
  const draft: DamageRequest = standalone.value ? emptyDamageRequest() : JSON.parse(JSON.stringify(damage.value));
  draft.hit = choice.ref;
  delete draft.capture;
  delete draft.hitOrdinal;
  if (previousSkill !== choice.skillId) {
    const priorFacts = subjectFacts(draft.facts, { kind: 'event' });
    if (priorFacts) for (const input of previousInputs) delete priorFacts[input.id];
  }
  const current = document.value;
  const owner = hitOwner.value;
  if (current && owner && !current.baseline) {
    const nextHit = findBuildHit(owner.build, choice.ref);
    if (nextHit?.hit.critical === 'always') draft.crit = 'critical';
    const timeMs = Math.round(hitTime.value * 1000);
    const reconciled = reconcileCalculatorHitState(current.project, owner.id, draft, timeMs, current.recordId);
    damage.value = reconciled.damage;
    document.value = { ...current, project: reconciled.project };
    if (previousReaction && !reactionChoices.value.some(kind => kind === previousReaction)) {
      damage.value.reaction = 'none';
    }
  } else {
    damage.value = draft;
  }
  void calculate();
}

async function selectReaction(family: SingleContributorReaction) {
  const current = document.value, owner = hitOwner.value?.id;
  if (!current || !owner || current.baseline) return;
  if (standalone.value?.family === family) { picker.value = undefined; return; }
  const element = isTransformative(family)
    ? defaultTransformativeElement(current.project.candidate.actors, family)
    : family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[family];
  try {
    const before = signature(), rules = current.project.reactionRules ?? await getReactionCalculationBundle();
    if (before !== signature()) return;
    const next = prepareDocument()!;
    next.recordId = addSingleContributorReaction(
      next.project,
      owner,
      family,
      element,
      Math.round(hitTime.value * 1000),
      rules,
      next.recordId,
      family === 'stellar-swirl' ? stellarSwirlCoefficients.initialAnemo : undefined,
    );
    install(next);
    picker.value = undefined;
    await calculate();
  } catch (cause) { showError(cause); }
}

function applyBuffs(changes: Map<string, boolean>, draft: DamageRequest) {
  if (!document.value || document.value.baseline) return;
  try {
    const next = applyCalculatorBuffs(document.value.project, draft, buffs.value, changes, Math.round(hitTime.value * 1000), document.value.recordId);
    if (next.project !== document.value.project) document.value = { ...document.value, project: next.project };
    damage.value = { ...draft, effectApplications: next.applications };
    picker.value = undefined;
    if (selectedLabel.value) void calculate();
  } catch (cause) { showError(cause); }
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

function configurationAccount(link: TeamConfigurationRef) {
  if (link.accountId !== account.account.id) return;
  return link.presetId ? loadouts.loadouts.find(entry => entry.id === link.presetId
    && entry.accountId === link.accountId && entry.characterId === link.characterId)?.snapshot : account.account;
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
  const { character: resolved } = await readCalculatorSource(draft, characterId, 'local');
  if (owner !== account.account) throw new Error('编辑对象已变化，未保存。');
  const build = resolved.build!;
  const before = snapshot.characters.find(entry => entry.id === characterId);
  build.artifacts = build.artifacts.map(piece => {
    const previous = before?.build?.artifacts.find(artifact => artifact.slot === piece.slot);
    const initialItem = snapshot.artifacts.find(item => item.id === before?.equipment[piece.slot]);
    const currentItem = owner.artifacts.find(item => item.id === piece.id);
    if (piece.id === initialItem?.id && previous && fileSignature(initialItem.real) === fileSignature(physicalArtifact(piece))) return previous;
    return fileSignature(currentItem?.real) === fileSignature(physicalArtifact(piece)) ? piece : { ...piece, inventory: null };
  });
  return build;
}

async function saveSnapshotDraft(draft: LocalAccount, stats: readonly StatKey[]) {
  const session = editor.value, snapshot = session?.snapshot, owner = account.account;
  if (!snapshot) throw new Error('请重新打开角色详情。');
  const build = await resolveSnapshotDraftBuild(draft, snapshot, session.characterId, owner);
  if (session !== editor.value || owner !== account.account) throw new Error('编辑对象已变化，未保存。');
  applyBuild(build);
  calculationStats.value[definitionKey(build.character)] = [...stats];
  editor.value = undefined;
}

async function saveCatalogSnapshotDraft(draft: LocalAccount, stats: readonly StatKey[]) {
  const session = catalogSession.value, owner = account.account;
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
  const actorId = addActorFromBuild(project, build);
  install({ schemaVersion: APP_VERSION, kind: 'damage-calculator', project, actorId });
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

const calculatorSession = useCalculatorSessionStore();
function prepareSessionDocument(): DamageCalculatorDocument | undefined {
  const current = document.value;
  if (!current) return undefined;
  const clonedDocument: DamageCalculatorDocument = {
    ...current,
    project: {
      ...current.project,
      timeline: current.project.timeline.map(entry => ({ ...entry })),
    },
  };
  return prepareCalculatorDocument({
    document: clonedDocument,
    damage: JSON.parse(JSON.stringify(damage.value)) as DamageRequest,
    enemy: JSON.parse(JSON.stringify(enemy.value)) as Enemy,
    hitTimeSec: hitTime.value,
    hitOwner: hitOwner.value,
    hitInputs: hitInputs.value,
    selectedHit: selectedHit.value,
    skill: skill.value,
    standalone: standalone.value,
    editableStandaloneCrit: editableStandaloneCrit.value,
  });
}

watchEffect(() => {
  const current = document.value;
  if (!current) {
    calculatorSession.clear();
    return;
  }
  let prepared = current;
  try {
    prepared = prepareSessionDocument() ?? current;
  } catch {
    /* keep latest valid document snapshot */
  }
  calculatorSession.publish({
    accountId: account.account.id,
    document: prepared,
    selectedLabel: selectedLabel.value,
    roleName: roleName.value,
    teamName: selectedTeam.value?.name,
    standalone: standalone.value,
    buffs: buffs.value,
    criticalPoint: criticalPoint.value,
    expectedPoint: expectedPoint.value,
    baselineCriticalPoint: baselineCriticalPoint.value,
    baselineExpectedPoint: baselineExpectedPoint.value,
    working: working.value,
    effectiveStats: effectiveStats(character.value?.name ?? ''),
    linkedConfiguration: linkedConfiguration.value,
    applyBuild,
  });
});

async function calculate() {
  error.value = '';
  try {
    const next = prepareDocument();
    if (!next) return;
    if (!next.recordId) throw new Error('请选择伤害。');
    if (JSON.stringify(next) !== documentSignature.value) document.value = next;
    await evaluate(next, {
      onMissingPresets: missing => {
        const owner = hitOwner.value?.id;
        if (!owner || next.baseline) return undefined;
        const presets = missingCalculatorPresets(damage.value.facts, factFields.value, missing, owner);
        if (!presets.length) return undefined;
        const draft: DamageRequest = JSON.parse(JSON.stringify(damage.value));
        for (const preset of presets) putHitFact(draft.facts ??= [], preset.subject, preset.key, preset.value, 'preset');
        damage.value = draft;
        return calculate();
      },
      onError: message => { error.value = message; },
      onException: showError,
    });
  } catch (cause) { disposeWorker(); showError(cause); }
}

async function pinBaseline() {
  if (!document.value?.recordId || point.value?.value == null) return;
  document.value = { ...document.value, baseline: projectSchema.parse(document.value.project) };
  await calculate();
}
function endComparison() {
  if (!document.value) return;
  document.value = { ...document.value, baseline: undefined };
  if (document.value.recordId) void calculate();
}
function switchActor(id: string) {
  picker.value = undefined;
  if (document.value && id !== document.value.actorId) document.value = { ...document.value, actorId: id };
}
function closeTransientDialogs() {
  picker.value = undefined;
  inspectedArtifact.value = undefined;
  contentReview.value = undefined;
}
function leaveCalculator(action: () => void) {
  const proceed = () => { closeTransientDialogs(); action(); };
  if (catalogEditor.value) catalogEditor.value.requestLeave(() => { catalogSession.value = undefined; proceed(); });
  else if (editorDialog.value) editorDialog.value.requestLeave(() => { editor.value = undefined; proceed(); });
  else proceed();
}
onDeactivated(closeTransientDialogs);
defineExpose({ requestLeave: leaveCalculator });
</script>

<template>
  <section class="damage-calculator panel library-page" aria-label="伤害计算">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar damage-toolbar">
      <button type="button" class="ui-action soft" data-accent="hydro" aria-haspopup="dialog" @click="picker = 'list'">伤害列表</button>
      <button type="button" class="ui-action" data-accent="anemo" :disabled="!selectedLabel || savingDamage || (listed?.signature === signature() && listed?.accountId === account.account.id)" @click="saveDamage">保存伤害</button>
    </header>
    <CalculatorBasicsSection
      :expanded="basicsExpanded"
      :disabled="!!document?.baseline"
      :selected-team="selectedTeam"
      :team-project="teamProject"
      :character="character"
      :configuration-name="configurationName"
      :entries="entries"
      :basis="basis"
      :effective-stats="effectiveStats(character?.name ?? '')"
      :query-character="queryCharacter"
      :damage-hit-id="damage.hit.hitId"
      :has-damage-card="hasDamageCard"
      :selected-choice="selectedChoice"
      :standalone="standalone"
      :reaction-rules="document?.project.reactionRules"
      :editable-standalone-crit="editableStandaloneCrit"
      :buff-icons="buffIcons"
      @toggle-expanded="basicsExpanded = !basicsExpanded"
      @pick-team="picker = 'team'"
      @open-character-details="openCharacterDetails"
      @open-characters="openCharacters"
      @pick-damage="picker = 'damage'"
      @pick-buff="picker = 'buff'"
    />
    <p v-if="error" role="alert">{{ error }}</p>
    <details v-if="error && unreadDocument"><summary>查看未能计算的文件原文</summary>
      <button class="ui-action" @click="downloadJsonText(unreadDocument, '计算文件原文.json')">另存原文</button>
      <pre>{{ unreadDocument }}</pre>
    </details>
    <CalculatorResultSection
      :expanded="resultExpanded"
      :working="working"
      :has-baseline="!!document?.baseline"
      :selected-label="selectedLabel"
      :result="result"
      :critical-result="criticalResult"
      :expected-result="expectedResult"
      :baseline-critical-result="baselineCriticalResult"
      :baseline-expected-result="baselineExpectedResult"
      :point="point"
      :critical-point="criticalPoint"
      :expected-point="expectedPoint"
      :baseline-critical-point="baselineCriticalPoint"
      :baseline-expected-point="baselineExpectedPoint"
      :critical-delta="criticalDelta"
      :expected-delta="expectedDelta"
      :radiance-status="radianceStatus"
      :team-requirement="selectedChoice?.teamRequirement"
      :builtin-update-info="builtinUpdateInfo"
      :guaranteed-crit="!standalone && selectedHit?.critical === 'always'"
      :damage="damage"
      :buffs="buffs"
      :build="hitOwner?.build"
      :actors="document?.project.candidate.actors"
      :format-unavailable="unavailable"
      @toggle-expanded="resultExpanded = !resultExpanded"
      @pin-baseline="pinBaseline"
      @end-comparison="endComparison"
      @calculate="calculate"
      @review-content="reviewContent"
    />
    <CalculatorHitConditions
      :visible="hasHitConditions"
      :disabled="!!document?.baseline"
      :damage="damage"
      :selected-hit="selectedHit"
      :infusion-choices="infusionChoices"
      :personal-infusion-spec="personalInfusionSpec"
      :radiance-spec="radianceSpec"
      :standalone="standalone"
      :stellar-stage="stellarStage"
      :has-selected-choice="!!selectedChoice"
      :reaction-choices="reactionChoices"
      :hit-inputs="hitInputs"
      :extra-event-fields="extraEventFields"
      :has-coordinated-dealer="hasCoordinatedDealer"
      :coordinated-dealer-id="coordinatedDealerId"
      :actors="document?.project.candidate.actors"
      :constellation="hitOwner?.build?.constellation ?? 0"
      :query-facts="queryCharacter?.metadata.facts"
      v-model:party-infusion="partyInfusion"
      v-model:personal-infusion="personalInfusion"
      v-model:absorbed-element="absorbedElement"
      v-model:radiance-mode="radianceMode"
      v-model:reaction-type="reactionType"
      @set-hit-ordinal="setHitOrdinal"
      @set-reaction-element="setReactionElement"
      @set-stellar-stage="setStellarStage"
      @set-input="setInput"
      @set-extra-event-field="setExtraEventField"
      @set-coordinated-dealer="setCoordinatedDealer"
    />
    <CalculatorBuildSection
      :character="character"
      :expanded="buildExpanded"
      :show-candidate-picker="Boolean(document && !document.team && document.project.candidate.actors.length > 1)"
      :has-baseline="!!document?.baseline"
      :working="working"
      :candidate-panel="candidatePanel"
      :equipment-panel="equipmentPanel"
      :candidate-build="candidateBuild"
      :hit-owner-build="hitOwner?.build"
      :buffs="buffs"
      :builds-by-actor-id="buildsByActorId"
      :basis="basis"
      :entries="entries"
      :effective-stats="effectiveStats(character?.name ?? '')"
      @toggle-expanded="buildExpanded = !buildExpanded"
      @open-candidate="picker = 'candidate'"
      @inspect-artifact="slot => inspectedArtifact = entries.find(entry => entry.slot === slot)?.item"
      @review-content="reviewContent"
      @export-metadata="exportMetadata"
      @import-metadata="importMetadata"
    />
    <ArtifactDetail v-if="inspectedArtifact" :item="inspectedArtifact" readonly @close="inspectedArtifact = undefined" />
    <CalculatorEnemySettings :enemy="enemy" :element="standalone?.element ?? hitElement" :disabled="!document || !!document.baseline" @change="enemy = $event" />
    <footer class="library-page-toolbar">
      <span v-if="dirty || document" class="library-page-status">{{ dirty ? '未保存' : '已保存' }}</span>
      <div class="library-page-actions">
        <button class="ui-action soft" @click="newCalculation">新建计算</button>
        <button class="ui-action soft" @click="requestLeave(() => file?.click())">打开计算</button>
        <button class="ui-action soft" :disabled="!character" @click="save">导出计算文件</button>
      </div>
    </footer>
    <input ref="file" hidden type="file" accept=".json,application/json" aria-label="打开伤害计算文件" @change="openFile">
    <SavedDamageList v-if="picker === 'list'" :account-id="account.account.id" @close="picker = undefined" @open="reopenDamage" @deleted="clearListedIfMatch" />
    <WorkbenchDialog v-if="picker === 'team'" title="选择队伍" center-title @close="picker = undefined">
      <template v-if="selectedTeam" #header-leading><button type="button" class="ui-action soft" data-size="md" @click="chooseTeam()">清除队伍</button></template>
      <TeamLibrary pick :selected-id="selectedTeam?.id" @select="chooseTeam" @inspect="(characterId, presetId) => { picker = undefined; editor = { characterId, presetId, complete: true }; }" />
    </WorkbenchDialog>
    <CharacterSelectionDialog v-if="picker === 'character'" :members="teamProject?.candidate.actors" :showcase-only="!teamProject && characterSource === 'showcase'"
      :selected-id="teamProject ? actor?.id : source.startsWith(characterSource + ':') ? source.slice(characterSource.length + 1) : undefined" @close="picker = undefined" @select="chooseCharacter">
      <template v-if="!teamProject && account.account.characters.length" #header-leading>
        <ChoiceGroup joined small label="角色资料来源" :tone="characterSource === 'showcase' ? 'electro' : 'hydro'" :model-value="characterSource" :options="sourceChoices"
          @update:model-value="characterSource = $event as typeof characterSource" />
      </template>
      <template v-if="!teamProject && characterSource === 'catalog'" #browser>
        <CharacterCatalogBrowser :selected-id="queryCharacter?.id" @select="chooseCatalogCharacter" />
        <CharacterDetailDialog v-if="catalogSession" ref="catalogEditor" :key="catalogSession.characterId"
          :character-id="catalogSession.characterId" :catalog-character="catalogSession.character"
          :detached="{ account: catalogSession.snapshot, effectiveStats: effectiveStats(catalogSession.character.name), linked: catalogSession.linked, apply: saveCatalogSnapshotDraft }"
          @back="catalogSession = undefined" @configuration-saved="useSavedCatalogConfiguration" @close="catalogSession = undefined" />
      </template>
    </CharacterSelectionDialog>
    <CalculatorDamagePicker v-if="picker === 'damage'" :choices="hitChoices" :group-settings="activeCalculatorDisplay?.groups" :selected="selectedChoice"
      :swirl-element="standalone?.family === 'swirl' ? standalone.element : defaultTransformativeElement(document?.project.candidate.actors ?? [], 'swirl')" :selected-reaction="standalone?.family" :reaction-rules="document?.project.reactionRules"
      @close="picker = undefined" @select="selectDamage" @reaction="selectReaction" />
    <CalculatorBuffPicker v-if="picker === 'buff' && hitOwner" :choices="buffs" :damage="damage" :actor-id="hitOwner.id" :actor-names="actorNames" :intervals="intervals"
      :fields="factFields" :hit-facts="hitFacts" :main-page-fact-keys="mainPageFactKeys" :real-result="point?.real" :actor-panels="actorPanels" @close="picker = undefined" @apply="applyBuffs" />
    <CharacterSelectionDialog v-if="picker === 'candidate' && document" title="试配队员" :members="document.project.candidate.actors" :selected-id="document.actorId" @close="picker = undefined" @select="switchActor" />
    <CharacterDetailDialog v-if="editor" ref="editorDialog" :character-id="editor.characterId" :preset-id="editor.presetId" :complete="editor.complete"
      :detached="editor.snapshot && { account: editor.snapshot, effectiveStats: effectiveStats(character?.name ?? ''), linked: editor.linked, apply: saveSnapshotDraft }"
      @configuration-saved="useSavedConfiguration" @close="editor = undefined" />
    <WorkbenchDialog v-if="contentReview" title="更新计算副本内容" @close="contentReview = undefined"><p>替换当前试配队员的内容定义，保留培养与装备选择。账号和原轴保留原记录，已有条件与效果引用继续校验。</p><ul v-if="contentReview.changes.length"><li v-for="change in contentReview.changes" :key="change">{{ change }}</li></ul><p v-else>当前定义已与内置内容一致。</p><button v-if="contentReview.changes.length" class="ui-action" data-accent="hydro" @click="applyContent">采用当前内容并重算</button></WorkbenchDialog>
    <UnsavedChangesDialog v-if="discardOpen" @continue="cancelDiscard" @discard="discardChanges" @save="saveAndLeave(selectedLabel ? saveDamage : save)" />
  </section>
</template>

<style scoped>
.damage-calculator { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; container:calculator / inline-size; }
.damage-toolbar { display:flex; align-items:center; justify-content:space-between; }
p,li { overflow-wrap:anywhere; }
ul { margin:0; padding-left:20px; }
</style>
