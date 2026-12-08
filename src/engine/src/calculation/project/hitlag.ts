import {
  derivedSourceKey, subjectFacts, type ActionKind,
  type Project,
} from '@leyline/schema';
import { inferActionKind, mergeActionVariantSpec, resolveRecordedAction } from './action-resolution';
import { declaredHitTimings, resolveHitlagExtension, timeDirectHits } from '../../timeline/direct-hit-timing';
import { resolveActionTiming } from '../../timeline/generic-timing';
import { createManualHitIndex, reconcileManualHitsForAction } from '../../timeline/hit-reconciliation';

export { resolveHitlagExtension } from '../../timeline/direct-hit-timing';

export interface ActorHitlagExtension {
  actorId: string;
  atMs: number;
  extensionMs: number;
}

/**
 * Extend a character-clock interval end timestamp by all non-deployable melee hitlag pauses
 * experienced by `actorId` while the interval is active (`startMs <= atMs < currentEndMs`).
 */
export function extendEndByActorHitlag(
  startMs: number,
  baseEndMs: number,
  until: number,
  actorId: string | undefined,
  extensions: readonly ActorHitlagExtension[] | undefined,
): number {
  let end = Math.min(until, baseEndMs);
  if (!actorId || !extensions?.length || end >= 3600001) return end;
  for (const ext of extensions) {
    if (ext.actorId !== actorId) continue;
    if (ext.atMs < startMs) continue;
    if (ext.atMs >= end) break;
    end = Math.min(until, end + ext.extensionMs);
  }
  return end;
}

type HitlagWorld = Pick<Project, 'candidate' | 'timeline' | 'actionStates' | 'timing' | 'suppressedDerivedSlots'>;

/**
 * Collect chronological non-deployable melee hitlag pause events per actor when `timing.enableHitlag` is active.
 * Deployable hits (`hitlag.deployable === true`) and summon ticks never pause a character's personal clock.
 */
