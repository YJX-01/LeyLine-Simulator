<script setup lang="ts">
import type { DamageCalculatorDocument, DamageRequest } from '@leyline/schema';
import { computed, defineAsyncComponent, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, watchEffect } from 'vue';
import type { AccountArtifact } from '../../domain/account/account';
import { equipmentConfigurationLabel } from '../../domain/account/character-loadout-name';
import { emptyDamageRequest, radianceLabels } from '../../domain/calculator';
import { downloadJsonText } from '../../domain/shared/download';
import { defaultEnemy } from '../../domain/workbench/real-project';
import { useAccountStore } from '../../stores/account';
import { useCalculatorSessionStore } from '../../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import { useCalculatorActions, type CalculatorPicker } from '../../composables/use-calculator-actions';
import { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import { useCalculatorHitConditions } from '../../composables/use-calculator-hit-conditions';
import { useCalculatorPersistence } from '../../composables/use-calculator-persistence';
import { useCalculatorSources } from '../../composables/use-calculator-sources';
import { useCalculatorState } from '../../composables/use-calculator-state';
import { useErrorToast } from '../../composables/use-error-toast';
import CalculatorBasicsSection from '../../components/calculator/CalculatorBasicsSection.vue';
import CalculatorBuildSection from '../../components/calculator/CalculatorBuildSection.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../components/calculator/CalculatorHitConditions.vue';
import CalculatorPickerDialogs from '../../components/calculator/CalculatorPickerDialogs.vue';
import CalculatorResultSection from '../../components/calculator/CalculatorResultSection.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';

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
  onCalculate: () => { void actions.calculate(); },
});

const radianceStatus = computed(() => {
  if (!result.value || !radianceSpec.value) return;
  const fact = point.value?.real?.structured?.trace.find(node => node.nodeId === 'radiance'
    && node.state === 'known' && node.value?.kind === 'enum');
  if (fact?.value?.kind !== 'enum') return undefined;
  if (fact.value.value === 'none' && radianceSpec.value.validOptions.includes('none')) return undefined;
  return radianceLabels[fact.value.value];
});

watch(document, invalidate, { flush: 'sync' });
watch([damage, enemy, hitTime], invalidate, { deep: true, flush: 'sync' });

const persistence = useCalculatorPersistence({
  accountId: computed(() => ownerAccountId),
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
  prepareDocument: () => actions.prepareDocument(),
  install: (next, saved) => actions.install(next, saved),
  calculate: () => actions.calculate(),
  waitForCalculation,
  isCalculating,
  showError: cause => actions.showError(cause),
  closePicker: () => { picker.value = undefined; },
});

const actions = useCalculatorActions({
  document,
  damage,
  enemy,
  hitTime,
  error,
  unreadDocument,
  picker,
  actor,
  hitOwner,
  skill,
  selectedHit,
  hitInputs,
  selectedChoice,
  standalone,
  editableStandaloneCrit,
  selectedLabel,
  buffs,
  factFields,
  reactionType,
  reactionChoices,
  working,
  result,
  point,
  disposeWorker,
  invalidate,
  evaluate,
  documentSignature: persistence.documentSignature,
  signature: persistence.signature,
  requestLeave: persistence.requestLeave,
  markReset: persistence.markReset,
  markSaved: persistence.markSaved,
  clearActorLink: () => sources.clearActorLink(),
  clearPendingTeam: () => sources.clearPendingTeam(),
  clearSourceState: () => sources.clearSourceState(),
});

const sources = useCalculatorSources({
  account,
  loadouts,
  document,
  damage,
  hitTime,
  error,
  picker,
  actor,
  hitOwner,
  queryCharacter,
  selectedLabel,
  requestLeave: persistence.requestLeave,
  bumpSourceRead: persistence.bumpSourceRead,
  getSourceRead: persistence.getSourceRead,
  prepareDocument: actions.prepareDocument,
  install: actions.install,
  clearCalculation: actions.clearCalculation,
  calculate: actions.calculate,
  showError: actions.showError,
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

onBeforeUnmount(() => {
  calculatorSession.clear(ownerAccountId);
});

function closeTransientDialogs() {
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
      <button type="button" class="ui-action soft" data-accent="hydro" aria-haspopup="dialog" @click="picker = 'list'">伤害列表</button>
      <button type="button" class="ui-action" data-accent="anemo" :disabled="!selectedLabel || persistence.savingDamage.value || (persistence.listed.value?.signature === persistence.signature() && persistence.listed.value?.accountId === ownerAccountId)" @click="persistence.saveDamage">保存伤害</button>
    </header>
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
    />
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
      :guaranteed-crit="!standalone && selectedHit?.critical === 'always'"
      :damage="damage"
      :buffs="buffs"
      :build="hitOwner?.build"
      :actors="document?.project.candidate.actors"
      :format-unavailable="unavailable"
      @toggle-expanded="resultExpanded = !resultExpanded"
      @pin-baseline="actions.pinBaseline"
      @end-comparison="actions.endComparison"
      @calculate="actions.calculate"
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
      :effective-stats="sources.effectiveStats(character?.name ?? '')"
      @toggle-expanded="buildExpanded = !buildExpanded"
      @open-candidate="picker = 'candidate'"
      @inspect-artifact="slot => inspectedArtifact = entries.find(entry => entry.slot === slot)?.item"
      @export-metadata="persistence.exportMetadata"
      @import-metadata="persistence.importMetadata"
    />
    <ArtifactDetail v-if="inspectedArtifact" :item="inspectedArtifact" readonly @close="inspectedArtifact = undefined" />
    <CalculatorEnemySettings :enemy="enemy" :element="standalone?.element ?? hitElement" :disabled="!document || !!document.baseline" @change="enemy = $event" />
    <footer class="library-page-toolbar">
      <span v-if="persistence.dirty.value || document" class="library-page-status">{{ persistence.dirty.value ? '未保存' : '已保存' }}</span>
      <div class="library-page-actions">
        <button class="ui-action soft" @click="actions.newCalculation">新建计算</button>
        <button class="ui-action soft" @click="persistence.requestLeave(() => file?.click())">打开计算</button>
        <button class="ui-action soft" :disabled="!character" @click="persistence.save">导出计算文件</button>
      </div>
    </footer>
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
.damage-toolbar { display:flex; align-items:center; justify-content:space-between; }
p,li { overflow-wrap:anywhere; }
ul { margin:0; padding-left:20px; }
</style>
