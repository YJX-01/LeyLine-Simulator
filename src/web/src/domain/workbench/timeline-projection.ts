import {
  buildRecipientIdentity,
  effectRecipientMatches,
  grantedBuildEffects,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  talentParameterAt,
  type CombatChange,
  type DefinitionRef,
  type EffectInstance,
  type Element,
  type EvaluationResult,
  type Project,
  type TimingSource,
} from '@leyline/schema';
import { damageFamilyLabel, formatRecordLabel, realElementLabel } from '../shared/workbench-labels';
import { createOnFieldResolver, estimateActionTiming, formatActionVariantBadge, type OnFieldResolver } from './timeline-actions';
import { resolveConfirmedBuffInterval } from './timeline-record-edit';
import { recordLayerOf, sortTimelineRecords, stripSeparatorDot } from './timeline-nle';
import { resolveBuildBuffDisplayName } from './timeline-quick-options';
import { clampTimeMs } from './timeline-scale';

export interface ProjectedActionClip {
  id: string;
  actorId: string;
  label: string;
  variantBadge: string;
  timeMs: number;
  windupMs: number;
  activeMs: number;
  cooldownMs: number;
  estimated: boolean;
  timingSource: TimingSource;
  isSwitch: boolean;
  hasWarning: boolean;
  warningText: string;
  order: number;
}

export interface ProjectedDamageClip {
  id: string;
  actorId: string;
  label: string;
  shortLabel: string;
  timeMs: number;
  value: number | null;
  share: number;
  selectedInObjective: boolean;
  element: Element;
  isDerived?: boolean;
  hasTimeOverride?: boolean;
  timingSource?: TimingSource;
  order: number;
}

export interface ProjectedEnergyItem {
  id: string;
  actorId: string;
  label: string;
  timeMs: number;
  sourceId?: string;
  sourceTimeMs?: number;
  element?: Element;
  isDerived?: boolean;
  hasTimeOverride?: boolean;
  order: number;
}

export interface ProjectedEnergyPoint {
  timeMs: number;
  energy: number;
  maxEnergy: number;
  ratio: number;
  warning?: string;
}

export type ProjectedBuffScope = 'self' | 'team' | 'target';

