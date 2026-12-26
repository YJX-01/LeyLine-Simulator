<script setup lang="ts">
import type { Enemy } from '@leyline/schema';
import { computed, defineAsyncComponent, onDeactivated, ref, shallowRef } from 'vue';
import type { AccountArtifact } from '../../domain/account/account';
import { useAccountStore } from '../../stores/account/account';
import { useDamageCalculator } from '../../composables/calculator/use-damage-calculator';
import '../../styles/domain-calculator.css';
import CalculatorBasicsSection from '../../components/calculator/CalculatorBasicsSection.vue';
import CalculatorBuildSection from '../../components/calculator/CalculatorBuildSection.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../components/calculator/CalculatorHitConditions.vue';
import CalculatorPickerDialogs from '../../components/calculator/CalculatorPickerDialogs.vue';
import CalculatorResultSection from '../../components/calculator/CalculatorResultSection.vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import ContextMenu from '../../components/ui/ContextMenu.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';

const ArtifactDetail = defineAsyncComponent(() => import('../../components/account/artifacts/ArtifactDetailDialog.vue'));

const props = defineProps<{ accountId?: string }>();
const account = useAccountStore();
const ownerAccountId = props.accountId || account.account.id;
const {
  document,
  damage,
  enemy,
  picker,
  evaluation,
  state,
  conditions,
  persistence,
  actions,
  sources,
  damageVisual,
  configurationName,
} = useDamageCalculator(ownerAccountId);

const file = ref<HTMLInputElement>();
const moreMenu = ref<{ x: number; y: number } | null>(null);
const basicsExpanded = ref(true);
const resultExpanded = ref(true);
const buildExpanded = ref(true);
const inspectedArtifact = shallowRef<AccountArtifact>();
const pickerDialogs = ref<InstanceType<typeof CalculatorPickerDialogs>>();

