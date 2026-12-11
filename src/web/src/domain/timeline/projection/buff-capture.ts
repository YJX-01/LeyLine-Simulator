import type { Project, EvaluationResult } from '@leyline/schema';

/**
 * Collects the exact set of effect instance IDs actually read by attribute captures for each actor.
 * Only marks instances reachable from a real `capture` trace node (or a legacy non-structured read
 * at a capture record), never by mere timestamp overlap.
 */
export function collectCapturedEffectInstancesByActor(
  project: Project,
  result: EvaluationResult,
): Map<string, Set<string>> {
  const byActor = new Map<string, Set<string>>();
  const add = (actorId: string, instanceId: string) => {
    let set = byActor.get(actorId);
    if (!set) {
      set = new Set<string>();
      byActor.set(actorId, set);
    }
    set.add(instanceId);
  };

  const recordsById = new Map(project.timeline.map(record => [record.id, record]));

  for (const point of result.points) {
    const trace = point.real?.structured?.trace;
    if (!trace?.length) continue;
    const nodesById = new Map(trace.map(node => [node.id, node]));
    for (const node of trace) {
      if (node.kind !== 'capture') continue;
      const captureActorId = node.context?.actorId ?? recordsById.get(point.id)?.actor;
      if (!captureActorId) continue;
      const visited = new Set<string>();
      const stack = [...node.dependencies];
      while (stack.length) {
        const depId = stack.pop()!;
        if (visited.has(depId)) continue;
        visited.add(depId);
        const dep = nodesById.get(depId);
        if (!dep) continue;
        if (dep.kind === 'effect' && dep.context?.effectInstanceId) {
          add(captureActorId, dep.context.effectInstanceId);
        }
        for (const childId of dep.dependencies) stack.push(childId);
      }
    }
  }

  const captureRecordsByActor = new Map<string, Set<string>>();
  for (const record of project.timeline) {
    const captureId = record.damage?.capture?.recordId;
    if (!captureId) continue;
    let set = captureRecordsByActor.get(record.actor);
    if (!set) {
      set = new Set<string>();
      captureRecordsByActor.set(record.actor, set);
    }
    set.add(captureId);
  }
  if (captureRecordsByActor.size > 0) {
    const knownInstanceIds = new Set((result.effectInstances ?? []).map(instance => instance.id));
    for (const read of result.reads ?? []) {
      if (read.id.startsWith('structured:')) continue;
      if (!captureRecordsByActor.get(read.actor)?.has(read.recordId)) continue;
      for (const dep of read.dependencies) {
        if (knownInstanceIds.has(dep)) add(read.actor, dep);
      }
    }
  }

  return byActor;
}
