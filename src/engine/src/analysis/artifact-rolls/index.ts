import {
  artifactInitialSubstatCounts,
  substatStatKeys,
  type ArtifactItem,
  type ArtifactRollAffixEntry,
  type ArtifactRollAffixTable,
  type ArtifactRollTiers,
  type FiveStarSubstatTierTable,
  type StatKey,
} from '@leyline/schema';

export type ArtifactRollTierTuple = readonly [number, number, number, number];

interface SubstatTierCandidate {
  rolls: number;
  tiers: ArtifactRollTiers;
  value: number;
  tierUnits: number;
  quality: number;
  multiplicity: number;
  probability: number;
}

export interface SubstatRollDistribution {
  stat: StatKey;
  rarity: number;
  observedValue: number;
  displayValue: number;
  source: 'recorded' | 'reconstructed';
  tierUnits: number;
  rolls: number[];
  candidates: SubstatTierCandidate[];
  valueRange: { min: number; max: number; expected: number };
  qualityRange: { min: number; max: number; expected: number };
}

export interface UpgradeCountRange {
  min: number;
  max: number;
  recorded: boolean;
}

export interface SnapSubstatResult {
  value: number;
  snapped: boolean;
}

export interface ArtifactRollAnalyzer {
  tierValues(stat: StatKey, rarity: number): ArtifactRollTierTuple | undefined;
  exactRollValue(stat: StatKey, rarity: number, tiers: readonly [number, number, number, number]): number | undefined;
  averageRollCount(stat: StatKey, value: number, rarity: number): number | undefined;
  recordedRolls(artifact: ArtifactItem, ids: readonly number[] | undefined): void;
  reconstructSubstatDistribution(stat: StatKey, value: number, rarity: number, allowedRolls?: readonly number[]): SubstatRollDistribution | undefined;
  reconstructArtifactDistributions(artifact: ArtifactItem, options?: { tolerant?: boolean }): (SubstatRollDistribution | undefined)[];
  legalSubstatDisplayValues(stat: StatKey, rarity: number, maxRolls?: number): number[];
  snapSubstatValue(stat: StatKey, value: number, rarity: number, maxRolls?: number): SnapSubstatResult | undefined;
  upgradeCounts(artifact: ArtifactItem): (UpgradeCountRange | undefined)[];
  preferredUpgradeCounts(artifact: ArtifactItem): (UpgradeCountRange | undefined)[];
  confirmedUpgradeCounts(artifact: ArtifactItem): (UpgradeCountRange | undefined)[];
  legalUpgradeHistories(artifact: ArtifactItem): number[][];
  cycleUpgradeHistory(artifact: ArtifactItem, index: number): boolean;
}

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;
const TIER_MULTIPLIERS = [7, 8, 9, 10] as const;
const FLAT_SUBSTATS = new Set<StatKey>(['hp', 'attack', 'defense', 'elementalMastery']);

const statScale = (stat: StatKey) => (FLAT_SUBSTATS.has(stat) ? 1 : 1000);
const displayedKey = (stat: StatKey, value: number) => Math.round(value * statScale(stat) + 1e-7);
const maxRarityRolls = (rarity: number) => (rarity === 4 ? 4 : rarity === 5 ? 6 : 0);

/** Maximum roll count a single substat can reach at the given rarity and enhancement level. */
export function maxSingleSubstatRolls(rarity: number, level: number): number {
  const upgrades = Math.floor(Math.max(0, level) / 4);
  return rarity === 4 ? Math.max(1, upgrades) : upgrades + 1;
}

function matchesEnkaDisplay(stat: StatKey, exactValue: number, flatValue: number): boolean {
  const scale = statScale(stat);
  const flatKey = displayedKey(stat, flatValue);
  if (displayedKey(stat, exactValue) === flatKey) return true;
  const scaled = exactValue * scale;
  const floor = Math.floor(scaled);
  // Enka flat display may use round-half-to-even on exact .5 / .05% sums while the game UI rounds half-up.
  if (Math.abs((scaled - floor) - 0.5) <= 1e-6) return flatKey === (floor % 2 === 0 ? floor : floor + 1);
  return false;
}

