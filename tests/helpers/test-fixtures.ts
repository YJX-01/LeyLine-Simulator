import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  accountSchema,
  artifactItemSchema,
  artifactMaxLevel,
  artifactSubstatLimits,
  projectSchema,
  type AccountArtifact,
  type AccountCharacter,
  type AccountSlot,
  type ArtifactItem,
  type ArtifactMainTable,
  type ArtifactRarity,
  type ArtifactRollTiers,
  type ArtifactSetDefinition,
  type Build,
  type CharacterDefinition,
  type Element,
  type LocalAccount,
  type Project,
  type StatKey,
  type WeaponDefinition,
} from '@leyline/schema';
import type { FullAccountRecord } from '../../src/web/src/entities/account/model/account-bundle';
import type { SavedTeam, TeamSlot } from '../../src/web/src/entities/account/model/team-members';
import type { ArtifactCombination } from '../../src/web/src/entities/account/model/artifact-combinations';
import { createRuntimeCatalog } from '../../tools/lib/catalog/runtime-catalog.mjs';
import { readCalculationData } from '../../tools/lib/catalog/catalog-data.mjs';

const DATA_ROOT = new URL('../../src/game-data/data/', import.meta.url);
const DEFAULT_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const DEFAULT_SEED = 20260401;
const ALL_SLOTS: readonly AccountSlot[] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const RATIO_STATS = new Set<StatKey>([
  'hpPercent',
  'attackPercent',
  'defensePercent',
  'critRate',
  'critDamage',
  'energyRecharge',
  'physicalBonus',
  'anemoBonus',
  'geoBonus',
  'electroBonus',
  'hydroBonus',
  'pyroBonus',
  'cryoBonus',
  'dendroBonus',
  'healingBonus',
]);
const SUBSTAT_POOL: readonly StatKey[] = [
  'hp',
  'hpPercent',
  'attack',
  'attackPercent',
  'defense',
  'defensePercent',
  'critRate',
  'critDamage',
  'energyRecharge',
  'elementalMastery',
];
const MAIN_STAT_POOLS: Record<AccountSlot, readonly StatKey[]> = {
  flower: ['hp'],
  plume: ['attack'],
  sands: ['attackPercent', 'hpPercent', 'defensePercent', 'energyRecharge', 'elementalMastery'],
  goblet: [
    'pyroBonus',
    'hydroBonus',
    'cryoBonus',
    'electroBonus',
    'anemoBonus',
    'geoBonus',
    'dendroBonus',
    'physicalBonus',
    'attackPercent',
    'hpPercent',
    'defensePercent',
    'elementalMastery',
  ],
  circlet: ['critRate', 'critDamage', 'healingBonus', 'attackPercent', 'hpPercent', 'defensePercent', 'elementalMastery'],
};
const SLOT_LABELS: Record<AccountSlot, string> = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};
const SLOT_TO_MONA: Record<AccountSlot, 'flower' | 'feather' | 'sand' | 'cup' | 'head'> = {
  flower: 'flower',
  plume: 'feather',
  sands: 'sand',
  goblet: 'cup',
  circlet: 'head',
};
const STAT_TO_MONA: Record<StatKey, string> = {
  hp: 'lifeStatic',
  hpPercent: 'lifePercentage',
  attack: 'attackStatic',
  attackPercent: 'attackPercentage',
  defense: 'defendStatic',
  defensePercent: 'defendPercentage',
  critRate: 'critical',
  critDamage: 'criticalDamage',
  energyRecharge: 'recharge',
  elementalMastery: 'elementalMastery',
  anemoBonus: 'windBonus',
  geoBonus: 'rockBonus',
  electroBonus: 'thunderBonus',
  hydroBonus: 'waterBonus',
  pyroBonus: 'fireBonus',
  cryoBonus: 'iceBonus',
  dendroBonus: 'dendroBonus',
  physicalBonus: 'physicalBonus',
  healingBonus: 'cureEffect',
};
const SLOT_TO_ENKA: Record<AccountSlot, { equipType: string; iconIndex: number }> = {
  flower: { equipType: 'EQUIP_BRACER', iconIndex: 4 },
  plume: { equipType: 'EQUIP_NECKLACE', iconIndex: 2 },
  sands: { equipType: 'EQUIP_SHOES', iconIndex: 5 },
  goblet: { equipType: 'EQUIP_RING', iconIndex: 1 },
  circlet: { equipType: 'EQUIP_DRESS', iconIndex: 3 },
};
const STAT_TO_ENKA: Record<StatKey, string> = {
  hp: 'FIGHT_PROP_HP',
  hpPercent: 'FIGHT_PROP_HP_PERCENT',
  attack: 'FIGHT_PROP_ATTACK',
  attackPercent: 'FIGHT_PROP_ATTACK_PERCENT',
  defense: 'FIGHT_PROP_DEFENSE',
  defensePercent: 'FIGHT_PROP_DEFENSE_PERCENT',
  critRate: 'FIGHT_PROP_CRITICAL',
  critDamage: 'FIGHT_PROP_CRITICAL_HURT',
  energyRecharge: 'FIGHT_PROP_CHARGE_EFFICIENCY',
  elementalMastery: 'FIGHT_PROP_ELEMENT_MASTERY',
  healingBonus: 'FIGHT_PROP_HEAL_ADD',
  physicalBonus: 'FIGHT_PROP_PHYSICAL_ADD_HURT',
  pyroBonus: 'FIGHT_PROP_FIRE_ADD_HURT',
  electroBonus: 'FIGHT_PROP_ELEC_ADD_HURT',
  hydroBonus: 'FIGHT_PROP_WATER_ADD_HURT',
  dendroBonus: 'FIGHT_PROP_GRASS_ADD_HURT',
  anemoBonus: 'FIGHT_PROP_WIND_ADD_HURT',
  geoBonus: 'FIGHT_PROP_ROCK_ADD_HURT',
  cryoBonus: 'FIGHT_PROP_ICE_ADD_HURT',
};
const DEFAULT_RESISTANCES: Record<Element, number> = {
  pyro: 0.1,
  hydro: 0.1,
  electro: 0.1,
  cryo: 0.1,
  dendro: 0.1,
  anemo: 0.1,
  geo: 0.1,
  physical: 0.1,
};

