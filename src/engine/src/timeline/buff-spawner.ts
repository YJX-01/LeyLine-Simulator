import { definitionKey, type Project, type TimelineBuff } from '@leyline/schema';
import { compiledData } from '../calculation/core/compile';
import { prepareProjectRuntime } from '../calculation/project/project';
import { buffEndMs, buffSources, effectUnlocked, isFieldHandoff } from '../calculation/runtime/effects';

const TIMELINE_BUFF_MAX_MS = 3_600_000;
const PERMANENT_EVENT_BUFF_DURATION_MS = 10_000;

const tripleKey = (a: string, b: string, c: string): string => `${a.length}:${a}|${b.length}:${b}|${c}`;

/** Spawn concrete TimelineBuff objects for event-triggered buffs caused by the given parent records. */
export function spawnBuffsForRecords(
  project: Project,
  parentRecordIds: readonly string[],
): TimelineBuff[] {
  if (!parentRecordIds.length) return [];
  const parentSet = new Set(parentRecordIds);
  const prepared = prepareProjectRuntime({ ...project, buffs: undefined, effectRevisions: undefined });
  if (!prepared.ok) return [];
  const { runtime } = prepared;
  const data = compiledData(runtime.team.program);
  if (!data) return [];

  const validActorIds = new Set(runtime.context.actors.map(actor => actor.id));
  const usedIds = new Set<string>([
    ...project.timeline.map(record => record.id),
    ...(project.buffs ?? []).map(interval => interval.id),
  ]);
  let nextIndex = 1;
  const allocateId = (): string => {
    while (usedIds.has(`buff-${nextIndex}`)) nextIndex++;
    const id = `buff-${nextIndex++}`;
    usedIds.add(id);
    return id;
  };

  const existingKeys = new Set<string>();
  for (const interval of project.buffs ?? []) {
    if (interval.parentId !== undefined) {
      existingKeys.add(tripleKey(interval.actorId, definitionKey(interval.buff), interval.parentId));
    }
  }

  const drafts = new Map<string, TimelineBuff>();
  for (const owner of runtime.context.actors) {
    if (!runtime.builds.has(owner.id)) continue;
    for (const reference of owner.effects) {
      const definition = data.effects.get(definitionKey(reference));
      if (!definition || definition.trigger.kind !== 'event' || definition.trigger.duringTeamInterval) continue;
      if (!effectUnlocked(definition.activation, owner)) continue;
      const buffRef = definition.buff ?? reference;
      const buffKey = definitionKey(buffRef);
      const sources = buffSources(definition, runtime.context, owner.id, 'target');
      for (const match of sources) {
        if (match.source.confirmedBuff) continue;
        if (!parentSet.has(match.source.id)) continue;
        const startMs = match.source.timeMs;
        if (startMs >= TIMELINE_BUFF_MAX_MS) continue;
        const key = tripleKey(owner.id, buffKey, match.source.id);
        if (existingKeys.has(key)) continue;

        const rawEnd = definition.lifetime.kind === 'permanent'
          ? Math.min(TIMELINE_BUFF_MAX_MS, startMs + PERMANENT_EVENT_BUFF_DURATION_MS)
          : buffEndMs(definition, match.source, match.until, owner.id, runtime.context.hitlagExtensions);
        const endMs = Math.min(TIMELINE_BUFF_MAX_MS, Math.max(startMs + 1, Math.round(rawEnd)));
        const handoffRecipient = isFieldHandoff(definition)
          && match.source.actorId !== null
          && match.source.actorId !== owner.id
          && validActorIds.has(match.source.actorId)
          ? match.source.actorId
          : undefined;

        const existing = drafts.get(key);
        if (existing) {
          if (endMs > existing.endMs) existing.endMs = endMs;
          if (handoffRecipient && !existing.recipientId) existing.recipientId = handoffRecipient;
        } else {
          drafts.set(key, {
            id: allocateId(),
            actorId: owner.id,
            buff: { namespace: buffRef.namespace, id: buffRef.id },
            startMs,
            endMs,
            parentId: match.source.id,
            ...(handoffRecipient ? { recipientId: handoffRecipient } : {}),
          });
        }
      }
    }
  }

  const spawned = [...drafts.values()];
  if (!project.buffs) project.buffs = [];
  project.buffs.push(...spawned);
  return spawned;
}
