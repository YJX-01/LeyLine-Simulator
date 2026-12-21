import { resolve } from 'node:path';
import { readContentSource } from '../catalog/content-source.mjs';
import {
  BASE_STAT_PROPS,
  CURVE_STAT_NAMES,
  MANEKIN_DEPOT_ELEMENTS,
  REGION_BY_ASSOC,
  ROOT,
  TRAVELER_DEPOT_ELEMENTS,
  cleanInlineText,
  splitFlavorAndDescription,
  stripRichTags,
} from './anime-game-data-text.mjs';

export function buildTalentParamsForDepot(depot, skillById, proudByGroup, { keepZeroParams = false } = {}) {
  const slots = [
    ['combat1', depot.skills?.[0]],
    ['combat2', depot.skills?.[1]],
    ...(depot.skills?.[2] ? [['combatsp', depot.skills[2]]] : []),
    ...(depot.skills?.[3] ? [['combatju', depot.skills[3]]] : []),
    ['combat3', depot.energySkill],
  ];
  const params = {};
  const names = {};
  for (const [slotKey, skillId] of slots) {
    if (!skillId) continue;
    const skill = skillById.get(skillId);
    if (!skill?.proudSkillGroupId) continue;
    const rows = proudByGroup.get(skill.proudSkillGroupId);
    if (!rows?.length) continue;
    const count = rows[0].paramList.length;
    const slotParams = {};
    for (let index = 0; index < count; index++) {
      const series = rows.map(row => row.paramList[index]);
      if (!keepZeroParams && series.every(value => value === 0)) continue;
      slotParams[`param${index + 1}`] = series;
    }
    params[slotKey] = slotParams;
    names[slotKey] = skill.nameTextMapHash;
  }
  return { params, names };
}

export function buildTalentTextRecord(id, name, depot, skillById, proudByGroup, textMap, options = {}) {
  const record = { id, name };
  const combatSlots = [
    ['combat1', depot.skills?.[0]],
    ['combat2', depot.skills?.[1]],
  ];
  if (depot.skills?.[2]) combatSlots.push(['combatsp', depot.skills[2]]);
  if (depot.skills?.[3]) combatSlots.push(['combatju', depot.skills[3]]);
  if (depot.energySkill) combatSlots.push(['combat3', depot.energySkill]);
  for (const [slotKey, skillId] of combatSlots) {
    if (!skillId) continue;
    const skill = skillById.get(skillId);
    if (!skill) continue;
    const rawDesc = textMap(skill.descTextMapHash);
    const { description, flavorText } = splitFlavorAndDescription(rawDesc);
    const labels = [];
    if (skill.proudSkillGroupId) {
      const firstLevel = proudByGroup.get(skill.proudSkillGroupId)?.[0];
      for (const hash of firstLevel?.paramDescList ?? []) {
        const line = cleanInlineText(textMap(hash));
        if (line) labels.push(line);
      }
    }
    record[slotKey] = {
      name: cleanInlineText(textMap(skill.nameTextMapHash)),
      description,
      ...(flavorText ? { flavorText } : {}),
      icon: skill.skillIcon ?? '',
      attributes: { labels },
    };
  }

  let passiveIndex = 0;
  for (const item of depot.inherentProudSkillOpens ?? []) {
    if (!item?.proudSkillGroupId) continue;
    const row = proudByGroup.get(item.proudSkillGroupId)?.[0];
    if (!row || row.isHideLifeProudSkill) continue;
    passiveIndex++;
    const rawDesc = textMap(row.descTextMapHash);
    const { description, flavorText } = splitFlavorAndDescription(rawDesc);
    if (!options.includeEmptyPassives && !stripRichTags(description) && !cleanInlineText(textMap(row.nameTextMapHash))) continue;
    record[`passive${passiveIndex}`] = {
      name: cleanInlineText(textMap(row.nameTextMapHash)),
      description,
      ...(flavorText ? { flavorText } : {}),
      icon: row.icon ?? '',
    };
  }
  return record;
}

export function buildConstellationTextRecord(id, name, depot, talentById, textMap) {
  const record = { id, name };
  (depot.talents ?? []).forEach((talentId, index) => {
    if (!talentId) return;
    const talent = talentById.get(talentId);
    if (!talent) return;
    const rawDesc = textMap(talent.descTextMapHash);
    const { description } = splitFlavorAndDescription(rawDesc);
    record[`c${index + 1}`] = {
      name: cleanInlineText(textMap(talent.nameTextMapHash)),
      description,
      icon: talent.icon ?? '',
    };
  });
  return record;
}