export function collectActorHitlagExtensions(
  world: HitlagWorld,
  rejected: ReadonlySet<string> = new Set(),
  readSpeed?: (record: Project['timeline'][number], kind: ActionKind) => number,
): ActorHitlagExtension[] {
  if (!world.timing?.enableHitlag || !world.actionStates?.length) return [];

  const actorsById = new Map(world.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map(world.actionStates.map(state => [state.actorId, state]));
  const recordsById = new Map(world.timeline.map(record => [record.id, record]));

  const ordered = [...world.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  const actionIds = new Set(ordered.filter(r => r.kind === 'action').map(r => r.id));
  const existing = new Map(ordered.flatMap(record => record.derivedFrom ? [[derivedSourceKey(record.derivedFrom), record] as const] : []));
  const suppressed = new Set(world.suppressedDerivedSlots?.map(derivedSourceKey));
  const manualIndex = createManualHitIndex(ordered, actionIds);
  const adopted = new Set<string>();
  const extensions: ActorHitlagExtension[] = [];
  const addPause = (actorId: string, atMs: number, extensionMs: number) => {
    if (extensionMs > 0) extensions.push({ actorId, atMs, extensionMs });
  };
  const missed = (record: Project['timeline'][number]) => {
    const facts = subjectFacts(record.damage?.facts, { kind: 'event' });
    return [facts?.targetsHit, facts?.targetsDamaged].some(fact => fact?.value?.kind === 'quantity' && fact.value.value === 0);
  };

  for (const record of ordered) {
    if (record.kind !== 'action' || rejected.has(record.id)) continue;
    const build = actorsById.get(record.actor)?.build;
    const resolved = resolveRecordedAction(record, build, actionStatesByActor.get(record.actor)?.actions.actions);
    if (!resolved.action) continue;
    const variant = resolved.variantKey ?? record.actionVariant;
    const spec = mergeActionVariantSpec(resolved.action, variant);
    if (!spec.hits.some(hit => hit.hitlag ?? spec.frames?.hitlag)) continue;
    const kind = inferActionKind({ actionKind: record.actionKind, actionVariant: variant, actionDefKind: resolved.action.kind,
      talentCategory: build?.character.talents.find(t => t.id === record.skillId)?.category });
    const speedAffected = spec.behavior?.attackSpeedAffected ?? (kind === 'normal' || kind === 'charged');
    const speed = speedAffected ? readSpeed?.(record, kind) ?? 1 : 1;
    const timing = resolveActionTiming({ kind, variant, actionDef: resolved.action, weaponType: build?.character.identity.weaponType,
      durationOverrideMs: record.durationOverrideMs });
    const duration = timing.timingSource === 'override' ? timing.durationMs : Math.round(timing.durationMs / speed);
    const { slots } = timeDirectHits(declaredHitTimings(spec, timing, speed, duration), record.timeMs, timing.fps, true, timing.cancelMs);
    const matched = reconcileManualHitsForAction({
      actionRecordId: record.id, actorId: record.actor, build, manualRecords: ordered, manualHitIndex: manualIndex,
      adoptedManualIds: adopted, existingDerivedByKey: existing,
      slots: slots.map(slot => ({ ...slot, actionRecordId: record.id, actorId: record.actor, baseTimeMs: slot.landTimeMs })),
    });
    for (const slot of slots) {
      const key = derivedSourceKey({ actionRecordId: record.id, slotKey: slot.slotKey, ordinal: slot.ordinal });
      const actual = existing.get(key) ?? matched.get(key);
      if (actual) adopted.add(actual.id);
      if (suppressed.has(key) || actual && missed(actual)) continue;
      addPause(record.actor, actual?.timeMs ?? slot.landTimeMs, slot.extensionMs);
    }
  }

  for (const record of ordered) {
    const actionState = actionStatesByActor.get(record.actor);
    if (!actionState || adopted.has(record.id)) continue;
    if (record.kind === 'damage' && record.damage) {
      // Summon ticks are deployables and do not pause the character's personal clock.
      if (record.derivedFrom?.slotKey.startsWith('summon:')) continue;
      if (record.derivedFrom && rejected.has(record.derivedFrom.actionRecordId)) continue;

      if (missed(record) || record.sourceEventIds?.some(id => rejected.has(id))) continue;
      const parentAction = record.derivedFrom ? recordsById.get(record.derivedFrom.actionRecordId) : undefined;
      const actionDef = (record.actionId
        ? actionState.actions.actions.find(entry => entry.id === record.actionId)
        : undefined)
        ?? (parentAction?.actionId
          ? actionState.actions.actions.find(entry => entry.id === parentAction.actionId)
          : undefined)
        ?? actionState.actions.actions.find(entry =>
          entry.hits.some(hit => hit.hitId === record.damage!.hit.hitId)
          || Object.values(entry.variants ?? {}).some(variant => variant.hits?.some(hit => hit.hitId === record.damage!.hit.hitId)),
        );
      if (!actionDef) continue;

      const spec = mergeActionVariantSpec(actionDef, parentAction?.actionVariant ?? record.actionVariant);
      // Skip if this hitId belongs to a deployable summon cadence rather than a direct character strike.
      const hitDecl = spec.hits.find(hit => hit.hitId === record.damage!.hit.hitId);
      if (!hitDecl && spec.summonCadences.some(cadence => cadence.hitId === record.damage!.hit.hitId && cadence.deployable !== false)) {
        continue;
      }
      const hitlag = hitDecl?.hitlag ?? spec.frames?.hitlag ?? null;
      addPause(record.actor, record.timeMs, resolveHitlagExtension(hitlag, spec.frames?.fps ?? 60).ms);
    }
  }

  extensions.sort((a, b) => a.atMs - b.atMs || a.actorId.localeCompare(b.actorId));
  const grouped: ActorHitlagExtension[] = [];
  for (const pause of extensions) {
    const last = grouped.at(-1);
    if (last && last.atMs === pause.atMs && last.actorId === pause.actorId) last.extensionMs += pause.extensionMs;
    else grouped.push(pause);
  }
  return grouped;
}
