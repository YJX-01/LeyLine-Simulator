<script setup lang="ts">
import { defineAsyncComponent, ref, watch } from 'vue';
import AnalysisContextBar from '../../components/analysis/AnalysisContextBar.vue';
import AnalysisLayoutDialog from '../../components/analysis/AnalysisLayoutDialog.vue';
import AnalysisPreviewBanner from '../../components/analysis/AnalysisPreviewBanner.vue';
import ArtifactOptimizerPanel from '../../components/analysis/ArtifactOptimizerPanel.vue';
import BuffChordPanel from '../../components/analysis/BuffChordPanel.vue';
import BuffContributionPanel from '../../components/analysis/BuffContributionPanel.vue';
import DamageCompositionPanel from '../../components/analysis/DamageCompositionPanel.vue';
import MultiplierDiffPanel from '../../components/analysis/MultiplierDiffPanel.vue';
import StatGainPanel from '../../components/analysis/StatGainPanel.vue';
import TimelineEvolutionPanel from '../../components/analysis/TimelineEvolutionPanel.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../../components/library/LibraryEmptyState.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import type { AnalysisSourceKind } from '../../domain/analysis/types';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useLibraryPreferencesStore } from '../../stores/library/library-preferences';
import { useDamageAnalysisPage, type AnalysisViewMode } from '../../composables/analysis/use-damage-analysis-page';

const SavedDamageList = defineAsyncComponent(() => import('../../components/calculator/SavedDamageList.vue'));

const props = withDefaults(defineProps<{
  accountId?: string;
  mode?: AnalysisViewMode;
  axisStore?: ReturnType<typeof useAxisWorkspaceStore>;
  axisEditorStore?: ReturnType<typeof useAxisEditorStore>;
}>(), {
  mode: 'visualization',
  axisStore: undefined,
  axisEditorStore: undefined,
});
const emit = defineEmits<{
  'navigate-calculator': [];
  'navigate-analysis': [];
  'navigate-timeline': [];
  'request-axis': [];
}>();

const sourceOptions = [
  { value: 'calculator', label: '静态计算器' },
  { value: 'timeline', label: '时间轴' },
];

const {
  account,
  viewMode,
  analysisSource,
  isTimelineSource,
  timelineScope,
  timelineScopeCounts,
  timelineSummary,
  inspectedHitId,
  inspectedHitFormulaTree,
  timelineTimeUnit,
  timelineFps,
  activeTimeRange,
  timelineDurationBoundsMs,
  hasAnalyzableTarget,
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
  savedPickerOpen,
  loadedSaved,
  loadingSaved,
  loadError,
  liveSnapshot,
  isViewingSaved,
  activeDocument,
  activeSelectedLabel,
  activeRoleName,
  activeTeamName,
  standaloneElementLabel,
  activeWorking,
  activeCriticalDisplayValue,
  activeExpectedDisplayValue,
  activeDamageVisual,
  baselineExpectedDamage,
  artifacts,
  formulaTree,
  baseActor,
  equippedByOthersIds,
  favoriteLevelsMap,
  favoriteIds,
  setAnalysisSource,
  setTimelineScope,
  updateTimelineRange,
  selectInspectedHit,
  compareCandidate,
  exitPreviewComparison,
  applyCandidate,
  saveCandidateCombination,
  saveCandidateLoadout,
  syncWithCalculator,
  openSavedDamage,
  onSavedDeleted,
} = useDamageAnalysisPage(props.accountId, {
  initialMode: props.mode,
  getMode: () => props.mode,
  getAxisStore: () => props.axisStore,
  getAxisEditorStore: () => props.axisEditorStore,
  onShowVisualization: () => {
    if (props.mode !== 'visualization') emit('navigate-analysis');
  },
  onRequestAxis: () => emit('request-axis'),
});

useErrorToast(loadError, { onDismiss: () => { loadError.value = ''; } });
useErrorToast(analysisError);
useErrorToast(
  () => (actionFeedback.value?.kind === 'error' ? actionFeedback.value.text : ''),
  {
    onDismiss: () => {
      if (actionFeedback.value?.kind === 'error') actionFeedback.value = undefined;
    },
  },
);

const preferences = useLibraryPreferencesStore();
const layoutDialogOpen = ref(false);

const selectedCompositionActorId = ref<string | null>(null);
watch([analysisSource, timelineScope, () => timelineSummary.value?.recordIds.join(',')], () => {
  selectedCompositionActorId.value = null;
});
</script>

