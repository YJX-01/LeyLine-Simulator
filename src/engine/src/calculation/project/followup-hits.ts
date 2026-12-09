import { characterHitRef, definitionKey, findBuildHit, hitBelongsToCharacter, putHitFact, subjectFacts,
  type Build, type CharacterMetadata, type Diagnostic, type Project } from '@leyline/schema';
import { ClockBand, createJumpingClock } from '../../timeline/jumping-clock';

type Rule = NonNullable<CharacterMetadata['followupRules']>[number];
type Entry = Project['timeline'][number];
type Damage = NonNullable<Entry['damage']>;
type Handler = (entry: Entry) => void;
type Schedule = (timeMs: number, band: ClockBand, run: () => void) => void;
const maxTimeMs = 3600000;

/** Index authored and derived hits together so a manual impact or a second expansion cannot double-count a proc. */
function createFollowupTimeline(project: Project, diagnostics: Diagnostic[], enqueue: (row: Entry) => void) {
  const timeline = [...project.timeline];
  const ids = new Set(timeline.map(row => row.id));
  const order = new Map<number, number>();
  const sequence = new Map<string, number>();
  const hits = new Map<string, Entry[]>();
  const markers = new Map<string, Entry>();
  const hitKey = (owner: string, time: number, hit: Damage['hit']) => JSON.stringify([owner, time, definitionKey(hit.definition), hit.hitId]);
  const markerKey = (owner: string, time: number, sourceId: string, fact: string) => JSON.stringify([owner, time, sourceId, fact]);
  function index(row: Entry) {
    order.set(row.timeMs, Math.max(order.get(row.timeMs) ?? -1, row.order));
    if (row.damage) {
      const key = hitKey(row.actor, row.timeMs, row.damage.hit);
      const list = hits.get(key) ?? [];
      list.push(row);
      hits.set(key, list);
    } else if (row.kind === 'state-change') {
      for (const source of row.sourceEventIds ?? []) for (const key of Object.keys(row.facts ?? {})) {
        markers.set(markerKey(row.actor, row.timeMs, source, key), row);
      }
    }
  }
  timeline.forEach(index);
  function append(rule: Rule, entry: Omit<Entry, 'id' | 'order'>, sourceId?: string) {
    if (entry.timeMs > maxTimeMs) return;
    if (timeline.length >= 10000) {
      if (!diagnostics.some(d => d.code === 'budget')) diagnostics.push({ code: 'budget', path: 'timeline', message: '追加命中超出时间轴事件上限。' });
      return;
    }
    const base = (rule.id + '-' + (sourceId ?? '')).slice(0, 149);
    let n = sourceId ? 0 : (sequence.get(rule.id) ?? 0) + 1;
    let id = sourceId ? base : base + n;
    while (ids.has(id)) id = base + (sourceId ? '-' : '') + ++n;
    if (!sourceId) sequence.set(rule.id, n);
    ids.add(id);
    const row = { ...entry, order: (order.get(entry.timeMs) ?? -1) + 1, id };
    timeline.push(row);
    index(row);
    enqueue(row);
    return row;
  }
  return {
    timeline,
    marker(rule: Extract<Rule, { kind: 'reaction-charge' }>, source: Entry, timeMs: number, observed?: Entry) {
      const prior = markers.get(markerKey(source.actor, timeMs, source.id, rule.releaseFact));
      return prior ?? append(rule, {
        actor: source.actor, timeMs, kind: 'state-change', definition: source.definition,
        sourceEventIds: observed && observed.id !== source.id ? [source.id, observed.id] : [source.id],
        facts: { [rule.releaseFact]: { value: { kind: 'boolean', value: true }, provenance: 'derived', sourceRefs: [] } },
      });
    },
    hit(rule: Rule, owner: string, timeMs: number, sourceId: string, definition: string | undefined, damage: Damage) {
      const prior = hits.get(hitKey(owner, timeMs, damage.hit));
      if (prior?.some(row => !row.sourceEventIds?.length || row.sourceEventIds.includes(sourceId))) return;
      append(rule, { actor: owner, kind: 'damage', timeMs, ...(definition !== undefined ? { definition } : {}), sourceEventIds: [sourceId], damage },
        rule.kind === 'hit-followup' ? sourceId : undefined);
    },
  };
}
type Timeline = ReturnType<typeof createFollowupTimeline>;

