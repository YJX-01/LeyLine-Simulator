import { toRaw } from 'vue';
import type {
  AnalysisTargetSpec,
  OptimizationActorSpec,
  OptimizerProgress,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
} from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
  Project,
} from '@leyline/schema';
import type {
  AnalysisFeatureWorkerRequest,
  AnalysisFeatureWorkerResponse,
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
} from './types';
import { unwrapReactivePlain } from '../../shared/lib/clone-reactive';
import { createAnalysisWorkerSession } from '../../entities/project/analysis/use-analysis-worker';

interface UseArtifactOptimizerOptions {
  createWorker?: () => Worker;
  loadArtifactSet?: (id: string) => Promise<ArtifactSetDefinition>;
}

interface OptimizeArtifactsInput {
  document?: DamageCalculatorDocument;
  target?: AnalysisTargetSpec;
  inventory: readonly AccountArtifact[];
  options: ArtifactOptimizationOptions;
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  candidateSets?: readonly ArtifactSetDefinition[];
}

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

function addSetIdsFromConstraint(setConstraint: OptimizerSetConstraint | undefined, ids: Set<string>): void {
  if (!setConstraint) return;
  if (setConstraint.mode === 'set4' || setConstraint.mode === 'set2') {
    if (setConstraint.setId && setConstraint.setId !== 'none') ids.add(setConstraint.setId);
  } else if (setConstraint.mode === 'set22') {
    for (const [a, b] of setConstraint.pairs) {
      if (a && a !== 'none') ids.add(a);
      if (b && b !== 'none') ids.add(b);
    }
  }
}

function collectRequiredSetIds(
  setConstraint: OptimizerSetConstraint,
  teamActors: readonly OptimizationActorSpec[] | undefined,
  inventory: readonly AccountArtifact[],
): string[] {
  const ids = new Set<string>();
  addSetIdsFromConstraint(setConstraint, ids);
  for (const actor of teamActors ?? []) addSetIdsFromConstraint(actor.setConstraint, ids);
  for (const item of inventory) {
    const rawItem = toRaw(item);
    if (rawItem.mona?.setIdentityPending || !rawItem.real) continue;
    const setId = rawItem.real.setId;
    if (setId && setId !== 'none') ids.add(setId);
  }
  return [...ids];
}

function serializeOptimizerOptions(rawInput: ArtifactOptimizationOptions): ArtifactOptimizationOptions {
  const rawOptions = toRaw(rawInput);
  const statConstraints = sanitizeStatConstraints(rawOptions.statConstraints);
  const teamActors = rawOptions.teamActors?.map(actor => {
    const rawActor = toRaw(actor);
    const actorConstraints = sanitizeStatConstraints(rawActor.statConstraints);
    return {
      actorId: rawActor.actorId,
      ...(rawActor.setConstraint ? { setConstraint: unwrapReactivePlain(rawActor.setConstraint) } : {}),
      ...(actorConstraints ? { statConstraints: actorConstraints } : {}),
    };
  });
  return {
    setConstraint: unwrapReactivePlain(rawOptions.setConstraint),
    ...(statConstraints ? { statConstraints } : {}),
    ...(rawOptions.searchMode ? { searchMode: rawOptions.searchMode } : {}),
    ...(rawOptions.prefilterLimitPerBucket !== undefined
      ? { prefilterLimitPerBucket: rawOptions.prefilterLimitPerBucket }
      : {}),
    ...(rawOptions.topK !== undefined ? { topK: rawOptions.topK } : {}),
    ...(rawOptions.filter ? { filter: unwrapReactivePlain(rawOptions.filter) } : {}),
    ...(teamActors?.length ? { teamActors } : {}),
    ...(rawOptions.teamSetPreset ? { teamSetPreset: rawOptions.teamSetPreset } : {}),
  };
}

/**
 * Manage a dedicated streaming Web Worker for expected-damage artifact optimization,
 * deduplicated set-definition loading, immediate termination on cancel, and proxy-safe serialization.
 */
