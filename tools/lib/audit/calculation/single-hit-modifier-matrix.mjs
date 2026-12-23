import { readContentSource } from '../../catalog/content-source.mjs';
import { auditBuild, auditHit, bool, novice, number, setAuditDefaults, setGateFacts } from '../shared/audit-harness.mjs';

const categories = ['normal', 'charged', 'plunge', 'skill', 'burst'];
const melee = new Set(['WEAPON_SWORD_ONE_HAND', 'WEAPON_CLAYMORE', 'WEAPON_POLE']);
const gladiator = 'gladiatorsfinale';
const crimson = 'crimsonwitchofflames';
const noblesse = 'noblesseoblige';
const viridescent = 'viridescentvenerer';

// Independent level-one expectations from tools/data/sources/anime-game-data/sets.json.
const elementalSets = {
  physical: 'paleflame',
  anemo: 'viridescentvenerer',
  geo: 'archaicpetra',
  electro: 'thunderingfury',
  hydro: 'heartofdepth',
  pyro: 'crimsonwitchofflames',
  cryo: 'blizzardstrayer',
  dendro: 'deepwoodmemories',
};
const meleeList = ['WEAPON_SWORD_ONE_HAND', 'WEAPON_CLAYMORE', 'WEAPON_POLE'];
const rangedList = ['WEAPON_BOW', 'WEAPON_CATALYST'];
const attackProfile = { id: 'gladiatorsfinale', pieces: 2, attack: 0.18 };
const hpProfile = { id: 'tenacityofthemillelith', pieces: 2, hp: 0.20 };
const defenseProfile = { id: 'huskofopulentdreams', pieces: 2, defense: 0.30 };
const critProfile = { id: 'berserker', pieces: 2, critRate: 0.12 };
const categorySets = [
  { ...attackProfile, pieces: 4, category: 'normal', weapons: meleeList, bonus: 0.35 },
  { id: 'wandererstroupe', pieces: 4, category: 'charged', weapons: rangedList, bonus: 0.35 },
  { id: 'longnightsoath', pieces: 2, category: 'plunge', bonus: 0.25 },
  { id: 'goldentroupe', pieces: 2, category: 'skill', bonus: 0.20 },
  { id: 'noblesseoblige', pieces: 2, category: 'burst', bonus: 0.20 },
];
const elementProfiles = Object.entries(elementalSets).map(([element, id]) => ({
  id,
  pieces: 2,
  element,
  bonus: element === 'physical' ? 0.25 : 0.15,
}));
const pyroProfile = elementProfiles.find(set => set.element === 'pyro');
const skillProfile = categorySets.find(set => set.category === 'skill');
const burstProfile = categorySets.find(set => set.category === 'burst');
const profiles = [
  [],
  [attackProfile],
  [hpProfile],
  [defenseProfile],
  [critProfile],
  [{ id: 'adventurer', pieces: 2, flatHp: 1000 }],
  [{ id: 'luckydog', pieces: 2, flatDefense: 100 }],
  [{ id: 'martialartist', pieces: 2, categories: ['normal', 'charged'], bonus: 0.15 }],
  ...elementProfiles.map(s => [s]),
  ...categorySets.map(s => [s]),
  [attackProfile, pyroProfile],
  [pyroProfile, burstProfile],
  [attackProfile, hpProfile],
  [attackProfile, defenseProfile],
  [critProfile, skillProfile],
];
const setSources = readContentSource(new URL('../../../data/sources/anime-game-data/sets.json', import.meta.url));
// The full catalog crosses each distinct clause. Identically worded 2-piece sources share
// one representative of each (category, element, scaling) combination for their wiring checks.
const aliases = [];
for (const [set, second] of profiles) {
  if (!set || second || set.pieces !== 2) continue;
  for (const [id, source] of Object.entries(setSources)) {
    if (id !== set.id && source.effect2Pc === setSources[set.id].effect2Pc) {
      aliases.push([{ ...set, id }]);
    }
  }
}
// R1, level one, full HP unless specified. No defeated target, healing or HP-change events.
const weaponBonuses = {
  rust: { categories: { normal: 0.40, charged: -0.10 } },
  thestringless: { categories: { skill: 0.24, burst: 0.24 } },
  theblacksword: { categories: { normal: 0.20, charged: 0.20 } },
  wolfsgravestone: { attack: 0.20 },
  tomeoftheeternalflow: { hp: 0.16 },
  staffofhoma: { hp: 0.20, hpToAttack: 0.008 },
};
// Values carried over from the talent regressions, independent of the compiled base expression.
const counts = new Map([
  ['lyney.skill.param1', ['lyney.propSurplus', 'attack', 1, 2, 5]],
  ['beidou.skill.param3', ['counterCharge', 'attack', 3, 4, 2]],
  ['shikanoinheizou.skill.param1', ['shikanoinheizou.declension', 'attack', 1, 2, 4, 3]],
  ['mualani.skill.param1', ['mualani.waveMomentum', 'hp', 1, 2, 3, 3]],
]);
const suffusion = new Map(
  ['aether-hydro', 'lumine-hydro'].flatMap(id => [
    [1, 0.328],
    [2, 1.8928],
    [3, 0.328],
  ].map(([i, rate]) => [id + '.skill.param' + i, { rate, addsHp: i === 1 }])),
);