/** Each contact refreshes one ticking gain window. Channels keep separate totals and share one release threshold. */
function chargeHandler(rule: Extract<Rule, { kind: 'reaction-charge' }>, owner: string, build: Build, project: Project,
  ledger: Timeline, schedule: Schedule, diagnostics: Diagnostic[], builds: Map<string, Build | undefined>): Handler {
  const charge = rule.channels.map(() => 0);
  const counts = rule.channels.map(channel => project.candidate.actors.filter(member =>
    (member.build?.character.identity.element ?? member.element) === channel.teamElement).length);
  const castChannel = counts.indexOf(Math.max(...counts));
  const gain = rule.gainOverride && build.constellation >= rule.gainOverride.constellation ? rule.gainOverride.gain : rule.gain;
  const damageDefinition = project.definitions.find(d => d.id === owner + '-real-damage')
    ?? project.definitions.find(d => d.nodes.some(n => n.op === 'game-damage'));
  let cast: Entry | undefined, contact: Entry | undefined, selected = 0, expires = 0, activeUntil = 0, castReady = 0;
  let nextTick: number | undefined;
  function release(time: number, channelIndex: number) {
    if (!cast) return;
    const channel = rule.channels[channelIndex];
    const marker = ledger.marker(rule, cast, time, contact);
    if (!marker) return;
    for (const frame of channel.impactFrames) {
      const damage: Damage = { hit: characterHitRef(build.character, channel.hit),
        crit: project.combatBaseline?.mode === 'standard' ? 'expected' : null, reaction: 'none', facts: [] };
      putHitFact(damage.facts!, { kind: 'event' }, channel.readyFact, { kind: 'boolean', value: true }, 'derived');
      ledger.hit(rule, owner, time + Math.round(frame * 1000 / rule.fps), marker.id, damageDefinition?.id, damage);
    }
  }
  function tick(time: number) {
    if (nextTick !== time) return;
    nextTick = undefined;
    if (!cast || time >= activeUntil || time >= expires) return;
    charge[selected] += gain;
    if (charge.reduce((sum, points) => sum + points, 0) >= rule.threshold - 1e-9) {
      const maximum = Math.max(...charge);
      const winners = charge.flatMap((points, i) => Math.abs(points - maximum) < 1e-9 ? [i] : []);
      if (winners.length === 1) release(time, winners[0]);
      else diagnostics.push({ code: 'unknown', path: 'timeline.' + cast.id, message: time + 'ms 的蓄能通道并列，需记录实际追加命中。' });
      charge.fill(0);
    }
    queueTick(time + rule.tickMs);
  }
  function queueTick(time: number) {
    if (nextTick !== undefined || time > maxTimeMs) return;
    nextTick = time;
    schedule(time, ClockBand.TICK, () => tick(time));
  }
  return row => {
    if (row.kind === 'action' && row.actor === owner && row.skillId === rule.sourceSkill
      && (!rule.castAvailabilityFact || row.facts?.[rule.castAvailabilityFact]?.value !== null)) {
      const start = row.timeMs + rule.startDelayMs;
      schedule(start, ClockBand.TICK, () => {
        if (start >= expires) { charge.fill(0); activeUntil = 0; contact = undefined; nextTick = undefined; }
        cast = row;
        expires = start + rule.durationMs;
        if (rule.releaseOnCast && build.constellation >= rule.releaseOnCast.constellation && start >= castReady) {
          const maximum = Math.max(...charge);
          release(start, maximum ? charge.indexOf(maximum) : castChannel);
          castReady = start + rule.releaseOnCast.cooldownMs;
        }
      });
    }
    if (!cast || row.timeMs >= expires) return;
    const contactCount = rule.contactFact && subjectFacts(row.damage?.facts, { kind: 'event' })?.[rule.contactFact];
    if (contactCount && !Number(contactCount.value?.value)) return;
    const reaction = row.observedReaction ?? row.reactionEvent?.family;
    const hit = row.damage && findBuildHit(builds.get(row.actor), row.damage.hit)?.hit;
    const channel = rule.channels.findIndex(c => c.family === reaction || hit && Object.hasOwn(hit.damage, c.family));
    if (channel < 0) return;
    if (row.timeMs >= activeUntil) nextTick = undefined;
    activeUntil = row.timeMs + rule.activityMs;
    selected = channel;
    contact = row;
    queueTick(row.timeMs);
  };
}

