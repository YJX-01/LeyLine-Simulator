import { computed, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import type { Project } from '@leyline/schema';
import type { AnalysisSourceKind, VisualizationTargetInput } from '../../domain/analysis/types';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { loadSavedDamage } from '../../platform/saved-damage';
import type { TimelineTimeRange } from '../../stores/axis/axis-editor';
import type { TimelineAnalysisScope } from '../../stores/workspace/calculator-session';
import {
  buildTimelineTargetKey,
  resolveActiveDocumentActors,
  resolveAnalysisDisplayLabels,
  resolveAutoFallbackTimelineScope,
  resolveFavoriteLevelsMap,
  resolvePendingTimelineHandoff,
  resolveTimelineScopeCounts,
  resolveTimelineTargetDisplay,
} from './analysis-target-resolution';
import {
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  computeTimelineDurationBoundsMs,
  deriveSavedDamageContext,
  resolveActiveAccountCharacter,
  resolveTimelineScopeRecordIds,
} from './analysis-target-derivation';
import type { AnalysisPageSession, AnalysisTargetContext, LoadedSavedDamageState } from './damage-analysis-types';

function createAnalysisTargetDerivers(
  session: AnalysisPageSession,
  state: {
    analysisSource: Ref<AnalysisSourceKind>;
    timelineScope: Ref<TimelineAnalysisScope>;
    pendingAxisSelection: Ref<string[] | null>;
    loadedSaved: ShallowRef<LoadedSavedDamageState | undefined>;
  },
) {
  const { account, ownerAccountId, combinations: artifactCombinations, calculatorSession } = session.stores;
  const { axis, ui } = session;
  const { preview } = ui;

  const liveSnapshot = computed(() => calculatorSession.snapshotFor(ownerAccountId));
  const axisStore = computed(() => axis.getAxisStore?.());
  const axisEditorStore = computed(() => axis.getAxisEditorStore?.());
  const isTimelineSource = computed(() => state.analysisSource.value === 'timeline');
  const axisProject = computed<Project | undefined>(() => axisStore.value?.project);
  const axisResult = computed(() => axisStore.value?.projectionResult);

  const timelineScopeRecordIds = computed<Record<TimelineAnalysisScope, string[]>>(() =>
    resolveTimelineScopeRecordIds(
      axisProject.value,
      axisEditorStore.value?.selectedIds ?? [],
      state.pendingAxisSelection.value ?? [],
      axisEditorStore.value?.timeRange ?? null,
    ),
  );
  const timelineScopeCounts = computed(() => resolveTimelineScopeCounts(timelineScopeRecordIds.value));
  const timelineRecordIds = computed(() => timelineScopeRecordIds.value[state.timelineScope.value]);
  const activeTimeRange = computed(() => axisEditorStore.value?.timeRange ?? null);
  const timelineDurationBoundsMs = computed(() => computeTimelineDurationBoundsMs(axisProject.value));
  const effectiveTimelineProject = computed<Project | undefined>(() => preview.timelineProject.value?.project ?? axisProject.value);
  const effectiveTimelineResult = computed(() => preview.timelineProject.value?.evalResult ?? axisResult.value);
  const timelineTargetSignature = computed(() => axisStore.value?.currentSignature ?? '');
  const timelineTimeUnit = computed(() => axisEditorStore.value?.timeUnit ?? 's');
  const timelineFps = computed(() => axisEditorStore.value?.fps ?? 60);
  const timelineSingleRecord = computed(() => {
    if (!isTimelineSource.value || timelineRecordIds.value.length !== 1) return undefined;
    const id = timelineRecordIds.value[0];
    return effectiveTimelineProject.value?.timeline.find(entry => entry.id === id);
  });

  const isViewingSaved = computed(() => !isTimelineSource.value && Boolean(state.loadedSaved.value));
  const activeDocument = computed(() => (isTimelineSource.value ? undefined : (state.loadedSaved.value?.document ?? liveSnapshot.value?.document)));
  const effectiveDisplayDocument = computed(() => (isTimelineSource.value ? undefined : (preview.candidate.value?.document ?? activeDocument.value)));
  const activeActors = computed(() => resolveActiveDocumentActors(effectiveDisplayDocument.value));
  const activeRecord = computed(() => activeActors.value.record);
  const activeActor = computed(() => activeActors.value.actor);
  const activeHitOwner = computed(() => activeActors.value.hitOwner);

  const savedDerivedContext = computed(() => {
    const doc = state.loadedSaved.value?.document;
    return doc ? deriveSavedDamageContext(doc, activeRecord.value, activeHitOwner.value, activeActor.value) : undefined;
  });
  const displayLabels = computed(() =>
    resolveAnalysisDisplayLabels({
      isTimelineSource: isTimelineSource.value,
      timelineDisplay: resolveTimelineTargetDisplay({
        project: axisProject.value,
        singleRecord: timelineSingleRecord.value,
        scope: state.timelineScope.value,
        recordIds: timelineRecordIds.value,
      }),
      savedContext: savedDerivedContext.value,
      liveSummary: liveSnapshot.value,
      hasLoadedSaved: Boolean(state.loadedSaved.value),
    }),
  );
  const activeSelectedLabel = computed(() => displayLabels.value.selectedLabel);
  const activeRoleName = computed(() => displayLabels.value.roleName);
  const activeTeamName = computed(() => displayLabels.value.teamName);
  const activeStandalone = computed(() =>
    isTimelineSource.value
      ? timelineSingleRecord.value?.reactionEvent
      : state.loadedSaved.value ? savedDerivedContext.value?.standalone : liveSnapshot.value?.standalone,
  );
  const standaloneElementLabel = computed(() =>
    activeStandalone.value?.family === 'swirl' ? realElementLabel(activeStandalone.value.element) : undefined,
  );
  const activeTimelineOptimizeTarget = computed<VisualizationTargetInput | undefined>(() => {
    if (!isTimelineSource.value || !axisProject.value || !timelineRecordIds.value.length) return undefined;
    return { source: 'timeline', project: axisProject.value, recordIds: timelineRecordIds.value };
  });
  const activeTimelineTarget = computed<VisualizationTargetInput | undefined>(() => {
    const base = activeTimelineOptimizeTarget.value;
    if (!base) return undefined;
    const previewProj = preview.timelineProject.value;
    return previewProj
      ? { source: 'timeline', project: previewProj.project, baseline: base.project, recordIds: base.recordIds }
      : base;
  });
  const currentTimelineTargetKey = computed(() => {
    const target = activeTimelineTarget.value;
    if (!isTimelineSource.value || !target) return '';
    return buildTimelineTargetKey({
      projectId: target.project.id,
      axisSig: timelineTargetSignature.value,
      previewKey: preview.timelineProject.value?.candidate.key ?? '',
      scope: state.timelineScope.value,
      activeTimeRange: activeTimeRange.value,
      recordIds: target.recordIds,
    });
  });
  const activePreviewCandidate = computed(() =>
    isTimelineSource.value ? preview.timelineProject.value?.candidate : preview.candidate.value?.candidate,
  );
  const hasAnalyzableTarget = computed(() =>
    isTimelineSource.value
      ? Boolean(axisProject.value && timelineRecordIds.value.length > 0)
      : Boolean(activeDocument.value && activeSelectedLabel.value),
  );
  const baseActor = computed(() => activeDocument.value?.project.candidate.actors.find(entry => entry.id === activeDocument.value!.actorId));
  const activeAccountCharacter = computed(() =>
    resolveActiveAccountCharacter(
      account.account.characters,
      !state.loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
      baseActor.value?.build?.character.id,
      activeRoleName.value,
    ),
  );
  const equippedByOthersIds = computed(() =>
    isTimelineSource.value
      ? collectEquippedOutsideTeamIds(account.account.characters, axisProject.value)
      : collectEquippedByOthersIds(account.account.characters, activeAccountCharacter.value?.id, baseActor.value?.build?.character.id),
  );
  const timelineArtifactMain = computed(() => axisProject.value?.candidate.actors.find(entry => entry.build)?.build?.artifactMain);
  const favoriteLevelsMap = computed(() =>
    resolveFavoriteLevelsMap(
      account.account.artifacts.map(item => item.id),
      id => artifactCombinations.artifactFavoriteLevel(account.account.id, id),
    ),
  );
  const favoriteIds = computed(() => Object.keys(favoriteLevelsMap.value));

  return {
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
  };
}

/**
 * Manage analysis source switching (live calculator, saved snapshot, or timeline scope),
 * pending axis selection/range handoff, saved document loading, and derived target metadata.
 */
export function useAnalysisTargetSource(session: AnalysisPageSession) {
  const { account, ownerAccountId, calculatorSession } = session.stores;
  const { axis, ui, services } = session;
  const { preview, feedback: actionFeedback } = ui;
  const { calc, viz } = services;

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

  const derived = createAnalysisTargetDerivers(session, {
    analysisSource,
    timelineScope,
    pendingAxisSelection,
    loadedSaved,
  });

  function clearSavedState() {
    loadRequest++;
    loadingSaved.value = false;
    loadedSaved.value = undefined;
    loadError.value = '';
    calc.invalidate();
  }

  function resolveAutoFallbackScope() {
    timelineScope.value = resolveAutoFallbackTimelineScope(timelineScope.value, derived.timelineScopeCounts.value);
  }

  function flushPendingAxisHandoff() {
    const editor = derived.axisEditorStore.value;
    if (!editor) return;
    if (pendingAxisSelection.value) {
      editor.setSelection([...pendingAxisSelection.value]);
      pendingAxisSelection.value = null;
    }
    if (pendingAxisTimeRange.value) {
      editor.setTimeRange(pendingAxisTimeRange.value);
      pendingAxisTimeRange.value = null;
    }
    if (pendingScopeAutoFallback.value && derived.axisProject.value) {
      pendingScopeAutoFallback.value = false;
      resolveAutoFallbackScope();
    }
  }

  watch([derived.axisEditorStore, derived.axisProject], flushPendingAxisHandoff, { immediate: true });

  function setAnalysisSource(next: AnalysisSourceKind) {
    if (analysisSource.value === next) return;
    analysisSource.value = next;
    preview.clear();
    actionFeedback.value = undefined;
    viz.reset();
    if (next === 'timeline') {
      clearSavedState();
      axis.onRequestAxis?.();
      pendingScopeAutoFallback.value = !derived.axisProject.value;
      if (derived.axisProject.value) resolveAutoFallbackScope();
    } else {
      pendingScopeAutoFallback.value = false;
    }
  }

  function setTimelineScope(scope: TimelineAnalysisScope) {
    timelineScope.value = scope;
    preview.clear();
    viz.reset();
    pendingScopeAutoFallback.value = false;
    if (scope === 'time-range' && derived.axisEditorStore.value && !derived.axisEditorStore.value.timeRange && derived.timelineScopeCounts.value.all > 0) {
      derived.axisEditorStore.value.setTimeRange({ startMs: 0, endMs: Math.max(derived.timelineDurationBoundsMs.value, 5000) });
    }
  }

  function updateTimelineRange(range: TimelineTimeRange | null) {
    pendingAxisTimeRange.value = null;
    preview.clear();
    viz.reset();
    derived.axisEditorStore.value?.setTimeRange(range);
  }

  function applyPendingTimelineAnalysis() {
    const intent = calculatorSession.consumePendingTimelineAnalysis(ownerAccountId);
    if (!intent) return;
    axis.onRequestAxis?.();
    clearSavedState();
    preview.clear();
    actionFeedback.value = undefined;
    viz.reset();
    pendingScopeAutoFallback.value = false;
    analysisSource.value = 'timeline';
    timelineScope.value = intent.scope;
    const handoff = resolvePendingTimelineHandoff(intent);
    const editor = derived.axisEditorStore.value;
    if (handoff.selection && editor) editor.setSelection(handoff.selection);
    pendingAxisSelection.value = editor ? null : handoff.selection;
    if (handoff.timeRange && editor) editor.setTimeRange(handoff.timeRange);
    pendingAxisTimeRange.value = editor ? null : handoff.timeRange;
  }

  function syncWithCalculator() {
    preview.clear();
    analysisSource.value = 'calculator';
    pendingAxisSelection.value = null;
    pendingAxisTimeRange.value = null;
    pendingScopeAutoFallback.value = false;
    actionFeedback.value = undefined;
    clearSavedState();
    viz.reset();
  }

  watch(() => calculatorSession.pendingTimelineAnalysis?.seq, applyPendingTimelineAnalysis, { immediate: true });
  watch(() => derived.axisProject.value?.id, (nextId, prevId) => {
    if (prevId && nextId !== prevId) { pendingAxisSelection.value = null; pendingAxisTimeRange.value = null; }
  });
  watch(() => derived.timelineRecordIds.value.join(','), (next, prev) => {
    if (next !== prev) preview.clear();
  });
  watch([() => derived.activeDocument.value?.actorId, () => derived.activeDocument.value?.recordId], ([a, r], [pa, pr]) => {
    if (a === pa && r === pr) return;
    preview.clear();
    actionFeedback.value = undefined;
    viz.reset();
  });
  watch(() => account.account.id, () => { savedPickerOpen.value = false; syncWithCalculator(); });

  async function openSavedDamage(id: string) {
    savedPickerOpen.value = false;
    analysisSource.value = 'calculator';
    preview.clear();
    actionFeedback.value = undefined;
    viz.reset();
    const token = ++loadRequest;
    loadingSaved.value = true;
    loadError.value = '';
    try {
      const doc = await loadSavedDamage(id);
      if (token !== loadRequest) return;
      calc.invalidate();
      loadedSaved.value = { id, document: doc };
      if (doc.recordId) {
        await calc.evaluate(doc, {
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

  const context: AnalysisTargetContext = {
    timeline: {
      isTimelineSource: derived.isTimelineSource,
      scope: timelineScope,
      recordIds: derived.timelineRecordIds,
      activeTimeRange: derived.activeTimeRange,
      targetSignature: derived.timelineTargetSignature,
      targetKey: derived.currentTimelineTargetKey,
    },
    project: {
      axisStore: derived.axisStore,
      axisProject: derived.axisProject,
      axisResult: derived.axisResult,
      effectiveProject: derived.effectiveTimelineProject,
      effectiveResult: derived.effectiveTimelineResult,
      singleRecord: derived.timelineSingleRecord,
    },
    saved: { liveSnapshot: derived.liveSnapshot, loadedSaved, loadingSaved, isViewingSaved: derived.isViewingSaved, loadError, syncWithCalculator },
    active: { document: derived.activeDocument, displayDocument: derived.effectiveDisplayDocument, record: derived.activeRecord, actor: derived.activeActor, hitOwner: derived.activeHitOwner, standalone: derived.activeStandalone },
    role: { selectedLabel: derived.activeSelectedLabel, roleName: derived.activeRoleName, accountCharacter: derived.activeAccountCharacter, baseActor: derived.baseActor },
  };

  return {
    context,
    analysisSource,
    timelineScope,
    savedPickerOpen,
    loadedSaved,
    loadingSaved,
    loadError,
    liveSnapshot: derived.liveSnapshot,
    axisStore: derived.axisStore,
    isTimelineSource: derived.isTimelineSource,
    timelineScopeCounts: derived.timelineScopeCounts,
    timelineRecordIds: derived.timelineRecordIds,
    activeTimeRange: derived.activeTimeRange,
    timelineDurationBoundsMs: derived.timelineDurationBoundsMs,
    effectiveTimelineProject: derived.effectiveTimelineProject,
    effectiveTimelineResult: derived.effectiveTimelineResult,
    timelineTargetSignature: derived.timelineTargetSignature,
    timelineTimeUnit: derived.timelineTimeUnit,
    timelineFps: derived.timelineFps,
    isViewingSaved: derived.isViewingSaved,
    activeDocument: derived.activeDocument,
    activeSelectedLabel: derived.activeSelectedLabel,
    activeRoleName: derived.activeRoleName,
    activeTeamName: derived.activeTeamName,
    standaloneElementLabel: derived.standaloneElementLabel,
    activeTimelineOptimizeTarget: derived.activeTimelineOptimizeTarget,
    activeTimelineTarget: derived.activeTimelineTarget,
    currentTimelineTargetKey: derived.currentTimelineTargetKey,
    activePreviewCandidate: derived.activePreviewCandidate,
    hasAnalyzableTarget: derived.hasAnalyzableTarget,
    baseActor: derived.baseActor,
    equippedByOthersIds: derived.equippedByOthersIds,
    timelineArtifactMain: derived.timelineArtifactMain,
    favoriteLevelsMap: derived.favoriteLevelsMap,
    favoriteIds: derived.favoriteIds,
    applyPendingTimelineAnalysis,
    setAnalysisSource,
    setTimelineScope,
    updateTimelineRange,
    syncWithCalculator,
    openSavedDamage,
    onSavedDeleted,
  };
}