interface AffixRecord {
  stat: StatKey;
  value: number;
  rarity: ArtifactRarity;
}

interface EnkaCatalogTable {
  characters: Record<string, { id: string; skills: number[]; skillDepotId?: number }>;
  weapons: Record<string, string>;
  sets: Record<string, string>;
}

interface SetMetaLite {
  id: string;
  name: string;
  rarities: number[];
  slots: AccountSlot[];
}

interface StaticTables {
  artifactMain: ArtifactMainTable;
  affixes: Record<string, AffixRecord>;
  affixesByKey: Map<string, { id: number; stat: StatKey; value: number; rarity: ArtifactRarity }[]>;
  monaSetAliases: Record<string, string>;
  canonicalMonaBySetId: Map<string, string>;
  enkaCatalog: EnkaCatalogTable;
  enkaSetById: Map<string, string>;
  buildSources: Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
}

interface CatalogAdapter {
  getCharacter(id: string): Promise<CharacterDefinition>;
  getWeapon(id: string): Promise<WeaponDefinition>;
  getArtifactSet(id: string): Promise<ArtifactSetDefinition>;
  getArtifactMain(): Promise<ArtifactMainTable>;
  getBuildSources(): Promise<Pick<Build, 'sources' | 'artifactMainSourceRefs'>>;
}

let cachedTables: StaticTables | undefined;
let cachedCatalogAdapter: Promise<CatalogAdapter> | undefined;
const setMetaCache = new Map<string, SetMetaLite>();

function readJsonFile<T>(relativePath: string): T {
  const fullPath = fileURLToPath(new URL(relativePath, DATA_ROOT));
  return JSON.parse(readFileSync(fullPath, 'utf8')) as T;
}

function getTables(): StaticTables {
  if (cachedTables) return cachedTables;
  const artifactMain = readJsonFile<ArtifactMainTable>('tables/artifact-main.json');
  const rolls = readJsonFile<{ affixes: Record<string, AffixRecord> }>('tables/artifact-rolls.json');
  const monaAliasesData = readJsonFile<{ aliases: Record<string, string> }>('tables/mona-set-aliases.json');
  const enkaCatalog = readJsonFile<EnkaCatalogTable>('tables/enka-catalog.json');

  const affixesByKey = new Map<string, { id: number; stat: StatKey; value: number; rarity: ArtifactRarity }[]>();
  for (const [rawId, entry] of Object.entries(rolls.affixes)) {
    const key = `${entry.rarity}/${entry.stat}`;
    const list = affixesByKey.get(key) ?? [];
    list.push({ id: Number(rawId), ...entry });
    affixesByKey.set(key, list);
  }
  for (const list of affixesByKey.values()) {
    list.sort((a, b) => a.value - b.value);
  }

  const canonicalMonaBySetId = new Map<string, string>();
  for (const [alias, setId] of Object.entries(monaAliasesData.aliases)) {
    const existing = canonicalMonaBySetId.get(setId);
    if (!existing || (/^[A-Z]/.test(alias) && !/^[A-Z]/.test(existing))) {
      canonicalMonaBySetId.set(setId, alias);
    }
  }

  const enkaSetById = new Map<string, string>();
  for (const [numericId, setId] of Object.entries(enkaCatalog.sets)) {
    enkaSetById.set(setId, numericId);
  }

  cachedTables = {
    artifactMain,
    affixes: rolls.affixes,
    affixesByKey,
    monaSetAliases: monaAliasesData.aliases,
    canonicalMonaBySetId,
    enkaCatalog,
    enkaSetById,
    buildSources: {
      sources: [{ id: 'content.artifact-main', kind: 'definition' }],
      artifactMainSourceRefs: ['content.artifact-main'],
    },
  };
  return cachedTables;
}

function getSetMeta(setId: string): SetMetaLite {
  const existing = setMetaCache.get(setId);
  if (existing) return existing;
  const raw = readJsonFile<{ id: string; name: string; rarities: number[]; slots: AccountSlot[] }>(
    `artifact-sets/${setId}.json`,
  );
  const meta: SetMetaLite = {
    id: raw.id,
    name: raw.name,
    rarities: [...raw.rarities],
    slots: [...raw.slots],
  };
  setMetaCache.set(setId, meta);
  return meta;
}

async function getCatalogAdapter(): Promise<CatalogAdapter> {
  if (!cachedCatalogAdapter) {
    cachedCatalogAdapter = (async (): Promise<CatalogAdapter> => {
      try {
        const gameData = await import('@leyline/game-data');
        return {
          getCharacter: gameData.getCharacter,
          getWeapon: gameData.getWeapon,
          getArtifactSet: gameData.getArtifactSet,
          getArtifactMain: gameData.getArtifactMain,
          getBuildSources: gameData.getBuildSources,
        };
      } catch {
        const runtime = await createRuntimeCatalog();
        const tables = getTables();
        return {
          getCharacter: async id => await runtime.get('characters', id) as CharacterDefinition,
          getWeapon: async id => await runtime.get('weapons', id) as WeaponDefinition,
          getArtifactSet: async id => await runtime.get('sets', id) as ArtifactSetDefinition,
          getArtifactMain: async () => readCalculationData('src/game-data/data/tables/artifact-main.json') as ArtifactMainTable,
          getBuildSources: async () => structuredClone(tables.buildSources),
        };
      }
    })();
  }
  return cachedCatalogAdapter;
}

