import { computed, getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef } from 'vue';
import type { AxisResponse, DamageCalculatorDocument, Project, RequiredInput } from '@leyline/schema';
import { calculatorCritProject, calculatorWorkerRequest, prepareCalculatorEvaluationProject } from '../../domain/calculator';

export interface CalculatorEvaluationHooks {
  onMissingPresets: (missing: RequiredInput[]) => Promise<void> | undefined;
  onError: (message: string) => void;
  onException: (cause: unknown) => void;
}

export interface UseCalculatorEvaluationOptions {
  createWorker?: () => Worker;
}

type EvalSlot = 'candidateCritical' | 'candidateExpected' | 'baselineCritical' | 'baselineExpected';

/** Orchestrate warm-worker damage evaluation runs and automatic cancellation on edits. */
export function useCalculatorEvaluation(options?: UseCalculatorEvaluationOptions) {
  const createWorker = options?.createWorker
    ?? (() => new Worker(new URL('../../workers/axis.worker.ts', import.meta.url), { type: 'module' }));

  const working = ref(false);
  const criticalResult = shallowRef<AxisResponse['result']>();
  const expectedResult = shallowRef<AxisResponse['result']>();
  const baselineCriticalResult = shallowRef<AxisResponse['result']>();
  const baselineExpectedResult = shallowRef<AxisResponse['result']>();
  const result = computed(() => criticalResult.value ?? expectedResult.value);

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeRunId = 0;
  let taskId = 0;
  let calculationFinished: Promise<void> | undefined;
  let finishCalculation: (() => void) | undefined;

  function finishRun() {
    inFlight = false;
    working.value = false;
    finishCalculation?.();
    finishCalculation = undefined;
    calculationFinished = undefined;
  }

  function disposeWorker() {
    activeWorker?.terminate();
    activeWorker = undefined;
    finishRun();
  }

  function abortInFlight() {
    activeRunId++;
    if (inFlight) disposeWorker();
    else finishRun();
  }

  function invalidate(options?: { preserveResults?: boolean }) {
    abortInFlight();
    if (options?.preserveResults) return;
    criticalResult.value = undefined;
    expectedResult.value = undefined;
    baselineCriticalResult.value = undefined;
    baselineExpectedResult.value = undefined;
  }

  async function waitForCalculation() {
    while (calculationFinished) await calculationFinished;
  }

  function isCalculating() {
    return Boolean(calculationFinished);
  }

  async function evaluate(next: DamageCalculatorDocument, hooks: CalculatorEvaluationHooks) {
    try {
      if (next.baseline) calculatorWorkerRequest(next, 0);
      const recordId = next.recordId!;
      const candidateBase = prepareCalculatorEvaluationProject(next.project, next.actorId, recordId);
      const baselineBase = next.baseline ? prepareCalculatorEvaluationProject(next.baseline, next.actorId, recordId) : undefined;
      const slots: [EvalSlot, Project][] = [
        ['candidateCritical', calculatorCritProject(candidateBase, recordId, 'critical')],
        ['candidateExpected', calculatorCritProject(candidateBase, recordId, 'expected')],
        ...(baselineBase ? [
          ['baselineCritical', calculatorCritProject(baselineBase, recordId, 'critical')] as [EvalSlot, Project],
          ['baselineExpected', calculatorCritProject(baselineBase, recordId, 'expected')] as [EvalSlot, Project],
        ] : []),
      ];
      abortInFlight();
      inFlight = true;
      working.value = true;
      const runId = ++activeRunId;
      const worker = activeWorker ?? (activeWorker = createWorker());
      calculationFinished = new Promise<void>(resolve => { finishCalculation = resolve; });
      const results = new Map<EvalSlot, AxisResponse['result']>();
      const tasks = new Map<number, EvalSlot[]>();
      const byProject = new Map<Project, EvalSlot[]>();
      for (const [slot, project] of slots) {
        const list = byProject.get(project) ?? [];
        list.push(slot);
        byProject.set(project, list);
      }
      let retry: Promise<void> | undefined;
      function complete() {
        // Clear in-flight state before preset writes trigger synchronous invalidation so the idle worker stays warm.
        inFlight = false;
        const critical = results.get('candidateCritical')!;
        const expected = results.get('candidateExpected')!;
        const incomplete = [critical, expected].flatMap(evaluation => {
          const entry = evaluation.points.find(item => item.id === recordId);
          return entry?.value == null && entry?.real?.structured ? [entry.real.structured] : [];
        });
        const missing = incomplete.flatMap(entry => entry.requiredInputs);
        if (missing.length) {
          retry = hooks.onMissingPresets(missing);
          if (retry) return;
        }
        criticalResult.value = critical;
        expectedResult.value = expected;
        baselineCriticalResult.value = results.get('baselineCritical');
        baselineExpectedResult.value = results.get('baselineExpected');
        finishRun();
      }
      worker.onmessage = (event: MessageEvent<AxisResponse>) => {
        if (activeWorker !== worker || runId !== activeRunId) return;
        if (event.data.error) {
          hooks.onError(event.data.error);
          disposeWorker();
          return;
        }
        try {
          const assigned = tasks.get(event.data.taskId);
          if (!assigned) return;
          for (const slot of assigned) results.set(slot, event.data.result);
          if (results.size === slots.length) complete();
        } catch (cause) {
          disposeWorker();
          hooks.onException(cause);
        }
      };
      worker.onmessageerror = worker.onerror = () => {
        if (activeWorker === worker) {
          disposeWorker();
          hooks.onError('计算进程未完成，请重新计算。');
        }
      };
      for (const [project, assigned] of byProject) {
        const id = ++taskId;
        tasks.set(id, assigned);
        worker.postMessage({ taskId: id, session: 1, revision: id, project });
      }
      await calculationFinished;
      await retry;
    } catch (cause) {
      disposeWorker();
      hooks.onException(cause);
    }
  }

  if (getCurrentInstance()) onBeforeUnmount(disposeWorker);
  else if (getCurrentScope()) onScopeDispose(disposeWorker);

  return {
    working,
    criticalResult,
    expectedResult,
    baselineCriticalResult,
    baselineExpectedResult,
    result,
    disposeWorker,
    abortInFlight,
    invalidate,
    waitForCalculation,
    isCalculating,
    evaluate,
  };
}
