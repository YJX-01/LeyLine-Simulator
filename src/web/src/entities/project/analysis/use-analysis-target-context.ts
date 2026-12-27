import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import {
  calculatorHitElement,
  computeDamageHeadlineTotals,
  type AnalysisTargetSpec,
} from '@leyline/engine';
import { findBuildHit, type Project } from '@leyline/schema';
import { teamArtifactEntries } from '../../account/model/team-members';
import {
  computeTimelineDurationBoundsMs,
  deriveSavedDamageContext,
  resolveActiveAccountCharacter,
  resolveActiveDocumentActors,
  resolveAnalysisDisplayLabels,
  resolveAutoFallbackTimelineScope,
  resolveCalculatorVisual,
  resolvePendingTimelineHandoff,
  resolveTimelineScopeCounts,
  resolveTimelineScopeRecordIds,
  resolveTimelineTargetDisplay,
} from './target-derivation';
import type {
  AnalysisSourceKind,
  TimelineAnalysisScope,
  TimelineAnalysisTimeRange,
} from './types';
import { emptyDamageRequest, resolveDamagePresentation } from '../../combat';
import { realElementLabel } from '../../../shared/lib/workbench-labels';
import { summarizeTimelineDamageSelection } from '../timeline';
import { loadSavedDamage } from '../../account/storage/saved-damage';
import { useAccountStore } from '../../account/stores/account';
import { useAccountSessionGuard } from '../../account/stores/account-lifecycle';
import { useTimelineLoaderStore } from '../stores/timeline-loader';
import { useCalculatorSessionStore } from '../stores/calculator-session';
import { useCalculatorEvaluation } from '../../combat/ui/use-calculator-evaluation';
import { useErrorToast } from '../../../shared/ui/use-error-toast';

interface LoadedSavedDamageRecord {
  id: string;
  document: NonNullable<Awaited<ReturnType<typeof loadSavedDamage>>>;
}

interface UseAnalysisTargetContextOptions {
  consumeTimelineHandoff?: boolean;
  onTargetReset?: () => void;
}

/**
 * Shared target context for Damage Analysis and Artifact Projection:
 * source switching (live calculator, saved snapshot, or timeline scope),
 * pending timeline handoff (opt-in), lazy calculator worker for saved snapshots,
 * role/build/artifact metadata, and lightweight base damage readouts.
 */
