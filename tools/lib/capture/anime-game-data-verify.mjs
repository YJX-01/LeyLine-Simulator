import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readCalculationData } from '../catalog/catalog-data.mjs';
import { readContentSource } from '../catalog/content-source.mjs';
import { OUTPUT_ROOT, ROOT, SLOT_ORDER, portable, stripRichTags } from './anime-game-data-text.mjs';

const MAIN_PROPS = {
  hp: 'HP', hpPercent: 'HP_PERCENT', attack: 'ATTACK', attackPercent: 'ATTACK_PERCENT',
  defense: 'DEFENSE', defensePercent: 'DEFENSE_PERCENT', critRate: 'CRITICAL',
  critDamage: 'CRITICAL_HURT', energyRecharge: 'CHARGE_EFFICIENCY', elementalMastery: 'ELEMENT_MASTERY',
  healingBonus: 'HEAL_ADD', physicalBonus: 'PHYSICAL_ADD_HURT', pyroBonus: 'FIRE_ADD_HURT',
  electroBonus: 'ELEC_ADD_HURT', hydroBonus: 'WATER_ADD_HURT', anemoBonus: 'WIND_ADD_HURT',
  geoBonus: 'ROCK_ADD_HURT', dendroBonus: 'GRASS_ADD_HURT', cryoBonus: 'ICE_ADD_HURT',
};