/** Deterministic Mulberry32 PRNG returning values in [0, 1). */
export function createSeededRandom(seed = DEFAULT_SEED): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(items: readonly T[], rand: () => number): T {
  return items[Math.floor(rand() * items.length)];
}

function formatMonaStatValue(stat: StatKey, value: number): number {
  const scale = RATIO_STATS.has(stat) ? 1000000 : 1000;
  return Math.round(value * scale) / scale;
}

function formatEnkaStatValue(stat: StatKey, value: number): number {
  if (RATIO_STATS.has(stat)) {
    return Math.round(value * 1000 + 1e-7) / 10;
  }
  return Math.round(value + 1e-7);
}

function sumExactMicro(values: readonly number[]): number {
  let micro = 0;
  for (const value of values) micro += Math.round(value * 1e6);
  return micro / 1e6;
}

function buildSubstatsFromRolls(
  rarity: ArtifactRarity,
  level: number,
  mainStat: StatKey,
  preferredSubstats: readonly StatKey[] | undefined,
  seed: number,
): { substats: ArtifactItem['substats']; affixIds: number[] } {
  const tables = getTables();
  const rand = createSeededRandom(seed);
  const upgrades = Math.floor(level / 4);
  const initialCount = rarity === 4 ? 3 : 4;
  const lineCount = Math.min(4, initialCount + upgrades);
  const candidates = SUBSTAT_POOL.filter(stat => stat !== mainStat);
  const chosen: StatKey[] = [];

  for (const stat of preferredSubstats ?? []) {
    if (chosen.length >= lineCount) break;
    if (stat !== mainStat && SUBSTAT_POOL.includes(stat) && !chosen.includes(stat)) {
      chosen.push(stat);
    }
  }
  while (chosen.length < lineCount) {
    const remaining = candidates.filter(stat => !chosen.includes(stat));
    chosen.push(pick(remaining, rand));
  }

  const maxSingle = rarity === 4 ? Math.max(1, upgrades) : upgrades + 1;
  const tiersList: [number, number, number, number][] = chosen.map(() => [0, 0, 0, 0]);
  const counts = chosen.map(() => 0);
  const affixIds: number[] = [];

  // Assign one initial roll per starting substat, then distribute remaining upgrades legally.
  for (let i = 0; i < Math.min(initialCount, lineCount); i++) {
    const tierIndex = Math.floor(rand() * 4);
    tiersList[i][tierIndex] += 1;
    counts[i] += 1;
    const affix = tables.affixesByKey.get(`${rarity}/${chosen[i]}`)![tierIndex];
    affixIds.push(affix.id);
  }

  const extraLines = lineCount - initialCount;
  let remainingUpgrades = upgrades;
  for (let i = 0; i < extraLines && remainingUpgrades > 0; i++) {
    const idx = initialCount + i;
    const tierIndex = Math.floor(rand() * 4);
    tiersList[idx][tierIndex] += 1;
    counts[idx] += 1;
    const affix = tables.affixesByKey.get(`${rarity}/${chosen[idx]}`)![tierIndex];
    affixIds.push(affix.id);
    remainingUpgrades -= 1;
  }

  for (let u = 0; u < remainingUpgrades; u++) {
    const eligible: number[] = [];
    for (let i = 0; i < chosen.length; i++) {
      if (counts[i] < maxSingle) eligible.push(i);
    }
    const targetIdx = pick(eligible, rand);
    const tierIndex = Math.floor(rand() * 4);
    tiersList[targetIdx][tierIndex] += 1;
    counts[targetIdx] += 1;
    const affix = tables.affixesByKey.get(`${rarity}/${chosen[targetIdx]}`)![tierIndex];
    affixIds.push(affix.id);
  }

  const substats: ArtifactItem['substats'] = chosen.map((stat, idx) => {
    const pool = tables.affixesByKey.get(`${rarity}/${stat}`)!;
    const tiers = tiersList[idx] as ArtifactRollTiers;
    const rawValues: number[] = [];
    for (let tierIdx = 0; tierIdx < 4; tierIdx++) {
      for (let k = 0; k < tiers[tierIdx]; k++) rawValues.push(pool[tierIdx].value);
    }
    const cap = artifactSubstatLimits[rarity][stat] ?? Infinity;
    const value = Math.min(cap, sumExactMicro(rawValues));
    return { stat, value, rolls: counts[idx], tiers };
  });

  return { substats, affixIds };
}

export interface LegalArtifactOptions {
  id?: string;
  setId?: string;
  slot?: AccountSlot;
  rarity?: ArtifactRarity;
  level?: number;
  mainStat?: StatKey;
  substats?: readonly StatKey[];
  locked?: boolean;
  seed?: number;
  includeTiers?: boolean;
  source?: ArtifactItem['source'];
}

export interface FastPieceOptions {
  id?: string;
  setId?: string;
  slot: AccountSlot;
  rarity?: ArtifactRarity;
  level?: number;
  mainStat?: StatKey;
  substats?: ArtifactItem['substats'];
  seed?: number;
}

export interface LoadTestBuildOptions {
  level?: number;
  ascension?: number;
  constellation?: number;
  weaponLevel?: number;
  weaponAscension?: number;
  refinement?: number;
  talents?: Build['talents'];
  setId?: string;
  setPieces?: number;
  artifacts?: readonly (ArtifactItem | Build['artifacts'][number])[];
  clone?: boolean;
}