/** Reaction modes are considered in declaration order. A confirmed per-hit mode takes precedence. */
function hitHandler(rule: Extract<Rule, { kind: 'hit-followup' }>, owner: string, build: Build, project: Project, ledger: Timeline): Handler {
  const deadlines = rule.reactionModes.map(() => 0);
  const actor = { kind: 'actor' as const, id: owner };
  const triggers = new Map(rule.triggers.map(trigger => [trigger.hit, trigger]));
  let windowEnd = 0;
  return row => {
    const reaction = row.observedReaction ?? row.reactionEvent?.family;
    if (reaction) rule.reactionModes.forEach((mode, index) => {
      if (mode.reaction === reaction && (!mode.standardOnly || project.combatBaseline?.mode === 'standard')) deadlines[index] = row.timeMs + mode.durationMs;
    });
    if (row.actor !== owner || !row.damage || !hitBelongsToCharacter(row.damage.hit, build.character)) return;
    if (rule.contactFact && subjectFacts(row.damage.facts, { kind: 'event' })?.[rule.contactFact]?.value?.value === 0) return;
    const hit = row.damage.hit.hitId;
    if (rule.window?.openHits.includes(hit)) windowEnd = row.timeMs + rule.window.durationMs;
    const trigger = triggers.get(hit);
    if (!trigger || trigger.requiresWindow && row.timeMs >= windowEnd || build.constellation < (trigger.constellation ?? 0)) return;
    const explicit = subjectFacts(row.damage.facts, actor)?.[rule.modeFact];
    if (explicit?.value === null) return;
    const mode = explicit && explicit.provenance !== 'preset' ? explicit.value?.value
      : rule.reactionModes.find((_, i) => row.timeMs < deadlines[i])?.mode ?? trigger.fallbackMode;
    if (typeof mode !== 'string' || !Object.hasOwn(trigger.outputs, mode)) return;
    const damage: Damage = { hit: characterHitRef(build.character, trigger.outputs[mode]), crit: row.damage.crit, reaction: 'none', facts: [] };
    putHitFact(damage.facts!, actor, rule.modeFact, { kind: 'enum', value: mode }, 'derived');
    if (trigger.readyFact) putHitFact(damage.facts!, { kind: 'event' }, trigger.readyFact, { kind: 'boolean', value: true }, 'derived');
    ledger.hit(rule, owner, row.timeMs, row.id, row.definition, damage);
  };
}

export function resolveFollowupHits(project: Project, diagnostics: Diagnostic[]): Project {
  if (!project.candidate.actors.some(member => member.build?.character.metadata.followupRules?.length)) return project;
  const clock = createJumpingClock();
  const handlers: Handler[] = [];
  const builds = new Map(project.candidate.actors.map(member => [member.id, member.build]));
  const schedule: Schedule = (time, band, run) => {
    if (time <= maxTimeMs && !clock.schedule(time, band, run) && !diagnostics.some(d => d.code === 'budget')) {
      diagnostics.push({ code: 'budget', path: 'timeline', message: '追加命中调度超出事件预算。' });
    }
  };
  const enqueue = (row: Entry) => schedule(row.timeMs, ClockBand.LAND, () => handlers.forEach(handle => handle(row)));
  const ledger = createFollowupTimeline(project, diagnostics, enqueue);
  for (const { id, build } of project.candidate.actors) {
    if (!build) continue;
    for (const rule of build.character.metadata.followupRules ?? []) {
      handlers.push(rule.kind === 'reaction-charge'
        ? chargeHandler(rule, id, build, project, ledger, schedule, diagnostics, builds)
        : hitHandler(rule, id, build, project, ledger));
    }
  }
  [...project.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order).forEach(enqueue);
  clock.drain();
  return ledger.timeline.length === project.timeline.length ? project : { ...project, timeline: ledger.timeline };
}
