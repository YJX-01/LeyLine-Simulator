import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readContentSource, writeContentSource } from '../catalog/content-source.mjs';
import { parseCliArgs } from '../shared/cli.mjs';
import { portablePath, readJson, repoPath, sha256, writeJsonAtomic } from '../shared/repo.mjs';

export const DEFAULT_REVISION = 'bd35e243fa436f141f015cf221a6e19d0c34b7ca';
export const REPO_URL = 'https://github.com/DimbreathBot/AnimeGameData';
export const OUTPUT_ROOT = repoPath('tools/data/sources/anime-game-data');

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
  return portablePath(filePath);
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
  const withoutFlavorRaw = flavorMatches.length
    ? withNewlines.replace(/\n*<i>[\s\S]*?<\/i>\n*/gi, '\n')
    : withNewlines;
  const description = withoutFlavorRaw.replace(/\n{3,}/g, '\n\n').trim();
  const flavorText = flavorMatches.length
    ? flavorMatches.map(match => stripRichTags(match[1]).trim()).filter(Boolean).join('\n')
    : undefined;
  return { description, flavorText };
}

export function cleanInlineText(raw) {
  return stripRichTags(normalizeNewlines(raw)).trim();
}

export function parseOptions(argv) {
  const parsed = parseCliArgs(argv, {
    flags: ['fetch-only', 'offline', 'refresh', 'verify'],
    options: ['revision', 'concurrency'],
    usage: 'node tools/scripts/capture/capture-anime-game-data.mjs [--fetch-only] [--offline] [--refresh] [--verify] [--revision=<sha>] [--concurrency=<1..16>]',
  });
  const revision = (parsed.options.revision ?? DEFAULT_REVISION).trim();
  if (!/^[0-9a-f]{40}$/i.test(revision)) {
    throw new Error(`Invalid --revision commit SHA: ${revision}`);
  }
  const concurrency = parsed.options.concurrency === undefined
    ? 4
    : Number(parsed.options.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('Invalid --concurrency value (expected 1..16).');
  }
  return {
    revision: revision.toLowerCase(),
    fetchOnly: parsed.flags['fetch-only'],
    offline: parsed.flags.offline,
    refresh: parsed.flags.refresh,
    verify: parsed.flags.verify,
    concurrency,
  };
}

