import { evaluateSingleHit, evaluateTimeline } from '@leyline/engine';
import type { AxisRequest, AxisResponse } from '../domain/workbench/axis-task';
import { evaluateLoadoutComparison } from '../domain/account/loadout-comparison';
import { pendingAxisResult } from '../domain/workbench/axis-task';

type WorkerRequest = AxisRequest & { singleHit?: { actorId: string; recordId: string } };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { taskId, session, revision, project, singleHit } = event.data;
  let response: AxisResponse;
  try {
    if (event.data.candidates) {
      response = evaluateLoadoutComparison(event.data);
    } else if (singleHit) {
      // Single-hit calculator fast path: populates point value, real breakdown, and diagnostics
      // without building legacy timeline formula.root / sources trees.
      const record = project.timeline.find(entry => entry.id === singleHit.recordId);
      const evaluated = evaluateSingleHit({
        project,
        actorId: singleHit.actorId,
        recordId: singleHit.recordId,
        includeEffects: true,
      });
      const definition = record?.damage?.hit.definition.id
        ?? record?.reactionEvent?.family
        ?? record?.sceneHit?.scene.id
        ?? '';
      const diagnostics = evaluated.real.issues?.map(item => ({
        code: item.code,
        path: `timeline.${singleHit.recordId}`,
        message: item.message,
      })) ?? [];
      response = {
        taskId,
        session,
        revision,
        result: {
          status: evaluated.status,
          points: [{
            id: singleHit.recordId,
            value: evaluated.value,
            formula: { definition, root: null, effects: [] },
            sources: [],
            real: evaluated.real,
          }],
          objectiveValue: evaluated.value,
          totalValue: evaluated.value,
          diagnostics,
          plan: null,
          ...(evaluated.effectInstances ? { effectInstances: evaluated.effectInstances } : {}),
        },
      };
    } else {
      response = { taskId, session, revision, result: evaluateTimeline(project) };
    }
  } catch (cause) {
    response = { taskId, session, revision, result: { ...pendingAxisResult(), status: 'invalid' }, error: cause instanceof Error ? cause.message : '候选计算输入无效。' };
  }
  self.postMessage(response);
};
