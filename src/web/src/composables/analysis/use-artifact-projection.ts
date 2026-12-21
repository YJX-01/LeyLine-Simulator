import { getCurrentInstance, getCurrentScope, onBeforeUnmount, onScopeDispose, ref, shallowRef, toRaw, type ShallowRef } from 'vue';
import type { OptimizerSetConstraint, OptimizerStatConstraints } from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import type { AccountArtifact, ArtifactSetDefinition, Project } from '@leyline/schema';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../domain/analysis/worker-protocol';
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

const STAT_CONSTRAINT_KEYS: readonly (keyof OptimizerStatConstraints)[] = [
  'minHp', 'minAttack', 'minDefense', 'minElementalMastery', 'minEnergyRecharge', 'minCritRate', 'minCritDamage',
];

function sanitizeStatConstraints(constraints: OptimizerStatConstraints | undefined): OptimizerStatConstraints | undefined {
  if (!constraints) return undefined;
  const raw = toRaw(constraints);
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  for (const key of STAT_CONSTRAINT_KEYS) {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val)) { next[key] = val; hasAny = true; }
  }
  return hasAny ? next : undefined;
}

function collectRequiredSetIds(input: ProjectionRunInput): string[] {
  const ids = new Set<string>();
  const addId = (id: string | undefined) => { if (id && id !== 'none') ids.add(id); };
  const addConstraint = (c: OptimizerSetConstraint | undefined) => {
    if (!c) return;
    if (c.mode === 'set4' || c.mode === 'set2') addId(c.setId);
    else if (c.mode === 'set22') for (const [a, b] of c.pairs) { addId(a); addId(b); }
  };
  const addChannel = (ch: FarmingChannelConfig | undefined) => {
    if (!ch) return;
    addId(ch.domainSetId); addId(ch.companionSetId); addId(ch.strongboxSetId);
  };
  const addArtifact = (item: AccountArtifact | undefined) => {
    const raw = item ? toRaw(item) : undefined;
    if (raw && !raw.mona?.setIdentityPending && raw.real) addId(raw.real.setId);
  };

  if ('setConstraint' in input) addConstraint(input.setConstraint);
  if ('actors' in input && input.actors) for (const a of input.actors) addConstraint(a.setConstraint);
  if ('channel' in input) addChannel(input.channel);
  if ('channels' in input && input.channels) for (const ch of input.channels) addChannel(ch);
  if ('targetSetId' in input) addId(input.targetSetId);
  if ('inventory' in input && input.inventory) for (const item of input.inventory) addArtifact(item);
  if ('targetArtifact' in input) addArtifact(input.targetArtifact);
  if ('candidateArtifact' in input) addArtifact(input.candidateArtifact);
  return [...ids];
}

async function resolveProjectionCandidateSets(
  project: Project,
  input: ProjectionRunInput,
  loadArtifactSet: (id: string) => Promise<ArtifactSetDefinition>,
  explicitSets?: readonly ArtifactSetDefinition[],
): Promise<ArtifactSetDefinition[]> {
  const setMap = new Map<string, ArtifactSetDefinition>();
  for (const actor of project.candidate.actors) for (const set of actor.build?.sets ?? []) setMap.set(set.id, set);
  for (const set of explicitSets ?? []) setMap.set(set.id, set);

  const requiredIds = collectRequiredSetIds(input);
  if (input.subkind === 'generate' && input.setConstraint.mode === 'any' && requiredIds.length === 0) {
    const targetActor = (input.actorId ? project.candidate.actors.find(a => a.id === input.actorId) : undefined) ?? project.candidate.actors[0];
    if ((targetActor?.build?.sets.length ?? 0) === 0 && !setMap.has('gladiatorsfinale')) requiredIds.push('gladiatorsfinale');
  }
  const neededIds = requiredIds.filter(id => !setMap.has(id));
  if (neededIds.length > 0) {
    const settled = await Promise.allSettled(neededIds.map(id => loadArtifactSet(id)));
    for (const entry of settled) if (entry.status === 'fulfilled') setMap.set(entry.value.id, entry.value);
  }
  return [...setMap.values()];
}

function serializeProjectionInput(input: ProjectionRunInput): ProjectionRunInput {
  const rawInput = toRaw(input);
  if (!rawInput.document && !rawInput.target) throw new Error('缺少待推演的目标伤害数据。');
  const serialized = clonePlain(rawInput);
  const statConstraints = sanitizeStatConstraints(rawInput.statConstraints);
  if (statConstraints) serialized.statConstraints = statConstraints;
  else delete serialized.statConstraints;
  if ('actors' in serialized && Array.isArray(serialized.actors)) {
    serialized.actors = serialized.actors.map(actor => {
      const clean = sanitizeStatConstraints(actor.statConstraints);
      if (clean) return { ...actor, statConstraints: clean };
      const { statConstraints: _removed, ...rest } = actor;
      return rest;
    });
  }
  return serialized;
}

/**
 * Manage a dedicated streaming Web Worker for all single-character and team artifact projection
 * tasks, deduplicated set-definition loading, immediate cancellation, and proxy-safe serialization.
 */
