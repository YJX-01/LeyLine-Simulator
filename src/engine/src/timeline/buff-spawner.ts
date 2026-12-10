import {
  buildSetCounts,
  definitionKey,
  type Build,
  type DefinitionRef,
  type EffectDefinition,
  type Project,
  type TimelineBuff,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveRecordedAction,
} from '../calculation/project/action-resolution';
import { effectUnlocked } from '../calculation/runtime/effects';
import { grantedBuildEffects } from '../calculation/runtime/grants';

const TIMELINE_BUFF_MAX_MS = 3_600_000;
const PERMANENT_EVENT_BUFF_DURATION_MS = 10_000;

const tripleKey = (a: string, b: string, c: string): string => `${a.length}:${a}|${b.length}:${b}|${c}`;

function ownerUnlockView(build: Build) {
  return {
    ascension: build.ascension,
    constellation: build.constellation,
    refinement: build.refinement,
    setCounts: buildSetCounts(build),
    identity: {
      element: build.character.identity.element,
      weaponType: build.character.identity.weaponType,
      gameId: build.character.identity.gameId,
    },
  };
}

function durationFromEffects(effects: readonly EffectDefinition[], buffKey: string): number {
  let maxDuration = 0;
  for (const effect of effects) {
    const ref = effect.buff ?? effect.identity;
    if (definitionKey(ref) !== buffKey) continue;
    if (effect.lifetime.kind === 'interval') {
      maxDuration = Math.max(maxDuration, effect.lifetime.durationMs);
    } else {
      maxDuration = Math.max(maxDuration, PERMANENT_EVENT_BUFF_DURATION_MS);
    }
  }
  return maxDuration || PERMANENT_EVENT_BUFF_DURATION_MS;
}

/**
 * Spawn concrete TimelineBuff objects directly from:
 * 1. Explicit `spawnsBuffs` declarations on the acting actor's resolved `character-actions` metadata
 *    (or, when no actionStates definition is loaded, direct self-cast `kinds: ['action']` character buffs).
 * 2. Lightweight `onActionKinds` declarations on the acting actor's own equipped weapon and active artifact sets.
 *
 * Never calls `prepareProjectRuntime` and never scans teammates.
 */