function verifyCanonicalTables(snapshot) {
  const counts = {};
  const diffs = [];
  const check = (family, actual, expected, field) => {
    counts[family] = (counts[family] ?? 0) + 1;
    if (!Number.isFinite(actual) || !Number.isFinite(expected) || actual !== expected) {
      diffs.push({ family, field, actual, expected });
    }
  };

  const charFiles = readdirSync(resolve(ROOT, 'src/game-data/data/characters')).filter(f => f.endsWith('.json')).sort();
  const basePropKeys = { critRate: 'critrate', critDamage: 'critdmg' };
  const innateEm = readContentSource(resolve(ROOT, 'tools/data/sources/catalog/innate-base-stats.json')).characters;

  for (const file of charFiles) {
    const ch = readCalculationData(resolve(ROOT, 'src/game-data/data/characters', file));
    const binding = snapshot.baseAndManekin.bindings[ch.id];
    const baseId = binding?.baseId ?? (/^(aether|lumine)-/.test(ch.id) ? ch.id.split('-')[0] : ch.id);
    const src = snapshot.characters[baseId].stats;
    for (const [key, value] of Object.entries(ch.attributes.base)) {
      if (key === 'elementalMastery') {
        check('character-base', value, innateEm[ch.id]?.elementalMastery ?? 0, `${ch.id}/base/elementalMastery`);
        continue;
      }
      check('character-base', value, src.base[basePropKeys[key] ?? key], `${ch.id}/base/${key}`);
    }
    for (const [key, values] of Object.entries(ch.progression.curves)) {
      values.slice(1).forEach((value, index) => {
        check('character-curves', value, snapshot.characterCurves[String(index + 1)][src.curve[key]], `${ch.id}/curves/${key}/${index + 1}`);
      });
    }
    ch.progression.promotion.forEach((row, index) => {
      for (const [key, value] of Object.entries(row)) {
        check('character-promotion', value, src.promotion[index][key === 'maxLevel' ? 'maxlevel' : key], `${ch.id}/promotion/${index}/${key}`);
      }
    });
    ch.talents.forEach((talent, index) => {
      const slot = `combat${index + 1}`;
      const talentTable = snapshot.talentParams[ch.id]?.[slot] ?? snapshot.talentParams[baseId]?.[slot];
      for (const parameter of talent.parameters) {
        parameter.values.forEach((value, levelIndex) => {
          check('talent-parameters', value, talentTable?.[parameter.id]?.[levelIndex], `${talent.id}/${parameter.id}/${levelIndex + 1}`);
        });
      }
    });
  }

  for (const file of readdirSync(resolve(ROOT, 'src/game-data/data/weapons')).filter(f => f.endsWith('.json')).sort()) {
    const w = readContentSource(resolve(ROOT, 'src/game-data/data/weapons', file));
    const src = snapshot.weapons[w.id]?.stats;
    if (!src) { diffs.push({ family: 'weapon-missing', field: w.id }); continue; }
    check('weapon-base', w.baseAttack, src.base.attack, `${w.id}/attack`);
    check('weapon-base', w.baseStat, src.base.specialized, `${w.id}/specialized`);
    for (const [key, srcKey] of [['attackCurve', 'attack'], ['statCurve', 'specialized']]) {
      w[key].slice(1).forEach((value, index) => {
        if (src.curve[srcKey]) check('weapon-curves', value, snapshot.weaponCurves[String(index + 1)][src.curve[srcKey]], `${w.id}/${key}/${index + 1}`);
      });
    }
    w.promotion.forEach((value, index) => check('weapon-promotion', value, src.promotion[index].attack, `${w.id}/promotion/${index}`));
  }

  const rolls = readContentSource(resolve(ROOT, 'src/game-data/data/tables/artifact-rolls.json')).affixes;
  for (const [id, item] of Object.entries(rolls)) {
    check('artifact-affixes', item.value, snapshot.reliquary.affixes[id]?.propValue, id);
  }
  const mainTable = readContentSource(resolve(ROOT, 'src/game-data/data/tables/artifact-main.json'));
  for (const [rarity, table] of Object.entries(mainTable)) {
    for (const [stat, values] of Object.entries(table)) {
      values.forEach((value, level) => {
        const row = snapshot.reliquary.mainLevels[`${rarity}/${level + 1}`];
        const expected = row?.addProps.find(prop => prop.propType === `FIGHT_PROP_${MAIN_PROPS[stat]}`)?.value;
        check('artifact-main', value, expected, `${rarity}/${stat}/${level}`);
      });
    }
  }
  for (const file of readdirSync(resolve(ROOT, 'src/game-data/data/artifact-sets')).filter(f => f.endsWith('.json')).sort()) {
    const s = readContentSource(resolve(ROOT, 'src/game-data/data/artifact-sets', file));
    const src = snapshot.sets[s.id];
    check('artifact-set-rarities', s.rarities.length, src?.rarityList.length, `${s.id}/rarities/length`);
    s.rarities.forEach((r, idx) => check('artifact-set-rarities', r, src?.rarityList[idx], `${s.id}/rarities/${idx}`));
    check('artifact-set-slots', s.slots.length, src?.slots.length, `${s.id}/slots/length`);
    for (const slot of SLOT_ORDER) {
      check('artifact-set-slots', Number(s.slots.includes(slot)), Number(src?.slots.includes(slot)), `${s.id}/slots/${slot}`);
    }
  }
  const reactionLevels = readContentSource(resolve(ROOT, 'src/game-data/data/calculation/reactions.json')).rules.levelMultipliers;
  reactionLevels.forEach((value, level) => {
    if (level > 0) check('reaction-levels', value, snapshot.elementCoeff[level], `reaction-level/${level}`);
  });
  return { counts, diffs };
}

function verifyEnkaIds(snapshot) {
  const enkaCatalog = readContentSource(resolve(ROOT, 'src/game-data/data/tables/enka-catalog.json'));
  const enkaDiffs = [];
  for (const [key, entry] of Object.entries(enkaCatalog.characters)) {
    const got = snapshot.enkaIds[key];
    const restrictedUnHyphenated = !key.includes('-') && ['aether', 'lumine', 'manekin', 'manekina'].includes(entry.id);
    if (!got || got.id !== entry.id) {
      enkaDiffs.push({ key, issue: 'missing/id mismatch', got, entry });
      continue;
    }
    if (!restrictedUnHyphenated && JSON.stringify(got.skills) !== JSON.stringify(entry.skills)) {
      enkaDiffs.push({ key, id: entry.id, got: got.skills, expected: entry.skills });
    }
  }
  return enkaDiffs;
}

