import { ref, shallowRef, toRaw, type ShallowRef } from 'vue';
import type {
  ArtifactGenerateResult,
  DustInventoryRankResult,
  DustRerollResult,
  ElixirAnalysisResult,
  FarmingChannelConfig,
  FarmingEvolutionResult,
  FarmingRoiCompareResult,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ProjectionProgress,
  ProjectionWorkflowResult,
  UpgradeDecisionResult,
} from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import type { AccountArtifact, ArtifactSetDefinition, Project } from '@leyline/schema';
import type {
  ProjectionTargetPayload,
  ProjectionTaskPayload,
  ProjectionWorkerRequest,
  ProjectionWorkerResponse,
} from './types';
import { unwrapReactivePlain } from '../../shared/lib/clone-reactive';
import { createAnalysisWorkerSession } from '../../entities/project/analysis/use-analysis-worker';

interface UseArtifactProjectionOptions {
  createWorker?: () => Worker;
  loadArtifactSet?: (id: string) => Promise<ArtifactSetDefinition>;
}

type OmitCandidateSets<T> = T extends ProjectionTargetPayload
  ? Omit<T, 'candidateSets'> & { candidateSets?: readonly ArtifactSetDefinition[] }
  : never;

type ProjectionRunInput = OmitCandidateSets<ProjectionTaskPayload>;
type ProjectionSubkind = ProjectionTaskPayload['subkind'];

const STAT_CONSTRAINT_KEYS: readonly (keyof OptimizerStatConstraints)[] = [
  'minHp',
  'minAttack',
  'minDefense',
  'minElementalMastery',
  'minEnergyRecharge',
  'minCritRate',
  'minCritDamage',
];

function sanitizeStatConstraints(
  constraints: OptimizerStatConstraints | undefined,
): OptimizerStatConstraints | undefined {
  if (!constraints) return undefined;
  const raw = toRaw(constraints);
  const next: OptimizerStatConstraints = {};
  let hasAny = false;
  for (const key of STAT_CONSTRAINT_KEYS) {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? next : undefined;
}

function collectRequiredSetIds(input: ProjectionRunInput): string[] {
  const ids = new Set<string>();
  const addId = (id: string | undefined) => {
    if (id && id !== 'none') ids.add(id);
  };
  const addConstraint = (constraint: OptimizerSetConstraint | undefined) => {
    if (!constraint) return;
    if (constraint.mode === 'set4' || constraint.mode === 'set2') {
      addId(constraint.setId);
    } else if (constraint.mode === 'set22') {
      for (const [first, second] of constraint.pairs) {
        addId(first);
        addId(second);
      }
    }
  };
  const addChannel = (channel: FarmingChannelConfig | undefined) => {
    if (!channel) return;
    addId(channel.domainSetId);
    addId(channel.companionSetId);
    addId(channel.strongboxSetId);
  };
  const addArtifact = (item: AccountArtifact | null | undefined) => {
    const raw = item ? toRaw(item) : undefined;
    if (raw && !raw.mona?.setIdentityPending && raw.real) {
      addId(raw.real.setId);
    }
  };

  if ('setConstraint' in input) addConstraint(input.setConstraint);
  if ('actors' in input && input.actors) {
    for (const actor of input.actors) addConstraint(actor.setConstraint);
  }
  if ('channel' in input) addChannel(input.channel);
  if ('channels' in input && input.channels) {
    for (const channel of input.channels) addChannel(channel);
  }
  if ('targetSetId' in input) addId(input.targetSetId);
  if ('inventory' in input && input.inventory) {
    for (const item of input.inventory) addArtifact(item);
  }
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
    const targetActor = (input.actorId ? project.candidate.actors.find(entry => entry.id === input.actorId) : undefined)
      ?? project.candidate.actors[0];
    if ((targetActor?.build?.sets.length ?? 0) === 0 && !setMap.has('gladiatorsfinale')) {
      requiredIds.push('gladiatorsfinale');
    }
  }
  const neededIds = requiredIds.filter(id => !setMap.has(id));
  if (neededIds.length > 0) {
    const settled = await Promise.allSettled(neededIds.map(id => loadArtifactSet(id)));
    for (const entry of settled) {
      if (entry.status === 'fulfilled') setMap.set(entry.value.id, entry.value);
    }
  }
  return [...setMap.values()];
}

