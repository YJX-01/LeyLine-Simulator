import { passiveEnergyClock } from './passive-energy';
import { createFieldPresenceReader, derivedSourceKey, createTalentRankReader, definitionKey, findBuildHit, subjectFacts, talentParameterAt, type CalculationBinding, type CalculationEvent, type CalculationFact, type CombatChange, type CombatContext, type CombatFrame, type Element, type Project, type ScheduledActionSummary } from '@leyline/schema';
import { actorIsOnField, grantedSceneEffects } from '../build/build-context';
import { evaluateCombatBindings } from '../runtime/context';
import { grantedBuildEffects, grantedDamageChanges, grantedPeriodicEnergy, grantedResonances } from '../runtime/grants';
import { evaluateProjectStates, prepareProjectRuntime, updateHitOccurrences, type ProjectRuntime } from './project';
import { castWindowStates, rejectedCastIds, scheduleCastExits } from './cast-windows';
import { compiledData } from '../core/compile';
import { calculationEffectInstanceId, collectEffectInstances, type EffectInstance } from '../runtime/effects';
import { mergeActionVariantSpec, particleCooldownKey, resolveActionParticleDeclaration, resolveRecordedAction, takeParticleTrigger } from './action-resolution';

export type ActionWarningMap = Map<string, ScheduledActionSummary['warnings']>;

type Entry = Project['timeline'][number];
const number = (fact?: CalculationFact) => fact?.value?.kind === 'quantity' ? fact.value.value : undefined;
const amount = (unit: 'energy' | 'milliseconds', value: number | undefined): CalculationFact => ({
  value: value === undefined ? null : { kind: 'quantity', unit, value }, provenance: 'derived', sourceRefs: [],
});

