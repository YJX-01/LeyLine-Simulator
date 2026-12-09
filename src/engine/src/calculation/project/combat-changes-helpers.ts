import {
  createTalentRankReader, talentParameterAt,
  type Build, type CalculationBinding, type CalculationEvent, type CalculationFact, type CalculationFeasibility,
  type CombatChange, type CombatContext, type Project, type ScheduledActionSummary,
} from '@leyline/schema';
import { grantedBuildEffects } from '../runtime/grants';
import { castWindowStates } from './cast-windows';

export type ActionWarningMap = Map<string, ScheduledActionSummary['warnings']>;
export interface ResourceWarningEntry { actorId: string; eventId: string; message: string }

type Entry = Project['timeline'][number];

export const factNumber = (fact?: CalculationFact) => fact?.value?.kind === 'quantity' ? fact.value.value : undefined;

export const resourceAmount = (unit: 'energy' | 'milliseconds', value: number | undefined): CalculationFact => ({
  value: value === undefined ? null : { kind: 'quantity', unit, value },
  provenance: 'derived',
  sourceRefs: [],
});

function readsResource(binding?: CalculationBinding): boolean {
  return !!binding && (
    binding.kind === 'fact' && ['currentEnergy', 'skillCooldownRemaining'].includes(binding.key)
    || binding.kind === 'formula' && Object.values(binding.inputs).some(readsResource)
  );
}

export function shouldTrackResourceFacts(
  project: Project,
  builds: ReadonlyMap<string, Build>,
  hasRecovery: boolean,
): boolean {
  const tracksCasts = project.timeline.some(entry => entry.kind === 'action' &&
    builds.get(entry.actor)?.character.talents.some(t => t.id === entry.skillId && (t.cooldownParameter || t.energyCapacity !== undefined)));
  const hasActionParticles = Boolean(project.actionStates?.some(state =>
    state.actions.actions.some(action =>
      (action.particles?.length ?? 0) > 0
      || Object.values(action.variants ?? {}).some(variant => (variant.particles?.length ?? 0) > 0),
    ),
  ));
  return tracksCasts || hasActionParticles || hasRecovery
    || project.timeline.some(entry => entry.aura || entry.derivedParticle)
    || [...builds.values()].some(build => grantedBuildEffects(build).some(({ effect }) => readsResource(effect.predicate) || readsResource(effect.value)));
}

export function snapshotResourceStates(
  timeMs: number,
  energy: ReadonlyMap<string, number | undefined>,
  queues: ReadonlyMap<string, number[]>,
  auraEnds: ReadonlyMap<string, Map<string, number | null>>,
): Record<string, Record<string, CalculationFact>> {
  const snapshot: Record<string, Record<string, CalculationFact>> = {};
  for (const id of new Set([...energy.keys(), ...queues.keys(), ...auraEnds.keys()])) {
    const facts: Record<string, CalculationFact> = {};
    if (energy.has(id)) facts.currentEnergy = resourceAmount('energy', energy.get(id));
    const queue = queues.get(id);
    if (queue) facts.skillCooldownRemaining = resourceAmount('milliseconds', Math.max(0, (queue[0] ?? timeMs) - timeMs));
    for (const [element, end] of auraEnds.get(id) ?? []) {
      facts['aura.' + element] = { value: end === null ? null : { kind: 'boolean', value: timeMs < end }, provenance: 'derived', sourceRefs: [] };
    }
    if (Object.keys(facts).length) snapshot[id] = facts;
  }
  return snapshot;
}

