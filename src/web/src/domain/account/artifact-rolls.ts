import {
  artifactInitialSubstatCounts,
  type ArtifactItem,
  type ArtifactRollTiers,
  type StatKey,
} from '@leyline/schema';
import table from 'virtual:leyline-display/artifact-rolls';
import { formatExactStatValue } from './account-presentation';
import { ratioStat } from './account-real';
import type { AccountArtifact } from './account';

type Affix = { stat: string; value: number; rarity: number };
type TierTuple = readonly [number, number, number, number];
type TierIndex = 0 | 1 | 2 | 3;

interface PrecomputedTierEntry {
  rolls: number;
  tiers: ArtifactRollTiers;
  value: number;
  displayKey: number;
  displayValue: number;
  tierUnits: number;
  quality: number;
  multiplicity: number;
}

export interface SubstatTierCandidate {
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

const affixes: Record<string, Affix> = table;
const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;
const TIER_MULTIPLIERS = [7, 8, 9, 10] as const;

/** Average-equivalent entries, including the initial entry; never an upgrade-history count. */
const averages = new Map<string, number>();
const tierTables = new Map<string, TierTuple>();
const affixMeta = new Map<string, Affix & { tierIndex: TierIndex }>();
const distributionTables = new Map<string, PrecomputedTierEntry[]>();
const candidates = new Map<string, number[]>();

for (const rarity of [4, 5]) {
  for (const stat of new Set(Object.values(affixes).map(item => item.stat))) {
    const entries = Object.entries(affixes)
      .filter(([, item]) => item.stat === stat && item.rarity === rarity)
      .sort(([, a], [, b]) => a.value - b.value);
    if (entries.length !== 4) continue;
    const key = `${rarity}/${stat}`;
    const values = entries.map(([, item]) => item.value) as [number, number, number, number];
    tierTables.set(key, values);
    averages.set(key, values.reduce((sum, value) => sum + value, 0) / 4);
    entries.forEach(([id, item], index) => {
      affixMeta.set(id, { ...item, tierIndex: index as TierIndex });
    });
  }
}

const statScale = (stat: StatKey): number => (ratioStat(stat) ? 1000 : 1);
const displayed = (stat: StatKey, value: number): number => Math.round(value * statScale(stat) + 1e-7);
const maxRarityRolls = (rarity: number): number => (rarity === 4 ? 4 : rarity === 5 ? 6 : 0);

function matchesEnkaDisplay(stat: StatKey, exactValue: number, flatValue: number): boolean {
  const scale = statScale(stat);
  const flatKey = displayed(stat, flatValue);
  if (displayed(stat, exactValue) === flatKey) return true;
  const scaled = exactValue * scale;
  const floor = Math.floor(scaled);
  // Enka flat display may use round-half-to-even on exact .5 / .05% sums while the game UI rounds half-up.
  if (Math.abs((scaled - floor) - 0.5) <= 1e-6) {
    const even = floor % 2 === 0 ? floor : floor + 1;
    return flatKey === even;
  }
  return false;
}

/** Ascending 4-tier roll values (70%/80%/90%/100%) for a substat and rarity. */
export function tierValues(stat: StatKey, rarity: number): TierTuple | undefined {
  return tierTables.get(`${rarity}/${stat}`);
}

/** Exact unrounded sum for a 4-tier count tuple in micro-units. */
export function exactRollValue(
  stat: StatKey,
  rarity: number,
  tiers: readonly [number, number, number, number],
): number | undefined {
  const values = tierValues(stat, rarity);
  if (!values || tiers.length !== 4) return undefined;
  let micro = 0;
  for (let index = 0; index < 4; index++) {
    const count = tiers[index];
    if (!Number.isInteger(count) || count < 0) return undefined;
    micro += count * Math.round(values[index] * 1e6);
  }
  return micro / 1e6;
}

/** Maximum roll count a single substat can reach at the given rarity and enhancement level. */
export function maxSingleSubstatRolls(rarity: number, level: number): number {
  const upgrades = Math.floor(Math.max(0, level) / 4);
  return rarity === 4 ? Math.max(1, upgrades) : upgrades + 1;
}

function precomputedEntries(stat: StatKey, rarity: number): readonly PrecomputedTierEntry[] {
  const key = `${rarity}/${stat}`;
  const cached = distributionTables.get(key);
  if (cached) return cached;
  const values = tierValues(stat, rarity);
  const limit = maxRarityRolls(rarity);
  if (!values || !limit) return [];
  const microTiers = values.map(value => Math.round(value * 1e6));
  const scale = statScale(stat);
  const entries: PrecomputedTierEntry[] = [];
  for (let rolls = 1; rolls <= limit; rolls++) {
    for (let c1 = 0; c1 <= rolls; c1++) {
      for (let c2 = 0; c2 <= rolls - c1; c2++) {
        for (let c3 = 0; c3 <= rolls - c1 - c2; c3++) {
          const c4 = rolls - c1 - c2 - c3;
          const tiers: ArtifactRollTiers = [c1, c2, c3, c4];
          const value = (
            c1 * microTiers[0]
            + c2 * microTiers[1]
            + c3 * microTiers[2]
            + c4 * microTiers[3]
          ) / 1e6;
          const displayKey = displayed(stat, value);
          const displayValue = displayKey / scale;
          const tierUnits = c1 * TIER_MULTIPLIERS[0]
            + c2 * TIER_MULTIPLIERS[1]
            + c3 * TIER_MULTIPLIERS[2]
            + c4 * TIER_MULTIPLIERS[3];
          const multiplicity = FACTORIAL[rolls] / (FACTORIAL[c1] * FACTORIAL[c2] * FACTORIAL[c3] * FACTORIAL[c4]);
          entries.push({
            rolls,
            tiers,
            value,
            displayKey,
            displayValue,
            tierUnits,
            quality: tierUnits / (10 * rolls),
            multiplicity,
          });
        }
      }
    }
  }
  distributionTables.set(key, entries);
  return entries;
}

function matchingPrecomputedEntries(
  stat: StatKey,
  value: number,
  rarity: number,
  allowedRolls?: readonly number[],
): PrecomputedTierEntry[] {
  if (!Number.isFinite(value) || value <= 0) return [];
  const entries = precomputedEntries(stat, rarity);
  if (!entries.length) return [];
  const allowed = allowedRolls ? new Set(allowedRolls) : undefined;
  const key = displayed(stat, value);
  const dispValue = key / statScale(stat);
  const matches = entries.filter(entry => (!allowed || allowed.has(entry.rolls)) && entry.displayKey === key);
  if (!matches.length) return [];
  // Keep extra unrounded precision when present so exact sums retain tighter roll bounds.
  if (Math.abs(value - dispValue) > 1e-9) {
    const exactMatches = matches.filter(entry => Math.abs(entry.value - value) <= 1e-6);
    if (exactMatches.length) return exactMatches;
  }
  return matches;
}

export function averageRollCount(stat: StatKey, value: number, rarity: number): number | undefined {
  const average = averages.get(`${rarity}/${stat}`);
  return average && Number.isFinite(value) && value >= 0 ? value / average : undefined;
}

/** Restore exact Enka roll counts, 4-tier counts, and unrounded sums only when every substat verifies. */
export function recordedRolls(artifact: ArtifactItem, ids: number[] | undefined): void {
  if (!ids?.length) return;
  const entries = ids.map(id => affixMeta.get(String(id)));
  if (entries.some(item => !item || item.rarity !== artifact.rarity)) return;
  if (entries.some(item => !artifact.substats.some(sub => sub.stat === item!.stat))) return;
  const updates: { sub: ArtifactItem['substats'][number]; rolls: number; tiers: ArtifactRollTiers; exactValue: number }[] = [];
  for (const sub of artifact.substats) {
    const matched = entries.filter((item): item is NonNullable<typeof item> => !!item && item.stat === sub.stat);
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

function possibleCounts(stat: StatKey, value: number, rarity: number, max: number): number[] {
  const key = `${stat}/${value}/${rarity}/${max}`;
  const cached = candidates.get(key);
  if (cached) return cached;
  const maxAllowed = Math.min(max, maxRarityRolls(rarity));
  const allowed = Array.from({ length: Math.max(0, maxAllowed) }, (_, index) => index + 1);
  const counts = [...new Set(matchingPrecomputedEntries(stat, value, rarity, allowed).map(entry => entry.rolls))].sort((a, b) => a - b);
  if (candidates.size > 2000) candidates.clear();
  candidates.set(key, counts);
  return counts;
}

/** Enumerate joint configurations using the item's rarity and actual enhancement level. */
function legalRollConfigurations(artifact: ArtifactItem): number[][] {
  const upgrades = Math.floor(artifact.level / 4);
  const maxSingle = maxSingleSubstatRolls(artifact.rarity, artifact.level);
  const totals = artifactInitialSubstatCounts(artifact.rarity)
    .filter(initial => Math.min(4, initial + upgrades) === artifact.substats.length)
    .map(initial => initial + upgrades);
  const choices = artifact.substats.map(sub =>
    sub.rolls !== undefined ? [sub.rolls] : possibleCounts(sub.stat, sub.value, artifact.rarity, maxSingle));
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

function summarizeDistribution(
  stat: StatKey,
  rarity: number,
  observedValue: number,
  displayValue: number,
  source: 'recorded' | 'reconstructed',
  entries: SubstatTierCandidate[],
): SubstatRollDistribution {
  const rolls = [...new Set(entries.map(candidate => candidate.rolls))].sort((a, b) => a - b);
  let minValue = Infinity;
  let maxValue = -Infinity;
  let expectedValue = 0;
  let minQuality = Infinity;
  let maxQuality = -Infinity;
  let expectedQuality = 0;
  for (const candidate of entries) {
    if (candidate.value < minValue) minValue = candidate.value;
    if (candidate.value > maxValue) maxValue = candidate.value;
    expectedValue += candidate.value * candidate.probability;
    if (candidate.quality < minQuality) minQuality = candidate.quality;
    if (candidate.quality > maxQuality) maxQuality = candidate.quality;
    expectedQuality += candidate.quality * candidate.probability;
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

function validRecordedTiers(
  sub: ArtifactItem['substats'][number],
  rarity: number,
  maxRolls: number,
): number | undefined {
  const tiers = sub.tiers;
  if (!tiers || tiers.length !== 4) return undefined;
  const rolls = tiers[0] + tiers[1] + tiers[2] + tiers[3];
  if (rolls < 1 || rolls > maxRolls) return undefined;
  if (sub.rolls !== undefined && sub.rolls !== rolls) return undefined;
  const exact = exactRollValue(sub.stat, rarity, tiers);
  if (exact === undefined || !matchesEnkaDisplay(sub.stat, exact, sub.value)) return undefined;
  return exact;
}

/** Reconstruct the unique 7:8:9:10 small-unit total (`tierUnits`) for any legal substat value. */
export function reconstructSubstatTierUnits(stat: StatKey, value: number, rarity: number): number | undefined {
  return matchingPrecomputedEntries(stat, value, rarity)[0]?.tierUnits;
}

/** Enumerate sorted ascending display values sharing a given `tierUnits` total. */
export function tierUnitDisplayValues(stat: StatKey, rarity: number, tierUnits: number): number[] {
  const values = new Set<number>();
  for (const entry of precomputedEntries(stat, rarity)) {
    if (entry.tierUnits === tierUnits) values.add(entry.displayValue);
  }
  return [...values].sort((a, b) => a - b);
}

/** Format human-readable hover text summarizing stored/recorded substat value and tier quality without ranges. */
export function formatSubstatExactTooltip(
  stat: StatKey,
  value: number,
  rarity: number,
  distribution?: SubstatRollDistribution,
): string {
  void rarity;
  if (!distribution) return `保存值：${formatExactStatValue(stat, value)}`;
  const rv = (distribution.tierUnits / 10).toFixed(1);
  if (distribution.source === 'recorded') {
    const tierSummary = distribution.candidates[0].tiers
      .map((count, index) => (count > 0 ? `${index + 1}档×${count}` : ''))
      .filter(Boolean)
      .join(' + ');
    return `精确值：${formatExactStatValue(stat, distribution.valueRange.min)} · 满档 ${rv} 倍（${tierSummary}）`;
  }
  return `保存值：${formatExactStatValue(stat, value)} · 满档 ${rv} 倍`;
}

/** Reconstruct 4-tier candidate distributions and multinomial weights for a single substat value. */
export function reconstructSubstatDistribution(
  stat: StatKey,
  value: number,
  rarity: number,
  allowedRolls?: readonly number[],
): SubstatRollDistribution | undefined {
  const matches = matchingPrecomputedEntries(stat, value, rarity, allowedRolls);
  if (!matches.length) return undefined;
  const weights = matches.map(entry => entry.multiplicity / (4 ** entry.rolls));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(totalWeight > 0)) return undefined;
  const distributionCandidates: SubstatTierCandidate[] = matches.map((entry, index) => ({
    rolls: entry.rolls,
    tiers: [...entry.tiers] as ArtifactRollTiers,
    value: entry.value,
    tierUnits: entry.tierUnits,
    quality: entry.quality,
    multiplicity: entry.multiplicity,
    probability: weights[index] / totalWeight,
  }));
  return summarizeDistribution(
    stat,
    rarity,
    value,
    matches[0].displayValue,
    'reconstructed',
    distributionCandidates,
  );
}

/** Reconstruct per-substat 4-tier distributions using recorded tiers or joint artifact roll constraints. */
export function reconstructArtifactDistributions(artifact: ArtifactItem): (SubstatRollDistribution | undefined)[] {
  const valid = legalRollConfigurations(artifact);
  const maxSingle = maxSingleSubstatRolls(artifact.rarity, artifact.level);
  return artifact.substats.map((sub, index) => {
    const exact = validRecordedTiers(sub, artifact.rarity, maxSingle);
    if (exact !== undefined && sub.tiers) {
      const tiers = [...sub.tiers] as ArtifactRollTiers;
      const rolls = tiers[0] + tiers[1] + tiers[2] + tiers[3];
      const tierUnits = tiers[0] * TIER_MULTIPLIERS[0]
        + tiers[1] * TIER_MULTIPLIERS[1]
        + tiers[2] * TIER_MULTIPLIERS[2]
        + tiers[3] * TIER_MULTIPLIERS[3];
      const quality = tierUnits / (10 * rolls);
      const multiplicity = FACTORIAL[rolls] / (FACTORIAL[tiers[0]] * FACTORIAL[tiers[1]] * FACTORIAL[tiers[2]] * FACTORIAL[tiers[3]]);
      const displayValue = displayed(sub.stat, exact) / statScale(sub.stat);
      return summarizeDistribution(sub.stat, artifact.rarity, sub.value, displayValue, 'recorded', [{
        rolls,
        tiers,
        value: exact,
        tierUnits,
        quality,
        multiplicity,
        probability: 1,
      }]);
    }
    if (!valid.length) return undefined;
    const allowedRolls = [...new Set(valid.map(row => row[index]))].sort((a, b) => a - b);
    return reconstructSubstatDistribution(sub.stat, sub.value, artifact.rarity, allowedRolls);
  });
}

/** Sorted ascending unique display values achievable in 1..maxRolls for a substat and rarity. */
export function legalSubstatDisplayValues(
  stat: StatKey,
  rarity: number,
  maxRolls = maxRarityRolls(rarity),
): number[] {
  const limit = Math.min(Math.max(0, Math.floor(maxRolls)), maxRarityRolls(rarity));
  if (!limit) return [];
  const values = new Set<number>();
  for (const entry of precomputedEntries(stat, rarity)) {
    if (entry.rolls <= limit) values.add(entry.displayValue);
  }
  return [...values].sort((a, b) => a - b);
}

/** Snap an entered substat value to the nearest legal display value, preserving exact 4-tier sums. */
export function snapSubstatValue(
  stat: StatKey,
  value: number,
  rarity: number,
  maxRolls = maxRarityRolls(rarity),
): { value: number; snapped: boolean } | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const limit = Math.min(Math.max(0, Math.floor(maxRolls)), maxRarityRolls(rarity));
  if (!limit) return undefined;
  const entries = precomputedEntries(stat, rarity).filter(entry => entry.rolls <= limit);
  if (!entries.length) return undefined;
  if (entries.some(entry => Math.abs(entry.value - value) <= 1e-6)) {
    return { value, snapped: false };
  }
  const legal = legalSubstatDisplayValues(stat, rarity, limit);
  if (!legal.length) return undefined;
  for (const candidate of legal) {
    if (Math.abs(candidate - value) <= 1e-9) return { value: candidate, snapped: false };
  }
  let best = legal[0];
  let bestDiff = Math.abs(best - value);
  for (let index = 1; index < legal.length; index++) {
    const candidate = legal[index];
    const diff = Math.abs(candidate - value);
    if (diff < bestDiff - 1e-12) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return { value: best, snapped: true };
}

/** Compatibility/audit surface: candidate ranges are not observed history. */
export function upgradeCounts(artifact: ArtifactItem): ({ min: number; max: number; recorded: boolean } | undefined)[] {
  const valid = legalRollConfigurations(artifact);
  return artifact.substats.map((sub, index) => (valid.length
    ? {
      min: Math.min(...valid.map(item => item[index])) - 1,
      max: Math.max(...valid.map(item => item[index])) - 1,
      recorded: sub.rolls !== undefined,
    }
    : undefined));
}

/** User-selected tie rule: smaller legal total first, then smaller entries in display order. */
export function preferredUpgradeCounts(artifact: ArtifactItem) {
  const valid = legalRollConfigurations(artifact);
  valid.sort((a, b) =>
    a.reduce((sum, n) => sum + n, 0) - b.reduce((sum, n) => sum + n, 0)
    || a.reduce((difference, n, index) => difference || n - b[index], 0));
  const selected = valid[0];
  return artifact.substats.map((sub, index) => (selected
    ? { min: selected[index] - 1, max: selected[index] - 1, recorded: sub.rolls !== undefined }
    : undefined));
}

/** A range of possible histories must not be presented as an observed enhancement count. */
export function confirmedUpgradeCounts(artifact: ArtifactItem) {
  return upgradeCounts(artifact).map(count => (count && count.min === count.max ? count : undefined));
}

/** Editable candidates come from the observed values and level, never stored history locks. */
export function legalUpgradeHistories(artifact: ArtifactItem): number[][] {
  const value = { ...artifact, substats: artifact.substats.map(({ stat, value }) => ({ stat, value })) };
  return legalRollConfigurations(value).map(counts => counts.map(count => count - 1));
}

export function cycleUpgradeHistory(artifact: ArtifactItem, index: number): boolean {
  const histories = legalUpgradeHistories(artifact);
  const choices = [...new Set(histories.map(counts => counts[index]))].sort((a, b) => a - b);
  if (choices.length < 2) return false;
  const current = artifact.substats.map((sub, i) => (
    sub.rolls === undefined ? (preferredUpgradeCounts(artifact)[i]?.min ?? -1) : sub.rolls - 1
  ));
  const target = choices[(choices.indexOf(current[index]) + 1) % choices.length];
  const selected = histories
    .filter(counts => counts[index] === target)
    .sort((a, b) =>
      a.reduce((sum, n, i) => sum + Math.abs(n - current[i]), 0)
      - b.reduce((sum, n, i) => sum + Math.abs(n - current[i]), 0))[0];
  artifact.substats.forEach((sub, i) => {
    sub.rolls = selected[i] + 1;
    delete sub.tiers;
  });
  return true;
}

/** Persist one legal history; a verified showcase history takes precedence. */
export function persistArtifactRolls(item: AccountArtifact): void {
  if (!item.real) return;
  const complete = item.real.substats.every(sub => sub.rolls !== undefined);
  if (!complete) {
    for (const sub of item.real.substats) {
      delete sub.rolls;
      delete sub.tiers;
    }
    delete item.rollSource;
  }
  const counts = preferredUpgradeCounts(item.real);
  if (counts.some(count => !count)) return;
  if (!complete) item.real.substats.forEach((sub, index) => { sub.rolls = counts[index]!.min + 1; });
  item.rollSource = complete
    ? (item.rollSource ?? (item.real.source?.format === 'enka-showcase' ? 'showcase' : 'inferred'))
    : 'inferred';
}