async function fetchBytes(url) {
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'LeyLine-Simulator/0.2 (offline AnimeGameData reference capture)' },
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
          await new Promise(timer => setTimeout(timer, attempt * 1500));
          continue;
        }
        throw new Error(`HTTP ${response.status} fetching ${url}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt < attempts) {
        await new Promise(timer => setTimeout(timer, attempt * 1500));
        continue;
      }
      throw error;
    }
  }
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
}

export async function ensureRawFiles(options) {
  const rawRoot = repoPath('.references/anime-game-data', options.revision);
  const manifestPath = resolve(rawRoot, 'manifest.json');
  const prior = existsSync(manifestPath)
    ? new Map(readJson(manifestPath).files.map(entry => [entry.path, entry]))
    : new Map();
  const baseUrl = `https://raw.githubusercontent.com/DimbreathBot/AnimeGameData/${options.revision}/`;
  const records = new Array(RAW_FILES.length);

  await runPool(RAW_FILES.map((file, index) => ({ file, index })), options.concurrency, async ({ file, index }) => {
    const target = resolve(rawRoot, file);
    if (!options.refresh && existsSync(target)) {
      const bytes = readFileSync(target);
      const old = prior.get(file);
      records[index] = {
        path: file,
        url: baseUrl + file,
        localPath: portable(target),
        bytes: bytes.length,
        sha256: sha256(bytes),
        fetchedAt: old?.fetchedAt ?? new Date().toISOString(),
        cached: true,
      };
      return;
    }
    if (options.offline) {
      throw new Error(`Missing cached raw file in --offline mode: ${portable(target)}`);
    }
    const url = baseUrl + file;
    const bytes = await fetchBytes(url);
    JSON.parse(bytes.toString('utf8'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    records[index] = {
      path: file,
      url,
      localPath: portable(target),
      bytes: bytes.length,
      sha256: sha256(bytes),
      fetchedAt: new Date().toISOString(),
      cached: false,
    };
  });

  const manifest = {
    formatVersion: 1,
    repository: REPO_URL,
    revision: options.revision,
    capturedAt: new Date().toISOString(),
    files: records.map(({ cached, ...entry }) => entry),
  };
  if (!options.offline || !existsSync(manifestPath)) {
    writeJsonAtomic(manifestPath, manifest);
  }
  return { rawRoot, manifest };
}

function groupByKey(rows, keyFn, sortFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  if (sortFn) {
    for (const list of map.values()) list.sort(sortFn);
  }
  return map;
}

export function loadRawTables(rawRoot) {
  const loadRaw = file => readJson(resolve(rawRoot, file));
  const tmChsMerged = {
    ...loadRaw('TextMap/TextMap_MediumCHS.json'),
    ...loadRaw('TextMap/TextMapCHS.json'),
  };
  const tmEnMerged = {
    ...loadRaw('TextMap/TextMap_MediumEN.json'),
    ...loadRaw('TextMap/TextMapEN.json'),
  };
  const sortByUnlockMaxLevel = (a, b) => a.unlockMaxLevel - b.unlockMaxLevel;
  const sortByLevel = (a, b) => (a.level ?? 0) - (b.level ?? 0);
  return {
    loadRaw,
    textChs: hash => tmChsMerged[String(hash)] ?? '',
    textEn: hash => tmEnMerged[String(hash)] ?? '',
    enkaCatalog: readContentSource(repoPath('src/game-data/data/tables/enka-catalog.json')),
    characterData: {
      avatarById: new Map(loadRaw('ExcelBinOutput/AvatarExcelConfigData.json').map(row => [row.id, row])),
      avatarPromotes: groupByKey(
        loadRaw('ExcelBinOutput/AvatarPromoteExcelConfigData.json'),
        row => row.avatarPromoteId,
        sortByUnlockMaxLevel,
      ),
      depotById: new Map(loadRaw('ExcelBinOutput/AvatarSkillDepotExcelConfigData.json').map(row => [row.id, row])),
      skillById: new Map(loadRaw('ExcelBinOutput/AvatarSkillExcelConfigData.json').map(row => [row.id, row])),
      talentById: new Map(loadRaw('ExcelBinOutput/AvatarTalentExcelConfigData.json').map(row => [row.talentId, row])),
      proudByGroup: groupByKey(
        loadRaw('ExcelBinOutput/ProudSkillExcelConfigData.json'),
        row => row.proudSkillGroupId,
        (a, b) => a.level - b.level,
      ),
      fetterByAvatarId: new Map(loadRaw('ExcelBinOutput/FetterInfoExcelConfigData.json').map(row => [row.avatarId, row])),
    },
    equipmentData: {
      weaponById: new Map(loadRaw('ExcelBinOutput/WeaponExcelConfigData.json').map(row => [row.id, row])),
      weaponPromotes: groupByKey(
        loadRaw('ExcelBinOutput/WeaponPromoteExcelConfigData.json'),
        row => row.weaponPromoteId,
        sortByUnlockMaxLevel,
      ),
      equipAffixById: groupByKey(
        loadRaw('ExcelBinOutput/EquipAffixExcelConfigData.json'),
        row => row.id,
        sortByLevel,
      ),
      setById: new Map(loadRaw('ExcelBinOutput/ReliquarySetExcelConfigData.json').map(row => [row.setId, row])),
      relicById: new Map(loadRaw('ExcelBinOutput/ReliquaryExcelConfigData.json').map(row => [row.id, row])),
      codexRarities: new Map(
        [...groupByKey(loadRaw('ExcelBinOutput/ReliquaryCodexExcelConfigData.json'), row => row.suitId).entries()]
          .map(([suitId, rows]) => [suitId, rows.map(row => row.level).sort((a, b) => a - b)]),
      ),
    },
  };
}

function writeStrictJson(relativePath, value) {
  const fullPath = resolve(OUTPUT_ROOT, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeContentSource(fullPath, value);
}

export function writeNormalizedSnapshot(rawRoot, manifest, options, snapshot) {
  mkdirSync(OUTPUT_ROOT, { recursive: true });
  rmSync(resolve(OUTPUT_ROOT, 'text'), { recursive: true, force: true });
  rmSync(resolve(OUTPUT_ROOT, 'ability-facts'), { recursive: true, force: true });
  writeStrictJson('manifest.json', {
    formatVersion: 1,
    repository: REPO_URL,
    revision: options.revision,
    capturedAt: manifest.capturedAt,
    rawFiles: manifest.files.map(({ path: filePath, bytes, sha256: hash }) => ({
      path: filePath,
      bytes,
      sha256: hash,
    })),
  });
  writeStrictJson('characters.json', snapshot.characters);
  writeStrictJson('weapons.json', snapshot.weapons);
  writeStrictJson('sets.json', snapshot.sets);
  writeStrictJson('character-curves.json', snapshot.characterCurves);
  writeStrictJson('weapon-curves.json', snapshot.weaponCurves);
  writeStrictJson('talent-params.json', snapshot.talentParams);
  writeStrictJson('reliquary.json', snapshot.reliquary);
  writeStrictJson('element-coeff.json', snapshot.elementCoeff);
  writeStrictJson('enka-ids.json', { characters: snapshot.enkaIds });
  writeStrictJson('base-and-manekin.json', snapshot.baseAndManekin);

  const pickIconSlots = (record, slots) => Object.fromEntries(
    slots
      .filter(slot => record[slot]?.icon && record[slot].icon !== 'None')
      .map(slot => [slot, { name: record[slot].name, icon: record[slot].icon }]),
  );
  const sortByKey = object => Object.fromEntries(
    Object.entries(object).sort(([left], [right]) => left.localeCompare(right, 'en')),
  );
  const skillIcons = {
    talents: sortByKey(Object.fromEntries(
      Object.entries(snapshot.talentTexts).map(([key, record]) => [
        key,
        pickIconSlots(record, ['combat1', 'combat2', 'combat3', 'passive1', 'passive2', 'passive3', 'passive4']),
      ]),
    )),
    constellations: sortByKey(Object.fromEntries(
      Object.entries(snapshot.constellationTexts).map(([key, record]) => [
        key,
        pickIconSlots(record, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']),
      ]),
    )),
  };
  writeStrictJson('skill-icons.json', skillIcons);

  const refTextRoot = resolve(rawRoot, '.normalized', 'text');
  rmSync(refTextRoot, { recursive: true, force: true });
  const writeRefText = (relativePath, value) => {
    const fullPath = resolve(refTextRoot, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeContentSource(fullPath, value);
  };
  for (const [key, value] of Object.entries(snapshot.talentTexts)) {
    writeRefText(`talents/${key}.json`, value);
  }
  for (const [key, value] of Object.entries(snapshot.constellationTexts)) {
    writeRefText(`constellations/${key}.json`, value);
  }
  writeRefText('english-excerpts.json', snapshot.englishExcerpts);
  return skillIcons;
}
