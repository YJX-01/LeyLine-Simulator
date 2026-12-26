import {
  ProjectionWorkflowError,
  convertArtifactToProjectionInput,
  createArtifactRollAnalyzer,
  createFiveStarRollAnalyzer,
  runProjectionWorkflow,
  type AnalysisTargetSpec,
  type ArtifactPoolEntry,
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
import type {
  ProjectionTargetPayload,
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

function toPoolEntry(item: AccountArtifact): ArtifactPoolEntry | null {
  if (item.mona?.setIdentityPending || !item.real) return null;
  return { id: item.id, artifact: item.real };
}

function toPoolEntries(inventory: readonly AccountArtifact[]): ArtifactPoolEntry[] {
  const entries: ArtifactPoolEntry[] = [];
  for (const item of inventory) {
    const entry = toPoolEntry(item);
    if (entry) entries.push(entry);
  }
  return entries;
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

function toTargetSpec(payload: ProjectionTargetPayload): AnalysisTargetSpec {
  if (payload.target?.source === 'timeline') {
    return {
      source: 'timeline',
      project: payload.target.project,
      recordIds: payload.target.recordIds,
      ...(payload.target.actorId ? { actorId: payload.target.actorId } : {}),
    };
  }
  const sourceProject = payload.document?.project ?? payload.target?.project;
  const recordId = payload.document
    ? (payload.document.recordId ?? payload.target?.recordIds[0])
    : payload.target?.recordIds[0];
  if (!sourceProject) throw new Error('缺少待推演的目标伤害数据。');
  if (!recordId) throw new Error('缺少待推演的目标伤害记录。');
  const actorId = payload.actorId ?? payload.document?.actorId ?? payload.target?.actorId;
  return {
    source: 'calculator',
    project: sourceProject,
    recordIds: [recordId],
    ...(actorId ? { actorId } : {}),
  };
}

function toWorkflowRequest(payload: ProjectionTaskPayload): ProjectionWorkflowRequest {
  const { document: _document, ...rest } = payload;
  const base = {
    target: toTargetSpec(payload),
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
      return { ...rest, ...base, inventory: toPoolEntries(rest.inventory) };
    case 'dust-single':
      return { ...rest, ...base, targetArtifact: rest.targetArtifact ? toPoolEntry(rest.targetArtifact) : null };
    case 'upgrade':
      return { ...rest, ...base, candidateArtifact: rest.candidateArtifact ? toPoolEntry(rest.candidateArtifact) : null };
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
  if (item.mona?.setIdentityPending || !item.real) return null;
  const tables: ProjectionWorkflowTables = {
    probability,
    substatTiers,
    rollAnalyzer: resolveRollAnalyzer(substatTiers),
  };
  return convertArtifactToProjectionInput(item.id, item.real, artifactMain, tables);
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