function entries(character) {
  return character.talents.flatMap(talent => {
    const source = character.metadata.talents.find(row => row.id === talent.id);
    return talent.hits.map(hit => ({
      talent,
      hit,
      source,
      declaration: source?.hits?.find(row => row.id === hit.id),
    }));
  });
}

function ordinary({ hit, declaration }) {
  return declaration
    && !declaration.when?.length
    && !hit.base.captures.length
    && !declaration.selection?.minConstellation
    && Object.keys(hit.damage).length === 1
    && hit.damage.ordinary;
}

// One level, no ascension, no inventory. Only explicit linear terms have a hand-calculated oracle.
function whiteStat(character, weapon, stat) {
  const base = character.attributes.base[stat] * character.progression.curves[stat][1]
    + character.progression.promotion[0][stat];
  return stat === 'attack'
    ? base + weapon.baseAttack * weapon.attackCurve[1] + weapon.promotion[0]
    : base;
}

function baseDamage(character, weapon, { declaration, source }, attackBonus = 0) {
  if (!Array.isArray(declaration?.base)) return null;
  let total = 0;
  for (const term of declaration.base) {
    const unsupportedKey = Object.keys(term).some(key => !['stat', 'parameter', 'ratio'].includes(key));
    if (!['attack', 'defense', 'hp'].includes(term.stat) || unsupportedKey) return null;
    const stat = whiteStat(character, weapon, term.stat) * (term.stat === 'attack' ? 1 + attackBonus : 1);
    const rank = character.id === 'tartaglia' && source.category === 'normal' ? 2 : 1;
    const rate = term.ratio ?? source.parameters.find(p => p.id === term.parameter)?.values[rank - 1];
    total += stat * rate;
  }
  return Number.isFinite(total) && total > 0 ? total : null;
}

function excludeProfileEntry({ hit, source, declaration }) {
  if (!source || !declaration) return '非天赋直接声明的命中';
  if (!categories.includes(declaration.category ?? source.category)) return '其他伤害类型';
  if (!hit.damage.ordinary || Object.keys(hit.damage).length !== 1) return '反应或可变伤害族';
  if (hit.base.captures.length) return '锁面板';
  if (declaration.when?.length || declaration.elementBy || hit.coordinated) return '条件命中、可变元素或协同攻击';
  if (declaration.selection?.minConstellation) return '需解锁命座';
  if (counts.has(hit.id)) return;
  const hasBadTerm = !Array.isArray(declaration.base)
    || !declaration.base.length
    || declaration.base.some(term => {
      const invalidKey = Object.keys(term).some(k => !['stat', 'parameter', 'ratio'].includes(k));
      return !['attack', 'hp', 'defense'].includes(term.stat) || invalidKey;
    });
  if (hasBadTerm) return '其他基础算式';
}

function inputsFor(hit) {
  if (suffusion.has(hit)) return [0.49, 0.5, 0.50001, 1].map(health => ({ health }));
  const counter = counts.get(hit);
  if (counter) return Array.from({ length: counter[4] + 1 }, (_, count) => ({ count }));
  if (hit === 'mavuika.burst.param1') return [100, 125, 200].map(spirit => ({ spirit }));
  return [{}];
}

