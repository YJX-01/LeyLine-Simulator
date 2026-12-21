import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, toRaw } from 'vue';
import type { OptimizerSetConstraint, OptimizerStatConstraints } from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  Project,
} from '@leyline/schema';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../domain/analysis/types';
import type {
  ArtifactGenerateResult,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  ProjectionProgressPayload,
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
  TeamDustRankResult,
  TeamElixirAnalysisResult,
  TeamFarmingEvolutionResult,
  TeamFarmingRoiCompareResult,
  UpgradeDecisionResult,
} from '../../domain/projection/types';

export interface UseArtifactProjectionOptions {
  createWorker?: () => Worker;
  loadArtifactSet?: (id: string) => Promise<ArtifactSetDefinition>;
}

type OmitCandidateSets<T> = T extends ProjectionTargetPayload
  ? Omit<T, 'candidateSets'> & { candidateSets?: readonly ArtifactSetDefinition[] }
  : never;

export type ProjectionRunInput = OmitCandidateSets<ProjectionTaskPayload>;
export type ProjectionSubkind = ProjectionTaskPayload['subkind'];

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(toRaw(value))) as T;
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

function addSetId(id: string | undefined, ids: Set<string>): void {
  if (id && id !== 'none') {
    ids.add(id);
  }
}

function addSetIdsFromConstraint(setConstraint: OptimizerSetConstraint | undefined, ids: Set<string>): void {
  if (!setConstraint) return;
  if (setConstraint.mode === 'set4' || setConstraint.mode === 'set2') {
    addSetId(setConstraint.setId, ids);
  } else if (setConstraint.mode === 'set22') {
    for (const [a, b] of setConstraint.pairs) {
      addSetId(a, ids);
      addSetId(b, ids);
    }
  }
}

function addSetIdsFromChannel(channel: FarmingChannelConfig | undefined, ids: Set<string>): void {
  if (!channel) return;
  addSetId(channel.domainSetId, ids);
  addSetId(channel.companionSetId, ids);
  addSetId(channel.strongboxSetId, ids);
}

function addSetIdFromArtifact(item: AccountArtifact | undefined, ids: Set<string>): void {
  if (!item) return;
  const rawItem = toRaw(item);
  if (rawItem.mona?.setIdentityPending || !rawItem.real) return;
  addSetId(rawItem.real.setId, ids);
}

function collectRequiredSetIds(input: ProjectionRunInput): string[] {
  const ids = new Set<string>();

  if ('setConstraint' in input && input.setConstraint) {
    addSetIdsFromConstraint(input.setConstraint, ids);
  }
  if ('actors' in input && input.actors) {
    for (const actor of input.actors) {
      addSetIdsFromConstraint(actor.setConstraint, ids);
    }
  }
  if ('channel' in input && input.channel) {
    addSetIdsFromChannel(input.channel, ids);
  }
  if ('channels' in input && input.channels) {
    for (const channel of input.channels) {
      addSetIdsFromChannel(channel, ids);
    }
  }
  if ('targetSetId' in input && input.targetSetId) {
    addSetId(input.targetSetId, ids);
  }
  if ('inventory' in input && input.inventory) {
    for (const item of input.inventory) {
      addSetIdFromArtifact(item, ids);
    }
  }
  if ('targetArtifact' in input && input.targetArtifact) {
    addSetIdFromArtifact(input.targetArtifact, ids);
  }
  if ('candidateArtifact' in input && input.candidateArtifact) {
    addSetIdFromArtifact(input.candidateArtifact, ids);
  }

  return [...ids];
}

/**
 * Manage a dedicated streaming Web Worker for all single-character and team artifact projection
 * engines, deduplicated set-definition loading, immediate termination on cancel, and proxy-safe serialization.
 */