export function useArtifactProjection(options?: UseArtifactProjectionOptions) {
  const createWorker = options?.createWorker
    ?? (() => new Worker(new URL('../../workers/analysis.worker.ts', import.meta.url), { type: 'module' }));
  const loadArtifactSet = options?.loadArtifactSet ?? getArtifactSet;

  const running = ref(false);
  const activeSubkind = ref<ProjectionSubkind | null>(null);
  const progress = shallowRef<ProjectionProgressPayload | null>(null);
  const error = ref('');

  const resultRefs = {
    evolution: shallowRef<FarmingEvolutionResult | null>(null),
    roi: shallowRef<FarmingRoiCompareResult | null>(null),
    'dust-single': shallowRef<DustRerollResult | null>(null),
    'dust-rank': shallowRef<DustInventoryRankResult | null>(null),
    elixir: shallowRef<ElixirAnalysisResult | null>(null),
    upgrade: shallowRef<UpgradeDecisionResult | null>(null),
    generate: shallowRef<ArtifactGenerateResult | null>(null),
    'team-evolution': shallowRef<FarmingEvolutionResult | null>(null),
    'team-roi': shallowRef<FarmingRoiCompareResult | null>(null),
    'team-dust-rank': shallowRef<DustInventoryRankResult | null>(null),
    'team-elixir': shallowRef<ElixirAnalysisResult | null>(null),
  } satisfies Record<ProjectionSubkind, ShallowRef<unknown>>;

  let activeWorker: Worker | undefined;
  let inFlight = false;
  let activeTaskId = 0;
  let pendingResolve: ((value: ProjectionTaskResult | null) => void) | undefined;

  const resolvePending = (value: ProjectionTaskResult | null) => {
    const finish = pendingResolve;
    pendingResolve = undefined;
    finish?.(value);
  };

  const terminateWorker = () => {
    activeWorker?.terminate();
    activeWorker = undefined;
    inFlight = false;
    running.value = false;
    activeSubkind.value = null;
  };

  function cancel() {
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    resolvePending(null);
  }

  function clear(subkind?: ProjectionSubkind) {
    if (subkind) {
      if (inFlight && activeSubkind.value === subkind) cancel();
      resultRefs[subkind].value = null;
      error.value = '';
      return;
    }
    activeTaskId++;
    terminateWorker();
    progress.value = null;
    error.value = '';
    for (const slot of Object.values(resultRefs)) slot.value = null;
    resolvePending(null);
  }

  function dispose() {
    activeTaskId++;
    terminateWorker();
    resolvePending(null);
  }

  async function run(input: ProjectionRunInput): Promise<ProjectionTaskResult | null> {
    const taskId = ++activeTaskId;
    if (inFlight) terminateWorker();
    resolvePending(null);

    let serializedBase: ProjectionRunInput;
    try {
      serializedBase = serializeProjectionInput(input);
    } catch (cause) {
      terminateWorker();
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '推演输入序列化失败。';
      return null;
    }

    inFlight = true;
    running.value = true;
    activeSubkind.value = serializedBase.subkind;
    error.value = '';
    progress.value = { phase: 'preparing', completed: 0, total: 1, ratio: 0 };

    let serializedSets: ArtifactSetDefinition[];
    try {
      const sourceProject = serializedBase.target?.project ?? serializedBase.document!.project;
      const loadedSets = await resolveProjectionCandidateSets(sourceProject, serializedBase, loadArtifactSet, serializedBase.candidateSets);
      serializedSets = clonePlain(loadedSets);
    } catch (cause) {
      if (taskId !== activeTaskId) return null;
      terminateWorker();
      progress.value = null;
      error.value = cause instanceof Error ? cause.message : '套装定义加载失败。';
      return null;
    }
    if (taskId !== activeTaskId) return null;

    const serializedPayload = { ...serializedBase, candidateSets: serializedSets } as ProjectionTaskPayload;
    return new Promise<ProjectionTaskResult | null>(resolve => {
      pendingResolve = resolve;
      let worker: Worker;
      try {
        worker = activeWorker ?? (activeWorker = createWorker());
      } catch (cause) {
        if (taskId !== activeTaskId) { resolve(null); return; }
        terminateWorker();
        progress.value = null;
        error.value = cause instanceof Error ? cause.message : '无法启动圣遗物推演进程。';
        pendingResolve = undefined;
        resolve(null);
        return;
      }

      worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
        if (activeWorker !== worker || event.data.taskId !== activeTaskId) return;
        if (event.data.kind === 'projection-progress') { progress.value = event.data.progress; return; }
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
        (resultRefs[event.data.result.subkind] as ShallowRef<unknown>).value = event.data.result.data;
        resolvePending(event.data.result);
      };

      worker.onmessageerror = worker.onerror = () => {
        if (activeWorker !== worker || taskId !== activeTaskId) return;
        terminateWorker();
        progress.value = null;
        error.value = '圣遗物推演进程未完成，请重新计算。';
        resolvePending(null);
      };

      try {
        const request: AnalysisWorkerRequest = { taskId, kind: 'projection', payload: serializedPayload };
        worker.postMessage(request);
      } catch (cause) {
        terminateWorker();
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
    evolutionResult: resultRefs.evolution,
    roiResult: resultRefs.roi,
    dustSingleResult: resultRefs['dust-single'],
    dustRankResult: resultRefs['dust-rank'],
    elixirResult: resultRefs.elixir,
    upgradeResult: resultRefs.upgrade,
    generateResult: resultRefs.generate,
    teamEvolutionResult: resultRefs['team-evolution'],
    teamRoiResult: resultRefs['team-roi'],
    teamDustRankResult: resultRefs['team-dust-rank'],
    teamElixirResult: resultRefs['team-elixir'],
    run,
    cancel,
    clear,
    dispose,
  };
}
