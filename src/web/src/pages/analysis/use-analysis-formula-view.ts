import { computed, ref, watch } from 'vue';
import { evaluateTimeline } from '@leyline/engine';
import { findBuildHit, type EvaluationResult, type Project } from '@leyline/schema';
import { teamArtifactEntries } from '../../domain/account/team-members';
import { calculatorIntervals, emptyDamageRequest, resolveDamagePresentation } from '../../domain/calculator';
import { calculatorBuffChoices } from '../../domain/calculator/buffs';
import { buildDamageFormulaTree } from '../../domain/calculator/factors';
import {
  buildTimelineDamageDiagnosis,
  buildTimelineRecordFormulaTree,
  summarizeTimelineDamageSelection,
} from '../../domain/timeline';
import {
  forceExpectedCritProject,
  recordNeedsExpectedReeval,
  resolveCalculatorVisual,
} from './analysis-target-derivation';
import type { AnalysisPageSession, AnalysisTargetContext } from './damage-analysis-types';

export interface UseAnalysisFormulaViewOptions {
  session: AnalysisPageSession;
  target: AnalysisTargetContext;
}

interface ExpectedTimelineCache {
  project: Project;
  signature: string;
  recordIdsKey: string;
  expectedProject: Project;
  expectedResult: EvaluationResult;
}

/**
 * Derive formula trees, buff lists, single-hit diagnostics, timeline damage summaries,
 * display values, and expected-crit timeline snapshot caching for the analysis page.
 */