const moreMenuOptions = computed(() => [
  { id: 'open-file', label: '打开计算文件' },
  { id: 'export-file', label: '导出计算文件', disabled: !state.character.value },
  { id: 'recalculate', label: '重新计算', disabled: evaluation.working.value || !state.selectedLabel.value },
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
  if (state.selectedLabel.value) void actions.calculate();
}

function closeTransientDialogs() {
  moreMenu.value = null;
  picker.value = undefined;
  inspectedArtifact.value = undefined;
}
function leaveCalculator(action: () => void) {
  const proceed = () => {
    closeTransientDialogs();
    action();
  };
  if (pickerDialogs.value) pickerDialogs.value.requestLeave(proceed);
  else proceed();
}
onDeactivated(closeTransientDialogs);
defineExpose({ requestLeave: leaveCalculator });
</script>

<template>
  <WorkspacePageLayout variant="workbench" container-name="calculator" class="damage-calculator" label="伤害计算">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead">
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
        <button type="button" class="ui-action" data-accent="anemo" :disabled="!state.selectedLabel.value || persistence.savingDamage.value || (persistence.listed.value?.signature === persistence.signature() && persistence.listed.value?.accountId === ownerAccountId)" @click="persistence.saveDamage">保存伤害</button>
        <button type="button" class="ui-action soft" aria-haspopup="menu" :aria-expanded="Boolean(moreMenu)" @click="openMoreMenu">更多</button>
      </div>
    </template>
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
      :character="state.character.value"
      :configuration-name="configurationName"
      :entries="state.entries.value"
      :basis="state.basis.value"
      :effective-stats="sources.effectiveStats(state.character.value?.name ?? '')"
      :query-character="state.queryCharacter.value"
      :damage-hit-id="damage.hit.hitId"
      :has-damage-card="state.hasDamageCard.value"
      :selected-choice="state.selectedChoice.value"
      :standalone="state.standalone.value"
      :reaction-rules="document?.project.reactionRules"
      :editable-standalone-crit="state.editableStandaloneCrit.value"
      :buff-icons="state.buffIcons.value"
      @toggle-expanded="basicsExpanded = !basicsExpanded"
      @pick-team="picker = 'team'"
      @open-character-details="sources.openCharacterDetails"
      @open-characters="sources.openCharacters"
      @pick-damage="picker = 'damage'"
      @pick-buff="picker = 'buff'"
    >
      <template #conditions>
        <CalculatorHitConditions
          :visible="conditions.hasHitConditions.value"
          :disabled="!!document?.baseline"
          :damage="damage"
          :infusion-choices="conditions.infusionChoices.value"
          :personal-infusion-spec="conditions.personalInfusionSpec.value"
          :radiance-spec="conditions.selectableRadianceSpec.value"
          :absorbed-element-spec="conditions.absorbedElementSpec.value"
          :standalone="state.standalone.value"
          :stellar-stage="conditions.stellarStage.value"
          :has-selected-choice="!!state.selectedChoice.value"
          :reaction-choices="conditions.reactionChoices.value"
          :hit-inputs="state.hitInputs.value"
          :extra-event-fields="conditions.extraEventFields.value"
          :has-coordinated-dealer="conditions.hasCoordinatedDealer.value"
          :coordinated-dealer-id="conditions.coordinatedDealerId.value"
          :actors="document?.project.candidate.actors"
          :constellation="state.hitOwner.value?.build?.constellation ?? 0"
          :query-facts="state.queryCharacter.value?.metadata.facts"
          v-model:party-infusion="conditions.partyInfusion.value"
          v-model:personal-infusion="conditions.personalInfusion.value"
          v-model:absorbed-element="conditions.absorbedElement.value"
          v-model:radiance-mode="conditions.radianceMode.value"
          v-model:reaction-type="conditions.reactionType.value"
          @set-reaction-element="conditions.setReactionElement"
          @set-stellar-stage="conditions.setStellarStage"
          @set-input="conditions.setInput"
          @set-extra-event-field="conditions.setExtraEventField"
          @set-coordinated-dealer="conditions.setCoordinatedDealer"
        />
      </template>
    </CalculatorBasicsSection>
    <CalculatorResultSection
      :expanded="resultExpanded"
      :working="evaluation.working.value"
      :has-baseline="!!document?.baseline"
      :selected-label="state.selectedLabel.value"
      :result="evaluation.result.value"
      :critical-result="evaluation.criticalResult.value"
      :expected-result="evaluation.expectedResult.value"
      :baseline-critical-result="evaluation.baselineCriticalResult.value"
      :baseline-expected-result="evaluation.baselineExpectedResult.value"
      :point="state.point.value"
      :critical-point="state.criticalPoint.value"
      :expected-point="state.expectedPoint.value"
      :baseline-critical-point="state.baselineCriticalPoint.value"
      :baseline-expected-point="state.baselineExpectedPoint.value"
      :critical-delta="state.criticalDelta.value"
      :expected-delta="state.expectedDelta.value"
      :team-requirement="state.selectedChoice.value?.teamRequirement"
      :guaranteed-crit="!state.standalone.value && state.selectedHit.value?.critical === 'always'"
      :damage="damage"
      :damage-visual="damageVisual"
      :buffs="state.buffs.value"
      :build="state.hitOwner.value?.build"
      :actors="document?.project.candidate.actors"
      :format-unavailable="state.unavailable"
      @toggle-expanded="resultExpanded = !resultExpanded"
      @pin-baseline="actions.pinBaseline"
      @end-comparison="actions.endComparison"
      @calculate="actions.calculate"
    />
    <CalculatorBuildSection
      :character="state.character.value"
      :expanded="buildExpanded"
      :show-candidate-picker="Boolean(document && !document.team && document.project.candidate.actors.length > 1)"
      :candidate-panel="state.candidatePanel.value"
      :equipment-panel="state.equipmentPanel.value"
      :candidate-build="state.candidateBuild.value"
      :hit-owner-build="state.hitOwner.value?.build"
      :buffs="state.buffs.value"
      :builds-by-actor-id="state.buildsByActorId.value"
      :basis="state.basis.value"
      :entries="state.entries.value"
      :effective-stats="sources.effectiveStats(state.character.value?.name ?? '')"
      @toggle-expanded="buildExpanded = !buildExpanded"
      @open-candidate="picker = 'candidate'"
      @inspect-artifact="slot => inspectedArtifact = state.entries.value.find(entry => entry.slot === slot)?.item"
    />
    <ArtifactDetail v-if="inspectedArtifact" :item="inspectedArtifact" readonly @close="inspectedArtifact = undefined" />
    <CalculatorEnemySettings :enemy="enemy" :element="state.standalone.value?.element ?? conditions.hitElement.value" :disabled="!document || !!document.baseline" @change="onEnemyChange" />
    <input ref="file" hidden type="file" accept=".json,application/json" aria-label="打开伤害计算文件" @change="persistence.openFile">
    <CalculatorPickerDialogs
      ref="pickerDialogs"
      :picker="picker"
      :account-id="account.account.id"
      :has-local-characters="account.account.characters.length > 0"
      :document="document"
      :selected-team="sources.selectedTeam.value"
      :team-project="sources.teamProject.value"
      :actor-id="state.actor.value?.id"
      :hit-owner-id="state.hitOwner.value?.id"
      :character-name="state.character.value?.name"
      :query-character-id="state.queryCharacter.value?.id"
      :source="sources.source.value"
      :character-source="sources.characterSource.value"
      :source-choices="sources.sourceChoices.value"
      :hit-choices="state.hitChoices.value"
      :damage-group-settings="state.activeCalculatorDisplay.value?.groups"
      :selected-choice="state.selectedChoice.value"
      :standalone="state.standalone.value"
      :buffs="state.buffs.value"
      :damage="damage"
      :actor-names="state.actorNames.value"
      :intervals="state.intervals.value"
      :fact-fields="state.factFields.value"
      :hit-facts="state.hitFacts.value"
      :main-page-fact-keys="state.mainPageFactKeys.value"
      :real-result="state.point.value?.real"
      :actor-panels="picker === 'buff' && state.hitOwner.value ? state.actorPanels.value : undefined"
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
      @save-and-leave="persistence.saveAndLeave(state.selectedLabel.value ? persistence.saveDamage : persistence.save)"
    />
  </WorkspacePageLayout>
</template>