export interface SampleAccountOptions {
  id?: string;
  name?: string;
  uid?: string;
  artifactCount?: number;
  seed?: number;
  characterIds?: readonly string[];
  includePendingMona?: boolean;
}

export interface MonaExportArtifact {
  id: number;
  setName: string;
  position: 'flower' | 'feather' | 'sand' | 'cup' | 'head';
  mainTag: { name: string; value: number };
  normalTags: { name: string; value: number }[];
  omit: boolean;
  level: number;
  star: ArtifactRarity;
}

export interface MonaSampleExport {
  version: '1';
  flower: MonaExportArtifact[];
  feather: MonaExportArtifact[];
  sand: MonaExportArtifact[];
  cup: MonaExportArtifact[];
  head: MonaExportArtifact[];
}

export interface EnkaSampleResponse {
  uid: string;
  ttl: number;
  playerInfo: { nickname: string };
  avatarInfoList: Record<string, unknown>[];
}

/** Generate a schema-valid 4-star or 5-star ArtifactItem with exact main/substat roll values. */
export function createLegalArtifact(options: LegalArtifactOptions = {}): ArtifactItem {
  const tables = getTables();
  const seed = options.seed ?? DEFAULT_SEED;
  const rand = createSeededRandom(seed);
  const slot = options.slot ?? pick(ALL_SLOTS, rand);
  const setId = options.setId ?? 'gladiatorsfinale';
  const rarity: ArtifactRarity = options.rarity ?? 5;
  const maxLvl = artifactMaxLevel(rarity);
  const level = options.level ?? maxLvl;
  const mainStat = options.mainStat ?? pick(MAIN_STAT_POOLS[slot], rand);
  if (!Number.isFinite(tables.artifactMain[rarity][mainStat]?.[level])) {
    throw new Error(`Invalid main stat ${mainStat} at rarity ${rarity} level ${level}`);
  }
  const { substats } = buildSubstatsFromRolls(rarity, level, mainStat, options.substats, seed + 17);
  const finalSubstats = options.includeTiers === false
    ? substats.map(({ stat, value }) => ({ stat, value }))
    : substats;
  const item: ArtifactItem = {
    id: options.id ?? `art-${setId}-${slot}-r${rarity}-l${level}-${seed}`,
    setId,
    slot,
    rarity,
    level,
    mainStat,
    substats: finalSubstats,
    ...(options.source ? { source: options.source } : {}),
  };
  return artifactItemSchema.parse(item);
}

/** Fast deterministic artifact piece builder for engine and optimizer tests. */
export function createFastPiece(options: FastPieceOptions): ArtifactItem {
  const rarity: ArtifactRarity = options.rarity ?? 5;
  const level = options.level ?? artifactMaxLevel(rarity);
  const mainStat = options.mainStat ?? MAIN_STAT_POOLS[options.slot][0];
  if (options.substats) {
    return artifactItemSchema.parse({
      id: options.id ?? `fast-${options.setId ?? 'gladiatorsfinale'}-${options.slot}-${options.seed ?? 1}`,
      setId: options.setId ?? 'gladiatorsfinale',
      slot: options.slot,
      rarity,
      level,
      mainStat,
      substats: options.substats.map(sub => ({ ...sub })),
    });
  }
  return createLegalArtifact({
    id: options.id,
    setId: options.setId,
    slot: options.slot,
    rarity,
    level,
    mainStat,
    seed: options.seed ?? 1,
    includeTiers: false,
  });
}

function toBuildArtifact(item: ArtifactItem | Build['artifacts'][number]): Build['artifacts'][number] {
  return {
    ...structuredClone(item),
    inventory: 'inventory' in item ? item.inventory : null,
    sourceRefs: 'sourceRefs' in item ? [...item.sourceRefs] : [],
  };
}

/** Load a valid Build snapshot from catalog data, safely cloning frozen entities when requested. */
export async function loadTestBuild(
  characterId: string,
  weaponId = 'favoniussword',
  options: LoadTestBuildOptions = {},
): Promise<Build> {
  const adapter = await getCatalogAdapter();
  const [rawCharacter, rawWeapon, artifactMain, buildSources] = await Promise.all([
    adapter.getCharacter(characterId),
    adapter.getWeapon(weaponId),
    adapter.getArtifactMain(),
    adapter.getBuildSources(),
  ]);
  const character = options.clone ? structuredClone(rawCharacter) : rawCharacter;
  const weapon = options.clone ? structuredClone(rawWeapon) : rawWeapon;
  const artifacts = (options.artifacts ?? []).map(toBuildArtifact);
  const setIds = new Set<string>(artifacts.map(item => item.setId).filter(id => id !== 'none'));
  let theoreticalSetSlots: Build['theoreticalSetSlots'];
  if (options.setId) {
    const pieces = options.setPieces ?? 4;
    if (pieces > 0) {
      setIds.add(options.setId);
      const freeSlots = ALL_SLOTS.filter(slot => !artifacts.some(piece => piece.slot === slot));
      theoreticalSetSlots = freeSlots.slice(0, pieces).map(slot => ({ slot, setId: options.setId! }));
    }
  }
  const sets = await Promise.all([...setIds].map(async id => {
    const loaded = await adapter.getArtifactSet(id);
    return options.clone ? structuredClone(loaded) : loaded;
  }));
  return {
    kind: 'calculation-build',
    dataVersion: character.dataVersion,
    character,
    weapon,
    sets,
    artifacts,
    artifactMain,
    ...structuredClone(buildSources),
    ...(theoreticalSetSlots?.length ? { theoreticalSetSlots } : {}),
    level: options.level ?? 90,
    ascension: options.ascension ?? 6,
    constellation: options.constellation ?? 0,
    talents: options.talents ? { ...options.talents } : { normal: 9, skill: 9, burst: 9 },
    weaponLevel: options.weaponLevel ?? 90,
    weaponAscension: options.weaponAscension ?? 6,
    refinement: options.refinement ?? 1,
  };
}

