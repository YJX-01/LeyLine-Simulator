import { onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, type ComputedRef } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import type { DamageCalculatorDocument } from '@leyline/schema';
import { useCalculatorEvaluation } from '../../composables/calculator/use-calculator-evaluation';
import { useDamageAnalysis } from '../../composables/analysis/use-damage-analysis';
import type { VisualizationAnalysisResult, VisualizationOptions, VisualizationTargetInput } from '../../domain/analysis/types';
import { useAccountStore } from '../../stores/account/account';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import { useCalculatorSessionStore } from '../../stores/workspace/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import type {
  ActionFeedback,
  AnalysisPageSession,
  AnalysisTargetContext,
  AnalysisViewMode,
  PreviewCandidateState,
  PreviewTimelineProjectState,
  UseDamageAnalysisPageOptions,
} from './damage-analysis-types';
import { useAnalysisCandidateActions } from './use-analysis-candidate-actions';
import { useAnalysisFormulaView } from './use-analysis-formula-view';
import { useAnalysisTargetSource } from './use-analysis-target-source';

export type {
  ActionFeedback,
  AnalysisViewMode,
  PreviewCandidateState,
  UseDamageAnalysisPageOptions,
} from './damage-analysis-types';

type VisualizationRunner = (
  target: DamageCalculatorDocument | VisualizationTargetInput,
  options: VisualizationOptions,
) => Promise<VisualizationAnalysisResult | null>;

function bindVisualizationSync(
  session: AnalysisPageSession,
  target: AnalysisTargetContext,
  activeTimelineTarget: ComputedRef<VisualizationTargetInput | undefined>,
  runVisualization: VisualizationRunner,
  keyState: { get: () => string; set: (key: string) => void },
): void {
  const { account, ownerAccountId } = session.stores;
  const { isPageActive, viewMode, rollTier, critMode, preview } = session.ui;
  const { viz } = session.services;
  const { timeline, project, active, role } = target;
  const resolveMode = () => session.getMode?.() ?? viewMode.value;

  watch(timeline.targetKey, (next, prev) => {
    if (next !== prev && (!isPageActive.value || resolveMode() !== 'visualization')) viz.reset();
  });

  watch(
    [
      isPageActive,
      resolveMode,
      timeline.isTimelineSource,
      active.displayDocument,
      role.selectedLabel,
      activeTimelineTarget,
      () => project.axisStore.value?.currentSignature,
      rollTier,
      critMode,
    ],
    ([isActive, mode, timelineMode, doc, label, timelineTarget, _axisSig, tier, crit]) => {
      if (account.account.id !== ownerAccountId) return;
      if (timelineMode) {
        if (!timelineTarget) { viz.reset(); return; }
        if (!isActive || mode !== 'visualization') { if (viz.loading.value) viz.reset(); return; }
        const targetKey = timeline.targetKey.value;
        const key = JSON.stringify({ targetKey, tier });
        if (key === keyState.get() && (viz.result.value || viz.loading.value)) return;
        keyState.set(key);
        viz.analyzedTimelineKey.value = '';
        void runVisualization(timelineTarget, { tier, critMode: 'expected' }).then(res => {
          if (res && keyState.get() === key && timeline.targetKey.value === targetKey) {
            viz.analyzedTimelineKey.value = targetKey;
          }
        });
        return;
      }
      if (!doc?.recordId || !label) { viz.reset(); return; }
      if (!isActive || mode !== 'visualization') { if (viz.loading.value) viz.reset(); return; }
      const key = JSON.stringify({ doc, tier, critMode: crit });
      if (key === keyState.get() && (viz.result.value || viz.loading.value)) return;
      keyState.set(key);
      viz.analyzedTimelineKey.value = '';
      void runVisualization(doc, { tier, critMode: crit });
    },
    { immediate: true },
  );

  watch(
    () => project.axisStore.value?.currentSignature,
    () => {
      preview.clear();
      if (!isPageActive.value || resolveMode() !== 'visualization') viz.reset();
      else viz.clearMatch();
    },
  );
}