function extractBaseCharacters(enkaCatalog, tables) {
  const { characterData, textChs } = tables;
  const { avatarById, avatarPromotes, depotById, skillById, talentById, proudByGroup, fetterByAvatarId } = characterData;
  const canonCharMeta = id => readContentSource(resolve(ROOT, `src/game-data/data/characters/${id}.json`));
  const baseCharacters = {};
  const enkaCharacters = {};
  const talentParams = {};
  const talentTexts = {};
  const constellationTexts = {};

  const baseIdPairs = [];
  for (const [key, entry] of Object.entries(enkaCatalog.characters)) {
    const [avatarIdText, depotIdText] = key.split('-');
    const avatarId = Number(avatarIdText);
    const avatar = avatarById.get(avatarId);
    if (!avatar) throw new Error(`Missing AvatarExcelConfigData row for ${key} (${entry.id})`);
    const depotId = depotIdText ? Number(depotIdText) : avatar.skillDepotId;
    const depot = depotById.get(depotId);
    if (!depot) throw new Error(`Missing AvatarSkillDepotExcelConfigData row ${depotId} for ${key} (${entry.id})`);
    const combatSkills = [depot.skills?.[0], depot.skills?.[1], depot.energySkill]
      .filter(skillId => Number.isInteger(skillId) && skillId > 0);
    const element = TRAVELER_DEPOT_ELEMENTS.get(depotId) ?? MANEKIN_DEPOT_ELEMENTS.get(depotId);
    enkaCharacters[key] = {
      id: entry.id,
      ...(depotIdText || entry.skillDepotId !== undefined ? { skillDepotId: depotId } : {}),
      ...(element && element !== 'physical' ? { element } : {}),
      skills: combatSkills,
    };
    if (!key.includes('-')) baseIdPairs.push([entry.id, avatarId]);
  }

  baseIdPairs.sort(([left], [right]) => left.localeCompare(right, 'en'));
  for (const [id, avatarId] of baseIdPairs) {
    const avatar = avatarById.get(avatarId);
    const depot = depotById.get(avatar.skillDepotId);
    const fetter = fetterByAvatarId.get(avatarId);
    const canon = canonCharMeta(id);
    const curves = {};
    for (const prop of avatar.propGrowCurves) {
      const short = CURVE_STAT_NAMES[prop.type];
      if (short) curves[short] = prop.growCurve;
    }
    const promotes = avatarPromotes.get(avatar.avatarPromoteId) ?? [];
    const specializedProp = promotes.at(-1)?.addProps.find(prop => !BASE_STAT_PROPS.has(prop.propType))?.propType;
    const promotion = promotes.map(row => {
      const prop = type => row.addProps.find(item => item.propType === type)?.value ?? 0;
      return {
        maxlevel: row.unlockMaxLevel,
        hp: prop('FIGHT_PROP_BASE_HP'),
        attack: prop('FIGHT_PROP_BASE_ATTACK'),
        defense: prop('FIGHT_PROP_BASE_DEFENSE'),
        specialized: specializedProp ? prop(specializedProp) : 0,
      };
    });
    const isRestrictedBase = ['aether', 'lumine', 'manekin', 'manekina'].includes(id);
    const { params, names } = isRestrictedBase ? { params: {}, names: {} } : buildTalentParamsForDepot(depot, skillById, proudByGroup);
    const localizedNames = Object.fromEntries(Object.entries(names).map(([slot, hash]) => [slot, cleanInlineText(textChs(hash))]));
    const rarity = avatar.qualityType === 'QUALITY_ORANGE' || avatar.qualityType === 'QUALITY_ORANGE_SP' ? 5 : 4;
    const region = fetter ? (REGION_BY_ASSOC[fetter.avatarAssocType] ?? '') : '';
    const title = fetter ? cleanInlineText(textChs(fetter.avatarTitleTextMapHash)) : '';
    const displayName = id === 'aether' || id === 'lumine' ? canon.identity.name : cleanInlineText(textChs(avatar.nameTextMapHash));
    const description = cleanInlineText(textChs(avatar.descTextMapHash));
    const elementType = canon.identity.element === 'physical' ? 'ELEMENT_NONE' : `ELEMENT_${canon.identity.element.toUpperCase()}`;
    baseCharacters[id] = {
      metadata: {
        id: avatar.id, name: displayName, title, description, elementType,
        weaponType: avatar.weaponType, rarity, region,
        iconName: avatar.iconName, sideIconName: avatar.sideIconName,
      },
      stats: {
        base: {
          hp: avatar.hpBase, attack: avatar.attackBase, defense: avatar.defenseBase,
          critrate: avatar.critical, critdmg: avatar.criticalHurt,
        },
        curve: curves,
        specialized: specializedProp ?? '',
        promotion,
      },
      talents: params,
      names: localizedNames,
    };
    if (!isRestrictedBase) {
      talentParams[id] = params;
      talentTexts[id] = buildTalentTextRecord(depot.id, displayName, depot, skillById, proudByGroup, textChs);
      constellationTexts[id] = buildConstellationTextRecord(depot.id, displayName, depot, talentById, textChs);
    }
  }
  return { baseCharacters, enkaCharacters, talentParams, talentTexts, constellationTexts };
}

