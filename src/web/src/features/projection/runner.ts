import {
  ProjectionWorkflowError,
  convertArtifactToProjectionInput,
  createArtifactRollAnalyzer,
  createFiveStarRollAnalyzer,
  runProjectionWorkflow,
  type ArtifactRollAnalyzer,
  type ProjectionArtifactInput,
  type ProjectionProgress,
  type ProjectionWorkflowErrorCode,
  type ProjectionWorkflowRequest,
  type ProjectionWorkflowResult,
  type ProjectionWorkflowTables,
} from '@leyline/engine';
import {
  getArtifactProbabilityTable,
  getArtifactRollTable,
  getFiveStarSubstatTiers,
} from '@leyline/game-data/artifact-probability';
import type {
  AccountArtifact,
  ArtifactMainTable,
  ArtifactProbabilityTable,
  FiveStarSubstatTierTable,
} from '@leyline/schema';
import {
  resolveAnalysisTargetSpec,
  toArtifactPoolEntry,
  toEligibleArtifactPool,
} from '../../entities/project/analysis/engine-adapters';
import type {
  ProjectionTaskPayload,
} from './types';

interface ProjectionTaskCallbacks {
  onProgress?: (progress: ProjectionProgress) => void;
  shouldAbort?: () => boolean;
}

const defaultRollAnalyzer = createArtifactRollAnalyzer(getArtifactRollTable());

function resolveRollAnalyzer(substatTiers: FiveStarSubstatTierTable): ArtifactRollAnalyzer {
  return substatTiers === getFiveStarSubstatTiers()
    ? defaultRollAnalyzer
    : createFiveStarRollAnalyzer(substatTiers);
}

function formatProjectionError(error: ProjectionWorkflowError): string {
  const messages: Record<ProjectionWorkflowErrorCode, string> = {
    MISSING_TARGET_RECORDS: '缺少待推演的目标伤害记录。',
    MISSING_TARGET_DATA: '缺少待推演的目标伤害数据。',
    MISSING_ACTOR: '缺少目标角色信息。',
    NO_ACTORS: '请至少选择一名参与推演的角色。',
    MISSING_ACTOR_BUILD: `角色 ${error.actorLabel ?? ''} 缺少可用配装数据。`,
    INVALID_DUST_PIECE: '启圣之尘推演仅支持有效的五星圣遗物。',
    INVALID_UPGRADE_PIECE: '胚子强化推演仅支持有效的五星圣遗物。',
  };
  return messages[error.code];
}

function toWorkflowRequest(payload: ProjectionTaskPayload): ProjectionWorkflowRequest {
  const target = resolveAnalysisTargetSpec(payload);
  if (!target) {
    if (payload.target?.source === 'timeline') throw new Error('缺少待推演的目标伤害记录。');
    if (!(payload.document?.project ?? payload.target?.project)) throw new Error('缺少待推演的目标伤害数据。');
    throw new Error('缺少待推演的目标伤害记录。');
  }
  const { document: _document, ...rest } = payload;
  const base = {
    target,
    ...(payload.actorId ? { actorId: payload.actorId } : {}),
    candidateSets: payload.candidateSets,
    ...(payload.statConstraints ? { statConstraints: payload.statConstraints } : {}),
  };
  switch (rest.subkind) {
    case 'evolution':
    case 'team-evolution':
    case 'roi':
    case 'team-roi':
    case 'dust-rank':
    case 'team-dust-rank':
      return { ...rest, ...base, inventory: toEligibleArtifactPool(rest.inventory).entries };
    case 'dust-single':
      return { ...rest, ...base, targetArtifact: rest.targetArtifact ? toArtifactPoolEntry(rest.targetArtifact) : null };
    case 'upgrade':
      return { ...rest, ...base, candidateArtifact: rest.candidateArtifact ? toArtifactPoolEntry(rest.candidateArtifact) : null };
    case 'elixir':
    case 'team-elixir':
    case 'generate':
      return { ...rest, ...base };
  }
}

/** Convert a 5-star `AccountArtifact` into a `ProjectionArtifactInput` with exact 口径 1 base-roll distributions. */
export function toProjectionArtifactInput(
  item: AccountArtifact,
  artifactMain: ArtifactMainTable,
  substatTiers: FiveStarSubstatTierTable = getFiveStarSubstatTiers(),
  probability: ArtifactProbabilityTable = getArtifactProbabilityTable(),
): ProjectionArtifactInput | null {
  const entry = toArtifactPoolEntry(item);
  if (!entry) return null;
  const tables: ProjectionWorkflowTables = {
    probability,
    substatTiers,
    rollAnalyzer: resolveRollAnalyzer(substatTiers),
  };
  return convertArtifactToProjectionInput(entry.id, entry.artifact, artifactMain, tables);
}

/** Dispatch any single-character or team artifact projection subkind to the unified `@leyline/engine` workflow. */
export function runProjectionTask(
  payload: ProjectionTaskPayload,
  callbacks?: ProjectionTaskCallbacks,
): ProjectionWorkflowResult {
  const tables: ProjectionWorkflowTables = {
    probability: getArtifactProbabilityTable(),
    substatTiers: getFiveStarSubstatTiers(),
    rollAnalyzer: defaultRollAnalyzer,
  };
  try {
    return runProjectionWorkflow(toWorkflowRequest(payload), tables, callbacks);
  } catch (error) {
    if (error instanceof ProjectionWorkflowError) {
      throw new Error(formatProjectionError(error));
    }
    throw error;
  }
}
