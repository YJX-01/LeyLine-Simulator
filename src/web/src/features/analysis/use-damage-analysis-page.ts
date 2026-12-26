import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, type ComputedRef } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import type { DamageCalculatorDocument, Project } from '@leyline/schema';
import { useAnalysisTargetContext } from '../../composables/analysis/use-analysis-target-context';
import {
  buildTimelineTargetKey,
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  resolveActiveDocumentActors,
  resolveFavoriteLevelsMap,
} from '../../domain/analysis/target-derivation';
import type { VisualizationAnalysisResult, VisualizationOptions, VisualizationTargetInput } from '../../domain/analysis/types';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import type { useAxisEditorStore } from '../../stores/axis/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis/axis-workspace';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import type {
  ActionFeedback,
  AnalysisPageSession,
  AnalysisTargetContext,
  AnalysisViewMode,
  PreviewCandidateState,
  PreviewTimelineProjectState,
} from './damage-analysis-types';
import { useAnalysisCandidateActions } from './use-analysis-candidate-actions';
import { useAnalysisFormulaView } from './use-analysis-formula-view';
import { useDamageAnalysis } from './use-damage-analysis';

export type { AnalysisViewMode } from './damage-analysis-types';

interface UseDamageAnalysisPageOptions {
  initialMode?: AnalysisViewMode;
  getMode?: () => AnalysisViewMode;
  getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
  getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
  onShowVisualization?: () => void;
  onRequestAxis?: () => void;
}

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
        if (!timelineTarget) {
          viz.reset();
          return;
        }
        if (!isActive || mode !== 'visualization') {
          if (viz.loading.value) viz.reset();
          return;
        }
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
      if (!doc?.recordId || !label) {
        viz.reset();
        return;
      }
      if (!isActive || mode !== 'visualization') {
        if (viz.loading.value) viz.reset();
        return;
      }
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

