import { combatFactDeclaration } from '../../catalog/domain-modules.mjs';
import { readContentSource } from '../../catalog/content-source.mjs';

export const readGameData = path => readContentSource(new URL('../../../../src/game-data/data/' + path + '.json', import.meta.url));
export const commonTemplates = new Map(readGameData('calculation/common').formulas.map(f => [f.identity.id, f.template]));

export const reactionConstants = readContentSource(new URL('../../../data/sources/meropide/formulas.json', import.meta.url)).constants;
export const lifecycle = readContentSource(new URL('../../../data/sources/catalog/combat-lifecycle.json', import.meta.url));
export const attachmentRates = lifecycle.stellarConduct.coefficients;
export const blessings = new Map(lifecycle.reactionBlessings.map(row => {
  const match = row.text.match(/每(\d*)点(攻击力|防御力|生命值上限|元素精通)都将提升([\d.]+)%[^。]*?至多通过这种方式提升([\d.]+)%/);
  if (!match) {
    throw new Error(row.entity + ': 无法读取祝赐的属性、倍率或上限');
  }
  const scope = row.text.slice(0, match.index);
  const names = {
    月感电: 'lunar-charged',
    月绽放: 'lunar-bloom',
    月结晶: 'lunar-crystallize',
    星超导: 'stellar-conduct',
    星扩散: 'stellar-swirl',
  };
  const families = scope.includes('月曜反应的基础伤害')
    ? ['lunar-charged', 'lunar-bloom', 'lunar-crystallize']
    : Object.entries(names).filter(([label]) => scope.includes(label)).map(([, family]) => family);
  const stat = {
    攻击力: 'attack',
    防御力: 'defense',
    生命值上限: 'hp',
    元素精通: 'elementalMastery',
  }[match[2]];
  return [row.entity, { stat, rate: Number(match[3]) / 100 / Number(match[1] || 1), cap: Number(match[4]) / 100, families }];
}));

export const ascensionLevels = [1, 20, 40, 50, 60, 70, 80];
export const convertedElements = ['pyro', 'hydro', 'electro', 'cryo'];
export const elementRepresentatives = {
  anemo: 'jean',
  geo: 'noelle',
  electro: 'lisa',
  hydro: 'barbara',
  pyro: 'amber',
  cryo: 'kaeya',
  dendro: 'collei',
};

export function withRanks(build, ranks) {
  return { ...build, ...ranks, level: Math.max(build.level, ascensionLevels[ranks.ascension ?? build.ascension]) };
}

export function agrees(actual, expected) {
  return Number.isFinite(actual)
    && Number.isFinite(expected)
    && Math.abs(actual - expected) <= Math.max(1e-8, Math.abs(expected) * 1e-9);
}

export function parameterRefs(value, skill, out = new Set()) {
  if (!value || typeof value !== 'object') return out;
  if (value.parameter && (!value.skill || value.skill === skill)) {
    out.add(value.parameter);
  }
  for (const child of Object.values(value)) {
    parameterRefs(child, skill, out);
  }
  return out;
}

export function talentDetailKind(label) {
  if (/治疗量|持续治疗$|^回复量$|恢复生命值|回复生命值/.test(label)) return '治疗量';
  if (/护盾.*吸收量|^吸收量$/.test(label)) return '护盾吸收量';
  if (/总伤害/.test(label)) return '子段总计';
  if (/间隔|时间|时长|时限|冷却/.test(label)) return '时间';
  if (/伤害/.test(label) && !/减免|加成|提升|提高|增加|吸收|转化|降低/.test(label)) return '伤害';
  if (/次数|层数|数量|个数|攻击段数/.test(label)) return '计数';
  if (/能量|体力|消耗|获取|恢复|回复|生命流失|损失生命值|赋予生命之契|空居力|夜魂值上限|引力值上限|战意上限|气氛值上限|蛇之狡谋上限|赤鬃之血上限/.test(label)) {
    return '资源';
  }
  if (/提升|提高|降低|加成|增加|减少|减免|减伤|转化|强化|抗性|攻速|攻击速度|继承生命|触发几率/.test(label)) {
    return '属性或机制';
  }
  return '其他技能说明';
}

