<script setup lang="ts">
import type { DamageCalculatorDocument, DamageRequest, Enemy } from '@leyline/schema';
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, watchEffect } from 'vue';
import type { AccountArtifact } from '../../domain/account/account';
import { equipmentConfigurationLabel } from '../../domain/account/character-loadout-name';
import {
  emptyDamageRequest,
  resolveDamagePresentation,
} from '../../domain/calculator';
import { downloadJsonText } from '../../domain/shared/download';
import { defaultEnemy } from '../../domain/workbench/real-project';
import { useAccountStore } from '../../stores/account/account';
import { useCalculatorSessionStore } from '../../stores/workspace/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import { useCalculatorActions, type CalculatorPicker } from '../../composables/calculator/use-calculator-actions';
import { useCalculatorEvaluation } from '../../composables/calculator/use-calculator-evaluation';
import { useCalculatorHitConditions } from '../../composables/calculator/use-calculator-hit-conditions';
import { useCalculatorPersistence } from '../../composables/calculator/use-calculator-persistence';
import { useCalculatorSources } from '../../composables/calculator/use-calculator-sources';
import { useCalculatorState } from '../../composables/calculator/use-calculator-state';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import CalculatorBasicsSection from '../../components/calculator/CalculatorBasicsSection.vue';
import CalculatorBuildSection from '../../components/calculator/CalculatorBuildSection.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../components/calculator/CalculatorHitConditions.vue';
import CalculatorPickerDialogs from '../../components/calculator/CalculatorPickerDialogs.vue';
import CalculatorResultSection from '../../components/calculator/CalculatorResultSection.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

const ArtifactDetail = defineAsyncComponent(() => import('../artifacts/ArtifactDetail.vue'));

const props = defineProps<{ accountId?: string }>();
const account = useAccountStore();
const ownerAccountId = props.accountId || account.account.id;
const loadouts = useCharacterLoadoutsStore();
const calculatorSession = useCalculatorSessionStore();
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
useErrorToast(error, {
  action: () => unreadDocument.value
    ? { label: '另存原文', run: () => downloadJsonText(unreadDocument.value, '计算文件原文.json') }
    : undefined,
  onDismiss: () => { error.value = ''; },
});
const file = ref<HTMLInputElement>();
const moreMenu = ref<{ x: number; y: number } | null>(null);
const basicsExpanded = ref(true);
const resultExpanded = ref(true);
const buildExpanded = ref(true);
const inspectedArtifact = shallowRef<AccountArtifact>();
const picker = ref<CalculatorPicker>();
const pickerDialogs = ref<InstanceType<typeof CalculatorPickerDialogs>>();

const damage = ref<DamageRequest>(emptyDamageRequest());
const enemy = ref(defaultEnemy(100));
const hitTime = ref(0);

const {
  actor,
  hitOwner,
  character,
  queryCharacter,
  roleName,
  activeCalculatorDisplay,
  skill,
  selectedBinding,
  selectedHit,
  hitInputs,
  hitFacts,
  hitChoices,
  selectedChoice,
  standalone,
  hasDamageCard,
  editableStandaloneCrit,
  selectedLabel,
  criticalPoint,
  expectedPoint,
  point,
  baselineCriticalPoint,
  baselineExpectedPoint,
  criticalDelta,
  expectedDelta,
  intervals,
  actorNames,
  buffs,
  buffIcons,
  mainPageFactKeys,
  factFields,
  candidateBuild,
  equipmentPanel,
  candidatePanel,
  actorPanels,
  buildsByActorId,
  unavailable,
  entries,
  basis,
} = useCalculatorState({
  account,
  document,
  damage,
  hitTime,
  criticalResult,
  expectedResult,
  baselineCriticalResult,
  baselineExpectedResult,
});

const {
  reactionType,
  infusionChoices,
  partyInfusion,
  personalInfusionSpec,
  personalInfusion,
  selectableRadianceSpec,
  radianceMode,
  absorbedElementSpec,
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
} = useCalculatorHitConditions({
  draft: { document, damage, hitTime },
  selection: {
    hitOwner,
    selectedBinding,
    selectedHit,
    selectedChoice,
    hitInputs,
    standalone,
  },
  onCalculate: () => { void actions.calculate(); },
});

const damageVisual = computed(() =>
  resolveDamagePresentation({
    element: hitElement.value,
    reaction: damage.value.reaction,
    real: criticalPoint.value?.real ?? expectedPoint.value?.real,
    standalone: standalone.value,
  }),
);

