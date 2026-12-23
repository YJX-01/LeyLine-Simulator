import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditSingleHitModifiers } from '../../tools/lib/audit/calculation/single-hit-modifier-matrix.mjs';
import { auditBuild, auditHit, bool, novice, number, setAuditDefaults, setGateFacts } from '../../tools/lib/audit/roster/roster-audit-settings.mjs';
import { catalogInventory } from '../../tools/lib/catalog/catalog-data.mjs';
import { readContentSource } from '../../tools/lib/catalog/content-source.mjs';
import { loadContentSchema } from '../../tools/lib/catalog/load-content-schema.mjs';
import { createRuntimeCatalog } from '../../tools/lib/catalog/runtime-catalog.mjs';

const root = new URL('../../', import.meta.url);
const readJson = file => readContentSource(new URL(file, root));
const near = (a, b) => assert.ok(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-6, `${a} !== ${b}`);
const weaponControls = ['rust', 'thestringless', 'theblacksword', 'wolfsgravestone', 'tomeoftheeternalflow', 'staffofhoma'];
const matrixCharacters = [
  'yanfei', 'kaeya', 'xinyan', 'jean', 'sucrose', 'bennett', 'lyney', 'beidou', 'shikanoinheizou',
  'mualani', 'aether-hydro', 'lumine-hydro', 'noelle', 'yelan', 'chiori', 'dehya', 'collei', 'xiao', 'mavuika',
];
const inventory = catalogInventory();
const weaponIds = [...new Set([...Object.values(novice), 'blackcliffslasher', 'magicguide', ...weaponControls])];
const catalog = await createRuntimeCatalog({
  characters: [...new Set([...matrixCharacters, 'skirk', 'furina', 'nicole', 'venti'])],
  weapons: weaponIds, sets: inventory.sets, actions: [],
});
const engine = await loadContentSchema('/src/engine/src/index.ts');
const buildOf = async (id, weaponId, overrides = {}) => ({
  ...auditBuild(await catalog.get('characters', id), await catalog.get('weapons', weaponId)),
  level: 90, ascension: 6, talents: { normal: 10, skill: 10, burst: 10 }, ...overrides,
});
const prepareTeam = members => {
  const prepared = engine.prepareStructuredBuilds(members);
  assert.ok(prepared.ok, JSON.stringify(prepared.diagnostics));
  return prepared.team;
};

function readPanel(team, build, actorId, key, actorFacts = {}, ownerFacts = {}, timeMs = 1, cast, buffs = []) {
  const talent = build.character.talents[0];
  const { setup, request } = auditHit(build.character, talent, talent.hits[0], 90);
  setup.events[0].timeMs = timeMs;
  if (cast) {
    setup.events.unshift({ id: 'cast', kind: 'action', actorId: 'support', skillId: cast, category: 'burst', targetIds: [], timeMs: 0, order: 0, sourceEventIds: [], facts: {} });
  }
  if (buffs.length) setup.buffs = buffs;
  request.frame.factOverrides = [{ subject: { kind: 'actor', id: 'actor' }, facts: actorFacts }];
  if (cast || Object.keys(ownerFacts).length) request.frame.factOverrides.push({ subject: { kind: 'actor', id: 'support' }, facts: ownerFacts });
  const binding = { value: { kind: 'attribute', key: { namespace: 'builtin', id: `attribute.${key}` }, actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } } };
  const frame = { ...request.frame, ownerId: actorId, recipientId: actorId, contributorId: null, hit: null };
  const result = engine.evaluateCombatBindings(team.program, engine.createStructuredCombatContext(team, setup), binding, frame);
  assert.equal(result.outputs.value.state, 'known', JSON.stringify(result.diagnostics));
  return result.outputs.value.value.value;
}

