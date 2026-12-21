import { auditBuild, auditHit, bool, elements, novice } from './roster-audit-settings.mjs';

export function auditResonances(entities, engine) {
  const rows = [];
  const roles = { pyro: 'amber', hydro: 'barbara', cryo: 'kaeya', geo: 'ningguang', dendro: 'collei', anemo: 'sucrose' };
  for (const [element, id] of Object.entries(roles)) {
    const c = entities.characters.find(entry => entry.id === id);
    const w = entities.weapons.find(entry => entry.id === novice[c.identity.weaponType]);
    const build = auditBuild(c, w), talent = c.talents[0], hit = talent.hits[0];
    const other = elements.filter(type => type !== 'physical' && type !== element);
    for (const [pair, size] of [[true, 4], [false, 4], [true, 3]]) {
      const members = [{ id: 'actor', build }, { id: 'partner', element: pair ? element : other[2] },
        { id: 'third', element: other[0] }, { id: 'fourth', element: other[1] }].slice(0, size);
      const prepared = engine.prepareStructuredBuilds(members);
      if (!prepared.ok) throw new Error(id + ': ' + JSON.stringify(prepared.diagnostics));
      const active = pair && size === 4;
      function check(key, baseline, delta, options = {}, qualifies = active, entity = 'resonance.' + element) {
        const { setup, request } = auditHit(c, talent, hit);
        const { events = [], shielded = false, aura = false, frozen = false, time = 1 } = options;
        setup.events[0].timeMs = time;
        setup.events.unshift(...events);
        request.frame.factOverrides[0].facts.shielded = bool(shielded);
        request.frame.factOverrides.push({ subject: { kind: 'target', id: 'enemy' }, facts: { 'aura.cryo': bool(aura), 'aura.frozen': bool(frozen) } });
        const target = key.startsWith('target.');
        const reference = { namespace: 'builtin', id: target ? key : 'attribute.' + key };
        const binding = { kind: target ? 'enemy' : 'attribute', key: reference, at: { kind: 'current', phase: 'same' } };
        if (!target) binding.actor = { role: 'owner' };
        const result = engine.evaluateCombatBindings(prepared.team.program, engine.createStructuredCombatContext(prepared.team, setup), { amount: binding },
          { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: null });
        const value = result.outputs.amount?.value?.value ?? null, expected = baseline + (qualifies ? delta : 0);
        rows.push({ entity, attribute: key, members: members.map(actor => actor.build?.character.identity.element ?? actor.element),
          ...options, expected, value, ...(value === null || Math.abs(expected - value) > 1e-8 ? { issue: '共鸣数值或生效条件不符' } : {}) });
      }
      if (element === 'pyro') check('attackPercent', 0, .25);
      if (element === 'hydro') check('hpPercent', 0, .25);
      if (element === 'anemo') {
        check('movementSpeed', 0, .1);
        check('staminaCostReduction', 0, .15);
        check('skillCooldownReduction', 0, .05);
        for (const type of elements) check('resistance.' + type, 0, .15, {}, !pair && size === 4, 'resonance.protectiveCanopy');
      }
      if (element === 'cryo') for (const [aura, frozen] of [[false, false], [true, false], [false, true], [true, true]]) check('critRate', .05, aura || frozen ? .15 : 0, { aura, frozen });
      if (element === 'dendro') {
        const reaction = (reactionId, timeMs) => ({ id: reactionId, kind: 'reaction', actorId: 'partner', targetIds: ['enemy'], timeMs, order: 0, sourceEventIds: [], facts: {}, reactionId });
        check('elementalMastery', 0, 50);
        for (const [reactionId, bonus] of [['burning', 30], ['quicken', 30], ['bloom', 30], ['lunar-bloom', 30], ['aggravate', 20], ['spread', 20], ['hyperbloom', 20], ['burgeon', 20], ['vaporize', 0]]) {
          const events = [reaction(reactionId, 0)];
          for (const time of [1, 6000]) check('elementalMastery', 0, 50 + (time < 6000 ? bonus : 0), { events, time });
        }
        check('elementalMastery', 0, 100, { events: [reaction('bloom', 0), reaction('spread', 1)], time: 2 });
      }
      if (element === 'geo') {
        check('shieldStrength', 0, .15);
        for (const shielded of [false, true]) check('damageBonus', 0, shielded ? .15 : 0, { shielded });
        for (const field of [false, true]) for (const shielded of [false, true]) {
          const events = [{ id: 'shield-hit', kind: 'hit', actorId: 'partner', targetIds: ['enemy'], timeMs: 0, order: 0, sourceEventIds: [], facts: {},
            subjectFacts: [{ subject: { kind: 'actor', id: 'partner' }, values: { onField: bool(field), shielded: bool(shielded) } }] }];
          for (const time of [1, 15000]) check('target.resistance.geo', .1, field && shielded && time < 15000 ? -.2 : 0, { events, time });
        }
      }
    }
  }
  return { rows, summary: { publicResonanceScenarios: rows.length, publicResonanceMismatches: rows.filter(row => row.issue).length } };
}
