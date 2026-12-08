import { createTalentRankReader, hitBelongsToCharacter, putHitFact, subjectFacts, talentParameterAt, type CalculationFact, type Project } from '@leyline/schema';
import { resolveRecordedAction } from './action-resolution';

type World = Pick<Project, 'candidate' | 'timeline' | 'combatStates' | 'combatBaseline' | 'actionStates'>;
type Entry = Project['timeline'][number];
const derived = (value: CalculationFact['value']): CalculationFact => ({ value, provenance: 'derived', sourceRefs: [] });

/** Insert resource observations immediately after their cause, preserving authored ties. */
export function withTalentObservations<T extends World>(world: T): T {
  const members = world.candidate.actors;
  const rank = createTalentRankReader(members);
  const grants = new Map(members.flatMap(({ id, build }) => {
    if (!build) return [];
    const talents = build.character.talents.filter(t => t.observations);
    if (!talents.length) return [];
    const casts = new Map(talents.flatMap(t => t.observations?.onCast ? [[t.id, t.observations.onCast] as const] : []));
    const costs = new Map(talents.flatMap(t => {
      const rule = t.observations?.partyHpCost;
      return rule ? Object.entries(rule.parametersByHit).map(([hit, parameter]) =>
        [hit, { rule, ratio: talentParameterAt(t, parameter, rank(build, t.category)) }] as const) : [];
    }));
    return [[id, { casts, costs, build }] as const];
  }));
  if (!world.timeline.some(entry => {
    const grant = grants.get(entry.actor);
    return grant && (entry.kind === 'action' && grant.casts.has(entry.skillId ?? '') ||
      entry.damage && grant.costs.has(entry.damage.hit.hitId) && hitBelongsToCharacter(entry.damage.hit, grant.build.character));
  })) return world;
  const timeline = [...world.timeline].sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);
  const hp = new Map(members.map(member => [member.id, world.combatBaseline?.mode === 'standard' ? world.combatBaseline.hpRatio : null]));
  const changed = new Set<string>();
  const hpBounds = (world.combatStates ?? []).filter(row => row.values.hpRatio !== undefined).sort((a, b) => a.startMs - b.startMs);
  const recorded = new Set<string>(), unlinked = new Map<string, number>();
  const signature = (source: string, actor: string, key: string) => JSON.stringify([source, actor, key]);
  for (const entry of timeline) {
    for (const key of Object.keys(entry.facts ?? {})) if (entry.kind === 'state-change') {
      for (const source of entry.sourceEventIds ?? []) recorded.add(signature(source, entry.actor, key));
      if (!entry.sourceEventIds?.length) {
        const at = signature(String(entry.timeMs), entry.actor, key);
        unlinked.set(at, (unlinked.get(at) ?? 0) + 1);
      }
    }
  }
  const ids = new Set(timeline.map(row => row.id));
  const result: Entry[] = [];
  let serial = 0, bound = 0, nextOrder = 0, previousTime = -1, previousOrder = -1, groupOrder = 0;
  for (const entry of timeline) {
    if (entry.timeMs !== previousTime) { nextOrder = 0; previousOrder = -1; }
    if (entry.order !== previousOrder) groupOrder = nextOrder++;
    previousTime = entry.timeMs;
    previousOrder = entry.order;
    const row = { ...entry, order: groupOrder };
    result.push(row);
    while (bound < hpBounds.length && hpBounds[bound].startMs <= entry.timeMs) {
      const interval = hpBounds[bound++];
      hp.set(interval.actor, interval.values.hpRatio ?? null);
    }
    const observed = entry.damage?.facts ?? entry.captureFacts ?? entry.reactionEvent?.facts;
    for (const member of members) {
      const ratio = subjectFacts(observed, { kind: 'actor', id: member.id })?.hpRatio
        ?? (entry.actor === member.id ? entry.facts?.hpRatio : undefined);
      if (ratio && ratio.provenance !== 'preset') hp.set(member.id, ratio.value?.kind === 'quantity' ? ratio.value.value : null);
      else if (entry.damage && changed.has(member.id)) {
        if (row.damage === entry.damage) row.damage = { ...entry.damage, facts: structuredClone(entry.damage.facts ?? []) };
        const current = hp.get(member.id);
        putHitFact(row.damage!.facts!, { kind: 'actor', id: member.id }, 'hpRatio',
          current == null ? null : { kind: 'quantity', unit: 'scalar', value: current }, 'derived');
      }
    }
    function change(actor: string, delta: number | null) {
      const previous = hp.get(actor);
      changed.add(actor);
      hp.set(actor, delta === null || previous == null ? null : Math.min(1, Math.max(0, previous + delta)));
    }
    const delta = entry.facts?.hpRatioChange;
    if (entry.kind === 'state-change' && delta) change(entry.actor, delta.value?.kind === 'quantity' ? delta.value.value : null);
    function emit(actor: string, key: string, fact: CalculationFact) {
      if (recorded.has(signature(entry.id, actor, key))) return false;
      const at = signature(String(entry.timeMs), actor, key), available = unlinked.get(at) ?? 0;
      if (available) { unlinked.set(at, available - 1); return false; }
      let id: string;
      do { id = 'talent-observation-' + ++serial; } while (ids.has(id));
      ids.add(id);
      result.push({ id, actor, definition: members.find(member => member.id === actor)!.character,
        timeMs: entry.timeMs, order: nextOrder++, kind: 'state-change', sourceEventIds: [entry.id], facts: { [key]: fact } });
      return true;
    }
    const grant = grants.get(entry.actor);
    if (!grant) continue;
    const onCast = grant.casts.get(entry.skillId ?? '');
    if (entry.kind === 'action' && onCast) {
      const actions = world.actionStates?.find(state => state.actorId === entry.actor)?.actions.actions;
      if (!resolveRecordedAction(entry, grant.build, actions).locked && entry.facts?.skillCooldownRemaining?.value !== null) {
        emit(entry.actor, onCast, derived({ kind: 'boolean', value: true }));
      }
    }
    const hit = entry.damage?.hit;
    const cost = hit && grant.costs.get(hit.hitId);
    if (!hit || !cost || !hitBelongsToCharacter(hit, grant.build.character)) continue;
    let count = 0, uncertain = false;
    for (const member of members) {
      const current = hp.get(member.id);
      if (current != null && current <= cost.rule.aboveRatio + 1e-12) continue;
      if (current == null) uncertain = true;
      else count++;
      const loss = current == null || cost.ratio === undefined ? null : -Math.min(current, cost.ratio);
      if (emit(member.id, 'hpRatioChange', derived(loss === null ? null : { kind: 'quantity', unit: 'scalar', value: loss }))) change(member.id, loss);
    }
    const key = cost.rule.countFact;
    const explicitCount = subjectFacts(row.damage?.facts, { kind: 'event' })?.[key] ?? entry.facts?.[key];
    if (!explicitCount || explicitCount.provenance === 'preset') {
      const value = uncertain ? null : { kind: 'quantity' as const, unit: 'count' as const, value: count };
      row.damage = { ...entry.damage!, ...row.damage, facts: structuredClone(row.damage?.facts ?? []) };
      putHitFact(row.damage.facts!, { kind: 'event' }, key, value, 'derived');
    }
  }
  return { ...world, timeline: result };
}