test('single-hit modifier matrix covers categories, elements, scaling, stacks and HP boundary', async () => {
  const characters = await Promise.all(matrixCharacters.map(id => catalog.get('characters', id)));
  const weapons = await Promise.all(weaponIds.map(id => catalog.get('weapons', id)));
  const sets = await Promise.all(inventory.sets.map(id => catalog.get('sets', id)));
  const { rows, unsampled, failures } = auditSingleHitModifiers({ characters, weapons, sets }, engine);
  assert.deepEqual(failures.slice(0, 8), []);
  assert.equal(unsampled.filter(row => row.required).length, 0);
  const baseline = rows.filter(row => row.rule === 'ordinary-profiles' && row.conditions.profile === 'baseline');
  assert.equal(new Set(baseline.map(row => row.category)).size, 5);
  assert.equal(new Set(baseline.map(row => row.conditions.element)).size, 8);
  assert.deepEqual(new Set(baseline.map(row => row.conditions.scaling)), new Set(['attack', 'hp', 'defense', 'attack+defense', 'attack+hp']));
  for (const [hit, max] of [['lyney.skill.param1', 5], ['beidou.skill.param3', 2], ['shikanoinheizou.skill.param1', 4], ['mualani.skill.param1', 3]]) {
    assert.deepEqual(baseline.filter(r => r.hit === hit).map(r => r.conditions.count), Array.from({ length: max + 1 }, (_, i) => i), hit);
  }
  for (const id of ['aether-hydro', 'lumine-hydro']) {
    for (const idx of [1, 2, 3]) {
      assert.deepEqual(baseline.filter(r => r.hit === `${id}.skill.param${idx}`).map(r => r.conditions.health), [0.49, 0.5, 0.50001, 1], id);
    }
  }
});

test('Mualani bite applies target decay after additions and base travelers keep exact units', async () => {
  const character = await catalog.get('characters', 'mualani');
  const talent = character.talents.find(row => row.id === 'mualani.skill');
  const bite = talent.hits.find(row => row.id === 'mualani.skill.param1');
  const missile = talent.hits.find(row => row.id === 'mualani.skill.shark-missile');
  const singleTarget = [];
  for (const constellation of [0, 1]) {
    const team = prepareTeam([{ id: 'actor', build: await buildOf('mualani', 'apprenticesnotes', { constellation }) }]);
    const values = [];
    for (const targets of [1, 2, 3]) {
      const evalHit = hit => {
        const { setup, request } = auditHit(character, talent, hit, 90);
        setGateFacts(character, request.frame, { 'mualani.waveMomentum': 3, 'mualani.biteTargets': targets, 'mualani.firstSurgingBite': true });
        return engine.evaluateStructuredHit(team, setup, request);
      };
      const res = evalHit(bite);
      assert.equal(res.totals.all.state, 'known');
      values.push(res.totals.all.value.value);
      near(evalHit(missile).totals.all.value.value, targets >= 2 ? values.at(-1) : 0);
    }
    singleTarget.push(values[0]);
    near(values[1] / values[0], 0.86);
    near(values[2] / values[0], 0.72);
  }
  assert.ok(singleTarget[1] > singleTarget[0]);
  const source = readJson('tools/data/sources/anime-game-data/base-and-manekin.json');
  const talentParams = readJson('tools/data/sources/anime-game-data/talent-params.json');
  for (const id of ['aether', 'lumine']) {
    const doc = readJson(`src/game-data/data/characters/${id}.json`);
    for (const binding of source.travelerNormalUnits.bindings.filter(item => item.file.endsWith(`/${id}.json`))) {
      const param = doc.talents[0].parameters.find(entry => entry.id === binding.parameter);
      assert.equal(param.unit, 'ratio');
      assert.deepEqual(param.values, talentParams[id].combat1[binding.parameter]);
    }
  }
});

