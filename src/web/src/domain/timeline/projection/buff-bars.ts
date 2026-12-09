import {
  buildRecipientIdentity,
  effectRecipientMatches,
  grantedBuildEffects,
} from '@leyline/engine';
import {
  type DefinitionRef,
  type EffectInstance,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import { clampTimeMs } from '../actions/timeline-scale';
import { resolveTimelineBuff } from '../editing/buff-edit';
import { stripSeparatorDot } from '../nle/layers';

export type ProjectedBuffScope = 'self' | 'team' | 'target';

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
  const def = project.definitions.find(entry => entry.id === instance.definition);
  return {
    category: instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character',
    label: stripSeparatorDot(def?.name ?? instance.effect),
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

function targetDebuffAppliesToActor(
  instance: EffectInstance,
  recipientActor: Project['candidate']['actors'][number] | undefined,
): boolean {
  if (!recipientActor) return false;
  if (instance.owner === recipientActor.id) return true;
  const attrs = instance.modifiers?.length
    ? instance.modifiers.map(mod => mod.attribute)
    : [instance.attribute];
  const resistanceElements = new Set<string>();
  let hasGeneralDebuff = false;
  for (const attr of attrs) {
    if (attr.startsWith('target.resistance.')) {
      resistanceElements.add(attr.slice('target.resistance.'.length));
    } else {
      hasGeneralDebuff = true;
    }
  }
  if (hasGeneralDebuff || resistanceElements.size === 0) return true;
  const actorElement = recipientActor.build?.character.identity.element ?? recipientActor.element;
  return Boolean(actorElement && resistanceElements.has(actorElement));
}

function instanceScopeForActor(
  project: Project,
  instance: EffectInstance,
  recipientActor: Project['candidate']['actors'][number] | undefined,
  matched?: ReturnType<typeof grantedBuildEffects>[number],
): ProjectedBuffScope | null {
  if (!recipientActor) return null;
  const recipientId = recipientActor.id;

  if (isTargetDebuffInstance(instance, matched)) {
    return targetDebuffAppliesToActor(instance, recipientActor) ? 'target' : null;
  }

  if (instance.recipient === 'team') {
    if (matched) {
      const ok = effectRecipientMatches(
        matched.effect.recipient,
        instance.owner,
        recipientId,
        buildRecipientIdentity(recipientActor.build),
      );
      if (ok === false) return null;
    }
    return 'team';
  }

  if (instance.recipient === recipientId || (instance.recipient === 'self' && instance.owner === recipientId)) {
    return instance.owner === recipientId ? 'self' : 'team';
  }

  return null;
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

export function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  recipientId: string,
  capturedInstances: ReadonlySet<string>,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const recipientActor = project.candidate.actors.find(actor => actor.id === recipientId);
  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  const buffById = new Map((project.buffs ?? []).map(entry => [entry.id, entry]));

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
    if (buffEntry?.recipientId && recipientId !== buffEntry.recipientId && recipientId !== buffEntry.actorId) {
      continue;
    }
    const matched = findMatchedGrant(project, instance);
    const scope = buffEntry?.recipientId
      ? 'team'
      : instanceScopeForActor(project, instance, recipientActor, matched);
    if (!scope) continue;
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
    const hasSnapshot = capturedInstances.has(instance.id);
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
      list.push({
        id: buffEntry ? `${recipientId}::buff-${buffEntry.id}` : `${recipientId}::${instance.id}`,
        instanceId: instance.id,
        instanceIds: [instance.id],
        recordId: sourceRecordId,
        ...(buffEntry?.parentId ? { parentId: buffEntry.parentId } : {}),
        isConfirmedRecord,
        ownerId: instance.owner,
        ownerName: info.ownerName,
        recipientId,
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

  // Project project.buffs entries (including before evaluation finishes, disabled entries, or owner lanes)
  // onto every eligible recipient actor's Buff track.
  for (const buff of project.buffs ?? []) {
    if (representedSources.has(buff.id)) continue;
    const resolved = resolveTimelineBuff(project, buff);
    if (!resolved) {
      // Fallback for unresolvable buff on owner track.
      if (buff.actorId !== recipientId) continue;
      const owner = project.candidate.actors.find(actor => actor.id === buff.actorId);
      const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? buff.actorId;
      const startMs = clampTimeMs(buff.startMs);
      const endMs = clampTimeMs(Math.max(startMs + 1, buff.endMs));
      const disabled = Boolean(buff.disabled);
      grouped.set(`buff|${buff.id}`, [{
        id: `${recipientId}::buff-${buff.id}`,
        instanceId: `buff-${buff.id}`,
        instanceIds: [],
        recordId: buff.id,
        ...(buff.parentId ? { parentId: buff.parentId } : {}),
        isConfirmedRecord: true,
        ownerId: buff.actorId,
        ownerName,
        recipientId,
        scope: 'self',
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

    let scope: ProjectedBuffScope | null = null;
    const isTarget = resolved.grants.some(grant => grant.effect.recipient.role === 'target');
    const isTeam = resolved.grants.some(grant => grant.effect.recipient.role === 'team');

    if (resolved.recipientId) {
      if (recipientId === resolved.recipientId || recipientId === resolved.ownerId) {
        scope = 'team';
      }
    } else if (isTarget) {
      if (recipientId === resolved.ownerId) {
        scope = 'target';
      } else {
        const resElements = new Set(resolved.grants.flatMap(g =>
          g.effect.target.kind === 'attribute' && g.effect.target.attribute.id.startsWith('target.resistance.')
            ? [g.effect.target.attribute.id.slice('target.resistance.'.length)]
            : [],
        ));
        const hasGeneral = resolved.grants.some(g =>
          !(g.effect.target.kind === 'attribute' && g.effect.target.attribute.id.startsWith('target.resistance.')),
        );
        const actorEl = recipientActor?.build?.character.identity.element ?? recipientActor?.element;
        if (hasGeneral || resElements.size === 0 || (actorEl && resElements.has(actorEl))) {
          scope = 'target';
        }
      }
    } else if (isTeam) {
      const ok = resolved.grants.some(grant =>
        effectRecipientMatches(
          grant.effect.recipient,
          resolved.ownerId,
          recipientId,
          buildRecipientIdentity(recipientActor?.build),
        ) !== false,
      );
      if (ok) scope = 'team';
    } else if (recipientId === resolved.ownerId) {
      scope = 'self';
    }

    if (!scope) continue;

    const storedStack = resolved.stackControl
      ? buff.facts?.[resolved.stackControl.key]
      : undefined;
    const stacks = resolved.stackControl
      ? (storedStack?.kind === 'quantity' ? storedStack.value : resolved.stackControl.max)
      : undefined;
    const hasSnapshot = resolved.instanceIds.some(id => capturedInstances.has(id));
    const primaryInstanceId = resolved.instanceIds[0] ?? `buff-${buff.id}`;

    grouped.set(`buff|${buff.id}`, [{
      id: `${recipientId}::buff-${buff.id}`,
      instanceId: primaryInstanceId,
      instanceIds: resolved.instanceIds,
      recordId: buff.id,
      ...(buff.parentId ? { parentId: buff.parentId } : {}),
      isConfirmedRecord: true,
      ownerId: resolved.ownerId,
      ownerName,
      recipientId,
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

  const allBars = [...grouped.values()]
    .flat()
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.label.localeCompare(b.label));
  const rowEnds: number[] = [];
  for (const bar of allBars) {
    let row = rowEnds.findIndex(end => end <= bar.startMs);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(bar.endMs);
    } else {
      rowEnds[row] = bar.endMs;
    }
    bar.row = row;
  }
  return { bars: allBars, rowCount: Math.max(1, rowEnds.length) };
}