watch(document, (next, prev) => {
  invalidate({
    preserveResults: Boolean(next?.recordId && prev?.recordId && next.actorId === prev.actorId),
  });
}, { flush: 'sync' });
watch([damage, enemy, hitTime], () => {
  invalidate({ preserveResults: Boolean(document.value?.recordId) });
}, { deep: true, flush: 'sync' });

const persistence = useCalculatorPersistence({
  draft: { document, damage, enemy, hitTime },
  ui: {
    accountId: computed(() => ownerAccountId),
    error,
    closePicker: () => { picker.value = undefined; },
  },
  metadata: {
    roleName,
    selectedLabel,
    standalone,
  },
  results: {
    result,
    criticalPoint,
    expectedPoint,
  },
  actions: {
    prepareDocument: () => actions.prepareDocument(),
    install: (next, saved) => actions.install(next, saved),
    calculate: () => actions.calculate(),
    waitForCalculation,
    isCalculating,
    showError: cause => actions.showError(cause),
  },
});

const actions = useCalculatorActions({
  draft: { document, damage, enemy, hitTime },
  feedback: { error, unreadDocument, picker },
  selection: {
    binding: { actor, hitOwner, skill, selectedHit, hitInputs, selectedChoice },
    modifiers: { standalone, editableStandaloneCrit, selectedLabel, buffs, factFields },
    reaction: { reactionType, reactionChoices },
  },
  evaluation: { working, result, point, disposeWorker, invalidate, evaluate },
  persistence: {
    documentSignature: persistence.documentSignature,
    signature: persistence.signature,
    requestLeave: persistence.requestLeave,
    markReset: persistence.markReset,
    markSaved: persistence.markSaved,
  },
  sources: {
    clearActorLink: () => sources.clearActorLink(),
    clearPendingTeam: () => sources.clearPendingTeam(),
    clearSourceState: () => sources.clearSourceState(),
  },
});

const sources = useCalculatorSources({
  stores: { account, loadouts },
  draft: { document, damage, hitTime },
  feedback: { error, picker },
  target: { actor, hitOwner, queryCharacter, selectedLabel },
  persistence: {
    requestLeave: persistence.requestLeave,
    bumpSourceRead: persistence.bumpSourceRead,
    getSourceRead: persistence.getSourceRead,
  },
  actions: {
    prepareDocument: actions.prepareDocument,
    install: actions.install,
    clearCalculation: actions.clearCalculation,
    calculate: actions.calculate,
    showError: actions.showError,
  },
});

const configurationName = computed(() => {
  const build = actor.value?.build;
  return build && equipmentConfigurationLabel(entries.value.flatMap(entry => entry.item ?? []), sources.effectiveStats(build.character.identity.name), build.sets, basis.value, build.weapon?.name ?? '未配武器');
});

watchEffect(() => {
  if (account.account.id !== ownerAccountId) return;
  const current = document.value;
  if (!current) {
    calculatorSession.clear(ownerAccountId);
    return;
  }
  let prepared = current;
  try {
    prepared = actions.prepareSessionDocument() ?? current;
  } catch {
    /* keep latest valid document snapshot */
  }
  calculatorSession.publish({
    accountId: ownerAccountId,
    document: prepared,
    selectedLabel: selectedLabel.value,
    roleName: roleName.value,
    teamName: sources.selectedTeam.value?.name,
    standalone: standalone.value,
    buffs: buffs.value,
    criticalPoint: criticalPoint.value,
    expectedPoint: expectedPoint.value,
    baselineCriticalPoint: baselineCriticalPoint.value,
    baselineExpectedPoint: baselineExpectedPoint.value,
    working: working.value,
    effectiveStats: sources.effectiveStats(character.value?.name ?? ''),
    linkedConfiguration: sources.linkedConfiguration.value,
    applyBuild: sources.applyBuild,
  });
});

function applyPendingCalculatorImport() {
  const imported = calculatorSession.consumePendingImport(ownerAccountId);
  if (!imported) return;
  persistence.requestLeave(() => {
    actions.install(imported, false);
    if (imported.recordId) void actions.calculate();
  });
}

watch(() => calculatorSession.pendingImport?.seq, applyPendingCalculatorImport, { immediate: true });
onActivated(applyPendingCalculatorImport);

onBeforeUnmount(() => {
  calculatorSession.clear(ownerAccountId);
});

