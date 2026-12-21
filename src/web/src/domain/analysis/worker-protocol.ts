import type { OptimizerProgress } from '@leyline/engine';
import type {
  AccountArtifact,
  ArtifactSetDefinition,
  DamageCalculatorDocument,
} from '@leyline/schema';
import type {
  ProjectionProgressPayload,
  ProjectionTaskPayload,
  ProjectionTaskResult,
} from '../projection/types';
import type {
  ArtifactOptimizationOptions,
  ArtifactOptimizationResult,
  ReverseDamageInput,
  ReverseDamageProgress,
  ReverseDamageResult,
  VisualizationAnalysisResult,
  VisualizationOptions,
  VisualizationTargetInput,
} from './types';

export type AnalysisWorkerRequest =
  | {
      taskId: number;
      kind: 'visualize';
      document?: DamageCalculatorDocument;
      target?: VisualizationTargetInput;
      options: VisualizationOptions;
    }
  | {
      taskId: number;
      kind: 'optimize';
      document?: DamageCalculatorDocument;
      target?: VisualizationTargetInput;
      inventory: readonly AccountArtifact[];
      candidateSets: readonly ArtifactSetDefinition[];
      actorId?: string;
      equippedByOthersIds?: readonly string[];
      favoriteIds?: readonly string[];
      options: ArtifactOptimizationOptions;
    }
  | {
      taskId: number;
      kind: 'reverse';
      input: ReverseDamageInput;
    }
  | {
      taskId: number;
      kind: 'projection';
      payload: ProjectionTaskPayload;
    };

export type AnalysisWorkerResponse =
  | { taskId: number; kind: 'visualize'; result?: VisualizationAnalysisResult; error?: string }
  | { taskId: number; kind: 'optimize-progress'; progress: OptimizerProgress }
  | { taskId: number; kind: 'optimize-result'; result?: ArtifactOptimizationResult; error?: string }
  | { taskId: number; kind: 'reverse-progress'; progress: ReverseDamageProgress }
  | { taskId: number; kind: 'reverse-result'; result?: ReverseDamageResult; error?: string }
  | { taskId: number; kind: 'projection-progress'; progress: ProjectionProgressPayload }
  | { taskId: number; kind: 'projection-result'; result?: ProjectionTaskResult; error?: string };
