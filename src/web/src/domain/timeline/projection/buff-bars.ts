import {
  grantedBuildEffects,
} from '@leyline/engine';
import {
  definitionKey,
  type DefinitionRef,
  type EffectInstance,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import {
  resolveBuffRecipientScope,
  type BuffRecipientScope,
} from '../../calculator';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { clampTimeMs } from '../actions/timeline-scale';
import { resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';

export type ProjectedBuffScope = BuffRecipientScope;

export interface ProjectedBuffBar {
  id: string;
  instanceId: string;
  instanceIds: string[];
  recordId?: string;
  parentId?: string;
  isConfirmedRecord?: boolean;
  ownerId: string;
  ownerName: string;
  recipientId: string;
  recipientName?: string;
  scope: ProjectedBuffScope;
  label: string;
  category: 'character' | 'weapon' | 'artifact' | 'scene';
  startMs: number;
  endMs: number;
  row: number;
  active: boolean;
  disabled: boolean;
  unconfirmed: boolean;
  requiresApplication: boolean;
  snapshot: boolean;
  permanent?: boolean;
  stacks?: number;
  maxStacks?: number;
  remainingMs?: number;
  effectRef?: DefinitionRef;
}

function findMatchedGrant(project: Project, instance: EffectInstance) {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  if (!owner?.build) return undefined;
  const entityId = instance.content?.entity;
  const ruleId = instance.content?.rule ?? instance.effect;
  const grants = grantedBuildEffects(owner.build);
  return grants.find(grant =>
    grant.effect.identity.id === ruleId
    || grant.effect.buff?.id === ruleId
    || (entityId && grant.entity.id === entityId && grant.effect.identity.id === instance.effect),
  );
}

function resolveEffectCategory(
  project: Project,
  instance: EffectInstance,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
): { category: ProjectedBuffBar['category']; label: string; ownerName: string; effectRef?: DefinitionRef } {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? instance.owner;
  const entityId = instance.content?.entity;
  if (owner?.build) {
    if (matched) {
      const info = resolveBuildBuffDisplayName(matched, ownerName);
      return {
        category: info.originKind === 'set' ? 'artifact' : info.originKind,
        label: stripSeparatorDot(info.label),
        ownerName,
        effectRef: matched.effect.buff ?? matched.effect.identity,
      };
    }
    if (entityId) {
      if (owner.build.character.id === entityId) {
        return { category: 'character', label: `${ownerName} 增益`, ownerName };
      }
      if (owner.build.weapon?.id === entityId) {
        return { category: 'weapon', label: stripSeparatorDot(owner.build.weapon.name), ownerName };
      }
      const set = owner.build.sets.find(entry => entry.id === entityId);
      if (set) {
        return { category: 'artifact', label: stripSeparatorDot(set.name), ownerName };
      }
    }
  }
  const scene = project.sceneEffects?.find(entry => entry.definition.id === entityId || entry.definition.id === instance.definition);
  if (scene) return { category: 'scene', label: stripSeparatorDot(scene.definition.name), ownerName };
  return {
    category: instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character',
    label: stripSeparatorDot(instance.effect),
    ownerName,
  };
}

function isTargetDebuffInstance(
  instance: EffectInstance,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
): boolean {
  if (instance.recipient === 'target') return true;
  if (matched?.effect.recipient.role === 'target') return true;
  if (instance.attribute.startsWith('target.')) return true;
  return Boolean(instance.modifiers?.some(mod => mod.attribute.startsWith('target.')));
}

function resolveInstanceScope(
  instance: EffectInstance,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
  buffEntry?: NonNullable<Project['buffs']>[number],
): ProjectedBuffScope {
  if (buffEntry?.recipientId) return 'specific';
  if (isTargetDebuffInstance(instance, matched)) return 'target';
  if (matched) return resolveBuffRecipientScope(matched.effect, matched.entity.calculation.bundle);
  if (instance.recipient === 'team') return 'team';
  if (instance.recipient !== 'self' && instance.recipient !== instance.owner) return 'specific';
  return 'owner';
}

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

/**
 * Projects buffs exclusively onto their triggering/owner actor's track.
 * Team buffs and target debuffs still evaluate across all eligible actors in the engine,
 * while remaining visually single-source on their owner's Buff lane.
 */
export function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  laneActorId: string,
  capturedInstances: ReadonlySet<string>,
  capturedAnyInstances: ReadonlySet<string> = capturedInstances,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const actorIds = new Set(project.candidate.actors.map(actor => actor.id));
  const firstActorId = project.candidate.actors[0]?.id;
  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  const buffById = new Map((project.buffs ?? []).map(entry => [entry.id, entry]));

  const belongsToLane = (ownerId: string): boolean => {
    if (actorIds.has(ownerId)) return ownerId === laneActorId;
    return Boolean(firstActorId && laneActorId === firstActorId);
  };

  const actorNameOf = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    const actor = project.candidate.actors.find(entry => entry.id === id);
    return actor?.name ?? actor?.build?.character.identity.name ?? id;
  };

  const relevant: {
    instance: EffectInstance;
    scope: ProjectedBuffScope;
    matched?: ReturnType<typeof grantedBuildEffects>[number];
    buffEntry?: NonNullable<Project['buffs']>[number];
  }[] = [];

  for (const instance of instances) {
    if (instance.permanent) continue;
    if (instance.endMs <= instance.startMs) continue;
    const buffEntry = instance.action ? buffById.get(instance.action) : undefined;
    const ownerId = buffEntry?.actorId ?? instance.owner;
    if (!belongsToLane(ownerId)) continue;
    const matched = findMatchedGrant(project, instance);
    const scope = resolveInstanceScope(instance, matched, buffEntry);
    relevant.push({ instance, scope, matched, buffEntry });
  }

  relevant.sort((a, b) =>
    a.instance.startMs - b.instance.startMs
    || a.instance.endMs - b.instance.endMs
    || a.instance.id.localeCompare(b.instance.id),
  );

  const representedSources = new Set<string>();
  const grouped = new Map<string, ProjectedBuffBar[]>();
  for (const { instance, scope, matched, buffEntry } of relevant) {
    if (instance.action) representedSources.add(instance.action);
    const buffId = matched?.effect.buff?.id ?? instance.content?.rule ?? instance.effect;
    const key = buffEntry
      ? `buff|${buffEntry.id}`
      : [instance.owner, instance.slot, instance.content?.entity ?? instance.definition, buffId, scope, instance.disabled ? 'off' : 'on'].join('|');
    const info = resolveEffectCategory(project, instance, matched);
    const startMs = clampTimeMs(instance.startMs);
    const endMs = clampTimeMs(instance.endMs);
    const sourceRecord = !buffEntry && instance.action ? timelineById.get(instance.action) : undefined;
    const sourceRecordId = buffEntry?.id ?? sourceRecord?.id;
    const isConfirmedRecord = Boolean(buffEntry);
    const buffMeta = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
    const hasSnapshot = scope === 'owner'
      ? capturedInstances.has(instance.id)
      : capturedAnyInstances.has(instance.id);
    const disabled = Boolean(instance.disabled || buffMeta?.disabled);
    const unconfirmed = Boolean(instance.unconfirmed);
    const requiresApplication = Boolean(instance.requiresApplication);

    let stacks: number | undefined;
    let maxStacks: number | undefined;
    if (buffMeta?.stackControl) {
      maxStacks = buffMeta.stackControl.max;
      const stored = buffEntry?.facts?.[buffMeta.stackControl.key];
      stacks = stored?.kind === 'quantity' ? stored.value : maxStacks;
    }

    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && startMs <= last.endMs + 20 && last.recordId === sourceRecordId) {
      last.endMs = Math.max(last.endMs, endMs);
      if (!last.instanceIds.includes(instance.id)) last.instanceIds.push(instance.id);
      last.disabled = last.disabled && disabled;
      last.unconfirmed = last.unconfirmed || unconfirmed;
      last.requiresApplication = last.requiresApplication || requiresApplication;
      last.active = !last.disabled && !last.unconfirmed;
      last.snapshot = last.snapshot || hasSnapshot;
      last.remainingMs = last.endMs - last.startMs;
    } else {
      const explicitRecipientId = buffMeta?.recipientId ?? buffEntry?.recipientId;
      list.push({
        id: buffEntry ? `${laneActorId}::buff-${buffEntry.id}` : `${laneActorId}::${instance.id}`,
        instanceId: instance.id,
        instanceIds: [instance.id],
        recordId: sourceRecordId,
        ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
        isConfirmedRecord,
        ownerId: buffEntry?.actorId ?? instance.owner,
        ownerName: info.ownerName,
        recipientId: explicitRecipientId ?? laneActorId,
        ...(explicitRecipientId ? { recipientName: actorNameOf(explicitRecipientId) } : {}),
        scope,
        label: info.label,
        category: info.category,
        startMs,
        endMs,
        row: 0,
        active: !disabled && !unconfirmed,
        disabled,
        unconfirmed,
        requiresApplication,
        snapshot: hasSnapshot,
        ...(buffMeta?.isPermanent ? { permanent: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        remainingMs: endMs - startMs,
        effectRef: info.effectRef ?? buffEntry?.buff,
      });
    }
    grouped.set(key, list);
  }

  // Project project.buffs entries owned by this lane (including before evaluation finishes or when disabled).
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    if (!belongsToLane(buff.actorId)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (!resolved) {
      const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
      const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? buff.actorId;
      const startMs = clampTimeMs(buff.startMs);
      const endMs = clampTimeMs(Math.max(startMs + 1, buff.endMs));
      const disabled = Boolean(buff.disabled);
      grouped.set(`buff|${buff.id}`, [{
        id: `${laneActorId}::buff-${buff.id}`,
        instanceId: `buff-${buff.id}`,
        instanceIds: [],
        recordId: buff.id,
        ...(buff.parentId ? { parentId: buff.parentId } : {}),
        isConfirmedRecord: true,
        ownerId: buff.actorId,
        ownerName,
        recipientId: buff.recipientId ?? laneActorId,
        ...(buff.recipientId ? { recipientName: actorNameOf(buff.recipientId) } : {}),
        scope: buff.recipientId ? 'specific' : 'owner',
        label: stripSeparatorDot(buff.buff.id),
        category: 'character',
        startMs,
        endMs,
        row: 0,
        active: !disabled,
        disabled,
        unconfirmed: false,
        requiresApplication: false,
        snapshot: false,
        remainingMs: endMs - startMs,
        effectRef: buff.buff,
      }]);
      continue;
    }

    const owner = project.candidate.actors.find(actor => actor.id === resolved.ownerId);
    const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? resolved.ownerId;
    const primaryGrant = resolved.grants[0];
    const info = resolveBuildBuffDisplayName(primaryGrant, ownerName);

    const scopes = resolved.grants.map(grant =>
      resolveBuffRecipientScope(grant.effect, grant.entity.calculation.bundle),
    );
    const scope: ProjectedBuffScope = resolved.recipientId
      ? 'specific'
      : scopes.includes('target')
        ? 'target'
        : scopes.includes('team')
          ? 'team'
          : scopes.includes('on-field')
            ? 'on-field'
            : scopes.includes('specific')
              ? 'specific'
              : 'owner';

    const storedStack = resolved.stackControl
      ? buff.facts?.[resolved.stackControl.key]
      : undefined;
    const stacks = resolved.stackControl
      ? (storedStack?.kind === 'quantity' ? storedStack.value : resolved.stackControl.max)
      : undefined;
    const snapshotSource = scope === 'owner' ? capturedInstances : capturedAnyInstances;
    const hasSnapshot = resolved.instanceIds.some(id => snapshotSource.has(id));
    const primaryInstanceId = resolved.instanceIds[0] ?? `buff-${buff.id}`;

    grouped.set(`buff|${buff.id}`, [{
      id: `${laneActorId}::buff-${buff.id}`,
      instanceId: primaryInstanceId,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ...(buff.parentId ? { parentId: buff.parentId } : {}),
      isConfirmedRecord: true,
      ownerId: resolved.ownerId,
      ownerName,
      recipientId: resolved.recipientId ?? laneActorId,
      ...(resolved.recipientId ? { recipientName: actorNameOf(resolved.recipientId) } : {}),
      scope,
      label: stripSeparatorDot(info.label),
      category: info.originKind === 'set' ? 'artifact' : info.originKind,
      startMs: resolved.startMs,
      endMs: resolved.endMs,
      row: 0,
      active: !resolved.disabled,
      disabled: resolved.disabled,
      unconfirmed: false,
      requiresApplication: resolved.explicit,
      snapshot: hasSnapshot,
      permanent: resolved.isPermanent,
      ...(stacks !== undefined ? { stacks } : {}),
      ...(resolved.stackControl ? { maxStacks: resolved.stackControl.max } : {}),
      remainingMs: resolved.endMs - resolved.startMs,
      effectRef: resolved.ref,
    }]);
  }

  // Pack rows keeping consecutive/refreshed occurrences of the same buff on the same row.
  const allBars = [...grouped.values()]
    .flat()
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.label.localeCompare(b.label));
  const rowEnds: number[] = [];
  const preferredRowByBuffKey = new Map<string, number>();

  for (const bar of allBars) {
    const buffKey = `${bar.ownerId}|${bar.effectRef ? definitionKey(bar.effectRef) : bar.label}`;
    const preferred = preferredRowByBuffKey.get(buffKey);
    let row = -1;
    if (preferred !== undefined && rowEnds[preferred] <= bar.startMs) {
      row = preferred;
    } else {
      row = rowEnds.findIndex(end => end <= bar.startMs);
    }
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(bar.endMs);
    } else {
      rowEnds[row] = bar.endMs;
    }
    bar.row = row;
    preferredRowByBuffKey.set(buffKey, row);
  }

  return { bars: allBars, rowCount: Math.max(1, rowEnds.length) };
}
