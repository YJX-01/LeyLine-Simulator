import { auditBuild, auditHit } from '../shared/audit-harness.mjs';

const USERS = [
  ['kaeya', 'dullblade'],
  ['noelle', 'wastergreatsword'],
  ['xiangling', 'beginnersprotector'],
  ['amber', 'huntersbow'],
  ['lisa', 'apprenticesnotes'],
];
const ELEMENTS = ['pyro', 'hydro', 'cryo', 'electro', 'anemo', 'geo', 'dendro', 'physical'];

const flag = value => ({ value: { kind: 'boolean', value }, provenance: 'explicit', sourceRefs: [] });

function createStatsReader(engine, members, holder) {
  const prepared = engine.prepareStructuredBuilds(members);
  if (!prepared.ok) {
    throw new Error(JSON.stringify(prepared.diagnostics));
  }
  const first = holder.character.talents[0];
  return (key, buffs = [], time = 100, recipient = 'actor', category = 'normal') => {
    const { setup, request } = auditHit(holder.character, first, first.hits[0]);
    Object.assign(setup.events[0], { kind: 'capture', timeMs: time, order: 100 });
    setup.buffs = buffs;
    const ctx = engine.createStructuredCombatContext(prepared.team, setup);
    const binding = {
      kind: 'attribute',
      key: { namespace: 'builtin', id: 'attribute.' + key },
      actor: { role: 'owner' },
      at: { kind: 'current', phase: 'same' },
    };
    const character = members.find(member => member.id === recipient).build.character;
    const talent = character.talents.find(skill => skill.hits.some(hit => hit.category === category));
    const hit = talent.hits.find(entry => entry.category === category);
    const frame = {
      ...request.frame,
      ownerId: recipient,
      recipientId: recipient,
      contributorId: null,
      hit: {
        skillId: talent.id,
        hitId: hit.id,
        category,
        element: hit.element,
        family: 'ordinary',
        origin: 'talent',
        reactionId: null,
      },
    };
    return engine.evaluateCombatBindings(prepared.team.program, ctx, { value: binding }, frame).outputs.value?.value?.value ?? null;
  };
}