interface RosterPreset {
  id: string;
  weaponId: string;
  setId: string;
  rarity: ArtifactRarity;
  level: number;
  ascension: number;
  constellation: number;
  refinement: number;
  talents: Build['talents'];
  sands: StatKey;
  goblet: StatKey;
  circlet: StatKey;
  preferredSubs: StatKey[];
}

const DEFAULT_ROSTER: readonly RosterPreset[] = [
  {
    id: 'amber',
    weaponId: 'favoniuswarbow',
    setId: 'wandererstroupe',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 0,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sands: 'attackPercent',
    goblet: 'pyroBonus',
    circlet: 'critRate',
    preferredSubs: ['critRate', 'critDamage', 'attackPercent', 'elementalMastery'],
  },
  {
    id: 'kaeya',
    weaponId: 'favoniussword',
    setId: 'blizzardstrayer',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 0,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sands: 'attackPercent',
    goblet: 'cryoBonus',
    circlet: 'critDamage',
    preferredSubs: ['critDamage', 'critRate', 'attackPercent', 'energyRecharge'],
  },
  {
    id: 'jean',
    weaponId: 'favoniussword',
    setId: 'viridescentvenerer',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 0,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sands: 'attackPercent',
    goblet: 'anemoBonus',
    circlet: 'critRate',
    preferredSubs: ['attackPercent', 'energyRecharge', 'critRate', 'critDamage'],
  },
  {
    id: 'bennett',
    weaponId: 'favoniussword',
    setId: 'noblesseoblige',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 1,
    refinement: 1,
    talents: { normal: 6, skill: 9, burst: 9 },
    sands: 'energyRecharge',
    goblet: 'hpPercent',
    circlet: 'healingBonus',
    preferredSubs: ['energyRecharge', 'hpPercent', 'critRate', 'hp'],
  },
  {
    id: 'kaedeharakazuha',
    weaponId: 'ironsting',
    setId: 'viridescentvenerer',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 0,
    refinement: 1,
    talents: { normal: 8, skill: 9, burst: 9 },
    sands: 'elementalMastery',
    goblet: 'elementalMastery',
    circlet: 'elementalMastery',
    preferredSubs: ['elementalMastery', 'energyRecharge', 'critRate', 'attackPercent'],
  },
  {
    id: 'xiangling',
    weaponId: 'favoniuslance',
    setId: 'emblemofseveredfate',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 4,
    refinement: 1,
    talents: { normal: 6, skill: 9, burst: 9 },
    sands: 'energyRecharge',
    goblet: 'pyroBonus',
    circlet: 'critRate',
    preferredSubs: ['critRate', 'critDamage', 'energyRecharge', 'elementalMastery'],
  },
  {
    id: 'barbara',
    weaponId: 'thrillingtalesofdragonslayers',
    setId: 'instructor',
    rarity: 4,
    level: 80,
    ascension: 5,
    constellation: 0,
    refinement: 5,
    talents: { normal: 6, skill: 8, burst: 8 },
    sands: 'hpPercent',
    goblet: 'hpPercent',
    circlet: 'healingBonus',
    preferredSubs: ['hpPercent', 'energyRecharge', 'hp'],
  },
  {
    id: 'vesna',
    weaponId: 'favoniussword',
    setId: 'gladiatorsfinale',
    rarity: 5,
    level: 90,
    ascension: 6,
    constellation: 0,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sands: 'attackPercent',
    goblet: 'anemoBonus',
    circlet: 'critRate',
    preferredSubs: ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'],
  },
];

const SPARE_SET_ROTATION: readonly { setId: string; rarity: ArtifactRarity; level: number }[] = [
  { setId: 'crimsonwitchofflames', rarity: 5, level: 20 },
  { setId: 'gladiatorsfinale', rarity: 5, level: 20 },
  { setId: 'instructor', rarity: 4, level: 16 },
  { setId: 'berserker', rarity: 4, level: 0 },
  { setId: 'theexile', rarity: 4, level: 16 },
  { setId: 'emblemofseveredfate', rarity: 5, level: 20 },
];

function wrapAccountArtifact(item: ArtifactItem): AccountArtifact {
  const setName = getSetMeta(item.setId).name;
  return {
    id: item.id,
    name: `${setName} · ${SLOT_LABELS[item.slot]}`,
    slot: item.slot,
    attack: 0,
    rollSource: 'manual',
    real: item,
  };
}

