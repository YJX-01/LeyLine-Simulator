import type { AxisRequest, AxisResponse, EvaluationResult } from '@leyline/schema';
export type { AxisRequest, AxisResponse } from '@leyline/schema';

/** The empty result deliberately carries no values from the preceding revision. */
export function pendingTimelineResult(): EvaluationResult {
  return { status: 'partial', points: [], objectiveValue: null, totalValue: null, diagnostics: [], plan: null };
}

export function matchesTimelineTask(response: AxisResponse, request: AxisRequest): boolean {
  return response.taskId === request.taskId && response.session === request.session && response.revision === request.revision;
}