function ordinaryClauseAdjustments(build, talent, hit, stats, parameter, valueOfFact, withBuffs) {
  const { character } = build;
  const id = hit.id;
  const c6 = withBuffs && build.constellation >= 6;
  let flat = 0;
  let multiplier = 1;
  let damageBonus = 0;
  if (!withBuffs) return { flat, multiplier, damageBonus };
  // Clause ratios come from the captured talent and constellation text, with the supporting cases
  // in character-clause-grants-audit and talent-condition-grants-audit. Resolve talent curves at this build's rank.
  if (['aether-hydro.skill.param1', 'lumine-hydro.skill.param1'].includes(id) && valueOfFact('hpRatio') > 0.5) {
    flat += stats.hp * parameter(talent.id, 'param6');
  }
  if (id.startsWith('aloy.normal.ice-')) damageBonus += parameter('aloy.skill', 'param8');
  if (id.startsWith('amber.normal.c1-')) multiplier *= 0.2;
  if (id.startsWith('chasca.a1.covering-fire')) multiplier *= 1.5;
  if (id === 'chiori.c2.kinu') multiplier *= 1.7;
  if (id.startsWith('emilie.normal.c6-fragrance-')) flat += 3 * stats.attack;
  if (id === 'eula.a0.shattered-lightfall') multiplier *= 0.5;
  if (id === 'fischl.a0.stellar-predator') multiplier *= 1.527;
  if (id.startsWith('furina.normal.c6-param') || (id === 'furina.normal.arkhe' && c6 && valueOfFact('furina.c6Center'))) {
    flat += 0.18 * stats.hp;
  }
  if (id.startsWith('kamisatoayaka.c2.smaller-frostflake-')) multiplier *= 0.2;
  if (id === 'klee.c1.chained-reactions') multiplier *= 1.2;
  if (id === 'klee.c4.departure-explosion' && valueOfFact('klee.hexereiAwakened') && valueOfFact('klee.sparksEndedOnField')) {
    damageBonus += 1;
  }
  if (id === 'lanyan.a0.absorbed-ring') multiplier *= 0.5;
  if (id === 'linnea.normal.ultra-convenient-quick-arrow') multiplier *= 0.2;
  if (['lohen.skill.param17', 'lohen.burst.param1'].includes(id)) {
    multiplier *= 1 + valueOfFact('lohen.will') * parameter(talent.id, talent.category === 'skill' ? 'param18' : 'param2');
  }
  if (id === 'lyney.c6.reprised-strike') multiplier *= 0.8;
  if (id === 'mavuika.burst.param1') flat += stats.attack * valueOfFact('mavuika.fightingSpirit') * parameter(talent.id, 'param3');
  if (id === 'mona.skill.illusory-torrent') multiplier *= 0.5;
  if (['mualani.skill.param1', 'mualani.skill.shark-missile'].includes(id) && valueOfFact('mualani.waveMomentum') === 3) {
    flat += stats.hp * parameter(talent.id, 'param3');
  }
  if (id === 'shikanoinheizou.skill.param1' && valueOfFact('shikanoinheizou.declension') === 4) {
    flat += stats.attack * parameter(talent.id, 'param3');
  }
  if (id.startsWith('wanderer.c6.kuugo-param')) multiplier *= 0.4 * parameter('wanderer.skill', 'param2');
  if (id === 'wriothesley.a0.rebuke-vaulting-fist') damageBonus += build.constellation >= 1 ? 2 : 0.5;
  if (id === 'wriothesley.c6.gracious-icicle') damageBonus += 2;
  if (id === 'yelan.c6.mastermind-barb') multiplier *= 1.56;
  if (id.startsWith('yoimiya.c6.kindling-arrow-')) multiplier *= 0.6 * parameter('yoimiya.skill', 'param4');
  if (character.id === 'yoimiya' && id.endsWith('.pyro')) multiplier *= parameter('yoimiya.skill', 'param4');
  return { flat, multiplier, damageBonus };
}