function profileOracle(character, entry, stats, input) {
  const { hit, declaration, source } = entry;
  const rank = character.id === 'tartaglia' && source.category === 'normal' ? 2 : 1;
  const rate = key => source.parameters.find(p => p.id === key)?.values[rank - 1];
  const hydro = suffusion.get(hit.id);
  if (hydro) {
    return stats.attack * hydro.rate + (hydro.addsHp && input.health > 0.5 ? stats.hp * 0.0064 : 0);
  }
  const counter = counts.get(hit.id);
  if (counter) {
    const [, stat, base, step, max, full] = counter;
    const bonus = full && input.count === max ? rate('param' + full) : 0;
    return stats[stat] * (rate('param' + base) + input.count * rate('param' + step) + bonus);
  }
  const base = declaration.base.reduce(
    (sum, term) => sum + stats[term.stat] * (term.ratio ?? rate(term.parameter)),
    0,
  );
  return base + (input.spirit === undefined ? 0 : stats.attack * input.spirit * rate('param3'));
}

function configureProfileInput(hit, input, frame) {
  if (input.health !== undefined) frame.factOverrides[0].facts.hpRatio = number('scalar', input.health);
  if (input.count !== undefined) frame.facts[counts.get(hit)[0]] = number('count', input.count);
  if (input.spirit !== undefined) frame.facts['mavuika.fightingSpirit'] = number('scalar', input.spirit);
}