export function useAnalysisFormulaView({ session, target }: UseAnalysisFormulaViewOptions) {
  const { account } = session.stores;
  const { preview } = session.ui;
  const { calc, viz } = session.services;
  const { timeline, project: proj, saved, active } = target;

  let cachedExpectedTimeline: ExpectedTimelineCache | null = null;
  const clearExpectedTimelineCache = () => { cachedExpectedTimeline = null; };

  const baseTimelineSummary = computed(() => {
    const project = proj.axisProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, proj.axisResult.value, timeline.recordIds.value, {
      timeRange: timeline.scope.value === 'time-range' ? timeline.activeTimeRange.value : null,
    });
  });

  const timelineSummary = computed(() => {
    if (!preview.timelineProject.value) return baseTimelineSummary.value;
    const project = proj.effectiveProject.value;
    if (!project) return null;
    return summarizeTimelineDamageSelection(project, proj.effectiveResult.value, timeline.recordIds.value, {
      timeRange: timeline.scope.value === 'time-range' ? timeline.activeTimeRange.value : null,
    });
  });

  const timelineSingleDiagnosis = computed(() => {
    const project = proj.effectiveProject.value;
    const record = proj.singleRecord.value;
    if (!project || !record) return null;
    const point = proj.effectiveResult.value?.points.find(entry => entry.id === record.id);
    return buildTimelineDamageDiagnosis(project, proj.effectiveResult.value, record, point);
  });

  const inspectedHitId = ref<string | null>(null);
  watch(timeline.recordIds, ids => {
    if (inspectedHitId.value && !ids.includes(inspectedHitId.value)) inspectedHitId.value = null;
  });

  function resolveExpectedTimelineSnapshot(project: Project, recordIds: readonly string[]) {
    const signature = preview.timelineProject.value?.project === project
      ? `preview:${preview.timelineProject.value.candidate.key}`
      : timeline.targetSignature.value;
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
    cachedExpectedTimeline = { project, signature, recordIdsKey, expectedProject, expectedResult };
    return { expectedProject, expectedResult };
  }

  function buildExpectedFormulaTree(project: Project, recordId: string, scopeIds: readonly string[]) {
    const { expectedProject, expectedResult } = resolveExpectedTimelineSnapshot(project, scopeIds);
    const expectedRecord = expectedProject.timeline.find(entry => entry.id === recordId);
    if (!expectedRecord) return null;
    const expectedPoint = expectedResult.points.find(entry => entry.id === recordId);
    return buildTimelineRecordFormulaTree(expectedProject, expectedRecord, expectedPoint);
  }

  const inspectedHitFormulaTree = computed(() => {
    if (!timeline.isTimelineSource.value || timeline.recordIds.value.length <= 1 || !inspectedHitId.value) return null;
    const project = proj.effectiveProject.value;
    const record = project?.timeline.find(entry => entry.id === inspectedHitId.value);
    if (!project || !record) return null;
    if (recordNeedsExpectedReeval(project, record)) {
      return buildExpectedFormulaTree(project, record.id, timeline.recordIds.value);
    }
    const point = proj.effectiveResult.value?.points.find(entry => entry.id === record.id);
    return buildTimelineRecordFormulaTree(project, record, point);
  });

  const selectInspectedHit = (recordId: string | null) => {
    inspectedHitId.value = inspectedHitId.value === recordId ? null : recordId;
  };

  const activeWorking = computed(() => {
    if (timeline.isTimelineSource.value) return proj.axisStore.value?.runState === '计算中' || viz.loading.value;
    return preview.candidate.value || saved.loadedSaved.value
      ? (saved.loadingSaved.value || calc.working.value)
      : (saved.liveSnapshot.value?.working ?? false);
  });

  const findLocalPoint = (source: typeof calc.criticalResult.value) => {
    const localDoc = preview.candidate.value?.document ?? saved.loadedSaved.value?.document;
    if (!localDoc) return undefined;
    return localDoc.recordId ? source?.points.find(entry => entry.id === localDoc.recordId) : undefined;
  };

  const activeCriticalPoint = computed(() =>
    preview.candidate.value || saved.loadedSaved.value
      ? findLocalPoint(calc.criticalResult.value)
      : saved.liveSnapshot.value?.criticalPoint,
  );
  const activeExpectedPoint = computed(() =>
    preview.candidate.value || saved.loadedSaved.value
      ? findLocalPoint(calc.expectedResult.value)
      : saved.liveSnapshot.value?.expectedPoint,
  );

  const activeCriticalDisplayValue = computed(() =>
    timeline.isTimelineSource.value
      ? (timelineSingleDiagnosis.value?.criticalDamage ?? null)
      : (activeCriticalPoint.value?.value ?? null),
  );

  const activeExpectedDisplayValue = computed(() => {
    if (timeline.isTimelineSource.value) {
      if (timelineSingleDiagnosis.value?.expectedDamage != null) return timelineSingleDiagnosis.value.expectedDamage;
      if (
        viz.result.value?.totalExpectedDamage != null
        && viz.analyzedTimelineKey.value
        && viz.analyzedTimelineKey.value === timeline.targetKey.value
      ) {
        return viz.result.value.totalExpectedDamage;
      }
      return timelineSummary.value && timelineSummary.value.knownCount > 0 ? timelineSummary.value.totalExpectedDamage : null;
    }
    return activeExpectedPoint.value?.value ?? preview.candidate.value?.candidate.expectedDamage ?? null;
  });

  const baselineExpectedDamage = computed(() => {
    if (timeline.isTimelineSource.value) {
      return baseTimelineSummary.value && baseTimelineSummary.value.knownCount > 0
        ? baseTimelineSummary.value.totalExpectedDamage
        : null;
    }
    const doc = saved.loadedSaved.value?.document;
    if (doc?.recordId) return calc.expectedResult.value?.points.find(entry => entry.id === doc.recordId)?.value ?? null;
    return saved.liveSnapshot.value?.expectedPoint?.value ?? null;
  });

  const entries = computed(() => teamArtifactEntries(active.actor.value?.build, account.account));
  const artifacts = computed(() =>
    preview.candidate.value ? [...preview.candidate.value.candidate.pieces] : entries.value.flatMap(entry => (entry.item ? [entry.item] : [])),
  );

  const activeDamageRequest = computed(() => active.record.value?.damage ?? emptyDamageRequest());
  const activeSelectedBinding = computed(() =>
    !active.standalone.value ? findBuildHit(active.hitOwner.value?.build, activeDamageRequest.value.hit) : undefined,
  );
  const activeGuaranteedCrit = computed(() => !active.standalone.value && activeSelectedBinding.value?.hit.critical === 'always');

  const documentBuffs = computed(() => {
    const doc = active.displayDocument.value;
    const owner = active.hitOwner.value;
    if (!doc || !owner) return [];
    const timeMs = active.record.value?.timeMs ?? 0;
    const intervals = calculatorIntervals(doc.project, owner.id, timeMs, active.record.value?.id);
    return calculatorBuffChoices(doc.project, owner.id, activeDamageRequest.value, timeMs, active.record.value?.id, intervals);
  });
  const activeBuffs = computed(() =>
    preview.candidate.value || saved.loadedSaved.value ? documentBuffs.value : (saved.liveSnapshot.value?.buffs ?? []),
  );

  const activeDamageVisual = computed(() => {
    if (timeline.isTimelineSource.value) {
      if (!proj.singleRecord.value || !timelineSingleDiagnosis.value) return undefined;
      const point = proj.effectiveResult.value?.points.find(entry => entry.id === proj.singleRecord.value!.id);
      return resolveDamagePresentation({
        element: timelineSingleDiagnosis.value.hitElement,
        reaction: proj.singleRecord.value.damage?.reaction,
        real: point?.real,
        standalone: timelineSingleDiagnosis.value.standalone,
      });
    }
    return resolveCalculatorVisual(
      active.displayDocument.value,
      active.record.value,
      active.hitOwner.value,
      activeDamageRequest.value,
      activeSelectedBinding.value,
      active.standalone.value,
      activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real,
    );
  });

  const formulaTree = computed(() => {
    if (timeline.isTimelineSource.value) {
      const project = proj.effectiveProject.value;
      const record = proj.singleRecord.value;
      if (!project || !record) return null;
      if (recordNeedsExpectedReeval(project, record)) return buildExpectedFormulaTree(project, record.id, [record.id]);
      return timelineSingleDiagnosis.value?.formulaTree ?? null;
    }
    const real = activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real;
    const doc = active.displayDocument.value;
    if (!real || !doc) return null;
    return buildDamageFormulaTree({
      real,
      expected: activeExpectedPoint.value?.real,
      damage: activeDamageRequest.value,
      buffs: [...activeBuffs.value],
      guaranteedCrit: activeGuaranteedCrit.value,
      build: active.hitOwner.value?.build,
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
