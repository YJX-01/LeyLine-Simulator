import { evaluateTimeline } from '@leyline/engine';
import type { EvaluationResult, Project } from '@leyline/schema';
import { computed, ref, shallowRef, type Ref } from 'vue';
import { matchesAxisTask, pendingAxisResult, type AxisRequest, type AxisResponse } from '../domain/workbench/axis-task';
import { cloneProjectShallowHeavy } from './axis-workspace-signature';

export function createAxisWorkerController(deps: {
  project: Ref<Project>;
  error: Ref<string>;
  getSession: () => number;
  getRevision: () => number;
}) {
  const workerEnabled = typeof Worker !== 'undefined';
  const workerResult = shallowRef(pendingAxisResult());
  const lastEvaluatedResult = shallowRef<EvaluationResult | null>(null);
  const runState = ref('尚未计算');
  let lastEvaluatedProjectId = '';
  let taskId = 0;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let currentRequest: AxisRequest | undefined;

  const result = computed(() => workerEnabled ? workerResult.value : evaluateTimeline(deps.project.value));
  const projectionResult = computed<EvaluationResult>(() => {
    if (!workerEnabled) return result.value;
    if (runState.value === '计算中' && lastEvaluatedResult.value && lastEvaluatedProjectId === deps.project.value.id) {
      return lastEvaluatedResult.value;
    }
    return workerResult.value;
  });

  function terminate(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    currentRequest = undefined;
    worker?.terminate();
    worker = undefined;
  }

  function resetEvaluationCache(): void {
    lastEvaluatedResult.value = null;
    lastEvaluatedProjectId = '';
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    const active = new Worker(new URL('../workers/axis.worker.ts', import.meta.url), { type: 'module' });
    active.onmessage = (event: MessageEvent<AxisResponse>) => {
      if (worker !== active || !currentRequest || !matchesAxisTask(event.data, currentRequest)) return;
      workerResult.value = event.data.result;
      lastEvaluatedResult.value = event.data.result;
      lastEvaluatedProjectId = deps.project.value.id;
      runState.value = '计算完成';
      currentRequest = undefined;
    };
    active.onerror = () => {
      if (worker !== active) return;
      terminate();
      runState.value = '计算失败';
      deps.error.value = '计算进程未能完成，请重新计算。当前编辑内容已保留。';
    };
    worker = active;
    return active;
  }

  function run(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (currentRequest !== undefined) terminate();
    if (!workerEnabled) {
      runState.value = '计算完成';
      return;
    }
    workerResult.value = pendingAxisResult();
    runState.value = '计算中';
    timer = setTimeout(() => {
      timer = undefined;
      const request: AxisRequest = {
        taskId: ++taskId,
        session: deps.getSession(),
        revision: deps.getRevision(),
        project: cloneProjectShallowHeavy(deps.project.value),
      };
      currentRequest = request;
      try {
        const active = ensureWorker();
        active.postMessage(request);
      } catch {
        terminate();
        runState.value = '计算失败';
        deps.error.value = '无法启动计算进程，请重新计算。当前编辑内容已保留。';
      }
    }, 0);
  }

  function cancelRun(): void {
    terminate();
    workerResult.value = pendingAxisResult();
    resetEvaluationCache();
    runState.value = '已取消';
  }

  return {
    result,
    projectionResult,
    runState,
    run,
    cancelRun,
    terminate,
    resetEvaluationCache,
    dispose: terminate,
  };
}
