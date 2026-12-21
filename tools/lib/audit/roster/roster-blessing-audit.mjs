import { auditBuild, auditHit, bool, novice } from './roster-audit-settings.mjs';
import { blessings } from './roster-reference-damage.mjs';

export function auditReactionBlessings(entities, engine) {
  const rows = [], caps = [];
  const receiving = entities.characters.find(c => c.id === 'kaeya'), sword = entities.weapons.find(w => w.id === 'dullblade');
  const recipient = auditBuild(receiving, sword);
  for (const [id, source] of blessings) {
    const c = entities.characters.find(entry => entry.id === id);
    const weaponId = source.stat === 'elementalMastery' ? 'sacrificialfragments' : novice[c.identity.weaponType];
    const weapon = entities.weapons.find(entry => entry.id === weaponId), owner = auditBuild(c, weapon);
    const prepared = engine.prepareStructuredBuilds([{ id: 'actor', build: recipient }, { id: 'source', build: owner }]);
    if (!prepared.ok) throw new Error(id + ': ' + JSON.stringify(prepared.diagnostics));
    const t = receiving.talents[0], h = t.hits[0], { setup, request } = auditHit(receiving, t, h);
    const sourceFacts = Object.fromEntries(Object.entries(c.metadata.facts ?? {})
      .filter(([, field]) => field.scope === 'owner' && field.type.kind === 'boolean')
      .map(([key]) => [key, bool(false)]));
    if (Object.keys(sourceFacts).length) request.frame.factOverrides.push({ subject: { kind: 'actor', id: 'source' }, facts: sourceFacts });
    const context = engine.createStructuredCombatContext(prepared.team, setup);
    const basis = source.stat === 'attack' ? c.attributes.base.attack + weapon.baseAttack
      : source.stat === 'elementalMastery' ? (c.attributes.base.elementalMastery ?? 0) + weapon.baseStat * weapon.statCurve[1] : c.attributes.base[source.stat];
    const authored = c.metadata.passives.find(p => p.id === id + '.passive3')?.buffs?.[0];
    for (const family of ['ordinary', 'lunar-charged', 'lunar-bloom', 'lunar-crystallize', 'stellar-conduct', 'stellar-swirl']) {
      const channel = 'attribute.reaction.' + (family.startsWith('stellar-') ? family : 'lunar') + '.baseBonus';
      const key = authored?.modifiers.find(modifier => modifier.target === channel)?.target ?? authored?.modifiers[0]?.target ?? channel;
      const result = engine.evaluateCombatBindings(prepared.team.program, context, {
        amount: { kind: 'attribute', key: { namespace: 'builtin', id: key }, actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } }
      }, { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null,
        hit: { skillId: t.id, hitId: h.id, category: h.category, element: h.element, family, reactionId: null, origin: 'talent' } });
      const value = result.outputs.amount?.value?.value ?? null;
      const expected = source.families.includes(family) ? Math.min(source.cap, basis * source.rate) : 0;
      rows.push({ entity: id, field: '/passives/' + c.metadata.passives.findIndex(p => p.id === id + '.passive3') + '/buffs',
        recipient: 'kaeya', weapon: weaponId, family, target: key, stat: source.stat, basis, expected, value,
        ...(value === null || Math.abs(value - expected) > 1e-9 ? { issue: '祝赐的反应族、属性归属或倍率不符' } : {}) });
    }
    const expression = authored?.modifiers[0]?.value;
    const maximumBasis = source.cap / source.rate;
    for (const magnitude of [maximumBasis / 2, maximumBasis, maximumBasis * 1.5]) {
      const expected = Math.min(source.cap, magnitude * source.rate);
      const result = expression && engine.evaluateFormula(prepared.team.program, { namespace: 'builtin', id: expression.call },
        { basis: { kind: 'quantity', unit: source.stat, value: magnitude } }, { outputs: ['value'] });
      const value = result?.outputs.value?.value?.value ?? null;
      caps.push({ entity: id, stat: source.stat, basis: magnitude, expected, value,
        ...(value === null || Math.abs(value - expected) > 1e-9 ? { issue: '祝赐属性换算或封顶不符' } : {}) });
    }
  }
  return { rows, caps, summary: { blessingScenarios: rows.length, blessingCapScenarios: caps.length,
    blessingMismatches: [...rows, ...caps].filter(row => row.issue).length } };
}
