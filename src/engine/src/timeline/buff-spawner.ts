import {
  buildSetCounts,
  definitionKey,
  type Build,
  type DefinitionRef,
  type EffectDefinition,
  type Project,
  type TimelineBuff,
  type Value,
} from '@leyline/schema';
import {
  inferActionKind,
  mergeActionVariantSpec,
  resolveRecordedAction,
} from '../calculation/project/actions';
import { compareTimelineRecords } from '../calculation/project/project-primitives';
import { stackChoice } from '../calculation/runtime/condition-presets';
import {
  buildRecipientIdentity,
  classifyEffectRecipientScope,
  collectTeamConsumedConditionalTargets,
  effectRecipientMatches,
  effectUnlocked,
  grantedBuildEffects,
  isBuffVisibleInView,
  isFieldHandoff,
} from '../calculation/runtime/effects';
import {
  isMultiInstanceAdditiveBuff,
  upsertTimelineBuffInterval,
} from './buff-intervals';

const TIMELINE_BUFF_MAX_MS = 3_600_000;
const PERMANENT_EVENT_BUFF_DURATION_MS = 10_000;

const quadKey = (a: string, b: string, c: string, d: string): string => `${a.length}:${a}|${b.length}:${b}|${c.length}:${c}|${d}`;

function resolveSpawnRecipients(
  project: Project,
  ownerId: string,
  build: Build,
  buffKey: string,
): readonly (string | undefined)[] {
  const grants = grantedBuildEffects(build).filter(
    grant => definitionKey(grant.effect.buff ?? grant.effect.identity) === buffKey,
  );
  if (!grants.length) return [undefined];
  // Combined owner + excludeOwner team buffs (e.g. Kazuha C2 Autumn Whirlwind) cover both owner and teammates in one team-level bar.
  const coversOwnerAndTeammates = grants.some(grant => grant.effect.recipient.role === 'owner')
    && grants.some(grant => {
      const r = grant.effect.recipient;
      return r.role === 'team' && Boolean(r.excludeOwner)
        && !r.elements?.length && !r.weaponTypes?.length && !r.moonsign && !r.hexerei;
    });
  if (coversOwnerAndTeammates) return [undefined];
  const scopes = grants.map(grant => classifyEffectRecipientScope(grant.effect, grant.entity.calculation.bundle));
  if (scopes.includes('target') || scopes.includes('team')) return [undefined];
  if (scopes.includes('on-field')) return [ownerId];
  if (scopes.includes('specific')) {
    const isSingleTarget = grants.some(grant => isFieldHandoff(grant.effect) || grant.effect.recipient.role === 'fact-actor');
    if (isSingleTarget) {
      const teammate = project.candidate.actors.find(actor => actor.id !== ownerId)?.id;
      return [teammate ?? ownerId];
    }
    const isPerRecipientTeamFact = grants.every(grant => {
      const r = grant.effect.recipient;
      return r.role === 'team'
        && !r.excludeOwner
        && !r.elements?.length
        && !r.weaponTypes?.length
        && !r.moonsign
        && !r.hexerei;
    });
    if (isPerRecipientTeamFact) return [ownerId];
    const eligible = project.candidate.actors
      .filter(candidate =>
        grants.some(grant =>
          effectRecipientMatches(
            grant.effect.recipient,
            ownerId,
            candidate.id,
            buildRecipientIdentity(candidate.build),
          ) !== false,
        ),
      )
      .map(candidate => candidate.id);
    return eligible.length ? eligible : [ownerId];
  }
  return [undefined];
}

function resolveSpawnDefaultFacts(
  grants: ReturnType<typeof grantedBuildEffects>,
  ownerId: string,
  build: Build,
): Record<string, Value> | undefined {
  const facts: Record<string, Value> = {};
  for (const grant of grants) {
    const bundle = grant.entity.calculation.bundle;
    const stack = stackChoice(grant.effect.value, bundle, ownerId)
      ?? stackChoice(grant.effect.predicate, bundle, ownerId);
    if (!stack || Object.hasOwn(facts, stack.key)) continue;
    const max = stack.key === 'odette.splendorStacks' && build.constellation < 1
      ? Math.min(stack.max, 4)
      : stack.max;
    const count = stack.defaultValue !== undefined ? Math.min(stack.defaultValue, max) : max;
    facts[stack.key] = { kind: 'quantity', unit: 'count', value: count };
  }
  return Object.keys(facts).length ? facts : undefined;
}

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
 *    (or, when no actorActions definition is loaded, direct self-cast `kinds: ['action']` character buffs).
 * 2. Lightweight `onActionKinds` declarations on the acting actor's own equipped weapon and active artifact sets.
 *
 * Never calls `prepareProjectRuntime` and never scans teammates.
 */
