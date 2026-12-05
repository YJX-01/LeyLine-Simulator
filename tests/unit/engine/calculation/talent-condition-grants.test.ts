import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '@leyline/schema';
import { compileCalculation, collectCalculationRoots, createStructuredCombatContext, evaluateCombatBindings, evaluateDamageQuery, evaluateStructuredHit, prepareStructuredBuilds } from '@leyline/engine';
import { readCalculationData } from '../../../../tools/lib/catalog-data.mjs';
import { assembleCalculationLibrary } from '../../../../tools/lib/calculation-library.mjs';
import { createContentLinker } from '../../../../src/game-data/src/link-content.mjs';
import { reactionOccurrence } from '../../../../src/engine/src/calculation/project/project-reaction';

const weaponKeys = {
  WEAPON_BOW: 'huntersbow', WEAPON_CATALYST: 'apprenticesnotes', WEAPON_CLAYMORE: 'wastergreatsword',
  WEAPON_POLE: 'beginnersprotector', WEAPON_SWORD_ONE_HAND: 'dullblade',
} as const;
const ids = ['aloy', 'amber', 'beidou', 'candace', 'charlotte', 'columbina', 'faruzan', 'furina', 'gorou', 'illuga',
  'kukishinobu', 'lauma', 'mavuika', 'mitya', 'mona', 'alhaitham', 'tighnari', 'collei', 'nahida', 'navia', 'nefer', 'sangonomiyakokomi', 'sethos', 'shenhe', 'skirk',
  'valeriy', 'vodyanitsa', 'yumemizukimizuki', 'varka', 'kaveh', 'ororon', 'xilonen', 'chasca', 'varesa', 'wriothesley', 'clorinde', 'emilie', 'xiangling'] as const;
type CharacterId = typeof ids[number];
type WeaponId = typeof weaponKeys[keyof typeof weaponKeys] | 'magicguide' | 'kitaincrossspear';
const weaponTypes: Record<string, WeaponId> = weaponKeys;
type Overrides = Record<string, boolean | number | string>;
const q = (unit: schema.QuantityUnit, value: number): schema.Value => ({ kind: 'quantity', unit, value });
const b = (value: boolean): schema.Value => ({ kind: 'boolean', value });
const fact = (value: schema.Value): schema.CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const read = (file: string) => readCalculationData('src/game-data/data/' + file + '.json');
const main = read('tables/artifact-main');
const reactions = read('calculation/reactions');
const growth = readCalculationData('tools/data/sources/anime-game-data/characters.json');
const growthCurves = readCalculationData('tools/data/sources/anime-game-data/character-curves.json');
const innateBaseStats = readCalculationData('tools/data/sources/catalog/innate-base-stats.json');
const multipliers = readCalculationData('tools/data/sources/anime-game-data/talent-params.json');

