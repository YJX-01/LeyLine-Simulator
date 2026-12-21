import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, toRaw } from 'vue';
import type { OptimizerProgress, OptimizerSetConstraint, OptimizerStatConstraints } from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
  Project,
} from '@leyline/schema';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  TeamActorOptimizationOption,
  VisualizationTargetInput,
} from '../../domain/analysis/types';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../domain/analysis/worker-protocol';

export interface UseArtifactOptimizerOptions {
  createWorker?: () => Worker;
  loadArtifactSet?: (id: string) => Promise<ArtifactSetDefinition>;
}

export interface OptimizeArtifactsInput {
  document?: DamageCalculatorDocument;
  target?: VisualizationTargetInput;
  inventory: readonly AccountArtifact[];
  options: ArtifactOptimizationOptions;
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  candidateSets?: readonly ArtifactSetDefinition[];
}

function clonePlain<T>(value: T): T {
  const raw = toRaw(value);
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => clonePlain(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    const v = (raw as Record<string, unknown>)[key];
    if (v !== undefined) out[key] = clonePlain(v);
  }
  return out as T;
}

function sanitizeStatConstraints(
  constraints: OptimizerStatConstraints | undefined,
): OptimizerStatConstraints | undefined {
  if (!constraints) return undefined;
  const raw = toRaw(constraints);
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  const keys: (keyof OptimizerStatConstraints)[] = [
    'minHp',
    'minAttack',
    'minDefense',
    'minElementalMastery',
    'minEnergyRecharge',
    'minCritRate',
    'minCritDamage',
  ];
  for (const key of keys) {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? next : undefined;
}

function addSetIdsFromConstraint(setConstraint: OptimizerSetConstraint | undefined, ids: Set<string>): void {
  if (!setConstraint) return;
  if (setConstraint.mode === 'set4' || setConstraint.mode === 'set2') {
    if (setConstraint.setId && setConstraint.setId !== 'none') {
      ids.add(setConstraint.setId);
    }
  } else if (setConstraint.mode === 'set22') {
    for (const [a, b] of setConstraint.pairs) {
      if (a && a !== 'none') ids.add(a);
      if (b && b !== 'none') ids.add(b);
    }
  }
}

function collectRequiredSetIds(
  setConstraint: OptimizerSetConstraint,
  teamActors: readonly TeamActorOptimizationOption[] | undefined,
  inventory: readonly AccountArtifact[],
): string[] {
  const ids = new Set<string>();
  addSetIdsFromConstraint(setConstraint, ids);
  for (const actor of teamActors ?? []) {
    addSetIdsFromConstraint(actor.setConstraint, ids);
  }
  for (const item of inventory) {
    const rawItem = toRaw(item);
    if (rawItem.mona?.setIdentityPending || !rawItem.real) continue;
    const setId = rawItem.real.setId;
    if (setId && setId !== 'none') ids.add(setId);
  }
  return [...ids];
}

/**
 * Manage a dedicated streaming Web Worker for expected-damage artifact optimization,
 * deduplicated set-definition loading, immediate termination on cancel, and proxy-safe serialization.
 */
export function useArtifactOptimizer(options?: UseArtifactOptimizerOptions) {
  const createWorker = options?.createWorker
    ?? (() => new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), { type: 'module' }));
  const loadArtifactSet = options?.loadArtifactSet ?? getArtifactSet;

  const running = ref(false);
  const progress = shallowRef<OptimizerProgress | null>(null);
  const error = ref('');
  const result = shallowRef<ArtifactOptimizationResult | null>(null);

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeTaskId = 0;
  let pendingResolve: ((value: ArtifactOptimizationResult | null) => void) | undefined;

  function resolvePending(value: ArtifactOptimizationResult | null) {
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

  /** Cancel any active optimization run by terminating the dedicated Worker immediately. */
  function cancel() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    resolvePending(null);
  }

  /** Cancel running work and reset all optimization state and results. */
  function clear() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    error.value = '';
    result.value = null;
    resolvePending(null);
  }

  /** Dispose the dedicated Worker and reject/resolve any pending promise. */
  function dispose() {
    activeTaskId++;
    terminateWorker();
    resolvePending(null);
  }

  async function resolveCandidateSets(
    project: Project,
    inventory: readonly AccountArtifact[],
    setConstraint: OptimizerSetConstraint,
    teamActors: readonly TeamActorOptimizationOption[] | undefined,
    explicitSets?: readonly ArtifactSetDefinition[],
  ): Promise<ArtifactSetDefinition[]> {
    const setMap = new Map<string, ArtifactSetDefinition>();
    for (const actor of project.candidate.actors) {
      for (const set of actor.build?.sets ?? []) {
        setMap.set(set.id, set);
      }
    }
    for (const set of explicitSets ?? []) {
      setMap.set(set.id, set);
    }

    const neededIds = collectRequiredSetIds(setConstraint, teamActors, inventory).filter(id => !setMap.has(id));
    if (neededIds.length > 0) {
      const settled = await Promise.allSettled(neededIds.map(id => loadArtifactSet(id)));
      for (let i = 0; i < settled.length; i++) {
        const entry = settled[i];
        if (entry.status === 'fulfilled') {
          setMap.set(entry.value.id, entry.value);
        }
      }
    }
    return [...setMap.values()];
  }

  /** Execute artifact optimization in a dedicated Worker, superseding any earlier run. */
  async function optimize(input: OptimizeArtifactsInput): Promise<ArtifactOptimizationResult | null> {
    const taskId = ++activeTaskId;
    if (inFlight) terminateWorker();
    resolvePending(null);

    let serializedDocument: DamageCalculatorDocument | undefined;
    let serializedTarget: VisualizationTargetInput | undefined;
    let serializedInventory: AccountArtifact[];
    let serializedOptions: ArtifactOptimizationOptions;
    let serializedActorId: string | undefined;
    let serializedEquippedIds: string[] | undefined;
    let serializedFavoriteIds: string[] | undefined;
    let serializedExplicitSets: ArtifactSetDefinition[] | undefined;

    try {
      serializedDocument = input.document ? clonePlain(input.document) : undefined;
      serializedTarget = input.target ? clonePlain(input.target) : undefined;
      if (!serializedDocument && !serializedTarget) {
        throw new Error('缺少待优化的目标伤害数据。');
      }
      serializedInventory = clonePlain([...toRaw(input.inventory)]);
      const rawOptions = toRaw(input.options);
      const statConstraints = sanitizeStatConstraints(rawOptions.statConstraints);
      const teamActors = rawOptions.teamActors?.map(actor => {
        const rawActor = toRaw(actor);
        const actorConstraints = sanitizeStatConstraints(rawActor.statConstraints);
        return {
          actorId: rawActor.actorId,
          ...(rawActor.setConstraint ? { setConstraint: clonePlain(rawActor.setConstraint) } : {}),
          ...(actorConstraints ? { statConstraints: actorConstraints } : {}),
        };
      });
      serializedOptions = {
        setConstraint: clonePlain(rawOptions.setConstraint),
        ...(statConstraints ? { statConstraints } : {}),
        ...(rawOptions.searchMode ? { searchMode: rawOptions.searchMode } : {}),
        ...(rawOptions.prefilterLimitPerBucket !== undefined
          ? { prefilterLimitPerBucket: rawOptions.prefilterLimitPerBucket }
          : {}),
        ...(rawOptions.topK !== undefined ? { topK: rawOptions.topK } : {}),
        ...(rawOptions.filter ? { filter: clonePlain(rawOptions.filter) } : {}),
        ...(rawOptions.mode ? { mode: rawOptions.mode } : {}),
        ...(teamActors?.length ? { teamActors } : {}),
        ...(rawOptions.teamSetPreset ? { teamSetPreset: rawOptions.teamSetPreset } : {}),
      };
      serializedActorId = input.actorId;
      serializedEquippedIds = input.equippedByOthersIds
        ? clonePlain([...toRaw(input.equippedByOthersIds)])
        : undefined;
      serializedFavoriteIds = input.favoriteIds
        ? clonePlain([...toRaw(input.favoriteIds)])
        : undefined;
      serializedExplicitSets = input.candidateSets
        ? clonePlain([...toRaw(input.candidateSets)])
        : undefined;
    } catch (cause) {
      inFlight = false;
      running.value = false;
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '优化输入序列化失败。';
      result.value = null;
      return null;
    }

    inFlight = true;
    running.value = true;
    error.value = '';
    progress.value = {
      evaluated: 0,
      pruned: 0,
      estimatedTotal: 0,
      ratio: 0,
      bestScore: 0,
      phase: 'pre-check',
    };

    let serializedSets: ArtifactSetDefinition[];
    try {
      const sourceProject = serializedTarget?.project ?? serializedDocument!.project;
      const loadedSets = await resolveCandidateSets(
        sourceProject,
        serializedInventory,
        serializedOptions.setConstraint,
        serializedOptions.teamActors,
        serializedExplicitSets,
      );
      serializedSets = clonePlain(loadedSets);
    } catch (cause) {
      if (taskId !== activeTaskId) return null;
      inFlight = false;
      running.value = false;
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '套装定义加载失败。';
      result.value = null;
      return null;
    }

    if (taskId !== activeTaskId) {
      return null;
    }

    return new Promise<ArtifactOptimizationResult | null>(resolve => {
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
        error.value = cause instanceof Error ? cause.message : '无法启动圣遗物优化进程。';
        result.value = null;
        pendingResolve = undefined;
        resolve(null);
        return;
      }

      worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;

        if (event.data.kind === 'optimize-progress') {
          progress.value = event.data.progress;
          return;
        }

        if (event.data.kind !== 'optimize-result') return;

        inFlight = false;
        running.value = false;
        if (event.data.error || !event.data.result) {
          error.value = event.data.error ?? '圣遗物优化未返回结果。';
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
        progress.value = null;
        error.value = '圣遗物优化进程未完成，请重新计算。';
        result.value = null;
        resolvePending(null);
      };

      const request: AnalysisWorkerRequest = {
        taskId,
        kind: 'optimize',
        ...(serializedDocument ? { document: serializedDocument } : {}),
        ...(serializedTarget ? { target: serializedTarget } : {}),
        inventory: serializedInventory,
        candidateSets: serializedSets,
        ...(serializedActorId ? { actorId: serializedActorId } : {}),
        ...(serializedEquippedIds ? { equippedByOthersIds: serializedEquippedIds } : {}),
        ...(serializedFavoriteIds ? { favoriteIds: serializedFavoriteIds } : {}),
        options: serializedOptions,
      };

      try {
        worker.postMessage(request);
      } catch (cause) {
        inFlight = false;
        running.value = false;
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : '圣遗物优化请求发送失败。';
        result.value = null;
        resolvePending(null);
      }
    });
  }

  if (getCurrentInstance()) onBeforeUnmount(dispose);
  else if (getCurrentScope()) onScopeDispose(dispose);

  return {
    running,
    progress,
    error,
    result,
    optimize,
    cancel,
    clear,
    dispose,
  };
}