function makeTeamProject(
  teamId: string,
  teamName: string,
  members: readonly { character: AccountCharacter; build: Build }[],
  accountId: string,
  artifactsById: Map<string, AccountArtifact>,
  setsById: Map<string, ArtifactSetDefinition>,
): SavedTeam {
  const actors = members.map(({ character, build }) => {
    const equippedItems = Object.values(character.equipment)
      .filter((id): id is string => Boolean(id))
      .map(id => artifactsById.get(id)!)
      .filter(item => Boolean(item?.real));
    const buildArtifacts: Build['artifacts'] = equippedItems.map(item => ({
      ...structuredClone(item.real!),
      inventory: { accountId, itemId: item.id },
      sourceRefs: [],
    }));
    const sets = [...new Set(buildArtifacts.map(piece => piece.setId))]
      .map(setId => setsById.get(setId))
      .filter((entry): entry is ArtifactSetDefinition => Boolean(entry));
    return {
      id: `actor-${character.id}`,
      name: character.name,
      character: `${character.id}-character`,
      weapon: `${character.id}-weapon`,
      element: build.character.identity.element,
      inputs: {},
      build: {
        ...build,
        artifacts: buildArtifacts,
        sets,
      },
    };
  });

  const project: Project = projectSchema.parse({
    id: teamId,
    name: teamName,
    candidate: { id: `${teamId}-candidate`, actors },
    conditions: {},
    enemy: {
      level: 90,
      resistances: { ...DEFAULT_RESISTANCES },
      defenseReduction: 0,
      defenseIgnore: 0,
    },
    timeline: [],
    objective: {},
  });
  const slots: (TeamSlot | null)[] = Array.from({ length: 4 }, (_, index) => {
    const member = members[index];
    if (!member) return null;
    return {
      actorId: `actor-${member.character.id}`,
      configuration: { accountId, characterId: member.character.id, presetId: '' },
    };
  });
  return { id: teamId, accountId, name: teamName, project, slots };
}

/** Generate a complete, schema-validated local account record with builds, gear, combinations, and teams. */
export async function createSampleAccount(options: SampleAccountOptions = {}): Promise<FullAccountRecord> {
  const seed = options.seed ?? DEFAULT_SEED;
  const accountId = options.id ?? 'sample-account-001';
  const name = options.name ?? '示例测试账号';
  const uid = options.uid ?? '100000001';
  const targetArtifacts = Math.max(0, options.artifactCount ?? 36);
  const selectedPresets = options.characterIds?.length
    ? DEFAULT_ROSTER.filter(entry => options.characterIds!.includes(entry.id))
    : DEFAULT_ROSTER;
  if (!selectedPresets.length) {
    throw new Error('createSampleAccount requires at least one valid character ID.');
  }

  const adapter = await getCatalogAdapter();
  const artifacts: AccountArtifact[] = [];
  const artifactsById = new Map<string, AccountArtifact>();
  const characters: AccountCharacter[] = [];
  const buildsById = new Map<string, Build>();
  const setsById = new Map<string, ArtifactSetDefinition>();
  const effectiveStats: Record<string, StatKey[]> = {};

  const neededSetIds = new Set<string>();
  selectedPresets.forEach((preset, charIdx) => {
    if (charIdx < 6 && (charIdx + 1) * 5 <= targetArtifacts) neededSetIds.add(preset.setId);
  });
  const [loadedBuilds, loadedSets] = await Promise.all([
    Promise.all(selectedPresets.map(preset => loadTestBuild(preset.id, preset.weaponId, {
      level: preset.level,
      ascension: preset.ascension,
      constellation: preset.constellation,
      refinement: preset.refinement,
      talents: preset.talents,
    }))),
    Promise.all([...neededSetIds].map(async setId => [setId, await adapter.getArtifactSet(setId)] as const)),
  ]);
  for (const [setId, setDef] of loadedSets) {
    setsById.set(setId, setDef);
  }

  for (const [charIdx, preset] of selectedPresets.entries()) {
    const build = loadedBuilds[charIdx];
    const charEntityId = `char-${preset.id}`;
    const equipment: Partial<Record<AccountSlot, string>> = {};
    const shouldEquipFull = charIdx < 6 && artifacts.length + 5 <= targetArtifacts;

    if (shouldEquipFull) {
      for (const [slotIdx, slot] of ALL_SLOTS.entries()) {
        const mainStat: StatKey = slot === 'flower'
          ? 'hp'
          : slot === 'plume'
            ? 'attack'
            : slot === 'sands'
              ? preset.sands
              : slot === 'goblet'
                ? preset.goblet
                : preset.circlet;
        const piece = createLegalArtifact({
          id: `art-${preset.id}-${slot}`,
          setId: preset.setId,
          slot,
          rarity: preset.rarity,
          level: artifactMaxLevel(preset.rarity),
          mainStat,
          substats: preset.preferredSubs,
          seed: seed + charIdx * 100 + slotIdx * 13,
        });
        const wrapped = wrapAccountArtifact(piece);
        artifacts.push(wrapped);
        artifactsById.set(wrapped.id, wrapped);
        equipment[slot] = wrapped.id;
      }
    }

    const accountChar: AccountCharacter = {
      id: charEntityId,
      name: build.character.identity.name,
      attack: 0,
      weapon: build.weapon?.name ?? '',
      equipment,
      build: { ...build, artifacts: [], sets: [] },
    };
    characters.push(accountChar);
    buildsById.set(charEntityId, build);
    effectiveStats[`${accountId}/${charEntityId}`] = [...preset.preferredSubs];
  }

  let spareIdx = 0;
  while (artifacts.length < targetArtifacts) {
    const template = SPARE_SET_ROTATION[spareIdx % SPARE_SET_ROTATION.length];
    const slot = ALL_SLOTS[spareIdx % ALL_SLOTS.length];
    const piece = createLegalArtifact({
      id: `art-spare-${spareIdx + 1}`,
      setId: template.setId,
      slot,
      rarity: template.rarity,
      level: template.level,
      seed: seed + 5000 + spareIdx * 19,
    });
    const wrapped = wrapAccountArtifact(piece);
    artifacts.push(wrapped);
    artifactsById.set(wrapped.id, wrapped);
    spareIdx += 1;
  }

  if (options.includePendingMona && artifacts.length > 0) {
    const last = artifacts[artifacts.length - 1];
    if (last.real) {
      const pendingSetId = 'mona-unresolved-sample';
      last.real = {
        ...last.real,
        setId: pendingSetId,
        source: { format: 'mona-v1', key: 'id:999999', fingerprint: '0'.repeat(64) },
      };
      last.mona = {
        mainValue: getTables().artifactMain[last.real.rarity][last.real.mainStat][last.real.level],
        omit: false,
        sourceSetName: 'UnknownTestSet',
        setIdentityPending: true,
      };
      last.name = `UnknownTestSet（套装待核对） · ${SLOT_LABELS[last.slot]}`;
    }
  }

  const account: LocalAccount = accountSchema.parse({
    kind: 'account',
    id: accountId,
    name,
    uid,
    characters,
    artifacts,
  });

  const combinations: ArtifactCombination[] = [];
  const comboChars = characters.filter(ch => Object.keys(ch.equipment).length === 5).slice(0, 2);
  for (const [idx, ch] of comboChars.entries()) {
    const items = ALL_SLOTS
      .map(slot => ch.equipment[slot])
      .filter((id): id is string => Boolean(id))
      .map(id => artifactsById.get(id)!)
      .filter(Boolean);
    if (items.length === 5) {
      combinations.push({
        id: `combo-sample-${idx + 1}`,
        accountId,
        items: structuredClone(items),
        stats: [...(effectiveStats[`${accountId}/${ch.id}`] ?? ['critRate', 'critDamage'])],
        referenceName: ch.name,
        nameMode: 'auto',
      });
    }
  }

  const teams: SavedTeam[] = [];
  const buildTeam = (teamId: string, teamName: string, ids: readonly string[]) => {
    const members = ids
      .map(id => characters.find(ch => ch.id === `char-${id}`))
      .filter((ch): ch is AccountCharacter => Boolean(ch))
      .map(ch => ({ character: ch, build: buildsById.get(ch.id)! }));
    if (members.length > 0) {
      teams.push(makeTeamProject(teamId, teamName, members, accountId, artifactsById, setsById));
    }
  };
  buildTeam('team-sample-1', '风火冰示例队', ['jean', 'bennett', 'xiangling', 'kaeya']);
  buildTeam('team-sample-2', '万叶增伤示例队', ['kaedeharakazuha', 'bennett', 'xiangling', 'amber']);

  return {
    meta: {
      id: accountId,
      name,
      uid,
      order: 0,
      createdAt: DEFAULT_TIMESTAMP,
      updatedAt: DEFAULT_TIMESTAMP,
    },
    account,
    extras: {
      loadouts: [],
      combinations,
      teams,
      characterFavorites: {},
      artifactFavorites: {},
      effectiveStats,
    },
  };
}

