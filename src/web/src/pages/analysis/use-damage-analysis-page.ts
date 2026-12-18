import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import { evaluateTimeline, type RollTierMode } from '@leyline/engine';
import { findBuildHit, type DamageCalculatorDocument, type EvaluationResult, type Project, type StatKey } from '@leyline/schema';
import { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../../composables/use-damage-analysis';
import type { AccountCharacter } from '../../domain/account/account';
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
  applyTimelineCandidateBuildsToDraft,
  buildCandidateBuild,
  buildTimelineCandidateBuilds,
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  computeTimelineDurationBoundsMs,
  createCandidateComparisonDocument,
  createTimelinePreviewProject,
  deriveSavedDamageContext,
  nextUniqueLoadoutName,
  resolveActiveAccountCharacter,
  resolveCalculatorVisual,
  resolveTimelineScopeRecordIds,
} from './damage-analysis-helpers';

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

  const viewMode = ref<AnalysisViewMode>(options?.initialMode ?? 'visualization');
  const analysisSource = ref<AnalysisSourceKind>('calculator');
  const timelineScope = ref<TimelineAnalysisScope>('all');
  const pinnedTimelineRecordIds = ref<string[]>([]);
  const pendingAxisSelection = ref<string[] | null>(null);
  const pendingAxisTimeRange = ref<TimelineTimeRange | null>(null);
  const pendingScopeAutoFallback = ref(false);
  const rollTier = ref<RollTierMode>('average');
  const analysisCritMode = ref<'expected' | 'critical'>('expected');

  const previewCandidate = shallowRef<PreviewCandidateState>();
  const previewTimelineProject = shallowRef<{
    candidate: OptimizationCandidateView;
    project: Project;
    evalResult: EvaluationResult;
  }>();
  const actionFeedback = ref<ActionFeedback>();

  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<{ id: string; document: DamageCalculatorDocument }>();
  const loadingSaved = ref(false);
  const loadError = ref('');

  let loadRequest = 0;
  let previewRequest = 0;
  let lastAnalyzedKey = '';

  onDeactivated(() => {
    savedPickerOpen.value = false;
  });

  onBeforeUnmount(() => {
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
      pinnedTimelineRecordIds.value,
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

  const inspectedHitFormulaTree = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length <= 1 || !inspectedHitId.value) return null;
    const project = effectiveTimelineProject.value;
    if (!project) return null;
    const record = project.timeline.find(entry => entry.id === inspectedHitId.value);
    if (!record) return null;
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
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    actionFeedback.value = undefined;
    lastAnalyzedKey = '';
    invalidateVisualization();
    if (next === 'timeline') {
      loadedSaved.value = undefined;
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
    previewTimelineProject.value = undefined;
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
    previewTimelineProject.value = undefined;
    axisEditorStore.value?.setTimeRange(range);
  }

  function applyPendingTimelineAnalysis() {
    const intent = calculatorSession.consumePendingTimelineAnalysis(ownerAccountId);
    if (!intent) return;
    options?.onRequestAxis?.();
    loadedSaved.value = undefined;
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    actionFeedback.value = undefined;
    lastAnalyzedKey = '';
    invalidateVisualization();
    pendingScopeAutoFallback.value = false;
    analysisSource.value = 'timeline';
    timelineScope.value = intent.scope;
    if (intent.scope === 'selection' && intent.recordIds?.length) {
      pinnedTimelineRecordIds.value = [...intent.recordIds];
      if (axisEditorStore.value) {
        axisEditorStore.value.setSelection([...intent.recordIds]);
        pendingAxisSelection.value = null;
      } else {
        pendingAxisSelection.value = [...intent.recordIds];
      }
    } else {
      pinnedTimelineRecordIds.value = [];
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
  onActivated(applyPendingTimelineAnalysis);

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
      if (timelineSingleDiagnosis.value) return timelineSingleDiagnosis.value.expectedDamage;
      if (analysisResult.value?.totalExpectedDamage != null) return analysisResult.value.totalExpectedDamage;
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

  const activePreviewCandidate = computed(() =>
    isTimelineSource.value ? previewTimelineProject.value?.candidate : previewCandidate.value?.candidate,
  );

  const hasAnalyzableTarget = computed(() =>
    isTimelineSource.value
      ? Boolean(axisProject.value && timelineRecordIds.value.length > 0)
      : Boolean(activeDocument.value && activeSelectedLabel.value),
  );

  watch(
    [
      viewMode,
      isTimelineSource,
      effectiveDisplayDocument,
      activeSelectedLabel,
      activeTimelineTarget,
      () => axisStore.value?.currentSignature,
      rollTier,
      analysisCritMode,
    ],
    ([mode, timelineMode, doc, label, timelineTarget, axisSig, tier, critMode]) => {
      if (account.account.id !== ownerAccountId) return;
      if (timelineMode) {
        if (!timelineTarget) {
          lastAnalyzedKey = '';
          invalidateVisualization();
          return;
        }
        if (mode !== 'visualization') return;
        const key = JSON.stringify({
          source: 'timeline',
          axisSig: axisSig ?? '',
          previewKey: previewTimelineProject.value?.candidate.key ?? '',
          recordIds: timelineTarget.recordIds,
          tier,
        });
        if (key === lastAnalyzedKey && (analysisResult.value || analysisLoading.value)) return;
        lastAnalyzedKey = key;
        runVisualization(timelineTarget, { tier, critMode: 'expected' });
        return;
      }
      if (!doc?.recordId || !label) {
        lastAnalyzedKey = '';
        invalidateVisualization();
        return;
      }
      if (mode !== 'visualization') return;
      const key = JSON.stringify({ doc, tier, critMode });
      if (key === lastAnalyzedKey && (analysisResult.value || analysisLoading.value)) return;
      lastAnalyzedKey = key;
      runVisualization(doc, { tier, critMode });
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

  async function compareCandidate(candidate: OptimizationCandidateView) {
    if (isTimelineSource.value) {
      const project = axisProject.value;
      if (!project) return;
      const token = ++previewRequest;
      actionFeedback.value = undefined;
      try {
        const nextBuilds = await buildTimelineCandidateBuilds(project, candidate, account.account.artifacts, account.account.id);
        if (token !== previewRequest || !nextBuilds.size) return;
        const nextProject = createTimelinePreviewProject(project, nextBuilds);
        const evalResult = evaluateTimeline(nextProject);
        previewTimelineProject.value = { candidate, project: nextProject, evalResult };
        lastAnalyzedKey = '';
        viewMode.value = 'visualization';
        options?.onShowVisualization?.();
      } catch (cause) {
        if (token === previewRequest) {
          actionFeedback.value = { kind: 'error', text: cause instanceof Error ? cause.message : '无法加载候选对比。' };
        }
      }
      return;
    }
    const doc = activeDocument.value;
    const targetBuild = baseActor.value?.build;
    if (!doc || !targetBuild) return;
    const token = ++previewRequest;
    actionFeedback.value = undefined;
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      if (token !== previewRequest) return;
      const candidateDoc = createCandidateComparisonDocument(doc, nextBuild);
      previewCandidate.value = { candidate, document: candidateDoc };
      lastAnalyzedKey = '';
      viewMode.value = 'visualization';
      options?.onShowVisualization?.();
      if (candidateDoc.recordId) {
        await evaluate(candidateDoc, {
          onMissingPresets: () => undefined,
          onError: message => {
            if (token === previewRequest) actionFeedback.value = { kind: 'error', text: message };
          },
          onException: cause => {
            if (token === previewRequest) {
              actionFeedback.value = {
                kind: 'error',
                text: cause instanceof Error ? cause.message : '候选方案评估失败。',
              };
            }
          },
        });
      }
    } catch (cause) {
      if (token === previewRequest) {
        actionFeedback.value = {
          kind: 'error',
          text: cause instanceof Error ? cause.message : '无法加载候选对比。',
        };
      }
    }
  }

  async function exitPreviewComparison() {
    previewRequest++;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    lastAnalyzedKey = '';
    const savedDoc = loadedSaved.value?.document;
    if (savedDoc?.recordId) {
      await evaluate(savedDoc, {
        onMissingPresets: () => undefined,
        onError: message => { loadError.value = message; },
        onException: cause => { loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。'; },
      });
    } else {
      invalidate();
    }
  }

  function syncWithCalculator() {
    loadRequest++;
    previewRequest++;
    analysisSource.value = 'calculator';
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    previewCandidate.value = undefined;
    previewTimelineProject.value = undefined;
    actionFeedback.value = undefined;
    loadError.value = '';
    lastAnalyzedKey = '';
    invalidate();
    invalidateVisualization();
  }

  async function applyCandidate(candidate: OptimizationCandidateView) {
    if (isTimelineSource.value) {
      const store = axisStore.value;
      const project = axisProject.value;
      if (!store || !project) return;
      try {
        const nextBuilds = await buildTimelineCandidateBuilds(project, candidate, account.account.artifacts, account.account.id);
        if (axisProject.value?.id !== project.id) return;
        if (!nextBuilds.size) {
          actionFeedback.value = { kind: 'error', text: '未找到可写回时间轴的角色配装。' };
          return;
        }
        store.command(draft => applyTimelineCandidateBuildsToDraft(draft, nextBuilds), { skipSpawn: true });
        previewRequest++;
        previewTimelineProject.value = undefined;
        lastAnalyzedKey = '';
        actionFeedback.value = {
          kind: 'success',
          text: nextBuilds.size > 1
            ? `已将第 ${candidate.rank} 名整队方案（${nextBuilds.size} 名队员）应用到时间轴（支持撤销）`
            : `已将第 ${candidate.rank} 名方案应用到时间轴（支持撤销）`,
        };
      } catch (cause) {
        actionFeedback.value = { kind: 'error', text: cause instanceof Error ? cause.message : '应用到时间轴失败。' };
      }
      return;
    }
    const snapshot = liveSnapshot.value;
    const targetBuild = baseActor.value?.build;
    if (!targetBuild) return;
    if (!snapshot?.applyBuild) {
      actionFeedback.value = { kind: 'error', text: '请先前往伤害计算页初始化配装后再应用方案。' };
      return;
    }
    const liveActorCharId = snapshot.document.project.candidate.actors.find(a => a.id === snapshot.document.actorId)?.build?.character.id;
    if (isViewingSaved.value && liveActorCharId !== targetBuild.character.id) {
      actionFeedback.value = { kind: 'error', text: '当前查看的已存快照与计算器角色不一致，请先同步计算器后再应用。' };
      return;
    }
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      snapshot.applyBuild(nextBuild);
      if (isViewingSaved.value) {
        syncWithCalculator();
      } else {
        previewRequest++;
        previewCandidate.value = undefined;
        lastAnalyzedKey = '';
        invalidate();
      }
      actionFeedback.value = { kind: 'success', text: `已将第 ${candidate.rank} 名方案应用到伤害计算器` };
    } catch (cause) {
      actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '应用到伤害计算器失败。',
      };
    }
  }

  function saveCandidateCombination(candidate: OptimizationCandidateView) {
    try {
      const items = candidate.pieces.filter(item => Boolean(item.real));
      const configured = isTimelineSource.value ? undefined : liveSnapshot.value?.effectiveStats;
      const stats: StatKey[] = configured?.length
        ? [...configured]
        : ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'];
      const refName = candidate.actors?.[0]?.actorName
        || activeRoleName.value
        || baseActor.value?.build?.character.identity.name
        || '';
      const saved = artifactCombinations.save(account.account, items, stats, refName);
      actionFeedback.value = {
        kind: 'success',
        text: saved.duplicate ? '账号组合库中已存在相同的 5 件圣遗物组合' : `已保存第 ${candidate.rank} 名圣遗物组合到账号`,
      };
    } catch (cause) {
      actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '保存圣遗物组合失败。',
      };
    }
  }

  function saveCandidateLoadout(candidate: OptimizationCandidateView) {
    const timelineActorEntry = isTimelineSource.value && candidate.actors?.[0]
      ? axisProject.value?.candidate.actors.find(entry => entry.id === candidate.actors![0].actorId)
      : undefined;
    const matched = isTimelineSource.value
      ? resolveActiveAccountCharacter(
          account.account.characters,
          undefined,
          timelineActorEntry?.build?.character.id,
          candidate.actors?.[0]?.actorName,
        )
      : activeAccountCharacter.value;
    if (!matched) {
      actionFeedback.value = { kind: 'error', text: '当前账号角色列表中尚未添加该角色，请先在账号页收录角色后再保存角色配置。' };
      return;
    }
    try {
      const equipment: AccountCharacter['equipment'] = { ...matched.equipment };
      for (const piece of candidate.pieces) {
        equipment[piece.slot] = piece.id;
      }
      const updatedCharacter: AccountCharacter = { ...matched, equipment };
      const roleLabel = candidate.actors?.[0]?.actorName || activeRoleName.value || matched.name;
      const existingNames = new Set(
        characterLoadouts.loadouts
          .filter(entry => entry.accountId === account.account.id && entry.characterId === matched.id)
          .map(entry => entry.name),
      );
      const finalName = nextUniqueLoadoutName(`${roleLabel} 优化第${candidate.rank}名`, existingNames);
      characterLoadouts.save(finalName, account.account, updatedCharacter);
      actionFeedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
    } catch (cause) {
      actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '保存角色配置失败。',
      };
    }
  }

  watch(
    () => axisStore.value?.currentSignature,
    () => {
      if (previewTimelineProject.value) {
        previewTimelineProject.value = undefined;
        lastAnalyzedKey = '';
      }
    },
  );

  watch(
    [() => activeDocument.value?.actorId, () => activeDocument.value?.recordId],
    ([actorId, recordId], [prevActorId, prevRecordId]) => {
      if (actorId === prevActorId && recordId === prevRecordId) return;
      previewRequest++;
      previewCandidate.value = undefined;
      actionFeedback.value = undefined;
      lastAnalyzedKey = '';
    },
  );

  watch(() => account.account.id, () => {
    savedPickerOpen.value = false;
    syncWithCalculator();
  });

  async function openSavedDamage(id: string) {
    savedPickerOpen.value = false;
    analysisSource.value = 'calculator';
    previewRequest++;
    previewCandidate.value = undefined;
    actionFeedback.value = undefined;
    lastAnalyzedKey = '';
    invalidateVisualization();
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
