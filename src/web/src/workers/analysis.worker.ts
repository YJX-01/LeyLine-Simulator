import type { AnalysisFeatureWorkerRequest, AnalysisFeatureWorkerResponse } from '../features/analysis/types';
import type { ProjectionWorkerRequest, ProjectionWorkerResponse } from '../features/projection/types';
import type { ReverseWorkerRequest, ReverseWorkerResponse } from '../features/reverse/types';

export type AnalysisWorkerRequest =
  | AnalysisFeatureWorkerRequest
  | ReverseWorkerRequest
  | ProjectionWorkerRequest;

export type AnalysisWorkerResponse =
  | AnalysisFeatureWorkerResponse
  | ReverseWorkerResponse
  | ProjectionWorkerResponse;

let visualizationModule: Promise<typeof import('../features/analysis/visualization')> | undefined;
let optimizationModule: Promise<typeof import('../features/analysis/optimization')> | undefined;
let reverseModule: Promise<typeof import('../features/reverse/reverse-damage')> | undefined;
let projectionModule: Promise<typeof import('../features/projection/runner')> | undefined;

function loadVisualization() {
  return visualizationModule ??= import('../features/analysis/visualization');
}

function loadOptimization() {
  return optimizationModule ??= import('../features/analysis/optimization');
}

function loadReverseDamage() {
  return reverseModule ??= import('../features/reverse/reverse-damage');
}

function loadProjection() {
  return projectionModule ??= import('../features/projection/runner');
}

self.onmessage = async (event: MessageEvent<AnalysisWorkerRequest>) => {
  const payload = event.data;

  if (payload.kind === 'visualize') {
    let response: AnalysisWorkerResponse;
    try {
      const { runVisualizationAnalysis } = await loadVisualization();
      const input = payload.target ?? payload.document;
      if (!input) throw new Error('缺少可视化分析输入。');
      const result = runVisualizationAnalysis(input, payload.options);
      response = { taskId: payload.taskId, kind: 'visualize', result };
    } catch (cause) {
      response = {
        taskId: payload.taskId,
        kind: 'visualize',
        error: cause instanceof Error ? cause.message : '伤害可视化分析失败。',
      };
    }
    self.postMessage(response);
    return;
  }

  if (payload.kind === 'optimize') {
    let response: AnalysisWorkerResponse;
    try {
      const { runArtifactOptimization } = await loadOptimization();
      const result = runArtifactOptimization(
        {
          document: payload.document,
          target: payload.target,
          inventory: payload.inventory,
          candidateSets: payload.candidateSets,
          actorId: payload.actorId,
          equippedByOthersIds: payload.equippedByOthersIds,
          favoriteIds: payload.favoriteIds,
          options: payload.options,
        },
        {
          onProgress: progress => {
            const progressResponse: AnalysisWorkerResponse = {
              taskId: payload.taskId,
              kind: 'optimize-progress',
              progress,
            };
            self.postMessage(progressResponse);
          },
        },
      );
      response = { taskId: payload.taskId, kind: 'optimize-result', result };
    } catch (cause) {
      response = {
        taskId: payload.taskId,
        kind: 'optimize-result',
        error: cause instanceof Error ? cause.message : '圣遗物优化失败。',
      };
    }
    self.postMessage(response);
    return;
  }

  if (payload.kind === 'reverse') {
    let response: AnalysisWorkerResponse;
    try {
      const { runReverseDamageSearch } = await loadReverseDamage();
      const result = runReverseDamageSearch(payload.input, {
        onProgress: progress => {
          const progressResponse: AnalysisWorkerResponse = {
            taskId: payload.taskId,
            kind: 'reverse-progress',
            progress,
          };
          self.postMessage(progressResponse);
        },
      });
      response = { taskId: payload.taskId, kind: 'reverse-result', result };
    } catch (cause) {
      response = {
        taskId: payload.taskId,
        kind: 'reverse-result',
        error: cause instanceof Error ? cause.message : '伤害反推失败。',
      };
    }
    self.postMessage(response);
    return;
  }

  if (payload.kind === 'projection') {
    let response: AnalysisWorkerResponse;
    try {
      const { runProjectionTask } = await loadProjection();
      const result = runProjectionTask(payload.payload, {
        onProgress: progress => {
          const progressResponse: AnalysisWorkerResponse = {
            taskId: payload.taskId,
            kind: 'projection-progress',
            progress,
          };
          self.postMessage(progressResponse);
        },
      });
      response = { taskId: payload.taskId, kind: 'projection-result', result };
    } catch (cause) {
      response = {
        taskId: payload.taskId,
        kind: 'projection-result',
        error: cause instanceof Error ? cause.message : '圣遗物推演计算失败。',
      };
    }
    self.postMessage(response);
    return;
  }

  const unsupportedResponse: AnalysisWorkerResponse = {
    taskId: (payload as { taskId?: number }).taskId ?? 0,
    kind: 'visualize',
    error: `不支持的分析任务类型：${String((payload as { kind?: unknown }).kind)}`,
  };
  self.postMessage(unsupportedResponse);
};