export function auditSetConditions(entities, engine) {
  const rows = [];
  const equip = (id, weapon, set, count) => ({
    ...auditBuild(entities.characters.find(c => c.id === id), entities.weapons.find(w => w.id === weapon), [set]),
    theoreticalSetSlots: set.slots.slice(0, count).map(slot => ({ slot, setId: set.id })),
  });
  const prepare = builds => {
    const result = engine.prepareStructuredBuilds(builds.map((build, i) => ({ id: i === 0 ? 'actor' : 'support', build })));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result.team;
  };
  const value = (team, setup, request) => engine.evaluateStructuredHit(team, setup, request).totals.all.value?.value ?? null;
  const record = (entity, settings, actual, expected) => {
    const mismatch = expected === null
      ? actual !== null
      : !Number.isFinite(actual) || Math.abs(actual - expected) > 1e-7;
    rows.push({
      entity,
      ...settings,
      actual,
      expected,
      ...(mismatch ? { issue: '套装数值或生效条件不符' } : {}),
    });
  };

  for (const id of ['gladiatorsfinale', 'wandererstroupe']) {
    const set = entities.sets.find(s => s.id === id);
    for (const [actor, weapon] of USERS) {
      const before = equip(actor, weapon, set, 3);
      const after = equip(actor, weapon, set, 4);
      const three = prepare([before]);
      const four = prepare([after]);
      const talent = before.character.talents[0];
      for (const category of ['normal', 'charged', 'plunge']) {
        const hit = talent.hits.find(h => h.category === category);
        const { setup, request } = auditHit(before.character, talent, hit);
        const base = value(three, setup, request);
        const active = id === 'gladiatorsfinale'
          ? ['kaeya', 'noelle', 'xiangling'].includes(actor) && category === 'normal'
          : ['amber', 'lisa'].includes(actor) && category === 'charged';
        record(
          id,
          { actor, hit: hit.id, category, threePieces: base },
          value(four, setup, request),
          base === null ? null : base * (active ? 1.35 : 1),
        );
      }
    }
  }

  const ice = entities.sets.find(s => s.id === 'blizzardstrayer');
  const iceBuild = equip('kaeya', 'dullblade', ice, 4);
  const iceTeam = prepare([iceBuild]);
  const normal = iceBuild.character.talents[0];
  const strike = normal.hits[0];
  const iceCases = [
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [true, true, false],
    [false, false, true],
  ];
  for (const [cryo, frozen, afterImpact] of iceCases) {
    const { setup, request } = auditHit(iceBuild.character, normal, strike);
    setup.targets[0].facts = { 'aura.cryo': flag(cryo), 'aura.frozen': flag(frozen) };
    setup.targets.push({ ...setup.targets[0], id: 'elsewhere', facts: { 'aura.cryo': flag(!cryo), 'aura.frozen': flag(!frozen) } });
    if (afterImpact) {
      const hitTimeMs = setup.events[0].timeMs;
      setup.factIntervals = [{
        id: 'freeze',
        subject: { kind: 'target', id: 'enemy' },
        startMs: hitTimeMs + 1,
        endMs: hitTimeMs + 1000,
        facts: { 'aura.frozen': flag(true) },
      }];
    }
    const base = value(iceTeam, setup, request);
    const critRate = 0.05 + (cryo || frozen ? 0.2 : 0) + (frozen ? 0.2 : 0);
    record(
      ice.id,
      { cryo, frozen, afterImpact, noncritical: base },
      value(iceTeam, setup, { ...request, critMode: 'expected' }),
      base === null ? null : base * (1 + critRate * 0.5),
    );
  }

  const forest = entities.sets.find(s => s.id === 'deepwoodmemories');
  const dealer = equip('collei', 'huntersbow', forest, 4);
  const peer = equip('aether-dendro', 'dullblade', forest, 4);
  const forestTeam = prepare([dealer, peer]);
  const skill = dealer.character.talents[1];
  const damage = skill.hits[0];
  const neutral = auditHit(dealer.character, skill, damage);
  const base = value(forestTeam, neutral.setup, neutral.request);
  const forestCases = [
    [true, 1, false, true],
    [true, 7999, false, true],
    [true, 8000, false, false],
    [false, 1, false, false],
    [true, 8100, true, true],
    [true, 9000, true, false],
    [true, 1001, true, true],
  ];
  for (const [hasBuff, time, refresh, reduced] of forestCases) {
    const { setup, request } = auditHit(dealer.character, skill, damage);
    setup.events[0].timeMs = time;
    setup.buffs = [];
    if (hasBuff) {
      setup.buffs.push({
        id: 'dw-1',
        actorId: 'actor',
        buff: { namespace: 'builtin', id: 'deepwoodmemories.resistance' },
        startMs: 0,
        endMs: 8000,
      });
    }
    if (refresh) {
      setup.buffs.push({
        id: 'dw-2',
        actorId: 'support',
        buff: { namespace: 'builtin', id: 'deepwoodmemories.resistance' },
        startMs: 1000,
        endMs: 9000,
      });
    }
    record(
      forest.id,
      { hasBuff, time, refresh, baseline: base },
      value(forestTeam, setup, request),
      base === null ? null : base * (reduced ? 1.1 / 0.9 : 1),
    );
  }

  const ward = entities.sets.find(s => s.id === 'defenderswill');
  const partyCases = [
    [],
    ['cryo', 'cryo'],
    ['pyro', 'anemo', 'geo'],
    ['dendro', 'electro', 'hydro'],
    [null, 'pyro'],
  ];
  for (const pieces of [3, 4]) {
    for (const party of partyCases) {
      const actor = equip('kaeya', 'dullblade', ward, pieces);
      const members = [{ id: 'actor', build: actor }, ...party.map((element, i) => ({ id: 'peer' + i, ...(element ? { element } : {}) }))];
      const read = createStatsReader(engine, members, actor);
      const resonance = party.length === 3 && new Set(['cryo', ...party]).size === 4 ? 0.15 : 0;
      for (const element of ELEMENTS) {
        const exists = element === 'cryo' || party.includes(element);
        const expected = pieces < 4 || element === 'physical' ? resonance : exists ? resonance + 0.3 : resonance;
        record(ward.id, { pieces, party, element }, read('resistance.' + element), expected);
      }
    }
  }
  {
    const actor = equip('kaeya', 'dullblade', ward, 4);
    const other = equip('noelle', 'wastergreatsword', ward, 0);
    const read = createStatsReader(engine, [{ id: 'actor', build: actor }, { id: 'peer', build: other }], actor);
    for (const element of ELEMENTS) {
      record(ward.id, { recipient: 'peer', element }, read('resistance.' + element, [], 1, 'peer'), 0);
    }
  }

  const tenacity = entities.sets.find(s => s.id === 'tenacityofthemillelith');
  const tomBuff = (id, actorId, startMs) => ({
    id,
    actorId,
    buff: { namespace: 'builtin', id: 'tenacityofthemillelith.skill' },
    startMs,
    endMs: startMs + 3000,
  });
  for (const pieces of [3, 4]) {
    const actor = equip('kaeya', 'dullblade', tenacity, pieces);
    const support = equip('noelle', 'wastergreatsword', tenacity, 4);
    const read = createStatsReader(engine, [{ id: 'actor', build: actor }, { id: 'support', build: support }], actor);
    const first = tomBuff('tom-0', 'actor', 0);
    const refresh = tomBuff('tom-refresh', 'actor', 500);
    const ally = tomBuff('tom-ally', 'support', 1000);
    const cases = [
      [[first], 1, pieces === 4],
      [[first], 2999, pieces === 4],
      [[first], 3000, false],
      [[], 1, false],
      [[first, refresh], 3499, pieces === 4],
      [[first, refresh], 3500, false],
      [[first, ally], 1001, true],
      [[first, ally], 3999, true],
      [[first, ally], 4000, false],
    ];
    for (const [buffs, time, eligible] of cases) {
      for (const recipient of ['actor', 'support']) {
        for (const [key, rate] of [['attackPercent', 0.2], ['shieldStrength', 0.3]]) {
          const baseline = read(key, [], time, recipient);
          record(
            tenacity.id,
            { pieces, recipient, key, time, sources: buffs.map(b => b.id) },
            read(key, buffs, time, recipient),
            baseline + (eligible ? rate : 0),
          );
        }
      }
    }
  }

  const glow = entities.sets.find(s => s.id === 'vourukashasglow');
  for (const pieces of [3, 4]) {
    const actor = equip('kaeya', 'dullblade', glow, pieces);
    const other = equip('noelle', 'wastergreatsword', glow, 0);
    const read = createStatsReader(engine, [{ id: 'actor', build: actor }, { id: 'peer', build: other }], actor);
    const layers = Array.from({ length: 6 }, (_, i) => ({
      id: 'glow-' + i,
      actorId: 'actor',
      buff: { namespace: 'builtin', id: 'vourukashasglow.after-damage' },
      startMs: 1000 * i,
      endMs: 1000 * i + 5000,
    }));
    const cases = [
      [[], 1, 0],
      [[{ ...layers[0], actorId: 'peer' }], 1, 0],
      [layers, 1, 1],
      [layers, 4999, 5],
      [layers, 5001, 5],
      [layers, 6000, 4],
      [layers, 9999, 1],
      [layers, 10000, 0],
    ];
    for (const [buffs, time, stacks] of cases) {
      for (const recipient of ['actor', 'peer']) {
        for (const category of ['normal', 'charged', 'skill', 'burst']) {
          const expected = recipient === 'actor' && pieces === 4 && ['skill', 'burst'].includes(category)
            ? 0.1 * (1 + 0.8 * stacks)
            : 0;
          record(
            glow.id,
            { pieces, recipient, category, time, stacks, sources: buffs.map(b => b.id) },
            read('damageBonus', buffs, time, recipient, category),
            expected,
          );
        }
      }
    }
  }

  return {
    rows,
    summary: {
      setConditionScenarios: rows.length,
      setConditionFailures: rows.filter(row => row.issue).length,
    },
  };
}
