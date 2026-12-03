import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARCHETYPES,
  BENCHMARK_TEAMS,
  SET_CR_BONUSES,
  resolveCharacterPreset,
} from './benchmark-account-presets.mjs';
import { displayData } from './display-data.mjs';
import { loadContentSchema } from './load-content-schema.mjs';
import { createRuntimeCatalog } from './runtime-catalog.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_TIMESTAMP = '2026-01-01T00:00:00.000Z';

export const BENCHMARK_ACCOUNT_ID = 'benchmark-full-c6-v1';
export const BENCHMARK_ACCOUNT_NAME = '全角色满命测试号';
export const BENCHMARK_ACCOUNT_NOTE = '全154角色满命 24词条标准 35主流配队';

const ACCOUNT_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const SLOT_LABELS = {
  flower: '生之花',
  plume: '死之羽',
  sands: '时之沙',
  goblet: '空之杯',
  circlet: '理之冠',
};

const EFFECTIVE_STAT_GROUPS = [
  { stat: 'critDamage', members: ['critDamage'] },
  { stat: 'critRate', members: ['critRate'] },
  { stat: 'elementalMastery', members: ['elementalMastery'] },
  { stat: 'attack', members: ['attack', 'attackPercent'] },
  { stat: 'defense', members: ['defense', 'defensePercent'] },
  { stat: 'hp', members: ['hp', 'hpPercent'] },
  { stat: 'energyRecharge', members: ['energyRecharge'] },
];

const FILLER_CANDIDATES = [
  'defense',
  'hp',
  'attack',
  'defensePercent',
  'hpPercent',
  'attackPercent',
  'elementalMastery',
  'energyRecharge',
];

const STAT_TO_GROUP = {
  hp: 'hp',
  hpPercent: 'hp',
  attack: 'attack',
  attackPercent: 'attack',
  defense: 'defense',
  defensePercent: 'defense',
  critRate: 'critRate',
  critDamage: 'critDamage',
  elementalMastery: 'elementalMastery',
  energyRecharge: 'energyRecharge',
};

function readJson(relativePath) {
  return JSON.parse(readFileSync(resolve(ROOT, relativePath), 'utf8'));
}

function buildTierTable(rawAffixes) {
  const table = new Map();
  const entries = Object.values(rawAffixes);
  for (const stat of new Set(entries.map(item => item.stat))) {
    const sorted = entries
      .filter(item => item.stat === stat && item.rarity === 5)
      .sort((a, b) => a.value - b.value);
    if (sorted.length === 4) {
      table.set(stat, sorted.map(item => item.value));
    }
  }
  return table;
}

function exactRollValue(tierTable, stat, tiers) {
  const values = tierTable.get(stat);
  if (!values) throw new Error(`Missing 5-star tier values for stat: ${stat}`);
  let micro = 0;
  for (let i = 0; i < 4; i++) {
    micro += tiers[i] * Math.round(values[i] * 1e6);
  }
  return micro / 1e6;
}

function defaultEffectiveGroups(name, metadataCharacters) {
  const manekinBase = name.match(/^(奇偶·(?:男性|女性))（[风岩雷草水火冰]）$/)?.[1];
  if (Object.hasOwn(metadataCharacters, name)) return metadataCharacters[name];
  if (manekinBase && Object.hasOwn(metadataCharacters, manekinBase)) return metadataCharacters[manekinBase];
  if (name.startsWith('旅行者') || /^[空荧]（[风岩雷草水火冰]）$/.test(name)) {
    return metadataCharacters['旅行者'] ?? [];
  }
  return [];
}