export interface ProjectedBuffBar {
  id: string;
  instanceId: string;
  instanceIds: string[];
  recordId?: string;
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

export interface ProjectedStateItem {
  id: string;
  kind: 'interval' | 'event';
  actorId: string;
  label: string;
  startMs: number;
  endMs: number;
  intervalId?: string;
}

export interface ProjectedAuraItem {
  id: string;
  actorId: string;
  element: Element;
  label: string;
  startMs: number;
  endMs: number;
}

export interface ProjectedOnFieldSpan {
  actorId: string;
  startMs: number;
  endMs: number;
  openEnded?: boolean;
}

export interface ActorTimelineProjection {
  actorId: string;
  element: Element;
  maxEnergy: number;
  actions: ProjectedActionClip[];
  damages: ProjectedDamageClip[];
  energyItems: ProjectedEnergyItem[];
  energyCurve: ProjectedEnergyPoint[];
  energyWarnings: { timeMs: number; label: string }[];
  buffs: ProjectedBuffBar[];
  buffRowCount: number;
  states: ProjectedStateItem[];
  onFieldSpans: ProjectedOnFieldSpan[];
}

export interface TimelineProjection {
  durationMs: number;
  activeSpanMs: number;
  totalDamage: number | null;
  knownSubtotal: number | undefined;
  dps: number | null;
  actionCount: number;
  damageCount: number;
  warningCount: number;
  auraItems: ProjectedAuraItem[];
  byActor: Map<string, ActorTimelineProjection>;
  actionEdgesMs: number[];
}

function actorBurstCapacity(project: Project, actor: Project['candidate']['actors'][number]): number {
  const burst = actor.build?.character.talents.find(talent => talent.category === 'burst');
  if (!actor.build || !burst || burst.energyCapacity === undefined) return 60;
  if (burst.energyCapacity === 0) return 0;
  const reader = createTalentRankReader(project.candidate.actors);
  const rank = reader(actor.build, 'burst');
  const val = talentParameterAt(burst, burst.energyCapacity.parameter, rank);
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 60;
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
function collectCapturedEffectInstancesByActor(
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

function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  recipientId: string,
  capturedInstances: ReadonlySet<string>,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const recipientActor = project.candidate.actors.find(actor => actor.id === recipientId);
  const timelineById = new Map(project.timeline.map(entry => [entry.id, entry]));
  const confirmedById = new Map((project.confirmedBuffs ?? []).map(entry => [entry.id, entry]));

  const relevant: {
    instance: EffectInstance;
    scope: ProjectedBuffScope;
    matched?: ReturnType<typeof grantedBuildEffects>[number];
    confirmedInterval?: NonNullable<Project['confirmedBuffs']>[number];
  }[] = [];
  for (const instance of instances) {
    if (instance.permanent) continue;
    if (instance.endMs <= instance.startMs) continue;
    const confirmedInterval = instance.action ? confirmedById.get(instance.action) : undefined;
    if (confirmedInterval?.recipientId && recipientId !== confirmedInterval.recipientId && recipientId !== confirmedInterval.actorId) {
      continue;
    }
    const matched = findMatchedGrant(project, instance);
    const scope = confirmedInterval?.recipientId
      ? 'team'
      : instanceScopeForActor(project, instance, recipientActor, matched);
    if (!scope) continue;
    relevant.push({ instance, scope, matched, confirmedInterval });
  }
  relevant.sort((a, b) =>
    a.instance.startMs - b.instance.startMs
    || a.instance.endMs - b.instance.endMs
    || a.instance.id.localeCompare(b.instance.id),
  );

  const representedSources = new Set<string>();
  const grouped = new Map<string, ProjectedBuffBar[]>();
  for (const { instance, scope, matched, confirmedInterval } of relevant) {
    if (instance.action) representedSources.add(instance.action);
    const buffId = matched?.effect.buff?.id ?? instance.content?.rule ?? instance.effect;
    const key = confirmedInterval
      ? `confirmed|${confirmedInterval.id}`
      : [instance.owner, instance.slot, instance.content?.entity ?? instance.definition, buffId, scope, instance.disabled ? 'off' : 'on'].join('|');
    const info = resolveEffectCategory(project, instance, matched);
    const startMs = clampTimeMs(instance.startMs);
    const endMs = clampTimeMs(instance.endMs);
    const sourceRecord = !confirmedInterval && instance.action ? timelineById.get(instance.action) : undefined;
    const sourceRecordId = confirmedInterval?.id ?? sourceRecord?.id;
    const isConfirmedRecord = Boolean(confirmedInterval);
    const confirmedMeta = confirmedInterval ? resolveConfirmedBuffInterval(project, confirmedInterval) : null;
    const hasSnapshot = capturedInstances.has(instance.id);
    const disabled = Boolean(instance.disabled || confirmedMeta?.disabled);
    const unconfirmed = Boolean(instance.unconfirmed);
    const requiresApplication = Boolean(instance.requiresApplication);

    let stacks: number | undefined;
    let maxStacks: number | undefined;
    if (confirmedMeta?.stackControl) {
      maxStacks = confirmedMeta.stackControl.max;
      const stored = confirmedInterval?.facts?.[confirmedMeta.stackControl.key];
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
        id: confirmedInterval ? `${recipientId}::confirmed-${confirmedInterval.id}` : `${recipientId}::${instance.id}`,
        instanceId: instance.id,
        instanceIds: [instance.id],
        recordId: sourceRecordId,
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
        ...(confirmedMeta?.isPermanent ? { permanent: true } : {}),
        ...(stacks !== undefined ? { stacks } : {}),
        ...(maxStacks !== undefined ? { maxStacks } : {}),
        remainingMs: endMs - startMs,
        effectRef: info.effectRef ?? confirmedInterval?.buff,
      });
    }
    grouped.set(key, list);
  }

