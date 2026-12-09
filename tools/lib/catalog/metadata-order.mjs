function orderKeys(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return object;
  const out = {};
  for (const key of keys) {
    if (Object.hasOwn(object, key)) out[key] = object[key];
  }
  for (const [key, value] of Object.entries(object)) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  return out;
}

const characterRootKeys = [
  'schemaVersion', 'kind', 'namespace', 'id', 'derivedFrom', 'identity', 'attributes', 'progression',
  'talents', 'passives', 'constellations', 'stanceRules', 'followupRules', 'curves', 'facts', 'formulas', 'buffs', 'calculator',
];
const identityKeys = ['name', 'title', 'description', 'element', 'weaponType', 'rarity', 'gameId', 'region', 'hexerei', 'notes'];
const talentKeys = [
  'id', 'name', 'description', 'flavorText', 'category', 'element', 'energyCapacity', 'cooldownParameter',
  'skillCharges', 'castWindow', 'observations', 'summon', 'noIndependentDamage', 'partyInfusion', 'details', 'parameters',
  'inputs', 'hits', 'heals', 'buffs',
];
const hitKeys = [
  'id', 'name', 'skill', 'element', 'category', 'elementBy', 'infusion', 'coordinated', 'critical',
  'reactions', 'selection', 'snapshot', 'origin', 'family', 'base', 'when',
];
const passiveKeys = ['id', 'name', 'description', 'unlockAscension', 'moonsignLevel', 'talentBonuses', 'hits', 'buffs'];
const constellationKeys = ['rank', 'name', 'description', 'extraSkillCharge', 'partyInfusion', 'talentBonuses', 'hits', 'buffs'];
const characterCalculatorKeys = ['groups', 'pinnedHits', 'hits', 'buffs'];

const weaponRootKeys = [
  'schemaVersion', 'kind', 'namespace', 'id', 'name', 'weaponType', 'rarity', 'maxRefinement',
  'baseAttack', 'baseStat', 'stat', 'attackCurve', 'statCurve', 'promotion',
  'facts', 'formulas', 'sharedEventStacks', 'categoryStacks', 'hits', 'buffs', 'calculator',
];
const setRootKeys = [
  'schemaVersion', 'kind', 'namespace', 'id', 'name', 'rarity', 'rarities', 'slots',
  'facts', 'formulas', 'backstageGrace', 'categoryStacks', 'effects', 'calculator',
];
const setEffectKeys = ['pieces', 'hits', 'buffs'];
const equipmentCalculatorKeys = ['hits', 'buffs'];

function formatHit(hit) {
  return orderKeys(hit, hitKeys);
}

/** Reorder top-level and structured metadata keys into a deterministic canonical order. */
export function formatMetadata(group, raw) {
  if (group === 'characters') {
    const out = orderKeys(raw, characterRootKeys);
    if (out.identity) out.identity = orderKeys(out.identity, identityKeys);
    if (Array.isArray(out.talents)) {
      out.talents = out.talents.map(talent => {
        const ordered = orderKeys(talent, talentKeys);
        if (Array.isArray(ordered.hits)) ordered.hits = ordered.hits.map(formatHit);
        return ordered;
      });
    }
    if (Array.isArray(out.passives)) {
      out.passives = out.passives.map(passive => {
        const ordered = orderKeys(passive, passiveKeys);
        if (Array.isArray(ordered.hits)) ordered.hits = ordered.hits.map(formatHit);
        return ordered;
      });
    }
    if (Array.isArray(out.constellations)) {
      out.constellations = out.constellations.map(constellation => {
        const ordered = orderKeys(constellation, constellationKeys);
        if (Array.isArray(ordered.hits)) ordered.hits = ordered.hits.map(formatHit);
        return ordered;
      });
    }
    if (out.calculator) out.calculator = orderKeys(out.calculator, characterCalculatorKeys);
    return out;
  }
  if (group === 'weapons') {
    const out = orderKeys(raw, weaponRootKeys);
    if (out.calculator) out.calculator = orderKeys(out.calculator, equipmentCalculatorKeys);
    return out;
  }
  if (group === 'sets') {
    const out = orderKeys(raw, setRootKeys);
    if (Array.isArray(out.effects)) out.effects = out.effects.map(effect => orderKeys(effect, setEffectKeys));
    if (out.calculator) out.calculator = orderKeys(out.calculator, equipmentCalculatorKeys);
    return out;
  }
  return raw;
}
