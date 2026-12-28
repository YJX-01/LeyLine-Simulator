<script setup lang="ts">
import { ref, watch } from 'vue';
import AnalysisWorkspaceShell from '../../entities/project/analysis/AnalysisWorkspaceShell.vue';
import WorkspacePageLayout from '../../shared/workbench/WorkspacePageLayout.vue';
import AnalysisLayoutDialog from './AnalysisLayoutDialog.vue';
import AnalysisPreviewBanner from './AnalysisPreviewBanner.vue';
import ArtifactOptimizerPanel from './ArtifactOptimizerPanel.vue';
import BuffChordPanel from './BuffChordPanel.vue';
import BuffContributionPanel from './BuffContributionPanel.vue';
import DamageCompositionPanel from './DamageCompositionPanel.vue';
import MultiplierDiffPanel from './MultiplierDiffPanel.vue';
import StatGainPanel from './StatGainPanel.vue';
import TimelineEvolutionPanel from './TimelineEvolutionPanel.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import { useAnalysisPanelOrder } from './panel-order';
import { useDamageAnalysisPage, type AnalysisViewMode } from './use-damage-analysis-page';

const props = withDefaults(defineProps<{
  accountId?: string;
  mode?: AnalysisViewMode;
}>(), {
  mode: 'visualization',
});
const emit = defineEmits<{
  'navigate-calculator': [];
  'navigate-analysis': [];
  'navigate-timeline': [];
}>();

const analysisPage = useDamageAnalysisPage(props.accountId, {
  initialMode: props.mode,
  getMode: () => props.mode,
  onShowVisualization: () => {
    if (props.mode !== 'visualization') emit('navigate-analysis');
  },
});

const {
  account,
  viewMode,
  analysisSource,
  isTimelineSource,
  timelineScope,
  timelineSummary,
  inspectedHitId,
  inspectedHitFormulaTree,
  timelineTimeUnit,
  timelineFps,
  rollTier,
  analysisCritMode,
  analysisLoading,
  analysisError,
  analysisResult,
  previewCandidate,
  activePreviewCandidate,
  activeTimelineOptimizeTarget,
  timelineTargetSignature,
  timelineArtifactMain,
  actionFeedback,
  loadedSaved,
  loadError,
  activeDocument,
  activeRoleName,
  activeDamageVisual,
  baselineExpectedDamage,
  formulaTree,
  baseActor,
  equippedByOthersIds,
  favoriteLevelsMap,
  favoriteIds,
  selectInspectedHit,
  compareCandidate,
  exitPreviewComparison,
  applyCandidate,
  saveCandidateCombination,
  saveCandidateLoadout,
} = analysisPage;

useErrorToast(loadError);
useErrorToast(analysisError);
useErrorToast(
  () => (actionFeedback.value?.kind === 'error' ? actionFeedback.value.text : ''),
  {
    onDismiss: () => {
      if (actionFeedback.value?.kind === 'error') actionFeedback.value = undefined;
    },
  },
);

const panelOrderStore = useAnalysisPanelOrder();
const layoutDialogOpen = ref(false);

const selectedCompositionActorId = ref<string | null>(null);
watch([analysisSource, timelineScope, () => timelineSummary.value?.recordIds.join(',')], () => {
  selectedCompositionActorId.value = null;
});
</script>

