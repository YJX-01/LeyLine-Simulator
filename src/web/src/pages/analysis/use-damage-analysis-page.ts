import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import { evaluateTimeline, type RollTierMode } from '@leyline/engine';
import { findBuildHit, type DamageCalculatorDocument, type EvaluationResult, type Project } from '@leyline/schema';
import { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../../composables/use-damage-analysis';
import { teamArtifactEntries } from '../../domain/account/team-members';
import type {
  AnalysisSourceKind,
  OptimizationCandidateView,
  VisualizationTargetInput,
} from '../../domain/analysis/types';
import { calculatorBuffChoices } from '../../domain/calculator/buffs';
import {
  calculatorIntervals,
  emptyDamageRequest,
  resolveDamagePresentation,
} from '../../domain/calculator';
import { buildDamageFormulaTree } from '../../domain/calculator/factors';
import { realElementLabel, recordLabel } from '../../domain/shared/workbench-labels';
import {
  buildTimelineDamageDiagnosis,
  buildTimelineRecordFormulaTree,
  stripSeparatorDot,
  summarizeTimelineDamageSelection,
} from '../../domain/timeline';
import { loadSavedDamage } from '../../platform/saved-damage';
import { useAccountStore } from '../../stores/account';
import { useArtifactCombinationsStore } from '../../stores/artifact-combinations';
import { useArtifactFavoritesStore } from '../../stores/artifact-favorites';
import type { TimelineTimeRange, useAxisEditorStore } from '../../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import { useCalculatorSessionStore, type TimelineAnalysisScope } from '../../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import {
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  computeTimelineDurationBoundsMs,
  deriveSavedDamageContext,
  forceExpectedCritProject,
  recordNeedsExpectedReeval,
  resolveActiveAccountCharacter,
  resolveCalculatorVisual,
  resolveTimelineScopeRecordIds,
} from './damage-analysis-helpers';
import {
  useAnalysisCandidateActions,
  type PreviewTimelineProjectState,
} from './use-analysis-candidate-actions';

export type AnalysisViewMode = 'visualization' | 'optimizer';

export interface PreviewCandidateState {
  candidate: OptimizationCandidateView;
  document: DamageCalculatorDocument;
}

export interface ActionFeedback {
  kind: 'success' | 'error';
  text: string;
}

export interface UseDamageAnalysisPageOptions {
  initialMode?: AnalysisViewMode;
  getMode?: () => AnalysisViewMode;
  getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
  getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
  onShowVisualization?: () => void;
  onRequestAxis?: () => void;
}

/** Coordinate live calculator bridge, saved snapshot loading, visualization worker, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
  const artifactCombinations = useArtifactCombinationsStore();
  const artifactFavorites = useArtifactFavoritesStore();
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
  const analysisSource = ref<AnalysisSourceKind>('calculator');
  const timelineScope = ref<TimelineAnalysisScope>('all');
  const pendingAxisSelection = ref<string[] | null>(null);
  const pendingAxisTimeRange = ref<TimelineTimeRange | null>(null);
  const pendingScopeAutoFallback = ref(false);
  const rollTier = ref<RollTierMode>('average');
  const analysisCritMode = ref<'expected' | 'critical'>('expected');

  const previewCandidate = shallowRef<PreviewCandidateState>();
  const previewTimelineProject = shallowRef<PreviewTimelineProjectState>();
  const actionFeedback = ref<ActionFeedback>();
  const analyzedTimelineKey = ref('');

  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<{ id: string; document: DamageCalculatorDocument }>();
  const loadingSaved = ref(false);
  const loadError = ref('');

  let loadRequest = 0;
  let previewRequest = 0;
  let lastAnalyzedKey = '';
  let cachedExpectedTimeline: {
    project: Project;
    signature: string;
    recordIdsKey: string;
    expectedProject: Project;
    expectedResult: EvaluationResult;
  } | null = null;

  function clearExpectedTimelineCache() {
    cachedExpectedTimeline = null;
  }

  function clearPreview() {
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    clearExpectedTimelineCache();
  }

  function resetVisualization() {
    lastAnalyzedKey = '';
    analyzedTimelineKey.value = '';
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

  onDeactivated(() => {
    isPageActive.value = false;
    savedPickerOpen.value = false;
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

  const liveSnapshot = computed(() => calculatorSession.snapshotFor(ownerAccountId));

  const axisStore = computed(() => options?.getAxisStore?.());
  const axisEditorStore = computed(() => options?.getAxisEditorStore?.());
  const isTimelineSource = computed(() => analysisSource.value === 'timeline');
  const axisProject = computed<Project | undefined>(() => axisStore.value?.project);
  const axisResult = computed(() => axisStore.value?.projectionResult);

  const timelineScopeRecordIds = computed<Record<TimelineAnalysisScope, string[]>>(() =>
    resolveTimelineScopeRecordIds(
      axisProject.value,
      axisEditorStore.value?.selectedIds ?? [],
      pendingAxisSelection.value ?? [],
      axisEditorStore.value?.timeRange ?? null,
    ),
  );

  const timelineScopeCounts = computed<Record<TimelineAnalysisScope, number>>(() => ({
    selection: timelineScopeRecordIds.value.selection.length,
    'time-range': timelineScopeRecordIds.value['time-range'].length,
    objective: timelineScopeRecordIds.value.objective.length,
    all: timelineScopeRecordIds.value.all.length,
  }));

  const timelineRecordIds = computed(() => timelineScopeRecordIds.value[timelineScope.value]);
  const activeTimeRange = computed(() => axisEditorStore.value?.timeRange ?? null);
  const timelineDurationBoundsMs = computed(() => computeTimelineDurationBoundsMs(axisProject.value));

  const effectiveTimelineProject = computed<Project | undefined>(() =>
    previewTimelineProject.value?.project ?? axisProject.value,
  );
  const effectiveTimelineResult = computed(() =>
    previewTimelineProject.value?.evalResult ?? axisResult.value,
  );
  const timelineTargetSignature = computed(() => axisStore.value?.currentSignature ?? '');

  const baseTimelineSummary = computed(() => {
    const project = axisProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, axisResult.value, timelineRecordIds.value, {
      timeRange: timelineScope.value === 'time-range' ? activeTimeRange.value : null,
    });
  });

  const timelineSummary = computed(() => {
    if (!previewTimelineProject.value) return baseTimelineSummary.value;
    const project = effectiveTimelineProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, effectiveTimelineResult.value, timelineRecordIds.value, {
      timeRange: timelineScope.value === 'time-range' ? activeTimeRange.value : null,
    });
  });

  const timelineSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return effectiveTimelineProject.value?.timeline.find(entry => entry.id === id);
  });

  const timelineSingleDiagnosis = computed(() => {
    const project = effectiveTimelineProject.value;
    const record = timelineSingleRecord.value;
    if (!project || !record) return null;
    const point = effectiveTimelineResult.value?.points.find(entry => entry.id === record.id);
    return buildTimelineDamageDiagnosis(project, effectiveTimelineResult.value, record, point);
  });

  const inspectedHitId = ref<string | null>(null);
  watch(timelineRecordIds, ids => {
    if (inspectedHitId.value && !ids.includes(inspectedHitId.value)) {
      inspectedHitId.value = null;
    }
  });

  function resolveExpectedTimelineSnapshot(
    project: Project,
    recordIds: readonly string[],
  ): { expectedProject: Project; expectedResult: EvaluationResult } {
    const signature = previewTimelineProject.value?.project === project
      ? `preview:${previewTimelineProject.value.candidate.key}`
      : timelineTargetSignature.value;
    const recordIdsKey = recordIds.join(',');
    if (
      cachedExpectedTimeline
      && cachedExpectedTimeline.project === project
      && cachedExpectedTimeline.signature === signature
      && cachedExpectedTimeline.recordIdsKey === recordIdsKey
    ) {
      return {
        expectedProject: cachedExpectedTimeline.expectedProject,
        expectedResult: cachedExpectedTimeline.expectedResult,
      };
    }
    const expectedProject = forceExpectedCritProject(project, recordIds);
    const expectedResult = evaluateTimeline(expectedProject);
    cachedExpectedTimeline = {
      project,
      signature,
      recordIdsKey,
      expectedProject,
      expectedResult,
    };
    return { expectedProject, expectedResult };
  }

  const inspectedHitFormulaTree = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length <= 1 || !inspectedHitId.value) return null;
    const project = effectiveTimelineProject.value;
    if (!project) return null;
    const record = project.timeline.find(entry => entry.id === inspectedHitId.value);
    if (!record) return null;
    if (recordNeedsExpectedReeval(project, record)) {
      const { expectedProject, expectedResult } = resolveExpectedTimelineSnapshot(project, timelineRecordIds.value);
      const expectedRecord = expectedProject.timeline.find(entry => entry.id === record.id);
      if (!expectedRecord) return null;
      const expectedPoint = expectedResult.points.find(entry => entry.id === record.id);
      return buildTimelineRecordFormulaTree(expectedProject, expectedRecord, expectedPoint);
    }
    const point = effectiveTimelineResult.value?.points.find(entry => entry.id === record.id);
    return buildTimelineRecordFormulaTree(project, record, point);
  });

  const timelineTimeUnit = computed(() => axisEditorStore.value?.timeUnit ?? 's');
  const timelineFps = computed(() => axisEditorStore.value?.fps ?? 60);

  function selectInspectedHit(recordId: string | null) {
    inspectedHitId.value = inspectedHitId.value === recordId ? null : recordId;
  }

  function resolveAutoFallbackScope() {
    if (timelineScope.value === 'selection' && !timelineScopeCounts.value.selection) {
      if (timelineScopeCounts.value['time-range'] > 0) timelineScope.value = 'time-range';
      else if (timelineScopeCounts.value.objective > 0) timelineScope.value = 'objective';
      else timelineScope.value = 'all';
    }
  }

  function flushPendingAxisHandoff() {
    const editor = axisEditorStore.value;
    if (!editor) return;
    if (pendingAxisSelection.value) {
      editor.setSelection([...pendingAxisSelection.value]);
      pendingAxisSelection.value = null;
    }
    if (pendingAxisTimeRange.value) {
      editor.setTimeRange(pendingAxisTimeRange.value);
      pendingAxisTimeRange.value = null;
    }
    if (pendingScopeAutoFallback.value && axisProject.value) {
      pendingScopeAutoFallback.value = false;
      resolveAutoFallbackScope();
    }
  }

  watch([axisEditorStore, axisProject], flushPendingAxisHandoff, { immediate: true });

  function setAnalysisSource(next: AnalysisSourceKind) {
    if (analysisSource.value === next) return;
    analysisSource.value = next;
    clearPreview();
    actionFeedback.value = undefined;
    resetVisualization();
    if (next === 'timeline') {
      loadRequest++;
      loadingSaved.value = false;
      loadedSaved.value = undefined;
      loadError.value = '';
      invalidate();
      options?.onRequestAxis?.();
      if (axisProject.value) {
        pendingScopeAutoFallback.value = false;
        resolveAutoFallbackScope();
      } else {
        pendingScopeAutoFallback.value = true;
      }
    } else {
      pendingScopeAutoFallback.value = false;
    }
  }

  function setTimelineScope(scope: TimelineAnalysisScope) {
    timelineScope.value = scope;
    clearPreview();
    resetVisualization();
    pendingScopeAutoFallback.value = false;
    if (scope === 'time-range' && axisEditorStore.value && !axisEditorStore.value.timeRange && timelineScopeCounts.value.all > 0) {
      axisEditorStore.value.setTimeRange({
        startMs: 0,
        endMs: Math.max(timelineDurationBoundsMs.value, 5000),
      });
    }
  }

  function updateTimelineRange(range: TimelineTimeRange | null) {
    pendingAxisTimeRange.value = null;
    clearPreview();
    resetVisualization();
    axisEditorStore.value?.setTimeRange(range);
  }

  function applyPendingTimelineAnalysis() {
    const intent = calculatorSession.consumePendingTimelineAnalysis(ownerAccountId);
    if (!intent) return;
    options?.onRequestAxis?.();
    loadRequest++;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    loadError.value = '';
    invalidate();
    clearPreview();
    actionFeedback.value = undefined;
    resetVisualization();
    pendingScopeAutoFallback.value = false;
    analysisSource.value = 'timeline';
    timelineScope.value = intent.scope;
    if (intent.scope === 'selection' && intent.recordIds?.length) {
      if (axisEditorStore.value) {
        axisEditorStore.value.setSelection([...intent.recordIds]);
        pendingAxisSelection.value = null;
      } else {
        pendingAxisSelection.value = [...intent.recordIds];
      }
    } else {
      pendingAxisSelection.value = null;
    }
    if (intent.timeRange) {
      if (axisEditorStore.value) {
        axisEditorStore.value.setTimeRange(intent.timeRange);
        pendingAxisTimeRange.value = null;
      } else {
        pendingAxisTimeRange.value = { ...intent.timeRange };
      }
    } else {
      pendingAxisTimeRange.value = null;
    }
  }

  watch(() => calculatorSession.pendingTimelineAnalysis?.seq, applyPendingTimelineAnalysis, { immediate: true });
  onActivated(() => {
    if (options?.getMode) {
      viewMode.value = options.getMode();
    }
    isPageActive.value = true;
    applyPendingTimelineAnalysis();
  });

  const isViewingSaved = computed(() => !isTimelineSource.value && Boolean(loadedSaved.value));
  const activeDocument = computed(() => (isTimelineSource.value ? undefined : (loadedSaved.value?.document ?? liveSnapshot.value?.document)));
  const effectiveDisplayDocument = computed(() => (isTimelineSource.value ? undefined : (previewCandidate.value?.document ?? activeDocument.value)));

  const activeRecord = computed(() => {
    const doc = effectiveDisplayDocument.value;
    if (!doc?.recordId) return undefined;
    return doc.project.timeline.find(entry => entry.id === doc.recordId);
  });

  const activeActor = computed(() => {
    const doc = effectiveDisplayDocument.value;
    if (!doc) return undefined;
    return doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
  });

  const activeHitOwner = computed(() => {
    const doc = effectiveDisplayDocument.value;
    if (!doc) return undefined;
    const record = activeRecord.value;
    return record ? doc.project.candidate.actors.find(entry => entry.id === record.actor) : activeActor.value;
  });

  const savedDerivedContext = computed(() => {
    const doc = loadedSaved.value?.document;
    return doc ? deriveSavedDamageContext(doc, activeRecord.value, activeHitOwner.value, activeActor.value) : undefined;
  });

  const activeSelectedLabel = computed(() => {
    if (isTimelineSource.value) {
      const project = axisProject.value;
      if (!project || !timelineRecordIds.value.length) return '';
      if (timelineSingleRecord.value) {
        return stripSeparatorDot(recordLabel(project, timelineSingleRecord.value.id));
      }
      const scopeLabels: Record<TimelineAnalysisScope, string> = {
        selection: '当前框选',
        'time-range': '时间区间',
        objective: '轴目标',
        all: '全轴伤害',
      };
      return `${scopeLabels[timelineScope.value]} ${timelineRecordIds.value.length} 段伤害`;
    }
    return loadedSaved.value ? (savedDerivedContext.value?.selectedLabel ?? '') : (liveSnapshot.value?.selectedLabel ?? '');
  });
  const activeRoleName = computed(() => {
    if (isTimelineSource.value) {
      const project = axisProject.value;
      if (!project) return undefined;
      if (timelineSingleRecord.value) {
        const actor = project.candidate.actors.find(entry => entry.id === timelineSingleRecord.value!.actor);
        return actor?.name ?? actor?.build?.character.identity.name ?? project.name;
      }
      return project.name || '未命名轴项目';
    }
    return loadedSaved.value ? savedDerivedContext.value?.roleName : liveSnapshot.value?.roleName;
  });
  const activeTeamName = computed(() => {
    if (isTimelineSource.value) {
      const project = axisProject.value;
      if (!project) return undefined;
      return timelineSingleRecord.value ? (project.name || '时间轴') : undefined;
    }
    return loadedSaved.value ? savedDerivedContext.value?.teamName : liveSnapshot.value?.teamName;
  });
  const activeStandalone = computed(() =>
    isTimelineSource.value
      ? timelineSingleRecord.value?.reactionEvent
      : loadedSaved.value ? savedDerivedContext.value?.standalone : liveSnapshot.value?.standalone,
  );
  const standaloneElementLabel = computed(() =>
    activeStandalone.value?.family === 'swirl' ? realElementLabel(activeStandalone.value.element) : undefined,
  );

  const activeWorking = computed(() => {
    if (isTimelineSource.value) {
      return axisStore.value?.runState === '计算中' || analysisLoading.value;
    }
    return previewCandidate.value || loadedSaved.value
      ? (loadingSaved.value || localWorking.value)
      : (liveSnapshot.value?.working ?? false);
  });

  const activeCriticalPoint = computed(() => {
    const localDoc = previewCandidate.value?.document ?? loadedSaved.value?.document;
    if (localDoc) {
      return localDoc.recordId
        ? localCriticalResult.value?.points.find(entry => entry.id === localDoc.recordId)
        : undefined;
    }
    return liveSnapshot.value?.criticalPoint;
  });

  const activeExpectedPoint = computed(() => {
    const localDoc = previewCandidate.value?.document ?? loadedSaved.value?.document;
    if (localDoc) {
      return localDoc.recordId
        ? localExpectedResult.value?.points.find(entry => entry.id === localDoc.recordId)
        : undefined;
    }
    return liveSnapshot.value?.expectedPoint;
  });

  const activeCriticalDisplayValue = computed(() => {
    if (isTimelineSource.value) {
      return timelineSingleDiagnosis.value?.criticalDamage ?? null;
    }
    return activeCriticalPoint.value?.value ?? null;
  });

  const activeExpectedDisplayValue = computed(() => {
    if (isTimelineSource.value) {
      if (timelineSingleDiagnosis.value?.expectedDamage != null) {
        return timelineSingleDiagnosis.value.expectedDamage;
      }
      if (
        analysisResult.value?.totalExpectedDamage != null
        && analyzedTimelineKey.value
        && analyzedTimelineKey.value === currentTimelineTargetKey.value
      ) {
        return analysisResult.value.totalExpectedDamage;
      }
      return timelineSummary.value && timelineSummary.value.knownCount > 0
        ? timelineSummary.value.totalExpectedDamage
        : null;
    }
    return activeExpectedPoint.value?.value ?? previewCandidate.value?.candidate.expectedDamage ?? null;
  });

  const baselineExpectedDamage = computed(() => {
    if (isTimelineSource.value) {
      return baseTimelineSummary.value && baseTimelineSummary.value.knownCount > 0
        ? baseTimelineSummary.value.totalExpectedDamage
        : null;
    }
    const doc = loadedSaved.value?.document;
    if (doc?.recordId) {
      return localExpectedResult.value?.points.find(entry => entry.id === doc.recordId)?.value ?? null;
    }
    return liveSnapshot.value?.expectedPoint?.value ?? null;
  });

  const entries = computed(() => teamArtifactEntries(activeActor.value?.build, account.account));
  const artifacts = computed(() => {
    if (previewCandidate.value) return [...previewCandidate.value.candidate.pieces];
    return entries.value.flatMap(entry => entry.item ? [entry.item] : []);
  });

  const documentBuffs = computed(() => {
    const doc = effectiveDisplayDocument.value;
    const owner = activeHitOwner.value;
    const record = activeRecord.value;
    if (!doc || !owner) return [];
    const request = record?.damage ?? emptyDamageRequest();
    const timeMs = record?.timeMs ?? 0;
    const intervals = calculatorIntervals(doc.project, owner.id, timeMs, record?.id);
    return calculatorBuffChoices(doc.project, owner.id, request, timeMs, record?.id, intervals);
  });

  const activeBuffs = computed(() =>
    previewCandidate.value || loadedSaved.value
      ? documentBuffs.value
      : (liveSnapshot.value?.buffs ?? []),
  );

  const activeDamageRequest = computed(() => activeRecord.value?.damage ?? emptyDamageRequest());
  const activeSelectedBinding = computed(() =>
    !activeStandalone.value ? findBuildHit(activeHitOwner.value?.build, activeDamageRequest.value.hit) : undefined,
  );
  const activeGuaranteedCrit = computed(() =>
    !activeStandalone.value && activeSelectedBinding.value?.hit.critical === 'always',
  );
  const activeDamageVisual = computed(() => {
    if (isTimelineSource.value) {
      if (!timelineSingleRecord.value || !timelineSingleDiagnosis.value) return undefined;
      const point = effectiveTimelineResult.value?.points.find(entry => entry.id === timelineSingleRecord.value!.id);
      return resolveDamagePresentation({
        element: timelineSingleDiagnosis.value.hitElement,
        reaction: timelineSingleRecord.value.damage?.reaction,
        real: point?.real,
        standalone: timelineSingleDiagnosis.value.standalone,
      });
    }
    return resolveCalculatorVisual(
      effectiveDisplayDocument.value,
      activeRecord.value,
      activeHitOwner.value,
      activeDamageRequest.value,
      activeSelectedBinding.value,
      activeStandalone.value,
      activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real,
    );
  });

  const formulaTree = computed(() => {
    if (isTimelineSource.value) {
      const project = effectiveTimelineProject.value;
      const record = timelineSingleRecord.value;
      if (!project || !record) return null;
      if (recordNeedsExpectedReeval(project, record)) {
        const { expectedProject, expectedResult } = resolveExpectedTimelineSnapshot(project, [record.id]);
        const expectedRecord = expectedProject.timeline.find(entry => entry.id === record.id);
        if (!expectedRecord) return null;
        const expectedPoint = expectedResult.points.find(entry => entry.id === record.id);
        return buildTimelineRecordFormulaTree(expectedProject, expectedRecord, expectedPoint);
      }
      return timelineSingleDiagnosis.value?.formulaTree ?? null;
    }
    const real = activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real;
    const doc = effectiveDisplayDocument.value;
    if (!real || !doc) return null;
    return buildDamageFormulaTree({
      real,
      expected: activeExpectedPoint.value?.real,
      damage: activeDamageRequest.value,
      buffs: [...activeBuffs.value],
      guaranteedCrit: activeGuaranteedCrit.value,
      build: activeHitOwner.value?.build,
      actors: doc.project.candidate.actors,
    });
  });

  const activeTimelineOptimizeTarget = computed<VisualizationTargetInput | undefined>(() => {
    if (!isTimelineSource.value) return undefined;
    const project = axisProject.value;
    const ids = timelineRecordIds.value;
    if (!project || !ids.length) return undefined;
    return { source: 'timeline', project, recordIds: ids };
  });

  const activeTimelineTarget = computed<VisualizationTargetInput | undefined>(() => {
    const base = activeTimelineOptimizeTarget.value;
    if (!base) return undefined;
    const preview = previewTimelineProject.value;
    return preview
      ? { source: 'timeline', project: preview.project, baseline: base.project, recordIds: base.recordIds }
      : base;
  });

  const currentTimelineTargetKey = computed(() => {
    const target = activeTimelineTarget.value;
    if (!isTimelineSource.value || !target) return '';
    return JSON.stringify({
      projectId: target.project.id,
      axisSig: timelineTargetSignature.value,
      previewKey: previewTimelineProject.value?.candidate.key ?? '',
      scope: timelineScope.value,
      startMs: timelineScope.value === 'time-range' ? (activeTimeRange.value?.startMs ?? null) : null,
      endMs: timelineScope.value === 'time-range' ? (activeTimeRange.value?.endMs ?? null) : null,
      recordIds: target.recordIds,
    });
  });

  const activePreviewCandidate = computed(() =>
    isTimelineSource.value ? previewTimelineProject.value?.candidate : previewCandidate.value?.candidate,
  );

  const hasAnalyzableTarget = computed(() =>
    isTimelineSource.value
      ? Boolean(axisProject.value && timelineRecordIds.value.length > 0)
      : Boolean(activeDocument.value && activeSelectedLabel.value),
  );

  watch(currentTimelineTargetKey, (next, prev) => {
    if (next === prev) return;
    const mode = options?.getMode?.() ?? viewMode.value;
    if (!isPageActive.value || mode !== 'visualization') {
      resetVisualization();
    }
  });

  watch(
    [
      isPageActive,
      () => options?.getMode?.() ?? viewMode.value,
      isTimelineSource,
      effectiveDisplayDocument,
      activeSelectedLabel,
      activeTimelineTarget,
      () => axisStore.value?.currentSignature,
      rollTier,
      analysisCritMode,
    ],
    ([active, mode, timelineMode, doc, label, timelineTarget, _axisSig, tier, critMode]) => {
      if (account.account.id !== ownerAccountId) return;
      if (timelineMode) {
        if (!timelineTarget) {
          resetVisualization();
          return;
        }
        if (!active || mode !== 'visualization') {
          if (analysisLoading.value) {
            resetVisualization();
          }
          return;
        }
        const targetKey = currentTimelineTargetKey.value;
        const key = JSON.stringify({ targetKey, tier });
        if (key === lastAnalyzedKey && (analysisResult.value || analysisLoading.value)) return;
        lastAnalyzedKey = key;
        analyzedTimelineKey.value = '';
        void runVisualization(timelineTarget, { tier, critMode: 'expected' }).then(res => {
          if (res && lastAnalyzedKey === key && currentTimelineTargetKey.value === targetKey) {
            analyzedTimelineKey.value = targetKey;
          }
        });
        return;
      }
      if (!doc?.recordId || !label) {
        resetVisualization();
        return;
      }
      if (!active || mode !== 'visualization') {
        if (analysisLoading.value) {
          resetVisualization();
        }
        return;
      }
      const key = JSON.stringify({ doc, tier, critMode });
      if (key === lastAnalyzedKey && (analysisResult.value || analysisLoading.value)) return;
      lastAnalyzedKey = key;
      analyzedTimelineKey.value = '';
      void runVisualization(doc, { tier, critMode });
    },
    { immediate: true },
  );

  const baseActor = computed(() => {
    const doc = activeDocument.value;
    if (!doc) return undefined;
    return doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
  });

  const activeAccountCharacter = computed(() =>
    resolveActiveAccountCharacter(
      account.account.characters,
      !loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
      baseActor.value?.build?.character.id,
      activeRoleName.value,
    ),
  );

  const equippedByOthersIds = computed(() =>
    isTimelineSource.value
      ? collectEquippedOutsideTeamIds(account.account.characters, axisProject.value)
      : collectEquippedByOthersIds(
          account.account.characters,
          activeAccountCharacter.value?.id,
          baseActor.value?.build?.character.id,
        ),
  );

  const timelineArtifactMain = computed(() =>
    axisProject.value?.candidate.actors.find(entry => entry.build)?.build?.artifactMain,
  );

  const favoriteLevelsMap = computed<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    const accountId = account.account.id;
    for (const item of account.account.artifacts) {
      const level = artifactFavorites.level(accountId, item.id);
      if (level > 0) map[item.id] = level;
    }
    return map;
  });

  const favoriteIds = computed(() => Object.keys(favoriteLevelsMap.value));

  function syncWithCalculator() {
    loadRequest++;
    clearPreview();
    analysisSource.value = 'calculator';
    pendingAxisSelection.value = null;
    pendingAxisTimeRange.value = null;
    pendingScopeAutoFallback.value = false;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    actionFeedback.value = undefined;
    loadError.value = '';
    invalidate();
    resetVisualization();
  }

  const {
    compareCandidate,
    exitPreviewComparison,
    applyCandidate,
    saveCandidateCombination,
    saveCandidateLoadout,
  } = useAnalysisCandidateActions({
    account,
    artifactCombinations,
    characterLoadouts,
    isTimelineSource,
    isViewingSaved,
    axisStore,
    axisProject,
    activeDocument,
    liveSnapshot,
    loadedSaved,
    baseActor,
    activeAccountCharacter,
    activeRoleName,
    viewMode,
    previewCandidate,
    previewTimelineProject,
    actionFeedback,
    loadError,
    nextPreviewToken: () => ++previewRequest,
    isCurrentPreviewToken: token => token === previewRequest,
    clearPreview,
    clearVisualizationMatch: () => {
      lastAnalyzedKey = '';
      analyzedTimelineKey.value = '';
    },
    resetVisualization,
    invalidateCalculator: invalidate,
    evaluateCalculator: evaluate,
    syncWithCalculator,
    onShowVisualization: options?.onShowVisualization,
  });

  watch(
    () => axisProject.value?.id,
    (nextId, prevId) => {
      if (prevId && nextId !== prevId) {
        pendingAxisSelection.value = null;
        pendingAxisTimeRange.value = null;
      }
    },
  );

  watch(
    () => axisStore.value?.currentSignature,
    () => {
      clearPreview();
      const mode = options?.getMode?.() ?? viewMode.value;
      if (!isPageActive.value || mode !== 'visualization') {
        resetVisualization();
      } else {
        lastAnalyzedKey = '';
        analyzedTimelineKey.value = '';
      }
    },
  );

  watch(
    () => timelineRecordIds.value.join(','),
    (next, prev) => {
      if (next !== prev) {
        clearPreview();
      }
    },
  );

  watch(
    [() => activeDocument.value?.actorId, () => activeDocument.value?.recordId],
    ([actorId, recordId], [prevActorId, prevRecordId]) => {
      if (actorId === prevActorId && recordId === prevRecordId) return;
      clearPreview();
      actionFeedback.value = undefined;
      resetVisualization();
    },
  );

  watch(() => account.account.id, () => {
    savedPickerOpen.value = false;
    syncWithCalculator();
  });

  async function openSavedDamage(id: string) {
    savedPickerOpen.value = false;
    analysisSource.value = 'calculator';
    clearPreview();
    actionFeedback.value = undefined;
    resetVisualization();
    const token = ++loadRequest;
    loadingSaved.value = true;
    loadError.value = '';
    try {
      const doc = await loadSavedDamage(id);
      if (token !== loadRequest) return;
      invalidate();
      loadedSaved.value = { id, document: doc };
      if (doc.recordId) {
        await evaluate(doc, {
          onMissingPresets: () => undefined,
          onError: message => {
            if (token === loadRequest) loadError.value = message;
          },
          onException: cause => {
            if (token === loadRequest) loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。';
          },
        });
      }
    } catch (cause) {
      if (token === loadRequest) {
        loadError.value = cause instanceof Error ? cause.message : '无法读取已保存的伤害。';
      }
    } finally {
      if (token === loadRequest) loadingSaved.value = false;
    }
  }

  function onSavedDeleted(id: string) {
    if (loadedSaved.value?.id === id) syncWithCalculator();
  }

  return {
    account,
    viewMode,
    analysisSource,
    isTimelineSource,
    timelineScope,
    timelineScopeCounts,
    timelineRecordIds,
    timelineSummary,
    effectiveTimelineProject,
    effectiveTimelineResult,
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
    activeCriticalPoint,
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
  };
}