export function buildInFlightStatContext(params: {
  arriveMs: number;
  project: Project;
  timeline: readonly Entry[];
  runtimeContext: CombatContext;
  events: ReadonlyMap<string, CalculationEvent>;
  rejected: ReadonlySet<string>;
  resourceFacts: Record<string, Record<string, CalculationFact>>;
}): { context: CombatContext; eventId: string } {
  const { arriveMs, project, timeline, runtimeContext, events, rejected, resourceFacts } = params;
  let probeId = '__particle_arrive_probe__';
  for (let suffix = 1; events.has(probeId); suffix++) probeId = `__particle_arrive_probe_${suffix}__`;
  const probeActor = project.candidate.actors[0];
  const probeDerived: NonNullable<CalculationEvent['derivedStates']> = { before: {}, after: {} };
  if (probeActor) {
    const probeRecord: Entry = {
      id: probeId,
      actor: probeActor.id,
      kind: 'state-change',
      definition: probeActor.character,
      timeMs: arriveMs,
      order: 0,
    };
    const shiftedTimeline = timeline.map(entry => (entry.timeMs === arriveMs ? { ...entry, order: entry.order + 1 } : entry));
    const castFrames = castWindowStates({ ...project, timeline: [...shiftedTimeline, probeRecord] }, rejected).frames.get(probeId);
    if (castFrames) {
      for (const phase of ['before', 'after'] as const) {
        for (const [actorId, facts] of Object.entries(castFrames[phase])) {
          probeDerived[phase][actorId] = { ...facts };
        }
      }
    }
  }
  for (const [actorId, facts] of Object.entries(resourceFacts)) {
    probeDerived.before[actorId] = { ...probeDerived.before[actorId], ...facts };
    probeDerived.after[actorId] = { ...probeDerived.after[actorId], ...facts };
  }
  const hasDerived = Object.keys(probeDerived.before).length > 0 || Object.keys(probeDerived.after).length > 0;
  const probeEvent: CalculationEvent = {
    id: probeId,
    kind: 'state-change',
    actorId: null,
    targetIds: [],
    timeMs: arriveMs,
    order: 0,
    sourceEventIds: [],
    facts: {},
    ...(hasDerived ? { derivedStates: probeDerived } : {}),
  };
  const queryContext: CombatContext = {
    ...runtimeContext,
    events: [
      ...runtimeContext.events.map(ev => (ev.timeMs === arriveMs ? { ...ev, order: ev.order + 1 } : ev)),
      probeEvent,
    ],
  };
  return { context: queryContext, eventId: probeId };
}

export function appendResourceFeasibilityWarnings(
  feasibility: CalculationFeasibility[],
  cooldownWarnings: readonly ResourceWarningEntry[],
  energyWarnings: readonly ResourceWarningEntry[],
): void {
  const push = (category: 'resource-cooldown' | 'resource-energy', warnings: readonly ResourceWarningEntry[]) => {
    if (!warnings.length) return;
    feasibility.push({
      category,
      status: 'conflict',
      actorIds: [...new Set(warnings.map(warning => warning.actorId))],
      itemRefs: [],
      diagnostics: warnings.map(warning => ({
        code: 'invalid-range',
        severity: 'warning',
        jsonPointer: `/timeline/${warning.eventId}`,
        eventId: warning.eventId,
        message: warning.message,
        affectedOutputIds: [],
      })),
    });
  };
  push('resource-cooldown', cooldownWarnings);
  push('resource-energy', energyWarnings);
}

/** Derive per-action schedule warnings directly from settled CombatChanges so every UI/report view agrees 1:1. */
export function buildActionWarningsFromCombatChanges(
  project: Project,
  combatChanges: readonly CombatChange[] | undefined,
): ActionWarningMap {
  const warnings: ActionWarningMap = new Map();
  if (!combatChanges?.length) return warnings;
  const actorsById = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const recordsById = new Map(project.timeline.map(record => [record.id, record]));
  const rankReader = createTalentRankReader(project.candidate.actors);

  for (const change of combatChanges) {
    if (change.status !== 'excluded') continue;
    if (change.kind !== 'skill-charge' && change.kind !== 'burst-cooldown' && change.kind !== 'burst-energy') continue;
    const actor = actorsById.get(change.actor);
    const talent = actor?.build?.character.talents.find(t => t.id === change.effect);
    const talentName = talent?.name ?? change.effect;
    const list = warnings.get(change.source) ?? [];
    if (change.kind === 'burst-energy' || change.feasibilityWarning === 'energy') {
      const record = recordsById.get(change.source);
      const explicitSpent = record?.facts?.energySpent ? factNumber(record.facts.energySpent) : undefined;
      const capParam = actor?.build && talent?.energyCapacity && typeof talent.energyCapacity === 'object'
        ? talentParameterAt(talent, talent.energyCapacity.parameter, rankReader(actor.build, 'burst'))
        : (talent?.energyCapacity === 0 ? 0 : undefined);
      const requiredEnergy = explicitSpent ?? capParam;
      const currentEnergy = change.energyAfter;
      list.push({
        kind: 'energy',
        message: `${talentName} 能量不足（${currentEnergy ?? '?'}/${requiredEnergy ?? '?'}）`,
        ...(currentEnergy !== undefined ? { currentEnergy } : {}),
        ...(requiredEnergy !== undefined ? { requiredEnergy } : {}),
      });
    } else {
      const remainingMs = change.cooldownAfterMs ?? 0;
      list.push({
        kind: 'cooldown',
        message: `${talentName} 冷却中（剩余 ${remainingMs}ms）`,
        remainingMs,
      });
    }
    warnings.set(change.source, list);
  }
  return warnings;
}
