import { computed, ref, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import { evaluateTimeline } from '@leyline/engine';
import { findBuildHit, type AxisResponse, type DamageCalculatorDocument, type EvaluationResult, type Project } from '@leyline/schema';
import { teamArtifactEntries } from '../../domain/account/team-members';
import type { VisualizationAnalysisResult } from '../../domain/analysis/types';
import { calculatorIntervals, emptyDamageRequest, resolveDamagePresentation } from '../../domain/calculator';
import { calculatorBuffChoices } from '../../domain/calculator/buffs';
import { buildDamageFormulaTree } from '../../domain/calculator/factors';
import {
  buildTimelineDamageDiagnosis,
  buildTimelineRecordFormulaTree,
  summarizeTimelineDamageSelection,
} from '../../domain/timeline';
import type { useAccountStore } from '../../stores/account';
import type { TimelineTimeRange } from '../../stores/axis-editor';
import type { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import type { CalculatorSessionSnapshot, TimelineAnalysisScope } from '../../stores/calculator-session';
import {
  forceExpectedCritProject,
  recordNeedsExpectedReeval,
  resolveCalculatorVisual,
} from './damage-analysis-helpers';
import type {
  LoadedSavedDamageState,
  PreviewCandidateState,
  PreviewTimelineProjectState,
} from './damage-analysis-types';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];
type DocumentActor = DamageCalculatorDocument['project']['candidate']['actors'][number];

export interface UseAnalysisFormulaViewOptions {
  account: ReturnType<typeof useAccountStore>;
  isTimelineSource: ComputedRef<boolean>;
  timelineScope: Ref<TimelineAnalysisScope>;
  timelineRecordIds: ComputedRef<string[]>;
  activeTimeRange: ComputedRef<TimelineTimeRange | null>;
  timelineTargetSignature: ComputedRef<string>;
  currentTimelineTargetKey: ComputedRef<string>;
  axisStore: ComputedRef<ReturnType<typeof useAxisWorkspaceStore> | undefined>;
  axisProject: ComputedRef<Project | undefined>;
  axisResult: ComputedRef<EvaluationResult | undefined>;
  effectiveTimelineProject: ComputedRef<Project | undefined>;
  effectiveTimelineResult: ComputedRef<EvaluationResult | undefined>;
  timelineSingleRecord: ComputedRef<DocumentTimelineRecord | undefined>;
  liveSnapshot: ComputedRef<CalculatorSessionSnapshot | undefined>;
  loadedSaved: ShallowRef<LoadedSavedDamageState | undefined>;
  loadingSaved: Ref<boolean>;
  previewCandidate: ShallowRef<PreviewCandidateState | undefined>;
  previewTimelineProject: ShallowRef<PreviewTimelineProjectState | undefined>;
  effectiveDisplayDocument: ComputedRef<DamageCalculatorDocument | undefined>;
  activeRecord: ComputedRef<DocumentTimelineRecord | undefined>;
  activeActor: ComputedRef<DocumentActor | undefined>;
  activeHitOwner: ComputedRef<DocumentActor | undefined>;
  activeStandalone: ComputedRef<DocumentTimelineRecord['reactionEvent']>;
  localWorking: Ref<boolean>;
  localCriticalResult: ShallowRef<AxisResponse['result'] | undefined>;
  localExpectedResult: ShallowRef<AxisResponse['result'] | undefined>;
  analysisLoading: Ref<boolean>;
  analysisResult: ShallowRef<VisualizationAnalysisResult | null>;
  analyzedTimelineKey: Ref<string>;
}

/**
 * Derive formula trees, buff lists, single-hit diagnostics, timeline damage summaries,
 * display values, and expected-crit timeline snapshot caching for the analysis page.
 */
export function useAnalysisFormulaView(options: UseAnalysisFormulaViewOptions) {
  const {
    account,
    isTimelineSource,
    timelineScope,
    timelineRecordIds,
    activeTimeRange,
    timelineTargetSignature,
    currentTimelineTargetKey,
    axisStore,
    axisProject,
    axisResult,
    effectiveTimelineProject,
    effectiveTimelineResult,
    timelineSingleRecord,
    liveSnapshot,
    loadedSaved,
    loadingSaved,
    previewCandidate,
    previewTimelineProject,
    effectiveDisplayDocument,
    activeRecord,
    activeActor,
    activeHitOwner,
    activeStandalone,
    localWorking,
    localCriticalResult,
    localExpectedResult,
    analysisLoading,
    analysisResult,
    analyzedTimelineKey,
  } = options;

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

  function selectInspectedHit(recordId: string | null) {
    inspectedHitId.value = inspectedHitId.value === recordId ? null : recordId;
  }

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

  return {
    timelineSummary,
    inspectedHitId,
    inspectedHitFormulaTree,
    selectInspectedHit,
    clearExpectedTimelineCache,
    activeWorking,
    activeCriticalPoint,
    activeCriticalDisplayValue,
    activeExpectedDisplayValue,
    baselineExpectedDamage,
    artifacts,
    activeDamageVisual,
    formulaTree,
  };
}