function serializeProjectionInput(input: ProjectionRunInput): ProjectionRunInput {
  const rawInput = toRaw(input);
  if (!rawInput.document && !rawInput.target) throw new Error('缺少待推演的目标伤害数据。');
  const serialized = unwrapReactivePlain(rawInput);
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
  const loadArtifactSet = options?.loadArtifactSet ?? getArtifactSet;
  const activeSubkind = ref<ProjectionSubkind | null>(null);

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

  const session = createAnalysisWorkerSession<
    ProjectionWorkerRequest,
    ProjectionWorkflowResult,
    ProjectionProgress,
    ProjectionWorkerResponse
  >({
    createWorker: options?.createWorker,
    workerErrorMessage: '圣遗物推演进程未完成，请重新计算。',
    missingResultMessage: '圣遗物推演未返回结果。',
    onProgress: (event, emit) => {
      if (event.kind !== 'projection-progress') return false;
      emit(event.progress);
      return true;
    },
    extractResult: event => (
      event.kind === 'projection-result'
        ? { matched: true, result: event.result, error: event.error }
        : { matched: false }
    ),
    onResult: res => {
      (resultRefs[res.subkind] as ShallowRef<unknown>).value = res.data;
    },
  });

  function cancel() {
    activeSubkind.value = null;
    session.cancel();
  }

  function clearResult(subkind?: ProjectionSubkind) {
    if (subkind) {
      if (session.running.value && activeSubkind.value === subkind) cancel();
      resultRefs[subkind].value = null;
      session.error.value = '';
      return;
    }
    activeSubkind.value = null;
    session.resetSession();
    for (const slot of Object.values(resultRefs)) slot.value = null;
  }

  function dispose() {
    activeSubkind.value = null;
    session.dispose();
  }

  async function runProjection(input: ProjectionRunInput): Promise<ProjectionWorkflowResult | null> {
    const taskId = session.nextTask({ phase: 'preparing', completed: 0, total: 1, ratio: 0 });

    let serializedBase: ProjectionRunInput;
    try {
      serializedBase = serializeProjectionInput(input);
    } catch (cause) {
      activeSubkind.value = null;
      session.failTask(taskId, cause instanceof Error ? cause.message : '推演输入序列化失败。');
      return null;
    }

    activeSubkind.value = serializedBase.subkind;

    let serializedSets: ArtifactSetDefinition[];
    try {
      const sourceProject = serializedBase.target?.project ?? serializedBase.document!.project;
      const loadedSets = await resolveProjectionCandidateSets(
        sourceProject,
        serializedBase,
        loadArtifactSet,
        serializedBase.candidateSets,
      );
      serializedSets = unwrapReactivePlain(loadedSets);
    } catch (cause) {
      if (!session.isCurrent(taskId)) return null;
      activeSubkind.value = null;
      session.failTask(taskId, cause instanceof Error ? cause.message : '套装定义加载失败。');
      return null;
    }

    if (!session.isCurrent(taskId)) return null;

    const payload = { ...serializedBase, candidateSets: serializedSets } as ProjectionTaskPayload;
    const outcome = await session.dispatch(taskId, { taskId, kind: 'projection', payload });
    if (session.isCurrent(taskId)) {
      activeSubkind.value = null;
    }
    return outcome;
  }

  return {
    running: session.running,
    activeSubkind,
    progress: session.progress,
    error: session.error,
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
    runProjection,
    cancel,
    clearResult,
    dispose,
  };
}
