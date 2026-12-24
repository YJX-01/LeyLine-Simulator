import { z } from 'zod';
import { finiteSchema } from '../common/values';
import { statSchema, type StatKey } from './stats';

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
