import {
  isSubstatStatKey,
  type ArtifactItem,
  type ArtifactRollTiers,
  type FiveStarSubstatTierTable,
  type SubstatStatKey,
} from '@leyline/schema';

export interface ReconstructedTierCandidate {
  rolls: number;
  tiers: ArtifactRollTiers;
  value: number;
  multiplicity: number;
  probability: number;
}

export interface ReconstructedSubstatDist {
  rolls: number[];
  candidates: ReconstructedTierCandidate[];
}

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720] as const;

interface RawTierEntry {
  rolls: number;
  tiers: ArtifactRollTiers;
  value: number;
  displayKey: number;
  multiplicity: number;
}

const TABLE_CACHE = new WeakMap<FiveStarSubstatTierTable, Map<SubstatStatKey, RawTierEntry[]>>();

function isRatioSubstat(stat: SubstatStatKey): boolean {
  return stat !== 'hp' && stat !== 'attack' && stat !== 'defense' && stat !== 'elementalMastery';
}

function displayKeyFor(stat: SubstatStatKey, value: number): number {
  return isRatioSubstat(stat) ? Math.round(value * 1000) : Math.round(value);
}

function getEntriesForStat(table: FiveStarSubstatTierTable, stat: SubstatStatKey): RawTierEntry[] {
  let byStat = TABLE_CACHE.get(table);
  if (!byStat) {
    byStat = new Map();
    TABLE_CACHE.set(table, byStat);
  }
  const existing = byStat.get(stat);
  if (existing) return existing;

  const tiers = table[stat];
  const entries: RawTierEntry[] = [];
  for (let rolls = 1; rolls <= 6; rolls++) {
    for (let t0 = 0; t0 <= rolls; t0++) {
      for (let t1 = 0; t1 <= rolls - t0; t1++) {
        for (let t2 = 0; t2 <= rolls - t0 - t1; t2++) {
          const t3 = rolls - t0 - t1 - t2;
          const value = t0 * tiers[0] + t1 * tiers[1] + t2 * tiers[2] + t3 * tiers[3];
          const multiplicity = FACTORIAL[rolls] / (FACTORIAL[t0] * FACTORIAL[t1] * FACTORIAL[t2] * FACTORIAL[t3]);
          entries.push({
            rolls,
            tiers: [t0, t1, t2, t3],
            value,
            displayKey: displayKeyFor(stat, value),
            multiplicity,
          });
        }
      }
    }
  }
  byStat.set(stat, entries);
  return entries;
}

function matchingRollsForSubstat(
  sub: ArtifactItem['substats'][number],
  maxSingle: number,
  table: FiveStarSubstatTierTable,
): number[] {
  if (!isSubstatStatKey(sub.stat)) return [];
  if (sub.tiers) {
    const sum = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
    if (sum >= 1 && sum <= maxSingle) return [sum];
  }
  if (sub.rolls != null && sub.rolls >= 1 && sub.rolls <= maxSingle) {
    return [sub.rolls];
  }
  const key = displayKeyFor(sub.stat, sub.value);
  const entries = getEntriesForStat(table, sub.stat);
  const matched = new Set<number>();
  for (const entry of entries) {
    if (entry.rolls <= maxSingle && Math.abs(entry.displayKey - key) <= 0) {
      matched.add(entry.rolls);
    }
  }
  if (matched.size === 0) {
    for (const entry of entries) {
      if (entry.rolls <= maxSingle && Math.abs(entry.displayKey - key) <= 1) {
        matched.add(entry.rolls);
      }
    }
  }
  return [...matched].sort((a, b) => a - b);
}

/** Worker-safe 5-star per-substat 4-tier distribution reconstruction using recorded tiers or joint roll constraints. */
export function reconstructFiveStarDistributions(
  artifact: ArtifactItem,
  table: FiveStarSubstatTierTable,
): (ReconstructedSubstatDist | undefined)[] {
  const upgrades = Math.floor(Math.max(0, Math.min(20, artifact.level)) / 4);
  const maxSingle = Math.min(6, 1 + upgrades);
  const perSubRolls = artifact.substats.map(sub => matchingRollsForSubstat(sub, maxSingle, table));

  // Jointly filter roll tuples against valid 5-star initial-line totals (3 + upgrades or 4 + upgrades).
  const validAllowedByIndex: Set<number>[] = artifact.substats.map(() => new Set<number>());
  if (artifact.substats.length === 4 && perSubRolls.every(list => list.length > 0)) {
    const targetA = 3 + upgrades;
    const targetB = 4 + upgrades;
    for (const r0 of perSubRolls[0]) {
      for (const r1 of perSubRolls[1]) {
        for (const r2 of perSubRolls[2]) {
          for (const r3 of perSubRolls[3]) {
            const total = r0 + r1 + r2 + r3;
            if (total === targetA || total === targetB) {
              validAllowedByIndex[0].add(r0);
              validAllowedByIndex[1].add(r1);
              validAllowedByIndex[2].add(r2);
              validAllowedByIndex[3].add(r3);
            }
          }
        }
      }
    }
  }

  return artifact.substats.map((sub, idx) => {
    if (!isSubstatStatKey(sub.stat)) return undefined;
    if (sub.tiers) {
      const rolls = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
      if (rolls >= 1 && rolls <= maxSingle) {
        const tierVals = table[sub.stat];
        const exactVal = sub.tiers[0] * tierVals[0] + sub.tiers[1] * tierVals[1] + sub.tiers[2] * tierVals[2] + sub.tiers[3] * tierVals[3];
        const multiplicity = FACTORIAL[rolls] / (FACTORIAL[sub.tiers[0]] * FACTORIAL[sub.tiers[1]] * FACTORIAL[sub.tiers[2]] * FACTORIAL[sub.tiers[3]]);
        return {
          rolls: [rolls],
          candidates: [{
            rolls,
            tiers: [sub.tiers[0], sub.tiers[1], sub.tiers[2], sub.tiers[3]],
            value: exactVal,
            multiplicity,
            probability: 1,
          }],
        };
      }
    }

    const allowed = validAllowedByIndex[idx].size > 0
      ? validAllowedByIndex[idx]
      : new Set(perSubRolls[idx]);
    if (allowed.size === 0) return undefined;

    const key = displayKeyFor(sub.stat, sub.value);
    const entries = getEntriesForStat(table, sub.stat);
    let matches = entries.filter(e => allowed.has(e.rolls) && e.displayKey === key);
    if (matches.length === 0) {
      matches = entries.filter(e => allowed.has(e.rolls) && Math.abs(e.displayKey - key) <= 1);
    }
    if (matches.length === 0) return undefined;

    const weights = matches.map(m => m.multiplicity / (4 ** m.rolls));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);
    if (!(totalWeight > 0)) return undefined;

    const rollSet = [...new Set(matches.map(m => m.rolls))].sort((a, b) => a - b);
    return {
      rolls: rollSet,
      candidates: matches.map((m, i) => ({
        rolls: m.rolls,
        tiers: m.tiers,
        value: m.value,
        multiplicity: m.multiplicity,
        probability: weights[i] / totalWeight,
      })),
    };
  });
}
