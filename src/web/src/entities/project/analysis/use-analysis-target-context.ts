import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import {
  calculatorHitElement,
  computeDamageHeadlineTotals,
  type AnalysisTargetSpec,
} from '@leyline/engine';
import { findBuildHit, type DamageCalculatorDocument, type EvaluationResult, type Project } from '@leyline/schema';
import type { AccountArtifact } from '../../account/model/account';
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
  type ActiveDocumentActors,
} from './target-derivation';
import type {
  AnalysisSourceKind,
  TimelineAnalysisScope,
  TimelineAnalysisTimeRange,
} from './types';
import { emptyDamageRequest, resolveDamagePresentation } from '../../combat';
import { realElementLabel } from '../../../shared/lib/workbench-labels';
import { summarizeTimelineDamageSelection, type TimelineDamageSelectionSummary } from '../timeline';
import { loadSavedDamage } from '../../account/storage/saved-damage';
import { useAccountStore } from '../../account/stores/account';
import { useAccountSessionGuard } from '../../account/stores/account-lifecycle';
import { useTimelineLoaderStore } from '../stores/timeline-loader';
import { useCalculatorSessionStore, type CalculatorSessionSnapshot } from '../stores/calculator-session';
import { useCalculatorEvaluation } from '../../combat/ui/use-calculator-evaluation';
import { useErrorToast } from '../../../shared/overlays/use-error-toast';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];

interface LoadedSavedDamageRecord {
  id: string;
  document: NonNullable<Awaited<ReturnType<typeof loadSavedDamage>>>;
}

interface AnalysisTargetPreviewOverlay {
  candidateDocument?: Readonly<Ref<DamageCalculatorDocument | undefined>>;
  candidatePieces?: ComputedRef<readonly AccountArtifact[] | undefined>;
  candidateExpectedDamage?: ComputedRef<number | undefined>;
  timelineProject?: ComputedRef<Project | undefined>;
  timelineResult?: ComputedRef<EvaluationResult | undefined>;
  extraWorking?: ComputedRef<boolean>;
  overrideTimelineExpectedDamage?: ComputedRef<number | null | undefined>;
}

interface UseAnalysisTargetContextOptions {
  consumeTimelineHandoff?: boolean;
  onTargetReset?: () => void;
  preview?: AnalysisTargetPreviewOverlay;
}

function createSavedDamageLoader(
  calcWorker: ReturnType<typeof useCalculatorEvaluation>,
  callbacks: {
    onBeforeOpen: () => void;
    onDeletedCurrent: () => void;
  },
) {
  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<LoadedSavedDamageRecord>();
  const loadingSaved = ref(false);
  const loadError = ref('');
  let loadRequest = 0;

  function clearSavedState() {
    loadRequest++;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    loadError.value = '';
    calcWorker.invalidate();
  }

  async function openSavedDamage(id: string) {
    savedPickerOpen.value = false;
    callbacks.onBeforeOpen();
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
    if (loadedSaved.value?.id === id) callbacks.onDeletedCurrent();
  }

  return {
    savedPickerOpen,
    loadedSaved,
    loadingSaved,
    loadError,
    clearSavedState,
    openSavedDamage,
    onSavedDeleted,
  };
}

