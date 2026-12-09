import {
  createFieldPresenceReader, putHitFact, subjectFacts,
  type Build, type CalculationEvent, type CalculationEventSelector, type CalculationFact, type CombatContext, type Project,
} from '@leyline/schema';
import { eventMatches } from '../runtime/effects';
import { calculationBudgets } from '../core/compile';

type World = Pick<Project, 'candidate' | 'timeline' | 'combatBaseline' | 'combatStates'>;
type Rules = NonNullable<Build['character']['metadata']['stanceRules']>;
type Transition = Rules['transitions'][number];
type Guard = NonNullable<Transition['when']>;
type Update = Transition['updates'][number];
type Amount = Extract<Update, { op: 'set' }>['amount'];
type Ranked = Rules['pools'][string]['capacity'];
type Pool = { value: number; end: number; expiries: number[]; touched: boolean };
type Phase = 'before' | 'after';
type Frames = NonNullable<CalculationEvent['derivedStates']>;

function matches(selector: CalculationEventSelector | CalculationEventSelector[], event: CalculationEvent, owner: string) {
  const branches = Array.isArray(selector) ? selector : [selector];
  return branches.some(branch => eventMatches(branch, event, owner, 'target') === true);
}

/** Each equipped build owns its pools and clocks. Internal ticks do not add synthetic project records. */
function replay(world: World, owner: string, build: Build, rules: Rules, events: CalculationEvent[],
  records: Map<string, Project['timeline'][number]>, presence: ReturnType<typeof createFieldPresenceReader>,
  allowPresets: boolean, stanceFrames: Map<string, Frames>) {
  const rank = (n: Ranked) => typeof n === 'number' ? n : build.constellation >= n.constellation ? n.upgraded : n.base;
  const pools = new Map<string, Pool>(Object.keys(rules.pools).map(key => [key, { value: 0, end: Infinity, expiries: [], touched: false }]));
  const pool = (id: string) => pools.get(id)!;
  const capacity = (id: string) => rank(rules.pools[id].capacity);
  const clocks = Object.entries(rules.clocks ?? {}).map(([id, spec]) => ({ id, spec, origin: Infinity, ordinal: 1 }));
  const clockById = new Map(clocks.map(c => [c.id, c]));
  const delayed: { time: number; transition: Transition; event: CalculationEvent }[] = [];
  const others = world.candidate.actors.filter(m => m.id !== owner);
  let clockWork = 0;
  function clockVisit(count: number) {
    clockWork += count;
    if (clockWork > calculationBudgets.visits) throw new RangeError('姿态资源节拍超出计算预算。');
  }

  function allows(guard: Guard | undefined, offField: boolean) {
    if (!guard) return true;
    if (build.ascension < (guard.ascension ?? 0) || build.constellation < (guard.constellation ?? 0)
      || build.constellation > (guard.maxConstellation ?? Infinity) || guard.offField && !offField) return false;
    if (guard.active?.some(key => pool(key).value <= 0) || guard.inactive?.some(key => pool(key).value > 0)) return false;
    if (guard.full && pool(guard.full).value < capacity(guard.full)) return false;
    if (guard.minimum && pool(guard.minimum.pool).value < guard.minimum.value) return false;
    const team = guard.otherElements;
    return !team || others.filter(m => {
      const element = m.build?.character.identity.element ?? m.element;
      return element && team.elements.includes(element);
    }).length >= team.count;
  }
  function resolve(value: Amount, event?: CalculationEvent): number {
    if (typeof value === 'number' || 'base' in value) return rank(value);
    if ('pool' in value) return pool(value.pool).value * (value.factor ?? 1);
    if ('actionDuration' in value) return event ? records.get(event.id)?.durationOverrideMs ?? 0 : 0;
    const fact = event?.facts[value.observation]?.value;
    if (fact?.kind !== 'quantity') return value.fallbackPool ? pool(value.fallbackPool).value : 0;
    return value.magnitude ? Math.abs(fact.value) : fact.value;
  }
  function reset(key: string) {
    const current = pool(key);
    current.value = 0; current.end = Infinity; current.expiries = [];
  }
  function gain(key: string, n: number, time: number) {
    if (n <= 0) return;
    const rule = rules.pools[key], current = pool(key);
    current.touched = true;
    current.value = Math.min(capacity(key), current.value + n * rank(rule.gainFactor ?? 1));
    if (rule.onGainWindow) {
      const target = pool(rule.onGainWindow.pool);
      target.touched = true;
      target.value = 1; target.end = time + rank(rule.onGainWindow.durationMs);
    }
  }
  function apply(updates: Update[], time: number, event?: CalculationEvent) {
    for (const u of updates) {
      switch (u.op) {
        case 'set': {
          const current = pool(u.pool);
          current.touched = true;
          current.value = Math.max(0, Math.min(capacity(u.pool), resolve(u.amount, event)));
          current.end = u.durationMs !== undefined ? time + resolve(u.durationMs, event) : Infinity;
          break;
        }
        case 'gain': gain(u.pool, resolve(u.amount, event), time); break;
        case 'spend': {
          const current = pool(u.pool), cost = Math.min(current.value, Math.max(0, resolve(u.amount, event)));
          current.touched = true;
          current.value -= cost;
          if (u.convertTo) gain(u.convertTo, cost, time);
          break;
        }
        case 'clear': pool(u.pool).touched = true; reset(u.pool); break;
        case 'toggle': {
          const current = pool(u.pool);
          current.touched = true;
          current.value = Number(!current.value);
          break;
        }
        case 'layer': {
          const current = pool(u.pool);
          current.touched = true;
          current.expiries.push(time + rules.pools[u.pool].layerDurationMs!);
          if (current.expiries.length > capacity(u.pool)) current.expiries.shift();
          current.value = current.expiries.length;
          break;
        }
        case 'refresh': {
          const current = pool(u.pool);
          current.touched = true;
          current.end = time + rank(u.durationMs);
          break;
        }
        case 'startClock': {
          const clock = clockById.get(u.clock)!;
          clock.origin = time; clock.ordinal = 1;
          break;
        }
        case 'delayClock': clockById.get(u.clock)!.origin += resolve(u.amount, event); break;
        case 'observe':
          if (event && (!event.facts[u.fact] || event.facts[u.fact].provenance === 'preset')) {
            event.facts[u.fact] = { value: { kind: 'boolean', value: true }, provenance: 'derived', sourceRefs: [] };
          }
          break;
      }
    }
  }
  function expire(time: number) {
    for (const [key, current] of pools) {
      if (time >= current.end) {
        reset(key);
        for (const other of rules.pools[key].clearOnExpiry ?? []) reset(other);
      } else if (current.expiries.length && current.expiries[0] <= time) {
        current.expiries = current.expiries.filter(end => time < end);
        current.value = current.expiries.length;
      }
    }
  }
  function advance(until: number) {
    for (;;) {
      let time = delayed[0]?.time ?? Infinity;
      for (const c of clocks) {
        if (pool(c.spec.whileActive).value <= 0) c.origin = Infinity;
        time = Math.min(time, c.origin + Math.round(c.ordinal * c.spec.intervalMs));
      }
      if (time > until) break;
      // User-authored short clocks may span a long gap between two records. Bound internal
      // replay with the same visit budget as the calculation and state-machine evaluators.
      clockVisit(clocks.length + 1);
      expire(time);
      const offField = presence(owner, time, -Infinity)?.value === false;
      for (const c of clocks) {
        if (c.origin + Math.round(c.ordinal * c.spec.intervalMs) !== time) continue;
        c.ordinal++;
        if (pool(c.spec.whileActive).value <= 0) continue;
        clockVisit(c.spec.steps.length);
        for (const step of c.spec.steps) if (allows(step.when, offField)) {
          clockVisit(step.updates.length);
          apply(step.updates, time);
        }
      }
      while (delayed[0]?.time === time) {
        const pending = delayed.shift()!;
        if (allows(pending.transition.when, offField)) {
          clockVisit(pending.transition.updates.length);
          apply(pending.transition.updates, time, pending.event);
        }
      }
    }
    expire(until);
  }
  function isOutputDerived(out: Rules['outputs'][number]): boolean {
    if (out.onElapsedDepletion) return true;
    const refs: string[] = [];
    if (out.pool) refs.push(out.pool);
    if (out.when?.active) refs.push(...out.when.active);
    if (out.when?.inactive) refs.push(...out.when.inactive);
    if (out.when?.full) refs.push(out.when.full);
    if (out.when?.minimum) refs.push(out.when.minimum.pool);
    if (!refs.length) return true;
    return refs.some(key => pool(key).touched);
  }
  function publish(event: CalculationEvent, phase: Phase, elapsed: Set<string>, offField: boolean) {
    for (const out of rules.outputs) {
      if (out.onElapsedDepletion && (phase !== 'before' || !elapsed.has(out.onElapsedDepletion))) continue;
      if (out.selector && !matches(out.selector, event, owner)) continue;
      const active = allows(out.when, offField);
      if (!active && out.omitInactive) continue;
      const derived = isOutputDerived(out);
      if (!derived && !allowPresets) continue;
      let n = active ? out.pool ? pool(out.pool).value : 1 : 0;
      if (active && out.remainingSteps) {
        const window = pool(out.remainingSteps.window);
        const steps = Math.ceil((window.end - event.timeMs) / out.remainingSteps.stepMs);
        n *= Math.min(1, Math.max(0, steps / out.remainingSteps.steps));
      }
      const fact: CalculationFact = {
        value: out.type === 'boolean' ? { kind: 'boolean', value: n > 0 }
          : { kind: 'quantity', unit: out.type, value: n },
        provenance: derived ? 'derived' : 'preset',
        sourceRefs: [],
      };
      if (out.scope === 'owner') {
        const frames = event.derivedStates ??= { before: {}, after: {} };
        (frames[phase][owner] ??= {})[out.fact] = fact;
        let outFrame = stanceFrames.get(event.id);
        if (!outFrame) { outFrame = { before: {}, after: {} }; stanceFrames.set(event.id, outFrame); }
        (outFrame[phase][owner] ??= {})[out.fact] = fact;
      } else if (out.scope === 'other-members') {
        const frames = event.derivedStates ??= { before: {}, after: {} };
        let outFrame = stanceFrames.get(event.id);
        if (!outFrame && others.length) { outFrame = { before: {}, after: {} }; stanceFrames.set(event.id, outFrame); }
        for (const member of others) {
          (frames[phase][member.id] ??= {})[out.fact] = fact;
          (outFrame![phase][member.id] ??= {})[out.fact] = fact;
        }
      } else if (phase === 'before' && out.scope === 'event') {
        if (!event.facts[out.fact] || event.facts[out.fact].provenance === 'preset') event.facts[out.fact] = fact;
      } else if (phase === 'before' && out.scope === 'standard-target' && event.targetIds?.includes('target')) {
        const target = { kind: 'target' as const, id: 'target' };
        const observed = subjectFacts(event.subjectFacts, target)?.[out.fact];
        if (!observed || observed.provenance === 'preset') {
          event.subjectFacts = structuredClone(event.subjectFacts ?? []);
          putHitFact(event.subjectFacts, target, out.fact, fact.value, 'derived');
        }
      }
    }
  }
  for (const event of events) {
    const elapsed = new Set([...pools].filter(([, p]) => p.value > 0).map(([key]) => key));
    advance(event.timeMs);
    for (const key of elapsed) if (pool(key).value > 0) elapsed.delete(key);
    publish(event, 'before', elapsed, event.derivedStates?.before[owner]?.onField?.value?.value === false);
    const offField = event.derivedStates?.after[owner]?.onField?.value?.value === false;
    for (const transition of rules.transitions) {
      if (!matches(transition.selector, event, owner)) continue;
      if (transition.landed && (event.kind !== 'hit' || !event.targetIds?.length
        || event.facts.targetsHit && !(Number(event.facts.targetsHit.value?.value) > 0))) continue;
      if (transition.form) {
        const variant = records.get(event.id)?.actionVariant;
        const selected = Boolean(event.actionId && transition.form.actions?.includes(event.actionId)
          || variant && transition.form.variants?.includes(variant));
        if (selected === Boolean(transition.form.exclude)) continue;
      }
      if (transition.delayMs) {
        delayed.push({ time: event.timeMs + transition.delayMs, transition, event });
        delayed.sort((a, b) => a.time - b.time);
      } else if (allows(transition.when, offField)) apply(transition.updates, event.timeMs, event);
    }
    publish(event, 'after', elapsed, offField);
  }
}

export function stanceResourceStates(world: World, context: CombatContext): { frames: Map<string, Frames> } {
  const frames = new Map<string, Frames>();
  if (!world.timeline.length || !context.events.length) return { frames };
  const owners = world.candidate.actors.filter(m => m.build?.character.metadata.stanceRules);
  if (!owners.length) return { frames };
  const events = [...context.events].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);
  const records = new Map(world.timeline.map(record => [record.id, record]));
  const presence = createFieldPresenceReader(world);
  const allowPresets = Boolean(context.defaultResolution);
  for (const owner of owners) {
    replay(world, owner.id, owner.build!, owner.build!.character.metadata.stanceRules!, events, records, presence, allowPresets, frames);
  }
  return { frames };
}

export function applyStanceResources(world: World, context: CombatContext): void {
  stanceResourceStates(world, context);
}