function extractBaseAndManekin(tables, talentParams) {
  const { characterData, textChs } = tables;
  const { depotById, skillById, proudByGroup } = characterData;
  const bindings = {};
  const recordedDepotIds = new Set();
  const recordedSkillIds = new Set();
  const recordedTextHashes = new Set();

  const registerDepotAndSkills = depotId => {
    const depot = depotById.get(depotId);
    if (!depot) throw new Error(`Missing depot ${depotId}`);
    recordedDepotIds.add(depotId);
    for (const skillId of [...(depot.skills ?? []), depot.energySkill].filter(n => Number.isInteger(n) && n > 0)) {
      recordedSkillIds.add(skillId);
      const skill = skillById.get(skillId);
      if (skill) {
        recordedTextHashes.add(skill.nameTextMapHash);
        recordedTextHashes.add(skill.descTextMapHash);
        const firstProud = proudByGroup.get(skill.proudSkillGroupId)?.[0];
        if (firstProud) {
          for (const hash of firstProud.paramDescList ?? []) {
            if (hash) recordedTextHashes.add(hash);
          }
        }
      }
    }
    for (const item of depot.inherentProudSkillOpens ?? []) {
      if (!item?.proudSkillGroupId) continue;
      const row = proudByGroup.get(item.proudSkillGroupId)?.[0];
      if (row) {
        recordedTextHashes.add(row.nameTextMapHash);
        recordedTextHashes.add(row.descTextMapHash);
      }
    }
  };

  for (const [id, depotId] of [['aether', 501], ['lumine', 701], ['manekin', 11701], ['manekina', 11801]]) {
    const depot = depotById.get(depotId);
    bindings[id] = { baseId: id, element: 'physical', skillDepotId: depotId };
    talentParams[id] = buildTalentParamsForDepot(depot, skillById, proudByGroup, { keepZeroParams: true }).params;
    registerDepotAndSkills(depotId);
  }
  for (const [depotId, element] of MANEKIN_DEPOT_ELEMENTS.entries()) {
    if (element === 'physical') continue;
    const baseId = depotId < 11800 ? 'manekin' : 'manekina';
    const id = `${baseId}-${element}`;
    const depot = depotById.get(depotId);
    bindings[id] = { baseId, element, skillDepotId: depotId };
    talentParams[id] = buildTalentParamsForDepot(depot, skillById, proudByGroup, { keepZeroParams: true }).params;
    registerDepotAndSkills(depotId);
  }
  for (const depotId of [504, 704]) registerDepotAndSkills(depotId);

  const skillDepots = Object.fromEntries(
    [...recordedDepotIds].sort((a, b) => a - b).map(id => {
      const d = depotById.get(id);
      const passives = (d.inherentProudSkillOpens ?? [])
        .filter(item => item?.proudSkillGroupId)
        .map(item => {
          const row = proudByGroup.get(item.proudSkillGroupId)?.[0];
          return row && !row.isHideLifeProudSkill ? {
            proudSkillGroupId: item.proudSkillGroupId,
            ...(item.needAvatarPromoteLevel !== undefined ? { needAvatarPromoteLevel: item.needAvatarPromoteLevel } : {}),
            nameTextMapHash: row.nameTextMapHash,
            descTextMapHash: row.descTextMapHash,
            icon: row.icon ?? '',
          } : null;
        })
        .filter(Boolean);
      return [String(id), {
        id: d.id, energySkill: d.energySkill ?? 0, skills: d.skills ?? [],
        inherentProudSkillOpens: d.inherentProudSkillOpens ?? [], passives, talents: d.talents ?? [],
      }];
    }),
  );
  const skills = Object.fromEntries(
    [...recordedSkillIds].sort((a, b) => a - b).map(id => {
      const s = skillById.get(id);
      const firstProud = s.proudSkillGroupId ? proudByGroup.get(s.proudSkillGroupId)?.[0] : undefined;
      return [String(id), {
        id: s.id, nameTextMapHash: s.nameTextMapHash, descTextMapHash: s.descTextMapHash,
        proudSkillGroupId: s.proudSkillGroupId, skillIcon: s.skillIcon ?? '',
        ...(firstProud?.paramDescList ? { paramDescList: firstProud.paramDescList } : {}),
      }];
    }),
  );
  const textMap = {};
  for (const hash of [...recordedTextHashes].filter(Boolean).sort((a, b) => a - b)) {
    const text = textChs(hash);
    if (text) textMap[String(hash)] = text;
  }

  const travelerNormalUnits = { textEntries: [], bindings: [] };
  for (const [id, depotId, indices] of [
    ['aether', 501, [[1, 0], [4, 3], [6, 5], [7, 5], [9, 7]]],
    ['lumine', 701, [[1, 0], [6, 5], [7, 5], [9, 7]]],
  ]) {
    const depot = depotById.get(depotId);
    const skill = skillById.get(depot.skills[0]);
    const proud = proudByGroup.get(skill.proudSkillGroupId)[0];
    const seenDesc = new Set();
    for (const [paramNum, descIdx] of indices) {
      const hash = proud.paramDescList[descIdx];
      const text = textChs(hash);
      if (!text) throw new Error(`Missing traveler normal paramDesc hash ${hash} for ${id}`);
      if (!seenDesc.has(descIdx)) {
        seenDesc.add(descIdx);
        travelerNormalUnits.textEntries.push({
          characterId: id, sourceTextKey: String(hash), text, sourceDescriptionIndex: descIdx,
        });
      }
      travelerNormalUnits.bindings.push({
        file: `src/game-data/data/characters/${id}.json`,
        parameter: `param${paramNum}`, unit: 'ratio', sourceTextKey: String(hash),
      });
    }
  }
  return { bindings, skillDepots, skills, textMap, travelerNormalUnits };
}