export function spawnBuffsForRecords(
  project: Project,
  parentRecordIds: readonly string[],
): TimelineBuff[] {
  if (!parentRecordIds.length) return [];
  const parentSet = new Set(parentRecordIds);
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actionStatesByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state.actions.actions]));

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
  const addDraft = (actorId: string, parentId: string, buffRef: DefinitionRef, startMs: number, durationMs: number) => {
    if (startMs >= TIMELINE_BUFF_MAX_MS) return;
    const buffKey = definitionKey(buffRef);
    const key = tripleKey(actorId, buffKey, parentId);
    if (existingKeys.has(key)) return;
    const endMs = Math.min(TIMELINE_BUFF_MAX_MS, Math.max(startMs + 1, Math.round(startMs + durationMs)));
    const existing = drafts.get(key);
    if (existing) {
      if (endMs > existing.endMs) existing.endMs = endMs;
    } else {
      drafts.set(key, {
        id: allocateId(),
        actorId,
        buff: { namespace: buffRef.namespace, id: buffRef.id },
        startMs,
        endMs,
        parentId,
      });
    }
  };

  for (const record of project.timeline) {
    if (record.kind !== 'action' || !parentSet.has(record.id)) continue;
    const actor = actorsById.get(record.actor);
    const build = actor?.build;
    if (!build) continue;

    const unlock = ownerUnlockView(build);
    const talent = build.character.talents.find(item => item.id === record.skillId);
    const actionDefs = actionStatesByActor.get(record.actor);
    const resolved = actionDefs ? resolveRecordedAction(record, build, actionDefs) : {};
    const merged = resolved.action ? mergeActionVariantSpec(resolved.action, resolved.variantKey ?? record.actionVariant) : undefined;
    const actionKind = inferActionKind({
      actionKind: record.actionKind,
      actionVariant: resolved.variantKey ?? record.actionVariant,
      talentCategory: talent?.category,
      actionDefKind: resolved.action?.kind,
    });

    // 1. Character action-declared spawnsBuffs (or fallback to acting character's own cast-triggered buffs if no action table).
    if (merged && merged.spawnsBuffs.length > 0) {
      for (const spec of merged.spawnsBuffs) {
        if (spec.activation?.ascension !== undefined && build.ascension < spec.activation.ascension) continue;
        if (spec.activation?.constellation !== undefined && build.constellation < spec.activation.constellation) continue;
        addDraft(record.actor, record.id, spec.buff, record.timeMs + (spec.offsetMs ?? 0), spec.durationMs);
      }
    } else if (!actionDefs) {
      for (const { entity, effect } of grantedBuildEffects(build)) {
        if (entity !== build.character) continue;
        if (effect.trigger.kind !== 'event' || effect.trigger.duringTeamInterval) continue;
        if (!effectUnlocked(effect.activation, unlock)) continue;
        const branches = Array.isArray(effect.trigger.selector) ? effect.trigger.selector : [effect.trigger.selector];
        const matchesSelfCast = branches.some(branch =>
          branch.kinds.includes('action')
          && branch.actor === 'owner'
          && !branch.observation
          && (!branch.skillIds || (record.skillId !== undefined && branch.skillIds.includes(record.skillId)))
          && (!branch.categories || (talent !== undefined && branch.categories.includes(talent.category)))
          && (!branch.actionIds || (record.actionId !== undefined && branch.actionIds.includes(record.actionId))),
        );
        if (!matchesSelfCast) continue;
        const buffRef = effect.buff ?? effect.identity;
        const durationMs = effect.lifetime.kind === 'interval' ? effect.lifetime.durationMs : PERMANENT_EVENT_BUFF_DURATION_MS;
        addDraft(record.actor, record.id, buffRef, record.timeMs, durationMs);
      }
    }

    // 2. Acting actor's own equipped weapon buffs with `onActionKinds`.
    if (build.weapon?.metadata.buffs?.length) {
      const weaponEffects = build.weapon.calculation.bundle.effects;
      for (const buff of build.weapon.metadata.buffs) {
        if (!buff.onActionKinds?.includes(actionKind)) continue;
        const buffRef: DefinitionRef = { namespace: build.weapon.namespace, id: buff.id };
        const buffKey = definitionKey(buffRef);
        const matchingEffects = weaponEffects.filter(
          effect => definitionKey(effect.buff ?? effect.identity) === buffKey && effectUnlocked(effect.activation, unlock),
        );
        if (!matchingEffects.length) continue;
        addDraft(record.actor, record.id, buffRef, record.timeMs, durationFromEffects(matchingEffects, buffKey));
      }
    }

    // 3. Acting actor's own active artifact set buffs with `onActionKinds`.
    for (const set of build.sets) {
      const equippedCount = unlock.setCounts[set.id] ?? 0;
      const setEffects = set.calculation.bundle.effects;
      for (const piece of set.metadata.effects) {
        if (equippedCount < piece.pieces || !piece.buffs?.length) continue;
        for (const buff of piece.buffs) {
          if (!buff.onActionKinds?.includes(actionKind)) continue;
          const buffRef: DefinitionRef = { namespace: set.namespace, id: buff.id };
          const buffKey = definitionKey(buffRef);
          const matchingEffects = setEffects.filter(
            effect => definitionKey(effect.buff ?? effect.identity) === buffKey && effectUnlocked(effect.activation, unlock),
          );
          if (!matchingEffects.length) continue;
          addDraft(record.actor, record.id, buffRef, record.timeMs, durationFromEffects(matchingEffects, buffKey));
        }
      }
    }
  }

  const spawned = [...drafts.values()];
  if (!project.buffs) project.buffs = [];
  project.buffs.push(...spawned);
  return spawned;
}