/** Coordinate shared target context, candidate previews, visualization worker, formula trees, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const combinations = useArtifactCombinationsStore();
  const loadouts = useCharacterLoadoutsStore();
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

  const baseTarget = useAnalysisTargetContext(scopedAccountId, {
    getAxisStore: options?.getAxisStore,
    getAxisEditorStore: options?.getAxisEditorStore,
    onRequestAxis: options?.onRequestAxis,
    consumeTimelineHandoff: true,
    onTargetReset: () => {
      clearPreview();
      actionFeedback.value = undefined;
      resetVisualization();
    },
  });

  watch(() => baseTarget.timelineRecordIds.value.join(','), (next, prev) => {
    if (next !== prev) clearPreview();
  });

  const effectiveTimelineProject = computed<Project | undefined>(() =>
    previewTimelineProject.value?.project ?? baseTarget.axisProject.value,
  );
  const effectiveTimelineResult = computed(() =>
    previewTimelineProject.value?.evalResult ?? baseTarget.axisResult.value,
  );
  const effectiveSingleRecord = computed(() => {
    if (!baseTarget.isTimelineSource.value || baseTarget.timelineRecordIds.value.length !== 1) return undefined;
    const id = baseTarget.timelineRecordIds.value[0];
    return effectiveTimelineProject.value?.timeline.find(entry => entry.id === id);
  });
  const effectiveDisplayDocument = computed(() =>
    baseTarget.isTimelineSource.value ? undefined : (previewCandidate.value?.document ?? baseTarget.activeDocument.value),
  );
  const previewActors = computed(() => resolveActiveDocumentActors(previewCandidate.value?.document));
  const effectiveRecord = computed(() => (previewCandidate.value ? previewActors.value.record : baseTarget.activeRecord.value));
  const effectiveActor = computed(() => (previewCandidate.value ? previewActors.value.actor : baseTarget.activeActor.value));
  const effectiveHitOwner = computed(() => (previewCandidate.value ? previewActors.value.hitOwner : baseTarget.activeHitOwner.value));
  const effectiveStandalone = computed(() =>
    baseTarget.isTimelineSource.value ? effectiveSingleRecord.value?.reactionEvent : baseTarget.activeStandalone.value,
  );

  const activeTimelineTarget = computed<VisualizationTargetInput | undefined>(() => {
    const base = baseTarget.activeTimelineOptimizeTarget.value;
    if (!base) return undefined;
    const previewProj = previewTimelineProject.value;
    return previewProj
      ? { source: 'timeline', project: previewProj.project, baseline: base.project, recordIds: base.recordIds }
      : base;
  });
  const currentTimelineTargetKey = computed(() => {
    const target = activeTimelineTarget.value;
    if (!baseTarget.isTimelineSource.value || !target) return '';
    return buildTimelineTargetKey({
      projectId: target.project.id,
      axisSig: baseTarget.timelineTargetSignature.value,
      previewKey: previewTimelineProject.value?.candidate.key ?? '',
      scope: baseTarget.timelineScope.value,
      activeTimeRange: baseTarget.activeTimeRange.value,
      recordIds: target.recordIds,
    });
  });
  const activePreviewCandidate = computed(() =>
    baseTarget.isTimelineSource.value ? previewTimelineProject.value?.candidate : previewCandidate.value?.candidate,
  );

  const equippedByOthersIds = computed(() =>
    baseTarget.isTimelineSource.value
      ? collectEquippedOutsideTeamIds(baseTarget.account.account.characters, baseTarget.axisProject.value)
      : collectEquippedByOthersIds(
          baseTarget.account.account.characters,
          baseTarget.activeAccountCharacter.value?.id,
          baseTarget.baseActor.value?.build?.character.id,
        ),
  );
  const timelineArtifactMain = computed(() =>
    baseTarget.axisProject.value?.candidate.actors.find(entry => entry.build)?.build?.artifactMain,
  );
  const favoriteLevelsMap = computed(() =>
    resolveFavoriteLevelsMap(
      baseTarget.account.account.artifacts.map(item => item.id),
      id => combinations.artifactFavoriteLevel(baseTarget.account.account.id, id),
    ),
  );
  const favoriteIds = computed(() => Object.keys(favoriteLevelsMap.value));

  const session: AnalysisPageSession = {
    stores: {
      account: baseTarget.account,
      ownerAccountId: baseTarget.ownerAccountId,
      combinations,
      loadouts,
      calculatorSession: baseTarget.calculatorSession,
    },
    axis: {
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
      calc: baseTarget.calc,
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

  const targetContext: AnalysisTargetContext = {
    timeline: {
      isTimelineSource: baseTarget.isTimelineSource,
      scope: baseTarget.timelineScope,
      recordIds: baseTarget.timelineRecordIds,
      activeTimeRange: baseTarget.activeTimeRange,
      targetSignature: baseTarget.timelineTargetSignature,
      targetKey: currentTimelineTargetKey,
    },
    project: {
      axisStore: baseTarget.axisStore,
      axisProject: baseTarget.axisProject,
      baseSummary: baseTarget.baseTimelineSummary,
      effectiveProject: effectiveTimelineProject,
      effectiveResult: effectiveTimelineResult,
      singleRecord: effectiveSingleRecord,
    },
    saved: {
      liveSnapshot: baseTarget.liveSnapshot,
      loadedSaved: baseTarget.loadedSaved,
      loadingSaved: baseTarget.loadingSaved,
      isViewingSaved: baseTarget.isViewingSaved,
      loadError: baseTarget.loadError,
      syncWithCalculator: baseTarget.syncWithCalculator,
    },
    active: {
      document: baseTarget.activeDocument,
      displayDocument: effectiveDisplayDocument,
      record: effectiveRecord,
      actor: effectiveActor,
      hitOwner: effectiveHitOwner,
      standalone: effectiveStandalone,
    },
    role: {
      selectedLabel: baseTarget.activeSelectedLabel,
      roleName: baseTarget.activeRoleName,
      accountCharacter: baseTarget.activeAccountCharacter,
      baseActor: baseTarget.baseActor,
    },
  };

  const formula = useAnalysisFormulaView({ session, target: targetContext });
  clearExpectedTimelineCache = formula.clearExpectedTimelineCache;
  const candidateActions = useAnalysisCandidateActions({ session, target: targetContext });

  bindVisualizationSync(session, targetContext, activeTimelineTarget, analysisWorker.analyze, {
    get: () => lastAnalyzedKey,
    set: key => { lastAnalyzedKey = key; },
  });

  onActivated(() => {
    if (options?.getMode) viewMode.value = options.getMode();
    isPageActive.value = true;
  });
  onDeactivated(() => {
    isPageActive.value = false;
    clearExpectedTimelineCache();
    if (analysisWorker.loading.value) resetVisualization();
  });
  onBeforeUnmount(() => {
    clearExpectedTimelineCache();
    analysisWorker.dispose();
  });

  return {
    account: baseTarget.account,
    viewMode,
    analysisSource: baseTarget.analysisSource,
    isTimelineSource: baseTarget.isTimelineSource,
    timelineScope: baseTarget.timelineScope,
    timelineScopeCounts: baseTarget.timelineScopeCounts,
    timelineSummary: formula.timelineSummary,
    inspectedHitId: formula.inspectedHitId,
    inspectedHitFormulaTree: formula.inspectedHitFormulaTree,
    timelineTimeUnit: baseTarget.timelineTimeUnit,
    timelineFps: baseTarget.timelineFps,
    activeTimeRange: baseTarget.activeTimeRange,
    timelineDurationBoundsMs: baseTarget.timelineDurationBoundsMs,
    hasAnalyzableTarget: baseTarget.hasAnalyzableTarget,
    rollTier,
    analysisCritMode,
    analysisLoading: analysisWorker.loading,
    analysisError: analysisWorker.error,
    analysisResult: analysisWorker.result,
    previewCandidate,
    activePreviewCandidate,
    activeTimelineOptimizeTarget: baseTarget.activeTimelineOptimizeTarget,
    timelineTargetSignature: baseTarget.timelineTargetSignature,
    timelineArtifactMain,
    actionFeedback,
    savedPickerOpen: baseTarget.savedPickerOpen,
    loadedSaved: baseTarget.loadedSaved,
    loadingSaved: baseTarget.loadingSaved,
    loadError: baseTarget.loadError,
    liveSnapshot: baseTarget.liveSnapshot,
    isViewingSaved: baseTarget.isViewingSaved,
    activeDocument: baseTarget.activeDocument,
    activeSelectedLabel: baseTarget.activeSelectedLabel,
    activeRoleName: baseTarget.activeRoleName,
    activeTeamName: baseTarget.activeTeamName,
    standaloneElementLabel: baseTarget.standaloneElementLabel,
    activeWorking: formula.activeWorking,
    activeCriticalDisplayValue: formula.activeCriticalDisplayValue,
    activeExpectedDisplayValue: formula.activeExpectedDisplayValue,
    activeDamageVisual: formula.activeDamageVisual,
    baselineExpectedDamage: baseTarget.baselineExpectedDamage,
    artifacts: formula.artifacts,
    formulaTree: formula.formulaTree,
    baseActor: baseTarget.baseActor,
    equippedByOthersIds,
    favoriteLevelsMap,
    favoriteIds,
    setAnalysisSource: baseTarget.setAnalysisSource,
    setTimelineScope: baseTarget.setTimelineScope,
    updateTimelineRange: baseTarget.updateTimelineRange,
    selectInspectedHit: formula.selectInspectedHit,
    compareCandidate: candidateActions.compareCandidate,
    exitPreviewComparison: candidateActions.exitPreviewComparison,
    applyCandidate: candidateActions.applyCandidate,
    saveCandidateCombination: candidateActions.saveCandidateCombination,
    saveCandidateLoadout: candidateActions.saveCandidateLoadout,
    syncWithCalculator: baseTarget.syncWithCalculator,
    openSavedDamage: baseTarget.openSavedDamage,
    onSavedDeleted: baseTarget.onSavedDeleted,
  };
}