export function extractCharactersAndDepots(tables) {
  const { enkaCatalog, characterData, textChs } = tables;
  const { depotById, skillById, talentById, proudByGroup } = characterData;
  const extracted = extractBaseCharacters(enkaCatalog, tables);
  const elementLabels = { pyro: '火', hydro: '水', anemo: '风', cryo: '冰', geo: '岩', electro: '雷', dendro: '草' };
  for (const element of ['pyro', 'hydro', 'anemo', 'cryo', 'geo', 'electro', 'dendro']) {
    const aetherDepotId = [...TRAVELER_DEPOT_ELEMENTS.entries()].find(([did, el]) => did < 600 && el === element)?.[0];
    const lumineDepotId = [...TRAVELER_DEPOT_ELEMENTS.entries()].find(([did, el]) => did > 600 && el === element)?.[0];
    if (!aetherDepotId || !lumineDepotId) throw new Error(`Missing traveler depot for ${element}`);
    const travelerKey = `traveler${element}`;
    const lumineDepot = depotById.get(lumineDepotId);
    const aetherDepot = depotById.get(aetherDepotId);
    extracted.talentParams[travelerKey] = buildTalentParamsForDepot(lumineDepot, skillById, proudByGroup).params;
    extracted.talentParams[`lumine-${element}`] = extracted.talentParams[travelerKey];
    extracted.talentParams[`aether-${element}`] = buildTalentParamsForDepot(aetherDepot, skillById, proudByGroup).params;
    const travelerLabel = `旅行者（${elementLabels[element]}）`;
    extracted.talentTexts[travelerKey] = buildTalentTextRecord(lumineDepotId, travelerLabel, lumineDepot, skillById, proudByGroup, textChs);
    extracted.constellationTexts[travelerKey] = buildConstellationTextRecord(lumineDepotId, travelerLabel, lumineDepot, talentById, textChs);
  }
  const baseAndManekin = extractBaseAndManekin(tables, extracted.talentParams);
  return { ...extracted, baseAndManekin };
}
