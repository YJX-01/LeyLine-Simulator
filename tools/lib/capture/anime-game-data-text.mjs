import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const DEFAULT_REVISION = 'bd35e243fa436f141f015cf221a6e19d0c34b7ca';
export const REPO_URL = 'https://github.com/DimbreathBot/AnimeGameData';
export const OUTPUT_ROOT = resolve(ROOT, 'tools/data/sources/anime-game-data');

export const RAW_FILES = [
  'ExcelBinOutput/AvatarExcelConfigData.json',
  'ExcelBinOutput/AvatarCurveExcelConfigData.json',
  'ExcelBinOutput/AvatarPromoteExcelConfigData.json',
  'ExcelBinOutput/AvatarSkillDepotExcelConfigData.json',
  'ExcelBinOutput/AvatarSkillExcelConfigData.json',
  'ExcelBinOutput/AvatarTalentExcelConfigData.json',
  'ExcelBinOutput/FetterInfoExcelConfigData.json',
  'ExcelBinOutput/ProudSkillExcelConfigData.json',
  'ExcelBinOutput/WeaponExcelConfigData.json',
  'ExcelBinOutput/WeaponCurveExcelConfigData.json',
  'ExcelBinOutput/WeaponPromoteExcelConfigData.json',
  'ExcelBinOutput/EquipAffixExcelConfigData.json',
  'ExcelBinOutput/ReliquarySetExcelConfigData.json',
  'ExcelBinOutput/ReliquaryCodexExcelConfigData.json',
  'ExcelBinOutput/ReliquaryExcelConfigData.json',
  'ExcelBinOutput/ReliquaryAffixExcelConfigData.json',
  'ExcelBinOutput/ReliquaryLevelExcelConfigData.json',
  'ExcelBinOutput/ElementCoeffExcelConfigData.json',
  'TextMap/TextMapCHS.json',
  'TextMap/TextMap_MediumCHS.json',
  'TextMap/TextMapEN.json',
  'TextMap/TextMap_MediumEN.json',
];

export const BASE_STAT_PROPS = new Set([
  'FIGHT_PROP_BASE_HP',
  'FIGHT_PROP_BASE_DEFENSE',
  'FIGHT_PROP_BASE_ATTACK',
]);

export const CURVE_STAT_NAMES = {
  FIGHT_PROP_BASE_HP: 'hp',
  FIGHT_PROP_BASE_ATTACK: 'attack',
  FIGHT_PROP_BASE_DEFENSE: 'defense',
};

export const REGION_BY_ASSOC = {
  ASSOC_TYPE_MONDSTADT: '蒙德',
  ASSOC_TYPE_LIYUE: '璃月',
  ASSOC_TYPE_NODKRAI_ZIBAI: '璃月',
  ASSOC_TYPE_INAZUMA: '稻妻',
  ASSOC_TYPE_SUMERU: '须弥',
  ASSOC_TYPE_FONTAINE: '枫丹',
  ASSOC_TYPE_NATLAN: '纳塔',
  ASSOC_TYPE_NODKRAI: '挪德卡莱',
  ASSOC_TYPE_SNEZHNAYA: '至冬',
  ASSOC_TYPE_SNEZHNAYA_STAR: '至冬',
  ASSOC_TYPE_FATUI: '至冬',
};

export const SLOT_ORDER = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
export const EQUIP_TO_SLOT = {
  EQUIP_BRACER: 'flower',
  EQUIP_NECKLACE: 'plume',
  EQUIP_SHOES: 'sands',
  EQUIP_RING: 'goblet',
  EQUIP_DRESS: 'circlet',
};

export const TRAVELER_DEPOT_ELEMENTS = new Map([
  [501, 'physical'],
  [502, 'pyro'],
  [503, 'hydro'],
  [504, 'anemo'],
  [505, 'cryo'],
  [506, 'geo'],
  [507, 'electro'],
  [508, 'dendro'],
  [701, 'physical'],
  [702, 'pyro'],
  [703, 'hydro'],
  [704, 'anemo'],
  [705, 'cryo'],
  [706, 'geo'],
  [707, 'electro'],
  [708, 'dendro'],
]);

export const MANEKIN_DEPOT_ELEMENTS = new Map([
  [11701, 'physical'],
  [11702, 'pyro'],
  [11703, 'hydro'],
  [11704, 'electro'],
  [11705, 'cryo'],
  [11706, 'anemo'],
  [11707, 'geo'],
  [11708, 'dendro'],
  [11801, 'physical'],
  [11802, 'pyro'],
  [11803, 'hydro'],
  [11804, 'electro'],
  [11805, 'cryo'],
  [11806, 'anemo'],
  [11807, 'geo'],
  [11808, 'dendro'],
]);

export function portable(filePath) {
  return relative(ROOT, filePath).replaceAll('\\', '/');
}

export function normalizeNewlines(value) {
  return typeof value === 'string' ? value.replaceAll('\\n', '\n') : '';
}

export function stripRichTags(value) {
  return value
    .replace(/^#/, '')
    .replace(/\{TIMEZONE\}/g, '')
    .replace(/\{LINK#[^}]+\}|\{\/LINK\}/g, '')
    .replace(/<\/?(?:color|i)(?:=[^>]*)?>/gi, '');
}

export function splitFlavorAndDescription(raw) {
  const withNewlines = normalizeNewlines(raw);
  const flavorMatches = [...withNewlines.matchAll(/<i>([\s\S]*?)<\/i>/gi)];
  const withoutFlavorRaw = flavorMatches.length ? withNewlines.replace(/\n*<i>[\s\S]*?<\/i>\n*/gi, '\n') : withNewlines;
  const description = withoutFlavorRaw.replace(/\n{3,}/g, '\n\n').trim();
  const flavorText = flavorMatches.length
    ? flavorMatches.map(match => stripRichTags(match[1]).trim()).filter(Boolean).join('\n')
    : undefined;
  return { description, flavorText };
}

export function cleanInlineText(raw) {
  return stripRichTags(normalizeNewlines(raw)).trim();
}