export function useArtifactOptimizer(options?: UseArtifactOptimizerOptions) {
  const loadArtifactSet = options?.loadArtifactSet ?? getArtifactSet;
  const session = createAnalysisWorkerSession<
    Extract<AnalysisFeatureWorkerRequest, { kind: 'optimize' }>,
    ArtifactOptimizationResult,
    OptimizerProgress,
    Extract<AnalysisFeatureWorkerResponse, { kind: 'optimize-progress' | 'optimize-result' }>
  >({
    createWorker: options?.createWorker,
    onProgress: (event, emit) => {
      if (event.kind !== 'optimize-progress') return false;
      emit(event.progress);
      return true;
    },
    extractResult: event => (event.kind === 'optimize-result'
      ? { matched: true, result: event.result, error: event.error }
      : { matched: false }),
    workerErrorMessage: '圣遗物优化进程未完成，请重新计算。',
    missingResultMessage: '圣遗物优化未返回结果。',
  });

  async function resolveCandidateSets(
    project: Project,
    inventory: readonly AccountArtifact[],
    setConstraint: OptimizerSetConstraint,
    teamActors: readonly OptimizationActorSpec[] | undefined,
    explicitSets?: readonly ArtifactSetDefinition[],
  ): Promise<ArtifactSetDefinition[]> {
    const setMap = new Map<string, ArtifactSetDefinition>();
    for (const actor of project.candidate.actors) {
      for (const set of actor.build?.sets ?? []) setMap.set(set.id, set);
    }
    for (const set of explicitSets ?? []) setMap.set(set.id, set);

    const neededIds = collectRequiredSetIds(setConstraint, teamActors, inventory).filter(id => !setMap.has(id));
    if (neededIds.length > 0) {
      const settled = await Promise.allSettled(neededIds.map(id => loadArtifactSet(id)));
      for (const entry of settled) {
        if (entry.status === 'fulfilled') setMap.set(entry.value.id, entry.value);
      }
    }
    return [...setMap.values()];
  }

  /** Execute artifact optimization in a dedicated Worker, superseding any earlier run. */
  async function optimize(input: OptimizeArtifactsInput): Promise<ArtifactOptimizationResult | null> {
    const taskId = session.nextTask({
      evaluated: 0,
      pruned: 0,
      estimatedTotal: 0,
      ratio: 0,
      bestScore: 0,
      phase: 'pre-check',
    });

    let serializedDocument: DamageCalculatorDocument | undefined;
    let serializedTarget: AnalysisTargetSpec | undefined;
    let serializedInventory: AccountArtifact[];
    let serializedOptions: ArtifactOptimizationOptions;
    let serializedEquippedIds: string[] | undefined;
    let serializedFavoriteIds: string[] | undefined;
    let serializedExplicitSets: ArtifactSetDefinition[] | undefined;

    try {
      serializedDocument = input.document ? unwrapReactivePlain(input.document) : undefined;
      serializedTarget = input.target ? unwrapReactivePlain(input.target) : undefined;
      if (!serializedDocument && !serializedTarget) {
        throw new Error('缺少待优化的目标伤害数据。');
      }
      serializedInventory = unwrapReactivePlain([...toRaw(input.inventory)]);
      serializedOptions = serializeOptimizerOptions(input.options);
      serializedEquippedIds = input.equippedByOthersIds
        ? unwrapReactivePlain([...toRaw(input.equippedByOthersIds)])
        : undefined;
      serializedFavoriteIds = input.favoriteIds
        ? unwrapReactivePlain([...toRaw(input.favoriteIds)])
        : undefined;
      serializedExplicitSets = input.candidateSets
        ? unwrapReactivePlain([...toRaw(input.candidateSets)])
        : undefined;
    } catch (cause) {
      session.failTask(taskId, cause instanceof Error ? cause.message : '优化输入序列化失败。');
      return null;
    }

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
      serializedSets = unwrapReactivePlain(loadedSets);
    } catch (cause) {
      session.failTask(taskId, cause instanceof Error ? cause.message : '套装定义加载失败。');
      return null;
    }

    if (!session.isCurrent(taskId)) return null;

    return session.dispatch(taskId, {
      taskId,
      kind: 'optimize',
      ...(serializedDocument ? { document: serializedDocument } : {}),
      ...(serializedTarget ? { target: serializedTarget } : {}),
      inventory: serializedInventory,
      candidateSets: serializedSets,
      ...(input.actorId ? { actorId: input.actorId } : {}),
      ...(serializedEquippedIds ? { equippedByOthersIds: serializedEquippedIds } : {}),
      ...(serializedFavoriteIds ? { favoriteIds: serializedFavoriteIds } : {}),
      options: serializedOptions,
    });
  }

  return {
    running: session.running,
    progress: session.progress,
    error: session.error,
    result: session.result,
    optimize,
    cancel: session.cancel,
    clearResult: session.resetSession,
    dispose: session.dispose,
  };
}