test('selected cross-mechanism checks verify cooldown, buffs, resonance, projections, reactions and snapshots', async () => {
  // 1. Unknown party element preserves cooldown and reports missing damage rank.
  const dullblade = await catalog.get('weapons', 'dullblade');
  const kaeyaBase = auditBuild(await catalog.get('characters', 'kaeya'), dullblade);
  const skirkBase = auditBuild(await catalog.get('characters', 'skirk'), dullblade);
  const skill = kaeyaBase.character.talents.find(t => t.category === 'skill');
  const probe = auditHit(kaeyaBase.character, skill, skill.hits[0]);
  const bind = (parameterId, unit) => ({ kind: 'talent-parameter', actor: { role: 'owner' }, skillId: skill.id, parameterId, type: { kind: 'quantity', unit } });
  const frame = { ...probe.request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: null };
  for (const [element, expected] of [[undefined, null], ['hydro', 2.0554], ['pyro', 1.912]]) {
    const team = prepareTeam([{ id: 'actor', build: kaeyaBase }, { id: 'teacher', build: skirkBase }, { id: 'third', element }]);
    const out = engine.evaluateCombatBindings(team.program, engine.createStructuredCombatContext(team, probe.setup), { rate: bind('param1', 'scalar'), cooldown: bind('param2', 'milliseconds') }, frame);
    assert.equal(out.outputs.cooldown.value.value, 6000);
    assert.equal(out.outputs.rate.value?.value ?? null, expected);
    if (expected === null) assert.ok(out.requiredInputs.some(entry => entry.key === 'kaeya.skill.teamTalentLevel'));
  }
  // 2. Bennett C0/C1 white attack, HP threshold, on-field flag and duration boundary.
  const kaeya = await buildOf('kaeya', 'dullblade');
  const bennett = await buildOf('bennett', 'dullblade');
  const bennettWhite = bennett.character.attributes.base.attack * bennett.character.progression.curves.attack[90]
    + bennett.character.progression.promotion[6].attack + bennett.weapon.baseAttack * bennett.weapon.attackCurve[1];
  const bennettBuffs = [{ id: 'bennett-field', actorId: 'support', buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 0, endMs: 12000, parentId: 'cast' }];
  for (const constellation of [0, 1]) {
    const team = prepareTeam([{ id: 'actor', build: kaeya }, { id: 'support', build: { ...bennett, constellation } }]);
    const alone = readPanel(team, kaeya, 'actor', 'attack');
    for (const [hp, onField, inField, timeMs] of [[0.7, true, true, 1], [0.7001, true, true, 1], [0.8, false, true, 1], [0.8, true, true, 12000]]) {
      const actorFacts = { hpRatio: number('scalar', hp), onField: bool(onField), 'bennett.inField': bool(inField) };
      const value = readPanel(team, kaeya, 'actor', 'attack', actorFacts, { hpRatio: number('scalar', 0.01) }, timeMs, 'bennett.burst', bennettBuffs);
      near(value - alone, timeMs < 12000 && onField && inField && (constellation || hp > 0.7) ? bennettWhite * (constellation ? 1.208 : 1.008) : 0);
    }
  }
  // 3. Furina rank-10 Fanfare grants both bonuses until expiry.
  const furinaTeam = prepareTeam([{ id: 'actor', build: kaeya }, { id: 'support', build: await buildOf('furina', 'dullblade') }]);
  const furinaBuffs = [{ id: 'furina-q', actorId: 'support', buff: { namespace: 'builtin', id: 'furina.fanfare' }, startMs: 0, endMs: 18000, parentId: 'cast' }];
  for (const [key, expected] of [['damageBonus', 0.25], ['incomingHealingBonus', 0.1]]) {
    near(readPanel(furinaTeam, kaeya, 'actor', key, {}, { 'furina.fanfarePoints': number('scalar', 100) }, 17999, 'furina.burst', furinaBuffs), expected);
    near(readPanel(furinaTeam, kaeya, 'actor', key, {}, { 'furina.fanfarePoints': number('scalar', 100) }, 18000, 'furina.burst', furinaBuffs), 0);
  }
  // 4. Adventurer 2pc HP threshold and pyro resonance deduplication.
  const adv = await catalog.get('sets', 'adventurer');
  const advSlots = n => adv.slots.slice(0, n).map(slot => ({ slot, setId: adv.id }));
  const hpByCount = [0, 1, 2].map(n => readPanel(prepareTeam([{ id: 'actor', build: { ...kaeya, sets: [adv], theoreticalSetSlots: advSlots(n) } }]), kaeya, 'actor', 'hp'));
  near(hpByCount[1], hpByCount[0]);
  near(hpByCount[2] - hpByCount[1], 1000);
  const atkFor = elements => readPanel(prepareTeam([{ id: 'actor', build: kaeya }, ...elements.map((element, idx) => ({ id: `m-${idx}`, element }))]), kaeya, 'actor', 'attackPercent');
  near(atkFor(['pyro', 'pyro', 'pyro']) - atkFor(['pyro', 'hydro', 'electro']), 0.25);
  // 5. Nicole C0/C1 projections use dealer attack and resistance.
  const nicole = await buildOf('nicole', 'apprenticesnotes');
  const nicoleBurst = nicole.character.talents[2];
  const kaeyaAtk = kaeyaBase.character.attributes.base.attack + kaeyaBase.weapon.baseAttack;
  for (const constellation of [0, 1]) {
    const team = prepareTeam([{ id: 'actor', build: { ...nicole, constellation } }, { id: 'dealer', build: kaeyaBase }]);
    for (const hit of nicoleBurst.hits.filter(item => item.coordinated)) {
      const { setup, request } = auditHit(nicole.character, nicoleBurst, hit);
      setup.targets[0].inputs['resistance.cryo'] = number('scalar', 0.35);
      request.frame.factOverrides[0].facts.onField = bool(false);
      request.frame.factOverrides.push({ subject: { kind: 'actor', id: 'dealer' }, facts: { onField: bool(true), 'nicole.blessedDirection': bool(false) } });
      request.frame.facts[hit.coordinated.readyFact] = bool(true);
      request.critMode = 'critical';
      const out = engine.evaluateStructuredHit(team, setup, request);
      assert.equal(out.outputs[0].actorId, 'dealer');
      near(out.totals.all.value.value, kaeyaAtk * (hit.id === 'nicole.c1.unity' ? (constellation === 1 ? 6 : 0) : 1.8) * 0.5 * 0.65 * 1.5);
    }
  }
  // 6. All nine transformative reactions honor owner EM, element and scene filter.
  const { assembleCalculationLibrary: assemble } = await loadContentSchema('/src/game-data/src/calculation-library.ts');
  const { createEmptyProject, addActorFromBuild, addTransformativeReaction, defaultEnemy } = await loadContentSchema('/src/web/src/domain/workbench/project-mutations.ts');
  const local = name => readContentSource(new URL(`../../src/game-data/data/calculation/${name}.json`, import.meta.url));
  const project = createEmptyProject();
  project.enemy = defaultEnemy();
  project.enemy.resistances.hydro = 0.4;
  project.enemy.resistances.dendro = 0.2;
  const sucrose = auditBuild(await catalog.get('characters', 'sucrose'), await catalog.get('weapons', 'magicguide'));
  const owner = addActorFromBuild(project, sucrose);
  const scenes = local('battle-scenes');
  project.sceneEffects = [
    { definition: scenes.find(s => s.name.includes('扩散与星扩散')), startMs: 0, endMs: 100 },
    { definition: scenes.find(s => s.name.includes('绽放与月绽放')), startMs: 100, endMs: 200 },
  ];
  const rules = assemble(local('common'), local('reactions'), []);
  const em = sucrose.weapon.baseStat * sucrose.weapon.statCurve[1];
  const checks = [];
  for (const [family, element, coeff] of [
    ['burning', 'pyro', 0.25], ['superconduct', 'cryo', 1.5], ['swirl', 'hydro', 0.6],
    ['electro-charged', 'electro', 2], ['shatter', 'physical', 3], ['overloaded', 'pyro', 2.75],
    ['bloom', 'dendro', 2], ['burgeon', 'dendro', 3], ['hyperbloom', 'dendro', 3],
  ]) {
    for (const timeMs of [99, 100, 200]) {
      const id = addTransformativeReaction(project, owner, family, element, timeMs, rules);
      const bonus = timeMs === 99 && family === 'swirl' ? 2 : timeMs === 100 && ['bloom', 'burgeon', 'hyperbloom'].includes(family) ? 1.5 : 0;
      checks.push([id, 17.165606 * coeff * (1 + (16 * em) / (2000 + em) + bonus) * (1 - project.enemy.resistances[element])]);
    }
  }
  const rxResult = engine.evaluateTimeline(project);
  for (const [id, expected] of checks) near(rxResult.points.find(row => row.id === id).value, expected);
  // 7. Venti C6 checks Stormeye target at impact while snapshotting panel.
  const venti = await buildOf('venti', 'huntersbow', { constellation: 6 });
  const ventiTeam = prepareTeam([{ id: 'actor', build: venti }]);
  const ventiBurst = venti.character.talents.find(t => t.category === 'burst');
  const ventiHit = ventiBurst.hits.find(entry => entry.id === 'venti.burst.param1');
  for (const atImpact of [false, true]) {
    const { setup, request } = auditHit(venti.character, ventiBurst, ventiHit, 90);
    setAuditDefaults(venti.character, request.frame);
    setGateFacts(venti.character, request.frame, { 'venti.hexereiAwakened': true, 'venti.stormeyeShredWindow': atImpact });
    const capture = setup.events.find(event => event.kind === 'capture');
    capture.subjectFacts = request.frame.factOverrides.map(row => ({ subject: row.subject, values: { ...row.facts } }));
    capture.subjectFacts.find(row => row.subject.kind === 'target').values['venti.stormeyeShredWindow'] = bool(!atImpact);
    const dmg = critMode => engine.evaluateStructuredHit(ventiTeam, setup, { ...request, critMode }).totals.all.value?.value;
    const base = dmg('noncritical');
    near(dmg('critical') / base, 1 + (atImpact ? 1.5 : 0.5));
    near(dmg('expected') / base, 1 + 0.05 * (atImpact ? 1.5 : 0.5));
  }
});