/** Single source of truth for resource settlement (cooldowns, burst energy, particles, and pickups). */
export function resolveCombatChanges(project: Project, runtime: ProjectRuntime): CombatChange[] {
  const rules = new Map([...runtime.builds].map(([id, build]) => [id, grantedDamageChanges(build)]));
  const partyParticles = grantedResonances(project.candidate.actors)?.particles ?? [];
  function readsResource(binding?: CalculationBinding): boolean {
    return !!binding && (binding.kind === 'fact' && ['currentEnergy','skillCooldownRemaining'].includes(binding.key)
      || binding.kind === 'formula' && Object.values(binding.inputs).some(readsResource));
  }
  const recovery = [...runtime.builds].flatMap(([actor,b])=>grantedPeriodicEnergy(b).map(grant=>({ actor,...grant })));
  const tracksCasts = project.timeline.some(entry => entry.kind === 'action' &&
    runtime.builds.get(entry.actor)?.character.talents.some(t => t.id === entry.skillId && (t.cooldownParameter || t.energyCapacity !== undefined)));
  const hasActionParticles = Boolean(project.actionStates?.some(state =>
    state.actions.actions.some(action =>
      (action.particles?.length ?? 0) > 0
      || Object.values(action.variants ?? {}).some(variant => (variant.particles?.length ?? 0) > 0),
    ),
  ));
  const trackFacts = tracksCasts || hasActionParticles || recovery.length > 0 || project.timeline.some(entry => entry.aura || entry.derivedParticle) || [...runtime.builds.values()].some(build => grantedBuildEffects(build).some(({ effect }) => readsResource(effect.predicate) || readsResource(effect.value)));
  if (!trackFacts && !partyParticles.length && ![...rules.values()].some(entries => entries.length)) return [];
  const results: CombatChange[] = [], timers = new Map<string, { ready: number; possible: number }>();
  const drops = new Map<string, CombatChange[]>(), picked = new Set<CombatChange>();
  function recordDrop(change: CombatChange) {
    const group = drops.get(change.source) ?? [];
    group.push(change);
    drops.set(change.source, group);
  }
  const energy = new Map<string, number | undefined>(project.candidate.actors.map(actor => [actor.id, 0]));
  const queues = new Map<string, number[]>(project.candidate.actors.map(actor => [actor.id, []]));
  const chargeReduction = new Map<string, number>();
  const auraEnds = new Map<string, Map<string,number | null>>();
  const burstReady = new Map<string, number>();
  const events = new Map(runtime.context.events.map(event => [event.id, event]));
  const rejected = rejectedCastIds(runtime.context.events);
  let seed = project.seed;
  const roll = () => {
    if (seed === undefined) return;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const timeline = [...project.timeline].sort((a,b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id));
  const restoreUntil = passiveEnergyClock(project, timeline, recovery);
  const presenceReader = createFieldPresenceReader({ ...project, timeline: timeline.filter(record =>
    record.fieldSwitch || !rejected.has(record.id) && events.get(record.id)?.occurred !== null) });
  const capacities = new Map(runtime.context.actors.map(actor => [actor.id, number(actor.inputs.energyCapacity)]));
  const cooldownWarnings: { actorId: string; eventId: string; message: string }[] = [];
  const energyWarnings: { actorId: string; eventId: string; message: string }[] = [];
  interface PendingBurstDrain {
    drainAtMs: number;
    actorId: string;
    eventId: string;
    talentId: string;
    talentName: string;
    spent: number | undefined;
    hasEnergyDeclaration: boolean;
  }
  interface PendingActionParticle {
    arriveMs: number;
    sourceEventId: string;
    actorId: string;
    effect: string;
    element: Element | 'clear';
    expectedCount: number;
  }
  const pendingDrains: PendingBurstDrain[] = [];
  const pendingParticles: PendingActionParticle[] = [];
  const pendingSpawns: { spawnMs: number; spawn: () => void }[] = [];
  const particleReady = new Map<string, number>();
  function snapshotResourceStates(timeMs: number): Record<string, Record<string, CalculationFact>> {
    const snapshot: Record<string, Record<string, CalculationFact>> = {};
    for (const id of new Set([...energy.keys(), ...queues.keys(), ...auraEnds.keys()])) {
      const facts: Record<string, CalculationFact> = {};
      if (energy.has(id)) facts.currentEnergy = amount('energy', energy.get(id));
      const queue = queues.get(id);
      if (queue) facts.skillCooldownRemaining = amount('milliseconds', Math.max(0, (queue[0] ?? timeMs) - timeMs));
      for (const [element, end] of auraEnds.get(id) ?? []) {
        facts['aura.' + element] = { value: end === null ? null : { kind: 'boolean', value: timeMs < end }, provenance: 'derived', sourceRefs: [] };
      }
      if (Object.keys(facts).length) snapshot[id] = facts;
    }
    return snapshot;
  }
  function buildInFlightStatContext(arriveMs: number): { context: CombatContext; eventId: string } {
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
      const castFrames = castWindowStates({ ...project, timeline: [...shiftedTimeline, probeRecord] }, rejected, runtime.context.hitlagExtensions).frames.get(probeId);
      if (castFrames) {
        for (const phase of ['before', 'after'] as const) {
          for (const [actorId, facts] of Object.entries(castFrames[phase])) {
            probeDerived[phase][actorId] = { ...facts };
          }
        }
      }
    }
    const resourceFacts = snapshotResourceStates(arriveMs);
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
      ...runtime.context,
      events: [
        ...runtime.context.events.map(ev => (ev.timeMs === arriveMs ? { ...ev, order: ev.order + 1 } : ev)),
        probeEvent,
      ],
    };
    return { context: queryContext, eventId: probeId };
  }
  function creditParticleEnergy(params: {
    source: string;
    actor: string;
    effect: string;
    timeMs: number;
    particles: number;
    element: Element | 'clear';
    presence: (actorId: string) => boolean | null;
    statEventId: string;
    statContext: CombatContext;
    includeParticleCount?: boolean;
    castId?: string;
  }) {
    const teamSize = project.candidate.actors.length;
    for (const member of project.candidate.actors) {
      const change: CombatChange = {
        source: params.source,
        actor: params.actor,
        effect: params.effect,
        timeMs: params.timeMs,
        kind: 'particle-energy',
        recipient: member.id,
        status: 'applied',
        ...(params.includeParticleCount ? { particles: params.particles } : {}),
        ...(params.element !== 'clear' ? { particleElement: params.element } : {}),
      };
      const onField = params.presence(member.id);
      const sourceUnknown = params.castId !== undefined && events.get(params.castId)?.occurred === null;
      const ordinaryRecharge = member.build && stat(member.id, params.statEventId, 'energyRecharge', params.statContext);
      const particleBonus = hasParticleBonus ? stat(member.id, params.statEventId, 'particleEnergyRecharge', params.statContext) : 0;
      if (ordinaryRecharge === undefined || particleBonus === undefined || teamSize > 4 || onField === null || sourceUnknown) {
        change.status = 'unknown';
        change.missing = [sourceUnknown ? 'skillCooldownRemaining' : onField === null ? 'onField' : teamSize > 4 ? 'partySize' : 'energyRecharge'];
      } else {
        const recharge = ordinaryRecharge + particleBonus;
        const share = onField ? 1 : (10 - teamSize) / 10;
        const perParticle = params.element === 'clear'
          ? 2
          : member.build?.character.identity.element === params.element
            ? 3
            : 1;
        change.energyGain = params.particles * perParticle * share * recharge;
        const previous = energy.get(member.id) ?? 0;
        const capacity = capacities.get(member.id);
        if (capacity !== undefined) {
          change.energyAfter = Math.min(capacity, previous + change.energyGain);
          energy.set(member.id, change.energyAfter);
        }
      }
      results.push(change);
    }
  }
  function pickupPresence(actorId: string, timeMs: number, order: number, after = false) {
    const reading = presenceReader(actorId, timeMs, order, after);
    return reading?.value ?? null;
  }
  function creditScheduledParticle(particle: PendingActionParticle, sourceOrder?: number) {
    // In-flight particles arrive in the LAND band before same-ms ACT/fieldSwitch events (order = -1);
    // Immediate pickups include their producing cast, up to its own order in this millisecond.
    const presenceOrder = sourceOrder ?? -1;

    const statAnchor = sourceOrder !== undefined
      ? { context: runtime.context, eventId: particle.sourceEventId }
      : buildInFlightStatContext(particle.arriveMs);
    creditParticleEnergy({
      source: particle.sourceEventId,
      castId: particle.sourceEventId,
      actor: particle.actorId,
      effect: particle.effect,
      timeMs: particle.arriveMs,
      particles: particle.expectedCount,
      element: particle.element,
      presence: actor => pickupPresence(actor, particle.arriveMs, presenceOrder, sourceOrder !== undefined),
      statEventId: statAnchor.eventId,
      statContext: statAnchor.context,
      includeParticleCount: true,
    });
  }
  function applyBurstDrain(drain: PendingBurstDrain) {
    const previous = energy.get(drain.actorId) ?? 0;
    const source = { actor: drain.actorId, source: drain.eventId, effect: drain.talentId, timeMs: drain.drainAtMs };
    if (drain.spent === undefined) {
      if (drain.hasEnergyDeclaration) {
        results.push({ ...source, kind: 'burst-energy', status: 'unknown', missing: ['energySpent'] });
      }
      return;
    }
    if (previous < drain.spent) {
      energy.set(drain.actorId, previous);
      results.push({ ...source, kind: 'burst-energy', status: 'excluded', feasibilityWarning: 'energy', energyAfter: previous });
      energyWarnings.push({ actorId: drain.actorId, eventId: drain.eventId, message: `${drain.talentName} 元素能量不足（当前 ${previous} / 需要 ${drain.spent}），伤害照常计算。` });
    } else {
      const after = previous - drain.spent;
      energy.set(drain.actorId, after);
      if (drain.hasEnergyDeclaration) {
        results.push({
          ...source,
          kind: 'burst-energy',
          status: 'applied',
          energyGain: drain.spent === 0 ? 0 : -drain.spent,
          energyAfter: after,
        });
      }
    }
  }
  function flushPendingResources(upToMs: number) {
    pendingSpawns.sort((a, b) => a.spawnMs - b.spawnMs);
    pendingParticles.sort((a, b) => a.arriveMs - b.arriveMs);
    pendingDrains.sort((a, b) => a.drainAtMs - b.drainAtMs);
    for (;;) {
      const nextParticle = pendingParticles[0];
      const nextDrain = pendingDrains[0];
      const particleTime = nextParticle && nextParticle.arriveMs <= upToMs ? nextParticle.arriveMs : Infinity;
      const drainTime = nextDrain && nextDrain.drainAtMs <= upToMs ? nextDrain.drainAtMs : Infinity;
      const nextSpawn = pendingSpawns[0];
      if (nextSpawn && nextSpawn.spawnMs <= Math.min(particleTime, drainTime, upToMs)) {
        pendingSpawns.shift();
        nextSpawn.spawn();
        pendingParticles.sort((a, b) => a.arriveMs - b.arriveMs);
        continue;
      }
      if (!Number.isFinite(particleTime) && !Number.isFinite(drainTime)) break;
      // Same-ms ordering: particle LAND arrives before burst drain ACT (matches jumping clock).
      if (particleTime <= drainTime) {
        pendingParticles.shift();
        restoreUntil(particleTime, energy, id => capacities.get(id), results);
        creditScheduledParticle(nextParticle!);
      } else {
        pendingDrains.shift();
        restoreUntil(drainTime, energy, id => capacities.get(id), results);
        applyBurstDrain(nextDrain!);
      }
    }
    if (Number.isFinite(upToMs)) {
      restoreUntil(upToMs, energy, id => capacities.get(id), results);
    }
  }
  function frame(actor: string, eventId: string): CombatFrame {
    return { eventId, ownerId: actor, recipientId: actor, contributorId: null, targetId: 'target', phase: 'before', sourceEventId: null,
      facts: {}, actorFacts: {}, applications: [], captures: {}, factOverrides: [], hit: null };
  }
  const stat = (actor: string, eventId: string, key: string, context: CombatContext = runtime.context) => {
    const result = evaluateCombatBindings(runtime.team.program, context, { value: { kind: 'attribute', actor: { role: 'owner' },
      key: { namespace: 'builtin', id: 'attribute.' + key }, at: { kind: 'current', phase: 'same' } } }, frame(actor, eventId)).outputs.value;
    return result?.state === 'known' && result.value.kind === 'quantity' ? result.value.value : undefined;
  };
  const hasSkillReduction = compiledData(runtime.team.program)!.attributes.has(definitionKey({ namespace: 'builtin', id: 'attribute.elementalSkillCooldownReduction' }));
  const hasParticleBonus = compiledData(runtime.team.program)!.attributes.has(definitionKey({ namespace: 'builtin', id: 'attribute.particleEnergyRecharge' }));
  function skillReduction(actor: string, eventId: string) {
    const general = stat(actor, eventId, 'skillCooldownReduction');
    const specific = hasSkillReduction ? stat(actor, eventId, 'elementalSkillCooldownReduction') : 0;
    return general === undefined || specific === undefined ? undefined : Math.min(1, general + specific);
  }
  function publish(entry: Entry, phase: 'before' | 'after') {
    if (!trackFacts && !partyParticles.length) return;
    const states = events.get(entry.id)!.derivedStates ??= { before: {}, after: {} };
    for (const [id, facts] of Object.entries(snapshotResourceStates(entry.timeMs))) {
      states[phase][id] = { ...states[phase][id], ...facts };
    }
  }
  function pickup(entry: Entry, source: string) {
    const drop = drops.get(source)?.find(row => entry.particleEffect ? row.effect === entry.particleEffect : row.kind === 'clear-particles');
    if (!drop || picked.has(drop)) return;
    picked.add(drop);
    if (drop.status !== 'applied') {
      for (const member of project.candidate.actors) {
        const change: CombatChange = { source: entry.id, actor: drop.actor, effect: drop.effect, timeMs: entry.timeMs, kind: 'particle-energy',
          recipient: member.id, status: drop.status, ...(drop.particleElement ? { particleElement: drop.particleElement } : {}) };
        if (drop.status === 'unknown') change.missing = drop.missing;
        results.push(change);
      }
      return;
    }
    creditParticleEnergy({
      source: entry.id,
      actor: drop.actor,
      effect: drop.effect,
      timeMs: entry.timeMs,
      particles: drop.particles!,
      element: drop.particleElement ?? 'clear',
      presence: actor => actor === entry.actor,
      statEventId: entry.id,
      statContext: runtime.context,
    });
  }
  const handledSlots = new Set<string>();
  const handledParticleEffects = new Set<string>();
  for (const record of timeline) {
    if (record.derivedParticle && record.derivedFrom) handledSlots.add(derivedSourceKey(record.derivedFrom));
    if (record.derivedParticle?.effect && record.sourceEventIds?.length) {
      for (const sourceId of record.sourceEventIds) {
        handledParticleEffects.add(`${sourceId}\0${record.derivedParticle.effect}`);
      }
    }
  }
  for (const entry of timeline) {
    flushPendingResources(entry.timeMs);
    const event = events.get(entry.id)!;
    for (const [actor, queue] of queues) queues.set(actor, queue.filter(end => end > entry.timeMs));
    for (const actor of project.candidate.actors) {
      const own = subjectFacts(entry.damage?.facts, { kind: 'actor', id: actor.id });
      const observed = own?.currentEnergy ?? (entry.actor === actor.id ? entry.facts?.currentEnergy : undefined);
      const observedEnergy = number(observed);
      if (observedEnergy !== undefined) energy.set(actor.id, observedEnergy);
      const remaining = own?.skillCooldownRemaining ?? (entry.actor === actor.id ? entry.facts?.skillCooldownRemaining : undefined);
      if (remaining) {
        const ms = number(remaining);
        if (ms === undefined) queues.delete(actor.id);
        else if (!ms) queues.set(actor.id, []);
        else {
          const queue = queues.get(actor.id) ?? [], next = entry.timeMs + ms;
          queues.set(actor.id, [next, ...queue.slice(1).map(time => next + time - queue[0])]);
        }
      }
    }
    publish(entry, 'before');
    if (entry.aura) {
      const { element,baseDurationMs }=entry.aura;
      const key='auraDurationReduction.'+element;
      const reduction=baseDurationMs===0?0:stat(entry.actor,entry.id,key);
      const durationMs=reduction===undefined?undefined:Math.round(baseDurationMs*(1-reduction));
      const owned=auraEnds.get(entry.actor) ?? new Map<string,number|null>();
      owned.set(element,durationMs===undefined?null:entry.timeMs+durationMs);auraEnds.set(entry.actor,owned);
      results.push({kind:'aura-duration',effect:'aura.'+element,source:entry.id,actor:entry.actor,timeMs:entry.timeMs,
        ...(durationMs===undefined?{status:'unknown',missing:[key]}:{status:'applied',durationMs})});
    }
    if (entry.particleSource) pickup(entry, entry.particleSource);
    if (entry.derivedParticle) {
      creditParticleEnergy({
        source: entry.id,
        actor: entry.actor,
        castId: entry.derivedFrom?.actionRecordId,
        effect: entry.derivedParticle.effect ?? entry.id,
        timeMs: entry.timeMs,
        particles: entry.derivedParticle.expectedCount,
        element: entry.derivedParticle.element,
        presence: actor => pickupPresence(actor, entry.timeMs, entry.order),
        statEventId: entry.id,
        statContext: runtime.context,
        includeParticleCount: true,
      });
    }
    const build = runtime.builds.get(entry.actor);
    if (build && entry.kind === 'action' && !rejected.has(entry.id)) {
      const talent = build.character.talents.find(t => t.id === entry.skillId);
      const actions = project.actionStates?.find(state => state.actorId === entry.actor)?.actions.actions;
      const resolution = resolveRecordedAction(entry, build, actions);
      const spec = resolution.action && mergeActionVariantSpec(resolution.action, resolution.variantKey ?? entry.actionVariant);
      const behavior = spec?.behavior;
      const cooldownStartOffsetMs = typeof behavior?.cooldownStartOffsetMs === 'number' ? behavior.cooldownStartOffsetMs : 0;
      const energyDrainOffsetMs = typeof behavior?.energyDrainOffsetMs === 'number' ? behavior.energyDrainOffsetMs : 0;
      if (spec?.particles.length) {
        spec.particles.forEach((particle, idx) => {
          // Tick particles are bound to actual summon ticks when actions are expanded; never fire once blindly here.
          if (particle.sourceKind === 'tick') return;
          const resolvedParticle = resolveActionParticleDeclaration(particle);
          if (!resolvedParticle.ok || resolvedParticle.expectedCount <= 0) {
            return;
          }
          const spawnMs = Math.min(3600000, entry.timeMs + resolvedParticle.spawnOffsetMs);
          const arriveMs = Math.min(3600000, spawnMs + resolvedParticle.travelMs);
          const slotKey = `particle:${idx}`;
          const pending: PendingActionParticle = {
            arriveMs, sourceEventId: entry.id, actorId: entry.actor,
            effect: `${entry.actionId ?? resolution.action?.id ?? entry.skillId ?? entry.id}:${slotKey}`,
            element: particle.element, expectedCount: resolvedParticle.expectedCount,
          };
          const spawn = () => {
            const key = particleCooldownKey(entry.actor, entry.skillId ?? resolution.action?.skillId ?? entry.actionId ?? resolution.action?.id, 'direct', idx);
            if (!takeParticleTrigger(particleReady, key, spawnMs, particle.icdMs)) return;
            if (handledSlots.has(derivedSourceKey({ actionRecordId: entry.id, slotKey, ordinal: 0 }))) return;
            if (handledParticleEffects.has(`${entry.id}\0${pending.effect}`)) return;
            if (arriveMs === entry.timeMs) creditScheduledParticle(pending, entry.order);
            else pendingParticles.push(pending);
          };
          if (spawnMs === entry.timeMs) spawn();
          else pendingSpawns.push({ spawnMs, spawn });
        });
      }
      if (talent?.category === 'skill') {
        const seconds = talentParameterAt(talent, talent.cooldownParameter, runtime.team.talentRank(build, 'skill'));
        const queue = queues.get(entry.actor) ?? [];
        const maxCharges = (talent.skillCharges ?? 1) + build.character.constellations.filter(c=>c.rank<=build.constellation && c.extraSkillCharge).length;
        const saved = queue.length ? chargeReduction.get(entry.actor) : undefined;
        const adjustment = seconds === undefined ? undefined : saved ?? skillReduction(entry.actor, entry.id);
        const duration = entry.facts?.skillCooldownMs ? number(entry.facts.skillCooldownMs)
          : seconds !== undefined && adjustment !== undefined ? Math.round(1000 * seconds * (1 - adjustment)) : undefined;
        if (event.occurred === null) {
          results.push({ actor:entry.actor, source:entry.id, effect:talent.id, timeMs:entry.timeMs, kind:'skill-charge', status:'unknown', missing:['skillCooldownRemaining'] });
        } else if (queue.length >= maxCharges) {
          // Non-blocking: report cooldown warning without suppressing skill cast or derived damage.
          const remainingMs = Math.max(0, queue[0] - entry.timeMs);
          results.push({actor:entry.actor,source:entry.id,effect:talent.id,timeMs:entry.timeMs,kind:'skill-charge',status:'excluded',feasibilityWarning:'cooldown',chargesAfter:0,cooldownAfterMs:remainingMs});
          cooldownWarnings.push({ actorId: entry.actor, eventId: entry.id, message: `${talent.name} 处于冷却中（剩余 ${remainingMs}ms），伤害照常计算。` });
        } else if (duration !== undefined && duration > 0) {
          if (talent.skillCharges && !queue.length && adjustment !== undefined) chargeReduction.set(entry.actor,adjustment);
          const startAnchor = entry.timeMs + cooldownStartOffsetMs;
          queues.set(entry.actor, [...queue, (queue.at(-1) ?? startAnchor) + duration]);
          if(talent.skillCharges) results.push({actor:entry.actor,source:entry.id,effect:talent.id,timeMs:entry.timeMs,kind:'skill-charge',status:'applied',
            chargesAfter:maxCharges-queue.length-1,cooldownAfterMs:(queues.get(entry.actor)![0]-entry.timeMs)});
        }
      }
      if (talent?.category === 'burst' && (talent.energyCapacity !== undefined || talent.cooldownParameter || entry.facts?.energySpent)) {
        const capacity = capacities.get(entry.actor);
        const spent = entry.facts?.energySpent ? number(entry.facts.energySpent) : talent.energyCapacity !== undefined ? capacity : undefined;
        const cooldown = talentParameterAt(talent, talent.cooldownParameter, runtime.team.talentRank(build, 'burst'));
        const next = burstReady.get(entry.actor) ?? 0;
        const source = { actor:entry.actor, source:entry.id, effect:talent.id, timeMs:entry.timeMs };
        const onCooldown = entry.timeMs < next;
        if (onCooldown) {
          const remainingMs = next - entry.timeMs;
          results.push({...source, kind:'burst-cooldown', status:'excluded', feasibilityWarning:'cooldown', cooldownAfterMs:remainingMs});
          cooldownWarnings.push({ actorId: entry.actor, eventId: entry.id, message: `${talent.name} 处于冷却中（剩余 ${remainingMs}ms），伤害照常计算。` });
        }
        // Non-blocking: update burst cooldown and energy tracking without calling reject(entry).
        if (!onCooldown && cooldown !== undefined) {
          const reduction = stat(entry.actor,entry.id,'skillCooldownReduction');
          if (reduction !== undefined) {
            const nextReady = entry.timeMs + cooldownStartOffsetMs + Math.round(1000*cooldown*(1-reduction));
            burstReady.set(entry.actor, nextReady);
          }
        }
        const burstDrain: PendingBurstDrain = {
          drainAtMs: entry.timeMs + energyDrainOffsetMs,
          actorId: entry.actor,
          eventId: entry.id,
          talentId: talent.id,
          talentName: talent.name,
          spent,
          hasEnergyDeclaration: talent.energyCapacity !== undefined || Boolean(entry.facts?.energySpent),
        };
        if (energyDrainOffsetMs > 0) {
          pendingDrains.push(burstDrain);
        } else {
          applyBurstDrain(burstDrain);
        }
      }
    }
    const actor = event.actorId, hit = entry.damage && findBuildHit(build, entry.damage.hit);
    for (const rule of partyParticles) {
      const reaction = event.reactionId ?? (entry.damage?.reaction && entry.damage.reaction !== 'none' ? entry.damage.reaction.type : undefined);
      if (!reaction || !(rule.reactions.includes(reaction) || reaction === 'swirl' && entry.reactionEvent && rule.swirlElements.includes(entry.reactionEvent.element))) continue;
      const timer = timers.get(rule.id) ?? {ready:0,possible:0};
      const row: CombatChange = {source:entry.id, actor:actor ?? entry.actor, effect:rule.id, timeMs:entry.timeMs, kind:'elemental-particles', particleElement:rule.element, status:'excluded'};
      results.push(row);
      recordDrop(row);
      if (entry.timeMs < timer.ready || event.occurred === false || number(event.facts.targetsDamaged) === 0) continue;
      const missing = [];
      if (!actor || !event.reactionId) missing.push('reactionTrigger');
      if (event.occurred === null) missing.push('hitApplied');
      if (entry.timeMs < timer.possible) missing.push('previousTrigger');
      if (missing.length) {
        row.status = 'unknown'; row.missing = missing;
        timers.set(rule.id,{ready:timer.ready,possible:entry.timeMs + rule.cooldownMs});
      } else {
        row.status = 'applied'; row.particles = rule.count; row.nextTriggerMs = entry.timeMs + rule.cooldownMs;
        timers.set(rule.id,{ready:row.nextTriggerMs,possible:row.nextTriggerMs});
      }
    }
    if (actor && entry.damage && hit && !entry.reactionEvent) for (const { id, rule } of rules.get(actor) ?? []) {
      if (rule.categories && (!hit.hit.category || !rule.categories.includes(hit.hit.category))) continue;
      const index = runtime.builds.get(actor)!.refinement - 1, key = JSON.stringify([actor,id]);
      const timer = timers.get(key) ?? { ready: 0, possible: 0 }, cooldown = rule.cooldownMs[index];
      const row: CombatChange = { actor, effect: id, source: entry.id, timeMs: entry.timeMs, kind: rule.change.kind, status: 'excluded' };
      results.push(row);
      if (rule.change.kind === 'clear-particles') recordDrop(row);
      if (entry.timeMs < timer.ready) { row.nextTriggerMs = timer.ready; continue; }
      const facts = event.facts, targets = number(facts.targetsDamaged);
      const critical = facts.criticalTargets ? number(facts.criticalTargets) : entry.damage.crit === 'critical' ? targets : entry.damage.crit === 'noncritical' ? 0 : undefined;
      if (targets === 0 || rule.critical && critical === 0) continue;
      const active = actorIsOnField(runtime.team, runtime.context, frame(actor, entry.id), actor);
      if (active === false) continue;
      const applies = event.occurred === undefined ? true : event.occurred;
      if (applies === false) continue;
      const n = rule.critical ? critical : targets;
      const missing: string[] = [];
      if (active === undefined) missing.push('onField');
      if (applies !== true) missing.push('hitApplied');
      if (targets === undefined) missing.push('targetsDamaged');
      if (rule.critical && critical === undefined) missing.push('criticalTargets');
      if (entry.timeMs < timer.possible) missing.push('previousTrigger');
      const probability = n === undefined ? undefined : 1 - (1 - rule.chance[index]) ** n;
      row.probability = probability;
      const sample = probability !== undefined && probability < 1 ? facts.triggerRoll ? number(facts.triggerRoll) : roll() : 0;
      if (probability !== undefined && sample !== undefined && sample >= probability) continue;
      if (sample === undefined) missing.push('triggerRoll');
      if (missing.length) {
        row.status = 'unknown'; row.missing = missing;
        timers.set(key, { ...timer, possible: Math.max(timer.possible, entry.timeMs + cooldown) });
        continue;
      }
      row.status = 'applied'; row.nextTriggerMs = entry.timeMs + cooldown;
      timers.set(key, { ready: row.nextTriggerMs, possible: row.nextTriggerMs });
      if (rule.change.kind === 'clear-particles') row.particles = rule.change.count;
      else {
        const queue = queues.get(actor) ?? [];
        if (queue.length) {
          const saved = queue[0] - entry.timeMs;
          queues.set(actor, queue.slice(1).map(time => time - saved));
        }
        row.cooldownAfterMs = Math.max(0, (queues.get(actor)?.[0] ?? entry.timeMs) - entry.timeMs);
      }
    }
    publish(entry, 'after');
  }
  flushPendingResources(Infinity);
  if (cooldownWarnings.length) {
    runtime.feasibility.push({
      category: 'resource-cooldown',
      status: 'conflict',
      actorIds: [...new Set(cooldownWarnings.map(warning => warning.actorId))],
      itemRefs: [],
      diagnostics: cooldownWarnings.map(warning => ({
        code: 'invalid-range',
        severity: 'warning',
        jsonPointer: `/timeline/${warning.eventId}`,
        eventId: warning.eventId,
        message: warning.message,
        affectedOutputIds: [],
      })),
    });
  }
  if (energyWarnings.length) {
    runtime.feasibility.push({
      category: 'resource-energy',
      status: 'conflict',
      actorIds: [...new Set(energyWarnings.map(warning => warning.actorId))],
      itemRefs: [],
      diagnostics: energyWarnings.map(warning => ({
        code: 'invalid-range',
        severity: 'warning',
        jsonPointer: `/timeline/${warning.eventId}`,
        eventId: warning.eventId,
        message: warning.message,
        affectedOutputIds: [],
      })),
    });
  }
  return results;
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
      const explicitSpent = record?.facts?.energySpent ? number(record.facts.energySpent) : undefined;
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