function summarizeDistribution(
  stat: StatKey,
  rarity: number,
  observedValue: number,
  displayValue: number,
  source: 'recorded' | 'reconstructed',
  entries: SubstatTierCandidate[],
): SubstatRollDistribution {
  const rolls = [...new Set(entries.map(c => c.rolls))].sort((a, b) => a - b);
  let minValue = Infinity;
  let maxValue = -Infinity;
  let expectedValue = 0;
  let minQuality = Infinity;
  let maxQuality = -Infinity;
  let expectedQuality = 0;
  for (const c of entries) {
    if (c.value < minValue) minValue = c.value;
    if (c.value > maxValue) maxValue = c.value;
    expectedValue += c.value * c.probability;
    if (c.quality < minQuality) minQuality = c.quality;
    if (c.quality > maxQuality) maxQuality = c.quality;
    expectedQuality += c.quality * c.probability;
  }
  return {
    stat,
    rarity,
    observedValue,
    displayValue,
    source,
    tierUnits: entries[0].tierUnits,
    rolls,
    candidates: entries,
    valueRange: { min: minValue, max: maxValue, expected: expectedValue },
    qualityRange: { min: minQuality, max: maxQuality, expected: expectedQuality },
  };
}

function buildPrecomputedEntries(stat: StatKey, rarity: number, values: ArtifactRollTierTuple) {
  const limit = maxRarityRolls(rarity);
  if (!limit) return [];
  const microTiers = values.map(value => Math.round(value * 1e6));
  const scale = statScale(stat);
  const entries: {
    rolls: number;
    tiers: ArtifactRollTiers;
    value: number;
    displayKey: number;
    enkaBankerKey?: number;
    displayValue: number;
    tierUnits: number;
    quality: number;
    multiplicity: number;
  }[] = [];
  for (let rolls = 1; rolls <= limit; rolls++) {
    for (let c1 = 0; c1 <= rolls; c1++) {
      for (let c2 = 0; c2 <= rolls - c1; c2++) {
        for (let c3 = 0; c3 <= rolls - c1 - c2; c3++) {
          const c4 = rolls - c1 - c2 - c3;
          const value = (c1 * microTiers[0] + c2 * microTiers[1] + c3 * microTiers[2] + c4 * microTiers[3]) / 1e6;
          const displayKey = displayedKey(stat, value);
          const scaled = value * scale;
          const floor = Math.floor(scaled);
          const enkaBankerKey = Math.abs((scaled - floor) - 0.5) <= 1e-6 && floor % 2 === 0 ? floor : undefined;
          const tierUnits = c1 * TIER_MULTIPLIERS[0] + c2 * TIER_MULTIPLIERS[1] + c3 * TIER_MULTIPLIERS[2] + c4 * TIER_MULTIPLIERS[3];
          entries.push({
            rolls,
            tiers: [c1, c2, c3, c4],
            value,
            displayKey,
            ...(enkaBankerKey !== undefined ? { enkaBankerKey } : {}),
            displayValue: displayKey / scale,
            tierUnits,
            quality: tierUnits / (10 * rolls),
            multiplicity: FACTORIAL[rolls] / (FACTORIAL[c1] * FACTORIAL[c2] * FACTORIAL[c3] * FACTORIAL[c4]),
          });
        }
      }
    }
  }
  return entries;
}