<template>
  <section class="damage-analysis panel library-page" :aria-label="viewMode === 'visualization' ? '伤害分析' : undefined">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar analysis-toolbar">
      <div class="toolbar-lead">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="分析来源"
          :model-value="analysisSource"
          :options="sourceOptions"
          @update:model-value="setAnalysisSource($event as AnalysisSourceKind)"
        />
        <span v-if="isViewingSaved" class="library-page-status">已存伤害快照</span>
      </div>
      <div class="library-page-actions">
        <button
          v-if="viewMode === 'visualization'"
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          data-size="md"
          aria-haspopup="dialog"
          @click="layoutDialogOpen = true"
        >区块顺序</button>
        <button
          v-if="isViewingSaved && liveSnapshot"
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          data-size="md"
          @click="syncWithCalculator"
        >同步计算器</button>
        <button
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          data-size="md"
          aria-haspopup="dialog"
          @click="savedPickerOpen = true"
        >已存伤害</button>
        <button
          v-if="isTimelineSource"
          type="button"
          class="ui-action"
          data-accent="anemo"
          data-size="md"
          @click="emit('navigate-timeline')"
        >前往时间轴</button>
        <button
          v-else
          type="button"
          class="ui-action"
          data-accent="anemo"
          data-size="md"
          @click="emit('navigate-calculator')"
        >前往伤害计算</button>
      </div>
    </header>

    <p
      v-if="actionFeedback?.kind === 'success'"
      class="analysis-notice"
      role="status"
    >{{ actionFeedback.text }}</p>

    <p v-if="!isTimelineSource && loadingSaved && !activeDocument" class="library-page-status" role="status">正在读取…</p>

    <template v-else-if="isTimelineSource">
      <AnalysisContextBar
        v-if="axisStore"
        source="timeline"
        :artifacts="artifacts"
        :role-name="activeRoleName"
        :team-name="activeTeamName"
        :working="activeWorking"
        :selected-label="activeSelectedLabel"
        :standalone-element-label="standaloneElementLabel"
        :critical-value="activeCriticalDisplayValue"
        :expected-value="activeExpectedDisplayValue"
        :damage-visual="activeDamageVisual"
        :timeline-scope="timelineScope"
        :timeline-scope-counts="timelineScopeCounts"
        :timeline-summary="timelineSummary"
        :time-range="activeTimeRange"
        :timeline-max-ms="timelineDurationBoundsMs"
        @update:timeline-scope="setTimelineScope"
        @update:time-range="updateTimelineRange"
      />
      <LibraryEmptyState
        v-if="!hasAnalyzableTarget"
        :title="axisStore ? '当前选区暂无可分析的伤害' : '请先在时间轴中排轴或打开轴项目'"
        action="前往时间轴"
        @action="emit('navigate-timeline')"
      />
      <template v-else>
        <div v-if="viewMode === 'visualization'" class="analysis-visualizations">
          <AnalysisPreviewBanner
            v-if="activePreviewCandidate"
            :candidate="activePreviewCandidate"
            source="timeline"
            apply-label="应用到时间轴"
            @apply="applyCandidate"
            @exit="exitPreviewComparison"
          />

          <template v-for="panelId in preferences.analysisPanelOrder" :key="panelId">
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
    </template>

    <LibraryEmptyState
      v-else-if="!hasAnalyzableTarget"
      :title="activeDocument ? '请先选择伤害目标' : '暂无可分析的伤害'"
      action="前往伤害计算"
      @action="emit('navigate-calculator')"
    />

    <template v-else>
      <AnalysisContextBar
        source="calculator"
        :artifacts="artifacts"
        :role-name="activeRoleName"
        :team-name="activeTeamName"
        :working="activeWorking"
        :selected-label="activeSelectedLabel"
        :standalone-element-label="standaloneElementLabel"
        :critical-value="activeCriticalDisplayValue"
        :expected-value="activeExpectedDisplayValue"
        :damage-visual="activeDamageVisual"
      />

      <div v-if="viewMode === 'visualization'" class="analysis-visualizations">
        <AnalysisPreviewBanner
          v-if="previewCandidate"
          :candidate="previewCandidate.candidate"
          @apply="applyCandidate"
          @exit="exitPreviewComparison"
        />

        <template v-for="panelId in preferences.analysisPanelOrder" :key="panelId">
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

    <SavedDamageList
      v-if="savedPickerOpen"
      :account-id="account.account.id"
      @close="savedPickerOpen = false"
      @open="openSavedDamage"
      @deleted="onSavedDeleted"
    />

    <AnalysisLayoutDialog
      v-if="layoutDialogOpen"
      :order="preferences.analysisPanelOrder"
      :is-timeline-source="isTimelineSource"
      @update:order="preferences.setAnalysisPanelOrder"
      @reset="preferences.resetAnalysisPanelOrder"
      @close="layoutDialogOpen = false"
    />
  </section>
</template>

<style scoped>
.damage-analysis {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.toolbar-lead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.analysis-notice {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--element-anemo-primary) 40%, var(--line));
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.analysis-visualizations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
</style>
