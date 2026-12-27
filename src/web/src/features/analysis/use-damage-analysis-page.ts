import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef, toRaw, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import {
  calculatorIntervals,
  evaluateTimeline,
  forceExpectedCritProject,
  type AnalysisTargetSpec,
  type DamageAnalysisWorkflowResult,
  type MarginalStatKey,
  type RollTierMode,
} from '@leyline/engine';
import type { DamageCalculatorDocument, EvaluationResult, Project } from '@leyline/schema';
import { useAnalysisTargetContext } from '../../entities/project/analysis/use-analysis-target-context';
import { createAnalysisWorkerSession } from '../../entities/project/analysis/use-analysis-worker';
import {
  collectEquippedByOthersIds,
  collectEquippedOutsideTeamIds,
  recordNeedsExpectedReeval,
} from '../../entities/project/analysis/target-derivation';
import type {
  TimelineAnalysisScope,
  TimelineAnalysisTimeRange,
} from '../../entities/project/analysis/types';
import { unwrapReactivePlain } from '../../shared/lib/clone-reactive';
import { tierValues } from '../../entities/account/model/artifacts';
import { buildDamageFormulaTree, calculatorBuffChoices } from '../../entities/combat';
import { buildTimelineRecordFormulaTree } from '../../entities/project/timeline';
import { useArtifactCombinationsStore } from '../../entities/account/stores/artifact-combinations';
import type {
  AnalysisFeatureWorkerRequest,
  AnalysisFeatureWorkerResponse,
  VisualizationOptions,
} from './types';
import {
  useAnalysisCandidateActions,
  type ActionFeedback,
  type AnalysisViewMode,
  type PreviewCandidateState,
  type PreviewTimelineProjectState,
} from './use-analysis-candidate-actions';

export type { AnalysisViewMode };

interface UseDamageAnalysisPageOptions {
  initialMode?: AnalysisViewMode;
  getMode?: () => AnalysisViewMode;
  onShowVisualization?: () => void;
}

interface UseDamageAnalysisOptions {
  createWorker?: () => Worker;
}

interface ExpectedTimelineCache {
  project: Project;
  signature: string;
  recordIdsKey: string;
  expectedProject: Project;
  expectedResult: EvaluationResult;
}

const MARGINAL_STAT_KEYS: readonly MarginalStatKey[] = [
  'critRate',
  'critDamage',
  'attackPercent',
  'hpPercent',
  'defensePercent',
  'elementalMastery',
  'energyRecharge',
  'attack',
  'hp',
  'defense',
];

function buildTimelineTargetKey(input: {
  projectId: string;
  axisSig: string;
  previewKey: string;
  scope: TimelineAnalysisScope;
  activeTimeRange: TimelineAnalysisTimeRange | null;
  recordIds: readonly string[];
}): string {
  return JSON.stringify({
    projectId: input.projectId,
    axisSig: input.axisSig,
    previewKey: input.previewKey,
    scope: input.scope,
    startMs: input.scope === 'time-range' ? (input.activeTimeRange?.startMs ?? null) : null,
    endMs: input.scope === 'time-range' ? (input.activeTimeRange?.endMs ?? null) : null,
    recordIds: input.recordIds,
  });
}

function resolveFavoriteLevelsMap(
  artifactIds: readonly string[],
  getFavoriteLevel: (artifactId: string) => number,
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const id of artifactIds) {
    const level = getFavoriteLevel(id);
    if (level > 0) map[id] = level;
  }
  return map;
}

/** Compute 5-star substat roll step sizes from `artifact-rolls` display data for `average` or `max` tier. */
export function buildRollSteps(tier: RollTierMode): Partial<Record<MarginalStatKey, number>> {
  const steps: Partial<Record<MarginalStatKey, number>> = {};
  for (const stat of MARGINAL_STAT_KEYS) {
    const tiers = tierValues(stat, 5);
    if (!tiers?.length) continue;
    steps[stat] = tier === 'average'
      ? tiers.reduce((sum, value) => sum + value, 0) / tiers.length
      : Math.max(...tiers);
  }
  return steps;
}