function createTimelineScopeController(input: {
  ownerAccountId: string;
  isCurrentSession: () => boolean;
  calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
  timelineLoader: ReturnType<typeof useTimelineLoaderStore>;
  consumeTimelineHandoff?: boolean;
  callbacks: {
    clearSavedState: () => void;
    onTargetReset?: () => void;
  };
}) {
  const { ownerAccountId, isCurrentSession, calculatorSession, timelineLoader, callbacks } = input;
  const analysisSource = ref<AnalysisSourceKind>('calculator');
  const timelineScope = ref<TimelineAnalysisScope>('all');
  const pendingAxisSelection = ref<string[] | null>(null);
  const pendingAxisTimeRange = ref<TimelineAnalysisTimeRange | null>(null);
  const pendingScopeAutoFallback = ref(false);

  const axisStore = computed(() => timelineLoader.workspaceStore);
  const axisEditorStore = computed(() => timelineLoader.editorStore);
  const isTimelineSource = computed(() => analysisSource.value === 'timeline');
  const axisProject = computed<Project | undefined>(() => axisStore.value?.project);
  const axisResult = computed(() => axisStore.value?.projectionResult);
  const axisRunState = computed(() => axisStore.value?.runState);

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
  const baseSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return axisProject.value?.timeline.find(entry => entry.id === id);
  });

  function resolveAutoFallbackScope() {
    timelineScope.value = resolveAutoFallbackTimelineScope(timelineScope.value, timelineScopeCounts.value);
  }

  function resetPendingHandoff() {
    pendingAxisSelection.value = null;
    pendingAxisTimeRange.value = null;
    pendingScopeAutoFallback.value = false;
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

  function setAnalysisSource(next: AnalysisSourceKind) {
    if (analysisSource.value === next) return;
    analysisSource.value = next;
    callbacks.onTargetReset?.();
    if (next === 'timeline') {
      callbacks.clearSavedState();
      void timelineLoader.ensureLoaded();
      pendingScopeAutoFallback.value = !axisProject.value;
      if (axisProject.value) resolveAutoFallbackScope();
    } else {
      pendingScopeAutoFallback.value = false;
    }
  }

  function setTimelineScope(scope: TimelineAnalysisScope) {
    timelineScope.value = scope;
    callbacks.onTargetReset?.();
    pendingScopeAutoFallback.value = false;
    if (scope === 'time-range' && axisEditorStore.value && !axisEditorStore.value.timeRange && timelineScopeCounts.value.all > 0) {
      axisEditorStore.value.setTimeRange({ startMs: 0, endMs: Math.max(timelineDurationBoundsMs.value, 5000) });
    }
  }

  function updateTimelineRange(range: TimelineAnalysisTimeRange | null) {
    pendingAxisTimeRange.value = null;
    callbacks.onTargetReset?.();
    axisEditorStore.value?.setTimeRange(range);
  }

  function applyPendingTimelineAnalysis() {
    if (!input.consumeTimelineHandoff || !isCurrentSession()) return;
    const intent = calculatorSession.consumePendingTimelineAnalysis(ownerAccountId);
    if (!intent) return;
    void timelineLoader.ensureLoaded();
    callbacks.clearSavedState();
    callbacks.onTargetReset?.();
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

  watch([axisEditorStore, axisProject], flushPendingAxisHandoff, { immediate: true });
  if (input.consumeTimelineHandoff) {
    watch(() => calculatorSession.pendingTimelineAnalysis?.seq, applyPendingTimelineAnalysis, { immediate: true });
  }
  watch(() => axisProject.value?.id, (nextId, prevId) => {
    if (prevId && nextId !== prevId) {
      pendingAxisSelection.value = null;
      pendingAxisTimeRange.value = null;
    }
  });

  return {
    analysisSource,
    timelineScope,
    axisStore,
    isTimelineSource,
    axisProject,
    axisResult,
    axisRunState,
    timelineScopeCounts,
    timelineRecordIds,
    activeTimeRange,
    timelineDurationBoundsMs,
    timelineTargetSignature,
    timelineTimeUnit,
    timelineFps,
    baseSingleRecord,
    resetPendingHandoff,
    setAnalysisSource,
    setTimelineScope,
    updateTimelineRange,
    applyPendingTimelineAnalysis,
  };
}

interface ReadoutInputs {
  stores: {
    account: ReturnType<typeof useAccountStore>;
    calcWorker: ReturnType<typeof useCalculatorEvaluation>;
  };
  scope: {
    timelineScope: Ref<TimelineAnalysisScope>;
    timelineRecordIds: ComputedRef<string[]>;
    activeTimeRange: ComputedRef<TimelineAnalysisTimeRange | null>;
    axisProject: ComputedRef<Project | undefined>;
    axisResult: ComputedRef<EvaluationResult | undefined>;
    axisRunState: ComputedRef<string | undefined>;
    baseTimelineSummary: ComputedRef<TimelineDamageSelectionSummary | null>;
  };
  target: {
    isTimelineSource: ComputedRef<boolean>;
    activeDocument: ComputedRef<DamageCalculatorDocument | undefined>;
    activeActors: ComputedRef<ActiveDocumentActors>;
    activeStandalone: ComputedRef<DocumentTimelineRecord['reactionEvent']>;
    liveSnapshot: ComputedRef<CalculatorSessionSnapshot | undefined>;
  };
  saved: {
    loadedSaved: Ref<LoadedSavedDamageRecord | undefined>;
    loadingSaved: Ref<boolean>;
  };
  preview?: AnalysisTargetPreviewOverlay;
}

function createTargetDisplayReadouts(state: ReadoutInputs) {
  const { account, calcWorker } = state.stores;
  const {
    timelineScope,
    timelineRecordIds,
    activeTimeRange,
    axisProject,
    axisResult,
    axisRunState,
    baseTimelineSummary,
  } = state.scope;
  const { isTimelineSource, activeDocument, activeActors, activeStandalone, liveSnapshot } = state.target;
  const { loadedSaved, loadingSaved } = state.saved;
  const { preview } = state;

  const hasCandidatePreview = computed(() => Boolean(preview?.candidateDocument?.value));
  const hasTimelinePreview = computed(() => Boolean(preview?.timelineProject?.value));
  const effectiveTimelineProject = computed<Project | undefined>(() =>
    preview?.timelineProject?.value ?? axisProject.value,
  );
  const effectiveTimelineResult = computed(() =>
    hasTimelinePreview.value ? preview?.timelineResult?.value : axisResult.value,
  );
  const effectiveSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return effectiveTimelineProject.value?.timeline.find(entry => entry.id === id);
  });
  const displayDocument = computed(() =>
    isTimelineSource.value ? undefined : (preview?.candidateDocument?.value ?? activeDocument.value),
  );
  const displayActors = computed(() =>
    hasCandidatePreview.value ? resolveActiveDocumentActors(preview?.candidateDocument?.value) : activeActors.value,
  );
  const effectiveStandalone = computed(() =>
    isTimelineSource.value ? effectiveSingleRecord.value?.reactionEvent : activeStandalone.value,
  );
  const timelineSummary = computed(() => {
    if (!hasTimelinePreview.value) return baseTimelineSummary.value;
    const project = effectiveTimelineProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, effectiveTimelineResult.value, timelineRecordIds.value, {
      timeRange: timelineScope.value === 'time-range' ? activeTimeRange.value : null,
    });
  });

  const entries = computed(() => teamArtifactEntries(displayActors.value.actor?.build, account.account));
  const artifacts = computed(() =>
    preview?.candidatePieces?.value
      ? [...preview.candidatePieces.value]
      : entries.value.flatMap(entry => (entry.item ? [entry.item] : [])),
  );

  const effectiveTimelineSinglePoint = computed(() => {
    const record = effectiveSingleRecord.value;
    if (!record) return undefined;
    return effectiveTimelineResult.value?.points.find(entry => entry.id === record.id);
  });
  const effectiveTimelineSingleBinding = computed(() => {
    const project = effectiveTimelineProject.value;
    const record = effectiveSingleRecord.value;
    if (!project || !record?.damage) return undefined;
    const owner = project.candidate.actors.find(entry => entry.id === record.actor);
    return findBuildHit(owner?.build, record.damage.hit);
  });
  const effectiveTimelineSingleTotals = computed(() => {
    const record = effectiveSingleRecord.value;
    if (!record) return undefined;
    return computeDamageHeadlineTotals(effectiveTimelineSinglePoint.value, effectiveTimelineSingleBinding.value);
  });

  const activeWorking = computed(() => {
    if (isTimelineSource.value) {
      return axisRunState.value === '计算中' || Boolean(preview?.extraWorking?.value);
    }
    return hasCandidatePreview.value || loadedSaved.value
      ? (loadingSaved.value || calcWorker.working.value)
      : (liveSnapshot.value?.working ?? false);
  });

  const findLocalPoint = (source: typeof calcWorker.criticalResult.value) => {
    const localDoc = preview?.candidateDocument?.value ?? loadedSaved.value?.document;
    if (!localDoc?.recordId) return undefined;
    return source?.points.find(entry => entry.id === localDoc.recordId);
  };
  const activeCriticalPoint = computed(() =>
    hasCandidatePreview.value || loadedSaved.value
      ? findLocalPoint(calcWorker.criticalResult.value)
      : liveSnapshot.value?.criticalPoint,
  );
  const activeExpectedPoint = computed(() =>
    hasCandidatePreview.value || loadedSaved.value
      ? findLocalPoint(calcWorker.expectedResult.value)
      : liveSnapshot.value?.expectedPoint,
  );
  const activeCriticalDisplayValue = computed(() =>
    isTimelineSource.value
      ? (effectiveTimelineSingleTotals.value?.criticalDamage ?? null)
      : (activeCriticalPoint.value?.value ?? null),
  );
  const activeExpectedDisplayValue = computed(() => {
    if (isTimelineSource.value) {
      if (effectiveTimelineSingleTotals.value?.expectedDamage != null) {
        return effectiveTimelineSingleTotals.value.expectedDamage;
      }
      const override = preview?.overrideTimelineExpectedDamage?.value;
      if (override != null) return override;
      return timelineSummary.value && timelineSummary.value.knownCount > 0
        ? timelineSummary.value.totalExpectedDamage
        : null;
    }
    return activeExpectedPoint.value?.value ?? preview?.candidateExpectedDamage?.value ?? null;
  });

  const activeDamageRequest = computed(() => displayActors.value.record?.damage ?? emptyDamageRequest());
  const activeSelectedBinding = computed(() =>
    !effectiveStandalone.value
      ? findBuildHit(displayActors.value.hitOwner?.build, activeDamageRequest.value.hit)
      : undefined,
  );
  const activeDamageVisual = computed(() => {
    if (isTimelineSource.value) {
      const project = effectiveTimelineProject.value;
      const record = effectiveSingleRecord.value;
      if (!project || !record) return undefined;
      const hitElement = record.reactionEvent?.element
        ?? (record.damage && effectiveTimelineSingleBinding.value
          ? calculatorHitElement(
            project,
            record.damage,
            effectiveTimelineSingleBinding.value,
            record.actor,
            record.timeMs,
            record.id,
          )
          : undefined);
      return resolveDamagePresentation({
        element: hitElement,
        reaction: record.damage?.reaction,
        real: effectiveTimelineSinglePoint.value?.real,
        standalone: record.reactionEvent,
      });
    }
    return resolveCalculatorVisual(
      displayDocument.value,
      displayActors.value.record,
      displayActors.value.hitOwner,
      activeDamageRequest.value,
      activeSelectedBinding.value,
      effectiveStandalone.value,
      activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real,
    );
  });

  return {
    effectiveTimelineProject,
    effectiveTimelineResult,
    effectiveSingleRecord,
    displayDocument,
    displayActors,
    effectiveStandalone,
    timelineSummary,
    artifacts,
    activeWorking,
    activeCriticalPoint,
    activeExpectedPoint,
    activeCriticalDisplayValue,
    activeExpectedDisplayValue,
    activeDamageRequest,
    activeSelectedBinding,
    activeDamageVisual,
  };
}

