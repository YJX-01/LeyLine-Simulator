import artifactProbability from '../data/tables/artifact-probability.json';
import artifactRolls from '../data/tables/artifact-rolls.json';
import {
  artifactProbabilityTableSchema,
  substatStatKeys,
  type ArtifactProbabilityTable,
  type ArtifactRollAffixTable,
  type FiveStarSubstatTierTable,
  type SubstatStatKey,
} from '@leyline/schema';

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

const parsedArtifactProbability = deepFreeze(artifactProbabilityTableSchema.parse(artifactProbability));
const frozenArtifactRollTable: ArtifactRollAffixTable = deepFreeze(artifactRolls.affixes);
let cachedFiveStarSubstatTiers: FiveStarSubstatTierTable | undefined;

/** Return the frozen canonical 5-star artifact probability & mechanic table (zero-copy). */
export function getArtifactProbabilityTable(): ArtifactProbabilityTable {
  return parsedArtifactProbability;
}

/** Return the frozen canonical 4-star and 5-star artifact substat roll affix table (zero-copy). */
export function getArtifactRollTable(): ArtifactRollAffixTable {
  return frozenArtifactRollTable;
}

/** Return the sorted 4-tier `[t7, t8, t9, t10]` substat roll table for 5-star artifacts. */
export function getFiveStarSubstatTiers(): FiveStarSubstatTierTable {
  if (cachedFiveStarSubstatTiers) return cachedFiveStarSubstatTiers;
  const buckets = Object.fromEntries(substatStatKeys.map(stat => [stat, [] as number[]])) as Record<SubstatStatKey, number[]>;
  for (const entry of Object.values(artifactRolls.affixes)) {
    if (entry.rarity !== 5) continue;
    const key = entry.stat as SubstatStatKey;
    if (Object.hasOwn(buckets, key)) buckets[key].push(entry.value);
  }
  const result = {} as Record<SubstatStatKey, readonly [number, number, number, number]>;
  for (const stat of substatStatKeys) {
    const sorted = [...buckets[stat]].sort((a, b) => a - b);
    if (sorted.length !== 4) throw new Error(`Missing 5-star substat tiers for ${stat}`);
    result[stat] = [sorted[0], sorted[1], sorted[2], sorted[3]];
  }
  cachedFiveStarSubstatTiers = deepFreeze(result);
  return cachedFiveStarSubstatTiers;
}
