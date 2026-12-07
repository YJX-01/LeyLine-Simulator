import {
  subjectFacts,
  type HitlagDeclaration,
  type Project,
} from '@leyline/schema';
import { mergeActionVariantSpec, resolveCharacterActionDef, resolveRecordedAction } from './action-resolution';

export interface ActorHitlagExtension {
  actorId: string;
  atMs: number;
  extensionMs: number;
}

export function resolveHitlagExtension(
  hitlag: HitlagDeclaration | null | undefined,
  fps: number,
): { ms: number; unmeasured: boolean } {
  if (!hitlag) return { ms: 0, unmeasured: false };
  if (hitlag.haltFrames === null || hitlag.factor === null) return { ms: 0, unmeasured: true };
  if (hitlag.haltFrames <= 0 || hitlag.factor >= 1) return { ms: 0, unmeasured: false };
  return {
    ms: Math.max(0, Math.round(hitlag.haltFrames * (1 - hitlag.factor) * 1000 / Math.max(1, fps))),
    unmeasured: false,
  };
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

type HitlagWorld = Pick<Project, 'candidate' | 'timeline' | 'actionStates' | 'timing'>;

/**
 * Collect chronological non-deployable melee hitlag pause events per actor when `timing.enableHitlag` is active.
 * Deployable hits (`hitlag.deployable === true`) and summon ticks never pause a character's personal clock.
 */
export function collectActorHitlagExtensions(
  world: HitlagWorld,
  rejected: ReadonlySet<string> = new Set(),
): ActorHitlagExtension[] {
  if (!world.timing?.enableHitlag || !world.actionStates?.length) return [];

  const actorsById = new Map(world.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map(world.actionStates.map(state => [state.actorId, state]));
  const recordsById = new Map(world.timeline.map(record => [record.id, record]));

  // Track which actions already have materialized damage children so we never double-count hitlag.
  const actionsWithDamageChildren = new Set<string>();
  for (const record of world.timeline) {
    if (record.kind === 'damage' && record.derivedFrom?.actionRecordId) {
      actionsWithDamageChildren.add(record.derivedFrom.actionRecordId);
    }
  }

  const ordered = [...world.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  const extensions: ActorHitlagExtension[] = [];

  for (const record of ordered) {
    const actionState = actionStatesByActor.get(record.actor);
    if (!actionState) continue;
    const actor = actorsById.get(record.actor);
    const build = actor?.build;

    if (record.kind === 'damage' && record.damage) {
      // Summon ticks are deployables and do not pause the character's personal clock.
      if (record.derivedFrom?.slotKey.startsWith('summon:')) continue;
      if (record.derivedFrom && rejected.has(record.derivedFrom.actionRecordId)) continue;

      const eventFacts = subjectFacts(record.damage.facts, { kind: 'event' });
      if (
        (eventFacts?.targetsDamaged?.value?.kind === 'quantity' && eventFacts.targetsDamaged.value.value === 0)
        || (eventFacts?.targetsHit?.value?.kind === 'quantity' && eventFacts.targetsHit.value.value === 0)
      ) {
        continue;
      }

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
      if (!hitlag || hitlag.deployable || hitlag.canBeDefenseHalted === false) continue;

      const ext = resolveHitlagExtension(hitlag, spec.frames?.fps ?? 60);
      if (ext.ms > 0) {
        extensions.push({
          actorId: record.actor,
          atMs: record.timeMs,
          extensionMs: ext.ms,
        });
      }
      continue;
    }

    if (record.kind === 'action' && !rejected.has(record.id) && !actionsWithDamageChildren.has(record.id)) {
      const resolved = record.actionId
        ? resolveRecordedAction(record, build, actionState.actions.actions)
        : resolveCharacterActionDef(actionState.actions.actions, {
            skillId: record.skillId,
            kind: record.actionKind,
            variant: record.actionVariant,
            ascension: build?.ascension,
            constellation: build?.constellation,
          });
      if (!resolved.action || resolved.locked) continue;
      const spec = mergeActionVariantSpec(resolved.action, resolved.variantKey ?? record.actionVariant);
      const fps = spec.frames?.fps ?? 60;
      let cumulativeLag = 0;
      for (const hitDecl of spec.hits) {
        const hitlag = hitDecl.hitlag ?? spec.frames?.hitlag ?? null;
        if (!hitlag || hitlag.deployable || hitlag.canBeDefenseHalted === false) continue;
        const ext = resolveHitlagExtension(hitlag, fps);
        if (ext.ms <= 0) continue;
        for (const offset of hitDecl.offsetsMs) {
          if (offset === null) continue;
          const atMs = Math.max(0, Math.min(3600000, record.timeMs + offset + cumulativeLag));
          extensions.push({
            actorId: record.actor,
            atMs,
            extensionMs: ext.ms,
          });
          cumulativeLag += ext.ms;
        }
      }
    }
  }

  extensions.sort((a, b) => a.atMs - b.atMs || a.actorId.localeCompare(b.actorId));
  return extensions;
}