/** Manage warm-worker damage visualization execution with superseding cancellation and proxy-safe serialization. */
export function useDamageAnalysis(options?: UseDamageAnalysisOptions) {
  const session = createAnalysisWorkerSession<
    Extract<AnalysisFeatureWorkerRequest, { kind: 'visualize' }>,
    DamageAnalysisWorkflowResult,
    unknown,
    Extract<AnalysisFeatureWorkerResponse, { kind: 'visualize' }>
  >({
    createWorker: options?.createWorker,
    extractResult: event => (event.kind === 'visualize'
      ? { matched: true, result: event.result, error: event.error }
      : { matched: false }),
    workerErrorMessage: '分析进程未完成，请重新计算。',
    missingResultMessage: '伤害可视化分析未返回结果。',
  });

  /** Run visualization analysis in the worker, superseding any earlier in-flight run. */
  function analyze(
    input: DamageCalculatorDocument | AnalysisTargetSpec,
    visualizationOptions: VisualizationOptions,
  ): Promise<DamageAnalysisWorkflowResult | null> {
    const taskId = session.nextTask();
    let serializedDocument: DamageCalculatorDocument | undefined;
    let serializedTarget: AnalysisTargetSpec | undefined;
    let serializedOptions: VisualizationOptions;
    try {
      if ('kind' in input) serializedDocument = unwrapReactivePlain(input);
      else serializedTarget = unwrapReactivePlain(input);
      const rawOptions = toRaw(visualizationOptions);
      const rollSteps = rawOptions.rollSteps
        ? unwrapReactivePlain(rawOptions.rollSteps)
        : buildRollSteps(rawOptions.tier);
      serializedOptions = {
        tier: rawOptions.tier,
        critMode: rawOptions.critMode,
        ...(rawOptions.maxSteps !== undefined ? { maxSteps: rawOptions.maxSteps } : {}),
        rollSteps,
      };
    } catch (cause) {
      session.failTask(taskId, cause instanceof Error ? cause.message : '分析输入序列化失败。');
      return Promise.resolve(null);
    }

    return session.dispatch(taskId, {
      taskId,
      kind: 'visualize',
      ...(serializedDocument ? { document: serializedDocument } : {}),
      ...(serializedTarget ? { target: serializedTarget } : {}),
      options: serializedOptions,
    });
  }

  return {
    loading: session.running,
    error: session.error,
    result: session.result,
    analyze,
    invalidate: session.resetSession,
    dispose: session.dispose,
  };
}

function bindVisualizationSync(input: {
  target: {
    context: ReturnType<typeof useAnalysisTargetContext>;
    activeTimelineTarget: ComputedRef<AnalysisTargetSpec | undefined>;
    timelineTargetKey: ComputedRef<string>;
  };
  controls: {
    isPageActive: Ref<boolean>;
    resolveMode: () => AnalysisViewMode;
    rollTier: Ref<RollTierMode>;
    critMode: Ref<'expected' | 'critical'>;
  };
  worker: {
    session: ReturnType<typeof useDamageAnalysis>;
    analyzedTimelineKey: Ref<string>;
    keyState: { get: () => string; set: (key: string) => void };
  };
  callbacks: {
    clearPreview: () => void;
    clearMatch: () => void;
    resetVisualization: () => void;
  };
}): void {
  const { context: target, activeTimelineTarget, timelineTargetKey } = input.target;
  const { isPageActive, resolveMode, rollTier, critMode } = input.controls;
  const { session: analysisWorker, analyzedTimelineKey, keyState } = input.worker;
  const { clearPreview, clearMatch, resetVisualization } = input.callbacks;

  watch(timelineTargetKey, (next, prev) => {
    if (next !== prev && (!isPageActive.value || resolveMode() !== 'visualization')) resetVisualization();
  });

  watch(
    [
      isPageActive,
      resolveMode,
      target.isTimelineSource,
      target.displayDocument,
      target.activeSelectedLabel,
      activeTimelineTarget,
      () => target.axisStore.value?.currentSignature,
      rollTier,
      critMode,
    ],
    ([isActive, mode, timelineMode, doc, label, timelineTarget, _axisSig, tier, crit]) => {
      if (target.account.account.id !== target.ownerAccountId) return;
      if (timelineMode) {
        if (!timelineTarget) {
          resetVisualization();
          return;
        }
        if (!isActive || mode !== 'visualization') {
          if (analysisWorker.loading.value) resetVisualization();
          return;
        }
        const targetKey = timelineTargetKey.value;
        const key = JSON.stringify({ targetKey, tier });
        if (key === keyState.get() && (analysisWorker.result.value || analysisWorker.loading.value)) return;
        keyState.set(key);
        analyzedTimelineKey.value = '';
        void analysisWorker.analyze(timelineTarget, { tier, critMode: 'expected' }).then(res => {
          if (res && keyState.get() === key && timelineTargetKey.value === targetKey) {
            analyzedTimelineKey.value = targetKey;
          }
        });
        return;
      }
      if (!doc?.recordId || !label) {
        resetVisualization();
        return;
      }
      if (!isActive || mode !== 'visualization') {
        if (analysisWorker.loading.value) resetVisualization();
        return;
      }
      const key = JSON.stringify({ doc, tier, critMode: crit });
      if (key === keyState.get() && (analysisWorker.result.value || analysisWorker.loading.value)) return;
      keyState.set(key);
      analyzedTimelineKey.value = '';
      void analysisWorker.analyze(doc, { tier, critMode: crit });
    },
    { immediate: true },
  );

  watch(
    () => target.axisStore.value?.currentSignature,
    () => {
      clearPreview();
      if (!isPageActive.value || resolveMode() !== 'visualization') resetVisualization();
      else clearMatch();
    },
  );
}

