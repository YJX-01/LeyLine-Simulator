import type {
  AnalysisTargetSpec,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
  ProjectionProgress,
  ProjectionWorkflowRequest,
  ProjectionWorkflowResult,
} from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
} from '@leyline/schema';

export type ProjectionTabId = 'evolution' | 'roi' | 'reroll' | 'generator';
export type ProjectionRerollSubtab = 'dust' | 'elixir' | 'upgrade';
export type ProjectionScopeMode = 'single' | 'team';

export interface TeamActorInputOption {
  actorId: string;
  actorName: string;
  setConstraint: OptimizerSetConstraint;
  statConstraints?: OptimizerStatConstraints;
}

export interface ProjectionTargetPayload {
  document?: DamageCalculatorDocument;
  target?: AnalysisTargetSpec;
  actorId?: string;
  candidateSets: readonly ArtifactSetDefinition[];
  statConstraints?: OptimizerStatConstraints;
}

export type ProjectionTaskPayload = ProjectionWorkflowRequest<
  AccountArtifact,
  ProjectionTargetPayload,
  TeamActorInputOption
>;

export type ProjectionTaskFor<K extends ProjectionTaskPayload['subkind']> = Extract<
  ProjectionTaskPayload,
  { subkind: K }
>;

export type ProjectionWorkerRequest = {
  taskId: number;
  kind: 'projection';
  payload: ProjectionTaskPayload;
};

export type ProjectionWorkerResponse =
  | { taskId: number; kind: 'projection-progress'; progress: ProjectionProgress }
  | { taskId: number; kind: 'projection-result'; result?: ProjectionWorkflowResult; error?: string };