function snapValueWithLegal(
  entries: readonly ReturnType<typeof buildPrecomputedEntries>[number][],
  legal: readonly number[],
  value: number,
): SnapSubstatResult | undefined {
  if (!entries.length) return undefined;
  if (entries.some(e => Math.abs(e.value - value) <= 1e-6)) return { value, snapped: false };
  if (!legal.length) return undefined;
  for (const c of legal) if (Math.abs(c - value) <= 1e-9) return { value: c, snapped: false };
  let best = legal[0];
  let bestDiff = Math.abs(best - value);
  for (let i = 1; i < legal.length; i++) {
    const diff = Math.abs(legal[i] - value);
    if (diff < bestDiff - 1e-12) {
      best = legal[i];
      bestDiff = diff;
    }
  }
  return { value: best, snapped: true };
}

function applyRecordedRollIds(
  affixMeta: ReadonlyMap<string, ArtifactRollAffixEntry & { tierIndex: 0 | 1 | 2 | 3 }>,
  exactRollValue: (stat: StatKey, rarity: number, tiers: readonly [number, number, number, number]) => number | undefined,
  artifact: ArtifactItem,
  ids: readonly number[] | undefined,
): void {
  if (!ids?.length) return;
  const entries = ids.map(id => affixMeta.get(String(id)));
  if (entries.some(item => !item || item.rarity !== artifact.rarity)) return;
  if (entries.some(item => !artifact.substats.some(sub => sub.stat === item!.stat))) return;
  const updates: { sub: ArtifactItem['substats'][number]; rolls: number; tiers: ArtifactRollTiers; exactValue: number }[] = [];
  for (const sub of artifact.substats) {
    const matched = entries.filter((item): item is NonNullable<typeof item> => Boolean(item && item.stat === sub.stat));
    if (!matched.length) return;
    const tiers: [number, number, number, number] = [0, 0, 0, 0];
    for (const item of matched) tiers[item.tierIndex] += 1;
    const exactValue = exactRollValue(sub.stat, artifact.rarity, tiers);
    if (exactValue === undefined || !matchesEnkaDisplay(sub.stat, exactValue, sub.value)) return;
    updates.push({ sub, rolls: matched.length, tiers, exactValue });
  }
  for (const { sub, rolls, tiers, exactValue } of updates) {
    sub.rolls = rolls;
    sub.tiers = tiers;
    sub.value = exactValue;
  }
}

/**
 * Create an isolated, pure artifact substat roll analyzer from an injected affix table.
 * All precomputed lookup tables stay strictly scoped inside the returned instance.
 */