function verifyLegacyGenshinDb(snapshot) {
  const weaponTextDiffs = [];
  const setTextDiffs = [];
  const fullTextDiffs = [];
  const talentParamDiffs = [];
  const enDiffs = [];

  const oldWeaponsPath = resolve(ROOT, 'tools/data/sources/catalog/genshin-db/weapons.json');
  const oldSetsPath = resolve(ROOT, 'tools/data/sources/catalog/genshin-db/sets.json');
  const oldTalentsPath = resolve(ROOT, 'tools/data/sources/genshin-db/8e5badd60b5d894284ccc927a56c9683529d2592/stats/talents.json');
  const oldTextDir = resolve(ROOT, 'tools/data/sources/genshin-db/8e5badd60b5d894284ccc927a56c9683529d2592/ChineseSimplified');
  const oldEnAdvPath = resolve(ROOT, 'tools/data/sources/genshin-db/8e5badd60b5d894284ccc927a56c9683529d2592/English/artifacts/adventurer.json');

  if (existsSync(oldWeaponsPath) && existsSync(oldSetsPath)) {
    const oldWeapons = readContentSource(oldWeaponsPath);
    for (const [id, oldEntry] of Object.entries(oldWeapons)) {
      const nw = snapshot.weapons[id];
      if (!nw) { weaponTextDiffs.push({ id, issue: 'missing' }); continue; }
      for (let r = 1; r <= 5; r++) {
        const k = `r${r}`;
        if (!oldEntry.metadata[k]) continue;
        if (JSON.stringify(nw.metadata[k]?.values) !== JSON.stringify(oldEntry.metadata[k].values)) {
          weaponTextDiffs.push({ id, rank: k, got: nw.metadata[k]?.values, expected: oldEntry.metadata[k].values });
        }
        if (nw.metadata[k]?.description !== oldEntry.metadata[k].description) {
          weaponTextDiffs.push({ id, rank: `${k}.description`, got: nw.metadata[k]?.description, expected: oldEntry.metadata[k].description });
        }
      }
    }
    const oldSets = readContentSource(oldSetsPath);
    for (const [id, oldEntry] of Object.entries(oldSets)) {
      const ns = snapshot.sets[id];
      for (const k of ['name', 'effect1Pc', 'effect2Pc', 'effect4Pc']) {
        if (oldEntry[k] !== undefined && ns?.[k] !== oldEntry[k]) {
          setTextDiffs.push({ id, field: k, got: ns?.[k], expected: oldEntry[k] });
        }
      }
    }
  }
  if (existsSync(oldTextDir)) {
    for (const group of ['talents', 'constellations']) {
      const newGroup = group === 'talents' ? snapshot.talentTexts : snapshot.constellationTexts;
      for (const file of readdirSync(resolve(oldTextDir, group)).filter(f => f.endsWith('.json')).sort()) {
        const id = file.slice(0, -5);
        const oldDoc = readContentSource(resolve(oldTextDir, group, file));
        const newDoc = newGroup[id];
        if (!newDoc) { fullTextDiffs.push({ group, id, issue: 'missing' }); continue; }
        for (const [slotKey, oldSlot] of Object.entries(oldDoc)) {
          if (['id', 'name', 'costs', 'version'].includes(slotKey)) continue;
          const newSlot = newDoc[slotKey];
          if (!newSlot) { fullTextDiffs.push({ group, id, slot: slotKey, issue: 'missing slot' }); continue; }
          const cleanOld = (oldSlot.description ?? '').replaceAll('**', '');
          const cleanNew = stripRichTags(newSlot.description ?? '').trim();
          if (cleanNew !== cleanOld) fullTextDiffs.push({ group, id, slot: `${slotKey}.description`, got: cleanNew, expected: cleanOld });
          if (oldSlot.attributes?.labels && JSON.stringify(newSlot.attributes?.labels) !== JSON.stringify(oldSlot.attributes.labels)) {
            fullTextDiffs.push({ group, id, slot: `${slotKey}.labels`, got: newSlot.attributes?.labels, expected: oldSlot.attributes.labels });
          }
        }
      }
    }
  }
  if (existsSync(oldTalentsPath)) {
    const oldTalents = readContentSource(oldTalentsPath);
    for (const [key, slots] of Object.entries(oldTalents)) {
      const newSlots = snapshot.talentParams[key];
      if (!newSlots) { talentParamDiffs.push({ key, issue: 'missing' }); continue; }
      for (const [slot, params] of Object.entries(slots)) {
        for (const [param, arr] of Object.entries(params)) {
          if (JSON.stringify(newSlots[slot]?.[param]) !== JSON.stringify(arr)) talentParamDiffs.push({ key, slot, param });
        }
      }
    }
  }
  if (existsSync(oldEnAdvPath)) {
    const oldEnAdv = readContentSource(oldEnAdvPath);
    const oldEnIfa = readContentSource(resolve(ROOT, 'tools/data/sources/genshin-db/8e5badd60b5d894284ccc927a56c9683529d2592/English/talents/ifa.json'));
    const oldEnVaresa = readContentSource(resolve(ROOT, 'tools/data/sources/genshin-db/8e5badd60b5d894284ccc927a56c9683529d2592/English/talents/varesa.json'));
    if (snapshot.englishExcerpts.sets.adventurer.effect4Pc !== oldEnAdv.effect4Pc) {
      enDiffs.push({ key: 'adventurer.effect4Pc', got: snapshot.englishExcerpts.sets.adventurer.effect4Pc, expected: oldEnAdv.effect4Pc });
    }
    for (const [id, oldDoc] of [['ifa', oldEnIfa], ['varesa', oldEnVaresa]]) {
      for (const slot of ['combat1', 'combat2', 'combat3', 'passive1', 'passive2']) {
        const cleanOld = oldDoc[slot].description.replaceAll('**', '');
        const cleanNew = stripRichTags(snapshot.englishExcerpts.talents[id][slot]?.description ?? '').trim();
        if (cleanNew !== cleanOld) enDiffs.push({ key: `${id}.${slot}`, got: cleanNew, expected: cleanOld });
      }
    }
  }
  return { weaponTextDiffs, setTextDiffs, fullTextDiffs, talentParamDiffs, enDiffs };
}

