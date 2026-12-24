import {
  filterArtifactPool,
  runArtifactOptimizationWorkflow,
  type ArtifactOptimizationWorkflowResult,
  type ArtifactPoolEntry,
  type ArtifactPoolFilter,
  type FastArtifactPiece,
  type OptimizationWorkflowCandidate,
  type OptimizerProgress,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  Build,
  DamageCalculatorDocument,
  Project,
} from '@leyline/schema';
import type { AccountCharacter } from '../account/account';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateActorView,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
  VisualizationTargetInput,
} from './types';

interface FilterOptimizationCandidatesParams {
  inventory: readonly AccountArtifact[];
  artifactMain: Build['artifactMain'];
  filter?: OptimizerInventoryFilter;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
}

interface FilteredOptimizationCandidate {
  fastPiece: FastArtifactPiece;
  item: AccountArtifact;
}

interface RunArtifactOptimizationParams {
  document?: DamageCalculatorDocument;
  target?: VisualizationTargetInput;
  inventory: readonly AccountArtifact[];
  candidateSets: readonly ArtifactSetDefinition[];
  actorId?: string;
  equippedByOthersIds?: readonly string[];
  favoriteIds?: readonly string[];
  options: ArtifactOptimizationOptions;
}

interface ArtifactOptimizationCallbacks {
  onProgress?: (progress: OptimizerProgress) => void;
  shouldAbort?: () => boolean;
}

const REASON_MESSAGES: Readonly<Record<NonNullable<ArtifactOptimizationWorkflowResult['reasonCode']>, string>> = {
  MISSING_RECORDS: '缺少待优化的伤害记录。',
  MISSING_ACTOR_BUILD: '目标角色缺少配装数据。',
  MISSING_TIMELINE_BUILD: '时间轴项目缺少可用角色配装数据。',
  ABORTED: '优化已取消。',
};

function toPoolFilter(
  filter: OptimizerInventoryFilter | undefined,
  equippedByOthersIds?: readonly string[],
  favoriteIds?: readonly string[],
): ArtifactPoolFilter | undefined {
  if (!filter) return undefined;
  return {
    ...(filter.minLevel !== undefined ? { minLevel: filter.minLevel } : {}),
    ...(filter.fiveStarOnly !== undefined ? { fiveStarOnly: filter.fiveStarOnly } : {}),
    ...(filter.excludeEquippedByOthers ? { excludeIds: new Set(equippedByOthersIds ?? []) } : {}),
    ...(filter.favoritesOnly ? { includeIds: new Set(favoriteIds ?? []) } : {}),
    ...(filter.mainStats ? { mainStats: filter.mainStats } : {}),
  };
}

function toEligiblePool(inventory: readonly AccountArtifact[]): {
  entries: ArtifactPoolEntry[];
  itemById: Map<string, AccountArtifact>;
} {
  const entries: ArtifactPoolEntry[] = [];
  const itemById = new Map<string, AccountArtifact>();
  for (const item of inventory) {
    if (item.mona?.setIdentityPending || !item.real || itemById.has(item.id)) continue;
    itemById.set(item.id, item);
    entries.push({ id: item.id, artifact: item.real });
  }
  return { entries, itemById };
}

function mapCandidateToView(
  candidate: OptimizationWorkflowCandidate,
  itemById: ReadonlyMap<string, AccountArtifact>,
): OptimizationCandidateView | null {
  const resolvePieces = (ids: readonly string[]) => {
    const out: AccountArtifact[] = [];
    for (const id of ids) {
      const item = itemById.get(id);
      if (!item) return null;
      out.push(item);
    }
    return out;
  };
  const pieces = resolvePieces(candidate.pieceIds);
  if (!pieces) return null;
  let actors: OptimizationCandidateActorView[] | undefined;
  if (candidate.actors) {
    actors = [];
    for (const { pieceIds, ...slice } of candidate.actors) {
      const actorPieces = resolvePieces(pieceIds);
      if (!actorPieces) return null;
      actors.push({ ...slice, pieces: actorPieces });
    }
  }
  const { pieceIds: _omitIds, actors: _omitActors, ...rest } = candidate;
  return { ...rest, pieces, ...(actors ? { actors } : {}) };
}

/**
 * Collect artifact IDs equipped by account characters outside the active set of participating
 * timeline actors (when `includedActorIds` is omitted, excludes only characters outside the team).
 */