export function spawnBuffsForRecords(
  project: Project,
  parentRecordIds: readonly string[],
  options?: { filterBuffKey?: (buffKey: string) => boolean },
): TimelineBuff[] {
  if (!parentRecordIds.length) return [];
  const parentSet = new Set(parentRecordIds);
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const actorActionsByActor = new Map((project.actorActions ?? []).map(entry => [entry.actorId, entry.actions.actions]));
  const consumedConditionalTargets = collectTeamConsumedConditionalTargets(project.candidate.actors);
  const grantsByActor = new Map(
    project.candidate.actors.map(actor => [actor.id, actor.build ? grantedBuildEffects(actor.build) : []]),
  );

  const usedIds = new Set<string>([
    ...project.timeline.map(record => record.id),
    ...(project.buffs ?? []).map(interval => interval.id),
    ...(project.stateOverrides ?? []).map(entry => entry.id),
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
      existingKeys.add(quadKey(interval.actorId, definitionKey(interval.buff), interval.parentId, interval.recipientId ?? ''));
    }
  }

  interface BuffDraft {
    buff: TimelineBuff;
    buffKey: string;
    multiMaxStacks?: number;
  }

  const filterBuffKey = options?.filterBuffKey;
  const drafts = new Map<string, BuffDraft>();
  const addDraft = (actorId: string, parentId: string, buffRef: DefinitionRef, startMs: number, durationMs: number) => {
    if (startMs >= TIMELINE_BUFF_MAX_MS) return;
    const buffKey = definitionKey(buffRef);
    if (filterBuffKey && !filterBuffKey(buffKey)) return;
    const ownerBuild = actorsById.get(actorId)?.build;
    const matchingGrants = ownerBuild
      ? (grantsByActor.get(actorId) ?? []).filter(
          grant => definitionKey(grant.effect.buff ?? grant.effect.identity) === buffKey,
        )
      : [];
    if (ownerBuild && matchingGrants.length > 0 && !isBuffVisibleInView(matchingGrants, 'timeline-combat', consumedConditionalTargets)) {
      return;
    }
    const multiInfo = ownerBuild ? isMultiInstanceAdditiveBuff(matchingGrants, actorId) : { multi: false as const };
    const defaultFacts = ownerBuild ? resolveSpawnDefaultFacts(matchingGrants, actorId, ownerBuild) : undefined;
    const recipients = ownerBuild ? resolveSpawnRecipients(project, actorId, ownerBuild, buffKey) : [undefined];
    const endMs = Math.min(TIMELINE_BUFF_MAX_MS, Math.max(startMs + 1, Math.round(startMs + durationMs)));
    for (const recipientId of recipients) {
      const key = quadKey(actorId, buffKey, parentId, recipientId ?? '');
      if (existingKeys.has(key)) continue;
      const existing = drafts.get(key);
      if (existing) {
        if (endMs > existing.buff.endMs) existing.buff.endMs = endMs;
      } else {
        drafts.set(key, {
          buff: {
            id: '',
            actorId,
            buff: { namespace: buffRef.namespace, id: buffRef.id },
            startMs,
            endMs,
            parentId,
            ...(recipientId ? { recipientId } : {}),
            ...(defaultFacts ? { facts: { ...defaultFacts } } : {}),
          },
          buffKey,
          ...(multiInfo.multi ? { multiMaxStacks: multiInfo.maxStacks } : {}),
        });
      }
    }
  };

  const targetRecords = project.timeline
    .filter(record => record.kind === 'action' && parentSet.has(record.id))
    .sort(compareTimelineRecords);

  for (const record of targetRecords) {
    const actor = actorsById.get(record.actor);
    const build = actor?.build;
    if (!build) continue;

    const unlock = ownerUnlockView(build);
    const talent = build.character.talents.find(item => item.id === record.skillId);
    const actionDefs = actorActionsByActor.get(record.actor);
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
        if (spec.activation?.maxConstellation !== undefined && build.constellation > spec.activation.maxConstellation) continue;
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

  const orderedDrafts = [...drafts.values()].sort((a, b) => a.buff.startMs - b.buff.startMs);
  const spawnedIds = new Set<string>();
  for (const draft of orderedDrafts) {
    const targetRecipient = draft.buff.recipientId ?? '';
    let blocked = false;
    let nextStartMs: number | undefined;
    for (const ex of project.buffs ?? []) {
      if (
        ex.actorId !== draft.buff.actorId
        || definitionKey(ex.buff) !== draft.buffKey
        || (ex.recipientId ?? '') !== targetRecipient
      ) {
        continue;
      }
      if (ex.startMs === draft.buff.startMs && ex.parentId === undefined) {
        blocked = true;
        break;
      }
      if (ex.startMs > draft.buff.startMs && (nextStartMs === undefined || ex.startMs < nextStartMs)) {
        nextStartMs = ex.startMs;
      }
    }
    if (blocked) continue;
    if (nextStartMs !== undefined) {
      draft.buff.endMs = Math.min(draft.buff.endMs, nextStartMs);
      if (draft.buff.endMs <= draft.buff.startMs) continue;
    }
    if (project.buffs) {
      for (const item of project.buffs) usedIds.add(item.id);
    }
    draft.buff.id = allocateId();
    if (draft.multiMaxStacks !== undefined) {
      const active = (project.buffs ?? []).find(
        ex =>
          !ex.disabled
          && ex.actorId === draft.buff.actorId
          && definitionKey(ex.buff) === draft.buffKey
          && (ex.recipientId ?? '') === targetRecipient
          && ex.startMs <= draft.buff.startMs
          && draft.buff.startMs < ex.endMs,
      );
      draft.buff.stacks = Math.min(draft.multiMaxStacks, (active ? (active.stacks ?? 1) : 0) + 1);
    }
    const inserted = upsertTimelineBuffInterval(project, draft.buff);
    spawnedIds.add(inserted.id);
  }
  if (!project.buffs) project.buffs = [];
  return project.buffs.filter(entry => spawnedIds.has(entry.id));
}