  // Project manual confirmedBuffs intervals (including before evaluation finishes or for owner lanes)
  // onto every eligible recipient actor's Buff track.
  for (const interval of project.confirmedBuffs ?? []) {
    if (representedSources.has(interval.id)) continue;
    const resolved = resolveConfirmedBuffInterval(project, interval);
    if (!resolved) {
      // Fallback for unresolvable confirmedBuff on owner track.
      if (interval.actorId !== recipientId) continue;
      const owner = project.candidate.actors.find(actor => actor.id === interval.actorId);
      const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? interval.actorId;
      const startMs = clampTimeMs(interval.startMs);
      const endMs = clampTimeMs(Math.max(startMs + 1, interval.endMs));
      const disabled = Boolean(interval.disabled);
      grouped.set(`confirmed|${interval.id}`, [{
        id: `${recipientId}::confirmed-${interval.id}`,
        instanceId: `confirmed-${interval.id}`,
        instanceIds: [],
        recordId: interval.id,
        isConfirmedRecord: true,
        ownerId: interval.actorId,
        ownerName,
        recipientId,
        scope: 'self',
        label: stripSeparatorDot(interval.buff.id),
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
        effectRef: interval.buff,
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
      ? interval.facts?.[resolved.stackControl.key]
      : undefined;
    const stacks = resolved.stackControl
      ? (storedStack?.kind === 'quantity' ? storedStack.value : resolved.stackControl.max)
      : undefined;
    const hasSnapshot = resolved.instanceIds.some(id => capturedInstances.has(id));
    const primaryInstanceId = resolved.instanceIds[0] ?? `confirmed-${interval.id}`;

    grouped.set(`confirmed|${interval.id}`, [{
      id: `${recipientId}::confirmed-${interval.id}`,
      instanceId: primaryInstanceId,
      instanceIds: resolved.instanceIds,
      recordId: interval.id,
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

function buildOnFieldSpans(resolver: OnFieldResolver, durationMs: number): ProjectedOnFieldSpan[] {
  const boundarySet = new Set<number>([0, durationMs]);
  for (const ms of resolver.boundaryTimesMs) {
    if (ms >= 0 && ms <= durationMs) boundarySet.add(ms);
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b);

  const spans: ProjectedOnFieldSpan[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startMs = boundaries[i];
    const endMs = boundaries[i + 1];
    if (endMs <= startMs) continue;

    const resolution = resolver.resolveAt(startMs);
    if (!resolution.actorId) continue;

    const openEnded = endMs === durationMs && resolution.source !== 'interval';
    const prev = spans[spans.length - 1];
    if (prev && prev.actorId === resolution.actorId && prev.endMs === startMs) {
      prev.endMs = endMs;
      if (openEnded) prev.openEnded = true;
      else delete prev.openEnded;
    } else {
      spans.push({ actorId: resolution.actorId, startMs, endMs, ...(openEnded ? { openEnded: true } : {}) });
    }
  }
  return spans;
}

export function projectTimelineView(
  project: Project,
  result: EvaluationResult,
  customDurations?: Readonly<Record<string, number>>,
  cachedOnFieldResolver?: OnFieldResolver,
): TimelineProjection {
  const sorted = sortTimelineRecords(project.timeline);
  const pointsById = new Map(result.points.map(point => [point.id, point]));
  const scheduledActionsById = new Map((result.schedule?.actions ?? []).map(item => [item.actionRecordId, item]));
  const changesBySource = new Map<string, CombatChange[]>();
  for (const change of result.combatChanges ?? []) {
    const list = changesBySource.get(change.source) ?? [];
    list.push(change);
    changesBySource.set(change.source, list);
  }

  let maxEventMs = 0;
  for (const record of sorted) {
    const timing = recordLayerOf(record) === 'action'
      ? (scheduledActionsById.get(record.id)?.windupMs ?? estimateActionTiming(project, record, customDurations).windupMs)
      : 0;
    maxEventMs = Math.max(maxEventMs, record.timeMs + timing);
  }
  for (const interval of project.confirmedBuffs ?? []) {
    maxEventMs = Math.max(maxEventMs, interval.endMs);
  }
  for (const interval of project.combatStates ?? []) {
    maxEventMs = Math.max(maxEventMs, interval.endMs);
  }
  const activeSpanMs = maxEventMs;
  const durationMs = clampTimeMs(Math.max(15000, maxEventMs + 3000));

  const maxDamage = Math.max(0, ...result.points.map(point => point.value ?? 0));
  const capturedInstancesByActor = collectCapturedEffectInstancesByActor(project, result);
  const emptyCapturedSet: ReadonlySet<string> = new Set<string>();

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const byActor = new Map<string, ActorTimelineProjection>();
  const actionEdges = new Set<number>();
  const auraItems: ProjectedAuraItem[] = [];
  const onFieldResolver = cachedOnFieldResolver ?? createOnFieldResolver(project);
  const allOnField = buildOnFieldSpans(onFieldResolver, durationMs);
  let warningCount = 0;

  for (const actor of project.candidate.actors) {
    const element: Element = actor.build?.character.identity.element ?? actor.element ?? 'anemo';
    const maxEnergy = actorBurstCapacity(project, actor);
    const { bars: buffs, rowCount: buffRowCount } = mergeBuffInstances(
      project,
      result.effectInstances ?? [],
      actor.id,
      capturedInstancesByActor.get(actor.id) ?? emptyCapturedSet,
    );
    byActor.set(actor.id, {
      actorId: actor.id,
      element,
      maxEnergy,
      actions: [],
      damages: [],
      energyItems: [],
      energyCurve: [],
      energyWarnings: [],
      buffs,
      buffRowCount,
      states: [],
      onFieldSpans: allOnField.filter(span => span.actorId === actor.id),
    });
  }

  const recordsById = new Map(sorted.map(record => [record.id, record]));
  const kindIndexById = new Map<string, number>();
  const kindCounts = new Map<string, number>();
  for (const entry of project.timeline) {
    const idx = kindCounts.get(entry.kind) ?? 0;
    kindIndexById.set(entry.id, idx);
    kindCounts.set(entry.kind, idx + 1);
  }

  for (const record of sorted) {
    const lane = byActor.get(record.actor);
    if (!lane) continue;
    const layer = recordLayerOf(record);
    const fallbackIndex = kindIndexById.get(record.id);

    if (layer === 'action') {
      const timing = estimateActionTiming(project, record, customDurations);
      const scheduled = scheduledActionsById.get(record.id);
      const sourceChanges = changesBySource.get(record.id) ?? [];
      const warn = sourceChanges.find(change =>
        change.status === 'excluded' && (change.kind === 'burst-energy' || change.kind === 'burst-cooldown' || change.kind === 'skill-charge'),
      );
      const schedWarn = scheduled?.warnings[0];
      const hasWarning = Boolean(warn || schedWarn);
      if (hasWarning) warningCount++;
      const warningText = warn?.kind === 'burst-energy' || schedWarn?.kind === 'energy'
        ? '能量不足'
        : hasWarning ? '冷却中' : '';
      const resolvedSource: TimingSource = scheduled?.timingSource ?? record.timingSource ?? timing.timingSource;
      const resolvedWindup = scheduled?.windupMs ?? timing.windupMs;
      lane.actions.push({
        id: record.id,
        actorId: record.actor,
        label: stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex)),
        variantBadge: formatActionVariantBadge(record.actionVariant),
        timeMs: record.timeMs,
        windupMs: resolvedWindup,
        activeMs: timing.activeMs,
        cooldownMs: timing.cooldownMs,
        estimated: resolvedSource === 'estimated',
        timingSource: resolvedSource,
        isSwitch: Boolean(record.fieldSwitch),
        hasWarning,
        warningText,
        order: record.order,
      });
      actionEdges.add(record.timeMs);
      actionEdges.add(clampTimeMs(record.timeMs + resolvedWindup));
    } else if (layer === 'damage') {
      const point = pointsById.get(record.id);
      const value = point?.value ?? null;
      const share = maxDamage > 0 && value !== null ? Math.max(0.15, Math.min(1, value / maxDamage)) : 0.35;
      const objectiveDamageIds = project.objective.damageIds;
      const selectedInObjective = !objectiveDamageIds || objectiveDamageIds.includes(record.id);
      const actor = actorsById.get(record.actor);
      const selectedHit = record.damage ? findBuildHit(actor?.build, record.damage.hit) : undefined;
      const fullLabel = stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex));
      const shortLabel = record.reactionEvent
        ? damageFamilyLabel(record.reactionEvent.family)
        : selectedHit
          ? stripSeparatorDot(selectedHit.hit.name)
          : fullLabel;
      const hitElement: Element = record.reactionEvent?.element
        ?? (selectedHit?.hit.element ?? lane.element);
      lane.damages.push({
        id: record.id,
        actorId: record.actor,
        label: fullLabel,
        shortLabel,
        timeMs: record.timeMs,
        value,
        share,
        selectedInObjective,
        element: hitElement,
        isDerived: record.provenance === 'derived',
        hasTimeOverride: record.timeOverrideMs !== undefined,
        timingSource: record.timingSource,
        order: record.order,
      });
    } else if (layer === 'energy') {
      const source = record.particleSource
        ? recordsById.get(record.particleSource)
        : record.derivedFrom
          ? recordsById.get(record.derivedFrom.actionRecordId)
          : undefined;
      const derivedParticle = record.derivedParticle;
      const derivedLabel = derivedParticle
        ? `${derivedParticle.element === 'clear' ? '无属性' : realElementLabel(derivedParticle.element)}微粒 ×${Number(derivedParticle.expectedCount.toFixed(2))}`
        : undefined;
      lane.energyItems.push({
        id: record.id,
        actorId: record.actor,
        label: derivedLabel ?? stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex)),
        timeMs: record.timeMs,
        sourceId: record.particleSource ?? record.derivedFrom?.actionRecordId,
        sourceTimeMs: derivedParticle?.spawnMs ?? source?.timeMs,
        element: derivedParticle && derivedParticle.element !== 'clear' ? derivedParticle.element : lane.element,
        isDerived: record.provenance === 'derived',
        hasTimeOverride: record.timeOverrideMs !== undefined,
        order: record.order,
      });
    } else if (layer === 'buffs') {
      // Explicit confirmedBuff records are projected on the Buffs layer via mergeBuffInstances.
      continue;
    } else {
      if (record.aura) {
        const durationChange = (changesBySource.get(record.id) ?? []).find(c => c.kind === 'aura-duration' && c.durationMs);
        const endMs = clampTimeMs(record.timeMs + (durationChange?.durationMs ?? Math.max(500, record.aura.baseDurationMs)));
        auraItems.push({
          id: record.id,
          actorId: record.actor,
          element: record.aura.element,
          label: `${realElementLabel(record.aura.element)}附着观测`,
          startMs: record.timeMs,
          endMs,
        });
      }
      lane.states.push({
        id: record.id,
        kind: 'event',
        actorId: record.actor,
        label: stripSeparatorDot(formatRecordLabel(project, record, fallbackIndex)),
        startMs: record.timeMs,
        endMs: clampTimeMs(record.timeMs + 400),
      });
    }
  }

  for (const interval of project.combatStates ?? []) {
    const lane = byActor.get(interval.actor);
    if (!lane) continue;
    const parts: string[] = [];
    if (interval.values.hpRatio !== undefined) {
      parts.push(interval.values.hpRatio === null ? '生命待确认' : `生命 ${Math.round(interval.values.hpRatio * 100)}%`);
    }
    if (interval.values.shielded !== undefined) {
      parts.push(interval.values.shielded === null ? '护盾待确认' : interval.values.shielded ? '有护盾' : '无护盾');
    }
    if (interval.values.onField !== undefined) {
      parts.push(interval.values.onField === null ? '站场待确认' : interval.values.onField ? '站场' : '后台');
    }
    lane.states.push({
      id: `state:${interval.id}`,
      kind: 'interval',
      actorId: interval.actor,
      label: parts.join(' ') || '状态区间',
      startMs: interval.startMs,
      endMs: interval.endMs,
      intervalId: interval.id,
    });
  }

  // Energy curves & warning markers per actor from combatChanges + explicit readings
  for (const [actorId, lane] of byActor.entries()) {
    const samples: ProjectedEnergyPoint[] = [];
    const cap = Math.max(1, lane.maxEnergy);
    for (const record of sorted) {
      if (record.actor === actorId && record.facts?.currentEnergy?.value?.kind === 'quantity') {
        const energy = record.facts.currentEnergy.value.value;
        samples.push({ timeMs: record.timeMs, energy, maxEnergy: cap, ratio: Math.max(0, Math.min(1, energy / cap)) });
      }
    }
    for (const change of result.combatChanges ?? []) {
      const targetActor = change.recipient ?? change.actor;
      if (targetActor !== actorId) continue;
      if (change.kind === 'burst-energy' && change.status === 'excluded') {
        lane.energyWarnings.push({ timeMs: change.timeMs, label: '能量不足' });
      }
      if (change.energyAfter !== undefined) {
        samples.push({
          timeMs: change.timeMs,
          energy: change.energyAfter,
          maxEnergy: cap,
          ratio: Math.max(0, Math.min(1, change.energyAfter / cap)),
          warning: change.status === 'excluded' ? '能量不足' : undefined,
        });
      }
    }
    samples.sort((a, b) => a.timeMs - b.timeMs);
    lane.energyCurve = samples;
  }

  const totalDamage = result.totalValue;
  const knownSubtotal = result.knownSubtotal;
  const effectiveDamage = totalDamage ?? knownSubtotal ?? null;
  const dps = effectiveDamage !== null && activeSpanMs > 0
    ? effectiveDamage / (activeSpanMs / 1000)
    : null;

  return {
    durationMs,
    activeSpanMs,
    totalDamage,
    knownSubtotal,
    dps,
    actionCount: sorted.filter(record => recordLayerOf(record) === 'action').length,
    damageCount: sorted.filter(record => record.kind === 'damage').length,
    warningCount,
    auraItems,
    byActor,
    actionEdgesMs: [...actionEdges].sort((a, b) => a - b),
  };
}