/**
 * Shared target context for Damage Analysis and Artifact Projection:
 * source switching (live calculator, saved snapshot, or timeline scope),
 * pending timeline handoff (opt-in), lazy calculator worker for saved snapshots,
 * role/build/artifact metadata, optional preview overlay, and base damage readouts.
 */
export function useAnalysisTargetContext(scopedAccountId?: string, options?: UseAnalysisTargetContextOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
  const isCurrentSession = useAccountSessionGuard(ownerAccountId);
  const calculatorSession = useCalculatorSessionStore();
  const timelineLoader = useTimelineLoaderStore();
  const calcWorker = useCalculatorEvaluation();

  const saved = createSavedDamageLoader(calcWorker, {
    onBeforeOpen: () => {
      scope.analysisSource.value = 'calculator';
      options?.onTargetReset?.();
    },
    onDeletedCurrent: syncWithCalculator,
  });

  const scope = createTimelineScopeController({
    ownerAccountId,
    isCurrentSession,
    calculatorSession,
    timelineLoader,
    consumeTimelineHandoff: options?.consumeTimelineHandoff,
    callbacks: {
      clearSavedState: () => saved.clearSavedState(),
      onTargetReset: options?.onTargetReset,
    },
  });

  const liveSnapshot = computed(() => isCurrentSession() ? calculatorSession.snapshotFor(ownerAccountId) : undefined);

  const isViewingSaved = computed(() => !scope.isTimelineSource.value && Boolean(saved.loadedSaved.value));
  const activeDocument = computed(() =>
    scope.isTimelineSource.value ? undefined : (saved.loadedSaved.value?.document ?? liveSnapshot.value?.document),
  );
  const activeActors = computed(() => resolveActiveDocumentActors(activeDocument.value));

  const savedDerivedContext = computed(() => {
    const doc = saved.loadedSaved.value?.document;
    return doc
      ? deriveSavedDamageContext(doc, activeActors.value.record, activeActors.value.hitOwner, activeActors.value.actor)
      : undefined;
  });
  const displayLabels = computed(() =>
    resolveAnalysisDisplayLabels({
      isTimelineSource: scope.isTimelineSource.value,
      timelineDisplay: resolveTimelineTargetDisplay({
        project: scope.axisProject.value,
        singleRecord: scope.baseSingleRecord.value,
        scope: scope.timelineScope.value,
        recordIds: scope.timelineRecordIds.value,
      }),
      savedContext: savedDerivedContext.value,
      liveSummary: liveSnapshot.value,
      hasLoadedSaved: Boolean(saved.loadedSaved.value),
    }),
  );
  const activeSelectedLabel = computed(() => displayLabels.value.selectedLabel);
  const activeRoleName = computed(() => displayLabels.value.roleName);
  const activeTeamName = computed(() => displayLabels.value.teamName);
  const activeStandalone = computed(() =>
    scope.isTimelineSource.value
      ? scope.baseSingleRecord.value?.reactionEvent
      : saved.loadedSaved.value ? savedDerivedContext.value?.standalone : liveSnapshot.value?.standalone,
  );
  const standaloneElementLabel = computed(() =>
    activeStandalone.value?.family === 'swirl' ? realElementLabel(activeStandalone.value.element) : undefined,
  );
  const activeTimelineOptimizeTarget = computed<AnalysisTargetSpec | undefined>(() => {
    if (!scope.isTimelineSource.value || !scope.axisProject.value || !scope.timelineRecordIds.value.length) return undefined;
    return { source: 'timeline', project: scope.axisProject.value, recordIds: scope.timelineRecordIds.value };
  });
  const hasAnalyzableTarget = computed(() =>
    scope.isTimelineSource.value
      ? Boolean(scope.axisProject.value && scope.timelineRecordIds.value.length > 0)
      : Boolean(activeDocument.value && activeSelectedLabel.value),
  );
  const baseActor = computed(() =>
    activeDocument.value?.project.candidate.actors.find(entry => entry.id === activeDocument.value!.actorId),
  );
  const activeAccountCharacter = computed(() =>
    resolveActiveAccountCharacter(
      account.account.characters,
      !saved.loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
      baseActor.value?.build?.character.id,
      activeRoleName.value,
    ),
  );
  const baseTimelineSummary = computed(() => {
    const project = scope.axisProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, scope.axisResult.value, scope.timelineRecordIds.value, {
      timeRange: scope.timelineScope.value === 'time-range' ? scope.activeTimeRange.value : null,
    });
  });
  const baselineExpectedDamage = computed(() => {
    if (scope.isTimelineSource.value) {
      return baseTimelineSummary.value && baseTimelineSummary.value.knownCount > 0
        ? baseTimelineSummary.value.totalExpectedDamage
        : null;
    }
    const doc = saved.loadedSaved.value?.document;
    if (doc?.recordId) return calcWorker.expectedResult.value?.points.find(entry => entry.id === doc.recordId)?.value ?? null;
    return liveSnapshot.value?.expectedPoint?.value ?? null;
  });

  const readouts = createTargetDisplayReadouts({
    stores: { account, calcWorker },
    scope: {
      timelineScope: scope.timelineScope,
      timelineRecordIds: scope.timelineRecordIds,
      activeTimeRange: scope.activeTimeRange,
      axisProject: scope.axisProject,
      axisResult: scope.axisResult,
      axisRunState: scope.axisRunState,
      baseTimelineSummary,
    },
    target: {
      isTimelineSource: scope.isTimelineSource,
      activeDocument,
      activeActors,
      activeStandalone,
      liveSnapshot,
    },
    saved: {
      loadedSaved: saved.loadedSaved,
      loadingSaved: saved.loadingSaved,
    },
    preview: options?.preview,
  });

  function syncWithCalculator() {
    scope.analysisSource.value = 'calculator';
    scope.resetPendingHandoff();
    saved.clearSavedState();
    options?.onTargetReset?.();
  }

  watch(isCurrentSession, active => {
    if (active) return;
    saved.savedPickerOpen.value = false;
    scope.resetPendingHandoff();
    saved.clearSavedState();
    calcWorker.disposeWorker();
  }, { flush: 'sync' });
  watch([() => activeDocument.value?.actorId, () => activeDocument.value?.recordId], ([a, r], [pa, pr]) => {
    if (a === pa && r === pr) return;
    options?.onTargetReset?.();
  });
  watch(() => account.account.id, () => {
    saved.savedPickerOpen.value = false;
    syncWithCalculator();
  });

  onActivated(() => {
    if (options?.consumeTimelineHandoff) scope.applyPendingTimelineAnalysis();
  });
  onDeactivated(() => {
    saved.savedPickerOpen.value = false;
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
    axisStore: scope.axisStore,
    axisProject: scope.axisProject,
    axisResult: scope.axisResult,
    analysisSource: scope.analysisSource,
    isTimelineSource: scope.isTimelineSource,
    timelineScope: scope.timelineScope,
    timelineScopeCounts: scope.timelineScopeCounts,
    timelineRecordIds: scope.timelineRecordIds,
    activeTimeRange: scope.activeTimeRange,
    timelineDurationBoundsMs: scope.timelineDurationBoundsMs,
    activeTimelineOptimizeTarget,
    timelineTargetSignature: scope.timelineTargetSignature,
    timelineTimeUnit: scope.timelineTimeUnit,
    timelineFps: scope.timelineFps,
    savedPickerOpen: saved.savedPickerOpen,
    loadedSaved: saved.loadedSaved,
    loadingSaved: saved.loadingSaved,
    loadError: saved.loadError,
    liveSnapshot,
    isViewingSaved,
    activeDocument,
    baseActor,
    activeAccountCharacter,
    activeSelectedLabel,
    activeRoleName,
    activeTeamName,
    standaloneElementLabel,
    hasAnalyzableTarget,
    baseTimelineSummary,
    baselineExpectedDamage,
    ...readouts,
    setAnalysisSource: scope.setAnalysisSource,
    setTimelineScope: scope.setTimelineScope,
    updateTimelineRange: scope.updateTimelineRange,
    syncWithCalculator,
    setSavedPickerOpen: (open: boolean) => {
      saved.savedPickerOpen.value = open;
    },
    openSavedDamage: saved.openSavedDamage,
    onSavedDeleted: saved.onSavedDeleted,
  };
}

export type AnalysisTargetContext = ReturnType<typeof useAnalysisTargetContext>;