function resolveCircletAndCritRolls(baseCR, baseCD, setIds, circletSpec, sandsStat, gobletStat, critBudget) {
  const uniqueSets = new Set(setIds);
  let setCrBonus = 0;
  for (const id of uniqueSets) {
    if (Object.hasOwn(SET_CR_BONUSES, id)) setCrBonus += SET_CR_BONUSES[id];
  }

  let circletStat = circletSpec;
  if (circletSpec === 'critAuto') {
    const preCircletCR = baseCR + setCrBonus;
    circletStat = (preCircletCR >= 0.45 || preCircletCR + 0.311 > 0.78) ? 'critDamage' : 'critRate';
  }

  if (critBudget === undefined) {
    return { circletStat, crRolls: undefined, cdRolls: undefined };
  }

  const preSubCR = baseCR + setCrBonus + (circletStat === 'critRate' ? 0.311 : 0);
  const preSubCD = baseCD + (circletStat === 'critDamage' ? 0.622 : 0);

  const crAllowedPieces = 3
    + (sandsStat === 'critRate' ? 0 : 1)
    + (gobletStat === 'critRate' ? 0 : 1)
    + (circletStat === 'critRate' ? 0 : 1)
    - 1; // flower/plume are always eligible (2) + eligible S/G/C (2..3) = 4..5
  const cdAllowedPieces = 2
    + (sandsStat !== 'critDamage' ? 1 : 0)
    + (gobletStat !== 'critDamage' ? 1 : 0)
    + (circletStat !== 'critDamage' ? 1 : 0);

  const avgCrRoll = 0.03305;
  const avgCdRoll = 0.06605;
  const minCr = Math.max(0, critBudget - cdAllowedPieces * 6);
  const maxSafeCr = Math.max(0, Math.floor((0.96 - preSubCR) / avgCrRoll));
  const maxCr = Math.min(critBudget, crAllowedPieces * 6, maxSafeCr);

  let bestCr = Math.min(maxCr, Math.max(minCr, 0));
  let bestScore = -Infinity;
  for (let cr = minCr; cr <= maxCr; cr++) {
    const cd = critBudget - cr;
    if (cd > cdAllowedPieces * 6) continue;
    const totalCr = preSubCR + cr * avgCrRoll;
    const totalCd = preSubCD + cd * avgCdRoll;
    const clampedCr = Math.min(1, totalCr);
    const ratioPenalty = Math.abs(totalCr * 2 - totalCd) * 0.25;
    const expectedMult = (1 + clampedCr * totalCd) - ratioPenalty;
    if (expectedMult > bestScore) {
      bestScore = expectedMult;
      bestCr = cr;
    }
  }

  return {
    circletStat,
    crRolls: bestCr,
    cdRolls: critBudget - bestCr,
  };
}

