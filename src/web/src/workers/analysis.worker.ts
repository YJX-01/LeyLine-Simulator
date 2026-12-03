import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../domain/analysis/types';
import { runVisualizationAnalysis } from '../domain/analysis/visualization';

self.onmessage = (event: MessageEvent<AnalysisWorkerRequest>) => {
  const { taskId, kind, document, options } = event.data;
  let response: AnalysisWorkerResponse;
  try {
    if (kind !== 'visualize') {
      throw new Error(`不支持的分析任务类型：${String(kind)}`);
    }
    const result = runVisualizationAnalysis(document, options);
    response = { taskId, kind: 'visualize', result };
  } catch (cause) {
    response = {
      taskId,
      kind: 'visualize',
      error: cause instanceof Error ? cause.message : '伤害可视化分析失败。',
    };
  }
  self.postMessage(response);
};
