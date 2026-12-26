import { z } from 'zod';
import { finiteSchema, statSchema, type StatKey } from './primitives.ts';

// --- Artifact rarity, slots, and main stat tables ---
export const artifactRaritySchema = z.union([z.literal(4), z.literal(5)]);
export type ArtifactRarity = z.infer<typeof artifactRaritySchema>;
export const artifactSlotSchema = z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']);
export const artifactMaxLevel = (rarity: ArtifactRarity): number => rarity === 4 ? 16 : 20;
export const artifactInitialSubstatCounts = (rarity: ArtifactRarity): readonly number[] => rarity === 4 ? [2, 3] : [3, 4];
export const artifactMainTableSchema = z.object({
  '4': z.record(statSchema, z.array(finiteSchema.nonnegative()).length(17)),
  '5': z.record(statSchema, z.array(finiteSchema.nonnegative()).length(21)),
}).strict();
export type ArtifactMainTable = z.infer<typeof artifactMainTableSchema>;

const validatedArtifactMainTables = new WeakSet<object>();

function deepFreezeMainTable<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeMainTable(child);
  return value;
}

export function isFrozenValidatedArtifactMainTable(value: unknown): value is ArtifactMainTable {
  return Boolean(value && typeof value === 'object' && Object.isFrozen(value) && validatedArtifactMainTables.has(value));
}

export function freezeValidatedArtifactMainTable(value: unknown): ArtifactMainTable {
  if (isFrozenValidatedArtifactMainTable(value)) return value;
  const parsed = deepFreezeMainTable(artifactMainTableSchema.parse(value));
  validatedArtifactMainTables.add(parsed);
  return parsed;
}

// Conservative display bounds, independently checked against adopted rarity-specific affixes.
// These are input limits; exact roll decompositions remain distinct from observed history.
export const artifactSubstatLimits: Record<ArtifactRarity, Partial<Record<StatKey, number>>> = {
  4: { hp: 957, attack: 63, defense: 75, hpPercent: 0.187, attackPercent: 0.187, defensePercent: 0.234, energyRecharge: 0.208, elementalMastery: 75, critRate: 0.125, critDamage: 0.249 },
  5: { hp: 1793, attack: 117, defense: 139, hpPercent: 0.35, attackPercent: 0.35, defensePercent: 0.44, energyRecharge: 0.4, elementalMastery: 140, critRate: 0.24, critDamage: 0.48 },
};

// --- Substat keys, tiers, roll affixes, and probability table ---
export const substatStatKeys = [
  'hp',
  'hpPercent',
  'attack',
  'attackPercent',
  'defense',
  'defensePercent',
  'energyRecharge',
  'elementalMastery',
  'critRate',
  'critDamage',
] as const;

const substatStatSchema = z.enum(substatStatKeys);
export type SubstatStatKey = z.infer<typeof substatStatSchema>;

export type FiveStarSubstatTierTuple = readonly [number, number, number, number];
export type FiveStarSubstatTierTable = Readonly<Record<SubstatStatKey, FiveStarSubstatTierTuple>>;

export interface ArtifactRollAffixEntry {
  readonly stat: string;
  readonly value: number;
  readonly rarity: number;
}

export type ArtifactRollAffixTable = Readonly<Record<string, ArtifactRollAffixEntry>>;

const positiveWeightRecord = z.partialRecord(statSchema, finiteSchema.positive());
const substatWeightRecord = z.record(substatStatSchema, finiteSchema.positive());
const slotCostRecord = z.object({
  flower: z.number().int().positive(),
  plume: z.number().int().positive(),
  sands: z.number().int().positive(),
  goblet: z.number().int().positive(),
  circlet: z.number().int().positive(),
}).strict();

export const artifactProbabilityTableSchema = z.object({
  mainStatWeights: z.object({
    flower: positiveWeightRecord,
    plume: positiveWeightRecord,
    sands: positiveWeightRecord,
    goblet: positiveWeightRecord,
    circlet: positiveWeightRecord,
  }).strict(),
  substatWeights: substatWeightRecord,
  tierWeights: z.tuple([
    finiteSchema.positive(),
    finiteSchema.positive(),
    finiteSchema.positive(),
    finiteSchema.positive(),
  ]),
  initialFourLineProbability: z.object({
    domain: finiteSchema.min(0).max(1),
    strongbox: finiteSchema.min(0).max(1),
    elixir: finiteSchema.min(0).max(1),
  }).strict(),
  domainDrop: z.object({
    resinPerRun: finiteSchema.positive(),
    fiveStarDropRate: finiteSchema.positive(),
    doubleFiveStarProbability: finiteSchema.min(0).max(1),
    targetSetProbability: finiteSchema.min(0).max(1),
    fourStarDropsPerRun: finiteSchema.nonnegative(),
    threeStarDropsPerRun: finiteSchema.nonnegative(),
    fodderExpPerRun: finiteSchema.nonnegative(),
  }).strict(),
  enhancementExp: z.object({
    fiveStarCheckpoints: z.object({
      '4': finiteSchema.nonnegative(),
      '8': finiteSchema.nonnegative(),
      '12': finiteSchema.nonnegative(),
      '16': finiteSchema.nonnegative(),
      '20': finiteSchema.nonnegative(),
    }).strict(),
    fiveStarBaseFodderExp: finiteSchema.nonnegative(),
    fodderRecycleRatio: finiteSchema.min(0).max(1),
    expectedExpMultiplier: finiteSchema.positive(),
    moraPerExp: finiteSchema.nonnegative(),
  }).strict(),
  strongbox: z.object({
    inputCount: z.number().int().positive(),
    outputCount: z.number().int().positive(),
  }).strict(),
  elixir: z.object({
    costBySlot: slotCostRecord,
    selectedSubstatCount: z.literal(2),
    guaranteedRolls: z.literal(2),
  }).strict(),
  dustOfEnlightenment: z.object({
    costBySlot: slotCostRecord,
    selectedSubstatCount: z.literal(2),
    guaranteeTiers: z.tuple([z.literal(2), z.literal(3), z.literal(4)]),
    progressPerDust: z.number().int().positive(),
    advancedProgressStep: z.number().int().positive(),
  }).strict(),
}).strict();

export type ArtifactProbabilityTable = z.infer<typeof artifactProbabilityTableSchema>;

export function isSubstatStatKey(stat: StatKey): stat is SubstatStatKey {
  return (substatStatKeys as readonly string[]).includes(stat);
}