function reactionReferenceDamage(build, hit, setup, base, steadyCore, stats, resistanceFactor, strideFactor, valueOfFact, withBuffs) {
  const { character } = build;
  const family = hit.family ?? 'ordinary';
  const id = hit.id;
  const c6 = withBuffs && build.constellation >= 6;
  // e5f8a16c moved stellar-conduct attachment scaling into the explicit polar-field buff; base coefficient is 1.
  const polarFieldActive = (setup.buffs ?? []).some(buff => buff.buff?.id === 'reaction.stellar-conduct.polar-field');
  const coefficient = family === 'stellar-conduct'
    ? (polarFieldActive ? attachmentRates[valueOfFact('stellarAttachments')] : 1)
    : reactionConstants.find(entry => entry.formula === family + '-direct' && entry.node === 'reactionCoefficient')?.value;
  const coefficientBonus = withBuffs && character.id === 'anastasya' && build.ascension >= 4 && family === 'stellar-swirl'
    ? 0.1
    : 0;
  const mastery = stats.elementalMastery;
  const blessing = blessings.get(character.id);
  const passive = withBuffs && blessing?.families.includes(family)
    ? Math.min(blessing.cap, stats[blessing.stat] * blessing.rate)
    : 0;
  const lunarBloom = family === 'lunar-bloom';
  const neferC6 = id.startsWith('nefer.skill.c6-phantasm-');
  const baseDamageBonus = withBuffs && lunarBloom && character.id === 'nefer' && build.constellation >= 1
    ? 0.6 * mastery * (1 + 0.08 * valueOfFact('nefer.phantasmVeil'))
    : 0;
  const stellarC6 = build.constellation >= 6 && (character.id === 'sandrone' || (character.id === 'vesna' && family === 'stellar-swirl'));
  let elevation = withBuffs && stellarC6
    ? 1.2
    : withBuffs && neferC6 && valueOfFact('fullMoonsign')
      ? 1.15
      : 1;
  if (c6 && character.id === 'flins' && family === 'lunar-charged') {
    elevation = valueOfFact('fullMoonsign') ? 1.45 : 1.35;
  }
  if (c6 && character.id === 'mitya' && family === 'stellar-conduct') {
    elevation = 1.2;
  }
  if (c6 && character.id === 'odette' && ['stellar-conduct', 'stellar-swirl'].includes(family)) {
    elevation = valueOfFact('odette.splendorStacks') > 0 ? 1.45 : 1.2;
  }
  if (withBuffs && character.id === 'anastasya' && build.constellation >= 2 && ['stellar-conduct', 'stellar-swirl'].includes(family)) {
    elevation = 1.05;
  }
  const lunarBonus = (withBuffs && character.id === 'zibai' && family === 'lunar-crystallize' && build.constellation >= 2 && valueOfFact('zibai.lunarPhase') ? 0.3 : 0)
    + (withBuffs && character.id === 'wriothesley' && family === 'stellar-conduct' && valueOfFact('radiance') === 'stellar-conduct' ? 0.3 : 0);
  const emTerm = 1 + (6 * mastery) / (2000 + mastery) + lunarBonus;
  return (base * steadyCore + baseDamageBonus) * coefficient * (1 + coefficientBonus) * (1 + passive) * emTerm * resistanceFactor * elevation * strideFactor;
}

