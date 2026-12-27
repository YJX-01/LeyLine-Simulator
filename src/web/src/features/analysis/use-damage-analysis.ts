import { toRaw } from 'vue';
import type {
  AnalysisTargetSpec,
  DamageAnalysisWorkflowResult,
  MarginalStatKey,
  RollTierMode,
} from '@leyline/engine';
import type { DamageCalculatorDocument } from '@leyline/schema';
import { createAnalysisWorkerSession } from '../../entities/project/analysis/use-analysis-worker';
import { unwrapReactivePlain } from '../../shared/lib/clone-reactive';
import { tierValues } from '../../entities/account/model/artifacts';
import type {
  AnalysisFeatureWorkerRequest,
  AnalysisFeatureWorkerResponse,
  VisualizationOptions,
} from './types';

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

interface UseDamageAnalysisOptions {
  createWorker?: () => Worker;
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