export function expandCastExits(project:Project) {
  if(!project.candidate.actors.some(a=>a.build?.character.talents.some(t=>t.castWindow?.exit)) || !project.timeline.some(r=>r.kind==='action')) return project;
  const prepared=prepareProjectRuntime(project);
  if(!prepared.ok) return project;
  resolveCombatChanges(project,prepared.runtime);
  return scheduleCastExits(project,rejectedCastIds(prepared.runtime.context.events), prepared.runtime.context.hitlagExtensions);
}

export function projectBuffContext(project: Project, includeInstances = false) {
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) return;
  if (project.actionStates?.length) {
    evaluateProjectStates(prepared.runtime,project.actionStates);
    updateHitOccurrences(prepared.runtime,project.timeline);
  }
  resolveCombatChanges(project,prepared.runtime);
  const {events, factIntervals} = prepared.runtime.context;
  const instances = new Map<string, EffectInstance[]>();
  if (includeInstances) {
    const data = compiledData(prepared.runtime.team.program)!;
    for (const instance of collectEffectInstances(data, prepared.runtime.context, 'target', () => true)) {
      const key = calculationEffectInstanceId(instance.owner.id, instance.definition.identity, null);
      const list = instances.get(key) ?? [];
      list.push(instance);
      instances.set(key, list);
    }
  }
  return { events, factIntervals, instances, teamFacts: prepared.runtime.context.team.facts,
    stateFrames: prepared.runtime.context.stateFrames, sceneGrants: grantedSceneEffects(prepared.runtime.team) };
}

export function projectCombatEvents(project: Project) { return projectBuffContext(project)?.events ?? []; }

export function projectCastFact(project:Project,actorId:string,fact:string,timeMs:number,recordId?:string):boolean|undefined {
  const actor=project.candidate.actors.find(member=>member.id===actorId);
  if (!actor?.build?.character.talents.some(t=>t.castWindow?.fact===fact)) return;
  const source=project.timeline.find(entry=>entry.id===recordId);
  let id='window-query';
  for(let n=1; !source && project.timeline.some(entry=>entry.id===id); n++) id='window-query-'+n;
  const anchor:Entry=source ? {...source,timeMs} : {id, actor:actorId,timeMs,order:Number.MAX_SAFE_INTEGER,kind:'capture',definition:actor.character};
  const world={...project,timeline:[...project.timeline.filter(entry=>entry!==source),anchor]};
  const value=projectCombatEvents(world).find(entry=>entry.id===anchor.id)?.derivedStates?.before[actorId]?.[fact]?.value;
  return value?.kind==='boolean' ? value.value : undefined;
}
