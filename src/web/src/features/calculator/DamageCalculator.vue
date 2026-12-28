<script setup lang="ts">
import type { Enemy } from '@leyline/schema';
import { computed, defineAsyncComponent, onDeactivated, ref, shallowRef } from 'vue';
import type { AccountArtifact } from '../../entities/account/model/account';
import { defaultTransformativeElement } from '../../entities/combat';
import { useAccountStore } from '../../entities/account/stores/account';
import { useDamageCalculator } from './use-damage-calculator';
import CalculatorBasicsSection from './CalculatorBasicsSection.vue';
import CalculatorBuffPicker from '../../entities/combat/ui/CalculatorBuffPicker.vue';
import CalculatorBuildSection from '../../entities/project/ui/CalculatorBuildSection.vue';
import CalculatorDamagePicker from '../../entities/combat/ui/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../entities/combat/ui/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../entities/combat/ui/CalculatorHitConditions.vue';
import CalculatorResultSection from './CalculatorResultSection.vue';
import CalculatorSourceDialogs from '../../entities/project/ui/CalculatorSourceDialogs.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import ContextMenu from '../../shared/overlays/ContextMenu.vue';
import UnsavedChangesDialog from '../../shared/overlays/UnsavedChangesDialog.vue';
import UiStatusBadge from '../../shared/ui/UiStatusBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';

const ArtifactDetail = defineAsyncComponent(() => import('../../entities/account/artifacts/ArtifactDetailDialog.vue'));
const SavedDamageList = defineAsyncComponent(() => import('../../entities/project/ui/SavedDamageList.vue'));
const CharacterSelectionDialog = defineAsyncComponent(
  () => import('../../entities/account/characters/CharacterSelectionDialog.vue'),
);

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
const sourceDialogs = ref<InstanceType<typeof CalculatorSourceDialogs>>();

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
  else if (id === 'export-file') void persistence.saveFile();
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
  if (sourceDialogs.value) sourceDialogs.value.requestLeave(proceed);
  else proceed();
}
onDeactivated(closeTransientDialogs);
defineExpose({ requestLeave: leaveCalculator });
</script>