describe('source-defined hit conditions and grants', () => {
  const characters = new Map<CharacterId, schema.StructuredCharacterDefinition>();
  const weapons = new Map<WeaponId, schema.StructuredWeaponDefinition>();

  beforeAll(() => {
    const rawCharacters = ids.map(id => read('characters/' + id));
    const rawWeapons = [...Object.values(weaponTypes), 'magicguide', 'kitaincrossspear'].map(id => read('weapons/' + id));
    const library = assembleCalculationLibrary(read('calculation/common'), read('calculation/reactions'), [...rawCharacters, ...rawWeapons]);
    const compiled = compileCalculation(library);
    expect(compiled.ok, JSON.stringify(compiled.diagnostics)).toBe(true);
    if (!compiled.ok) throw new Error('Invalid character calculation library');
    const linker = createContentLinker({ schemas: schema, collectCalculationRoots: (_, request) => collectCalculationRoots(compiled.program, request), library });
    for (const character of rawCharacters) characters.set(character.id, linker.character(character));
    for (const weapon of rawWeapons) weapons.set(weapon.id, linker.weapon(weapon));
  });

  type Options = { rank?: number; ascension?: number; critMode?: schema.StructuredHitRequest['critMode'];
    radiance?: 'stellar-conduct';
    party?: ({ id: string; element: schema.StructuredCharacterDefinition['identity']['element'] } | { id: string; characterId: CharacterId; rank?: number; facts?: Record<string, schema.CalculationFact> })[];
    changes?: Overrides; targetChanges?: Overrides; teamChanges?: Overrides; weaponId?: WeaponId;
    reaction?: readonly [schema.TransformativeFamily, schema.StructuredCharacterDefinition['identity']['element']] };

  function probe(id: CharacterId, output: string, options: Options = {}) {
    const character = characters.get(id)!;
    const talent = character.talents.find(t => t.hits.some(h => h.id === `${id}.${output}`))!;
    const hit = talent.hits.find(h => h.id === `${id}.${output}`)!;
    const ascension = options.ascension ?? 0, level = [1, 20, 40, 50, 60, 70, 80][ascension];
    const weapon = weapons.get(options.weaponId ?? weaponTypes[character.identity.weaponType])!;
    const build: schema.StructuredBuild = { schemaVersion: character.schemaVersion, kind: 'calculation-build', dataVersion: character.dataVersion,
      character, weapon, sets: [], artifacts: [], artifactMain: main, artifactMainSourceRefs: ['content.artifact-main'],
      sources: [{ id: 'content.artifact-main', kind: 'definition' }], level, ascension, weaponLevel: 1, weaponAscension: 0,
      constellation: options.rank ?? 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 } };
    const allies = (options.party ?? []).map(member => {
      if (!('characterId' in member)) return member;
      const ally = characters.get(member.characterId)!;
      return { id: member.id, build: { ...build, character: ally, weapon: weapons.get(weaponTypes[ally.identity.weaponType])!, level: 1, ascension: 0, constellation: member.rank ?? 0 } };
    });
    const team = prepareStructuredBuilds([{ id: 'actor', build }, ...allies], options.reaction ? reactions.calculation : undefined);
    expect(team.ok, JSON.stringify(team.diagnostics)).toBe(true);
    if (!team.ok) throw new Error('Invalid equipment');
    const allyFacts = (options.party ?? []).flatMap(member => 'facts' in member && member.facts
      ? [{ subject: { kind: 'actor' as const, id: member.id }, facts: member.facts }] : []);
    const actorFacts: Record<string, schema.CalculationFact> = { onField: fact(b(true)), hpRatio: fact(q('scalar', 1)), shielded: fact(b(false)),
      radiance: fact({ kind: 'enum', value: options.radiance ?? 'none' }) };
    const targetFacts: Record<string, schema.CalculationFact> = {};
    const teamFacts: Record<string, schema.CalculationFact> = { firstMoonsign: fact(b(false)), fullMoonsign: fact(b(false)) };
    const query: Record<string, schema.CalculationFact> = { strikingHand: fact({ kind: 'enum', value: 'left' }), stellarAttachments: fact(q('count', 1)) };
    const scoped = { owner: actorFacts, recipient: actorFacts, target: targetFacts, team: teamFacts, query,
      contributor: actorFacts, 'source-event': query };
    const hitInputs = (talent.inputs ?? []).filter(input => input.usage !== 'healing');
    const currentInputs = new Set(hitInputs.map(input => input.id));
    if (hit.elementBy === 'absorbedElement') query.absorbedElement = fact({ kind: 'enum', value: String(options.changes?.absorbedElement ?? 'none') });
    const otherInputs = new Set(character.talents.flatMap(t => t.inputs?.map(input => input.id) ?? []));
    for (const [key, field] of Object.entries(character.metadata.facts ?? {})) {
      if (field.scope === 'query' && otherInputs.has(key) && !currentInputs.has(key)) continue;
      const selected = options.changes?.[key] ?? (field.type.kind === 'enum' ? field.type.values[0] : field.type.kind === 'boolean' ? false : 0);
      scoped[field.scope][key] = fact(field.type.kind === 'quantity' ? q(field.type.unit, Number(selected))
        : field.type.kind === 'enum' ? { kind: 'enum', value: String(selected) } : b(Boolean(selected)));
    }
    for (const input of hitInputs) query[input.id] = fact(q(input.type.unit, Number(options.changes?.[input.id] ?? input.min)));
    for (const [key, value] of Object.entries(options.targetChanges ?? {})) targetFacts[key] = fact(b(Boolean(value)));
    for (const [key, value] of Object.entries(options.teamChanges ?? {})) teamFacts[key] = fact(b(Boolean(value)));
    const setup: schema.StructuredCombatSetup = { targets: [{ id: 'enemy', inputs: { level: fact(q('count', level)),
      defenseReduction: fact(q('scalar', 0)), ordinaryDamageReduction: fact(q('scalar', 0)),
      ...Object.fromEntries(['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'].map(e => ['resistance.' + e, fact(q('scalar', 0.1))])),
    }, facts: targetFacts }], team: { inputs: {}, facts: teamFacts, actorFacts: {} }, sources: [], factIntervals: [],
    events: [{ id: 'hit', kind: 'hit', actorId: 'actor', targetIds: ['enemy'], timeMs: 1000, order: 1, skillId: talent.id,
      hitId: hit.id, category: hit.category, sourceEventIds: [], facts: {} }] };
    const request: schema.StructuredHitRequest = { actorId: 'actor', hit: schema.characterHitRef(character, hit.id), critMode: options.critMode ?? 'noncritical',
      reactionMode: 'none', frame: { eventId: 'hit', targetId: 'enemy', sourceEventId: null, phase: 'before', facts: query,
        actorFacts: {}, applications: [], captures: hit.snapshot ? { panel: { eventId: 'hit', phase: 'before' } } : {},
        factOverrides: [{ subject: { kind: 'actor', id: 'actor' }, facts: actorFacts }, ...allyFacts] } };
    let result;
    if (options.reaction) {
      const [family, element] = options.reaction;
      setup.events = [{ id: 'hit', kind: 'reaction', actorId: 'actor', targetIds: ['enemy'], timeMs: 1000, order: 1,
        reactionId: family, reactionElement: element, sourceEventIds: [], facts: {} }];
      const context = createStructuredCombatContext(team.team, setup);
      const reaction: schema.ProjectReaction = { family, element, triggerActorId: 'actor', contributors: [{ actorId: 'actor', qualified: true, crit: request.critMode }] };
      const occurrence = reactionOccurrence('hit', reaction, () => ({ ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: 'actor', hit: null }), () => true);
      result = evaluateDamageQuery(team.team.program, context, { kind: 'event', eventId: 'hit', outputs: [occurrence] });
    } else {
      result = evaluateStructuredHit(team.team, setup, request);
    }
    const upstream = growth[id].stats;
    const base = (stat: 'attack' | 'hp' | 'defense') => upstream.base[stat] * growthCurves[level][upstream.curve[stat]] + upstream.promotion[ascension][stat];
    const attack = base('attack') + weapon.baseAttack * weapon.attackCurve[1] + weapon.promotion[0];
    const em = (innateBaseStats.characters[id]?.elementalMastery ?? 0)
      + (upstream.specialized === 'FIGHT_PROP_ELEMENT_MASTERY' ? upstream.promotion[ascension].specialized : 0)
      + (weapon.stat === 'elementalMastery' ? weapon.baseStat * weapon.statCurve[1] : 0);
    return { result, attack, hp: base('hp'), defense: base('defense'), em, level, team: team.team, setup, request, frame: request.frame };
  }

  function known({ result }: ReturnType<typeof probe>): number {
    expect(result.diagnostics.filter(d => d.code !== 'unreviewed-mechanism'), JSON.stringify(result.requiredInputs)).toEqual([]);
    const value = result.totals.all;
    expect(value.state).toBe('known');
    return value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : NaN;
  }

  it('applies Wriothesley C2 full edict to ordinary Cryo normals during Stellar Conduct', () => {
    const changes = { 'wriothesley.chillingPenalty': true, 'wriothesley.prosecutionEdictStacks': 5 };
    const settings = { ascension: 4, radiance: 'stellar-conduct', changes } as const;
    for (const parameter of ['param1', 'param2', 'param4', 'param5']) {
      const unboosted = probe('wriothesley', 'normal.' + parameter, { ...settings, rank: 1 });
      const expected = unboosted.attack * 1.3 * multipliers.wriothesley.combat1[parameter][0]
        * multipliers.wriothesley.combat2.param1[0] * 0.45;
      expect(known(unboosted)).toBeCloseTo(expected, 8);
      expect(known(probe('wriothesley', 'normal.' + parameter, { ...settings, rank: 2 }))).toBeCloseTo(expected * 1.25, 8);
    }
    const third = known(probe('wriothesley', 'normal.stellar-hit3', { ...settings, rank: 1 }));
    expect(third).toBeGreaterThan(0);
    expect(known(probe('wriothesley', 'normal.stellar-hit3', { ...settings, rank: 2 }))).toBeCloseTo(third * 1.5, 8);
  });

  it('applies Navia shrapnel damage and crit bonuses to her Surging Blade', () => {
    const settings = { rank: 6, critMode: 'expected' } as const;
    const first = probe('navia', 'skill.param5', { ...settings, changes: { 'navia.crystalShrapnelSpent': 0 } });
    const full = probe('navia', 'skill.param5', { ...settings, changes: { 'navia.crystalShrapnelSpent': 6, 'navia.skill.fullVolley': true } });
    const basis = first.attack * multipliers.navia.combat2.param5[3] * 0.45;
    expect(known(first)).toBeCloseTo(basis * (1 + 0.05 * 0.5), 8);
    expect(known(full)).toBeCloseTo(basis * 1.45 * (1 + 0.41 * 1.85), 8);
  });

  it('replaces Clorinde healing conversion with 100 percent at her fourth ascension', () => {
    for (const ascension of [3, 4]) {
      for (const confirmed of [true, false]) {
        const changes = { 'clorinde.nightVigil': true, 'clorinde.nonImpaleHealingConfirmed': confirmed, 'clorinde.convertibleHealingHp': 1000 };
        const { team, setup, frame } = probe('clorinde', 'skill.param10', { ascension, changes });
        const read = evaluateCombatBindings(team.program, createStructuredCombatContext(team, setup), {
          converted: { kind: 'attribute', key: { namespace: 'builtin', id: 'attribute.bondOfLifeFromHealing' },
            actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } },
        }, { ...frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: null });
        expect(read.diagnostics).toEqual([]);
        expect(read.outputs.converted).toMatchObject({ state: 'known', value: { value: confirmed ? (ascension === 4 ? 1000 : 800) : 0 } });
      }
    }
  });

  it('applies Emilie C1 damage bonus to Spiritbreath Thorn', () => {
    const thorn = probe('emilie', 'skill.param5');
    const expected = thorn.attack * multipliers.emilie.combat2.param5[0] * 0.45;
    expect(known(thorn)).toBeCloseTo(expected, 8);
    expect(known(probe('emilie', 'skill.param5', { rank: 1 }))).toBeCloseTo(expected * 1.2, 8);
  });

  it('starts Emilie C2 dendro shred after Spiritbreath Thorn hits its target', () => {
    const test = probe('emilie', 'skill.param5', { rank: 2 });
    const basis = test.attack * multipliers.emilie.combat2.param5[0] * 1.2 * 0.5;
    expect(known(test)).toBeCloseTo(basis * 0.9, 8);

    const { setup, team, request } = test;
    const hit = setup.events[0];
    const priorHit = { ...hit, id: 'thorn', timeMs: 100, order: 0 };
    setup.events.unshift(priorHit);
    const currentDamage = () => known({ ...test, result: evaluateStructuredHit(team, setup, request) });
    expect(currentDamage()).toBeCloseTo(basis * 1.1, 8);

    hit.timeMs = 10100;
    expect(currentDamage()).toBeCloseTo(basis * 0.9, 8);
  });

  // Independent level-one talent curves and the adopted mechanics text determine these expectations.
  // Each comparison uses a legal catalog build with no player inventory.
  it('chooses the physical or Cryo Aloy branch and applies the corresponding coil multiplier', () => {
    const physical = probe('aloy', 'normal.param1', { changes: { 'aloy.coilStacks': 3 } });
    expect(known(physical)).toBeCloseTo(physical.attack * multipliers.aloy.combat1.param1[0] * 0.45 * (1 + multipliers.aloy.combat2.param7[0]), 8);
    const rushing = { 'aloy.rushingIce': true, 'aloy.coilStacks': 3 };
    expect(known(probe('aloy', 'normal.param1', { changes: rushing }))).toBe(0);
    const infused = probe('aloy', 'normal.ice-1', { changes: rushing });
    expect(known(infused)).toBeCloseTo(infused.attack * multipliers.aloy.combat1.param1[0] * 0.45 * (1 + multipliers.aloy.combat2.param8[0]), 8);
    expect(known(probe('aloy', 'normal.ice-1'))).toBe(0);
  });

  it('gates the second Amber arrow and applies its 20% multiplier', () => {
    const rank = { rank: 1 };
    expect(known(probe('amber', 'normal.c1-full'))).toBe(0);
    expect(known(probe('amber', 'normal.c1-full', rank))).toBeCloseTo(known(probe('amber', 'normal.param7', rank)) * 0.2, 8);
  });

  it('gates Beidou instant counter by A1 and grants both Tidecaller stacks', () => {
    const timing = { 'beidou.instantCounter': true };
    expect(known(probe('beidou', 'skill.perfect-counter', { changes: timing }))).toBe(0);
    const hit = probe('beidou', 'skill.perfect-counter', { ascension: 1, changes: timing });
    expect(known(hit)).toBeCloseTo(hit.attack * (multipliers.beidou.combat2.param3[0] + 2 * multipliers.beidou.combat2.param4[0]) * 0.45, 8);
    expect(known(probe('beidou', 'skill.perfect-counter', { ascension: 1 }))).toBe(0);
  });

  it('allows Candace C6 wave at rank six and only for the explicit qualifying attack', () => {
    const changes = { 'candace.c6Wave': true };
    expect(known(probe('candace', 'burst.c6-wave', { rank: 5, changes }))).toBe(0);
    expect(known(probe('candace', 'burst.c6-wave', { rank: 6 }))).toBe(0);
    const hit = probe('candace', 'burst.c6-wave', { rank: 6, changes });
    expect(known(hit)).toBeCloseTo(hit.hp * 0.15 * 0.45, 8);
  });

  it('adds Charlotte Cryo damage by the number of other non-Fontaine characters', () => {
    const solo = known(probe('charlotte', 'skill.param1', { ascension: 4 }));
    const party: Options['party'] = [{ id: 'outlander', characterId: 'amber' }, { id: 'fontaine', characterId: 'furina' }];
    expect(known(probe('charlotte', 'skill.param1', { ascension: 4, party }))).toBeCloseTo(solo * 1.05, 8);
  });

  it('applies Columbina Lunar Domain only on Lunar output', () => {
    const changes = { 'columbina.lunar-bloomInterference': true };
    const before = known(probe('columbina', 'skill.param4', { changes }));
    const inside = { ...changes, 'columbina.moonDomain': true };
    expect(known(probe('columbina', 'skill.param4', { changes: inside }))).toBeCloseTo(before * 1.13, 8);
    expect(known(probe('columbina', 'skill.param1', { changes: inside }))).toBeCloseTo(known(probe('columbina', 'skill.param1')), 8);
  });

  it('applies Faruzan talent-level Wind Prayer to Anemo hits', () => {
    const normal = known(probe('faruzan', 'skill.param1'));
    expect(known(probe('faruzan', 'skill.param1', { changes: { 'faruzan.prayer': true } }))).toBeCloseTo(normal * 1.18, 8);
  });

  it('scales Furina Salon hits from zero to four allies and excludes the cast hit', () => {
    const changes = { 'furina.salonAllies': 4 };
    expect(known(probe('furina', 'skill.param3', { changes }))).toBeCloseTo(known(probe('furina', 'skill.param3')) * 1.4, 8);
    expect(known(probe('furina', 'skill.param1', { changes }))).toBeCloseTo(known(probe('furina', 'skill.param1')), 8);
    expect(probe('furina', 'skill.param3', { changes: { 'furina.salonAllies': 5 } }).result.execution).toBe('invalid');
  });

  it('checks Gorou three-Geo threshold for the banner bonus', () => {
    const changes = { 'gorou.bannerDomain': true, 'gorou.burstDomain': false };
    const allies: Options['party'] = [{ id: 'first', element: 'geo' }, { id: 'second', element: 'geo' }];
    const before = known(probe('gorou', 'skill.param1', { changes, party: allies.slice(0, 1) }));
    const after = known(probe('gorou', 'skill.param1', { changes, party: allies }));
    expect(after).toBeCloseTo(before * 1.15, 8);
  });

  it('gates the Illuga C2 burst proc and resolves both scaling attributes', () => {
    const changes = { 'illuga.nightingaleSong': true, 'illuga.adongs': true };
    expect(known(probe('illuga', 'burst.c2-adong', { rank: 1, changes }))).toBe(0);
    const hit = probe('illuga', 'burst.c2-adong', { rank: 2, changes, weaponId: 'kitaincrossspear' });
    expect(hit.em).toBeGreaterThan(0);
    expect(known(hit)).toBeCloseTo((hit.defense * 2 + hit.em * 4) * 0.45, 8);
  });

  it('gates the Shinobu C4 skill hit', () => {
    const changes = { 'kukishinobu.c4GrassMark': true };
    expect(known(probe('kukishinobu', 'skill.c4-mark', { rank: 3, changes }))).toBe(0);
    const hit = probe('kukishinobu', 'skill.c4-mark', { rank: 4, changes });
    expect(known(hit)).toBeCloseTo(hit.hp * 0.097 * 0.45, 8);
  });

  it('excludes the replaced Lauma C6 normal attack branch', () => {
    const changes = { 'lauma.c6PaleHymn': true };
    expect(known(probe('lauma', 'normal.param1', { rank: 6, changes }))).toBe(0);
    expect(known(probe('lauma', 'normal.param1', { rank: 5, changes }))).toBeGreaterThan(0);
    expect(known(probe('lauma', 'normal.c6-lunar', { rank: 5, changes }))).toBe(0);
  });

  it('adds Lauma Bloom flat damage after reaction scaling and limits fixed crit to nascent Moon', () => {
    const bloom = ['bloom', 'dendro'] as const;
    const settings = { rank: 2, ascension: 6, reaction: bloom, critMode: 'expected' } as const;
    const changes = { 'lauma.paleHymn': true, 'lauma.skillMoonWindow': true };
    const hit = probe('lauma', 'normal.param1', { ...settings, changes, teamChanges: { firstMoonsign: true } });
    const level = reactions.rules.levelMultipliers[hit.level];
    const base = level * 2 * (1 + 16 * hit.em / (2000 + hit.em));
    const flat = hit.em * (multipliers.lauma.combat3.param3[0] + 5);
    expect(known(hit)).toBeCloseTo((base + flat) * 0.9 * 1.15, 8);
    const full = probe('lauma', 'normal.param1', { ...settings, changes, teamChanges: { firstMoonsign: true, fullMoonsign: true } });
    expect(known(full)).toBeCloseTo((base + flat) * 0.9, 8);
  });

  it('adds Mavuika Fighting Spirit at the legal thresholds', () => {
    for (const category of ['skill', 'burst']) {
      const talent = characters.get('mavuika')!.talents.find(row => row.category === category)!;
      expect(talent.inputs?.find(row => row.id === 'mavuika.fightingSpirit')).toMatchObject({ min: 100, max: 200 });
    }
    for (const points of [100, 200]) {
      const hit = probe('mavuika', 'burst.param1', { changes: { 'mavuika.fightingSpirit': points } });
      expect(known(hit)).toBeCloseTo(hit.attack * (4.448 + 0.016 * points) * 0.45, 8);
    }
  });

  it('caps Ororon C2 at 32% after hitting three different enemies', () => {
    const baseline = known(probe('ororon', 'skill.param1', { rank: 2 }));
    for (const [enemies, bonus] of [[0, 0.08], [1, 0.16], [2, 0.24], [3, 0.32], [4, 0.32]]) {
      const changes = { 'ororon.burstElectroWindow': true, 'ororon.burstEnemies': enemies };
      expect(known(probe('ororon', 'skill.param1', { rank: 2, changes }))).toBeCloseTo(baseline * (1 + bonus), 8);
    }
  });

  it('counts even same-element converted samples for Xilonen’s additional burst beats', () => {
    const pyro = { id: 'amber', element: 'pyro' } as const;
    const doublePyro = [pyro, { id: 'bennett', element: 'pyro' } as const];
    const solo = known(probe('xilonen', 'burst.param5'));
    expect(solo).toBeGreaterThan(0);
    expect(known(probe('xilonen', 'burst.param5', { party: [pyro] }))).toBeCloseTo(solo, 8);
    expect(known(probe('xilonen', 'burst.param5', { party: doublePyro }))).toBe(0);
    expect(known(probe('xilonen', 'burst.param1', { party: doublePyro }))).toBeGreaterThan(0);
  });

  it('keeps Xilonen C1 poise active for a remaining Geo sample during Nightsoul or at C2', () => {
    function poise(rank: number, nightsoul: boolean, sampleActive: boolean, elements: Array<'pyro' | 'hydro' | 'cryo'>) {
      const party = elements.map((element, index) => ({ id: 'ally-' + index, element }));
      const changes = { 'xilonen.nightsoul': nightsoul, 'xilonen.sourceSamplesActive': sampleActive, 'xilonen.c1.nearbySampleRecipient': true };
      const { team, setup, frame } = probe('xilonen', 'skill.param1', { rank, ascension: 1, changes, party });
      const read = evaluateCombatBindings(team.program, createStructuredCombatContext(team, setup), {
        poise: { kind: 'attribute', key: { namespace: 'builtin', id: 'attribute.incomingPoiseDamageMultiplier' }, actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } },
      }, { ...frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: null });
      expect(read.diagnostics).toEqual([]);
      const result = read.outputs.poise;
      if (result?.state !== 'known') throw new Error('Expected a known poise multiplier');
      return result.value.value;
    }
    expect(poise(1, false, false, [])).toBe(1);
    expect(poise(1, true, false, [])).toBe(0.5);
    expect(poise(2, false, false, ['pyro', 'hydro'])).toBe(0.5);
    expect(poise(2, false, false, ['pyro', 'hydro', 'cryo'])).toBe(1);
    expect(poise(1, false, true, ['pyro', 'hydro', 'cryo'])).toBe(0.5);
  });

  it('derives Chasca converted bullet bonuses from distinct teammate elements and C2', () => {
    const changes = { absorbedElement: 'pyro' };
    for (const rank of [0, 2]) {
      const options = { changes, ascension: 1, rank };
      expect(known(probe('chasca', 'skill.param4', options))).toBe(0);
      const elements = ['pyro', 'hydro', 'cryo'] as const;
      for (const [index, bonus] of (rank === 0 ? [0.15, 0.35, 0.65] : [0.35, 0.65, 0.65]).entries()) {
        const types = index === 0 ? ['pyro', 'pyro'] as const : elements.slice(0, index + 1);
        const party = types.map((element, slot) => ({ id: 'ally-' + slot, element }));
        const hit = probe('chasca', 'skill.param4', { ...options, party });
        expect(known(hit)).toBeCloseTo(hit.attack * multipliers.chasca.combat2.param4[0] * 0.45 * (1 + bonus), 8);
      }
    }
  });

  it('applies Varesa C4 on the fiery burst and special plunge without a second state toggle', () => {
    for (const [id, factor] of [['burst.param1', 1], ['burst.param2', 2], ['burst.param5', 2]] as const) {
      const before = known(probe('varesa', id, { rank: 3 }));
      expect(before).toBeGreaterThan(0);
      expect(known(probe('varesa', id, { rank: 4 }))).toBeCloseTo(before * factor, 8);
    }
  });

  it('consumes Varesa C1 Rainbow Crash on the special plunge that grants it', () => {
    const before = probe('varesa', 'burst.param5', { ascension: 1 });
    const after = probe('varesa', 'burst.param5', { ascension: 1, rank: 1 });
    expect(known(after) - known(before)).toBeCloseTo(1.8 * after.attack * 0.45, 8);
  });

  it('checks Mona Omen only on the marked target', () => {
    const neutral = known(probe('mona', 'burst.param2'));
    expect(known(probe('mona', 'burst.param2', { targetChanges: { 'mona.omen': true } }))).toBeCloseTo(neutral * 1.42, 8);
  });

  it('applies Alhaitham C6 excess-mirror crit to ordinary physical normals', () => {
    const at = (rank: number, active: boolean) => probe('alhaitham', 'normal.param1', {
      rank, critMode: 'expected', changes: { 'alhaitham.excessMirrorWindow': active },
    });
    const base = known(at(6, false));
    expect(known(at(5, true))).toBeCloseTo(base, 8);
    expect(known(at(6, true))).toBeCloseTo(base / 1.025 * 1.18, 8);
  });

  it('requires a qualifying Wreath Arrow hit for Tighnari C6 extra charged damage', () => {
    const at = (rank: number, ready: boolean) => probe('tighnari', 'c6.clusterbloom-arrow', {
      rank, changes: { 'tighnari.c6ClusterbloomReady': ready },
    });
    const active = at(6, true);
    expect(known(at(5, true))).toBe(0);
    expect(known(at(6, false))).toBe(0);
    expect(known(active)).toBeCloseTo(active.attack * 1.5 * 0.45, 8);
  });

  it('requires a qualifying Floral Ring hit for Collei C6 separate damage', () => {
    const at = (rank: number, ready: boolean) => probe('collei', 'c6.mini-cuilein-anbar', {
      rank, changes: { 'collei.miniCuileinAnbarReady': ready },
    });
    const active = at(6, true);
    expect(known(at(5, true))).toBe(0);
    expect(known(at(6, false))).toBe(0);
    expect(known(active)).toBeCloseTo(active.attack * 2 * 0.45, 8);
  });

  it('applies Nahida C1 Shrine pyro counting only to Tri-Karma', () => {
    const changes = { 'nahida.inShrine': true };
    const neutral = known(probe('nahida', 'skill.param3', { changes }));
    expect(known(probe('nahida', 'skill.param3', { rank: 1, changes }))).toBeCloseTo(neutral * 1.1488, 8);
    expect(known(probe('nahida', 'skill.param3', { rank: 1, changes, party: [{ id: 'pyro', element: 'pyro' }] }))).toBeCloseTo(neutral * 1.2232, 8);
    expect(known(probe('nahida', 'skill.param1', { rank: 1, changes }))).toBeCloseTo(known(probe('nahida', 'skill.param1')), 8);
  });

  it('applies Nahida fixed C2 critical chance to a marked Bloom target', () => {
    const bloom = ['bloom', 'dendro'] as const;
    const setting = { reaction: bloom, critMode: 'expected' } as const;
    const marked = { targetChanges: { 'nahida.seedMark': true } };
    const neutral = known(probe('nahida', 'normal.param1', setting));
    expect(known(probe('nahida', 'normal.param1', { ...setting, ...marked, rank: 1 }))).toBeCloseTo(neutral, 8);
    expect(known(probe('nahida', 'normal.param1', { ...setting, ...marked, rank: 2 }))).toBeCloseTo(neutral * 1.2, 8);
  });

  it('caps Nahida C4 at 160 EM at four or more marked enemies', () => {
    const at = (markedTargets: number) => probe('nahida', 'skill.param3', {
      rank: 4, changes: { 'nahida.markedTargets': markedTargets },
    });
    const base = at(0);
    const damagePerEm = multipliers.nahida.combat2.param4[3] * 0.45;
    for (const [count, em] of [[1, 100], [2, 120], [3, 140], [4, 160], [8, 160], [9, 160]]) {
      expect(known(at(count)) - known(base)).toBeCloseTo(em * damagePerEm, 8);
    }
  });

  it('limits Kaveh Burst and C4 to Dendro Core rupture damage', () => {
    const burstBonus = multipliers.kaveh.combat3.param3[0];
    const at = (family: 'bloom' | 'hyperbloom', active: boolean, rank = 0) =>
      known(probe('kaveh', 'burst.param1', { reaction: [family, 'dendro'], changes: { 'kaveh.painting': active }, rank }));
    const base = at('bloom', false);
    expect(at('bloom', true)).toBeCloseTo(base * (1 + burstBonus), 8);
    expect(at('bloom', false, 4)).toBeCloseTo(base * 1.6, 8);
    expect(at('hyperbloom', true, 4)).toBeCloseTo(at('hyperbloom', false), 8);
  });

  it('grants the Kaveh Burst bonus to teammates’ Bloom with direct Lunar Bloom unchanged', () => {
    const party = [{ id: 'kaveh', characterId: 'kaveh' as const }];
    const bloom = probe('nahida', 'normal.param1', { party, reaction: ['bloom', 'dendro'] });
    const direct = probe('nefer', 'skill.phantasm-shadow-1', { party, changes: { 'nefer.phantasm': true } });
    const painting = { subject: { kind: 'actor' as const, id: 'kaveh' }, facts: { 'kaveh.painting': fact(b(true)) } };
    const neutral = { ...painting, facts: { 'kaveh.painting': fact(b(false)) } };
    const bloomAt = (state: typeof painting) => {
      const frame = { ...bloom.frame, ownerId: 'actor', recipientId: 'actor', contributorId: 'actor', hit: null,
        factOverrides: [...bloom.frame.factOverrides, state] };
      const occurrence = reactionOccurrence('hit', { family: 'bloom', element: 'dendro', triggerActorId: 'actor',
        contributors: [{ actorId: 'actor', qualified: true, crit: 'noncritical' }] }, () => frame, () => true);
      const context = createStructuredCombatContext(bloom.team, bloom.setup);
      return known({ ...bloom, result: evaluateDamageQuery(bloom.team.program, context, { kind: 'event', eventId: 'hit', outputs: [occurrence] }) });
    };
    const directAt = (state: typeof painting) => {
      const request = { ...direct.request, frame: { ...direct.frame, factOverrides: [...direct.frame.factOverrides, state] } };
      return known({ ...direct, result: evaluateStructuredHit(direct.team, direct.setup, request) });
    };
    expect(bloomAt(painting)).toBeCloseTo(bloomAt(neutral) * (1 + multipliers.kaveh.combat3.param3[0]), 8);
    expect(directAt(painting)).toBeCloseTo(directAt(neutral), 8);
  });

  it('handles Nefer stacks at zero and before and after the C2 cap', () => {
    const base = known(probe('nefer', 'burst.param1'));
    const at = (rank: number, stacks: number) => probe('nefer', 'burst.param1', { rank, changes: { 'nefer.consumedVeil': stacks } });
    expect(known(at(0, 3))).toBeCloseTo(base * 1.39, 8);
    expect(at(0, 5).result.execution).toBe('invalid');
    expect(known(at(2, 5))).toBeCloseTo(base * 1.65, 8);
  });

  it('includes innate base elemental mastery for Lauma, Nefer, and Mitya', () => {
    for (const [id, expectedEm] of [['lauma', 200], ['nefer', 100], ['mitya', 100], ['nahida', 0]] as const) {
      const character = characters.get(id)!;
      const weapon = weapons.get(weaponTypes[character.identity.weaponType])!;
      const build: schema.StructuredBuild = { schemaVersion: character.schemaVersion, kind: 'calculation-build', dataVersion: character.dataVersion,
        character, weapon, sets: [], artifacts: [], artifactMain: main, artifactMainSourceRefs: ['content.artifact-main'],
        sources: [{ id: 'content.artifact-main', kind: 'definition' }], level: 1, ascension: 0, weaponLevel: 1, weaponAscension: 0,
        constellation: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 } };
      const team = prepareStructuredBuilds([{ id: 'actor', build }]);
      expect(team.ok, JSON.stringify(team.diagnostics)).toBe(true);
      if (!team.ok) continue;
      const talent = character.talents[0], hit = talent.hits[0];
      const setup: schema.StructuredCombatSetup = { targets: [{ id: 'enemy', inputs: {}, facts: {} }], team: { inputs: {}, facts: {}, actorFacts: {} }, sources: [], factIntervals: [],
        events: [{ id: 'stat', kind: 'hit', actorId: 'actor', targetIds: ['enemy'], timeMs: 1000, order: 1, skillId: talent.id, hitId: hit.id, category: hit.category, sourceEventIds: [], facts: {} }] };
      const context = createStructuredCombatContext(team.team, setup);
      const reading = evaluateCombatBindings(team.team.program, context, {
        em: { kind: 'attribute', key: { namespace: 'builtin', id: 'attribute.elementalMastery' }, actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } },
      }, { eventId: 'stat', targetId: 'enemy', sourceEventId: null, phase: 'before', ownerId: 'actor', recipientId: 'actor', contributorId: null,
        facts: {}, actorFacts: {}, applications: [], captures: {}, factOverrides: [], hit: null });
      expect(reading.diagnostics).toEqual([]);
      expect(reading.outputs.em?.state).toBe('known');
      expect(reading.outputs.em?.state === 'known' && reading.outputs.em.value.kind === 'quantity' ? reading.outputs.em.value.value : NaN).toBe(expectedEm);
    }
  });

  it('uses the three Lunar shades and makes the C1 base damage gain scale with Nefer Veil stacks', () => {
    const base = { ascension: 6, changes: { 'nefer.phantasm': true }, weaponId: 'magicguide' } as const;
    const neutral = known(probe('nefer', 'skill.phantasm-shadow-1', base));
    const c1 = probe('nefer', 'skill.phantasm-shadow-1', { ...base, rank: 1 });
    expect(c1.em).toBeGreaterThan(0);
    const blessing = Math.min(0.14, c1.em * 0.000175);
    const emFactor = 1 + 6 * c1.em / (2000 + c1.em);
    expect(known(c1) - neutral).toBeCloseTo(c1.em * 0.6 * (1 + blessing) * emFactor * 0.9, 8);
    const stacks = probe('nefer', 'skill.phantasm-shadow-1', { ...base, rank: 1, changes: { ...base.changes, 'nefer.phantasmVeil': 3 } });
    expect(known(stacks)).toBeCloseTo(known(c1) * 1.24, 8);
    expect(known(probe('nefer', 'skill.phantasm-shadow-2', { ascension: 6 }))).toBe(0);
  });

  it('converts Kokomi maximum HP into Bake-Kurage flat damage only during Garment', () => {
    const neutral = known(probe('sangonomiyakokomi', 'skill.param3'));
    const hit = probe('sangonomiyakokomi', 'skill.param3', { changes: { 'sangonomiyakokomi.garment': true } });
    expect(known(hit) - neutral).toBeCloseTo(hit.hp * 0.070963 * 0.45, 8);
  });

  it('applies Sethos C1 critical bonus only to a Shadowpiercing Shot', () => {
    const expected = { critMode: 'expected' } as const;
    const noCrit = known(probe('sethos', 'normal.param7'));
    expect(known(probe('sethos', 'normal.param7', { rank: 1, ...expected }))).toBeCloseTo(noCrit * 1.1, 8);
    expect(known(probe('sethos', 'normal.param6', { rank: 1, ...expected }))).toBeCloseTo(known(probe('sethos', 'normal.param6', expected)), 8);
  });

  it('applies Xiangling C6 to the third swing, Guoba and teammates', () => {
    // KQM TCL observes C6 becoming active after the first two swings and after the Pyronado snapshot.
    const active = { 'xiangling.pyronadoActive': true };
    for (const [output, factor] of [
      ['burst.param1', 1], ['burst.param2', 1], ['burst.param3', 1.15],
      ['burst.param4', 1], ['skill.param1', 1.15],
    ] as const) {
      const inactive = known(probe('xiangling', output, { rank: 6 }));
      expect(known(probe('xiangling', output, { rank: 6, changes: active }))).toBeCloseTo(inactive * factor, 8);
    }
    const amberWithXiangling = (rank: number, isActive: boolean) => known(probe('amber', 'burst.param1', {
      party: [{ id: 'xiangling', characterId: 'xiangling', rank, facts: { 'xiangling.pyronadoActive': fact(b(isActive)) } }],
    }));
    const unbuffed = amberWithXiangling(6, false);
    expect(amberWithXiangling(5, true)).toBeCloseTo(unbuffed, 8);
    expect(amberWithXiangling(6, true)).toBeCloseTo(unbuffed * 1.15, 8);
  });

  it('applies Shenhe C2 once to Cryo and reaction Stellar Swirl Anemo damage', () => {
    // Meropide's C2 test distinguishes the reaction output from direct Stellar Swirl Anemo damage.
    const stellarWind: NonNullable<schema.CombatFrame['hit']> = {
      skillId: null, hitId: null, element: 'anemo', category: null,
      family: 'stellar-swirl', origin: 'reaction', reactionId: 'stellar-swirl',
    };
    const directWind = {
      ...stellarWind, origin: 'talent', reactionId: null, skillId: 'varka.skill', hitId: 'varka.skill.param1', category: 'skill',
    } as const;
    function critDamage(sample: ReturnType<typeof probe>, hit: NonNullable<schema.CombatFrame['hit']>): number {
      const { team, setup, frame } = sample;
      const reading = evaluateCombatBindings(team.program, createStructuredCombatContext(team, setup), {
        critDamage: { kind: 'attribute', key: { namespace: 'builtin', id: 'attribute.critDamage' },
          actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } },
      }, { ...frame, ownerId: 'actor', recipientId: 'actor', contributorId: 'actor', hit });
      expect(reading.diagnostics).toEqual([]);
      const value = reading.outputs.critDamage;
      if (value?.state !== 'known' || value.value.kind !== 'quantity') throw new Error('Expected known CRIT DMG');
      return value.value.value;
    }
    const self = (rank: number, field: boolean) => probe('shenhe', 'skill.param1', { rank, changes: { 'shenhe.burstField': field } });
    const ally = (rank: number, field: boolean) => probe('varka', 'skill.param1', {
      party: [{ id: 'shenhe', characterId: 'shenhe', rank, facts: { 'shenhe.burstField': fact(b(field)) } }],
    });
    for (const sample of [self, ally]) {
      const baseline = critDamage(sample(1, true), stellarWind);
      const active = sample(2, true);
      expect(critDamage(active, stellarWind)).toBeCloseTo(baseline + 0.15, 8);
      expect(critDamage(active, { ...stellarWind, element: 'cryo' })).toBeCloseTo(baseline + 0.15, 8);
      expect(critDamage(active, directWind)).toBeCloseTo(baseline, 8);
      expect(critDamage(active, { ...directWind, family: 'ordinary' })).toBeCloseTo(baseline, 8);
      expect(critDamage(sample(2, false), stellarWind)).toBeCloseTo(baseline, 8);
      const offField = { ...active, frame: { ...active.frame, factOverrides: active.frame.factOverrides.map(override =>
        override.subject.kind === 'actor' && override.subject.id === 'actor'
          ? { ...override, facts: { ...override.facts, onField: fact(b(false)) } } : override) } };
      expect(critDamage(offField, stellarWind)).toBeCloseTo(baseline, 8);
    }
  });

  it('uses Shenhe attack for one Icy Quill and excludes physical hits', () => {
    const changes = { 'shenhe.quillTap': true };
    const original = known(probe('shenhe', 'skill.param1'));
    const affected = probe('shenhe', 'skill.param1', { changes });
    expect(known(affected) - original).toBeCloseTo(affected.attack * 0.45656 * 0.45, 8);
    expect(known(probe('shenhe', 'normal.param1', { changes }))).toBeCloseTo(known(probe('shenhe', 'normal.param1')), 8);
  });

  it('applies Skirk Withering Rift counts only on supported enhanced normals', () => {
    const active = { 'skirk.sevenfold': true, 'skirk.withering': true };
    const neutral = known(probe('skirk', 'skill.param1', { ascension: 1, changes: { 'skirk.sevenfold': true } }));
    expect(known(probe('skirk', 'skill.param1', { ascension: 1, changes: { ...active, 'skirk.consumedRifts': 0 } }))).toBeCloseTo(neutral * 1.035, 8);
    expect(known(probe('skirk', 'skill.param1', { ascension: 1, changes: { ...active, 'skirk.consumedRifts': 3 } }))).toBeCloseTo(neutral * 1.11, 8);
    expect(known(probe('skirk', 'skill.param1', { ascension: 1 }))).toBe(0);
  });

  it('applies Valeriy C6 bonus to falling lightning shells only', () => {
    expect(known(probe('valeriy', 'burst.param2', { rank: 6 }))).toBeCloseTo(known(probe('valeriy', 'burst.param2', { rank: 5 })) * 2, 8);
    expect(known(probe('valeriy', 'burst.param1', { rank: 6 }))).toBeCloseTo(known(probe('valeriy', 'burst.param1', { rank: 5 })), 8);
  });

  it('applies Vodyanitsa Long Song damage to the burst only', () => {
    const changes = { 'vodyanitsa.longSong': true };
    expect(known(probe('vodyanitsa', 'burst.param1', { changes }))).toBeCloseTo(known(probe('vodyanitsa', 'burst.param1')) * 1.48, 8);
    expect(known(probe('vodyanitsa', 'skill.param1', { changes }))).toBeCloseTo(known(probe('vodyanitsa', 'skill.param1')), 8);
  });

  it('uses Mizuki strict 70% snack HP threshold and C4 exception', () => {
    const snack = { 'yumemizukimizuki.snackCollected': true };
    const at = (hp: number, rank = 0) => known(probe('yumemizukimizuki', 'burst.param2', { rank, changes: { ...snack, 'yumemizukimizuki.snackCollectorHp': hp } }));
    expect(at(0.7)).toBe(0);
    expect(at(0.701)).toBeGreaterThan(0);
    expect(at(0.7, 4)).toBeCloseTo(at(0.701, 4), 8);
  });

  it('applies Mizuki dreamdrifter Swirl bonus, Nightmare flat and C6 fixed crit in order', () => {
    const settings = { rank: 6, ascension: 6, reaction: ['swirl', 'hydro'], critMode: 'expected' } as const;
    const changes = { 'yumemizukimizuki.dreamdrifter': true };
    const night = { targetChanges: { 'yumemizukimizuki.c1Night': true } };
    const hit = probe('yumemizukimizuki', 'normal.param1', { ...settings, ...night, changes });
    const level = reactions.rules.levelMultipliers[hit.level];
    const bonus = multipliers.yumemizukimizuki.combat2.param2[3] * hit.em / 100;
    const base = level * 0.6 * (1 + 16 * hit.em / (2000 + hit.em) + bonus);
    expect(known(hit)).toBeCloseTo((base + hit.em * 11) * 0.9 * 1.3, 8);
    expect(known(probe('yumemizukimizuki', 'normal.param1', { ...settings, changes }))).toBeCloseTo(base * 0.9 * 1.3, 8);
  });

  it('multiplies Varka enhanced stance normals only with a qualifying pair', () => {
    const changes = { 'varka.stance': true };
    const ordinary = known(probe('varka', 'skill.param3', { ascension: 1, changes }));
    const pair: Options['party'] = [{ id: 'anemo', element: 'anemo' }];
    expect(known(probe('varka', 'skill.param3', { ascension: 1, changes, party: pair }))).toBeCloseTo(ordinary * 1.4, 8);
    expect(known(probe('varka', 'normal.param1', { ascension: 1, changes, party: pair }))).toBe(0);
  });
});