export function useArtifactProjection(options?: UseArtifactProjectionOptions) {
  const createWorker = options?.createWorker
    ?? (() => new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), { type: 'module' }));
  const loadArtifactSet = options?.loadArtifactSet ?? getArtifactSet;

  const running = ref(false);
  const activeSubkind = ref<ProjectionSubkind | null>(null);
  const progress = shallowRef<ProjectionProgressPayload | null>(null);
  const error = ref('');

  const evolutionResult = shallowRef<FarmingEvolutionResult | null>(null);
  const roiResult = shallowRef<FarmingRoiCompareResult | null>(null);
  const dustSingleResult = shallowRef<DustRerollResult | null>(null);
  const dustRankResult = shallowRef<DustInventoryRankResult | null>(null);
  const elixirResult = shallowRef<ElixirAnalysisResult | null>(null);
  const upgradeResult = shallowRef<UpgradeDecisionResult | null>(null);
  const generateResult = shallowRef<ArtifactGenerateResult | null>(null);
  const teamEvolutionResult = shallowRef<TeamFarmingEvolutionResult | null>(null);
  const teamRoiResult = shallowRef<TeamFarmingRoiCompareResult | null>(null);
  const teamDustRankResult = shallowRef<TeamDustRankResult | null>(null);
  const teamElixirResult = shallowRef<TeamElixirAnalysisResult | null>(null);

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeTaskId = 0;
  let pendingResolve: ((value: ProjectionTaskResult | null) => void) | undefined;

  function resolvePending(value: ProjectionTaskResult | null) {
    const finish = pendingResolve;
    pendingResolve = undefined;
    finish?.(value);
  }

  function terminateWorker() {
    activeWorker?.terminate();
    activeWorker = undefined;
    inFlight = false;
    running.value = false;
    activeSubkind.value = null;
  }

  function assignResult(result: ProjectionTaskResult) {
    switch (result.subkind) {
      case 'evolution':
        evolutionResult.value = result.data;
        break;
      case 'roi':
        roiResult.value = result.data;
        break;
      case 'dust-single':
        dustSingleResult.value = result.data;
        break;
      case 'dust-rank':
        dustRankResult.value = result.data;
        break;
      case 'elixir':
        elixirResult.value = result.data;
        break;
      case 'upgrade':
        upgradeResult.value = result.data;
        break;
      case 'generate':
        generateResult.value = result.data;
        break;
      case 'team-evolution':
        teamEvolutionResult.value = result.data;
        break;
      case 'team-roi':
        teamRoiResult.value = result.data;
        break;
      case 'team-dust-rank':
        teamDustRankResult.value = result.data;
        break;
      case 'team-elixir':
        teamElixirResult.value = result.data;
        break;
    }
  }

  function clearResultBySubkind(subkind: ProjectionSubkind) {
    switch (subkind) {
      case 'evolution':
        evolutionResult.value = null;
        break;
      case 'roi':
        roiResult.value = null;
        break;
      case 'dust-single':
        dustSingleResult.value = null;
        break;
      case 'dust-rank':
        dustRankResult.value = null;
        break;
      case 'elixir':
        elixirResult.value = null;
        break;
      case 'upgrade':
        upgradeResult.value = null;
        break;
      case 'generate':
        generateResult.value = null;
        break;
      case 'team-evolution':
        teamEvolutionResult.value = null;
        break;
      case 'team-roi':
        teamRoiResult.value = null;
        break;
      case 'team-dust-rank':
        teamDustRankResult.value = null;
        break;
      case 'team-elixir':
        teamElixirResult.value = null;
        break;
    }
  }

  /** Cancel any active projection run by terminating the dedicated Worker immediately. */
  function cancel() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    resolvePending(null);
  }

  /** Clear one subkind's result or reset all projection state and results. */
  function clear(subkind?: ProjectionSubkind) {
    if (subkind) {
      if (inFlight && activeSubkind.value === subkind) {
        cancel();
      }
      clearResultBySubkind(subkind);
      error.value = '';
      return;
    }
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    error.value = '';
    evolutionResult.value = null;
    roiResult.value = null;
    dustSingleResult.value = null;
    dustRankResult.value = null;
    elixirResult.value = null;
    upgradeResult.value = null;
    generateResult.value = null;
    teamEvolutionResult.value = null;
    teamRoiResult.value = null;
    teamDustRankResult.value = null;
    teamElixirResult.value = null;
    resolvePending(null);
  }

  /** Dispose the dedicated Worker and resolve any pending promise. */
  function dispose() {
    activeTaskId++;
    terminateWorker();
    resolvePending(null);
  }

  async function resolveCandidateSets(
    project: Project,
    input: ProjectionRunInput,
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

    const requiredIds = collectRequiredSetIds(input);
    if (input.subkind === 'generate' && input.setConstraint.mode === 'any' && requiredIds.length === 0) {
      const targetActor = (input.actorId
        ? project.candidate.actors.find(actor => actor.id === input.actorId)
        : undefined) ?? project.candidate.actors[0];
      if ((targetActor?.build?.sets.length ?? 0) === 0 && !setMap.has('gladiatorsfinale')) {
        requiredIds.push('gladiatorsfinale');
      }
    }
    const neededIds = requiredIds.filter(id => !setMap.has(id));
    if (neededIds.length > 0) {
      const settled = await Promise.allSettled(neededIds.map(id => loadArtifactSet(id)));
      for (const entry of settled) {
        if (entry.status === 'fulfilled') {
          setMap.set(entry.value.id, entry.value);
        }
      }
    }
    return [...setMap.values()];
  }

  /** Execute an artifact projection task in a dedicated Worker, superseding any earlier run. */
  async function run(input: ProjectionRunInput): Promise<ProjectionTaskResult | null> {
    const taskId = ++activeTaskId;
    if (inFlight) terminateWorker();
    resolvePending(null);

    let serializedBase: ProjectionRunInput;
    try {
      const rawInput = toRaw(input);
      if (!rawInput.document && !rawInput.target) {
        throw new Error('缺少待推演的目标伤害数据。');
      }
      serializedBase = clonePlain(rawInput);
      const statConstraints = sanitizeStatConstraints(rawInput.statConstraints);
      if (statConstraints) {
        serializedBase.statConstraints = statConstraints;
      } else {
        delete serializedBase.statConstraints;
      }
      if ('actors' in serializedBase && Array.isArray(serializedBase.actors)) {
        serializedBase.actors = serializedBase.actors.map(actor => {
          const cleanConstraints = sanitizeStatConstraints(actor.statConstraints);
          if (cleanConstraints) {
            return { ...actor, statConstraints: cleanConstraints };
          }
          const { statConstraints: _removed, ...rest } = actor;
          return rest;
        });
      }
    } catch (cause) {
      inFlight = false;
      running.value = false;
      activeSubkind.value = null;
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '推演输入序列化失败。';
      return null;
    }

    inFlight = true;
    running.value = true;
    activeSubkind.value = serializedBase.subkind;
    error.value = '';
    progress.value = {
      phase: 'preparing',
      completed: 0,
      total: 1,
      ratio: 0,
    };

    let serializedSets: ArtifactSetDefinition[];
    try {
      const sourceProject = serializedBase.target?.project ?? serializedBase.document!.project;
      const loadedSets = await resolveCandidateSets(
        sourceProject,
        serializedBase,
        serializedBase.candidateSets,
      );
      serializedSets = clonePlain(loadedSets);
    } catch (cause) {
      if (taskId !== activeTaskId) return null;
      inFlight = false;
      running.value = false;
      activeSubkind.value = null;
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '套装定义加载失败。';
      return null;
    }

    if (taskId !== activeTaskId) {
      return null;
    }

    const serializedPayload = {
      ...serializedBase,
      candidateSets: serializedSets,
    } as ProjectionTaskPayload;

    return new Promise<ProjectionTaskResult | null>(resolve => {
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
        activeSubkind.value = null;
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : '无法启动圣遗物推演进程。';
        pendingResolve = undefined;
        resolve(null);
        return;
      }

      worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;

        if (event.data.kind === 'projection-progress') {
          progress.value = event.data.progress;
          return;
        }

        if (event.data.kind !== 'projection-result') return;

        inFlight = false;
        running.value = false;
        activeSubkind.value = null;
        if (event.data.error || !event.data.result) {
          error.value = event.data.error ?? '圣遗物推演未返回结果。';
          resolvePending(null);
          return;
        }

        error.value = '';
        assignResult(event.data.result);
        resolvePending(event.data.result);
      };

      worker.onmessageerror = worker.onerror = () => {
        if (activeWorker !== worker || taskId !== activeTaskId) return;
        terminateWorker();
        progress.value = null;
        error.value = '圣遗物推演进程未完成，请重新计算。';
        resolvePending(null);
      };

      const request: AnalysisWorkerRequest = {
        taskId,
        kind: 'projection',
        payload: serializedPayload,
      };

      try {
        worker.postMessage(request);
      } catch (cause) {
        inFlight = false;
        running.value = false;
        activeSubkind.value = null;
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : '圣遗物推演请求发送失败。';
        resolvePending(null);
      }
    });
  }

  if (getCurrentInstance()) onBeforeUnmount(dispose);
  else if (getCurrentScope()) onScopeDispose(dispose);

  return {
    running,
    activeSubkind,
    progress,
    error,
    evolutionResult,
    roiResult,
    dustSingleResult,
    dustRankResult,
    elixirResult,
    upgradeResult,
    generateResult,
    teamEvolutionResult,
    teamRoiResult,
    teamDustRankResult,
    teamElixirResult,
    run,
    cancel,
    clear,
    dispose,
  };
}
