import { onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../../composables/use-damage-analysis';
import { useAccountStore } from '../../stores/account';
import { useArtifactCombinationsStore } from '../../stores/artifact-combinations';
import { useCalculatorSessionStore } from '../../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import type {
  ActionFeedback,
  AnalysisViewMode,
  PreviewCandidateState,
  PreviewTimelineProjectState,
  UseDamageAnalysisPageOptions,
} from './damage-analysis-types';
import { useAnalysisCandidateActions } from './use-analysis-candidate-actions';
import { useAnalysisFormulaView } from './use-analysis-formula-view';
import { useAnalysisTargetSource } from './use-analysis-target-source';
import { useAnalysisVisualizationSync } from './use-analysis-visualization-sync';

export type {
  ActionFeedback,
  AnalysisViewMode,
  PreviewCandidateState,
  UseDamageAnalysisPageOptions,
} from './damage-analysis-types';

/** Coordinate live calculator bridge, saved snapshot loading, visualization worker, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
  const artifactCombinations = useArtifactCombinationsStore();
  const calculatorSession = useCalculatorSessionStore();
  const characterLoadouts = useCharacterLoadoutsStore();

  const {
    working: localWorking,
    criticalResult: localCriticalResult,
    expectedResult: localExpectedResult,
    disposeWorker,
    invalidate,
    evaluate,
  } = useCalculatorEvaluation();

  const {
    loading: analysisLoading,
    error: analysisError,
    result: analysisResult,
    analyze: runVisualization,
    invalidate: invalidateVisualization,
    dispose: disposeVisualization,
  } = useDamageAnalysis();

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

  function clearPreview() {
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    clearExpectedTimelineCache();
  }

  function clearVisualizationMatch() {
    lastAnalyzedKey = '';
    analyzedTimelineKey.value = '';
  }

  function resetVisualization() {
    clearVisualizationMatch();
    invalidateVisualization();
  }

  if (options?.getMode) {
    watch(
      () => options.getMode!(),
      next => {
        viewMode.value = next;
      },
      { immediate: true, flush: 'sync' },
    );
  }

  const target = useAnalysisTargetSource({
    account,
    ownerAccountId,
    artifactCombinations,
    calculatorSession,
    getAxisStore: options?.getAxisStore,
    getAxisEditorStore: options?.getAxisEditorStore,
    onRequestAxis: options?.onRequestAxis,
    previewCandidate,
    previewTimelineProject,
    actionFeedback,
    clearPreview,
    resetVisualization,
    invalidateCalculator: invalidate,
    evaluateCalculator: evaluate,
  });

  onActivated(() => {
    if (options?.getMode) {
      viewMode.value = options.getMode();
    }
    isPageActive.value = true;
    target.applyPendingTimelineAnalysis();
  });

  onDeactivated(() => {
    isPageActive.value = false;
    target.savedPickerOpen.value = false;
    clearExpectedTimelineCache();
    if (analysisLoading.value) {
      resetVisualization();
    }
  });

  onBeforeUnmount(() => {
    clearExpectedTimelineCache();
    disposeWorker();
    disposeVisualization();
  });

  const formula = useAnalysisFormulaView({
    account,
    isTimelineSource: target.isTimelineSource,
    timelineScope: target.timelineScope,
    timelineRecordIds: target.timelineRecordIds,
    activeTimeRange: target.activeTimeRange,
    timelineTargetSignature: target.timelineTargetSignature,
    currentTimelineTargetKey: target.currentTimelineTargetKey,
    axisStore: target.axisStore,
    axisProject: target.axisProject,
    axisResult: target.axisResult,
    effectiveTimelineProject: target.effectiveTimelineProject,
    effectiveTimelineResult: target.effectiveTimelineResult,
    timelineSingleRecord: target.timelineSingleRecord,
    liveSnapshot: target.liveSnapshot,
    loadedSaved: target.loadedSaved,
    loadingSaved: target.loadingSaved,
    previewCandidate,
    previewTimelineProject,
    effectiveDisplayDocument: target.effectiveDisplayDocument,
    activeRecord: target.activeRecord,
    activeActor: target.activeActor,
    activeHitOwner: target.activeHitOwner,
    activeStandalone: target.activeStandalone,
    localWorking,
    localCriticalResult,
    localExpectedResult,
    analysisLoading,
    analysisResult,
    analyzedTimelineKey,
  });

  clearExpectedTimelineCache = formula.clearExpectedTimelineCache;

  useAnalysisVisualizationSync({
    account,
    ownerAccountId,
    isPageActive,
    viewMode,
    getMode: options?.getMode,
    isTimelineSource: target.isTimelineSource,
    effectiveDisplayDocument: target.effectiveDisplayDocument,
    activeSelectedLabel: target.activeSelectedLabel,
    activeTimelineTarget: target.activeTimelineTarget,
    currentTimelineTargetKey: target.currentTimelineTargetKey,
    axisStore: target.axisStore,
    rollTier,
    analysisCritMode,
    analysisLoading,
    analysisResult,
    analyzedTimelineKey,
    runVisualization,
    clearPreview,
    resetVisualization,
    clearVisualizationMatch,
    getLastAnalyzedKey: () => lastAnalyzedKey,
    setLastAnalyzedKey: key => { lastAnalyzedKey = key; },
  });

  const candidateActions = useAnalysisCandidateActions({
    account,
    artifactCombinations,
    characterLoadouts,
    isTimelineSource: target.isTimelineSource,
    isViewingSaved: target.isViewingSaved,
    axisStore: target.axisStore,
    axisProject: target.axisProject,
    activeDocument: target.activeDocument,
    liveSnapshot: target.liveSnapshot,
    loadedSaved: target.loadedSaved,
    baseActor: target.baseActor,
    activeAccountCharacter: target.activeAccountCharacter,
    activeRoleName: target.activeRoleName,
    viewMode,
    previewCandidate,
    previewTimelineProject,
    actionFeedback,
    loadError: target.loadError,
    nextPreviewToken: () => ++previewRequest,
    isCurrentPreviewToken: token => token === previewRequest,
    clearPreview,
    clearVisualizationMatch,
    resetVisualization,
    invalidateCalculator: invalidate,
    evaluateCalculator: evaluate,
    syncWithCalculator: target.syncWithCalculator,
    onShowVisualization: options?.onShowVisualization,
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
    analysisLoading,
    analysisError,
    analysisResult,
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