/** Coordinate live calculator bridge, saved snapshot loading, visualization worker, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
  const calcWorker = useCalculatorEvaluation();
  const analysisWorker = useDamageAnalysis();

  const viewMode = ref<AnalysisViewMode>(options?.getMode?.() ?? options?.initialMode ?? 'visualization');
  const isPageActive = ref(true);
  const rollTier = ref<RollTierMode>('average');
  const analysisCritMode = ref<'expected' | 'critical'>('expected');
  const previewCandidate = shallowRef<PreviewCandidateState>();
  const previewTimelineProject = shallowRef<PreviewTimelineProjectState>();
  const actionFeedback = ref<ActionFeedback>();
  const analyzedTimelineKey = ref('');

  let previewRequest = 0;
  let lastAnalyzedKey = '';
  let clearExpectedTimelineCache = () => {};

  const clearPreview = () => {
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    clearExpectedTimelineCache();
  };
  const clearVisualizationMatch = () => {
    lastAnalyzedKey = '';
    analyzedTimelineKey.value = '';
  };
  const resetVisualization = () => {
    clearVisualizationMatch();
    analysisWorker.invalidate();
  };

  if (options?.getMode) {
    watch(() => options.getMode!(), next => { viewMode.value = next; }, { immediate: true, flush: 'sync' });
  }

  const session: AnalysisPageSession = {
    stores: {
      account,
      ownerAccountId,
      combinations: useArtifactCombinationsStore(),
      loadouts: useCharacterLoadoutsStore(),
      calculatorSession: useCalculatorSessionStore(),
    },
    axis: {
      getAxisStore: options?.getAxisStore,
      getAxisEditorStore: options?.getAxisEditorStore,
      onRequestAxis: options?.onRequestAxis,
      onShowVisualization: options?.onShowVisualization,
    },
    ui: {
      isPageActive,
      viewMode,
      rollTier,
      critMode: analysisCritMode,
      feedback: actionFeedback,
      preview: {
        candidate: previewCandidate,
        timelineProject: previewTimelineProject,
        clear: clearPreview,
        nextToken: () => ++previewRequest,
        isCurrentToken: token => token === previewRequest,
      },
    },
    services: {
      calc: {
        working: calcWorker.working,
        criticalResult: calcWorker.criticalResult,
        expectedResult: calcWorker.expectedResult,
        invalidate: calcWorker.invalidate,
        evaluate: calcWorker.evaluate,
      },
      viz: {
        loading: analysisWorker.loading,
        result: analysisWorker.result,
        analyzedTimelineKey,
        clearMatch: clearVisualizationMatch,
        reset: resetVisualization,
      },
    },
    getMode: options?.getMode,
  };

  const target = useAnalysisTargetSource(session);
  const formula = useAnalysisFormulaView({ session, target: target.context });
  clearExpectedTimelineCache = formula.clearExpectedTimelineCache;
  const candidateActions = useAnalysisCandidateActions({ session, target: target.context });

  bindVisualizationSync(session, target.context, target.activeTimelineTarget, analysisWorker.analyze, {
    get: () => lastAnalyzedKey,
    set: key => { lastAnalyzedKey = key; },
  });

  onActivated(() => {
    if (options?.getMode) viewMode.value = options.getMode();
    isPageActive.value = true;
    target.applyPendingTimelineAnalysis();
  });
  onDeactivated(() => {
    isPageActive.value = false;
    target.savedPickerOpen.value = false;
    clearExpectedTimelineCache();
    if (analysisWorker.loading.value) resetVisualization();
  });
  onBeforeUnmount(() => {
    clearExpectedTimelineCache();
    calcWorker.disposeWorker();
    analysisWorker.dispose();
  });

  return {
    account,
    viewMode,
    analysisSource: target.analysisSource,
    isTimelineSource: target.isTimelineSource,
    timelineScope: target.timelineScope,
    timelineScopeCounts: target.timelineScopeCounts,
    timelineRecordIds: target.timelineRecordIds,
    timelineSummary: formula.timelineSummary,
    effectiveTimelineProject: target.effectiveTimelineProject,
    effectiveTimelineResult: target.effectiveTimelineResult,
    inspectedHitId: formula.inspectedHitId,
    inspectedHitFormulaTree: formula.inspectedHitFormulaTree,
    timelineTimeUnit: target.timelineTimeUnit,
    timelineFps: target.timelineFps,
    activeTimeRange: target.activeTimeRange,
    timelineDurationBoundsMs: target.timelineDurationBoundsMs,
    hasAnalyzableTarget: target.hasAnalyzableTarget,
    rollTier,
    analysisCritMode,
    analysisLoading: analysisWorker.loading,
    analysisError: analysisWorker.error,
    analysisResult: analysisWorker.result,
    previewCandidate,
    activePreviewCandidate: target.activePreviewCandidate,
    activeTimelineOptimizeTarget: target.activeTimelineOptimizeTarget,
    timelineTargetSignature: target.timelineTargetSignature,
    timelineArtifactMain: target.timelineArtifactMain,
    actionFeedback,
    savedPickerOpen: target.savedPickerOpen,
    loadedSaved: target.loadedSaved,
    loadingSaved: target.loadingSaved,
    loadError: target.loadError,
    liveSnapshot: target.liveSnapshot,
    isViewingSaved: target.isViewingSaved,
    activeDocument: target.activeDocument,
    activeSelectedLabel: target.activeSelectedLabel,
    activeRoleName: target.activeRoleName,
    activeTeamName: target.activeTeamName,
    standaloneElementLabel: target.standaloneElementLabel,
    activeWorking: formula.activeWorking,
    activeCriticalPoint: formula.activeCriticalPoint,
    activeCriticalDisplayValue: formula.activeCriticalDisplayValue,
    activeExpectedDisplayValue: formula.activeExpectedDisplayValue,
    activeDamageVisual: formula.activeDamageVisual,
    baselineExpectedDamage: formula.baselineExpectedDamage,
    artifacts: formula.artifacts,
    formulaTree: formula.formulaTree,
    baseActor: target.baseActor,
    equippedByOthersIds: target.equippedByOthersIds,
    favoriteLevelsMap: target.favoriteLevelsMap,
    favoriteIds: target.favoriteIds,
    setAnalysisSource: target.setAnalysisSource,
    setTimelineScope: target.setTimelineScope,
    updateTimelineRange: target.updateTimelineRange,
    selectInspectedHit: formula.selectInspectedHit,
    compareCandidate: candidateActions.compareCandidate,
    exitPreviewComparison: candidateActions.exitPreviewComparison,
    applyCandidate: candidateActions.applyCandidate,
    saveCandidateCombination: candidateActions.saveCandidateCombination,
    saveCandidateLoadout: candidateActions.saveCandidateLoadout,
    syncWithCalculator: target.syncWithCalculator,
    openSavedDamage: target.openSavedDamage,
    onSavedDeleted: target.onSavedDeleted,
  };
}
