import { resolve } from 'node:path';
import { readContentSource } from '../catalog/content-source.mjs';
import { buildTalentTextRecord } from './anime-game-data-characters.mjs';
import { EQUIP_TO_SLOT, ROOT, SLOT_ORDER, cleanInlineText, normalizeNewlines } from './anime-game-data-text.mjs';

export function buildCurveTable(rows) {
  const result = {};
  for (const row of rows) {
    const levelEntry = {};
    for (const info of row.curveInfos) {
      levelEntry[info.type] = info.value;
    }
    result[String(row.level)] = levelEntry;
  }
  return result;
}

export function extractWeapons(tables) {
  const { enkaCatalog, equipmentData, textChs } = tables;
  const { weaponById, weaponPromotes, equipAffixById } = equipmentData;
  const weaponsOut = {};
  const weaponPairs = Object.entries(enkaCatalog.weapons)
    .map(([wid, id]) => [id, Number(wid)])
    .sort(([a], [b]) => a.localeCompare(b, 'en'));
  for (const [id, weaponId] of weaponPairs) {
    const weapon = weaponById.get(weaponId);
    if (!weapon) throw new Error(`Missing WeaponExcelConfigData row ${weaponId} for ${id}`);
    const baseAttackProp = weapon.weaponProp.find(p => p.propType === 'FIGHT_PROP_BASE_ATTACK');
    const specProp = weapon.weaponProp.find(p => p.propType !== 'FIGHT_PROP_BASE_ATTACK');
    const promotes = weaponPromotes.get(weapon.weaponPromoteId) ?? [];
    const promotion = promotes.map(row => ({
      maxlevel: row.unlockMaxLevel,
      attack: row.addProps.find(p => p.propType === 'FIGHT_PROP_BASE_ATTACK')?.value ?? 0,
    }));
    const meta = {
      id: weapon.id,
      name: cleanInlineText(textChs(weapon.nameTextMapHash)),
      weaponType: weapon.weaponType,
      rarity: weapon.rankLevel,
      iconName: weapon.icon,
      awakenIconName: weapon.awakenIcon,
    };
    const affixId = weapon.skillAffix?.[0];
    if (affixId) {
      const rows = equipAffixById.get(affixId) ?? [];
      rows.slice(0, 5).forEach((row, index) => {
        const raw = normalizeNewlines(textChs(row.descTextMapHash));
        const values = [...raw.matchAll(/<color=#[0-9A-Fa-f]+>([^<]+)<\/color>/g)]
          .map(match => match[1])
          .filter(value => /\d/.test(value));
        meta[`r${index + 1}`] = {
          description: cleanInlineText(raw),
          values,
        };
      });
    }
    weaponsOut[id] = {
      metadata: meta,
      stats: {
        base: {
          attack: baseAttackProp?.initValue ?? 0,
          specialized: specProp?.initValue ?? 0,
        },
        curve: {
          attack: baseAttackProp?.type,
          ...(specProp?.type ? { specialized: specProp.type } : {}),
        },
        ...(specProp?.propType ? { specialized: specProp.propType } : {}),
        promotion,
      },
    };
  }
  return weaponsOut;
}

export function extractArtifactSets(tables) {
  const { enkaCatalog, equipmentData, textChs } = tables;
  const { setById, relicById, codexRarities, equipAffixById } = equipmentData;
  const canonSetMeta = id => readContentSource(resolve(ROOT, `src/game-data/data/artifact-sets/${id}.json`));
  const setsOut = {};
  const setPairs = Object.entries(enkaCatalog.sets)
    .map(([sid, id]) => [id, Number(sid)])
    .sort(([a], [b]) => a.localeCompare(b, 'en'));
  for (const [id, setId] of setPairs) {
    const row = setById.get(setId);
    if (!row) throw new Error(`Missing ReliquarySetExcelConfigData row ${setId} for ${id}`);
    const canon = canonSetMeta(id);
    const rarities = codexRarities.get(setId);
    if (!rarities?.length) throw new Error(`Missing ReliquaryCodexExcelConfigData rarities for ${id} (${setId})`);
    const slots = [];
    const icons = {};
    for (const relicId of row.containsList ?? []) {
      const relic = relicById.get(relicId);
      const slot = EQUIP_TO_SLOT[relic?.equipType];
      if (!slot) continue;
      if (!slots.includes(slot)) slots.push(slot);
      icons[slot] = relic.icon;
    }
    slots.sort((a, b) => SLOT_ORDER.indexOf(a) - SLOT_ORDER.indexOf(b));
    const entry = {
      id: row.setId,
      rarityList: rarities,
      slots,
      name: cleanInlineText(textChs(equipAffixById.get(row.equipAffixId)?.[0]?.nameTextMapHash) || canon.name),
      icons,
    };
    const affixes = equipAffixById.get(row.equipAffixId) ?? [];
    row.setNeedNum.forEach((needCount, index) => {
      const affix = affixes[index];
      if (affix) entry[`effect${needCount}Pc`] = cleanInlineText(textChs(affix.descTextMapHash));
    });
    setsOut[id] = entry;
  }
  return setsOut;
}

export function extractTablesAndExcerpts(tables) {
  const { loadRaw, textEn, characterData, equipmentData } = tables;
  const { depotById, skillById, proudByGroup } = characterData;
  const { setById, equipAffixById } = equipmentData;
  const characterCurves = buildCurveTable(loadRaw('ExcelBinOutput/AvatarCurveExcelConfigData.json'));
  const weaponCurves = buildCurveTable(loadRaw('ExcelBinOutput/WeaponCurveExcelConfigData.json'));

  const reliquaryAffixes = {};
  for (const row of loadRaw('ExcelBinOutput/ReliquaryAffixExcelConfigData.json')) {
    reliquaryAffixes[String(row.id)] = {
      id: row.id, depotId: row.depotId, groupId: row.groupId,
      propType: row.propType, propValue: row.propValue,
    };
  }
  const reliquaryMainLevels = {};
  for (const row of loadRaw('ExcelBinOutput/ReliquaryLevelExcelConfigData.json')) {
    if (!Number.isInteger(row.rank)) continue;
    reliquaryMainLevels[`${row.rank}/${row.level}`] = {
      rank: row.rank, level: row.level, addProps: row.addProps,
    };
  }
  const elementCoeff = loadRaw('ExcelBinOutput/ElementCoeffExcelConfigData.json')
    .slice(0, 101)
    .map(row => row.playerElementLevelCo);

  const adventurerRow = setById.get(10010);
  const adventurerAffixes = equipAffixById.get(adventurerRow.equipAffixId) ?? [];
  const englishExcerpts = {
    sets: {
      adventurer: {
        id: 10010,
        name: cleanInlineText(textEn(adventurerAffixes[0]?.nameTextMapHash)),
        effect2Pc: cleanInlineText(textEn(adventurerAffixes[0]?.descTextMapHash)),
        effect4Pc: cleanInlineText(textEn(adventurerAffixes[1]?.descTextMapHash)),
      },
    },
    talents: {
      ifa: buildTalentTextRecord(11301, 'Ifa', depotById.get(11301), skillById, proudByGroup, textEn),
      varesa: buildTalentTextRecord(11101, 'Varesa', depotById.get(11101), skillById, proudByGroup, textEn),
    },
  };

  return {
    characterCurves,
    weaponCurves,
    reliquary: { affixes: reliquaryAffixes, mainLevels: reliquaryMainLevels },
    elementCoeff,
    englishExcerpts,
  };
}
