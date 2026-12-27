import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, type Ref, type ShallowRef } from 'vue';

interface AnalysisWorkerBaseRequest {
  taskId: number;
  kind: string;
}

interface AnalysisWorkerBaseResponse {
  taskId: number;
  kind: string;
}

interface AnalysisProgressLabelOptions {
  channelLabel?: string;
  fallback?: string;
}

const EXACT_PHASE_LABELS: Record<string, string> = {
  // Optimizer phases
  'pre-check': '预筛校验',
  searching: '分支搜索',
  'contention-yield': '冲突让渡采样',
  'reverse-disjoint-fallback': '冲突让渡采样',
  'team-joint-search': '整队联合寻优',
  completed: '结果重评',
  // Reverse damage phases
  preparing: '准备候选分段',
  'scanning-hits': '初筛分段区间',
  'searching-buffs': '估算增益组合',
  'refining-matches': '精搜最优匹配',
  // Projection evolution phases
  analytic: '正在快速推算',
  simulating: '正在精细模拟',
  // Projection reroll phases
  scan: '初筛扫描',
  refine: '精确重算',
};

/** Unified Chinese label mapping for optimizer, reverse-damage, and projection worker progress phases. */
export function formatAnalysisProgressPhase(
  phase: string | undefined,
  options?: AnalysisProgressLabelOptions,
): string {
  if (!phase) return options?.fallback ?? '准备中';
  const exact = EXACT_PHASE_LABELS[phase];
  if (exact) return exact;
  if (phase.startsWith('coordinate-round')) return '坐标轮换采样';
  if (phase.startsWith('coordinate-fallback')) return '冲突让渡采样';
  if (phase.startsWith('comparing:')) {
    return options?.channelLabel ? `正在评估：${options.channelLabel}` : '正在评估对比方案';
  }
  return options?.fallback ?? '准备中';
}

interface AnalysisWorkerSessionOptions<
  TRes,
  TProgress,
  TEvent extends AnalysisWorkerBaseResponse = AnalysisWorkerBaseResponse,
> {
  createWorker?: () => Worker;
  onProgress?: (event: TEvent, emit: (progress: TProgress | null) => void) => boolean;
  extractResult: (event: TEvent) => { matched: boolean; result?: TRes; error?: string };
  onResult?: (result: TRes) => void;
  workerErrorMessage?: string;
  missingResultMessage?: string;
  autoDispose?: boolean;
}

interface AnalysisWorkerSession<TReq extends AnalysisWorkerBaseRequest, TRes, TProgress> {
  running: Ref<boolean>;
  progress: ShallowRef<TProgress | null>;
  error: Ref<string>;
  result: ShallowRef<TRes | null>;
  nextTask: (initialProgress?: TProgress | null) => number;
  isCurrent: (taskId: number) => boolean;
  dispatch: (taskId: number, request: TReq) => Promise<TRes | null>;
  send: (request: TReq, initialProgress?: TProgress | null) => Promise<TRes | null>;
  failTask: (taskId: number, message: string) => void;
  cancel: () => void;
  resetSession: () => void;
  dispose: () => void;
}

function defaultCreateWorker(): Worker {
  return new Worker(new URL('../../../workers/analysis.worker.ts', import.meta.url), { type: 'module' });
}

/**
 * Shared lifecycle controller for `analysis.worker.ts`: task-token superseding, immediate termination
 * on cancel/preemption, error/progress routing, and automatic scope/component teardown.
 */
export function createAnalysisWorkerSession<
  TReq extends AnalysisWorkerBaseRequest,
  TRes,
  TProgress = unknown,
  TEvent extends AnalysisWorkerBaseResponse = AnalysisWorkerBaseResponse,
>(
  options: AnalysisWorkerSessionOptions<TRes, TProgress, TEvent>,
): AnalysisWorkerSession<TReq, TRes, TProgress> {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const workerErrorMessage = options.workerErrorMessage ?? '分析进程未完成，请重新计算。';
  const missingResultMessage = options.missingResultMessage ?? '分析未返回结果。';
  const startErrorMessage = '无法启动分析进程。';
  const sendErrorMessage = '分析请求发送失败。';

  const running = ref(false);
  const progress = shallowRef<TProgress | null>(null);
  const error = ref('');
  const result = shallowRef<TRes | null>(null);

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeTaskId = 0;
  let pendingResolve: ((value: TRes | null) => void) | undefined;

  function resolvePending(value: TRes | null) {
    const finish = pendingResolve;
    pendingResolve = undefined;
    finish?.(value);
  }

  function terminateWorker() {
    activeWorker?.terminate();
    activeWorker = undefined;
    inFlight = false;
    running.value = false;
  }

  function nextTask(initialProgress: TProgress | null = null): number {
    const taskId = ++activeTaskId;
    if (inFlight) terminateWorker();
    resolvePending(null);
    inFlight = true;
    running.value = true;
    error.value = '';
    progress.value = initialProgress;
    return taskId;
  }

  function isCurrent(taskId: number): boolean {
    return taskId === activeTaskId;
  }

  function failTask(taskId: number, message: string) {
    if (taskId !== activeTaskId) return;
    terminateWorker();
    progress.value = null;
    error.value = message;
    result.value = null;
    resolvePending(null);
  }

  function dispatch(taskId: number, request: TReq): Promise<TRes | null> {
    if (taskId !== activeTaskId) return Promise.resolve(null);
    return new Promise<TRes | null>(resolve => {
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
        running.value = false;
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : startErrorMessage;
        result.value = null;
        pendingResolve = undefined;
        resolve(null);
        return;
      }

      worker.onmessage = (event: MessageEvent<TEvent>) => {
        if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;
        if (options.onProgress?.(event.data, next => { progress.value = next; })) return;
        const extracted = options.extractResult(event.data);
        if (!extracted.matched) return;
        inFlight = false;
        running.value = false;
        if (extracted.error || extracted.result === undefined) {
          error.value = extracted.error ?? missingResultMessage;
          result.value = null;
          resolvePending(null);
          return;
        }
        error.value = '';
        result.value = extracted.result;
        options.onResult?.(extracted.result);
        resolvePending(extracted.result);
      };

      worker.onmessageerror = worker.onerror = () => {
        if (activeWorker !== worker || taskId !== activeTaskId) return;
        terminateWorker();
        progress.value = null;
        error.value = workerErrorMessage;
        result.value = null;
        resolvePending(null);
      };

      try {
        worker.postMessage(request);
      } catch (cause) {
        inFlight = false;
        running.value = false;
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : sendErrorMessage;
        result.value = null;
        resolvePending(null);
      }
    });
  }

  function send(request: TReq, initialProgress: TProgress | null = null): Promise<TRes | null> {
    const taskId = nextTask(initialProgress);
    const tagged = { ...request, taskId } as TReq;
    return dispatch(taskId, tagged);
  }

  function cancel() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    resolvePending(null);
  }

  function resetSession() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    error.value = '';
    result.value = null;
    resolvePending(null);
  }

  function dispose() {
    activeTaskId++;
    terminateWorker();
    resolvePending(null);
  }

  if (options.autoDispose !== false) {
    if (getCurrentInstance()) onBeforeUnmount(dispose);
    else if (getCurrentScope()) onScopeDispose(dispose);
  }

  return {
    running,
    progress,
    error,
    result,
    nextTask,
    isCurrent,
    dispatch,
    send,
    failTask,
    cancel,
    resetSession,
    dispose,
  };
}