/** Generate a valid Mona v1 JSON export including one unresolved set item for repair/recovery tests. */
export function createSampleMonaExport(count = 20, seed = DEFAULT_SEED): MonaSampleExport {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('createSampleMonaExport count must be a positive integer.');
  }
  const tables = getTables();
  const doc: MonaSampleExport = {
    version: '1',
    flower: [],
    feather: [],
    sand: [],
    cup: [],
    head: [],
  };
  const knownSets = [
    { id: 'gladiatorsfinale', rarity: 5 as ArtifactRarity },
    { id: 'viridescentvenerer', rarity: 5 as ArtifactRarity },
    { id: 'noblesseoblige', rarity: 5 as ArtifactRarity },
    { id: 'emblemofseveredfate', rarity: 5 as ArtifactRarity },
    { id: 'crimsonwitchofflames', rarity: 5 as ArtifactRarity },
    { id: 'blizzardstrayer', rarity: 5 as ArtifactRarity },
    { id: 'instructor', rarity: 4 as ArtifactRarity },
  ];

  for (let i = 0; i < count; i++) {
    const isUnknown = i === count - 1;
    const preset = knownSets[i % knownSets.length];
    const slot = ALL_SLOTS[i % ALL_SLOTS.length];
    const rarity: ArtifactRarity = isUnknown ? 5 : preset.rarity;
    const level = artifactMaxLevel(rarity);
    const piece = createLegalArtifact({
      id: `mona-src-${i + 1}`,
      setId: isUnknown ? 'gladiatorsfinale' : preset.id,
      slot,
      rarity,
      level,
      seed: seed + 9000 + i * 29,
    });
    const position = SLOT_TO_MONA[slot];
    const setName = isUnknown
      ? 'UnknownTestSet'
      : (tables.canonicalMonaBySetId.get(preset.id) ?? preset.id);
    const mainValue = tables.artifactMain[rarity][piece.mainStat][level];
    doc[position].push({
      id: 10001 + i,
      setName,
      position,
      mainTag: {
        name: STAT_TO_MONA[piece.mainStat],
        value: formatMonaStatValue(piece.mainStat, mainValue),
      },
      normalTags: piece.substats.map(sub => ({
        name: STAT_TO_MONA[sub.stat],
        value: formatMonaStatValue(sub.stat, sub.value),
      })),
      omit: false,
      level,
      star: rarity,
    });
  }
  return doc;
}

/** Serialize a Mona export object to a UTF-8 JSON Buffer suitable for Playwright setInputFiles. */
export function serializeMonaExport(doc: MonaSampleExport): Buffer {
  return Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf8');
}

interface EnkaAvatarSeed {
  avatarId: number;
  weaponItemId: number;
  weaponRank: number;
  weaponIcon: string;
  setId: string;
  constellation: number;
  refinement: number;
  sands: StatKey;
  goblet: StatKey;
  circlet: StatKey;
  preferredSubs: StatKey[];
}

