import { readdirSync } from 'node:fs';
import { APP_VERSION } from '../../catalog/domain-modules.mjs';
import { readCalculationData } from '../../catalog/catalog-data.mjs';
import { readCalculationLibrary } from '../../catalog/calculation-library.mjs';
import { withModuleLoader } from '../../shared/module-loader.mjs';
import { repoPath } from '../../shared/repo.mjs';

const SOURCE_ROOT = 'tools/data/sources/anime-game-data/';
const ENGINE_MODULE_PATHS = [
  '/src/engine/src/index.ts',
  '/src/engine/src/calculation/templates/templates.ts',
];
const ARTIFACT_MAIN_PROPS = {
  hp: 'HP',
  hpPercent: 'HP_PERCENT',
  attack: 'ATTACK',
  attackPercent: 'ATTACK_PERCENT',
  defense: 'DEFENSE',
  defensePercent: 'DEFENSE_PERCENT',
  critRate: 'CRITICAL',
  critDamage: 'CRITICAL_HURT',
  energyRecharge: 'CHARGE_EFFICIENCY',
  elementalMastery: 'ELEMENT_MASTERY',
  healingBonus: 'HEAL_ADD',
  physicalBonus: 'PHYSICAL_ADD_HURT',
  pyroBonus: 'FIRE_ADD_HURT',
  electroBonus: 'ELEC_ADD_HURT',
  hydroBonus: 'WATER_ADD_HURT',
  anemoBonus: 'WIND_ADD_HURT',
  geoBonus: 'ROCK_ADD_HURT',
  dendroBonus: 'GRASS_ADD_HURT',
  cryoBonus: 'ICE_ADD_HURT',
};
const ARTIFACT_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const STAT_KEY_MAP = { critRate: 'critrate', critDamage: 'critdmg' };

export const readAuditJson = readCalculationData;