const moreMenuOptions = computed(() => [
  { id: 'open-file', label: '打开计算文件' },
  { id: 'export-file', label: '导出计算文件', disabled: !character.value },
  { id: 'recalculate', label: '重新计算', disabled: working.value || !selectedLabel.value },
]);

function openMoreMenu(event: MouseEvent) {
  if (moreMenu.value) {
    moreMenu.value = null;
    return;
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  moreMenu.value = { x: rect.right - 180, y: rect.bottom + 6 };
}

function handleMoreAction(id: string) {
  moreMenu.value = null;
  if (id === 'open-file') persistence.requestLeave(() => file.value?.click());
  else if (id === 'export-file') void persistence.save();
  else if (id === 'recalculate') void actions.calculate();
}

function onEnemyChange(nextEnemy: Enemy) {
  enemy.value = nextEnemy;
  if (selectedLabel.value) void actions.calculate();
}

function closeTransientDialogs() {
  moreMenu.value = null;
  picker.value = undefined;
  inspectedArtifact.value = undefined;
}
function leaveCalculator(action: () => void) {
  const proceed = () => { closeTransientDialogs(); action(); };
  if (pickerDialogs.value) pickerDialogs.value.requestLeave(proceed);
  else proceed();
}
onDeactivated(closeTransientDialogs);
defineExpose({ requestLeave: leaveCalculator });
</script>

<template>
  <section class="damage-calculator panel library-page" aria-label="伤害计算">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar damage-toolbar">
      <div class="damage-toolbar-left">
        <button type="button" class="ui-action soft" data-accent="hydro" aria-haspopup="dialog" @click="picker = 'list'">伤害列表</button>
        <StatusBadge
          v-if="persistence.dirty.value || document"
          :label="persistence.dirty.value ? '未保存' : '已保存'"
          :state="persistence.dirty.value ? 'pending' : 'complete'"
          :description="persistence.dirty.value ? '当前伤害草稿尚未保存' : '当前伤害草稿已保存'"
          :accessible-name="`保存状态：${persistence.dirty.value ? '未保存' : '已保存'}`"
        />
      </div>
      <div class="library-page-actions">
        <button type="button" class="ui-action soft" @click="actions.newCalculation">新建</button>
        <button type="button" class="ui-action" data-accent="anemo" :disabled="!selectedLabel || persistence.savingDamage.value || (persistence.listed.value?.signature === persistence.signature() && persistence.listed.value?.accountId === ownerAccountId)" @click="persistence.saveDamage">保存伤害</button>
        <button type="button" class="ui-action soft" aria-haspopup="menu" :aria-expanded="Boolean(moreMenu)" @click="openMoreMenu">更多</button>
      </div>
    </header>
    <ContextMenu
      v-if="moreMenu"
      :x="moreMenu.x"
      :y="moreMenu.y"
      label="更多计算操作"
      :options="moreMenuOptions"
      @close="moreMenu = null"
      @select="handleMoreAction"
    />
    <CalculatorBasicsSection
      :expanded="basicsExpanded"
      :disabled="!!document?.baseline"
      :selected-team="sources.selectedTeam.value"
      :team-project="sources.teamProject.value"
      :character="character"
      :configuration-name="configurationName"
      :entries="entries"
      :basis="basis"
      :effective-stats="sources.effectiveStats(character?.name ?? '')"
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
      @open-character-details="sources.openCharacterDetails"
      @open-characters="sources.openCharacters"
      @pick-damage="picker = 'damage'"
      @pick-buff="picker = 'buff'"
    >
      <template #conditions>
        <CalculatorHitConditions
          :visible="hasHitConditions"
          :disabled="!!document?.baseline"
          :damage="damage"
          :infusion-choices="infusionChoices"
          :personal-infusion-spec="personalInfusionSpec"
          :radiance-spec="selectableRadianceSpec"
          :absorbed-element-spec="absorbedElementSpec"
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
          @set-reaction-element="setReactionElement"
          @set-stellar-stage="setStellarStage"
          @set-input="setInput"
          @set-extra-event-field="setExtraEventField"
          @set-coordinated-dealer="setCoordinatedDealer"
        />
      </template>
    </CalculatorBasicsSection>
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
      :team-requirement="selectedChoice?.teamRequirement"
      :guaranteed-crit="!standalone && selectedHit?.critical === 'always'"
      :damage="damage"
      :damage-visual="damageVisual"
      :buffs="buffs"
      :build="hitOwner?.build"
      :actors="document?.project.candidate.actors"
      :format-unavailable="unavailable"
      @toggle-expanded="resultExpanded = !resultExpanded"
      @pin-baseline="actions.pinBaseline"
      @end-comparison="actions.endComparison"
      @calculate="actions.calculate"
    />
    <CalculatorBuildSection
      :character="character"
      :expanded="buildExpanded"
      :show-candidate-picker="Boolean(document && !document.team && document.project.candidate.actors.length > 1)"
      :candidate-panel="candidatePanel"
      :equipment-panel="equipmentPanel"
      :candidate-build="candidateBuild"
      :hit-owner-build="hitOwner?.build"
      :buffs="buffs"
      :builds-by-actor-id="buildsByActorId"
      :basis="basis"
      :entries="entries"
      :effective-stats="sources.effectiveStats(character?.name ?? '')"
      @toggle-expanded="buildExpanded = !buildExpanded"
      @open-candidate="picker = 'candidate'"
      @inspect-artifact="slot => inspectedArtifact = entries.find(entry => entry.slot === slot)?.item"
    />
    <ArtifactDetail v-if="inspectedArtifact" :item="inspectedArtifact" readonly @close="inspectedArtifact = undefined" />
    <CalculatorEnemySettings :enemy="enemy" :element="standalone?.element ?? hitElement" :disabled="!document || !!document.baseline" @change="onEnemyChange" />
    <input ref="file" hidden type="file" accept=".json,application/json" aria-label="打开伤害计算文件" @change="persistence.openFile">
    <CalculatorPickerDialogs
      ref="pickerDialogs"
      :picker="picker"
      :account-id="account.account.id"
      :has-local-characters="account.account.characters.length > 0"
      :document="document"
      :selected-team="sources.selectedTeam.value"
      :team-project="sources.teamProject.value"
      :actor-id="actor?.id"
      :hit-owner-id="hitOwner?.id"
      :character-name="character?.name"
      :query-character-id="queryCharacter?.id"
      :source="sources.source.value"
      :character-source="sources.characterSource.value"
      :source-choices="sources.sourceChoices.value"
      :hit-choices="hitChoices"
      :damage-group-settings="activeCalculatorDisplay?.groups"
      :selected-choice="selectedChoice"
      :standalone="standalone"
      :buffs="buffs"
      :damage="damage"
      :actor-names="actorNames"
      :intervals="intervals"
      :fact-fields="factFields"
      :hit-facts="hitFacts"
      :main-page-fact-keys="mainPageFactKeys"
      :real-result="point?.real"
      :actor-panels="picker === 'buff' && hitOwner ? actorPanels : undefined"
      :editor="sources.editor.value"
      :catalog-session="sources.catalogSession.value"
      :discard-open="persistence.discardOpen.value"
      :effective-stats="sources.effectiveStats"
      :save-snapshot-draft="sources.saveSnapshotDraft"
      :save-catalog-snapshot-draft="sources.saveCatalogSnapshotDraft"
      @close-picker="picker = undefined"
      @reopen-damage="persistence.reopenDamage"
      @deleted-damage="persistence.clearListedIfMatch"
      @choose-team="sources.chooseTeam"
      @inspect-team-member="(characterId, presetId) => { picker = undefined; sources.editor.value = { characterId, presetId, complete: true }; }"
      @choose-character="sources.chooseCharacter"
      @update:character-source="sources.characterSource.value = $event"
      @choose-catalog-character="sources.chooseCatalogCharacter"
      @close-catalog-session="sources.catalogSession.value = undefined"
      @use-saved-catalog-configuration="sources.useSavedCatalogConfiguration"
      @select-damage="actions.selectDamage"
      @select-reaction="actions.selectReaction"
      @apply-buffs="actions.applyBuffs"
      @switch-actor="actions.switchActor"
      @use-saved-configuration="sources.useSavedConfiguration"
      @close-editor="sources.editor.value = undefined"
      @cancel-discard="persistence.cancelDiscard"
      @discard-changes="persistence.discardChanges"
      @save-and-leave="persistence.saveAndLeave(selectedLabel ? persistence.saveDamage : persistence.save)"
    />
  </section>
</template>

<style scoped>
.damage-calculator { display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:12px; container:calculator / inline-size; }
.damage-toolbar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; }
.damage-toolbar-left { display:flex; align-items:center; flex-wrap:wrap; gap:8px; min-width:0; }
p,li { overflow-wrap:anywhere; }
ul { margin:0; padding-left:20px; }
</style>