function createAnalysisFormulaView(
  target: ReturnType<typeof useAnalysisTargetContext>,
  previewCandidate: ShallowRef<PreviewCandidateState | undefined>,
  previewTimelineProject: ShallowRef<PreviewTimelineProjectState | undefined>,
) {
  let cachedExpectedTimeline: ExpectedTimelineCache | null = null;
  const clearExpectedTimelineCache = () => { cachedExpectedTimeline = null; };

  const inspectedHitId = ref<string | null>(null);
  watch(target.timelineRecordIds, ids => {
    if (inspectedHitId.value && !ids.includes(inspectedHitId.value)) inspectedHitId.value = null;
  });

  function resolveExpectedTimelineSnapshot(project: Project, recordIds: readonly string[]) {
    const signature = previewTimelineProject.value?.project === project
      ? `preview:${previewTimelineProject.value.candidate.key}`
      : target.timelineTargetSignature.value;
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
    if (!target.isTimelineSource.value || target.timelineRecordIds.value.length <= 1 || !inspectedHitId.value) return null;
    const project = target.effectiveTimelineProject.value;
    const record = project?.timeline.find(entry => entry.id === inspectedHitId.value);
    if (!project || !record) return null;
    if (recordNeedsExpectedReeval(project, record)) {
      return buildExpectedFormulaTree(project, record.id, target.timelineRecordIds.value);
    }
    const point = target.effectiveTimelineResult.value?.points.find(entry => entry.id === record.id);
    return buildTimelineRecordFormulaTree(project, record, point);
  });

  const selectInspectedHit = (recordId: string | null) => {
    inspectedHitId.value = inspectedHitId.value === recordId ? null : recordId;
  };

  const activeGuaranteedCrit = computed(() =>
    !target.effectiveStandalone.value && target.activeSelectedBinding.value?.hit.critical === 'always',
  );
  const documentBuffs = computed(() => {
    const doc = target.displayDocument.value;
    const owner = target.displayActors.value.hitOwner;
    if (!doc || !owner) return [];
    const timeMs = target.displayActors.value.record?.timeMs ?? 0;
    const intervals = calculatorIntervals(doc.project, owner.id, timeMs, target.displayActors.value.record?.id);
    return calculatorBuffChoices(
      doc.project,
      owner.id,
      target.activeDamageRequest.value,
      timeMs,
      target.displayActors.value.record?.id,
      intervals,
    );
  });
  const activeBuffs = computed(() =>
    previewCandidate.value || target.loadedSaved.value
      ? documentBuffs.value
      : (target.liveSnapshot.value?.buffs ?? []),
  );

  const formulaTree = computed(() => {
    if (target.isTimelineSource.value) {
      const project = target.effectiveTimelineProject.value;
      const record = target.effectiveSingleRecord.value;
      if (!project || !record) return null;
      if (recordNeedsExpectedReeval(project, record)) return buildExpectedFormulaTree(project, record.id, [record.id]);
      const point = target.effectiveTimelineResult.value?.points.find(entry => entry.id === record.id);
      return buildTimelineRecordFormulaTree(project, record, point);
    }
    const real = target.activeCriticalPoint.value?.real ?? target.activeExpectedPoint.value?.real;
    const doc = target.displayDocument.value;
    if (!real || !doc) return null;
    return buildDamageFormulaTree({
      real,
      expected: target.activeExpectedPoint.value?.real,
      damage: target.activeDamageRequest.value,
      buffs: [...activeBuffs.value],
      guaranteedCrit: activeGuaranteedCrit.value,
      build: target.displayActors.value.hitOwner?.build,
      actors: doc.project.candidate.actors,
    });
  });

  return {
    inspectedHitId,
    inspectedHitFormulaTree,
    selectInspectedHit,
    clearExpectedTimelineCache,
    formulaTree,
  };
}