export function verifyNormalizedSnapshot(snapshot) {
  const { counts, diffs } = verifyCanonicalTables(snapshot);
  const enkaDiffs = verifyEnkaIds(snapshot);
  const { weaponTextDiffs, setTextDiffs, fullTextDiffs, talentParamDiffs, enDiffs } = verifyLegacyGenshinDb(snapshot);

  let totalFiles = 0;
  let totalBytes = 0;
  const walkStats = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walkStats(full);
      else { totalFiles++; totalBytes += readFileSync(full).length; }
    }
  };
  walkStats(OUTPUT_ROOT);

  return {
    outputRoot: portable(OUTPUT_ROOT),
    totalFiles,
    totalBytes,
    comparedValues: counts,
    numericDiffCount: diffs.length,
    numericDiffSample: diffs.slice(0, 10),
    enkaDiffCount: enkaDiffs.length,
    enkaDiffSample: enkaDiffs.slice(0, 10),
    weaponTextDiffCount: weaponTextDiffs.length,
    weaponTextDiffSample: weaponTextDiffs.slice(0, 10),
    setTextDiffCount: setTextDiffs.length,
    setTextDiffSample: setTextDiffs.slice(0, 10),
    fullTextDiffCount: fullTextDiffs.length,
    fullTextDiffSample: fullTextDiffs.slice(0, 10),
    talentParamDiffCount: talentParamDiffs.length,
    talentParamDiffSample: talentParamDiffs.slice(0, 10),
    enDiffCount: enDiffs.length,
    enDiffSample: enDiffs,
  };
}