<template>
  <WorkspacePageLayout variant="workbench" container-name="calculator" class="damage-calculator" data-testid="damage-calculator" label="伤害计算">
    <template #toolbar>
      <div class="workspace-page-toolbar-lead">
        <UiButton tone="info" variant="soft" aria-haspopup="dialog" @click="picker = 'list'">伤害列表</UiButton>
        <UiStatusBadge
          v-if="persistence.dirty.value || document"
          :label="persistence.dirty.value ? '未保存' : '已保存'"
          :state="persistence.dirty.value ? 'pending' : 'complete'"
          :description="persistence.dirty.value ? '当前伤害草稿尚未保存' : '当前伤害草稿已保存'"
          :accessible-name="`保存状态：${persistence.dirty.value ? '未保存' : '已保存'}`"
        />
      </div>
      <div class="library-page-actions">
        <UiButton tone="primary" variant="soft" @click="actions.newCalculation">新建</UiButton>
        <UiButton tone="primary" variant="solid" :disabled="!state.selectedLabel.value || persistence.savingDamage.value || (persistence.listed.value?.signature === persistence.signature() && persistence.listed.value?.accountId === ownerAccountId)" @click="persistence.saveDamage">保存伤害</UiButton>
        <UiButton tone="primary" variant="soft" aria-haspopup="menu" :aria-expanded="Boolean(moreMenu)" @click="openMoreMenu">更多</UiButton>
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
      :entries="state.artifactEntries.value"
      :basis="state.basis.value"
      :effective-stats="sources.effectiveStats(state.character.value?.name ?? '')"
      :query-character="state.queryCharacter.value"
      :damage-hit-id="damage.hit.hitId"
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
      :entries="state.artifactEntries.value"
      :effective-stats="sources.effectiveStats(state.character.value?.name ?? '')"
      @toggle-expanded="buildExpanded = !buildExpanded"
      @open-candidate="picker = 'candidate'"
      @inspect-artifact="slot => inspectedArtifact = state.artifactEntries.value.find(entry => entry.slot === slot)?.item"
    />
    <ArtifactDetail v-if="inspectedArtifact" :item="inspectedArtifact" readonly @close="inspectedArtifact = undefined" />
    <CalculatorEnemySettings :enemy="enemy" :element="state.standalone.value?.element ?? conditions.hitElement.value" :disabled="!document || !!document.baseline" @change="onEnemyChange" />
    <input ref="file" hidden type="file" accept=".json,application/json" aria-label="打开伤害计算文件" @change="persistence.openFile">
    <SavedDamageList
      v-if="picker === 'list'"
      :account-id="account.account.id"
      @close="picker = undefined"
      @open="persistence.reopenDamage"
      @deleted="persistence.clearListedIfMatch"
    />
    <CalculatorDamagePicker
      v-if="picker === 'damage'"
      :choices="state.hitChoices.value"
      :group-settings="state.activeCalculatorDisplay.value?.groups"
      :selected="state.selectedChoice.value"
      :swirl-element="state.standalone.value?.family === 'swirl'
        ? state.standalone.value.element
        : defaultTransformativeElement(document?.project.candidate.actors ?? [], 'swirl')"
      :selected-reaction="state.standalone.value?.family"
      :reaction-rules="document?.project.reactionRules"
      @close="picker = undefined"
      @select="actions.selectDamage"
      @reaction="actions.selectReaction"
    />
    <CalculatorBuffPicker
      v-if="picker === 'buff' && state.hitOwner.value?.id"
      :choices="state.buffs.value"
      :damage="damage"
      :actor-id="state.hitOwner.value.id"
      :actor-names="state.actorNames.value"
      :intervals="state.intervals.value"
      :fields="state.factFields.value"
      :hit-facts="state.hitFacts.value"
      :main-page-fact-keys="state.mainPageFactKeys.value"
      :real-result="state.point.value?.real"
      :actor-panels="state.actorPanels.value"
      @close="picker = undefined"
      @apply="actions.applyBuffs"
    />
    <CharacterSelectionDialog
      v-if="picker === 'candidate' && document"
      title="试配队员"
      :members="document.project.candidate.actors"
      :selected-id="document.actorId"
      @close="picker = undefined"
      @select="actions.switchActor"
    />
    <CalculatorSourceDialogs
      ref="sourceDialogs"
      :picker="picker"
      :has-local-characters="account.account.characters.length > 0"
      :selected-team="sources.selectedTeam.value"
      :team-project="sources.teamProject.value"
      :actor-id="state.actor.value?.id"
      :character-name="state.character.value?.name"
      :query-character-id="state.queryCharacter.value?.id"
      :source="sources.source.value"
      :character-source="sources.characterSource.value"
      :source-choices="sources.sourceChoices.value"
      :editor="sources.editor.value"
      :catalog-session="sources.catalogSession.value"
      :effective-stats="sources.effectiveStats"
      :save-snapshot-draft="sources.saveSnapshotDraft"
      :save-catalog-snapshot-draft="sources.saveCatalogSnapshotDraft"
      @close-picker="picker = undefined"
      @choose-team="sources.chooseTeam"
      @inspect-team-member="(characterId, presetId) => { picker = undefined; sources.editor.value = { characterId, presetId, complete: true }; }"
      @choose-character="sources.chooseCharacter"
      @update:character-source="sources.characterSource.value = $event"
      @choose-catalog-character="sources.chooseCatalogCharacter"
      @close-catalog-session="sources.catalogSession.value = undefined"
      @use-saved-catalog-configuration="sources.useSavedCatalogConfiguration"
      @use-saved-configuration="sources.useSavedConfiguration"
      @close-editor="sources.editor.value = undefined"
    />
    <UnsavedChangesDialog
      v-if="persistence.discardOpen.value"
      @continue="persistence.cancelDiscard"
      @discard="persistence.discardChanges"
      @save="persistence.saveAndLeave(state.selectedLabel.value ? persistence.saveDamage : persistence.saveFile)"
    />
  </WorkspacePageLayout>
</template>