export function createArtifactRollAnalyzer(affixes: ArtifactRollAffixTable): ArtifactRollAnalyzer {
  const averages = new Map<string, number>();
  const tierTables = new Map<string, ArtifactRollTierTuple>();
  const affixMeta = new Map<string, ArtifactRollAffixEntry & { tierIndex: 0 | 1 | 2 | 3 }>();
  const distributionTables = new Map<string, ReturnType<typeof buildPrecomputedEntries>>();
  const candidatesCache = new Map<string, number[]>();
  const stats = new Set(Object.values(affixes).map(item => item.stat));

  for (const rarity of [4, 5]) {
    for (const stat of stats) {
      const entries = Object.entries(affixes)
        .filter(([, item]) => item.stat === stat && item.rarity === rarity)
        .sort(([, a], [, b]) => a.value - b.value);
      if (entries.length !== 4) continue;
      const key = `${rarity}/${stat}`;
      const values: ArtifactRollTierTuple = [entries[0][1].value, entries[1][1].value, entries[2][1].value, entries[3][1].value];
      tierTables.set(key, values);
      averages.set(key, (values[0] + values[1] + values[2] + values[3]) / 4);
      entries.forEach(([id, item], index) => {
        affixMeta.set(id, { ...item, tierIndex: index as 0 | 1 | 2 | 3 });
      });
    }
  }

  function exactRollValue(stat: StatKey, rarity: number, tiers: readonly [number, number, number, number]): number | undefined {
    const values = tierTables.get(`${rarity}/${stat}`);
    if (!values || tiers.length !== 4) return undefined;
    let micro = 0;
    for (let i = 0; i < 4; i++) {
      if (!Number.isInteger(tiers[i]) || tiers[i] < 0) return undefined;
      micro += tiers[i] * Math.round(values[i] * 1e6);
    }
    return micro / 1e6;
  }

  function getPrecomputedEntries(stat: StatKey, rarity: number) {
    const key = `${rarity}/${stat}`;
    const cached = distributionTables.get(key);
    if (cached) return cached;
    const values = tierTables.get(key);
    if (!values) return [];
    const entries = buildPrecomputedEntries(stat, rarity, values);
    distributionTables.set(key, entries);
    return entries;
  }

  function matchEntries(stat: StatKey, value: number, rarity: number, allowedRolls?: readonly number[], tolerant = false) {
    if (!Number.isFinite(value) || value <= 0) return [];
    const entries = getPrecomputedEntries(stat, rarity);
    if (!entries.length) return [];
    const allowed = allowedRolls ? new Set(allowedRolls) : undefined;
    const key = displayedKey(stat, value);
    const dispValue = key / statScale(stat);
    let matches = entries.filter(
      e => (!allowed || allowed.has(e.rolls)) && (e.displayKey === key || e.enkaBankerKey === key),
    );
    if (!matches.length && tolerant) matches = entries.filter(e => (!allowed || allowed.has(e.rolls)) && Math.abs(e.displayKey - key) <= 1);
    if (!matches.length) return [];
    if (Math.abs(value - dispValue) > 1e-9) {
      const exactMatches = matches.filter(e => Math.abs(e.value - value) <= 1e-6);
      if (exactMatches.length) return exactMatches;
    }
    return matches;
  }

  function recordedRolls(artifact: ArtifactItem, ids: readonly number[] | undefined): void {
    applyRecordedRollIds(affixMeta, exactRollValue, artifact, ids);
  }

  function getPossibleRollCounts(stat: StatKey, value: number, rarity: number, max: number, tolerant = false): number[] {
    const key = `${stat}/${value}/${rarity}/${max}/${tolerant ? 1 : 0}`;
    const cached = candidatesCache.get(key);
    if (cached) return cached;
    const allowed = Array.from({ length: Math.max(0, Math.min(max, maxRarityRolls(rarity))) }, (_, i) => i + 1);
    const counts = [...new Set(matchEntries(stat, value, rarity, allowed, tolerant).map(e => e.rolls))].sort((a, b) => a - b);
    if (candidatesCache.size > 2000) candidatesCache.clear();
    candidatesCache.set(key, counts);
    return counts;
  }

  function legalRollConfigs(artifact: ArtifactItem, tolerant = false): number[][] {
    const upgrades = Math.floor(artifact.level / 4);
    const maxSingle = maxSingleSubstatRolls(artifact.rarity, artifact.level);
    const totals = artifactInitialSubstatCounts(artifact.rarity)
      .filter(initial => Math.min(4, initial + upgrades) === artifact.substats.length)
      .map(initial => initial + upgrades);
    const choices = artifact.substats.map(sub => {
      if (sub.rolls !== undefined) return [sub.rolls];
      if (tolerant && sub.tiers) {
        const sum = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
        if (sum >= 1 && sum <= maxSingle) return [sum];
      }
      return getPossibleRollCounts(sub.stat, sub.value, artifact.rarity, maxSingle, tolerant);
    });
    const valid: number[][] = [];
    function visit(index: number, counts: number[]) {
      if (index === choices.length) {
        if (totals.includes(counts.reduce((a, b) => a + b, 0))) valid.push(counts);
        return;
      }
      for (const count of choices[index]) visit(index + 1, [...counts, count]);
    }
    visit(0, []);
    return valid;
  }

  function reconstructSubstat(
    stat: StatKey,
    value: number,
    rarity: number,
    allowedRolls?: readonly number[],
    tolerant = false,
  ): SubstatRollDistribution | undefined {
    const matches = matchEntries(stat, value, rarity, allowedRolls, tolerant);
    if (!matches.length) return undefined;
    const weights = matches.map(e => e.multiplicity / (4 ** e.rolls));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    if (!(totalWeight > 0)) return undefined;
    const candidates: SubstatTierCandidate[] = matches.map((e, i) => ({
      rolls: e.rolls,
      tiers: [...e.tiers] as ArtifactRollTiers,
      value: e.value,
      tierUnits: e.tierUnits,
      quality: e.quality,
      multiplicity: e.multiplicity,
      probability: weights[i] / totalWeight,
    }));
    return summarizeDistribution(stat, rarity, value, matches[0].displayValue, 'reconstructed', candidates);
  }

  function reconstructArtifactDistributions(
    artifact: ArtifactItem,
    options?: { tolerant?: boolean },
  ): (SubstatRollDistribution | undefined)[] {
    const tolerant = options?.tolerant === true;
    const valid = legalRollConfigs(artifact, tolerant);
    const maxSingle = maxSingleSubstatRolls(artifact.rarity, artifact.level);
    return artifact.substats.map((sub, index) => {
      if (sub.tiers?.length === 4) {
        const rolls = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
        const exact = rolls >= 1 && rolls <= maxSingle && (sub.rolls === undefined || sub.rolls === rolls)
          ? exactRollValue(sub.stat, artifact.rarity, sub.tiers)
          : undefined;
        if (exact !== undefined && matchesEnkaDisplay(sub.stat, exact, sub.value)) {
          const tiers = [...sub.tiers] as ArtifactRollTiers;
          const tierUnits = tiers[0] * TIER_MULTIPLIERS[0] + tiers[1] * TIER_MULTIPLIERS[1] + tiers[2] * TIER_MULTIPLIERS[2] + tiers[3] * TIER_MULTIPLIERS[3];
          const displayValue = displayedKey(sub.stat, exact) / statScale(sub.stat);
          const multiplicity = FACTORIAL[rolls] / (FACTORIAL[tiers[0]] * FACTORIAL[tiers[1]] * FACTORIAL[tiers[2]] * FACTORIAL[tiers[3]]);
          return summarizeDistribution(sub.stat, artifact.rarity, sub.value, displayValue, 'recorded', [{
            rolls, tiers, value: exact, tierUnits, quality: tierUnits / (10 * rolls), multiplicity, probability: 1,
          }]);
        }
      }
      if (!valid.length) {
        if (!tolerant) return undefined;
        const fallback = sub.rolls !== undefined && sub.rolls >= 1 && sub.rolls <= maxSingle
          ? [sub.rolls]
          : getPossibleRollCounts(sub.stat, sub.value, artifact.rarity, maxSingle, true);
        return fallback.length ? reconstructSubstat(sub.stat, sub.value, artifact.rarity, fallback, true) : undefined;
      }
      const allowedRolls = [...new Set(valid.map(row => row[index]))].sort((a, b) => a - b);
      return reconstructSubstat(sub.stat, sub.value, artifact.rarity, allowedRolls, tolerant);
    });
  }

  function legalSubstatDisplayValues(stat: StatKey, rarity: number, maxRolls = maxRarityRolls(rarity)): number[] {
    const limit = Math.min(Math.max(0, Math.floor(maxRolls)), maxRarityRolls(rarity));
    if (!limit) return [];
    const values = new Set<number>();
    for (const e of getPrecomputedEntries(stat, rarity)) if (e.rolls <= limit) values.add(e.displayValue);
    return [...values].sort((a, b) => a - b);
  }

  function snapSubstatValue(stat: StatKey, value: number, rarity: number, maxRolls = maxRarityRolls(rarity)): SnapSubstatResult | undefined {
    const limit = Math.min(Math.max(0, Math.floor(maxRolls)), maxRarityRolls(rarity));
    if (!Number.isFinite(value) || value <= 0 || !limit) return undefined;
    return snapValueWithLegal(
      getPrecomputedEntries(stat, rarity).filter(e => e.rolls <= limit),
      legalSubstatDisplayValues(stat, rarity, limit),
      value,
    );
  }

  function upgradeCounts(artifact: ArtifactItem): (UpgradeCountRange | undefined)[] {
    const valid = legalRollConfigs(artifact);
    return artifact.substats.map((sub, i) => (valid.length
      ? { min: Math.min(...valid.map(r => r[i])) - 1, max: Math.max(...valid.map(r => r[i])) - 1, recorded: sub.rolls !== undefined }
      : undefined));
  }

  function preferredUpgradeCounts(artifact: ArtifactItem): (UpgradeCountRange | undefined)[] {
    const valid = legalRollConfigs(artifact);
    valid.sort((a, b) => a.reduce((s, n) => s + n, 0) - b.reduce((s, n) => s + n, 0)
      || a.reduce((d, n, i) => d || n - b[i], 0));
    const selected = valid[0];
    return artifact.substats.map((sub, i) => (selected
      ? { min: selected[i] - 1, max: selected[i] - 1, recorded: sub.rolls !== undefined }
      : undefined));
  }

  function legalUpgradeHistories(artifact: ArtifactItem): number[][] {
    const stripped = { ...artifact, substats: artifact.substats.map(({ stat, value }) => ({ stat, value })) };
    return legalRollConfigs(stripped).map(counts => counts.map(c => c - 1));
  }

  function cycleUpgradeHistory(artifact: ArtifactItem, index: number): boolean {
    const histories = legalUpgradeHistories(artifact);
    const choices = [...new Set(histories.map(c => c[index]))].sort((a, b) => a - b);
    if (choices.length < 2) return false;
    const current = artifact.substats.map((sub, i) => (
      sub.rolls === undefined ? (preferredUpgradeCounts(artifact)[i]?.min ?? -1) : sub.rolls - 1
    ));
    const target = choices[(choices.indexOf(current[index]) + 1) % choices.length];
    const selected = histories
      .filter(c => c[index] === target)
      .sort((a, b) => a.reduce((s, n, i) => s + Math.abs(n - current[i]), 0) - b.reduce((s, n, i) => s + Math.abs(n - current[i]), 0))[0];
    artifact.substats.forEach((sub, i) => {
      sub.rolls = selected[i] + 1;
      delete sub.tiers;
    });
    return true;
  }

  return {
    tierValues: (stat, rarity) => tierTables.get(`${rarity}/${stat}`),
    exactRollValue,
    averageRollCount: (stat, value, rarity) => {
      const avg = averages.get(`${rarity}/${stat}`);
      return avg && Number.isFinite(value) && value >= 0 ? value / avg : undefined;
    },
    recordedRolls,
    reconstructSubstatDistribution: (stat, value, rarity, allowedRolls) => reconstructSubstat(stat, value, rarity, allowedRolls),
    reconstructArtifactDistributions,
    legalSubstatDisplayValues,
    snapSubstatValue,
    upgradeCounts,
    preferredUpgradeCounts,
    confirmedUpgradeCounts: artifact => upgradeCounts(artifact).map(c => (c && c.min === c.max ? c : undefined)),
    legalUpgradeHistories,
    cycleUpgradeHistory,
  };
}

/** Create a 5-star-only roll analyzer from a sorted 4-tier substat table, sharing the unified micro-units kernel. */
export function createFiveStarRollAnalyzer(substatTiers: FiveStarSubstatTierTable): ArtifactRollAnalyzer {
  const affixes: Record<string, ArtifactRollAffixEntry> = {};
  let synthId = 500000;
  for (const stat of substatStatKeys) {
    const tiers = substatTiers[stat];
    for (let i = 0; i < 4; i++) affixes[String(synthId++)] = { stat, value: tiers[i], rarity: 5 };
  }
  return createArtifactRollAnalyzer(affixes);
}

export {
  STANDARD_FIVE_STAR_ROLL_STEPS,
  type MarginalStatKey,
  type RollTierMode,
} from './roll-steps';