// Parse decimal percentages as decimal exponents, avoiding an extra binary division rounding.
const sourceNumber = text => (text.endsWith('%') ? Number(text.slice(0, -1) + 'e-2') : Number(text));
const stripMarkup = text => text.replace(/\{LINK#[^}]+\}|\{\/LINK\}|<[^>]+>/g, '');
const extractNumbers = text => [...stripMarkup(text).matchAll(/\d+(?:\.\d+)?%?/g)].map(match => sourceNumber(match[0]));
const listDataFiles = group => readdirSync(repoPath(`src/game-data/data/${group}`))
  .filter(file => file.endsWith('.json'))
  .sort();

function createAuditHelpers(read, library, describeCalculationTemplate) {
  const counts = {};
  const differences = [];
  const templateParameterGaps = [];

  const definition = (field, id) => {
    const result = library[field].find(item => item.identity.namespace === 'builtin' && item.identity.id === id);
    if (!result) throw new Error(`Missing numeric-audit definition: ${field}/${id}`);
    return result;
  };
  const formulaDefinition = id => {
    const configuration = definition('formulas', id);
    return { ...describeCalculationTemplate(configuration), template: configuration.template };
  };
  const effectDefinition = id => definition('effects', id);
  const check = (family, actual, expected, field) => {
    counts[family] = (counts[family] ?? 0) + 1;
    if (!Number.isFinite(actual) || !Number.isFinite(expected) || actual !== expected) {
      differences.push({ family, field, actual, source: expected });
    }
  };
  const checkReactionNumbers = (actual, expected, path) => {
    for (const [key, value] of Object.entries(expected)) {
      if (typeof value === 'number') {
        check('reaction-formulas', actual?.[key], value, `${path}/${key}`);
      } else if (value && typeof value === 'object') {
        checkReactionNumbers(actual?.[key], value, `${path}/${key}`);
      }
    }
  };

  return {
    read,
    library,
    counts,
    differences,
    templateParameterGaps,
    definition,
    formulaDefinition,
    effectDefinition,
    check,
    checkReactionNumbers,
  };
}

function checkCharacters(ctx, sources) {
  const { read, check, templateParameterGaps } = ctx;
  const { characters, characterCurves, talents, supplement, innateBaseStats } = sources;
  for (const file of listDataFiles('characters')) {
    const character = read(`src/game-data/data/characters/${file}`);
    const binding = supplement.bindings[character.id];
    const base = binding?.baseId ?? (/^(aether|lumine)-/.test(character.id) ? character.id.split('-')[0] : character.id);
    const source = characters[base].stats;
    for (const [key, value] of Object.entries(character.attributes.base)) {
      if (key === 'elementalMastery') continue;
      check('character-base', value, source.base[STAT_KEY_MAP[key] ?? key], `${character.id}/base/${key}`);
    }
    check(
      'character-base',
      character.attributes.base.elementalMastery ?? 0,
      innateBaseStats[character.id]?.elementalMastery ?? 0,
      `${character.id}/base/elementalMastery`,
    );
    for (const [key, values] of Object.entries(character.progression.curves)) {
      values.slice(1).forEach((value, index) => {
        check(
          'character-curves',
          value,
          characterCurves[index + 1][source.curve[key]],
          `${character.id}/curves/${key}/${index + 1}`,
        );
      });
    }
    character.progression.promotion.forEach((row, index) => {
      for (const [key, value] of Object.entries(row)) {
        const sourceKey = key === 'maxLevel' ? 'maxlevel' : key;
        check('character-promotion', value, source.promotion[index][sourceKey], `${character.id}/promotion/${index}/${key}`);
      }
    });
    const talentTable = talents[character.id] ?? talents[base];
    character.talents.forEach((talent, index) => {
      const slotParams = talentTable?.[`combat${index + 1}`];
      for (const parameter of talent.parameters) {
        parameter.values.forEach((value, level) => {
          const expected = slotParams?.[parameter.id]?.[level];
          check('talent-parameters', value, expected, `${talent.id}/${parameter.id}/${level + 1}`);
        });
      }
      const declared = new Set(talent.parameters.map(parameter => parameter.id));
      for (const detail of talent.details) {
        for (const match of detail.template.matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)) {
          if (!declared.has(match[1])) {
            templateParameterGaps.push({ character: character.id, talent: talent.id, parameter: match[1] });
          }
        }
      }
    });
  }
}

function checkWeapons(ctx, sources) {
  const { read, check } = ctx;
  const { weapons, weaponCurves } = sources;
  for (const file of listDataFiles('weapons')) {
    const weapon = read(`src/game-data/data/weapons/${file}`);
    const source = weapons[weapon.id].stats;
    if (!source) continue;
    check('weapon-base', weapon.baseAttack, source.base.attack, `${weapon.id}/attack`);
    check('weapon-base', weapon.baseStat, source.base.specialized, `${weapon.id}/specialized`);
    for (const [key, sourceKey] of [['attackCurve', 'attack'], ['statCurve', 'specialized']]) {
      weapon[key].slice(1).forEach((value, index) => {
        check('weapon-curves', value, weaponCurves[index + 1][source.curve[sourceKey]], `${weapon.id}/${key}/${index + 1}`);
      });
    }
    weapon.promotion.forEach((value, index) => {
      check('weapon-promotion', value, source.promotion[index].attack, `${weapon.id}/promotion/${index}`);
    });
  }
}

function checkArtifactsAndSets(ctx, sources) {
  const { read, check } = ctx;
  const { reliquary, sets } = sources;
  for (const [id, item] of Object.entries(read('src/game-data/data/tables/artifact-rolls.json').affixes)) {
    check('artifact-affixes', item.value, reliquary.affixes[id]?.propValue, id);
  }
  for (const [rarity, table] of Object.entries(read('src/game-data/data/tables/artifact-main.json'))) {
    for (const [stat, values] of Object.entries(table)) {
      const targetProp = `FIGHT_PROP_${ARTIFACT_MAIN_PROPS[stat]}`;
      values.forEach((value, level) => {
        const expected = reliquary.mainLevels[`${rarity}/${level + 1}`]?.addProps
          .find(prop => prop.propType === targetProp)?.value;
        check('artifact-main', value, expected, `${rarity}/${stat}/${level}`);
      });
    }
  }
  for (const [id, source] of Object.entries(sets)) {
    const set = read(`src/game-data/data/artifact-sets/${id}.json`);
    const actualRarities = set.rarities;
    check('artifact-set-rarities', actualRarities?.length, source.rarityList.length, `${id}/rarities/length`);
    source.rarityList.forEach((rarity, index) => {
      check('artifact-set-rarities', actualRarities?.[index], rarity, `${id}/rarities/${index}`);
    });
    const actualSlots = set.slots;
    check('artifact-set-slots', actualSlots?.length, source.slots.length, `${id}/slots/length`);
    for (const slot of ARTIFACT_SLOTS) {
      check('artifact-set-slots', Number(actualSlots?.includes(slot)), Number(source.slots.includes(slot)), `${id}/slots/${slot}`);
    }
  }
}

function checkReactionsAndFormulas(ctx, sources, standardReactionParameters) {
  const { read, definition, formulaDefinition, check, checkReactionNumbers } = ctx;
  const { elementCoeff, meropideFormulas } = sources;
  const reactions = read('src/game-data/data/calculation/reactions.json').rules;
  reactions.levelMultipliers.forEach((value, level) => {
    if (level > 0) check('reaction-levels', value, elementCoeff[level], `reaction-level/${level}`);
  });
  for (const [level, expected] of Object.entries(meropideFormulas.reactionLevelCheckpoints)) {
    const actual = reactions.levelMultipliers[Number(level)];
    check('reaction-level-checkpoints', Number(Math.abs(actual - expected) < 0.02), 1, `reaction-level-checkpoint/${level}`);
  }
  for (const family of ['amplifying', 'additive']) {
    checkReactionNumbers(standardReactionParameters[family], meropideFormulas[family], family);
  }
  for (const fact of meropideFormulas.constants) {
    const formula = formulaDefinition(fact.formula);
    const bucket = ['defense', 'resistance', 'transformative'].includes(fact.formula)
      ? 'calculation-formulas'
      : 'lunar-stellar-formulas';
    check(bucket, formula.constants[fact.node]?.value, fact.value, `${fact.formula}/${fact.node}`);
  }
  for (const family of ['amplifying', 'additive']) {
    const formula = formulaDefinition(family);
    for (const [node, field] of [['emNumerator', 'emNumerator'], ['emDenominator', 'emDenominator']]) {
      check('calculation-formulas', formula.constants[node]?.value, meropideFormulas[family][field], `${family}/${node}`);
    }
  }
  checkReactionNumbers(
    read('src/game-data/data/tables/stellar-swirl.json'),
    meropideFormulas.eventFacts.stellarSwirlReactionCoefficients,
    'stellar-swirl',
  );
  for (const [id, coeff] of Object.entries(meropideFormulas.eventFacts.transformativeCoefficients)) {
    check(
      'calculation-formulas',
      definition('attributes', `attribute.reaction.${id}.coefficient`).base.value.value,
      coeff,
      `transformative/${id}/coefficient`,
    );
  }
  const attachTable = definition('tables', 'stellar.attach-count');
  meropideFormulas.eventFacts.stellarConduct.attachmentCoefficients.forEach((value, index) => {
    check('lunar-stellar-formulas', attachTable.values[index]?.value, value, `stellar.attach-count/${index}`);
  });
  const polarTable = definition('tables', 'stellar.polar-field-bonus');
  meropideFormulas.eventFacts.stellarConduct.polarField.cryoElectroDamageBonus.forEach((value, index) => {
    check('lunar-stellar-formulas', polarTable.values[index]?.value, value, `stellar.polar-field-bonus/${index}`);
  });
  for (const id of ['lunar-charged', 'lunar-crystallize', 'stellar-swirl']) {
    const aggregate = definition('aggregates', id);
    meropideFormulas.rankedAggregation.weights.forEach((weight, index) => {
      check('lunar-stellar-aggregation', aggregate.weights[index], weight, `${id}/weights/${index}`);
    });
  }
  const ordinaryCoefficients = [
    ['pyro', [meropideFormulas.amplifying.melt.pyro, meropideFormulas.amplifying.vaporize.pyro]],
    ['hydro', [meropideFormulas.amplifying.vaporize.hydro]],
    ['cryo', [meropideFormulas.amplifying.melt.cryo]],
    ['electro', [meropideFormulas.additive.aggravate]],
    ['dendro', [meropideFormulas.additive.spread]],
  ];
  for (const [element, coefficients] of ordinaryCoefficients) {
    const formula = formulaDefinition(`${element}-ordinary-reaction`);
    coefficients.forEach((value, index) => {
      check('bound-reaction-formulas', formula.constants['coefficient' + index].value, value, `${element}/coefficient${index}`);
    });
  }
}

function checkRetainedEffects(ctx, sources) {
  const { read, formulaDefinition, effectDefinition, check } = ctx;
  const { meropideFormulas } = sources;
  const effectFacts = read('tools/data/sources/calculation-effects/catalog-facts.json');
  const adoptedWeapons = new Map(effectFacts.weapons.map(weapon => [weapon.id, weapon]));
  const adoptedSets = new Map(effectFacts.sets.map(set => [set.id, set]));
  const polarRes = effectDefinition('reaction.stellar-conduct.physical-resistance');
  check(
    'lunar-stellar-formulas',
    polarRes.value.value.value,
    meropideFormulas.eventFacts.stellarConduct.polarField.physicalResistanceDelta,
    'polar-field/physical-resistance',
  );
  check(
    'lunar-stellar-formulas',
    polarRes.lifetime.durationMs,
    meropideFormulas.eventFacts.stellarConduct.polarField.durationMs,
    'polar-field/duration',
  );
  const polarBonus = effectDefinition('reaction.stellar-conduct.polar-field-bonus');
  check(
    'lunar-stellar-formulas',
    polarBonus.lifetime.durationMs,
    meropideFormulas.eventFacts.stellarConduct.polarField.durationMs,
    'polar-field-bonus/duration',
  );
  for (const record of read('tools/data/sources/calculation-effects/retained-rules.json').rules) {
    if (record.status !== 'retained-static') continue;
    const effect = effectDefinition(record.effect.id);
    const stat = effect.target.attribute.id.replace('attribute.', '');
    const weapon = adoptedWeapons.get(record.entity);
    const set = adoptedSets.get(record.entity);
    if (weapon) {
      const valueIndex = record.entity === 'festeringdesire' && stat === 'critRate' ? 1 : 0;
      weapon.refinements.forEach((rank, index) => {
        check('effect-refinements', effect.value.values[index], sourceNumber(rank.values[valueIndex]), `${record.effect.id}/${index + 1}`);
      });
    } else if (set) {
      check('effect-static', effect.value.value.value, extractNumbers(set.effect2Pc)[0], record.effect.id);
    } else {
      const character = read(`src/game-data/data/characters/${record.entity}.json`);
      check('effect-static', effect.value.value.value, extractNumbers(character.passives[1].description)[0], record.effect.id);
    }
  }
  const scalingWeapons = [
    ['primordialjadecutter', 'rate', 1],
    ['staffofhoma', 'rate', 1],
    ['staffofhoma', 'low-rate', 2],
    ['cinnabarspindle', 'rate', 0],
  ];
  for (const [id, input, valueIndex] of scalingWeapons) {
    const effectId = id === 'cinnabarspindle' ? `${id}.defense-skill-base.base` : `${id}.hp-to-attack.attack`;
    const effect = effectDefinition(effectId);
    adoptedWeapons.get(id).refinements.forEach((rank, index) => {
      check(
        'effect-refinements',
        effect.value.inputs[input].values[index],
        sourceNumber(rank.values[valueIndex]),
        `${effectId}/${input}/${index + 1}`,
      );
    });
  }
  const ascensionFourCases = [
    ['hutao', [['half', 0], ['bonus', 1]]],
    ['nahida', [['threshold', 0], ['one-em', 1], ['bonus-rate', 2], ['crit-rate', 3], ['bonus-cap', 4], ['crit-cap', 5]]],
    ['neuvillette', [['threshold', 0], ['cap', 3]]],
  ];
  for (const [id, bindings] of ascensionFourCases) {
    const source = read(`src/game-data/data/characters/${id}.json`);
    const values = extractNumbers(source.passives[1].description);
    const formula = formulaDefinition(`${id}.ascension-four`);
    const selected = formula.template;
    const fields = id === 'hutao'
      ? { half: selected.threshold, bonus: selected.value }
      : id === 'nahida'
        ? {
          threshold: selected.threshold,
          'one-em': formula.constants.$oneUnit.value,
          'bonus-rate': selected.channels[0].rate,
          'crit-rate': selected.channels[1].rate,
          'bonus-cap': selected.channels[0].cap,
          'crit-cap': selected.channels[1].cap,
        }
        : { threshold: selected.threshold, cap: selected.channels[0].cap };
    for (const [field, index] of bindings) {
      check('effect-formulas', fields[field], values[index], `${id}/${field}`);
    }
    if (id === 'neuvillette') {
      check('effect-formulas', selected.channels[0].rate, values[2] / values[1], `${id}/rate`);
    }
  }
  return { adoptedWeapons, adoptedSets };
}

function checkStellarAndActions(ctx, sources, adopted) {
  const { read, library, formulaDefinition, effectDefinition, check, templateParameterGaps } = ctx;
  const { talents } = sources;
  const { adoptedWeapons, adoptedSets } = adopted;
  const harbinger = formulaDefinition('harbingerofdawn.hp-condition');
  const vesna = read('src/game-data/data/characters/vesna.json');
  const discipline = extractNumbers(vesna.passives[0].description);
  const composition = extractNumbers(vesna.passives[1].description);
  const linchpin = extractNumbers(vesna.passives[2].description);
  const vesnaFormula = id => formulaDefinition('vesna.' + id).template;
  const linchpinFormula = formulaDefinition(effectDefinition('vesna.linchpin-base.effect').value.formula.id).template;
  for (const [field, value] of [['rate', discipline[3]], ['offset', discipline[2]], ['maxInput', discipline[1]]]) {
    check('stellar-character-formulas', vesnaFormula('discipline')[field], value, 'vesna/discipline/' + field);
  }
  check('stellar-character-formulas', vesnaFormula('max-discipline').threshold, discipline[1], 'vesna/max-discipline');
  check('stellar-character-formulas', vesnaFormula('cryo-anemo-attack').rate, composition[0], 'vesna/party-attack');
  check('stellar-character-formulas', vesnaFormula('other-element-mastery').rate, composition[1], 'vesna/party-mastery');
  const triple = stripMarkup(vesna.constellations[3].description).includes('三倍') ? 3 : NaN;
  check('stellar-character-formulas', vesnaFormula('cryo-anemo-attack-c4').rate, composition[0] * triple, 'vesna/c4-attack');
  check('stellar-character-formulas', vesnaFormula('other-element-mastery-c4').rate, composition[1] * triple, 'vesna/c4-mastery');
  check('stellar-character-formulas', linchpinFormula.rate, Number(String(linchpin[1]) + 'e-2'), 'vesna/linchpin-rate');
  check('stellar-character-formulas', linchpin[0], 100, 'vesna/linchpin-unit');
  check('stellar-character-formulas', linchpinFormula.cap, linchpin[2], 'vesna/linchpin-cap');
  for (const [id, rank, index] of [['c1-bonus', 1, 0], ['c2-attack', 2, 0], ['c6-elevation', 6, 3]]) {
    check(
      'stellar-character-effects',
      effectDefinition('vesna.' + id + '.effect').value.value.value,
      extractNumbers(vesna.constellations[rank - 1].description)[index],
      'vesna/' + id,
    );
  }
  const c6Ratios = extractNumbers(vesna.constellations[5].description);
  const skillHits = vesna.talents.find(talent => talent.category === 'skill').hits;
  for (const [id, index] of [['slash', 1], ['spirit', 2], ['spirit.stellar', 2]]) {
    const hit = skillHits.find(entry => entry.id === 'vesna.skill.c6.' + id);
    check('stellar-character-effects', hit.base.bindings.ratio.value.value, c6Ratios[index], 'vesna/c6-' + id);
  }
  const stellarEquipment = read('tools/data/sources/calculation-effects/stellar-equipment.json');
  for (const [key, index] of [['loyalWind', 0], ['betrayalWind', 2]]) {
    const values = effectDefinition(`beyondthechrysalis.${key}`).value.values;
    for (const rank of stellarEquipment.weapon.ranks) {
      check('stellar-equipment', values[rank.rank - 1], extractNumbers(rank.description)[index], `beyondthechrysalis/${key}/${rank.rank}`);
    }
  }
  for (const [key, index] of [['critRate', 1], ['reaction.stellar-swirl.damageBonus', 2]]) {
    const modifiers = library.effects.filter(
      effect => effect.buff?.id === 'scarletproof.stellar' && effect.target.attribute?.id === 'attribute.' + key,
    );
    check(
      'stellar-equipment',
      modifiers.length === 1 ? modifiers[0].value.value.value : null,
      extractNumbers(stellarEquipment.set.effect4Pc)[index],
      `scarletproof/${key}`,
    );
  }
  const vesnaActions = read('src/game-data/data/actions/vesna.json').calculation.bundle.stateMachines[0];
  const state = key => vesnaActions.states.find(entry => entry.key === 'vesna.' + key);
  const transition = id => vesnaActions.transitions.find(entry => entry.id === id);
  const actionFormula = id => formulaDefinition('vesna.actions.' + id).template;
  const entryLayers = stripMarkup(vesna.talents[1].description).includes('获得两层') ? 2 : NaN;
  const burstLayers = stripMarkup(vesna.talents[2].description).includes('获得一层') ? 1 : NaN;
  const research = read('tools/data/sources/calculation-hits/vesna-actions.json').resourceResearch;
  const quantumDenominator = 6;
  const actionChecks = [
    [state('disciplineStacks').capacity, discipline[1], 'discipline-capacity'],
    [state('disciplineStacks').duration.value.value, discipline[0] * 1000, 'discipline-duration'],
    [state('c6Window').duration.value.value, c6Ratios[0] * 1000, 'c6-window'],
    [state('specialStage').capacity, stripMarkup(vesna.talents[1].description).includes('至多提升至三阶') ? 3 : NaN, 'stage-capacity'],
    [state('highestCasts').capacity, stripMarkup(vesna.constellations[0].description).includes('四次最高境界') ? 4 : NaN, 'highest-capacity'],
    [state('swordQiSixths').knownCapacityFloor, entryLayers * quantumDenominator, 'capacity-floor'],
    [transition('enter-sword-qi').updates[0].value.value.value, entryLayers * quantumDenominator, 'entry-grant'],
    [transition('burst-sword-qi').updates[0].value.value.value, burstLayers * quantumDenominator, 'burst-grant'],
    [transition('pinion-sword-qi').updates[0].value.value.value, research.perEmission, 'pinion-grant'],
    [transition('c2-discipline').updates[0].value.value.value, discipline[1], 'c2-stacks'],
    [
      transition('enter').updates.find(update => update.state === 'vesna.specialStage').value.value.value,
      stripMarkup(vesna.talents[1].description).includes('初始境界为一阶') ? 1 : NaN,
      'initial-stage',
    ],
    [actionFormula('first-highest').threshold, stripMarkup(vesna.constellations[0].description).includes('首次施放') ? 0 : NaN, 'first-highest'],
    [actionFormula('third-highest').threshold, stripMarkup(vesna.talents[1].description).includes('三次最高境界') ? 3 : NaN, 'c0-exit-count'],
    [actionFormula('fourth-highest').threshold, stripMarkup(vesna.constellations[0].description).includes('四次最高境界') ? 4 : NaN, 'c1-exit-count'],
  ];
  for (const [actual, expected, key] of actionChecks) {
    check('stellar-action-state', actual, expected, 'vesna/actions/' + key);
  }
  const vesnaUnitCases = [
    ['skill', 'param12', 'seconds'],
    ['skill', 'param14', 'seconds'],
    ['burst', 'param3', 'seconds'],
    ['burst', 'param4', 'energy'],
  ];
  for (const [skillId, parameterId, unit] of vesnaUnitCases) {
    const talent = vesna.talents.find(entry => entry.id === 'vesna.' + skillId);
    const parameter = talent.parameters.find(entry => entry.id === parameterId);
    const detail = talent.details.find(entry => entry.template.includes('{' + parameterId + ':'));
    const label = detail ? `${detail.label}|${detail.template}` : undefined;
    const unitMismatch = !label
      || parameter.unit !== unit
      || (unit === 'seconds' && !label.includes('秒'))
      || (unit === 'energy' && !label.includes('元素能量'));
    if (unitMismatch) {
      templateParameterGaps.push({
        character: 'vesna',
        talent: skillId,
        parameter: parameterId,
        unit: parameter.unit,
        expected: unit,
      });
    }
  }
  check(
    'effect-formulas',
    harbinger.template.threshold,
    extractNumbers(adoptedWeapons.get('harbingerofdawn').refinements[0].description)[0],
    'harbingerofdawn/hp-threshold',
  );
  const homa = formulaDefinition('staffofhoma.hp-to-attack');
  check(
    'effect-formulas',
    homa.template.conditionalRate.threshold,
    extractNumbers(adoptedWeapons.get('staffofhoma').refinements[0].description)[2],
    'staffofhoma/hp-threshold',
  );
  check(
    'effect-duration',
    effectDefinition('yunjin.flying-cloud-base.base').lifetime.durationMs,
    talents.yunjin.combat3.param3[0] * 1000,
    'yunjin/duration',
  );
  const noblesse = adoptedSets.get('noblesseoblige');
  check('effect-formulas', formulaDefinition('noblesseoblige.burst-bonus').template.value.value, extractNumbers(noblesse.effect2Pc)[0], 'noblesse/2pc');
  check(
    'effect-formulas',
    formulaDefinition('noblesseoblige.burst-team-attack').template.value.value,
    extractNumbers(noblesse.effect4Pc)[0],
    'noblesse/4pc',
  );
  check(
    'effect-duration',
    effectDefinition('noblesseoblige.burst-team-attack.team-attack').lifetime.durationMs,
    extractNumbers(noblesse.effect4Pc)[1] * 1000,
    'noblesse/duration',
  );
}

/** Compare actual numeric fields on every run; no maintained file-hash inventory. */
export async function numericAudit(read = readAuditJson, { loader } = {}) {
  const [
    { describeCalculationTemplate },
    { standardReactionParameters },
  ] = await (loader
    ? loader.loadMany(ENGINE_MODULE_PATHS)
    : withModuleLoader(activeLoader => activeLoader.loadMany(ENGINE_MODULE_PATHS)));

  const library = readCalculationLibrary(read);
  const ctx = createAuditHelpers(read, library, describeCalculationTemplate);
  const manifest = read(`${SOURCE_ROOT}manifest.json`);
  const sources = {
    characters: read(`${SOURCE_ROOT}characters.json`),
    weapons: read(`${SOURCE_ROOT}weapons.json`),
    sets: read(`${SOURCE_ROOT}sets.json`),
    characterCurves: read(`${SOURCE_ROOT}character-curves.json`),
    weaponCurves: read(`${SOURCE_ROOT}weapon-curves.json`),
    talents: read(`${SOURCE_ROOT}talent-params.json`),
    supplement: read(`${SOURCE_ROOT}base-and-manekin.json`),
    innateBaseStats: read('tools/data/sources/catalog/innate-base-stats.json').characters,
    reliquary: read(`${SOURCE_ROOT}reliquary.json`),
    elementCoeff: read(`${SOURCE_ROOT}element-coeff.json`),
    meropideFormulas: read('tools/data/sources/meropide/formulas.json'),
  };

  checkCharacters(ctx, sources);
  checkWeapons(ctx, sources);
  checkArtifactsAndSets(ctx, sources);
  checkReactionsAndFormulas(ctx, sources, standardReactionParameters);
  const adopted = checkRetainedEffects(ctx, sources);
  checkStellarAndActions(ctx, sources, adopted);

  return {
    schemaVersion: APP_VERSION,
    sourceRepository: manifest.repository,
    sourceCommit: manifest.revision,
    method: 'Exact numeric equality of maintained JSON parameters and fixed TS algorithm constants against adopted sources; no stored file hashes. Does not prove game float32 evaluation equivalence.',
    comparedValues: ctx.counts,
    differences: ctx.differences,
    templateParameterGaps: ctx.templateParameterGaps,
    independentBaseDifferences: [],
    staticRules: 'Author-reviewed static rules remain separate from localized descriptions.',
    gaps: [
      'Upstream formats may already round values.',
      'No recorded full combat timeline or game float32 comparison.',
    ],
  };
}

export function assertNumericAudit(report) {
  const issues = [...report.differences, ...report.templateParameterGaps, ...report.independentBaseDifferences];
  if (issues.length) {
    throw new Error(`Numeric source differences require review: ${JSON.stringify(issues.slice(0, 5))}`);
  }
}