function auditOrdinaryHitProfiles(character, hitEntries, starter, context) {
  const { weapons, characters, build, team, evaluate, record, seenAliases, unsampled } = context;
  const cases = [];
  for (const entry of hitEntries) {
    const reason = excludeProfileEntry(entry);
    if (reason) {
      unsampled.push({
        rule: 'ordinary-profiles',
        recipient: character.id,
        hit: entry.hit.id,
        category: entry.hit.category,
        reason,
      });
      continue;
    }
    const { declaration, source } = entry;
    const category = declaration.category ?? source.category;
    const element = declaration.element ?? source.element;
    const scaling = [...new Set(declaration.base.map(term => term.stat))].sort().join('+');
    const signature = [category, element, scaling].join('/');
    const checkAliases = !seenAliases.has(signature);
    seenAliases.add(signature);
    for (const input of inputsFor(entry.hit.id)) {
      cases.push({ entry, input, category, element, scaling, checkAliases, baseline: null });
    }
  }
  if (!cases.length) return;
  const loadouts = profiles.map(sets => ({ rule: 'ordinary-profiles', sets, weapon: starter, samples: cases }));
  const bennett = characters.get('bennett');
  const sourceIsDealer = character.id === bennett.id;
  const support = build(sourceIsDealer ? characters.get('kaeya') : bennett);
  const inspiration = whiteStat(bennett, weapons.get('dullblade'), 'attack') * 0.56;
  for (const sets of [[], [attackProfile, pyroProfile]]) {
    for (const field of [false, true]) {
      loadouts.push({ rule: 'ordinary-party', sets, weapon: starter, field, samples: cases });
    }
  }
  const representatives = cases.filter(s => s.checkAliases);
  if (representatives.length) {
    loadouts.push(
      ...aliases.map(sets => ({
        rule: 'ordinary-equivalent-sets',
        sets,
        weapon: starter,
        samples: representatives,
      })),
    );
  }
  for (const id of Object.keys(weaponBonuses)) {
    const weapon = weapons.get(id);
    if (weapon.weaponType !== character.identity.weaponType) continue;
    for (const sets of [[], [attackProfile, pyroProfile], [critProfile, skillProfile]]) {
      loadouts.push({ rule: 'ordinary-weapons', sets, weapon, samples: cases });
    }
  }
  for (const { rule, sets, weapon, samples, field } of loadouts) {
    const gear = sets.map(set => [set.id, set.pieces]);
    const party = team(build(character, gear, weapon), field === undefined ? undefined : support);
    const profile = gear.map(([id, pieces]) => id + '/' + pieces).join('+') || 'baseline';
    const passive = weaponBonuses[weapon.id] ?? {};
    const secondary = weapon.stat ? weapon.baseStat * weapon.statCurve[1] : 0;
    const stats = {};
    for (const key of ['hp', 'defense', 'attack']) {
      const percent = sets.reduce((sum, set) => sum + (set[key] ?? 0), passive[key] ?? 0);
      stats[key] = whiteStat(character, weapon, key) * (1 + percent + (weapon.stat === key + 'Percent' ? secondary : 0));
    }
    stats.hp += sets.reduce((sum, set) => sum + (set.flatHp ?? 0), 0);
    stats.defense += sets.reduce((sum, set) => sum + (set.flatDefense ?? 0), 0);
    stats.attack += stats.hp * (passive.hpToAttack ?? 0);
    const mode = sets.includes(critProfile) ? 'expected' : 'noncritical';
    const baseCrit = character.attributes.base.critRate
      + (weapon.stat === 'critRate' ? secondary : 0)
      - (character.id === 'sangonomiyakokomi' ? 1 : 0);
    const cd = character.attributes.base.critDamage + (weapon.stat === 'critDamage' ? secondary : 0);
    const critFactor = mode === 'expected' ? 1 + Math.max(0, Math.min(1, baseCrit + critProfile.critRate)) * cd : 1;
    for (const sample of samples) {
      const { entry, input, element, category, scaling } = sample;
      const bonus = sets
        .filter(set => (!set.element || set.element === element)
          && (!set.category || set.category === category)
          && (!set.categories || set.categories.includes(category))
          && (!set.weapons || set.weapons.includes(character.identity.weaponType)))
        .reduce((sum, set) => sum + (set.bonus ?? 0), passive.categories?.[category] ?? 0);
      const buffed = field && (input.health ?? 1) > 0.70 ? { ...stats, attack: stats.attack + inspiration } : stats;
      const expected = profileOracle(character, entry, buffed, input) * 0.45 * (1 + bonus) * critFactor;
      const actual = evaluate(party, character, entry, mode, (setup, frame) => {
        configureProfileInput(entry.hit.id, input, frame);
        if (weapon.id === 'wolfsgravestone') {
          frame.factOverrides[0].facts['wolfsgravestone.low-target-hitActive'] = bool(false);
        }
        if (field !== undefined) {
          setup.events[0].timeMs = 1000;
          setup.events.unshift({
            id: 'cast',
            kind: 'action',
            actorId: sourceIsDealer ? 'actor' : 'peer',
            targetIds: [],
            timeMs: 0,
            order: 0,
            category: 'burst',
            skillId: 'bennett.burst',
            sourceEventIds: [],
            facts: {},
          });
          setup.buffs = [{
            id: 'bennett-field',
            actorId: sourceIsDealer ? 'actor' : 'peer',
            buff: { namespace: 'builtin', id: 'bennett.inspiration' },
            startMs: 0,
            endMs: 12000,
            parentId: 'cast',
          }];
          frame.factOverrides[0].facts['bennett.inField'] = bool(field);
          frame.factOverrides.push({
            subject: { kind: 'actor', id: 'peer' },
            facts: {
              onField: bool(false),
              'bennett.inField': bool(false),
              hpRatio: number('scalar', 1),
            },
          });
        }
      });
      if (!sets.length && weapon === starter && field === undefined) {
        sample.baseline = actual;
      }
      record(
        rule,
        character,
        entry,
        {
          profile,
          weapon: weapon.id,
          element,
          scaling,
          mode,
          ...input,
          ...(field !== undefined && { source: bennett.id, field }),
        },
        actual,
        expected,
        sample.baseline,
      );
    }
  }
}

