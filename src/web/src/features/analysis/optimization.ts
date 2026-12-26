import {
  filterArtifactPool,
  runArtifactOptimizationWorkflow,
  type AnalysisTargetSpec,
  type ArtifactOptimizationWorkflowResult,
  type FastArtifactPiece,
  type OptimizationWorkflowCandidate,
  type OptimizerProgress,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  Build,
  DamageCalculatorDocument,
} from '@leyline/schema';
import {
  resolveAnalysisTargetSpec,
  toArtifactPoolFilter,
  toEligibleArtifactPool,
} from '../../entities/project/analysis/engine-adapters';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  OptimizationCandidateActorView,
  OptimizationCandidateView,
  OptimizerInventoryFilter,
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
  target?: AnalysisTargetSpec;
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
 * Filter account artifacts against inventory criteria and convert each eligible piece
 * into a numeric `FastArtifactPiece` using the canonical main-stat lookup table.
 */
export function filterOptimizationCandidates(
  params: FilterOptimizationCandidatesParams,
): FilteredOptimizationCandidate[] {
  const { entries, itemById } = toEligibleArtifactPool(params.inventory);
  const poolFilter = toArtifactPoolFilter(params.filter, params.equippedByOthersIds, params.favoriteIds);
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
  const target = resolveAnalysisTargetSpec(params);
  if (!target) {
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

  const { entries, itemById } = toEligibleArtifactPool(params.inventory);
  const poolFilter = toArtifactPoolFilter(params.options.filter, params.equippedByOthersIds, params.favoriteIds);
  const result = runArtifactOptimizationWorkflow(
    {
      target,
      inventory: entries,
      candidateSets: params.candidateSets,
      ...(target.actorId ? { actorId: target.actorId } : {}),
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
