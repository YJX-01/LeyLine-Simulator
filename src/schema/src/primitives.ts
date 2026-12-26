import { z } from 'zod';

// --- Common value primitives ---
export const idSchema = z.string().min(1).max(160);
export const finiteSchema = z.number().finite();
export const millisecondsSchema = z.number().int().nonnegative().max(3600000);
export const quantityUnitSchema = z.enum([
  'scalar', 'attack', 'hp', 'defense', 'elementalMastery', 'damage',
  'milliseconds', 'count', 'energy', 'stamina', 'staminaPerSecond', 'pointsPerSecond',
]);
export const quantitySchema = z.object({ value: finiteSchema, unit: quantityUnitSchema }).strict();
export const contentSourceSchema = z.object({ repository: idSchema, commit: idSchema, path: z.string().min(1).max(500) }).strict();
export type ContentSource = z.infer<typeof contentSourceSchema>;
export type QuantityUnit = z.infer<typeof quantityUnitSchema>;

// --- Elements, stats, attack types, and hit reactions ---
export const elements = ['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'] as const;
export const statKeys = [
  'hp', 'hpPercent', 'attack', 'attackPercent', 'defense', 'defensePercent',
  'critRate', 'critDamage', 'energyRecharge', 'elementalMastery',
  'physicalBonus', 'anemoBonus', 'geoBonus', 'electroBonus', 'hydroBonus', 'pyroBonus', 'cryoBonus', 'dendroBonus',
  'healingBonus',
] as const;
export const statSchema = z.enum(statKeys);
export type StatKey = z.infer<typeof statSchema>;
export type Element = typeof elements[number];

export const attackTypeSchema = z.enum(['normal', 'charged', 'plunge', 'skill', 'burst', 'other']);
export type AttackType = z.infer<typeof attackTypeSchema>;

const hitReactionTypes = ['vaporize', 'melt', 'aggravate', 'spread'] as const;
export const directLunarFamilies = ['lunar-charged', 'lunar-bloom', 'lunar-crystallize'] as const;
export const hitReactionSchema = z.object({
  type: z.enum(hitReactionTypes),
  trigger: z.literal('record-owner').nullable(),
}).strict();
type HitReaction = z.infer<typeof hitReactionSchema>;
export type HitReactionType = HitReaction['type'];

// --- Calculation values, references, sources, and diagnostics ---
export const calculationUnitSchema = quantityUnitSchema;
export const namespaceSchema = z.string().regex(/^(builtin|custom:[a-zA-Z0-9][a-zA-Z0-9._-]{0,159})$/);
export const definitionRefSchema = z.object({
  namespace: namespaceSchema.default('builtin'),
  id: idSchema,
}).strict();
export const calculationQuantityTypeSchema = z.object({ kind: z.literal('quantity'), unit: calculationUnitSchema, integer: z.boolean().optional() }).strict()
  .refine(type => !['count', 'milliseconds'].includes(type.unit) || type.integer !== false, '次数和毫秒必须为整数。');
export const calculationValueTypeSchema = z.discriminatedUnion('kind', [
  calculationQuantityTypeSchema,
  z.object({ kind: z.literal('boolean') }).strict(),
  z.object({
    kind: z.literal('enum'),
    values: z.array(idSchema).min(1).max(1000).refine(values => new Set(values).size === values.length, '枚举值不得重复。'),
  }).strict(),
]);
export const calculationValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('quantity'), unit: calculationUnitSchema, value: finiteSchema }).strict()
    .refine(value => !['count', 'milliseconds'].includes(value.unit) || (Number.isSafeInteger(value.value) && value.value >= 0), '次数和毫秒必须为非负安全整数。'),
  z.object({ kind: z.literal('boolean'), value: z.boolean() }).strict(),
  z.object({ kind: z.literal('enum'), value: idSchema }).strict(),
]);

export type CalculationUnit = z.infer<typeof calculationUnitSchema>;
export type DefinitionRef = z.infer<typeof definitionRefSchema>;
export type ValueType = z.infer<typeof calculationValueTypeSchema>;
export type Value = z.infer<typeof calculationValueSchema>;

/** Identity and cache key for a structured definition reference. */
export function definitionKey(reference: { namespace?: string; id: string }): string {
  return JSON.stringify([reference.namespace ?? 'builtin', reference.id]);
}

export function valueMatchesType(value: Value, type: ValueType): boolean {
  if (type.kind === 'quantity') return value.kind === 'quantity' && value.unit === type.unit
    && (!type.integer || Number.isSafeInteger(value.value));
  if (type.kind === 'enum') return value.kind === 'enum' && type.values.includes(value.value);
  return value.kind === 'boolean';
}

export function sameValueType(left: ValueType, right: ValueType): boolean {
  if (left.kind === 'quantity') return right.kind === 'quantity' && left.unit === right.unit;
  if (left.kind === 'enum') return right.kind === 'enum' && left.values.length === right.values.length
    && left.values.every(value => right.values.includes(value));
  return right.kind === 'boolean';
}

export function valueTypeAssignable(actual: ValueType, expected: ValueType): boolean {
  if (actual.kind === 'enum') return expected.kind === 'enum' && actual.values.every(value => expected.values.includes(value));
  return sameValueType(actual, expected);
}

export const calculationSourceSchema = z.discriminatedUnion('kind', [
  z.object({ id: idSchema, kind: z.literal('definition') }).strict(),
  z.object({ id: idSchema, kind: z.literal('repo'), repository: idSchema, commit: idSchema, path: z.string().min(1).max(1000), applicableVersion: idSchema.optional() }).strict(),
  z.object({ id: idSchema, kind: z.literal('document'), url: z.url(), retrievedAt: z.iso.datetime(), applicableVersion: idSchema, adoptionRecord: idSchema.optional() }).strict(),
  z.object({ id: idSchema, kind: z.literal('recording'), reference: idSchema, applicableVersion: idSchema.optional() }).strict(),
  z.object({ id: idSchema, kind: z.literal('author'), name: idSchema, reference: idSchema.optional() }).strict(),
]);
export type SourceRecord = z.infer<typeof calculationSourceSchema>;

export type CalculationDiagnosticCode = 'malformed-json' | 'unsupported-version' | 'unsupported-feature'
  | 'missing-dependency' | 'conflicting-definition' | 'unit-mismatch' | 'cycle' | 'missing-fact'
  | 'invalid-range' | 'stale-reference' | 'unreviewed-mechanism' | 'unsupported-semantics'
  | 'arithmetic' | 'budget' | 'trace-truncated' | 'inventory-conflict';

export interface CalculationDiagnostic {
  code: CalculationDiagnosticCode;
  severity: 'error' | 'warning';
  jsonPointer: string;
  nodeId?: string;
  eventId?: string;
  affectedOutputIds: string[];
  message: string;
}