function auditGladiatorMatrix(context, starter) {
  const { characters, build, team, evaluate, record, unsampled } = context;
  for (const character of characters.values()) {
    const hitEntries = entries(character);
    auditOrdinaryHitProfiles(character, hitEntries, starter(character), context);
    const normal = hitEntries.find(e => e.talent.category === 'normal' && e.hit.category === 'normal');
    const parties = [0, 2, 4].map(n => team(build(character, n ? [[gladiator, n]] : [])));
    if (!normal?.declaration || !normal.hit.damage.ordinary || normal.hit.base.captures.length) {
      unsampled.push({ recipient: character.id, category: 'normal', required: true, reason: '缺少可独立对照的普攻首段' });
    } else {
      const before = evaluate(parties[0], character, normal);
      for (const [index, pieces] of [0, 2, 4].entries()) {
        const weaponType = character.identity.weaponType;
        const base = baseDamage(character, starter(character), normal, pieces >= 2 ? 0.18 : 0);
        const factor = pieces === 4 && melee.has(weaponType) ? 1.35 : 1;
        record(
          'gladiator-normal',
          character,
          normal,
          { set: gladiator, pieces, weaponType },
          pieces ? evaluate(parties[index], character, normal) : before,
          base === null ? null : base * 0.45 * factor,
          before,
        );
      }
    }
    for (const category of categories.slice(1)) {
      const entry = hitEntries.find(e => e.hit.category === category && ordinary(e));
      if (!entry) {
        unsampled.push({ recipient: character.id, category, reason: '没有无捕获、无前置门槛的该类直伤段' });
        continue;
      }
      const before = evaluate(parties[1], character, entry);
      record(
        'gladiator-exclusion',
        character,
        entry,
        { set: gladiator, fromPieces: 2, toPieces: 4 },
        evaluate(parties[2], character, entry),
        before.value,
        before,
      );
    }
  }
}

function auditStackedAndResistanceMatrices(context, starter) {
  const { characters, weapons, build, team, evaluate, record, unsampled } = context;
  // Both 2-piece sources occupy different slots. Cross element, hit category and stacking bucket.
  const stackedPairs = [
    ['yanfei', crimson, noblesse],
    ['yanfei', gladiator, crimson],
    ['kaeya', crimson, noblesse],
  ];
  for (const [id, firstSet, secondSet] of stackedPairs) {
    const character = characters.get(id);
    const hitEntries = entries(character);
    const baseline = new Map();
    for (const a of [false, true]) {
      for (const b of [false, true]) {
        const gear = [[firstSet, a], [secondSet, b]].filter(([, on]) => on).map(([name]) => [name, 2]);
        const party = team(build(character, gear));
        for (const category of categories) {
          const entry = hitEntries.find(e => e.hit.category === category && ordinary(e));
          if (!entry) {
            unsampled.push({ recipient: id, category, required: id === 'yanfei', reason: '缺少无捕获的叠加规则样本' });
            continue;
          }
          const cross = firstSet === gladiator;
          const pyro = id === 'yanfei';
          const base = baseDamage(character, starter(character), entry, cross && a ? 0.18 : 0);
          const bonus = (pyro && (cross ? b : a) ? 0.15 : 0) + (!cross && b && category === 'burst' ? 0.20 : 0);
          const result = evaluate(party, character, entry);
          if (!a && !b) baseline.set(entry.hit.id, result);
          record(
            cross ? 'attack-times-bonus' : 'additive-bonuses',
            character,
            entry,
            { firstSet, a, secondSet, b },
            result,
            base === null ? null : base * (1 + bonus) * 0.45,
            baseline.get(entry.hit.id),
          );
          if (!cross || !a || !b) continue;
          for (const [mode, factor] of [['noncritical', 1], ['critical', 1.5], ['expected', 1.025]]) {
            for (const resistance of [-0.1, 0, 0.1]) {
              const actual = evaluate(party, character, entry, mode, setup => {
                setup.targets[0].inputs['resistance.pyro'] = number('scalar', resistance);
              });
              const multiplier = resistance < 0 ? 1 - resistance / 2 : 1 - resistance;
              record(
                'crit-and-resistance',
                character,
                entry,
                { firstSet, secondSet, mode, resistance },
                actual,
                base === null ? null : base * (1 + bonus) * 0.5 * factor * multiplier,
                result,
              );
            }
          }
        }
      }
    }
  }

  // Xinyan C2 adds 100 percentage points only to the physical portion of her burst.
  const xinyan = characters.get('xinyan');
  for (const constellation of [0, 2]) {
    for (const weapon of [starter(xinyan), weapons.get('blackcliffslasher')]) {
      const party = team(build(xinyan, [], weapon, constellation));
      for (const [hitId, physical] of [['xinyan.burst.param1', true], ['xinyan.burst.param2', false]]) {
        const entry = entries(xinyan).find(e => e.hit.id === hitId && ordinary(e));
        if (!entry) {
          unsampled.push({ recipient: xinyan.id, hit: hitId, required: true, reason: '缺少辛焱爆发的物理段或火伤段' });
          continue;
        }
        const base = baseDamage(xinyan, weapon, entry);
        const cd = 0.5 + (weapon.id === 'blackcliffslasher' ? 0.12 : 0);
        const cr = physical && constellation === 2 ? 1 : 0.05;
        const before = evaluate(party, xinyan, entry);
        for (const [mode, factor] of [['noncritical', 1], ['critical', 1 + cd], ['expected', 1 + cr * cd]]) {
          record(
            'crit-selection',
            xinyan,
            entry,
            { constellation, weapon: weapon.id, mode },
            evaluate(party, xinyan, entry, mode),
            base === null ? null : base * 0.45 * factor,
            before,
          );
        }
      }
    }
  }

  // Jean C4 is target-wide. The 2-piece Anemo bonus belongs exclusively to its wearer.
  const jean = characters.get('jean');
  const sucrose = characters.get('sucrose');
  const jeanCases = [
    [sucrose, jean, 'normal', 'anemo'],
    [jean, sucrose, 'normal', 'physical'],
    [jean, sucrose, 'skill', 'anemo'],
  ];
  for (const [dealer, peer, category, element] of jeanCases) {
    for (const wears of [dealer, peer]) {
      const member = c => build(c, c === wears ? [[viridescent, 2]] : [], starter(c), c === jean ? 4 : 0);
      const party = team(member(dealer), member(peer));
      const entry = entries(dealer).find(e => e.hit.category === category && ordinary(e));
      if (!entry) {
        unsampled.push({ recipient: dealer.id, category, required: true, reason: '缺少减抗范围样本' });
        continue;
      }
      const base = baseDamage(dealer, starter(dealer), entry);
      const baseline = new Map();
      for (const inField of [false, true]) {
        for (const resistance of [0, 0.10, 0.40]) {
          const anemo = element === 'anemo';
          const effective = resistance - (inField && anemo ? 0.4 : 0);
          const factor = effective < 0 ? 1 - effective / 2 : 1 - effective;
          const actual = evaluate(party, dealer, entry, 'noncritical', (setup, frame) => {
            setup.targets[0].inputs['resistance.' + element] = number('scalar', resistance);
            setGateFacts(jean, frame, { 'jean.c4EnemyInsideDandelion': inField });
          });
          if (!inField) baseline.set(resistance, actual);
          record(
            'resistance-and-recipient',
            dealer,
            entry,
            { source: jean.id, set: viridescent, wears: wears.id, element, inField, resistance },
            actual,
            base === null ? null : base * 0.5 * factor * (anemo && wears === dealer ? 1.15 : 1),
            baseline.get(resistance),
          );
        }
      }
    }
  }
}