export function referenceDamage(build, talent, hit, setup, request, party, withBuffs = true) {
  const { character, weapon } = build;
  const { frame } = request;
  const weaponEm = weapon.stat === 'elementalMastery' ? weapon.baseStat * weapon.statCurve[build.weaponLevel] : 0;
  const stats = { elementalMastery: (character.attributes.base.elementalMastery ?? 0) + weaponEm };
  for (const stat of ['hp', 'attack', 'defense']) {
    stats[stat] = character.attributes.base[stat] * character.progression.curves[stat][build.level]
      + character.progression.promotion[build.ascension][stat];
  }
  stats.attack += weapon.baseAttack * weapon.attackCurve[build.weaponLevel] + weapon.promotion[build.weaponAscension];
  const specialized = character.attributes.specialized;
  const bonus = character.progression.promotion[build.ascension].specialized;
  if (specialized === 'elementalMastery') stats.elementalMastery += bonus;
  if (withBuffs && character.id === 'citlali' && build.constellation >= 2) stats.elementalMastery += 125;
  for (const key of ['hp', 'attack', 'defense']) {
    if (specialized === key + 'Percent') stats[key] *= 1 + bonus;
  }

  function parameter(skillId, key) {
    const source = skillId ? character.talents.find(entry => entry.id === skillId) : talent;
    if (!source) return NaN;
    const constellation = character.constellations
      .filter(c => c.rank <= build.constellation)
      .flatMap(c => c.talentBonuses ?? [])
      .filter(b => b.category === source.category)
      .reduce((sum, b) => sum + b.levels, 0);
    const bonusLevel = constellation + (character.id === 'tartaglia' && source.category === 'normal' ? 1 : 0);
    return source.parameters.find(p => p.id === key)?.values[build.talents[source.category] + bonusLevel - 1] ?? NaN;
  }

  function valueOfFact(key) {
    if (talent.inputs?.some(input => input.id === key) && Object.hasOwn(frame.facts, key)) {
      return frame.facts[key].value?.value;
    }
    const scope = combatFactDeclaration(character.metadata.facts, key)?.scope;
    const row = frame.factOverrides.find(r => (scope === 'team'
      ? r.subject.kind === 'team'
      : scope === 'target'
        ? r.subject.kind === 'target' && r.subject.id === 'enemy'
        : r.subject.kind === 'actor' && r.subject.id === 'actor'));
    return (scope === 'query' || !scope ? frame.facts[key] : row?.facts[key])?.value?.value;
  }

  function termValue(term) {
    if (typeof term === 'number') return term;
    if (term.amount !== undefined) return term.amount;
    if (term.stat) return stats[term.stat];
    if (term.fact) return valueOfFact(term.fact);
    if (term.parameter) return parameter(term.skill, term.parameter);
    const name = term.template ?? term.call;
    const input = term.inputs;
    if (name === 'product.scalar' || name === 'product.damage') return termValue(input.basis) * termValue(input.rate);
    // Nefer, talent and C1: each Veil stack increases the Phantasm terms by 8%.
    if (name === 'nefer.phantasm-veil-multiplier') return 1 + 0.08 * termValue(input.basis);
    if (name?.startsWith('damage-sum-')) return Object.values(input).reduce((sum, item) => sum + termValue(item), 0);
    // Zibai C4 scales the skill's fourth-hit DEF ratio by the declared 250%.
    if (name?.endsWith('-damage-base') || name === 'zibai.lunar-flourish-base') {
      return termValue(input.attribute) * termValue(input.ratio) * (input.count ? termValue(input.count) : 1);
    }
    return NaN;
  }

  // Wanderer A1 reads ATK from the source E hit with the declared snapshot phase.
  const capture = hit.snapshot && setup.events.find(event => event.id === Object.values(frame.captures)[0]?.eventId);
  if (withBuffs && hit.id === 'wanderer.a1.descent-arrow') {
    const owner = capture?.subjectFacts?.find(row => row.subject.kind === 'actor' && row.subject.id === 'actor')?.values;
    if (owner?.['wanderer.windfavored']?.value?.value && owner?.['wanderer.jadeClaimed-pyro']?.value?.value) {
      stats.attack *= 1.3;
    }
  }
  // Mavuika C2 gains 200 base ATK in Nightsoul. Her C6 motorcycle also carries the ring's DEF reduction.
  const ring = character.id === 'mavuika' && valueOfFact('mavuika.ringActive');
  const riding = character.id === 'mavuika' && valueOfFact('mavuika.flamestrider');
  const mavuikaNightsoul = ring || riding || (character.id === 'mavuika' && valueOfFact('mavuika.nightsoulActive'));
  if (withBuffs && build.constellation >= 2 && mavuikaNightsoul) {
    stats.attack += 200 * (specialized === 'attackPercent' ? 1 + bonus : 1);
  }
  const base = Array.isArray(hit.base)
    ? hit.base.reduce((sum, term) => {
      if (term.formula && term.formula !== 'raidenshogun.resolve-damage-base') return NaN;
      const countFactor = term.count ? valueOfFact(term.count) : 1;
      return sum + stats[term.stat] * (term.ratio ?? parameter(term.skill, term.parameter)) * countFactor;
    }, 0)
    : termValue(hit.base);
  const family = hit.family ?? 'ordinary';
  const id = hit.id;
  const steadyCore = withBuffs
    && build.constellation >= 6
    && valueOfFact('mitya.stable') === true
    && ['mitya.skill.param3', 'mitya.skill.param4', 'mitya.skill.param5', 'mitya.c4.beacon-consumption'].includes(id)
    ? 1.15
    : 1;
  const absorbed = hit.elementBy === 'absorbedElement' ? valueOfFact('absorbedElement') : undefined;
  if (absorbed === 'none') return 0;
  const usesPriority = hit.elementBy === 'partyPriorityElement'
    || (hit.elementBy === 'strikingHand' && valueOfFact('strikingHand') === 'right');
  const priority = usesPriority ? ['pyro', 'hydro', 'electro', 'cryo'].find(element => party.includes(element)) : undefined;
  const element = absorbed ?? priority ?? hit.element ?? talent.element;
  const target = setup.targets[0].inputs;
  const resistance = target['resistance.' + element]?.value?.value;
  const resistanceFactor = resistance < 0 ? 1 - resistance / 2 : resistance >= 0.75 ? 1 / (1 + 4 * resistance) : 1 - resistance;
  const c6 = withBuffs && build.constellation >= 6;
  const stride = id === 'zibai.skill.param1' || id === 'zibai.skill.param2';
  const strideWindow = family === 'lunar-crystallize' && valueOfFact('zibai.strideElevationWindow');
  const strideFactor = c6 && character.id === 'zibai' && (stride || strideWindow)
    ? 1 + 0.016 * Math.max(0, valueOfFact('zibai.strideRadianceConsumed') - 70)
    : 1;
  if (family === 'ordinary') {
    const adjustments = ordinaryClauseAdjustments(build, talent, hit, stats, parameter, valueOfFact, withBuffs);
    const damageBonus = (specialized === element + 'Bonus' ? bonus : 0) + adjustments.damageBonus;
    const attackLevel = build.level + 100;
    const enemyLevel = target.level.value.value + 100;
    const mavuikaShred = withBuffs && build.constellation >= 2 && (ring || (riding && build.constellation >= 6)) ? 0.2 : 0;
    const defenseReduction = target.defenseReduction.value.value + mavuikaShred;
    // Shark Bite and its missile share the target-count reduction after flat base additions.
    const biteFactor = withBuffs && ['mualani.skill.param1', 'mualani.skill.shark-missile'].includes(id)
      ? 1 - 0.14 * (valueOfFact('mualani.biteTargets') - 1)
      : 1;
    const basePart = base * adjustments.multiplier * steadyCore + adjustments.flat;
    const defPart = attackLevel / (attackLevel + enemyLevel * (1 - defenseReduction));
    return basePart * defPart * resistanceFactor * (1 + damageBonus) * strideFactor * biteFactor;
  }
  return reactionReferenceDamage(build, hit, setup, base, steadyCore, stats, resistanceFactor, strideFactor, valueOfFact, withBuffs);
}