export function useAnalysisTargetContext(scopedAccountId?: string, options?: UseAnalysisTargetContextOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
  const isCurrentSession = useAccountSessionGuard(ownerAccountId);
  const calculatorSession = useCalculatorSessionStore();
  const timelineLoader = useTimelineLoaderStore();
  const calcWorker = useCalculatorEvaluation();

  const analysisSource = ref<AnalysisSourceKind>('calculator');
  const timelineScope = ref<TimelineAnalysisScope>('all');
  const pendingAxisSelection = ref<string[] | null>(null);
  const pendingAxisTimeRange = ref<TimelineAnalysisTimeRange | null>(null);
  const pendingScopeAutoFallback = ref(false);
  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<LoadedSavedDamageRecord>();
  const loadingSaved = ref(false);
  const loadError = ref('');
  let loadRequest = 0;

  const liveSnapshot = computed(() => isCurrentSession() ? calculatorSession.snapshotFor(ownerAccountId) : undefined);
  const axisStore = computed(() => timelineLoader.workspaceStore);
  const axisEditorStore = computed(() => timelineLoader.editorStore);
  const isTimelineSource = computed(() => analysisSource.value === 'timeline');
  const axisProject = computed<Project | undefined>(() => axisStore.value?.project);
  const axisResult = computed(() => axisStore.value?.projectionResult);

  useErrorToast(
    () => (isTimelineSource.value && !axisStore.value ? timelineLoader.loadError : ''),
    { onDismiss: () => { timelineLoader.loadError = ''; } },
  );

  const timelineScopeRecordIds = computed<Record<TimelineAnalysisScope, string[]>>(() =>
    resolveTimelineScopeRecordIds(
      axisProject.value,
      axisEditorStore.value?.selectedIds ?? [],
      pendingAxisSelection.value ?? [],
      axisEditorStore.value?.timeRange ?? null,
    ),
  );
  const timelineScopeCounts = computed(() => resolveTimelineScopeCounts(timelineScopeRecordIds.value));
  const timelineRecordIds = computed(() => timelineScopeRecordIds.value[timelineScope.value]);
  const activeTimeRange = computed(() => axisEditorStore.value?.timeRange ?? null);
  const timelineDurationBoundsMs = computed(() => computeTimelineDurationBoundsMs(axisProject.value));
  const timelineTargetSignature = computed(() => axisStore.value?.currentSignature ?? '');
  const timelineTimeUnit = computed(() => axisEditorStore.value?.timeUnit ?? 's');
  const timelineFps = computed(() => axisEditorStore.value?.fps ?? 60);
  const timelineSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return axisProject.value?.timeline.find(entry => entry.id === id);
  });

  const isViewingSaved = computed(() => !isTimelineSource.value && Boolean(loadedSaved.value));
  const activeDocument = computed(() =>
    isTimelineSource.value ? undefined : (loadedSaved.value?.document ?? liveSnapshot.value?.document),
  );
  const activeActors = computed(() => resolveActiveDocumentActors(activeDocument.value));
  const activeRecord = computed(() => activeActors.value.record);
  const activeActor = computed(() => activeActors.value.actor);
  const activeHitOwner = computed(() => activeActors.value.hitOwner);

  const savedDerivedContext = computed(() => {
    const doc = loadedSaved.value?.document;
    return doc ? deriveSavedDamageContext(doc, activeRecord.value, activeHitOwner.value, activeActor.value) : undefined;
  });
  const displayLabels = computed(() =>
    resolveAnalysisDisplayLabels({
      isTimelineSource: isTimelineSource.value,
      timelineDisplay: resolveTimelineTargetDisplay({
        project: axisProject.value,
        singleRecord: timelineSingleRecord.value,
        scope: timelineScope.value,
        recordIds: timelineRecordIds.value,
      }),
      savedContext: savedDerivedContext.value,
      liveSummary: liveSnapshot.value,
      hasLoadedSaved: Boolean(loadedSaved.value),
    }),
  );
  const activeSelectedLabel = computed(() => displayLabels.value.selectedLabel);
  const activeRoleName = computed(() => displayLabels.value.roleName);
  const activeTeamName = computed(() => displayLabels.value.teamName);
  const activeStandalone = computed(() =>
    isTimelineSource.value
      ? timelineSingleRecord.value?.reactionEvent
      : loadedSaved.value ? savedDerivedContext.value?.standalone : liveSnapshot.value?.standalone,
  );
  const standaloneElementLabel = computed(() =>
    activeStandalone.value?.family === 'swirl' ? realElementLabel(activeStandalone.value.element) : undefined,
  );
  const activeTimelineOptimizeTarget = computed<AnalysisTargetSpec | undefined>(() => {
    if (!isTimelineSource.value || !axisProject.value || !timelineRecordIds.value.length) return undefined;
    return { source: 'timeline', project: axisProject.value, recordIds: timelineRecordIds.value };
  });
  const hasAnalyzableTarget = computed(() =>
    isTimelineSource.value
      ? Boolean(axisProject.value && timelineRecordIds.value.length > 0)
      : Boolean(activeDocument.value && activeSelectedLabel.value),
  );
  const baseActor = computed(() =>
    activeDocument.value?.project.candidate.actors.find(entry => entry.id === activeDocument.value!.actorId),
  );
  const activeAccountCharacter = computed(() =>
    resolveActiveAccountCharacter(
      account.account.characters,
      !loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
      baseActor.value?.build?.character.id,
      activeRoleName.value,
    ),
  );

  const entries = computed(() => teamArtifactEntries(activeActor.value?.build, account.account));
  const artifacts = computed(() => entries.value.flatMap(entry => (entry.item ? [entry.item] : [])));

  const baseTimelineSummary = computed(() => {
    const project = axisProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, axisResult.value, timelineRecordIds.value, {
      timeRange: timelineScope.value === 'time-range' ? activeTimeRange.value : null,
    });
  });

  const baseTimelineSinglePoint = computed(() => {
    const record = timelineSingleRecord.value;
    if (!record) return undefined;
    return axisResult.value?.points.find(entry => entry.id === record.id);
  });
  const baseTimelineSingleBinding = computed(() => {
    const project = axisProject.value;
    const record = timelineSingleRecord.value;
    if (!project || !record?.damage) return undefined;
    const owner = project.candidate.actors.find(entry => entry.id === record.actor);
    return findBuildHit(owner?.build, record.damage.hit);
  });
  const baseTimelineSingleTotals = computed(() => {
    const record = timelineSingleRecord.value;
    if (!record) return undefined;
    return computeDamageHeadlineTotals(baseTimelineSinglePoint.value, baseTimelineSingleBinding.value);
  });

  const activeWorking = computed(() => {
    if (isTimelineSource.value) return axisStore.value?.runState === '计算中';
    return loadedSaved.value
      ? (loadingSaved.value || calcWorker.working.value)
      : (liveSnapshot.value?.working ?? false);
  });

  const findLocalPoint = (source: typeof calcWorker.criticalResult.value) => {
    const localDoc = loadedSaved.value?.document;
    if (!localDoc?.recordId) return undefined;
    return source?.points.find(entry => entry.id === localDoc.recordId);
  };
  const activeCriticalPoint = computed(() =>
    loadedSaved.value ? findLocalPoint(calcWorker.criticalResult.value) : liveSnapshot.value?.criticalPoint,
  );
  const activeExpectedPoint = computed(() =>
    loadedSaved.value ? findLocalPoint(calcWorker.expectedResult.value) : liveSnapshot.value?.expectedPoint,
  );
  const activeCriticalDisplayValue = computed(() =>
    isTimelineSource.value
      ? (baseTimelineSingleTotals.value?.criticalDamage ?? null)
      : (activeCriticalPoint.value?.value ?? null),
  );
  const activeExpectedDisplayValue = computed(() => {
    if (isTimelineSource.value) {
      if (baseTimelineSingleTotals.value?.expectedDamage != null) return baseTimelineSingleTotals.value.expectedDamage;
      return baseTimelineSummary.value && baseTimelineSummary.value.knownCount > 0
        ? baseTimelineSummary.value.totalExpectedDamage
        : null;
    }
    return activeExpectedPoint.value?.value ?? null;
  });
  const baselineExpectedDamage = computed(() => {
    if (isTimelineSource.value) {
      return baseTimelineSummary.value && baseTimelineSummary.value.knownCount > 0
        ? baseTimelineSummary.value.totalExpectedDamage
        : null;
    }
    const doc = loadedSaved.value?.document;
    if (doc?.recordId) return calcWorker.expectedResult.value?.points.find(entry => entry.id === doc.recordId)?.value ?? null;
    return liveSnapshot.value?.expectedPoint?.value ?? null;
  });

  const activeDamageRequest = computed(() => activeRecord.value?.damage ?? emptyDamageRequest());
  const activeSelectedBinding = computed(() =>
    !activeStandalone.value ? findBuildHit(activeHitOwner.value?.build, activeDamageRequest.value.hit) : undefined,
  );
  const activeDamageVisual = computed(() => {
    if (isTimelineSource.value) {
      const project = axisProject.value;
      const record = timelineSingleRecord.value;
      if (!project || !record) return undefined;
      const hitElement = record.reactionEvent?.element
        ?? (record.damage && baseTimelineSingleBinding.value
          ? calculatorHitElement(project, record.damage, baseTimelineSingleBinding.value, record.actor, record.timeMs, record.id)
          : undefined);
      return resolveDamagePresentation({
        element: hitElement,
        reaction: record.damage?.reaction,
        real: baseTimelineSinglePoint.value?.real,
        standalone: record.reactionEvent,
      });
    }
    return resolveCalculatorVisual(
      activeDocument.value,
      activeRecord.value,
      activeHitOwner.value,
      activeDamageRequest.value,
      activeSelectedBinding.value,
      activeStandalone.value,
      activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real,
    );
  });

  function clearSavedState() {
    loadRequest++;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    loadError.value = '';
    calcWorker.invalidate();
  }

  function resolveAutoFallbackScope() {
    timelineScope.value = resolveAutoFallbackTimelineScope(timelineScope.value, timelineScopeCounts.value);
  }

  function flushPendingAxisHandoff() {
    if (!isCurrentSession()) return;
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
  watch(isCurrentSession, active => {
    if (active) return;
    savedPickerOpen.value = false;
    pendingAxisSelection.value = null;
    pendingAxisTimeRange.value = null;
    pendingScopeAutoFallback.value = false;
    clearSavedState();
    calcWorker.disposeWorker();
  }, { flush: 'sync' });

  function setAnalysisSource(next: AnalysisSourceKind) {
    if (analysisSource.value === next) return;
    analysisSource.value = next;
    options?.onTargetReset?.();
    if (next === 'timeline') {
      clearSavedState();
      void timelineLoader.ensureLoaded();
      pendingScopeAutoFallback.value = !axisProject.value;
      if (axisProject.value) resolveAutoFallbackScope();
    } else {
      pendingScopeAutoFallback.value = false;
    }
  }

  function setTimelineScope(scope: TimelineAnalysisScope) {
    timelineScope.value = scope;
    options?.onTargetReset?.();
    pendingScopeAutoFallback.value = false;
    if (scope === 'time-range' && axisEditorStore.value && !axisEditorStore.value.timeRange && timelineScopeCounts.value.all > 0) {
      axisEditorStore.value.setTimeRange({ startMs: 0, endMs: Math.max(timelineDurationBoundsMs.value, 5000) });
    }
  }

  function updateTimelineRange(range: TimelineAnalysisTimeRange | null) {
    pendingAxisTimeRange.value = null;
    options?.onTargetReset?.();
    axisEditorStore.value?.setTimeRange(range);
  }

  function applyPendingTimelineAnalysis() {
    if (!options?.consumeTimelineHandoff || !isCurrentSession()) return;
    const intent = calculatorSession.consumePendingTimelineAnalysis(ownerAccountId);
    if (!intent) return;
    void timelineLoader.ensureLoaded();
    clearSavedState();
    options?.onTargetReset?.();
    pendingScopeAutoFallback.value = false;
    analysisSource.value = 'timeline';
    timelineScope.value = intent.scope;
    const handoff = resolvePendingTimelineHandoff(intent);
    const editor = axisEditorStore.value;
    if (handoff.selection && editor) editor.setSelection(handoff.selection);
    pendingAxisSelection.value = editor ? null : handoff.selection;
    if (handoff.timeRange && editor) editor.setTimeRange(handoff.timeRange);
    pendingAxisTimeRange.value = editor ? null : handoff.timeRange;
  }

  function syncWithCalculator() {
    analysisSource.value = 'calculator';
    pendingAxisSelection.value = null;
    pendingAxisTimeRange.value = null;
    pendingScopeAutoFallback.value = false;
    clearSavedState();
    options?.onTargetReset?.();
  }

  if (options?.consumeTimelineHandoff) {
    watch(() => calculatorSession.pendingTimelineAnalysis?.seq, applyPendingTimelineAnalysis, { immediate: true });
  }
  watch(() => axisProject.value?.id, (nextId, prevId) => {
    if (prevId && nextId !== prevId) {
      pendingAxisSelection.value = null;
      pendingAxisTimeRange.value = null;
    }
  });
  watch([() => activeDocument.value?.actorId, () => activeDocument.value?.recordId], ([a, r], [pa, pr]) => {
    if (a === pa && r === pr) return;
    options?.onTargetReset?.();
  });
  watch(() => account.account.id, () => {
    savedPickerOpen.value = false;
    syncWithCalculator();
  });

  async function openSavedDamage(id: string) {
    savedPickerOpen.value = false;
    analysisSource.value = 'calculator';
    options?.onTargetReset?.();
    const token = ++loadRequest;
    loadingSaved.value = true;
    loadError.value = '';
    try {
      const doc = await loadSavedDamage(id);
      if (token !== loadRequest) return;
      calcWorker.invalidate();
      loadedSaved.value = { id, document: doc };
      if (doc.recordId) {
        await calcWorker.evaluate(doc, {
          onMissingPresets: () => undefined,
          onError: message => { if (token === loadRequest) loadError.value = message; },
          onException: cause => {
            if (token === loadRequest) loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。';
          },
        });
      }
    } catch (cause) {
      if (token === loadRequest) loadError.value = cause instanceof Error ? cause.message : '无法读取已保存的伤害。';
    } finally {
      if (token === loadRequest) loadingSaved.value = false;
    }
  }

  function onSavedDeleted(id: string) {
    if (loadedSaved.value?.id === id) syncWithCalculator();
  }

  onActivated(() => {
    if (options?.consumeTimelineHandoff) applyPendingTimelineAnalysis();
  });
  onDeactivated(() => {
    savedPickerOpen.value = false;
  });
  onBeforeUnmount(() => {
    calcWorker.disposeWorker();
  });

  return {
    account,
    ownerAccountId,
    calculatorSession,
    calc: {
      working: calcWorker.working,
      criticalResult: calcWorker.criticalResult,
      expectedResult: calcWorker.expectedResult,
      invalidate: calcWorker.invalidate,
      evaluate: calcWorker.evaluate,
    },
    axisStore,
    axisEditorStore,
    axisProject,
    axisResult,
    analysisSource,
    isTimelineSource,
    timelineScope,
    timelineScopeCounts,
    timelineRecordIds,
    timelineSingleRecord,
    activeTimeRange,
    timelineDurationBoundsMs,
    activeTimelineOptimizeTarget,
    timelineTargetSignature,
    timelineTimeUnit,
    timelineFps,
    savedPickerOpen,
    loadedSaved,
    loadingSaved,
    loadError,
    liveSnapshot,
    isViewingSaved,
    activeDocument,
    baseActor,
    activeRecord,
    activeActor,
    activeHitOwner,
    activeStandalone,
    activeAccountCharacter,
    artifacts,
    activeSelectedLabel,
    activeRoleName,
    activeTeamName,
    standaloneElementLabel,
    hasAnalyzableTarget,
    baseTimelineSummary,
    activeWorking,
    activeCriticalPoint,
    activeExpectedPoint,
    activeCriticalDisplayValue,
    activeExpectedDisplayValue,
    activeDamageVisual,
    baselineExpectedDamage,
    setAnalysisSource,
    setTimelineScope,
    updateTimelineRange,
    syncWithCalculator,
    openSavedDamage,
    onSavedDeleted,
  };
}