function auditBennettPartyMatrix(context, starter) {
  const { characters, build, team, evaluate, record, unsampled } = context;
  // C0 Inspiration uses Bennett's white attack, even when another character deals the hit.
  const bennett = characters.get('bennett');
  const kaeya = characters.get('kaeya');
  for (const [dealer, peer] of [[kaeya, bennett], [bennett, kaeya]]) {
    const entry = entries(dealer).find(e => e.hit.category === 'normal' && ordinary(e));
    if (!entry) {
      unsampled.push({ recipient: dealer.id, category: 'normal', required: true, reason: '缺少鼓舞领域的普攻对照' });
      continue;
    }
    const weapon = starter(dealer);
    const party = team(build(dealer), build(peer));
    const flat = whiteStat(bennett, starter(bennett), 'attack') * 0.56;
    const base = baseDamage(dealer, weapon, entry);
    const before = evaluate(party, dealer, entry);
    for (const caster of [kaeya, bennett]) {
      for (const onField of [false, true]) {
        for (const inField of [false, true]) {
          const actual = evaluate(party, dealer, entry, 'noncritical', (setup, frame) => {
            setup.events[0].timeMs = 1000;
            setup.events.unshift({
              id: 'cast',
              kind: 'action',
              actorId: caster === dealer ? 'actor' : 'peer',
              targetIds: [],
              timeMs: 0,
              order: 0,
              category: 'burst',
              skillId: caster.id + '.burst',
              sourceEventIds: [],
              facts: {},
            });
            if (caster === bennett) {
              setup.buffs = [{
                id: 'bennett-field',
                actorId: caster === dealer ? 'actor' : 'peer',
                buff: { namespace: 'builtin', id: 'bennett.inspiration' },
                startMs: 0,
                endMs: 12000,
                parentId: 'cast',
              }];
            }
            Object.assign(frame.factOverrides[0].facts, {
              onField: bool(onField),
              'bennett.inField': bool(inField),
            });
            frame.factOverrides.push({
              subject: { kind: 'actor', id: 'peer' },
              facts: {
                onField: bool(!onField),
                'bennett.inField': bool(!inField),
                hpRatio: number('scalar', 1),
              },
            });
          });
          const bonus = caster === bennett && onField && inField ? flat : 0;
          record(
            'party-attack',
            dealer,
            entry,
            { source: bennett.id, caster: caster.id, onField, inField },
            actual,
            base === null ? null : base * (1 + bonus / whiteStat(dealer, weapon, 'attack')) * 0.45,
            before,
          );
        }
      }
    }
  }
}