function distributeEffectiveRolls(mainStats, rawBudget, tierTable, trackedStats, fillerPriority, minEffPerPiece = 1) {
  const eligibleSlotsFor = stat => ACCOUNT_SLOTS.filter(slot => mainStats[slot] !== stat);
  const adjustedBudget = new Map();
  const orderedStats = Object.keys(rawBudget);

  for (const stat of orderedStats) {
    const count = rawBudget[stat] ?? 0;
    if (count > 0) adjustedBudget.set(stat, count);
  }

  // Clamp any stat exceeding 6 * eligibleSlots and overflow into other budget stats with room.
  let overflow = 0;
  for (const stat of orderedStats) {
    const want = adjustedBudget.get(stat) ?? 0;
    const maxAllowed = eligibleSlotsFor(stat).length * 6;
    if (want > maxAllowed) {
      overflow += want - maxAllowed;
      adjustedBudget.set(stat, maxAllowed);
    }
  }
  if (overflow > 0) {
    for (const stat of [...orderedStats, ...trackedStats]) {
      if (overflow <= 0) break;
      const maxAllowed = eligibleSlotsFor(stat).length * 6;
      const cur = adjustedBudget.get(stat) ?? 0;
      const room = maxAllowed - cur;
      if (room > 0) {
        const give = Math.min(room, overflow);
        adjustedBudget.set(stat, cur + give);
        overflow -= give;
      }
    }
  }

  const pieceEffective = Object.fromEntries(ACCOUNT_SLOTS.map(slot => [slot, new Map()]));
  const pieceEffSum = Object.fromEntries(ACCOUNT_SLOTS.map(slot => [slot, 0]));

  // Scarce/forced stats (least slack) go first; then large stats before small secondary stats.
  const statsByOrder = [...adjustedBudget.keys()].sort((a, b) => {
    const slackA = eligibleSlotsFor(a).length * 6 - adjustedBudget.get(a);
    const slackB = eligibleSlotsFor(b).length * 6 - adjustedBudget.get(b);
    const tightA = slackA <= 6 ? 0 : 1;
    const tightB = slackB <= 6 ? 0 : 1;
    if (tightA !== tightB) return tightA - tightB;
    if (tightA === 0) return slackA - slackB;
    return adjustedBudget.get(b) - adjustedBudget.get(a);
  });

  function canAddEffective(slot, stat) {
    if (mainStats[slot] === stat) return false;
    const map = pieceEffective[slot];
    const current = map.get(stat) ?? 0;
    if (current >= 6) return false;
    const isNew = current === 0;
    // Keep <= 3 effective substats per piece so at least 1 non-effective filler exists whenever effSum < 9.
    if (isNew && map.size >= 3) return false;
    const nextDistinct = isNew ? map.size + 1 : map.size;
    const minNeededForRemaining = 4 - nextDistinct;
    return pieceEffSum[slot] + 1 + minNeededForRemaining <= 9;
  }

  for (const stat of statsByOrder) {
    let rem = adjustedBudget.get(stat) ?? 0;
    const totalWant = rem;
    while (rem > 0) {
      const candidates = ACCOUNT_SLOTS
        .filter(slot => canAddEffective(slot, stat))
        .sort((a, b) => {
          const needA = pieceEffective[a].size < minEffPerPiece && !pieceEffective[a].has(stat) ? 1 : 0;
          const needB = pieceEffective[b].size < minEffPerPiece && !pieceEffective[b].has(stat) ? 1 : 0;
          if (needA !== needB) return needB - needA;
          const countA = pieceEffective[a].get(stat) ?? 0;
          const countB = pieceEffective[b].get(stat) ?? 0;
          if (totalWant <= 4 && minEffPerPiece <= 1) {
            const hasDiff = (countB > 0 ? 1 : 0) - (countA > 0 ? 1 : 0);
            if (hasDiff !== 0) return hasDiff;
          }
          const statCountDiff = countA - countB;
          if (statCountDiff !== 0) return statCountDiff;
          const effDiff = pieceEffSum[a] - pieceEffSum[b];
          if (effDiff !== 0) return effDiff;
          return pieceEffective[a].size - pieceEffective[b].size;
        });
      if (!candidates.length) {
        throw new Error(`Unable to allocate effective roll for ${stat} (${rem} remaining) with mainStats ${JSON.stringify(mainStats)}`);
      }
      const chosen = candidates[0];
      pieceEffective[chosen].set(stat, (pieceEffective[chosen].get(stat) ?? 0) + 1);
      pieceEffSum[chosen] += 1;
      rem -= 1;
    }
  }

  let oddParity = 0;
  return ACCOUNT_SLOTS.map((slot, slotIndex) => {
    const map = new Map(pieceEffective[slot]);
    let total = pieceEffSum[slot];
    const fillers = [];
    for (const candidate of fillerPriority) {
      if (map.size >= 4) break;
      if (candidate === mainStats[slot] || map.has(candidate)) continue;
      map.set(candidate, 1);
      fillers.push(candidate);
      total += 1;
    }
    if (map.size !== 4) {
      throw new Error(`Could not fill 4 distinct substats for slot ${slot} (main=${mainStats[slot]})`);
    }
    let cursor = 0;
    const fillTargets = fillers.length ? fillers : [...map.keys()];
    while (total < 9) {
      const stat = fillTargets[cursor % fillTargets.length];
      const cur = map.get(stat);
      if (cur < 6) {
        map.set(stat, cur + 1);
        total += 1;
      }
      cursor += 1;
      if (cursor > 100) throw new Error(`Filler loop overflow on ${slot}`);
    }

    const substats = [...map.entries()].map(([stat, rolls]) => {
      const lowFirst = (rolls % 2 === 1) && ((oddParity++ % 2) === 1);
      const low = lowFirst ? Math.ceil(rolls / 2) : Math.floor(rolls / 2);
      const high = rolls - low;
      const tiers = [0, low, high, 0];
      const value = exactRollValue(tierTable, stat, tiers);
      return { stat, value, rolls, tiers };
    });

    return { slot, slotIndex, mainStat: mainStats[slot], substats };
  });
}

function portableSource(source) {
  return source.kind === 'recording'
    ? { id: source.id, kind: source.kind, reference: source.id }
    : { id: source.id, kind: 'definition' };
}

