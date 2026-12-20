import { computed, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import type { Project } from '@leyline/schema';
import type { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import type { AnalysisSourceKind, VisualizationTargetInput } from '../../domain/analysis/types';
import { realElementLabel, recordLabel } from '../../domain/shared/workbench-labels';
import { stripSeparatorDot } from '../../domain/timeline';
import { loadSavedDamage } from '../../platform/saved-damage';
import type { useAccountStore } from '../../stores/account';
import type { useArtifactCombinationsStore } from '../../stores/artifact-combinations';
import type { TimelineTimeRange, useAxisEditorStore } from '../../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import type { TimelineAnalysisScope, useCalculatorSessionStore } from '../../stores/calculator-session';
import {
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  computeTimelineDurationBoundsMs,
  deriveSavedDamageContext,
  resolveActiveAccountCharacter,
  resolveTimelineScopeRecordIds,
} from './damage-analysis-helpers';
import type {
  ActionFeedback,
  LoadedSavedDamageState,
  PreviewCandidateState,
  PreviewTimelineProjectState,
} from './damage-analysis-types';

export interface UseAnalysisTargetSourceOptions {
  account: ReturnType<typeof useAccountStore>;
  ownerAccountId: string;
  artifactCombinations: ReturnType<typeof useArtifactCombinationsStore>;
  calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
  getAxisStore?: () => ReturnType<typeof useAxisWorkspaceStore> | undefined;
  getAxisEditorStore?: () => ReturnType<typeof useAxisEditorStore> | undefined;
  onRequestAxis?: () => void;
  previewCandidate: ShallowRef<PreviewCandidateState | undefined>;
  previewTimelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
  actionFeedback: Ref<ActionFeedback | undefined>;
  clearPreview: () => void;
  resetVisualization: () => void;
  invalidateCalculator: () => void;
  evaluateCalculator: ReturnType<typeof useCalculatorEvaluation>['evaluate'];
}

/**
 * Manage analysis source switching (live calculator, saved snapshot, or timeline scope),
 * pending axis selection/range handoff, saved document loading, and derived target metadata.
 */
export function useAnalysisTargetSource(options: UseAnalysisTargetSourceOptions) {
  const {
    account,
    ownerAccountId,
    artifactCombinations,
    calculatorSession,
    previewCandidate,
    previewTimelineProject,
    actionFeedback,
    clearPreview,
    resetVisualization,
    invalidateCalculator,
    evaluateCalculator,
  } = options;

  const analysisSource = ref<AnalysisSourceKind>('calculator');
  const timelineScope = ref<TimelineAnalysisScope>('all');
  const pendingAxisSelection = ref<string[] | null>(null);
  const pendingAxisTimeRange = ref<TimelineTimeRange | null>(null);
  const pendingScopeAutoFallback = ref(false);

  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<LoadedSavedDamageState>();
  const loadingSaved = ref(false);
  const loadError = ref('');

  let loadRequest = 0;

  const liveSnapshot = computed(() => calculatorSession.snapshotFor(ownerAccountId));

  const axisStore = computed(() => options.getAxisStore?.());
  const axisEditorStore = computed(() => options.getAxisEditorStore?.());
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
  const timelineTimeUnit = computed(() => axisEditorStore.value?.timeUnit ?? 's');
  const timelineFps = computed(() => axisEditorStore.value?.fps ?? 60);

  const timelineSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return effectiveTimelineProject.value?.timeline.find(entry => entry.id === id);
  });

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
      invalidateCalculator();
      options.onRequestAxis?.();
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
    options.onRequestAxis?.();
    loadRequest++;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    loadError.value = '';
    invalidateCalculator();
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
      const level = artifactCombinations.artifactFavoriteLevel(accountId, item.id);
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
    invalidateCalculator();
    resetVisualization();
  }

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
      invalidateCalculator();
      loadedSaved.value = { id, document: doc };
      if (doc.recordId) {
        await evaluateCalculator(doc, {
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
    analysisSource,
    timelineScope,
    savedPickerOpen,
    loadedSaved,
    loadingSaved,
    loadError,
    liveSnapshot,
    axisStore,
    axisEditorStore,
    isTimelineSource,
    axisProject,
    axisResult,
    timelineScopeCounts,
    timelineRecordIds,
    activeTimeRange,
    timelineDurationBoundsMs,
    effectiveTimelineProject,
    effectiveTimelineResult,
    timelineTargetSignature,
    timelineTimeUnit,
    timelineFps,
    timelineSingleRecord,
    isViewingSaved,
    activeDocument,
    effectiveDisplayDocument,
    activeRecord,
    activeActor,
    activeHitOwner,
    activeSelectedLabel,
    activeRoleName,
    activeTeamName,
    activeStandalone,
    standaloneElementLabel,
    activeTimelineOptimizeTarget,
    activeTimelineTarget,
    currentTimelineTargetKey,
    activePreviewCandidate,
    hasAnalyzableTarget,
    baseActor,
    activeAccountCharacter,
    equippedByOthersIds,
    timelineArtifactMain,
    favoriteLevelsMap,
    favoriteIds,
    applyPendingTimelineAnalysis,
    setAnalysisSource,
    setTimelineScope,
    updateTimelineRange,
    syncWithCalculator,
    openSavedDamage,
    onSavedDeleted,
  };
}