export function auditSingleHitModifiers(entities, engine) {
  const characters = new Map(entities.characters.map(c => [c.id, c]));
  const weapons = new Map(entities.weapons.map(w => [w.id, w]));
  const sets = new Map(entities.sets.map(s => [s.id, s]));
  const rows = [];
  const unsampled = [];
  const seenAliases = new Set();
  const teamCache = new Map();
  const starter = c => weapons.get(novice[c.identity.weaponType]);

  function build(c, gear = [], weapon = starter(c), constellation = 0) {
    const definitions = gear.map(([id]) => sets.get(id));
    const result = auditBuild(c, weapon, definitions);
    result.constellation = constellation;
    let offset = 0;
    result.theoreticalSetSlots = gear.flatMap(([id, count]) => {
      const slots = sets.get(id).slots.slice(offset, offset + count);
      offset += count;
      return slots.map(slot => ({ slot, setId: id }));
    });
    return result;
  }

  function buildKey(b) {
    const slots = (b.theoreticalSetSlots ?? []).map(s => s.setId + ':' + s.slot).join(',');
    return `${b.character.id}|${b.weapon?.id ?? ''}|${b.constellation}|${slots}`;
  }

  function team(dealer, peer) {
    const key = buildKey(dealer) + '||' + (peer ? buildKey(peer) : '');
    const cached = teamCache.get(key);
    if (cached) return cached;
    const actors = [{ id: 'actor', build: dealer }];
    if (peer) actors.push({ id: 'peer', build: peer });
    const prepared = engine.prepareStructuredBuilds(actors);
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    teamCache.set(key, prepared.team);
    return prepared.team;
  }

  function evaluate(party, character, entry, mode = 'noncritical', configure) {
    const { setup, request } = auditHit(character, entry.talent, entry.hit);
    setAuditDefaults(character, request.frame);
    configure?.(setup, request.frame);
    request.critMode = mode;
    const result = engine.evaluateStructuredHit(party, setup, request);
    const value = result.totals.all.value?.value;
    if (Number.isFinite(value)) return { value };
    return {
      value: null,
      required: result.requiredInputs?.map(input => input.key),
      diagnostics: result.diagnostics,
    };
  }

  function record(rule, character, entry, conditions, actual, expected, before) {
    const missing = actual.value === null ? actual : before?.value === null ? before : undefined;
    const status = missing
      ? (missing.required?.length ? 'missing-input' : 'missing-result')
      : expected === null || !Number.isFinite(expected) || expected <= 0
        ? 'missing-evidence'
        : Math.abs(actual.value - expected) <= Math.max(1e-8, expected * 1e-8)
          ? 'passed'
          : 'mismatch';
    rows.push({
      rule,
      recipient: character.id,
      hit: entry.hit.id,
      category: entry.hit.category,
      conditions,
      expected,
      actual: actual.value,
      ...(before && { before: before.value }),
      status,
      ...(missing && { required: missing.required, diagnostics: missing.diagnostics }),
    });
  }

  const context = { weapons, characters, build, team, evaluate, record, whiteStat, seenAliases, unsampled };
  auditGladiatorMatrix(context, starter);
  auditStackedAndResistanceMatrices(context, starter);
  auditBennettPartyMatrix(context, starter);

  const samples = [...new Map(unsampled.map(row => [JSON.stringify(row), row])).values()];
  const failures = rows.filter(row => row.status !== 'passed').concat(samples.filter(row => row.required));
  return { rows, unsampled: samples, failures };
}