/** Coordinate shared target context, candidate previews, visualization worker, formula trees, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const combinations = useArtifactCombinationsStore();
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
  let readTimelineTargetKey = () => '';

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

  const target = useAnalysisTargetContext(scopedAccountId, {
    consumeTimelineHandoff: true,
    onTargetReset: () => {
      clearPreview();
      actionFeedback.value = undefined;
      resetVisualization();
    },
    preview: {
      candidateDocument: computed(() => previewCandidate.value?.document),
      candidatePieces: computed(() => previewCandidate.value?.candidate.pieces),
      candidateExpectedDamage: computed(() => previewCandidate.value?.candidate.expectedDamage),
      timelineProject: computed(() => previewTimelineProject.value?.project),
      timelineResult: computed(() => previewTimelineProject.value?.evalResult),
      extraWorking: computed(() => analysisWorker.loading.value),
      overrideTimelineExpectedDamage: computed(() => {
        const total = analysisWorker.result.value?.totalExpectedDamage;
        const targetKey = readTimelineTargetKey();
        return total != null && analyzedTimelineKey.value && analyzedTimelineKey.value === targetKey
          ? total
          : undefined;
      }),
    },
  });

  watch(() => target.timelineRecordIds.value.join(','), (next, prev) => {
    if (next !== prev) clearPreview();
  });

  const activeTimelineTarget = computed<AnalysisTargetSpec | undefined>(() => {
    const base = target.activeTimelineOptimizeTarget.value;
    if (!base) return undefined;
    const previewProj = previewTimelineProject.value;
    return previewProj
      ? { source: 'timeline', project: previewProj.project, baseline: base.project, recordIds: base.recordIds }
      : base;
  });
  const currentTimelineTargetKey = computed(() => {
    const timelineTarget = activeTimelineTarget.value;
    if (!target.isTimelineSource.value || !timelineTarget) return '';
    return buildTimelineTargetKey({
      projectId: timelineTarget.project.id,
      axisSig: target.timelineTargetSignature.value,
      previewKey: previewTimelineProject.value?.candidate.key ?? '',
      scope: target.timelineScope.value,
      activeTimeRange: target.activeTimeRange.value,
      recordIds: timelineTarget.recordIds,
    });
  });
  readTimelineTargetKey = () => currentTimelineTargetKey.value;

  const activePreviewCandidate = computed(() =>
    target.isTimelineSource.value ? previewTimelineProject.value?.candidate : previewCandidate.value?.candidate,
  );
  const equippedByOthersIds = computed(() =>
    target.isTimelineSource.value
      ? collectEquippedOutsideTeamIds(target.account.account.characters, target.axisProject.value)
      : collectEquippedByOthersIds(
        target.account.account.characters,
        target.activeAccountCharacter.value?.id,
        target.baseActor.value?.build?.character.id,
      ),
  );
  const timelineArtifactMain = computed(() =>
    target.axisProject.value?.candidate.actors.find(entry => entry.build)?.build?.artifactMain,
  );
  const favoriteLevelsMap = computed(() =>
    resolveFavoriteLevelsMap(
      target.account.account.artifacts.map(item => item.id),
      id => combinations.artifactFavoriteLevel(target.account.account.id, id),
    ),
  );
  const favoriteIds = computed(() => Object.keys(favoriteLevelsMap.value));

  const formula = createAnalysisFormulaView(target, previewCandidate, previewTimelineProject);
  clearExpectedTimelineCache = formula.clearExpectedTimelineCache;

  const candidateActions = useAnalysisCandidateActions({
    target,
    viewMode,
    feedback: actionFeedback,
    preview: {
      candidate: previewCandidate,
      timelineProject: previewTimelineProject,
      clear: clearPreview,
      nextToken: () => ++previewRequest,
      isCurrentToken: token => token === previewRequest,
    },
    viz: {
      clearMatch: clearVisualizationMatch,
      reset: resetVisualization,
    },
    onShowVisualization: options?.onShowVisualization,
  });

  bindVisualizationSync({
    target: {
      context: target,
      activeTimelineTarget,
      timelineTargetKey: currentTimelineTargetKey,
    },
    controls: {
      isPageActive,
      resolveMode: () => options?.getMode?.() ?? viewMode.value,
      rollTier,
      critMode: analysisCritMode,
    },
    worker: {
      session: analysisWorker,
      analyzedTimelineKey,
      keyState: {
        get: () => lastAnalyzedKey,
        set: key => { lastAnalyzedKey = key; },
      },
    },
    callbacks: {
      clearPreview,
      clearMatch: clearVisualizationMatch,
      resetVisualization,
    },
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
    ...target,
    ...formula,
    ...candidateActions,
    viewMode,
    rollTier,
    analysisCritMode,
    analysisLoading: analysisWorker.loading,
    analysisError: analysisWorker.error,
    analysisResult: analysisWorker.result,
    previewCandidate,
    activePreviewCandidate,
    timelineArtifactMain,
    actionFeedback,
    equippedByOthersIds,
    favoriteLevelsMap,
    favoriteIds,
  };
}
