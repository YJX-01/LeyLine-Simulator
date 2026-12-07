import { grantedBuildEffects } from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  talentParameterAt,
  type CombatChange,
  type EffectInstance,
  type Element,
  type EvaluationResult,
  type Project,
  type TimingSource,
} from '@leyline/schema';
import { damageFamilyLabel, formatRecordLabel, realElementLabel } from '../shared/workbench-labels';
import { createOnFieldResolver, estimateActionTiming, formatActionVariantBadge, type OnFieldResolver } from './timeline-actions';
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

export interface ProjectedBuffBar {
  id: string;
  recordId?: string;
  ownerId: string;
  recipientId: string;
  label: string;
  category: 'character' | 'weapon' | 'artifact' | 'scene';
  startMs: number;
  endMs: number;
  row: number;
  unconfirmed: boolean;
  requiresApplication: boolean;
  snapshot: boolean;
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

function resolveEffectCategory(project: Project, instance: EffectInstance): { category: ProjectedBuffBar['category']; label: string } {
  const owner = project.candidate.actors.find(actor => actor.id === instance.owner);
  const entityId = instance.content?.entity;
  const ruleId = instance.content?.rule ?? instance.effect;
  if (owner?.build) {
    const actorName = owner.name ?? owner.build.character.identity.name;
    const grants = grantedBuildEffects(owner.build);
    const matched = grants.find(grant =>
      grant.effect.identity.id === ruleId
      || grant.effect.buff?.id === ruleId
      || (entityId && grant.entity.id === entityId && grant.effect.identity.id === instance.effect),
    );
    if (matched) {
      const info = resolveBuildBuffDisplayName(matched, actorName);
      return {
        category: info.originKind === 'set' ? 'artifact' : info.originKind,
        label: info.label,
      };
    }
    if (entityId) {
      if (owner.build.character.id === entityId) {
        return { category: 'character', label: `${actorName} 增益` };
      }
      if (owner.build.weapon?.id === entityId) {
        return { category: 'weapon', label: owner.build.weapon.name };
      }
      const set = owner.build.sets.find(entry => entry.id === entityId);
      if (set) {
        return { category: 'artifact', label: set.name };
      }
    }
  }
  const scene = project.sceneEffects?.find(entry => entry.definition.id === entityId || entry.definition.id === instance.definition);
  if (scene) return { category: 'scene', label: scene.definition.name };
  const def = project.definitions.find(entry => entry.id === instance.definition);
  return {
    category: instance.slot === 'weapon' ? 'weapon' : instance.slot === 'artifact' ? 'artifact' : 'character',
    label: stripSeparatorDot(def?.name ?? instance.effect),
  };
}

function mergeBuffInstances(
  project: Project,
  instances: readonly EffectInstance[],
  recipientId: string,
  snapshotReadInstances: ReadonlySet<string>,
): { bars: ProjectedBuffBar[]; rowCount: number } {
  const relevant = instances
    .filter(instance =>
      !instance.disabled
      && !instance.permanent
      && instance.endMs > instance.startMs
      && (instance.recipient === recipientId || (instance.recipient === 'target' && instance.owner === recipientId)),
    )
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));

  const timelineIds = new Set(project.timeline.map(entry => entry.id));
  const representedSources = new Set<string>();
  const grouped = new Map<string, ProjectedBuffBar[]>();
  for (const instance of relevant) {
    if (instance.action) representedSources.add(instance.action);
    const key = [instance.owner, instance.slot, instance.definition, instance.content?.entity ?? '', instance.content?.rule ?? instance.effect].join('|');
    const info = resolveEffectCategory(project, instance);
    const startMs = clampTimeMs(instance.startMs);
    const endMs = clampTimeMs(instance.endMs);
    const sourceRecordId = instance.action && timelineIds.has(instance.action) ? instance.action : undefined;
    const list = grouped.get(key) ?? [];
    const last = list[list.length - 1];
    if (last && startMs <= last.endMs + 20) {
      last.endMs = Math.max(last.endMs, endMs);
      if (sourceRecordId) last.recordId = sourceRecordId;
      last.unconfirmed = last.unconfirmed || Boolean(instance.unconfirmed);
      last.requiresApplication = last.requiresApplication || Boolean(instance.requiresApplication);
      last.snapshot = last.snapshot || snapshotReadInstances.has(instance.id);
    } else {
      list.push({
        id: instance.id,
        recordId: sourceRecordId,
        ownerId: instance.owner,
        recipientId,
        label: info.label,
        category: info.category,
        startMs,
        endMs,
        row: 0,
        unconfirmed: Boolean(instance.unconfirmed),
        requiresApplication: Boolean(instance.requiresApplication),
        snapshot: snapshotReadInstances.has(instance.id),
      });
    }
    grouped.set(key, list);
  }

  // Also ensure explicit confirmedBuff timeline records appear immediately on the owner's Buff track.
  const owner = project.candidate.actors.find(actor => actor.id === recipientId);
  if (owner?.build) {
    const actorName = owner.name ?? owner.build.character.identity.name;
    const grants = grantedBuildEffects(owner.build);
    for (const record of project.timeline) {
      if (record.actor !== recipientId || !record.confirmedBuff || representedSources.has(record.id)) continue;
      const targetKey = definitionKey(record.confirmedBuff);
      const matched = grants.find(grant => definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey);
      const info = matched ? resolveBuildBuffDisplayName(matched, actorName) : null;
      const dur = record.confirmedBuff.remainingMs
        ?? (matched?.effect.lifetime.kind === 'interval' ? matched.effect.lifetime.durationMs : 6000);
      const startMs = clampTimeMs(record.timeMs);
      const endMs = clampTimeMs(startMs + Math.max(400, dur));
      const key = `confirmed|${record.id}`;
      grouped.set(key, [{
        id: `confirmed-${record.id}`,
        recordId: record.id,
        ownerId: recipientId,
        recipientId,
        label: info?.label ?? record.confirmedBuff.id,
        category: info ? (info.originKind === 'set' ? 'artifact' : info.originKind) : 'character',
        startMs,
        endMs,
        row: 0,
        unconfirmed: false,
        requiresApplication: false,
        snapshot: false,
      }]);
    }
  }

  const allBars = [...grouped.values()].flat().sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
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
  // When autoExpand evaluated derived hits in result.plan,
  // reconcile same-ID records and append unmaterialized derived records so the canvas matches
  // evaluated points 1:1.
  const planById = result.schedule && result.plan?.timeline
    ? new Map(result.plan.timeline.map(record => [record.id, record]))
    : null;
  const projectIds = new Set(project.timeline.map(record => record.id));
  const reconciledTimeline = planById
    ? project.timeline.flatMap(record => {
        const planned = planById.get(record.id);
        if (!planned) {
          // Drop stale derived records no longer present in the evaluated plan while preserving independent manual records.
          if (record.provenance === 'derived' || Boolean(record.derivedFrom)) return [];
          return [record];
        }
        return [{
          ...record,
          timeMs: planned.timeMs,
          order: planned.order,
          ...(planned.timingSource ? { timingSource: planned.timingSource } : {}),
        }];
      })
    : project.timeline;
  const extraDerived = (result.plan?.timeline ?? []).filter(record =>
    !projectIds.has(record.id) && (record.provenance === 'derived' || Boolean(record.derivedFrom)),
  );
  const effectiveTimeline = extraDerived.length ? [...reconciledTimeline, ...extraDerived] : reconciledTimeline;
  const sorted = sortTimelineRecords(effectiveTimeline);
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
  for (const interval of project.combatStates ?? []) {
    maxEventMs = Math.max(maxEventMs, interval.endMs);
  }
  const activeSpanMs = maxEventMs;
  const durationMs = clampTimeMs(Math.max(15000, maxEventMs + 3000));

  const maxDamage = Math.max(0, ...result.points.map(point => point.value ?? 0));
  const snapshotInstances = new Set(
    (result.reads ?? []).filter(read => read.instanceId).map(read => read.instanceId!),
  );

  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const byActor = new Map<string, ActorTimelineProjection>();
  const actionEdges = new Set<number>();
  const auraItems: ProjectedAuraItem[] = [];
  const onFieldResolver = cachedOnFieldResolver ?? createOnFieldResolver({ ...project, timeline: effectiveTimeline });
  const allOnField = buildOnFieldSpans(onFieldResolver, durationMs);
  let warningCount = 0;

  for (const actor of project.candidate.actors) {
    const element: Element = actor.build?.character.identity.element ?? actor.element ?? 'anemo';
    const maxEnergy = actorBurstCapacity(project, actor);
    const { bars: buffs, rowCount: buffRowCount } = mergeBuffInstances(
      project,
      result.effectInstances ?? [],
      actor.id,
      snapshotInstances,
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
  for (const entry of effectiveTimeline) {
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
      const objectiveDamageIds = result.plan?.objective.damageIds ?? project.objective.damageIds;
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
