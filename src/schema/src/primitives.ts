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
const supportSchema = z.object({ supported: z.boolean(), reason: z.string().max(1000) }).strict();
export const contentSourceSchema = z.object({ repository: idSchema, commit: idSchema, path: z.string().min(1).max(500) }).strict();
export type Support = z.infer<typeof supportSchema>;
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
const modifierSchema = z.object({
  stat: statSchema,
  values: z.array(finiteSchema).min(1).max(5),
  category: attackTypeSchema.optional(),
  minAscension: z.number().int().min(0).max(6).optional(),
  hpAbove: finiteSchema.optional(),
}).strict();
export type Modifier = z.infer<typeof modifierSchema>;

const hitReactionTypes = ['vaporize', 'melt', 'aggravate', 'spread'] as const;
export const directLunarFamilies = ['lunar-charged', 'lunar-bloom', 'lunar-crystallize'] as const;
export const hitReactionSchema = z.object({
  type: z.enum(hitReactionTypes),
  trigger: z.literal('record-owner').nullable(),
}).strict();
type HitReaction = z.infer<typeof hitReactionSchema>;
export type HitReactionType = HitReaction['type'];

// --- Artifact rarity, main stat tables, and probability tables ---
export const artifactRaritySchema = z.union([z.literal(4), z.literal(5)]);
export type ArtifactRarity = z.infer<typeof artifactRaritySchema>;
const artifactSlotSchema = z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']);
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

// --- Shared entity base fields (consumed by content.ts) ---
const curve = z.array(finiteSchema.nonnegative()).min(91).max(101);
export const characterFieldsSchema = z.object({
  kind: z.literal('character-definition'), id: idSchema, dataVersion: idSchema, origin: z.enum(['builtin', 'custom']),
  derivedFrom: z.object({ id: idSchema, name: idSchema }).strict().optional(),
  identity: z.object({
    name: idSchema, title: z.string().max(500), description: z.string().max(40000), element: z.enum(elements), weaponType: idSchema,
    rarity: z.number().int().min(1).max(5).nullable(), gameId: z.number().int().positive().optional(), region: z.string().max(160).optional(),
    hexerei: z.literal(true).optional(), notes: z.array(z.string().min(1).max(1000)).max(20).optional(),
  }).strict(),
  attributes: z.object({
    base: z.object({
      hp: finiteSchema.positive(), attack: finiteSchema.nonnegative(), defense: finiteSchema.nonnegative(),
      critRate: finiteSchema.nonnegative(), critDamage: finiteSchema.nonnegative(), elementalMastery: finiteSchema.nonnegative().optional(),
    }).strict(),
    specialized: statSchema,
  }).strict(),
  progression: z.object({
    curves: z.object({ hp: curve, attack: curve, defense: curve }).strict(),
    promotion: z.array(z.object({ maxLevel: finiteSchema, hp: finiteSchema, attack: finiteSchema, defense: finiteSchema, specialized: finiteSchema }).strict()).min(7).max(8),
  }).strict(),
}).strict();
export const weaponFieldsSchema = z.object({
  maxRefinement: z.number().int().min(1).max(5).optional(),
  id: idSchema, name: idSchema, weaponType: idSchema, rarity: z.number().int().min(1).max(5), baseAttack: finiteSchema, baseStat: finiteSchema, stat: statSchema,
  attackCurve: curve, statCurve: curve, promotion: z.array(finiteSchema).min(5).max(8),
}).strict();
export const artifactSetFieldsSchema = z.object({
  id: idSchema, name: idSchema,
  slots: z.array(artifactSlotSchema).min(1).max(5).refine(values => new Set(values).size === values.length, '套装部位重复。'),
  rarities: z.array(z.number().int().min(1).max(5)).min(1).max(5).refine(values => new Set(values).size === values.length, '套装星级重复。'),
}).strict();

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

// --- Calculation values, references, sources, diagnostics, strict JSON, and closure ---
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

