import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readContentSource } from '../catalog/content-source.mjs';
import { DEFAULT_REVISION, RAW_FILES, REPO_URL, ROOT, portable } from './anime-game-data-text.mjs';

export function parseOptions(argv) {
  let revision = DEFAULT_REVISION;
  let fetchOnly = false;
  let offline = false;
  let refresh = false;
  let verify = false;
  let concurrency = 4;
  for (const arg of argv) {
    if (arg === '--fetch-only') fetchOnly = true;
    else if (arg === '--offline') offline = true;
    else if (arg === '--refresh') refresh = true;
    else if (arg === '--verify') verify = true;
    else if (arg.startsWith('--revision=')) revision = arg.slice('--revision='.length).trim();
    else if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length));
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
        throw new Error('Invalid --concurrency value (expected 1..16).');
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!/^[0-9a-f]{40}$/i.test(revision)) {
    throw new Error(`Invalid --revision commit SHA: ${revision}`);
  }
  return { revision: revision.toLowerCase(), fetchOnly, offline, refresh, verify, concurrency };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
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
  const rawRoot = resolve(ROOT, '.references/anime-game-data', options.revision);
  const manifestPath = resolve(rawRoot, 'manifest.json');
  const prior = existsSync(manifestPath)
    ? new Map(JSON.parse(readFileSync(manifestPath, 'utf8')).files.map(entry => [entry.path, entry]))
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
    mkdirSync(rawRoot, { recursive: true });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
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
  const loadRaw = file => JSON.parse(readFileSync(resolve(rawRoot, file), 'utf8'));
  const tmChsMerged = {
    ...loadRaw('TextMap/TextMap_MediumCHS.json'),
    ...loadRaw('TextMap/TextMapCHS.json'),
  };
  const tmEnMerged = {
    ...loadRaw('TextMap/TextMap_MediumEN.json'),
    ...loadRaw('TextMap/TextMapEN.json'),
  };
  return {
    loadRaw,
    textChs: hash => tmChsMerged[String(hash)] ?? '',
    textEn: hash => tmEnMerged[String(hash)] ?? '',
    enkaCatalog: readContentSource(resolve(ROOT, 'src/game-data/data/tables/enka-catalog.json')),
    characterData: {
      avatarById: new Map(loadRaw('ExcelBinOutput/AvatarExcelConfigData.json').map(row => [row.id, row])),
      avatarPromotes: groupByKey(loadRaw('ExcelBinOutput/AvatarPromoteExcelConfigData.json'), row => row.avatarPromoteId, (a, b) => a.unlockMaxLevel - b.unlockMaxLevel),
      depotById: new Map(loadRaw('ExcelBinOutput/AvatarSkillDepotExcelConfigData.json').map(row => [row.id, row])),
      skillById: new Map(loadRaw('ExcelBinOutput/AvatarSkillExcelConfigData.json').map(row => [row.id, row])),
      talentById: new Map(loadRaw('ExcelBinOutput/AvatarTalentExcelConfigData.json').map(row => [row.talentId, row])),
      proudByGroup: groupByKey(loadRaw('ExcelBinOutput/ProudSkillExcelConfigData.json'), row => row.proudSkillGroupId, (a, b) => a.level - b.level),
      fetterByAvatarId: new Map(loadRaw('ExcelBinOutput/FetterInfoExcelConfigData.json').map(row => [row.avatarId, row])),
    },
    equipmentData: {
      weaponById: new Map(loadRaw('ExcelBinOutput/WeaponExcelConfigData.json').map(row => [row.id, row])),
      weaponPromotes: groupByKey(loadRaw('ExcelBinOutput/WeaponPromoteExcelConfigData.json'), row => row.weaponPromoteId, (a, b) => a.unlockMaxLevel - b.unlockMaxLevel),
      equipAffixById: groupByKey(loadRaw('ExcelBinOutput/EquipAffixExcelConfigData.json'), row => row.id, (a, b) => (a.level ?? 0) - (b.level ?? 0)),
      setById: new Map(loadRaw('ExcelBinOutput/ReliquarySetExcelConfigData.json').map(row => [row.setId, row])),
      relicById: new Map(loadRaw('ExcelBinOutput/ReliquaryExcelConfigData.json').map(row => [row.id, row])),
      codexRarities: new Map(
        [...groupByKey(loadRaw('ExcelBinOutput/ReliquaryCodexExcelConfigData.json'), row => row.suitId).entries()]
          .map(([suitId, rows]) => [suitId, rows.map(row => row.level).sort((a, b) => a - b)]),
      ),
    },
  };
}
