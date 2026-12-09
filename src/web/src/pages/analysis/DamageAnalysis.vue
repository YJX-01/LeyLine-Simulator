<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import AnalysisContextBar from '../../components/analysis/AnalysisContextBar.vue';
import AnalysisPreviewBanner from '../../components/analysis/AnalysisPreviewBanner.vue';
import ArtifactOptimizerPanel from '../../components/analysis/ArtifactOptimizerPanel.vue';
import BuffContributionPanel from '../../components/analysis/BuffContributionPanel.vue';
import MultiplierDiffPanel from '../../components/analysis/MultiplierDiffPanel.vue';
import StatGainPanel from '../../components/analysis/StatGainPanel.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../../components/library/LibraryEmptyState.vue';
import { useDamageAnalysisPage, type AnalysisViewMode } from './use-damage-analysis-page';

const SavedDamageList = defineAsyncComponent(() => import('../../components/calculator/SavedDamageList.vue'));

const emit = defineEmits<{ 'navigate-calculator': [] }>();

const viewOptions = [
  { value: 'visualization', label: '伤害可视化' },
  { value: 'optimizer', label: '圣遗物优化' },
];

const {
  account,
  viewMode,
  rollTier,
  analysisCritMode,
  analysisLoading,
  analysisError,
  analysisResult,
  previewCandidate,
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
  activeCriticalPoint,
  activeExpectedDisplayValue,
  baselineExpectedDamage,
  artifacts,
  formulaTree,
  baseActor,
  equippedByOthersIds,
  favoriteLevelsMap,
  favoriteIds,
  compareCandidate,
  exitPreviewComparison,
  applyCandidate,
  saveCandidateCombination,
  saveCandidateLoadout,
  syncWithCalculator,
  openSavedDamage,
  onSavedDeleted,
} = useDamageAnalysisPage();
</script>

<template>
  <section class="damage-analysis panel library-page" aria-label="伤害分析">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar analysis-toolbar">
      <span v-if="isViewingSaved" class="library-page-status">已存伤害快照</span>
      <div class="library-page-actions">
        <button
          v-if="isViewingSaved && liveSnapshot"
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          @click="syncWithCalculator"
        >同步计算器</button>
        <button
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          aria-haspopup="dialog"
          @click="savedPickerOpen = true"
        >已存伤害</button>
        <button
          type="button"
          class="ui-action"
          data-accent="anemo"
          @click="emit('navigate-calculator')"
        >前往伤害计算</button>
      </div>
    </header>

    <p v-if="loadError" class="analysis-alert" role="alert">{{ loadError }}</p>
    <p v-if="analysisError" class="analysis-alert" role="alert">{{ analysisError }}</p>
    <p
      v-if="actionFeedback"
      :class="actionFeedback.kind === 'error' ? 'analysis-alert' : 'analysis-notice'"
      :role="actionFeedback.kind === 'error' ? 'alert' : 'status'"
    >{{ actionFeedback.text }}</p>

    <p v-if="loadingSaved && !activeDocument" class="library-page-status" role="status">正在读取…</p>
    <LibraryEmptyState
      v-else-if="!activeDocument || !activeSelectedLabel"
      :title="activeDocument ? '请先选择伤害目标' : '暂无可分析的伤害'"
      action="前往伤害计算"
      @action="emit('navigate-calculator')"
    />

    <template v-else>
      <AnalysisContextBar
        :artifacts="artifacts"
        :role-name="activeRoleName"
        :team-name="activeTeamName"
        :working="activeWorking"
        :selected-label="activeSelectedLabel"
        :standalone-element-label="standaloneElementLabel"
        :critical-value="activeCriticalPoint?.value"
        :expected-value="activeExpectedDisplayValue"
      />

      <div class="analysis-switcher">
        <ChoiceGroup
          joined
          label="分析视角"
          tone="hydro"
          :model-value="viewMode"
          :options="viewOptions"
          @update:model-value="viewMode = $event as AnalysisViewMode"
        />
      </div>

      <div v-if="viewMode === 'visualization'" class="analysis-visualizations">
        <AnalysisPreviewBanner
          v-if="previewCandidate"
          :candidate="previewCandidate.candidate"
          @apply="applyCandidate"
          @exit="exitPreviewComparison"
        />

        <StatGainPanel
          v-model:tier="rollTier"
          v-model:crit-mode="analysisCritMode"
          :result="analysisResult?.marginal"
          :loading="analysisLoading"
        />
        <BuffContributionPanel
          :result="analysisResult?.attributions"
          :loading="analysisLoading"
        />
        <MultiplierDiffPanel
          :crit-balance="analysisResult?.critBalance"
          :diff="analysisResult?.multiplierDiff ?? previewCandidate?.candidate.multiplierDiff"
          :formula-tree="formulaTree"
          :loading="analysisLoading"
        />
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
        @save-combination="saveCandidateCombination"
        @save-loadout="saveCandidateLoadout"
      />
    </template>

    <SavedDamageList
      v-if="savedPickerOpen"
      :account-id="account.account.id"
      @close="savedPickerOpen = false"
      @open="openSavedDamage"
      @deleted="onSavedDeleted"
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

.analysis-alert {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--element-pyro-primary) 40%, var(--line));
  border-radius: var(--control-radius);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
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

.analysis-switcher {
  width: min(100%, 320px);
  min-width: 0;
}

.analysis-visualizations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

@media (max-width: 700px) {
  .analysis-switcher {
    width: 100%;
  }
}
</style>