export function calculationJsonPointer(path: readonly PropertyKey[]): string {
  return path.map(part => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

const calculationJsonLimits = Object.freeze({ bytes: 8 * 1024 * 1024, depth: 128, values: 100000 });
export const calculationLibraryValueLimit = 500000;
type CalculationJsonResult = { ok: true; value: unknown } | { ok: false; diagnostics: CalculationDiagnostic[] };

/** Object callers must obey the same finite tree boundary as serialized documents. */
export function inspectCalculationStructure(input: unknown, valueLimit: number = calculationJsonLimits.values): CalculationDiagnostic[] {
  const active = new Set<object>();
  let visits = 0;
  const path: (string | number)[] = [];
  const fail = (code: CalculationDiagnostic['code'], message: string): CalculationDiagnostic => ({
    code,
    message,
    severity: 'error',
    jsonPointer: calculationJsonPointer(path),
    affectedOutputIds: [],
  });
  const walk = (value: unknown, depth: number): CalculationDiagnostic | undefined => {
    if (++visits > valueLimit || depth > calculationJsonLimits.depth) return fail('budget', '计算对象结构超过预算。');
    if (!value || typeof value !== 'object') return undefined;
    if (active.has(value)) return fail('cycle', '计算对象必须是有限的 JSON 树。');
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      return fail('invalid-range', '计算对象必须使用普通 JSON 对象。');
    }
    active.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      if (Array.isArray(value) && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) return fail('invalid-range', '计算对象不得包含访问器。');
      path.push(key);
      const issue = walk(descriptor.value, depth + 1);
      path.pop();
      if (issue) return issue;
    }
    active.delete(value);
    return undefined;
  };
  const issue = walk(input, 0);
  return issue ? [issue] : [];
}

/** Inspect member names before JSON.parse can overwrite a duplicate, without evaluating source text. */
export function parseCalculationJson(text: string): CalculationJsonResult {
  let position = 0;
  let visits = 0;
  let pointer: (string | number)[] = [];
  let code: CalculationDiagnostic['code'] = 'malformed-json';
  const fail = (message: string): never => { throw new Error(message); };
  const whitespace = () => {
    while (/[\t\n\r ]/.test(text[position] ?? '') && position < text.length) position++;
  };
  const string = (): string => {
    const start = position++;
    while (position < text.length) {
      const character = text[position++];
      if (character === '\\') {
        position++;
        continue;
      }
      if (character === '"') return JSON.parse(text.slice(start, position)) as string;
    }
    return fail('JSON字符串未结束。');
  };
  const visit = (depth: number, path: (string | number)[]) => {
    pointer = path;
    if (++visits > calculationJsonLimits.values || depth > calculationJsonLimits.depth) {
      code = 'budget';
      fail('JSON结构超过执行预算。');
    }
    whitespace();
    const token = text[position];
    if (token === '{') {
      position++;
      whitespace();
      const keys = new Set<string>();
      if (text[position] === '}') {
        position++;
        return;
      }
      while (position < text.length) {
        whitespace();
        if (text[position] !== '"') fail('JSON对象成员名必须是字符串。');
        const key = string();
        pointer = [...path, key];
        if (keys.has(key)) fail('JSON对象成员名重复：' + key);
        keys.add(key);
        whitespace();
        if (text[position++] !== ':') fail('JSON对象缺少冒号。');
        visit(depth + 1, [...path, key]);
        whitespace();
        if (text[position] === '}') {
          position++;
          return;
        }
        if (text[position++] !== ',') fail('JSON对象缺少逗号。');
      }
      fail('JSON对象未结束。');
    } else if (token === '[') {
      position++;
      whitespace();
      if (text[position] === ']') {
        position++;
        return;
      }
      for (let index = 0; position < text.length; index++) {
        visit(depth + 1, [...path, index]);
        whitespace();
        if (text[position] === ']') {
          position++;
          return;
        }
        if (text[position++] !== ',') fail('JSON数组缺少逗号。');
      }
      fail('JSON数组未结束。');
    } else if (token === '"') {
      string();
    } else {
      const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(position));
      if (!match) fail('JSON值无效。');
      position += match![0].length;
    }
  };
  try {
    if (new TextEncoder().encode(text).byteLength > calculationJsonLimits.bytes) {
      code = 'budget';
      fail('计算文件超过8 MiB。');
    }
    visit(0, []);
    whitespace();
    if (position !== text.length) fail('JSON根值后存在多余内容。');
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (cause) {
    return {
      ok: false,
      diagnostics: [{
        code,
        severity: 'error',
        jsonPointer: calculationJsonPointer(pointer),
        affectedOutputIds: [],
        message: cause instanceof Error ? cause.message : 'JSON格式无效。',
      }],
    };
  }
}

export const calculationClosureRequestSchema = z.object({
  roots: z.array(definitionRefSchema).max(20000),
  sourceIds: z.array(idSchema).max(20000),
  families: z.array(idSchema).max(1000),
}).strict();