<template>
  <WorkspacePageLayout variant="workbench" class="damage-analysis" :label="viewMode === 'visualization' ? '伤害分析' : undefined">
    <AnalysisWorkspaceShell
      :context="analysisPage"
      @navigate-calculator="emit('navigate-calculator')"
      @navigate-timeline="emit('navigate-timeline')"
    >
      <template #toolbar-actions>
        <UiButton
          v-if="viewMode === 'visualization'"
          variant="soft"
          tone="primary"
          size="md"
          aria-haspopup="dialog"
          @click="layoutDialogOpen = true"
        >区块顺序</UiButton>
      </template>

      <template v-if="actionFeedback?.kind === 'success'" #status>
        <UiBanner variant="status" as="p" tone="primary" data-testid="analysis-status-notice" role="status">{{ actionFeedback.text }}</UiBanner>
      </template>

      <template v-if="isTimelineSource">
        <div v-if="viewMode === 'visualization'" class="ui-stack" data-gap="lg">
          <AnalysisPreviewBanner
            v-if="activePreviewCandidate"
            :candidate="activePreviewCandidate"
            source="timeline"
            apply-label="应用到时间轴"
            @apply="applyCandidate"
            @exit="exitPreviewComparison"
          />

          <template v-for="panelId in panelOrderStore.order" :key="panelId">
            <DamageCompositionPanel
              v-if="panelId === 'composition'"
              :composition="timelineSummary"
              :formula-tree="formulaTree"
              :attributions="analysisResult?.attributions"
              :selected-actor-id="selectedCompositionActorId"
              :loading="analysisLoading"
              @select-actor="selectedCompositionActorId = $event"
            />
            <TimelineEvolutionPanel
              v-else-if="panelId === 'evolution'"
              :composition="timelineSummary"
              :loading="analysisLoading"
            />
            <StatGainPanel
              v-else-if="panelId === 'stat-gain'"
              v-model:tier="rollTier"
              v-model:crit-mode="analysisCritMode"
              :result="analysisResult?.marginal"
              :actor-breakdowns="analysisResult?.marginalsByActor"
              :crit-balance="analysisResult?.critBalance"
              :loading="analysisLoading"
              hide-crit-mode
            />
            <BuffChordPanel
              v-else-if="panelId === 'buff-chord'"
              :result="analysisResult?.attributions"
              :composition="timelineSummary"
              :role-name="activeRoleName"
              :loading="analysisLoading"
            />
            <BuffContributionPanel
              v-else-if="panelId === 'buff-contribution'"
              :result="analysisResult?.attributions"
              :loading="analysisLoading"
            />
            <MultiplierDiffPanel
              v-else-if="panelId === 'multiplier-diff' && (analysisLoading || analysisResult?.critBalance || formulaTree || (timelineSummary && timelineSummary.hitCount > 1))"
              :crit-balance="analysisResult?.critBalance"
              :damage-visual="activeDamageVisual"
              :diff="analysisResult?.multiplierDiff ?? activePreviewCandidate?.multiplierDiff"
              :formula-tree="formulaTree"
              :composition="timelineSummary"
              :selected-actor-id="selectedCompositionActorId"
              :inspected-record-id="inspectedHitId"
              :inspected-formula-tree="inspectedHitFormulaTree"
              :time-unit="timelineTimeUnit"
              :fps="timelineFps"
              :loading="analysisLoading"
              @select-record="selectInspectedHit"
              @clear-actor-filter="selectedCompositionActorId = null"
            />
          </template>
        </div>
        <ArtifactOptimizerPanel
          v-show="viewMode === 'optimizer'"
          :key="`timeline:${account.account.id}:${activeTimelineOptimizeTarget?.project.id ?? 'none'}`"
          :timeline-target="activeTimelineOptimizeTarget"
          :target-signature="timelineTargetSignature"
          :preferred-actor-id="timelineSummary?.byActor[0]?.actorId"
          :inventory="account.account.artifacts"
          :account-characters="account.account.characters"
          :equipped-by-others-ids="equippedByOthersIds"
          :favorite-ids="favoriteIds"
          :favorite-levels="favoriteLevelsMap"
          :artifact-main="timelineArtifactMain"
          :baseline-expected-damage="baselineExpectedDamage"
          @compare="compareCandidate"
          @apply="applyCandidate"
          @save-combination="(candidate, _res, actorId) => saveCandidateCombination(candidate, actorId)"
          @save-loadout="(candidate, _res, actorId) => saveCandidateLoadout(candidate, actorId)"
        />
      </template>

      <template v-else>
        <div v-if="viewMode === 'visualization'" class="ui-stack" data-gap="lg">
          <AnalysisPreviewBanner
            v-if="previewCandidate"
            :candidate="previewCandidate.candidate"
            @apply="applyCandidate"
            @exit="exitPreviewComparison"
          />

          <template v-for="panelId in panelOrderStore.order" :key="panelId">
            <DamageCompositionPanel
              v-if="panelId === 'composition'"
              :formula-tree="formulaTree"
              :attributions="analysisResult?.attributions"
              :loading="analysisLoading"
            />
            <StatGainPanel
              v-else-if="panelId === 'stat-gain'"
              v-model:tier="rollTier"
              v-model:crit-mode="analysisCritMode"
              :result="analysisResult?.marginal"
              :crit-balance="analysisResult?.critBalance"
              :loading="analysisLoading"
            />
            <BuffChordPanel
              v-else-if="panelId === 'buff-chord'"
              :result="analysisResult?.attributions"
              :role-name="activeRoleName"
              :loading="analysisLoading"
            />
            <BuffContributionPanel
              v-else-if="panelId === 'buff-contribution'"
              :result="analysisResult?.attributions"
              :loading="analysisLoading"
            />
            <MultiplierDiffPanel
              v-else-if="panelId === 'multiplier-diff'"
              :crit-balance="analysisResult?.critBalance"
              :damage-visual="activeDamageVisual"
              :diff="analysisResult?.multiplierDiff ?? previewCandidate?.candidate.multiplierDiff"
              :formula-tree="formulaTree"
              :loading="analysisLoading"
            />
          </template>
        </div>

        <ArtifactOptimizerPanel
          v-show="viewMode === 'optimizer'"
          :key="`${account.account.id}:${loadedSaved?.id ?? 'live'}`"
          :document="activeDocument"
          :inventory="account.account.artifacts"
          :actor-id="activeDocument?.actorId"
          :equipped-by-others-ids="equippedByOthersIds"
          :favorite-ids="favoriteIds"
          :favorite-levels="favoriteLevelsMap"
          :artifact-main="baseActor?.build?.artifactMain"
          :baseline-expected-damage="baselineExpectedDamage"
          @compare="compareCandidate"
          @apply="applyCandidate"
          @save-combination="(candidate, _res, actorId) => saveCandidateCombination(candidate, actorId)"
          @save-loadout="(candidate, _res, actorId) => saveCandidateLoadout(candidate, actorId)"
        />
      </template>

      <template #dialogs>
        <AnalysisLayoutDialog
          v-if="layoutDialogOpen"
          :order="panelOrderStore.order"
          :is-timeline-source="isTimelineSource"
          @update:order="panelOrderStore.setOrder"
          @reset="panelOrderStore.resetOrder"
          @close="layoutDialogOpen = false"
        />
      </template>
    </AnalysisWorkspaceShell>
  </WorkspacePageLayout>
</template>