const DEFAULT_ENKA_AVATARS: readonly EnkaAvatarSeed[] = [
  {
    avatarId: 10000003,
    weaponItemId: 11401,
    weaponRank: 4,
    weaponIcon: 'UI_EquipIcon_Sword_Zephyrus',
    setId: 'viridescentvenerer',
    constellation: 0,
    refinement: 1,
    sands: 'attackPercent',
    goblet: 'anemoBonus',
    circlet: 'critRate',
    preferredSubs: ['attackPercent', 'energyRecharge', 'critRate', 'critDamage'],
  },
  {
    avatarId: 10000021,
    weaponItemId: 15401,
    weaponRank: 4,
    weaponIcon: 'UI_EquipIcon_Bow_Zephyrus',
    setId: 'wandererstroupe',
    constellation: 1,
    refinement: 2,
    sands: 'attackPercent',
    goblet: 'pyroBonus',
    circlet: 'critRate',
    preferredSubs: ['critRate', 'critDamage', 'attackPercent', 'elementalMastery'],
  },
  {
    avatarId: 10000015,
    weaponItemId: 11403,
    weaponRank: 4,
    weaponIcon: 'UI_EquipIcon_Sword_Fossil',
    setId: 'noblesseoblige',
    constellation: 2,
    refinement: 3,
    sands: 'attackPercent',
    goblet: 'cryoBonus',
    circlet: 'critDamage',
    preferredSubs: ['critDamage', 'critRate', 'energyRecharge', 'attackPercent'],
  },
  {
    avatarId: 10000032,
    weaponItemId: 11401,
    weaponRank: 4,
    weaponIcon: 'UI_EquipIcon_Sword_Zephyrus',
    setId: 'noblesseoblige',
    constellation: 1,
    refinement: 1,
    sands: 'energyRecharge',
    goblet: 'hpPercent',
    circlet: 'healingBonus',
    preferredSubs: ['energyRecharge', 'hpPercent', 'critRate', 'hp'],
  },
];

/** Generate a valid Enka showcase API response accepted by previewEnkaImport and enkaResponseSchema. */
export function createSampleEnkaResponse(uid = '100000001', seed = DEFAULT_SEED): EnkaSampleResponse {
  if (!/^\d{9,10}$/.test(uid)) {
    throw new Error('createSampleEnkaResponse uid must be 9 to 10 digits.');
  }
  const tables = getTables();
  const avatarInfoList = DEFAULT_ENKA_AVATARS.map((cfg, avatarIdx) => {
    const entry = tables.enkaCatalog.characters[String(cfg.avatarId)];
    if (!entry || entry.skills.length !== 3) {
      throw new Error(`Missing Enka catalog entry for avatar ${cfg.avatarId}`);
    }
    const setNumericId = tables.enkaSetById.get(cfg.setId);
    if (!setNumericId) {
      throw new Error(`Missing Enka numeric set ID for ${cfg.setId}`);
    }
    const skillLevelMap: Record<string, number> = {
      [String(entry.skills[0])]: 9,
      [String(entry.skills[1])]: 9,
      [String(entry.skills[2])]: 9,
    };
    const equipList: Record<string, unknown>[] = ALL_SLOTS.map((slot, slotIdx) => {
      const rarity: ArtifactRarity = 5;
      const level = 20;
      const mainStat: StatKey = slot === 'flower'
        ? 'hp'
        : slot === 'plume'
          ? 'attack'
          : slot === 'sands'
            ? cfg.sands
            : slot === 'goblet'
              ? cfg.goblet
              : cfg.circlet;
      const { substats, affixIds } = buildSubstatsFromRolls(
        rarity,
        level,
        mainStat,
        cfg.preferredSubs,
        seed + 20000 + avatarIdx * 100 + slotIdx * 17,
      );
      const mainValue = tables.artifactMain[rarity][mainStat][level];
      const slotInfo = SLOT_TO_ENKA[slot];
      return {
        itemId: 90000 + avatarIdx * 10 + slotIdx,
        reliquary: {
          level: level + 1,
          appendPropIdList: affixIds,
        },
        flat: {
          rankLevel: rarity,
          itemType: 'ITEM_RELIQUARY',
          icon: `UI_RelicIcon_${setNumericId}_${slotInfo.iconIndex}`,
          equipType: slotInfo.equipType,
          setId: Number(setNumericId),
          reliquaryMainstat: {
            mainPropId: STAT_TO_ENKA[mainStat],
            statValue: formatEnkaStatValue(mainStat, mainValue),
          },
          reliquarySubstats: substats.map(sub => ({
            appendPropId: STAT_TO_ENKA[sub.stat],
            statValue: formatEnkaStatValue(sub.stat, sub.value),
          })),
        },
      };
    });

    equipList.push({
      itemId: cfg.weaponItemId,
      weapon: {
        level: 90,
        promoteLevel: 6,
        affixMap: { [String(cfg.weaponItemId + 100000)]: cfg.refinement - 1 },
      },
      flat: {
        rankLevel: cfg.weaponRank,
        itemType: 'ITEM_WEAPON',
        icon: cfg.weaponIcon,
      },
    });

    return {
      avatarId: cfg.avatarId,
      ...(entry.skillDepotId !== undefined ? { skillDepotId: entry.skillDepotId } : {}),
      propMap: {
        '4001': { val: '90' },
        '1002': { val: '6' },
      },
      ...(cfg.constellation > 0
        ? { talentIdList: Array.from({ length: cfg.constellation }, (_, idx) => idx + 1) }
        : {}),
      skillLevelMap,
      equipList,
    };
  });

  return {
    uid,
    ttl: 60,
    playerInfo: { nickname: 'LeyLineTester' },
    avatarInfoList,
  };
}

/** Create an isolated in-memory Web Storage implementation for unit and workflow tests. */
export function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}