export function packBenchmarkAccountBundle(records, scope, activeAccountId, schemas) {
  const payload = {
    schemaVersion: schemas.APP_VERSION,
    kind: 'account-bundle',
    scope,
    exportedAt: records[0]?.meta.updatedAt ?? DEFAULT_TIMESTAMP,
    ...(activeAccountId ? { activeAccountId } : {}),
    accounts: records,
  };

  const content = {
    characters: new Map(),
    weapons: new Map(),
    sets: new Map(),
    mainStats: new Map(),
    curves: new Map(),
  };
  const signatureCache = new WeakMap();
  function cachedSignature(value) {
    if (value && typeof value === 'object') {
      const cached = signatureCache.get(value);
      if (cached !== undefined) return cached;
      const computed = schemas.canonicalJson(value);
      signatureCache.set(value, computed);
      return computed;
    }
    return schemas.canonicalJson(value);
  }
  function store(group, key, data) {
    const previous = content[group].get(key);
    if (previous !== undefined && cachedSignature(previous) !== cachedSignature(data)) {
      throw new Error(`Conflicting content definition for key: ${key}`);
    }
    content[group].set(key, data);
    return key;
  }

  function walk(value) {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    if (value.kind === 'calculation-build') {
      const { character, weapon, sets, artifactMain, ...rest } = value;
      const characterMeta = schemas.characterMetadataSchema.parse(character.metadata);
      const weaponMeta = weapon === null ? null : schemas.weaponMetadataSchema.parse(weapon.metadata);
      const setMetas = sets.map(set => schemas.artifactSetMetadataSchema.parse(set.metadata));
      for (const stat of ['hp', 'attack', 'defense']) {
        const key = characterMeta.progression.curveIds[stat];
        if (!Object.hasOwn(characterMeta.curves ?? {}, key)) {
          store('curves', key, character.progression.curves[stat]);
        }
      }
      return {
        ...rest,
        sources: rest.sources.map(portableSource),
        character: store('characters', schemas.contentEntryKey(characterMeta, characterMeta), characterMeta),
        weapon: weaponMeta === null ? null : store('weapons', schemas.contentEntryKey(weaponMeta, weaponMeta), weaponMeta),
        sets: setMetas.map(meta => store('sets', schemas.contentEntryKey(meta, meta), meta)),
        artifactMain: store('mainStats', rest.dataVersion, artifactMain),
      };
    }
    if (Array.isArray(value.sources) && value.runtimeVersion && Array.isArray(value.requiredFeatures)) {
      return { ...value, sources: value.sources.map(portableSource) };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
  }

  const document = walk(payload);
  return {
    schemaVersion: schemas.APP_VERSION,
    kind: 'account-bundle',
    document,
    content: Object.fromEntries(
      Object.entries(content).map(([group, map]) => [group, Object.fromEntries(map)]),
    ),
  };
}

export async function buildBenchmarkAccountRecord(options = {}) {
  const timestamp = options.timestamp ?? DEFAULT_TIMESTAMP;
  const catalog = await createRuntimeCatalog();
  const schemas = await loadContentSchema('/src/schema/src/index.ts');
  const engine = await loadContentSchema('/src/engine/src/index.ts');

  const artifactMain = readJson('src/game-data/data/tables/artifact-main.json');
  const common = readJson('src/game-data/data/calculation/common.json');
  const sources = common.sources.filter(source => source.id === 'content.artifact-main');
  const artifactMainSourceRefs = ['content.artifact-main'];
  const tierTable = buildTierTable(displayData('artifact-rolls'));
  const effectiveMeta = displayData('character-effective-stats').characters;

  const characters = [];
  const artifacts = [];
  const effectiveStatsExtras = {};
  const characterLookup = new Map();

  for (const charId of catalog.inventory.characters) {
    const charDef = await catalog.get('characters', charId);
    const preset = resolveCharacterPreset(charDef);
    const weaponDef = await catalog.get('weapons', preset.weapon);
    if (weaponDef.weaponType !== charDef.identity.weaponType) {
      throw new Error(`Weapon type mismatch for ${charId}: character wants ${charDef.identity.weaponType}, weapon ${preset.weapon} is ${weaponDef.weaponType}`);
    }

    const setTuple = Array.isArray(preset.set)
      ? [preset.set[0], preset.set[0], preset.set[0], preset.set[1], preset.set[1]]
      : [preset.set, preset.set, preset.set, preset.set, preset.set];
    const uniqueSetIds = [...new Set(setTuple)];
    const setDefs = new Map();
    for (const setId of uniqueSetIds) {
      setDefs.set(setId, await catalog.get('sets', setId));
    }

    const hasSkill = charDef.talents.some(talent => talent.category === 'skill');
    const hasBurst = charDef.talents.some(talent => talent.category === 'burst');
    const constellation = charDef.constellations.length;
    const level = 90;
    const ascension = 6;
    const talents = { normal: 10, skill: hasSkill ? 10 : 1, burst: hasBurst ? 10 : 1 };
    const weaponLevel = 90;
    const weaponAscension = Math.min(6, weaponDef.promotion.length - 1);
    const refinement = Math.min(5, weaponDef.maxRefinement);

    const accountBuild = schemas.buildSchema.parse({
      schemaVersion: schemas.APP_VERSION,
      kind: 'calculation-build',
      dataVersion: catalog.inventory.dataVersion,
      artifactMain,
      sources,
      artifactMainSourceRefs,
      character: charDef,
      weapon: weaponDef,
      sets: [],
      artifacts: [],
      level,
      ascension,
      constellation,
      talents,
      weaponLevel,
      weaponAscension,
      refinement,
    });

    const basePanel = engine.resolveEquipmentPanel(accountBuild);
    const baseCR = basePanel.stats.critRate ?? 0.05;
    const baseCD = basePanel.stats.critDamage ?? 0.50;

    const archetype = ARCHETYPES[preset.archetype];
    if (!archetype) throw new Error(`Unknown archetype: ${preset.archetype}`);
    const critBudget = archetype.rolls.critAuto;
    const { circletStat, crRolls, cdRolls } = resolveCircletAndCritRolls(
      baseCR,
      baseCD,
      setTuple,
      preset.circlet,
      preset.sands,
      preset.goblet,
      critBudget,
    );

    const rawBudget = {};
    for (const [key, value] of Object.entries(archetype.rolls)) {
      if (key === 'critAuto') {
        if (crRolls > 0) rawBudget.critRate = crRolls;
        if (cdRolls > 0) rawBudget.critDamage = cdRolls;
      } else if (value > 0) {
        rawBudget[key] = value;
      }
    }

    const defaultGroups = defaultEffectiveGroups(charDef.identity.name, effectiveMeta);
    const archetypeGroups = new Set(archetype.stats.map(stat => STAT_TO_GROUP[stat]).filter(Boolean));
    const neededGroups = new Set([...defaultGroups, ...archetypeGroups]);
    const hasExtraGroups = [...archetypeGroups].some(group => !defaultGroups.includes(group));
    const charAccountId = `bench-char-${charId}`;
    if (hasExtraGroups) {
      effectiveStatsExtras[`${BENCHMARK_ACCOUNT_ID}/${charAccountId}`] = EFFECTIVE_STAT_GROUPS
        .filter(group => neededGroups.has(group.stat))
        .flatMap(group => group.members);
    }

    const nonEffectiveFillers = FILLER_CANDIDATES.filter(stat => !neededGroups.has(STAT_TO_GROUP[stat]));
    const nonArchetypeFillers = FILLER_CANDIDATES.filter(stat => !archetypeGroups.has(STAT_TO_GROUP[stat]));
    const fillerPriority = [...new Set([...nonEffectiveFillers, ...nonArchetypeFillers, ...FILLER_CANDIDATES])];
    const minEffPerPiece = Math.max(0, 4 - nonEffectiveFillers.length);

    const mainStats = {
      flower: 'hp',
      plume: 'attack',
      sands: preset.sands,
      goblet: preset.goblet,
      circlet: circletStat,
    };

    const generatedPieces = distributeEffectiveRolls(
      mainStats,
      rawBudget,
      tierTable,
      archetype.stats,
      fillerPriority,
      minEffPerPiece,
    );

    const equipment = {};
    const equippedItems = [];
    for (const piece of generatedPieces) {
      const setId = setTuple[piece.slotIndex];
      const setDef = setDefs.get(setId);
      const itemId = `bench-art-${charId}-${piece.slot}`;
      const realItem = schemas.artifactItemSchema.parse({
        id: itemId,
        setId,
        slot: piece.slot,
        rarity: 5,
        level: 20,
        mainStat: piece.mainStat,
        substats: piece.substats,
      });
      equipment[piece.slot] = itemId;
      artifacts.push({
        id: itemId,
        rollSource: 'manual',
        name: `${setDef.name} ${SLOT_LABELS[piece.slot]}`,
        slot: piece.slot,
        attack: 0,
        real: realItem,
      });
      equippedItems.push(realItem);
    }

    const teamBuild = schemas.buildSchema.parse({
      ...accountBuild,
      sets: [...setDefs.values()],
      artifacts: equippedItems.map(item => ({
        ...item,
        inventory: { accountId: BENCHMARK_ACCOUNT_ID, itemId: item.id },
        sourceRefs: [],
      })),
    });

    const fullPanel = engine.resolveBuild(teamBuild);
    const invalidIssues = fullPanel.issues.filter(issue => issue.code === 'invalid-input');
    if (invalidIssues.length) {
      throw new Error(`Invalid build for ${charId}: ${invalidIssues.map(i => i.message).join('; ')}`);
    }

    const accountChar = {
      id: charAccountId,
      name: charDef.identity.name,
      attack: 0,
      weapon: weaponDef.name,
      equipment,
      build: accountBuild,
    };
    characters.push(accountChar);
    characterLookup.set(charId, { charDef, accountChar, teamBuild });
  }

  const account = schemas.accountSchema.parse({
    schemaVersion: schemas.APP_VERSION,
    kind: 'account',
    id: BENCHMARK_ACCOUNT_ID,
    name: BENCHMARK_ACCOUNT_NAME,
    characters,
    artifacts,
  });

  const teams = BENCHMARK_TEAMS.map(team => {
    const projectId = `bench-proj-${team.id}`;
    const definitions = [];
    const actors = [];
    const slots = [];
    for (const charId of team.members) {
      const entry = characterLookup.get(charId);
      if (!entry) throw new Error(`Unknown team member ${charId} in team ${team.id}`);
      const { charDef, accountChar, teamBuild } = entry;
      const actorId = `bench-actor-${team.id}-${charId}`;
      const source = { kind: 'preset', reference: teamBuild.dataVersion, verified: true };
      definitions.push(
        { id: `${actorId}-character`, name: `${charDef.identity.name} · 角色快照`, version: teamBuild.dataVersion, source, nodes: [], effects: [] },
        { id: `${actorId}-weapon`, name: `${teamBuild.weapon.name} · 武器快照`, version: teamBuild.dataVersion, source, nodes: [], effects: [] },
        { id: `${actorId}-real-damage`, name: `${charDef.identity.name} · 真实技能伤害`, version: teamBuild.dataVersion, source, nodes: [{ id: 'real-damage', op: 'game-damage' }], damage: 'real-damage', effects: [] },
      );
      actors.push({
        id: actorId,
        name: accountChar.name,
        character: `${actorId}-character`,
        weapon: `${actorId}-weapon`,
        element: charDef.identity.element,
        inputs: {},
        build: teamBuild,
      });
      slots.push({
        actorId,
        configuration: {
          accountId: BENCHMARK_ACCOUNT_ID,
          characterId: accountChar.id,
          presetId: '',
        },
      });
    }

    const project = schemas.projectSchema.parse({
      schemaVersion: schemas.APP_VERSION,
      rulesVersion: 'timeline-v1',
      id: projectId,
      revision: '1',
      definitions,
      candidate: { id: `${projectId}-candidate`, actors },
      conditions: {},
      timeline: [],
      objective: {},
    });

    return {
      id: `bench-team-${team.id}`,
      accountId: BENCHMARK_ACCOUNT_ID,
      name: team.name,
      project,
      slots,
    };
  });

  const record = {
    meta: {
      id: BENCHMARK_ACCOUNT_ID,
      name: BENCHMARK_ACCOUNT_NAME,
      note: BENCHMARK_ACCOUNT_NOTE,
      order: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    account,
    extras: {
      loadouts: [],
      combinations: [],
      teams,
      characterFavorites: {},
      artifactFavorites: {},
      effectiveStats: effectiveStatsExtras,
    },
  };

  const bundle = packBenchmarkAccountBundle([record], 'single', BENCHMARK_ACCOUNT_ID, schemas);
  return { record, bundle, schemas };
}