export function collectEquippedOutsideTeamIds(
  characters: readonly Pick<AccountCharacter, 'id' | 'build' | 'showcase' | 'equipment'>[],
  project: Project | undefined,
  includedActorIds?: readonly string[],
): string[] {
  const includedSet = includedActorIds ? new Set(includedActorIds) : null;
  const activeCharIds = new Set<string>();
  const ids = new Set<string>();
  for (const actor of project?.candidate.actors ?? []) {
    if (includedSet && !includedSet.has(actor.id)) {
      for (const piece of actor.build?.artifacts ?? []) {
        const itemId = piece.inventory?.itemId ?? piece.id;
        if (itemId) ids.add(itemId);
      }
      continue;
    }
    if (actor.build?.character.id) activeCharIds.add(actor.build.character.id);
  }
  for (const character of characters) {
    const entryCharId = character.build?.character.id ?? character.showcase?.build.character.id ?? character.id;
    if (activeCharIds.has(entryCharId)) continue;
    for (const artifactId of Object.values(character.equipment)) {
      if (artifactId) ids.add(artifactId);
    }
  }
  return [...ids];
}

/**
 * Filter account artifacts against inventory criteria and convert each eligible piece
 * into a numeric `FastArtifactPiece` using the canonical main-stat lookup table.
 */
export function filterOptimizationCandidates(
  params: FilterOptimizationCandidatesParams,
): FilteredOptimizationCandidate[] {
  const { entries, itemById } = toEligiblePool(params.inventory);
  const poolFilter = toPoolFilter(params.filter, params.equippedByOthersIds, params.favoriteIds);
  return filterArtifactPool(entries, params.artifactMain, poolFilter).map(entry => ({
    item: itemById.get(entry.id)!,
    fastPiece: entry.fastPiece,
  }));
}

/**
 * Run expected-damage artifact optimization on either a static calculator document or a unified
 * dynamic timeline target (single-actor or multi-actor joint), then map results to account views.
 */
export function runArtifactOptimization(
  params: RunArtifactOptimizationParams,
  callbacks?: ArtifactOptimizationCallbacks,
): ArtifactOptimizationResult {
  const isTimeline = params.target?.source === 'timeline';
  const project = isTimeline ? params.target!.project : (params.document?.project ?? params.target?.project);
  const recordIds = isTimeline
    ? params.target!.recordIds
    : (params.document?.recordId ? [params.document.recordId] : (params.target?.recordIds ?? []));
  if (!project || !recordIds.length) {
    return {
      status: 'unsupported',
      baselineDamage: null,
      candidates: [],
      stats: { evaluated: 0, pruned: 0, elapsedMs: 0, usPerEval: 0, patternCount: 0 },
      candidatePieceCount: 0,
      hasNonMonotonicWarning: false,
      ...(isTimeline ? { mode: params.options.teamActors?.length ? 'team' : 'single', recordCount: 0 } : {}),
      message: isTimeline ? '缺少待优化的目标伤害记录。' : '缺少待优化的伤害记录。',
    };
  }

  const { entries, itemById } = toEligiblePool(params.inventory);
  const poolFilter = toPoolFilter(params.options.filter, params.equippedByOthersIds, params.favoriteIds);
  const resolvedActorId = params.actorId ?? params.document?.actorId ?? params.target?.actorId;
  const result = runArtifactOptimizationWorkflow(
    {
      target: {
        source: isTimeline ? 'timeline' : 'calculator',
        project,
        recordIds,
        ...(resolvedActorId ? { actorId: resolvedActorId } : {}),
      },
      inventory: entries,
      candidateSets: params.candidateSets,
      ...(resolvedActorId ? { actorId: resolvedActorId } : {}),
      config: {
        setConstraint: params.options.setConstraint,
        ...(params.options.statConstraints ? { statConstraints: params.options.statConstraints } : {}),
        ...(params.options.searchMode ? { searchMode: params.options.searchMode } : {}),
        ...(params.options.prefilterLimitPerBucket !== undefined
          ? { prefilterLimitPerBucket: params.options.prefilterLimitPerBucket }
          : {}),
        ...(params.options.topK !== undefined ? { topK: params.options.topK } : {}),
        ...(poolFilter ? { filter: poolFilter } : {}),
        ...(params.options.teamActors ? { teamActors: params.options.teamActors } : {}),
        ...(params.options.teamSetPreset ? { teamSetPreset: params.options.teamSetPreset } : {}),
      },
    },
    callbacks,
  );

  const { reasonCode, message: rawMessage, candidates: rawCandidates, ...summary } = result;
  const candidates = rawCandidates
    .map(candidate => mapCandidateToView(candidate, itemById))
    .filter((entry): entry is OptimizationCandidateView => entry !== null);
  const localizedMessage = rawMessage ?? (reasonCode ? REASON_MESSAGES[reasonCode] : undefined);
  return { ...summary, candidates, ...(localizedMessage !== undefined ? { message: localizedMessage } : {}) };
}
