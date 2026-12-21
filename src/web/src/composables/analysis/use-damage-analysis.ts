import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, toRaw } from 'vue';
import type { MarginalStatKey, RollTierMode } from '@leyline/engine';
import type { DamageCalculatorDocument } from '@leyline/schema';
import { tierValues } from '../../domain/account/artifact-rolls';
import type {
  VisualizationAnalysisResult,
  VisualizationOptions,
  VisualizationTargetInput,
} from '../../domain/analysis/types';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../domain/analysis/worker-protocol';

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

export interface UseDamageAnalysisOptions {
  createWorker?: () => Worker;
}

/** Manage warm-worker damage visualization execution with superseding cancellation and proxy-safe serialization. */
export function useDamageAnalysis(options?: UseDamageAnalysisOptions) {
  const createWorker = options?.createWorker
    ?? (() => new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), { type: 'module' }));

  const loading = ref(false);
  const error = ref('');
  const result = shallowRef<VisualizationAnalysisResult | null>(null);

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeTaskId = 0;
  let pendingResolve: ((value: VisualizationAnalysisResult | null) => void) | undefined;

  function resolvePending(value: VisualizationAnalysisResult | null) {
    const finish = pendingResolve;
    pendingResolve = undefined;
    finish?.(value);
  }

  function terminateWorker() {
    activeWorker?.terminate();
    activeWorker = undefined;
    inFlight = false;
    loading.value = false;
  }

  /** Clear visualization state, advance task token, and terminate any running worker. */
  function invalidate() {
    activeTaskId++;
    if (inFlight) terminateWorker();
    else loading.value = false;
    error.value = '';
    result.value = null;
    resolvePending(null);
  }

  /** Terminate the worker and cancel any pending analysis promise. */
  function dispose() {
    activeTaskId++;
    terminateWorker();
    resolvePending(null);
  }

  /** Run visualization analysis in the worker, superseding any earlier in-flight run. */
  function analyze(
    input: DamageCalculatorDocument | VisualizationTargetInput,
    visualizationOptions: VisualizationOptions,
  ): Promise<VisualizationAnalysisResult | null> {
    const taskId = ++activeTaskId;
    if (inFlight) terminateWorker();
    resolvePending(null);

    const isDoc = 'kind' in input && input.kind === 'damage-calculator';
    let serializedDocument: DamageCalculatorDocument | undefined;
    let serializedTarget: VisualizationTargetInput | undefined;
    let serializedOptions: VisualizationOptions;
    try {
      const clonePlain = <T>(value: T): T => {
        const raw = toRaw(value);
        if (raw === null || typeof raw !== 'object') return raw;
        if (Array.isArray(raw)) return raw.map(item => clonePlain(item)) as unknown as T;
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(raw as Record<string, unknown>)) {
          const v = (raw as Record<string, unknown>)[key];
          if (v !== undefined) out[key] = clonePlain(v);
        }
        return out as T;
      };
      if ('kind' in input) {
        serializedDocument = clonePlain(input);
      } else {
        serializedTarget = clonePlain(input);
      }
      const rawOptions = toRaw(visualizationOptions);
      const rollSteps = rawOptions.rollSteps
        ? clonePlain(rawOptions.rollSteps)
        : buildRollSteps(rawOptions.tier);
      serializedOptions = {
        tier: rawOptions.tier,
        critMode: rawOptions.critMode,
        ...(rawOptions.maxSteps !== undefined ? { maxSteps: rawOptions.maxSteps } : {}),
        rollSteps,
      };
    } catch (cause) {
      inFlight = false;
      loading.value = false;
      error.value = cause instanceof Error ? cause.message : '分析输入序列化失败。';
      result.value = null;
      return Promise.resolve(null);
    }

    inFlight = true;
    loading.value = true;
    error.value = '';

    return new Promise<VisualizationAnalysisResult | null>(resolve => {
      pendingResolve = resolve;
      let worker: Worker;
      try {
        worker = activeWorker ?? (activeWorker = createWorker());
      } catch (cause) {
        if (taskId !== activeTaskId) {
          resolve(null);
          return;
        }
        inFlight = false;
        loading.value = false;
        error.value = cause instanceof Error ? cause.message : '无法启动分析进程。';
        result.value = null;
        pendingResolve = undefined;
        resolve(null);
        return;
      }

      worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;
        if (event.data.kind !== 'visualize') return;
        inFlight = false;
        loading.value = false;
        if (event.data.error || !event.data.result) {
          error.value = event.data.error ?? '伤害可视化分析未返回结果。';
          result.value = null;
          resolvePending(null);
          return;
        }
        error.value = '';
        result.value = event.data.result;
        resolvePending(event.data.result);
      };

      worker.onmessageerror = worker.onerror = () => {
        if (activeWorker !== worker || taskId !== activeTaskId) return;
        terminateWorker();
        error.value = '分析进程未完成，请重新计算。';
        result.value = null;
        resolvePending(null);
      };

      const request: AnalysisWorkerRequest = {
        taskId,
        kind: 'visualize',
        ...(serializedDocument ? { document: serializedDocument } : {}),
        ...(serializedTarget ? { target: serializedTarget } : {}),
        options: serializedOptions,
      };
      try {
        worker.postMessage(request);
      } catch (cause) {
        inFlight = false;
        loading.value = false;
        error.value = cause instanceof Error ? cause.message : '分析请求发送失败。';
        result.value = null;
        resolvePending(null);
      }
    });
  }

  if (getCurrentInstance()) onBeforeUnmount(dispose);
  else if (getCurrentScope()) onScopeDispose(dispose);

  return {
    loading,
    error,
    result,
    analyze,
    invalidate,
    dispose,
  };
}
