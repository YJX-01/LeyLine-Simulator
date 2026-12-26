import { z } from 'zod';
import {
  attackTypeSchema,
  calculationQuantityTypeSchema,
  calculationSourceSchema,
  calculationValueSchema,
  calculationValueTypeSchema,
  definitionRefSchema,
  elements,
  finiteSchema,
  idSchema,
  millisecondsSchema,
  valueMatchesType,
  type CalculationDiagnostic,
  type DefinitionRef,
  type Value,
  type ValueType,
} from './primitives.ts';

// --- Point combat conditions (shared with hit facts) ---
/** Conditions chosen for a damage point, independent of cultivation and inventory. */
export const combatConditionsSchema = z.object({
  hpRatio: finiteSchema.min(0).max(1).nullable().optional(),
  onField: z.boolean().nullable().optional(),
  shielded: z.boolean().nullable().optional(),
}).strict();

export type CombatConditions = z.infer<typeof combatConditionsSchema>;

// --- Bindings, facts, captures, and bound formulas ---
const actorSelectorSchema = z.discriminatedUnion('role', [
  z.object({ role: z.enum(['owner', 'recipient', 'contributor']) }).strict(),
  z.object({ role: z.literal('fact-actor'), input: idSchema }).strict(),
]);
const calculationReadTimeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('current'), phase: z.enum(['same', 'before', 'after']) }).strict(),
  z.object({ kind: z.literal('capture'), slot: idSchema }).strict(),
  z.object({ kind: z.literal('source-event'), phase: z.enum(['before', 'after']) }).strict(),
  z.object({ kind: z.literal('source-event-or-manual'), phase: z.enum(['before', 'after']) }).strict(),
]);
export type CalculationActorSelector = z.infer<typeof actorSelectorSchema>;
export type CalculationReadTime = z.infer<typeof calculationReadTimeSchema>;
export const sourceAttributeTimeSchema = z.object({
  kind: z.enum(['source-event', 'source-event-or-manual']),
  phase: z.enum(['before', 'after']),
}).strict();
export const teamCountSchema = z.object({
  elements: z.union([z.literal('owner'), z.array(z.enum(elements)).min(1).max(8)
    .refine(values => new Set(values).size === values.length, '元素条件重复。')]),
  match: z.enum(['include', 'exclude']),
  excludeOwner: z.boolean(),
  cap: z.number().int().min(1).max(4).optional(),
  distinctElements: z.literal(true).optional(),
}).strict();
const formulaBindingSchema = z.object({
  kind: z.literal('formula'),
  formula: definitionRefSchema,
  get inputs() { return z.record(idSchema, calculationBindingSchema); },
  output: idSchema,
}).strict();
export const calculationBindingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('attribute'), actor: actorSelectorSchema, key: definitionRefSchema, at: calculationReadTimeSchema,
    excludeCurrentEffect: z.literal(true).optional(), excludeExtraAttack: z.literal(true).optional(),
    excludeOwnerBuffs: z.array(definitionRefSchema).min(1).max(32).optional(), excludeNonConvertible: z.literal(true).optional(),
  }).strict()
    .refine(read => !read.excludeNonConvertible || ['attribute.elementalMastery', 'attribute.energyRecharge'].includes(read.key.id), '排除不可转化来源只适用于精通和充能效率。')
    .refine(read => !read.excludeExtraAttack || read.key.id === 'attribute.attack', '非额外攻击力须读取攻击力属性。'),
  z.object({ kind: z.literal('talent-parameter'), actor: actorSelectorSchema, skillId: idSchema, parameterId: idSchema, type: calculationValueTypeSchema }).strict(),
  z.object({ kind: z.literal('actor-state'), actor: actorSelectorSchema, property: z.enum(['ascension', 'constellation', 'refinement']) }).strict(),
  z.object({
    kind: z.literal('team-attribute'), key: definitionRefSchema, aggregate: z.enum(['max', 'sum']),
    at: sourceAttributeTimeSchema.optional(), excludeNonConvertible: z.literal(true).optional(),
  }).strict()
    .refine(read => !read.excludeNonConvertible || ['attribute.elementalMastery', 'attribute.energyRecharge'].includes(read.key.id),
      '排除不可转化来源只适用于精通和充能效率。'),
  z.object({ kind: z.literal('team-region'), region: idSchema, excludeOwner: z.literal(true).optional(), match: z.literal('exclude').optional() }).strict(),
  teamCountSchema.safeExtend({ kind: z.literal('team-count') }),
  z.object({ kind: z.literal('refinement-parameter'), values: z.array(finiteSchema).length(5), type: calculationQuantityTypeSchema }).strict(),
  z.object({
    kind: z.literal('fact'), key: idSchema, type: calculationValueTypeSchema, at: z.enum(['source-event', 'last-observation', 'hit']).optional(),
    scope: z.enum(['query', 'owner', 'recipient', 'event-actor', 'contributor', 'target', 'team', 'source-event']),
  }).strict(),
  z.object({
    kind: z.literal('enemy'),
    key: definitionRefSchema,
    at: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('current'), phase: z.enum(['same', 'before', 'after']) }).strict(),
      z.object({ kind: z.literal('source-event'), phase: z.enum(['before', 'after']) }).strict(),
    ]),
  }).strict(),
  formulaBindingSchema,
  z.object({ kind: z.literal('constant'), value: calculationValueSchema }).strict(),
]);
export type CalculationBinding = z.infer<typeof calculationBindingSchema>;

export const calculationFactSchema = z.object({
  value: calculationValueSchema.nullable(),
  provenance: z.enum(['explicit', 'recorded', 'derived', 'preset']),
  sourceRefs: z.array(idSchema).max(1000),
}).strict();
export type CalculationFact = z.infer<typeof calculationFactSchema>;
const calculationCaptureSlotSchema = z.object({
  id: idSchema,
  sourceSkillId: idSchema,
  attributes: z.array(definitionRefSchema).min(1).max(1000),
  allowedPhases: z.array(z.enum(['before', 'after'])).min(1).max(2).refine(phases => new Set(phases).size === phases.length, '捕获阶段不得重复。'),
}).strict();
export const boundFormulaSchema = z.object({
  formula: definitionRefSchema,
  bindings: z.record(idSchema, calculationBindingSchema),
  output: idSchema,
  captures: z.array(calculationCaptureSlotSchema).max(1000),
  predicate: calculationBindingSchema.optional(),
}).strict();
export type BoundFormula = z.infer<typeof boundFormulaSchema>;
export type CalculationCaptureSlot = z.infer<typeof calculationCaptureSlotSchema>;

// --- Subject-scoped hit facts ---
const hitFactSubject = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('actor'), id: idSchema }).strict(),
  z.object({ kind: z.literal('target'), id: idSchema }).strict(),
  z.object({ kind: z.literal('team') }).strict(),
  z.object({ kind: z.literal('event') }).strict(),
]);
export const hitFactsSchema = z.array(z.object({ subject: hitFactSubject, values: z.record(idSchema, calculationFactSchema) }).strict()).max(100).superRefine((rows, validation) => {
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const key = JSON.stringify(row.subject);
    if (seen.has(key)) validation.addIssue({ code: 'custom', path: [index, 'subject'], message: '同一主体的命中事实重复。' });
    seen.add(key);
    for (const [field, fact] of Object.entries(row.values)) {
      if (['sigewinne.partyBondOfLife', 'chrysosShieldDamage', 'recoveryOrbBaseHealing', 'recoveryOrbBaseStamina'].includes(field)) {
        const unit = field === 'recoveryOrbBaseStamina' ? 'stamina' : 'hp';
        const scope = field === 'sigewinne.partyBondOfLife' ? 'team' : 'event';
        if (row.subject.kind !== scope || fact.value && (fact.value.kind !== 'quantity' || fact.value.unit !== unit || fact.value.value < 0)) {
          validation.addIssue({ code: 'custom', path: [index, 'values', field], message: '恢复基数或队伍总量的主体、单位或取值无效。' });
        }
      }
      if (['currentEnergy', 'skillCooldownRemaining', 'nearbyEnemies', 'deathmatch.enemiesAtUpdate'].includes(field)) {
        const unit = field === 'currentEnergy' ? 'energy' : field === 'skillCooldownRemaining' ? 'milliseconds' : 'count';
        if (row.subject.kind !== 'actor' || fact.value && (fact.value.kind !== 'quantity' || fact.value.unit !== unit || fact.value.value < 0 || unit !== 'energy' && !Number.isSafeInteger(fact.value.value))) {
          validation.addIssue({ code: 'custom', path: [index, 'values', field], message: '队员事实的单位或取值无效。' });
        }
      }
      if (field !== 'onField' && field !== 'shielded' && field !== 'hpRatio') continue;
      if (row.subject.kind !== 'actor' || fact.value && (field === 'hpRatio' ? fact.value.kind !== 'quantity' || fact.value.unit !== 'scalar' : fact.value.kind !== 'boolean')
        || !combatConditionsSchema.safeParse({ [field]: fact.value?.value ?? null }).success) {
        validation.addIssue({ code: 'custom', path: [index, 'values', field], message: '状态事实的主体、类型或取值无效。' });
      }
    }
  }
});
export type HitFacts = z.infer<typeof hitFactsSchema>;
export type FactSubject = HitFacts[number]['subject'];

export function subjectFacts(rows: HitFacts | undefined, subject: FactSubject) {
  return rows?.find(row => row.subject.kind === subject.kind && (!('id' in subject) || 'id' in row.subject && row.subject.id === subject.id))?.values;
}
export function putHitFact(rows: HitFacts, subject: FactSubject, key: string, value: Value | null, provenance: CalculationFact['provenance'] = 'explicit') {
  const fact: CalculationFact = { value, sourceRefs: [], provenance };
  const values = subjectFacts(rows, subject);
  if (values) values[key] = fact;
  else rows.push({ subject, values: { [key]: fact } });
}
export function actorConditions(rows: HitFacts | undefined, actor: string): CombatConditions {
  const facts = subjectFacts(rows, { kind: 'actor', id: actor });
  return Object.fromEntries(['onField', 'hpRatio', 'shielded'].filter(key => facts && Object.hasOwn(facts, key))
    .map(key => [key, facts![key].value?.value ?? null]));
}

// --- Events, observations, and event selectors ---
export const combatObservationUnits = {
  damageTaken: 'hp',
  bondOfLifeChange: 'hp',
  nightsoulChange: 'scalar',
  nightsoulBurst: 'boolean',
  shieldCreated: 'boolean',
} as const;
export type CombatObservation = keyof typeof combatObservationUnits;
export function validateCombatObservations(
  kind: string,
  facts: Record<string, CalculationFact> | undefined,
  validation: z.RefinementCtx,
  path: (string | number)[] = [],
) {
  if (!facts) return;
  for (const [key, unit] of Object.entries(combatObservationUnits)) {
    const fact = facts[key];
    if (!fact) continue;
    const value = fact.value;
    if (kind !== 'state-change' || value && (unit === 'boolean' ? value.kind !== 'boolean'
      : value.kind !== 'quantity' || value.unit !== unit || key === 'damageTaken' && value.value < 0)) {
      validation.addIssue({ code: 'custom', path: [...path, 'facts', key], message: '战斗状态变化的记录类型、单位或数值范围不符。' });
    }
  }
}
export const auraObservationSchema = z.object({ element: z.enum(['pyro', 'hydro', 'cryo', 'electro']), baseDurationMs: millisecondsSchema }).strict();
const calculationEventSchema = z.object({
  id: idSchema, kind: z.enum(['action', 'hit', 'reaction', 'capture', 'state-change']),
  occurred: z.boolean().nullable().optional(),
  derivedStates: z.object({ before: z.record(idSchema, z.record(idSchema, calculationFactSchema)), after: z.record(idSchema, z.record(idSchema, calculationFactSchema)) }).strict().optional(),
  actionId: idSchema.optional(),
  actorId: idSchema.nullable(), targetIds: z.array(idSchema).max(10000).nullable(),
  timeMs: millisecondsSchema, order: z.number().int().nonnegative().safe(),
  skillId: idSchema.optional(), hitId: idSchema.optional(), category: attackTypeSchema.optional(),
  applications: z.array(z.object({ instanceId: z.string(), active: z.boolean().nullable() }).strict()).optional(),
  reactionId: idSchema.optional(), reactionElement: z.enum(elements).optional(), sourceEventIds: z.array(idSchema).max(1000), facts: z.record(idSchema, calculationFactSchema),
  subjectFacts: hitFactsSchema.refine(rows => rows.every(row => row.subject.kind !== 'event'), '事件字段须存入事件事实。').optional(),
}).strict().superRefine((event, context) => {
  validateCombatObservations(event.kind, event.facts, context);
  if (event.targetIds && new Set(event.targetIds).size !== event.targetIds.length) context.addIssue({ code: 'custom', path: ['targetIds'], message: '事件目标不得重复。' });
  if (new Set(event.sourceEventIds).size !== event.sourceEventIds.length || event.sourceEventIds.includes(event.id)) context.addIssue({ code: 'custom', path: ['sourceEventIds'], message: '事件来源不得重复或引用自身。' });
});
export const calculationEventSelectorSchema = z.object({
  kinds: z.array(z.enum(['action', 'hit', 'reaction', 'capture', 'state-change'])).min(1).max(5),
  zeroDamage: z.literal('unknown').optional(),
  actionIds: z.array(idSchema).min(1).max(1000).optional(),
  actor: z.enum(['owner', 'other-party-member', 'any']), target: z.enum(['query', 'any', 'enemy']),
  skillIds: z.array(idSchema).min(1).max(1000).optional(), hitIds: z.array(idSchema).min(1).max(1000).optional(),
  categories: z.array(attackTypeSchema).min(1).max(attackTypeSchema.options.length).optional(),
  allowZeroDamage: z.literal(true).optional(),
  reactionIds: z.array(idSchema).min(1).max(1000).optional(),
  reactionElements: z.record(idSchema, z.array(z.enum(elements)).min(1).max(elements.length)).optional(),
  observation: z.object({ key: idSchema, test: z.enum(['true', 'increase', 'decrease', 'change']), source: z.literal('owner-before').optional() }).strict().optional(),
}).strict().refine(selector => !selector.zeroDamage || !selector.allowZeroDamage && selector.target !== 'any' && selector.kinds.includes('hit'), '零伤害未知须单独用于对敌命中。');
export type CalculationEvent = z.infer<typeof calculationEventSchema>;
export type CalculationEventSelector = z.infer<typeof calculationEventSelectorSchema>;

const buffEventSelectorSchema = z.union([calculationEventSelectorSchema, z.array(calculationEventSelectorSchema).min(2).max(32)]);
export function buffEventSelectors(selector: z.infer<typeof buffEventSelectorSchema>): CalculationEventSelector[] {
  return Array.isArray(selector) ? selector : [selector];
}

// --- Fixed formula templates ---
/** Signatures are produced by fixed TS templates, never supplied by imported JSON. */
const formulaInputSchema = z.object({
  type: calculationValueTypeSchema, required: z.boolean(), min: finiteSchema.optional(), max: finiteSchema.optional(), default: calculationValueSchema.optional(),
}).strict().superRefine((input, context) => {
  if (input.min !== undefined && input.max !== undefined && input.min > input.max) context.addIssue({ code: 'custom', message: '输入上界小于下界。' });
  if (input.type.kind !== 'quantity' && (input.min !== undefined || input.max !== undefined)) context.addIssue({ code: 'custom', message: '只有数量输入具有数值范围。' });
  if (input.default !== undefined && (input.required || !valueMatchesType(input.default, input.type))) context.addIssue({ code: 'custom', path: ['default'], message: '输入默认值与固定签名不匹配。' });
});
const stat = z.enum(['attack', 'hp', 'defense', 'elementalMastery']);
const relation = z.enum(['lt', 'lte', 'eq', 'gte', 'gt']);
const linearUnit = z.enum(['scalar', 'attack', 'hp', 'defense', 'elementalMastery', 'count']);
const template = <T extends string>(id: T) => ({ id: z.literal(id) });
const terms = z.array(z.object({ stat, attribute: idSchema, ratio: idSchema, count: idSchema.optional(), countUnit: z.literal('scalar').optional() }).strict()
  .refine(term => !term.countUnit || term.count !== undefined, '计数单位必须对应明确的计数输入。')).min(1).max(9);
const channels = z.array(z.object({ output: idSchema, rate: finiteSchema.nonnegative(), cap: finiteSchema.nonnegative() }).strict()).min(1).max(10);
const calculationTemplateSchema = z.discriminatedUnion('id', [
  z.object({ ...template('scaled-damage'), terms, output: idSchema }).strict(),
  z.object({ ...template('damage-sum'), terms: z.number().int().min(2).max(9) }).strict(),
  z.object({ ...template('panel-base'), stat: z.enum(['hp', 'attack', 'defense']) }).strict(),
  z.object({ ...template('ordinary-hit'), baseFlat: z.enum(['attribute', 'effect-port']) }).strict(),
  z.object(template('ordinary-bonus')).strict(),
  z.object(template('defense')).strict(),
  z.object(template('resistance')).strict(),
  z.object(template('crit')).strict(),
  z.object(template('read-milliseconds')).strict(),
  z.object(template('discounted-stamina-cost')).strict(),
  z.object({ ...template('restore-skill-charges'), capacity: z.number().int().min(1).max(10) }).strict(),
  z.object({ ...template('crit-selected'), calculation: definitionRefSchema }).strict(),
  z.object({ ...template('reaction-em-bonus'), family: z.enum(['lunar', 'stellar']) }).strict(),
  z.object({ ...template('standard-reaction'), family: z.enum(['amplifying', 'additive', 'transformative']) }).strict(),
  z.object({ ...template('ordinary-reaction'), element: z.enum(elements), amplifying: definitionRefSchema.optional(), additive: definitionRefSchema.optional() }).strict(),
  z.object({
    ...template('reaction-hit'),
    family: z.enum(['lunar-bloom', 'lunar-charged', 'lunar-crystallize', 'stellar-conduct', 'stellar-swirl']),
    origin: z.enum(['direct', 'individual']), mastery: definitionRefSchema, baseMultiplier: z.boolean().optional(),
  }).strict(),
  z.object({ ...template('level-multiplier'), table: definitionRefSchema }).strict(),
  z.object({ ...template('count-coefficient'), table: definitionRefSchema, max: z.number().int().positive() }).strict(),
  z.object({ ...template('conditional-bonus'), input: idSchema, relation, threshold: finiteSchema, value: finiteSchema, otherwise: finiteSchema, output: idSchema }).strict(),
  z.object({ ...template('threshold-condition'), input: idSchema, relation, threshold: finiteSchema }).strict(),
  z.object({
    ...template('quantity-condition'), input: idSchema, unit: linearUnit.or(z.enum(['energy', 'damage', 'milliseconds'])), relation,
    threshold: finiteSchema.optional(), thresholdInput: idSchema.optional(), maxInput: finiteSchema.nonnegative().optional(),
  }).strict(),
  z.object({ ...template('enum-condition'), input: idSchema, values: z.array(idSchema).min(1).max(16), equals: idSchema }).strict(),
  z.object({ ...template('condition-group'), operator: z.enum(['all', 'any']), terms: z.number().int().min(1).max(16), negate: z.boolean() }).strict(),
  z.object({
    ...template('linear-bonus'),
    input: idSchema,
    inputUnit: linearUnit.or(z.enum(['stamina', 'energy'])),
    outputUnit: z.enum(['scalar', 'attack', 'hp', 'defense', 'elementalMastery', 'damage', 'energy', 'stamina', 'milliseconds']),
    rate: finiteSchema, offset: finiteSchema, threshold: finiteSchema.nonnegative(), output: idSchema,
    maxInput: finiteSchema.nonnegative().optional(),
    confirmedStep: finiteSchema.positive().optional(),
    cap: finiteSchema.nonnegative().optional(), capInput: idSchema.optional(),
    capIncreases: z.array(z.object({ input: idSchema, amount: finiteSchema.positive() }).strict()).min(1).max(6).optional(),
  }).strict(),
  z.object({ ...template('bounded-stat-bonus'), input: idSchema, stat: z.enum(['scalar', 'elementalMastery', 'hp']), threshold: finiteSchema, channels }).strict(),
  z.object({
    ...template('attribute-conversion'),
    stat: z.enum(['hp', 'defense', 'energy', 'elementalMastery']),
    target: z.enum(['attack', 'damage', 'scalar']),
    attribute: idSchema, rate: idSchema, output: idSchema,
    conditionalRate: z.object({ input: idSchema, relation, threshold: finiteSchema, rate: idSchema }).strict().optional(),
  }).strict(),
  z.object({ ...template('stat-product'), unit: z.enum(['scalar', 'attack', 'hp', 'defense', 'elementalMastery', 'damage', 'count', 'energy']) }).strict(),
  z.object({ ...template('healing-amount'), basis: z.literal('attack').optional() }).strict(),
  z.object({ ...template('shield-absorption'), basis: z.enum(['hp', 'attack', 'defense', 'elementalMastery']) }).strict(),
  z.object({ ...template('energy-full') }).strict(),
  z.object({
    ...template('capped-conversion'),
    from: z.enum(['hp', 'attack', 'energy', 'count', 'defense', 'elementalMastery', 'scalar']),
    to: z.enum(['scalar', 'attack', 'elementalMastery']),
    per: finiteSchema.positive(), threshold: finiteSchema.nonnegative().optional(),
  }).strict(),
  z.object({ ...template('constant-bonus'), value: calculationValueSchema, output: idSchema }).strict(),
]).superRefine((selected, context) => {
  if (selected.id === 'ordinary-reaction') {
    if (Boolean(selected.amplifying) !== ['pyro', 'hydro', 'cryo'].includes(selected.element)) context.addIssue({ code: 'custom', path: ['amplifying'], message: '增幅引用必须与元素适用范围一致。' });
    if (Boolean(selected.additive) !== ['electro', 'dendro'].includes(selected.element)) context.addIssue({ code: 'custom', path: ['additive'], message: '激化引用必须与元素适用范围一致。' });
  }
  if (selected.id === 'reaction-hit' && selected.origin === 'individual' && ['lunar-bloom', 'stellar-conduct'].includes(selected.family)) context.addIssue({ code: 'custom', path: ['origin'], message: '所选反应没有该逐人模板。' });
  if (selected.id === 'reaction-hit' && selected.origin !== 'direct' && selected.baseMultiplier) context.addIssue({ code: 'custom', path: ['baseMultiplier'], message: '技能基数倍率只适用于直接反应伤害。' });
  if (selected.id === 'bounded-stat-bonus' && new Set(selected.channels.map(channel => channel.output)).size !== selected.channels.length) context.addIssue({ code: 'custom', path: ['channels'], message: '输出通道重复。' });
  if (selected.id === 'enum-condition' && (new Set(selected.values).size !== selected.values.length || !selected.values.includes(selected.equals))) {
    context.addIssue({ code: 'custom', path: ['values'], message: '枚举条件须使用唯一值及已声明的匹配项。' });
  }
  if (selected.id === 'quantity-condition' && ((selected.threshold === undefined) === (selected.thresholdInput === undefined)
    || selected.input === selected.thresholdInput)) {
    context.addIssue({ code: 'custom', path: ['threshold'], message: '数量比较须声明一个独立的门槛来源。' });
  }
  if (selected.id === 'scaled-damage') {
    const names = selected.terms.flatMap(term => [term.attribute, term.ratio, ...term.count ? [term.count] : []]);
    if (new Set(names).size !== names.length) context.addIssue({ code: 'custom', path: ['terms'], message: '缩放输入身份重复。' });
  }
  if (selected.id === 'linear-bonus' && selected.capIncreases) {
    const names = [selected.input, ...selected.capIncreases.map(increase => increase.input)];
    if (selected.cap === undefined || new Set(names).size !== names.length) context.addIssue({ code: 'custom', path: ['capIncreases'], message: '上限增量须使用基础上限和独立条件。' });
  }
  if (selected.id === 'linear-bonus' && selected.capInput !== undefined
    && (selected.input === selected.capInput || selected.cap !== undefined || selected.confirmedStep !== undefined)) {
    context.addIssue({ code: 'custom', path: ['capInput'], message: '动态上限须为独立输入。' });
  }
  if (selected.id === 'linear-bonus' && selected.confirmedStep !== undefined && (selected.rate <= 0 || selected.capIncreases)) {
    context.addIssue({ code: 'custom', path: ['confirmedStep'], message: '已核实档位需要正比例和固定上限。' });
  }
});
/** Data-only template selection. Operations, signatures, stages and ports belong to TS. */
export const formulaDefinitionSchema = z.object({
  identity: definitionRefSchema,
  template: calculationTemplateSchema,
  sources: z.array(idSchema).max(1000).refine(ids => new Set(ids).size === ids.length, '来源标识重复。').default([]),
}).strict();
export const calculationTemplateIds = Object.freeze(calculationTemplateSchema.options.map(option => option.shape.id.value));
export type FormulaDefinition = z.infer<typeof formulaDefinitionSchema>;
export type FormulaInput = z.infer<typeof formulaInputSchema>;

// --- Attributes and effects ---
export const calculationHitSelectorSchema = z.object({
  skillIds: z.array(idSchema).min(1).max(1000).optional(), hitIds: z.array(idSchema).min(1).max(1000).optional(),
  excludeHitIds: z.array(idSchema).min(1).max(1000).optional(),
  elements: z.array(z.enum(elements)).min(1).max(8).optional(),
  categories: z.array(attackTypeSchema).min(1).max(attackTypeSchema.options.length).optional(),
  families: z.array(idSchema).min(1).max(1000).optional(), origins: z.array(z.enum(['talent', 'reaction', 'triggered'])).min(1).max(3).optional(),
  reactionIds: z.array(idSchema).min(1).max(1000).optional(),
}).strict();

const attributeDomains = [
  'damage',
  'damage-conditional',
  'resource',
  'combat-tempo',
  'combat-defense',
  'combat-geometry',
  'exploration',
] as const;
const attributeDomainSchema = z.enum(attributeDomains);
export type AttributeDomain = z.infer<typeof attributeDomainSchema>;

export const attributeDefinitionSchema = z.object({
  identity: definitionRefSchema, type: calculationValueTypeSchema,
  scope: z.enum(['actor', 'target', 'team', 'hit', 'contributor']),
  domain: attributeDomainSchema,
  base: z.union([z.object({ kind: z.literal('input'), key: idSchema }).strict(), calculationBindingSchema]),
  combine: z.enum(['sum', 'product', 'max', 'replace']),
  bounds: z.object({ min: finiteSchema.optional(), max: finiteSchema.optional() }).strict().optional(),
  sources: z.array(idSchema).max(1000).default([]),
}).strict().superRefine((attribute, context) => {
  if (attribute.combine !== 'replace' && attribute.type.kind !== 'quantity') context.addIssue({ code: 'custom', path: ['combine'], message: '数值合并属性必须是数量。' });
  if (attribute.combine === 'product' && (attribute.type.kind !== 'quantity' || attribute.type.unit !== 'scalar')) context.addIssue({ code: 'custom', path: ['combine'], message: '相乘属性必须为无量纲数量。' });
  if (attribute.bounds && (attribute.type.kind !== 'quantity' || attribute.bounds.min !== undefined && attribute.bounds.max !== undefined && attribute.bounds.min > attribute.bounds.max)) {
    context.addIssue({ code: 'custom', path: ['bounds'], message: '属性范围无效。' });
  }
  if (attribute.base.kind === 'constant' && !valueMatchesType(attribute.base.value, attribute.type)) context.addIssue({ code: 'custom', path: ['base'], message: '基础常量与属性类型不匹配。' });
});

export const effectActivationSchema = z.object({
  elements: z.array(z.enum(elements)).min(1).max(8).optional(),
  weaponTypes: z.array(idSchema).min(1).max(5).optional(),
  characterGameIds: z.array(z.number().int().positive()).min(1).max(32).optional(),
  ascension: z.number().int().min(0).max(6).optional(),
  constellation: z.number().int().min(0).max(6).optional(),
  refinement: z.number().int().min(1).max(5).optional(),
  set: z.object({ id: idSchema, pieces: z.number().int().min(1).max(5) }).strict().optional(),
}).strict();

export const effectDefinitionSchema = z.object({
  identity: definitionRefSchema, buff: definitionRefSchema.optional(), sources: z.array(idSchema).max(1000).default([]),
  activation: effectActivationSchema.default({}),
  recipient: z.discriminatedUnion('role', [
    z.object({ role: z.literal('owner') }).strict(),
    z.object({
      role: z.literal('team'), excludeOwner: z.boolean(),
      elements: z.array(z.enum(elements)).min(1).max(8).optional(), weaponTypes: z.array(idSchema).min(1).max(5).optional(),
      moonsign: z.literal(true).optional(), hexerei: z.literal(true).optional(),
    }).strict(),
    z.object({ role: z.literal('fact-actor'), input: idSchema }).strict(),
    z.object({ role: z.literal('target') }).strict(),
  ]),
  trigger: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('permanent') }).strict(),
    z.object({
      kind: z.literal('event'), selector: buffEventSelectorSchema,
      cooldownMs: z.number().int().positive().max(3600000).optional(), duringTeamInterval: idSchema.optional(),
    }).strict(),
  ]),
  lifetime: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('permanent') }).strict(),
    z.object({ kind: z.literal('interval'), durationMs: z.number().int().positive().max(3600000), phase: z.enum(['before', 'after']) }).strict(),
  ]),
  windowFact: idSchema.optional(),
  predicate: calculationBindingSchema.optional(),
  value: calculationBindingSchema,
  nonConvertible: z.literal(true).optional(),
  extraAttack: z.literal(true).optional(),
  offPanel: z.literal(true).optional(),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('attribute'), attribute: definitionRefSchema }).strict(),
    z.object({ kind: z.literal('port'), formula: definitionRefSchema, port: idSchema }).strict(),
  ]),
  appliesTo: calculationHitSelectorSchema,
  application: z.enum(['always', 'explicit', 'observed']),
  priority: z.number().int().safe(),
  stacking: z.object({
    group: idSchema, scope: z.enum(['owner', 'recipient', 'team']), policy: z.enum(['add', 'replace', 'max']),
    maxStacks: z.number().int().min(1).max(10000), retain: z.enum(['earliest', 'latest', 'highest-priority', 'unverified']),
    crossOwnerUnverified: z.literal(true).optional(),
    crossOwnerAdditiveGroup: idSchema.optional(),
  }).strict(),
}).strict().superRefine((effect, context) => {
  if (effect.stacking.crossOwnerAdditiveGroup && effect.target.kind !== 'attribute') context.addIssue({
    code: 'custom', path: ['stacking', 'crossOwnerAdditiveGroup'], message: '加法叠加组只能用于属性效果。',
  });
  if (effect.nonConvertible && (effect.target.kind !== 'attribute' || !['attribute.elementalMastery', 'attribute.energyRecharge'].includes(effect.target.attribute.id))) {
    context.addIssue({ code: 'custom', path: ['nonConvertible'], message: '该标记只适用于精通和充能效率。' });
  }
  if (effect.stacking.retain === 'unverified' && (effect.stacking.maxStacks !== 1 || effect.stacking.policy !== 'replace')) {
    context.addIssue({ code: 'custom', path: ['stacking'], message: '未核定的取值优先级只适用于同名效果不叠加的情形。' });
  }
  if (effect.extraAttack && (effect.target.kind !== 'attribute' || effect.target.attribute.id !== 'attribute.attack')) {
    context.addIssue({ code: 'custom', path: ['extraAttack'], message: '额外攻击力贡献须指向攻击力。' });
  }
  if (effect.windowFact && effect.trigger.kind !== 'event') context.addIssue({ code: 'custom', path: ['windowFact'], message: '已确认的窗口须对应限时增益。' });
  if ((effect.trigger.kind === 'permanent') !== (effect.lifetime.kind === 'permanent')) context.addIssue({ code: 'custom', path: ['lifetime'], message: '常驻与事件区间的触发/时效必须一致。' });
  if (effect.stacking.policy === 'replace' && effect.stacking.maxStacks !== 1) context.addIssue({ code: 'custom', path: ['stacking'], message: '替换规则只能保留一个实例。' });
});
export type AttributeDefinition = z.infer<typeof attributeDefinitionSchema>;
export type EffectDefinition = z.infer<typeof effectDefinitionSchema>;
export type CalculationHitSelector = z.infer<typeof calculationHitSelectorSchema>;

// --- Aggregates ---
const aggregateDefinitionSchema = z.object({
  identity: definitionRefSchema,
  itemFormula: definitionRefSchema,
  itemOutput: idSchema,
  policy: z.enum(['sum', 'ranked-weighted-sum']),
  rankMetric: z.object({ output: idSchema, at: z.enum(['realized', 'fixed']) }).strict(),
  weights: z.array(finiteSchema.nonnegative()).min(1).max(10000).optional(),
  direction: z.literal('descending'),
  ties: z.literal('equal-value-stable-id'),
  sources: z.array(idSchema).max(1000).default([]),
}).strict().refine(definition => definition.policy === 'sum' || definition.weights !== undefined, '排序聚合必须声明完整权重。');

const aggregateBindingsSchema = z.record(idSchema, calculationValueSchema.nullable());
export const aggregateRequestSchema = z.object({
  definition: definitionRefSchema,
  contributors: z.array(z.object({ id: idSchema, inputs: aggregateBindingsSchema, rankInputs: aggregateBindingsSchema.optional() }).strict()).min(1).max(10000),
  probability: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('fixed') }).strict(),
    z.object({
      kind: z.literal('independent'),
      variables: z.array(z.object({
        id: idSchema, probability: finiteSchema.min(0).max(1).nullable(),
        bindings: z.array(z.object({ contributorId: idSchema, input: idSchema, yes: calculationValueSchema, no: calculationValueSchema }).strict()).min(1).max(10000),
      }).strict()).max(1000),
    }).strict(),
    z.object({
      kind: z.literal('joint'),
      states: z.array(z.object({
        id: idSchema, probability: finiteSchema.min(0).max(1),
        bindings: z.array(z.object({ contributorId: idSchema, input: idSchema, value: calculationValueSchema }).strict()).max(10000),
      }).strict()).min(1).max(256),
    }).strict(),
  ]),
}).strict().superRefine((request, context) => {
  const ids = new Set(request.contributors.map(contributor => contributor.id));
  if (ids.size !== request.contributors.length) context.addIssue({ code: 'custom', path: ['contributors'], message: '贡献者身份重复。' });
  if (request.probability.kind === 'independent') {
    const variables = request.probability.variables;
    if (new Set(variables.map(variable => variable.id)).size !== variables.length) context.addIssue({ code: 'custom', path: ['probability'], message: '随机变量身份重复。' });
    const bindings = new Set<string>();
    for (const variable of variables) for (const binding of variable.bindings) {
      const key = JSON.stringify([binding.contributorId, binding.input]);
      if (!ids.has(binding.contributorId) || bindings.has(key)) context.addIssue({ code: 'custom', path: ['probability'], message: '概率绑定须关联存在的贡献者，且每个输入只能由一个变量确定。' });
      bindings.add(key);
    }
  }
  if (request.probability.kind === 'joint') {
    const states = request.probability.states;
    if (new Set(states.map(state => state.id)).size !== states.length) context.addIssue({ code: 'custom', path: ['probability'], message: '联合概率状态身份重复。' });
    if (Math.abs(states.reduce((total, state) => total + state.probability, 0) - 1) > 1e-12) context.addIssue({ code: 'custom', path: ['probability'], message: '联合概率之和必须为1。' });
    for (const state of states) {
      const bindings = new Set<string>();
      for (const binding of state.bindings) {
        const key = JSON.stringify([binding.contributorId, binding.input]);
        if (!ids.has(binding.contributorId) || bindings.has(key)) context.addIssue({ code: 'custom', path: ['probability'], message: '联合状态的贡献者绑定缺失或重复。' });
        bindings.add(key);
      }
    }
    const signatures = states.map(state => state.bindings.map(binding => JSON.stringify([binding.contributorId, binding.input])).sort().join('|'));
    if (signatures.some(signature => signature !== signatures[0])) context.addIssue({ code: 'custom', path: ['probability'], message: '每个联合状态必须确定相同的输入集合。' });
  }
});

export type AggregateDefinition = z.infer<typeof aggregateDefinitionSchema>;
export type AggregateRequest = z.infer<typeof aggregateRequestSchema>;

// --- Timeline buff intervals ---
export const timelineBuffSchema = z.object({
  id: idSchema,
  actorId: idSchema,
  buff: definitionRefSchema,
  startMs: millisecondsSchema,
  endMs: millisecondsSchema,
  parentId: idSchema.optional(),
  recipientId: idSchema.optional(),
  disabled: z.boolean().optional(),
  facts: z.record(idSchema, calculationValueSchema).optional(),
}).strict().refine(interval => interval.endMs > interval.startMs, '增益区间必须为非空左闭右开区间。');

export type TimelineBuff = z.infer<typeof timelineBuffSchema>;

// --- Combat context and frames ---
const facts = z.record(idSchema, calculationFactSchema);
const actorFacts = z.record(idSchema, idSchema.nullable());
const factSubject = z.discriminatedUnion('kind', [z.object({ kind: z.enum(['actor', 'target']), id: idSchema }).strict(), z.object({ kind: z.literal('team') }).strict()]);
const stateFacts = facts.superRefine((values, validation) => {
  for (const [key, fact] of Object.entries(values)) {
    if (fact.value === null) continue;
    if (key === 'hpRatio' && (fact.value.kind !== 'quantity' || fact.value.unit !== 'scalar' || fact.value.value < 0 || fact.value.value > 1)
      || ['onField', 'shielded'].includes(key) && fact.value.kind !== 'boolean') {
      validation.addIssue({ code: 'custom', path: [key], message: '战斗状态类型或范围不匹配。' });
    }
  }
});
const calculationFactIntervalSchema = z.object({
  id: idSchema, subject: factSubject,
  startMs: millisecondsSchema, endMs: millisecondsSchema,
  facts: stateFacts.refine(values => Object.keys(values).length > 0, '状态区间不得为空。'),
}).strict().refine(interval => interval.endMs > interval.startMs, '状态区间必须为非空左闭右开区间。');
const calculationFactOverrideSchema = z.object({ subject: factSubject, facts: stateFacts }).strict();
const calculationFactFrameSchema = z.object({
  id: idSchema, subject: factSubject, eventId: idSchema,
  phase: z.enum(['before', 'after']),
  facts: stateFacts.refine(values => Object.keys(values).length > 0, '事件状态不得为空。'),
}).strict();
export const combatActorSchema = z.object({
  id: idSchema, inputs: facts, facts: stateFacts, actorFacts,
  identity: z.object({
    element: z.enum(elements), region: z.string().max(160).optional(), weaponType: idSchema.optional(),
    gameId: z.number().int().positive().optional(), suppliesMoonsign: z.boolean().optional(), hexerei: z.boolean().optional(),
    sourceRefs: z.array(idSchema).max(1000),
  }).strict().optional(),
  ascension: z.number().int().min(0).max(6).nullable(),
  constellation: z.number().int().min(0).max(6).nullable(),
  refinement: z.number().int().min(1).max(5).nullable(),
  setCounts: z.record(idSchema, z.number().int().min(0).max(5)),
  effects: z.array(definitionRefSchema).max(10000),
  talents: z.array(z.object({
    id: idSchema, category: z.enum(['normal', 'skill', 'burst']).optional(),
    level: z.number().int().min(1).max(30), upperLevel: z.number().int().min(1).max(30).optional(),
    sourceRefs: z.array(idSchema).max(1000).default([]),
    parameters: z.array(z.object({ id: idSchema, type: calculationValueTypeSchema.nullable(), values: z.array(calculationValueSchema.nullable()).min(1).max(30) }).strict()).max(1000),
  }).strict().refine(talent => talent.upperLevel === undefined || talent.upperLevel > talent.level, '可能的天赋等级上限须高于已确定等级。')).max(1000),
}).strict().refine(actor => !actor.effects.length || actor.ascension !== null && actor.constellation !== null && actor.refinement !== null,
  '启用配装效果需要对应的突破、命座和精炼。');
const targetInputIntervalSchema = z.object({
  id: idSchema,
  startMs: millisecondsSchema,
  endMs: millisecondsSchema,
  inputs: facts,
}).strict().refine(interval => interval.endMs > interval.startMs, '目标属性区间必须为非空左闭右开区间。');
const validatedCombatActors = new WeakSet<object>();

/** Mark an engine-built, already-validated CombatActor so repeated combatContextSchema checks skip redundant actor re-parsing. */
export function markValidatedCombatActor(actor: CombatActor): CombatActor {
  validatedCombatActors.add(actor);
  return actor;
}

const fastCombatActorSchema = z.union([
  z.custom<CombatActor>(value => typeof value === 'object' && value !== null && validatedCombatActors.has(value)),
  combatActorSchema,
]);

export const combatContextSchema = z.object({
  actors: z.array(fastCombatActorSchema).max(1000),
  targets: z.array(z.object({ id: idSchema, inputs: facts, facts: stateFacts, inputIntervals: z.array(targetInputIntervalSchema).max(1000).optional() }).strict()).max(10000),
  team: z.object({ inputs: facts, facts: stateFacts, actorFacts }).strict(),
  events: z.array(calculationEventSchema).max(10000), sources: z.array(calculationSourceSchema).max(20000),
  factIntervals: z.array(calculationFactIntervalSchema).max(10000),
  buffs: z.array(timelineBuffSchema).max(10000).optional(),
  stateFrames: z.array(calculationFactFrameSchema).max(20000).optional(),
  effectRevisions: z.array(z.object({ instanceId: z.string().min(1).max(2000), disabled: z.boolean(), value: calculationValueSchema.optional() }).strict()).max(10000)
    .refine(revisions => new Set(revisions.map(revision => revision.instanceId)).size === revisions.length, '效果修订身份重复。').optional(),
}).strict().superRefine((context, validation) => {
  const actorIds = new Set(context.actors.map(actor => actor.id));
  const targetIds = new Set(context.targets.map(target => target.id));
  const eventIds = new Set(context.events.map(event => event.id));
  for (const [key, size] of [['actors', actorIds.size], ['targets', targetIds.size], ['events', eventIds.size]] as const) {
    if (size !== context[key].length) validation.addIssue({ code: 'custom', path: [key], message: '上下文身份重复。' });
  }
  for (const [index, event] of context.events.entries()) {
    for (const { subject } of event.subjectFacts ?? []) {
      if (subject.kind === 'actor' && !actorIds.has(subject.id) || subject.kind === 'target' && !targetIds.has(subject.id)) {
        validation.addIssue({ code: 'custom', path: ['events', index, 'subjectFacts'], message: '状态覆盖引用已失效。' });
      }
    }
    if (event.actorId !== null && !actorIds.has(event.actorId) || event.targetIds?.some(id => !targetIds.has(id)) || event.sourceEventIds.some(id => !eventIds.has(id))) {
      validation.addIssue({ code: 'custom', path: ['events', index], message: '事件引用了不存在的队员、目标或来源事件。' });
    }
  }
  for (const [index, actor] of context.actors.entries()) {
    if (new Set(actor.talents.map(talent => talent.id)).size !== actor.talents.length || actor.talents.some(talent => new Set(talent.parameters.map(parameter => parameter.id)).size !== talent.parameters.length)) {
      validation.addIssue({ code: 'custom', path: ['actors', index, 'talents'], message: '技能或参数身份重复。' });
    }
    if (Object.values(actor.actorFacts).some(id => id !== null && !actorIds.has(id))) validation.addIssue({ code: 'custom', path: ['actors', index, 'actorFacts'], message: '队员事实引用不存在的队员。' });
  }
  if (Object.values(context.team.actorFacts).some(id => id !== null && !actorIds.has(id))) validation.addIssue({ code: 'custom', path: ['team', 'actorFacts'], message: '队伍事实引用不存在的队员。' });
  const intervalIds = new Set<string>();
  const fields = new Map<string, { start: number; end: number; index: number }[]>();
  const stateFrameIds = new Set<string>();
  const stateFrameFields = new Set<string>();
  for (const [index, entry] of (context.stateFrames ?? []).entries()) {
    if (stateFrameIds.has(entry.id) || !eventIds.has(entry.eventId) || entry.subject.kind !== 'team' && !(entry.subject.kind === 'actor' ? actorIds : targetIds).has(entry.subject.id)) {
      validation.addIssue({ code: 'custom', path: ['stateFrames', index], message: '事件状态身份或引用不合法。' });
    }
    stateFrameIds.add(entry.id);
    for (const key of Object.keys(entry.facts)) {
      const identity = JSON.stringify([entry.subject, entry.eventId, entry.phase, key]);
      if (stateFrameFields.has(identity)) validation.addIssue({ code: 'custom', path: ['stateFrames', index], message: '同一事件阶段、对象和状态不得重复定义。' });
      stateFrameFields.add(identity);
    }
  }
  const onField: { start: number; end: number; actor: string; index: number }[] = [];
  for (const [index, interval] of context.factIntervals.entries()) {
    if (intervalIds.has(interval.id)) validation.addIssue({ code: 'custom', path: ['factIntervals', index], message: '状态区间身份重复。' });
    intervalIds.add(interval.id);
    const subject = interval.subject;
    if (subject.kind !== 'team' && !(subject.kind === 'actor' ? actorIds : targetIds).has(subject.id)) validation.addIssue({ code: 'custom', path: ['factIntervals', index, 'subject'], message: '状态区间引用已失效。' });
    for (const key of Object.keys(interval.facts)) {
      const identity = JSON.stringify([subject, key]);
      const entries = fields.get(identity) ?? [];
      entries.push({ start: interval.startMs, end: interval.endMs, index });
      fields.set(identity, entries);
    }
    if (subject.kind === 'actor' && interval.facts.onField?.value?.kind === 'boolean' && interval.facts.onField.value.value) {
      onField.push({ start: interval.startMs, end: interval.endMs, actor: subject.id, index });
    }
  }
  for (const entries of fields.values()) {
    entries.sort((a, b) => a.start - b.start || a.end - b.end);
    let end = -1;
    for (const entry of entries) {
      if (entry.start < end) validation.addIssue({ code: 'custom', path: ['factIntervals', entry.index], message: '同一对象、同一字段的状态区间不得重叠。' });
      end = Math.max(end, entry.end);
    }
  }
  onField.sort((a, b) => a.start - b.start || a.end - b.end);
  let previous = onField[0];
  for (const entry of onField.slice(1)) {
    if (previous && entry.start < previous.end && entry.actor !== previous.actor) validation.addIssue({ code: 'custom', path: ['factIntervals', entry.index], message: '同一时刻不得有多位队员站场。' });
    if (!previous || entry.end > previous.end) previous = entry;
  }
  const buffIds = new Set<string>();
  for (const [index, interval] of (context.buffs ?? []).entries()) {
    if (buffIds.has(interval.id)) validation.addIssue({ code: 'custom', path: ['buffs', index, 'id'], message: '增益区间身份重复。' });
    buffIds.add(interval.id);
    if (!actorIds.has(interval.actorId)) validation.addIssue({ code: 'custom', path: ['buffs', index, 'actorId'], message: '增益区间引用的持有者队员不存在。' });
    if (interval.recipientId !== undefined && !actorIds.has(interval.recipientId)) validation.addIssue({ code: 'custom', path: ['buffs', index, 'recipientId'], message: '增益区间引用的受益队员不存在。' });
    if (interval.parentId !== undefined && !eventIds.has(interval.parentId)) validation.addIssue({ code: 'custom', path: ['buffs', index, 'parentId'], message: '增益区间引用的父事件不存在。' });
  }
});
export const combatFrameSchema = z.object({
  ownerId: idSchema, recipientId: idSchema, contributorId: idSchema.nullable(), targetId: idSchema, eventId: idSchema,
  sourceEventId: idSchema.nullable(), phase: z.enum(['before', 'after']),
  facts, actorFacts,
  hit: z.object({
    skillId: idSchema.nullable(), hitId: idSchema.nullable(), element: z.enum(elements), category: attackTypeSchema.nullable(),
    family: idSchema, origin: z.enum(['talent', 'reaction', 'triggered']), reactionId: idSchema.nullable(),
  }).strict().superRefine((hit, validation) => {
    if (hit.origin === 'talent' && (hit.skillId === null || hit.hitId === null || hit.category === null)) validation.addIssue({ code: 'custom', message: '技能命中必须关联技能、稳定命中身份和类别。' });
    if (hit.origin === 'reaction' && (hit.reactionId === null || hit.category !== null)) validation.addIssue({ code: 'custom', message: '独立反应须有反应身份，且不继承普通攻击类别。' });
  }).nullable(),
  captures: z.record(idSchema, z.object({ eventId: idSchema, phase: z.enum(['before', 'after']), virtual: z.literal(true).optional() }).strict().nullable()),
  applications: z.array(z.object({ instanceId: z.string().min(1).max(2000), active: z.boolean().nullable() }).strict()).max(10000),
  factOverrides: z.array(calculationFactOverrideSchema).max(10000),
}).strict().superRefine((frame, validation) => {
  if (new Set(frame.applications.map(application => application.instanceId)).size !== frame.applications.length) validation.addIssue({ code: 'custom', path: ['applications'], message: '适用事实实例不得重复。' });
  const fields = new Set<string>();
  for (const [index, override] of frame.factOverrides.entries()) for (const key of Object.keys(override.facts)) {
    const identity = JSON.stringify([override.subject, key]);
    if (fields.has(identity)) validation.addIssue({ code: 'custom', path: ['factOverrides', index], message: '同一对象、同一字段不得重复覆盖。' });
    fields.add(identity);
  }
});
export type CombatContext = z.infer<typeof combatContextSchema>;
export type CombatActor = z.infer<typeof combatActorSchema>;
export type CombatFrame = z.infer<typeof combatFrameSchema>;
export type CalculationFactFrame = z.infer<typeof calculationFactFrameSchema>;

// --- Bound aggregates ---
const independentBinding = z.object({ contributorId: idSchema, fact: idSchema, yes: calculationValueSchema, no: calculationValueSchema }).strict();
const jointBinding = z.object({ contributorId: idSchema, fact: idSchema, value: calculationValueSchema }).strict();
export const boundAggregateRequestSchema = z.object({
  definition: definitionRefSchema,
  contributors: z.array(z.object({
    id: idSchema, qualified: z.boolean().nullable(), invocation: boundFormulaSchema, frame: combatFrameSchema,
    rankFrame: combatFrameSchema.optional(),
  }).strict()).min(1).max(1000),
  probability: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('fixed') }).strict(),
    z.object({
      kind: z.literal('independent'),
      variables: z.array(z.object({
        id: idSchema, probability: z.object({ kind: z.enum(['probability', 'crit-rate']), contributorId: idSchema, binding: calculationBindingSchema }).strict().nullable(),
        bindings: z.array(independentBinding).min(1).max(1000),
      }).strict()).max(1000),
    }).strict(),
    z.object({
      kind: z.literal('joint'),
      states: z.array(z.object({
        id: idSchema, probability: finiteSchema.min(0).max(1), bindings: z.array(jointBinding).max(10000),
      }).strict()).min(1).max(256),
    }).strict(),
  ]),
}).strict().superRefine((request, validation) => {
  const ids = new Set(request.contributors.map(contributor => contributor.id));
  const first = request.contributors[0].frame;
  if (ids.size !== request.contributors.length) validation.addIssue({ code: 'custom', path: ['contributors'], message: '贡献者身份重复。' });
  for (const [index, contributor] of request.contributors.entries()) for (const frame of [contributor.frame, ...contributor.rankFrame ? [contributor.rankFrame] : []]) {
    if (frame.ownerId !== contributor.id || frame.recipientId !== contributor.id || frame.contributorId !== contributor.id
      || frame.eventId !== first.eventId || frame.targetId !== first.targetId || frame.phase !== first.phase) {
      validation.addIssue({ code: 'custom', path: ['contributors', index, 'frame'], message: '贡献者须读取自己的配装，并共享事件、目标和阶段。' });
    }
  }
  if (request.probability.kind === 'independent') for (const [index, variable] of request.probability.variables.entries()) {
    if (variable.probability && !ids.has(variable.probability.contributorId)) validation.addIssue({ code: 'custom', path: ['probability', 'variables', index], message: '概率读取引用了不存在的贡献者。' });
  }
});
export type BoundAggregateRequest = z.infer<typeof boundAggregateRequestSchema>;

// --- Event state machines ---
const stateValueSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('literal'), value: calculationValueSchema }).strict(),
  z.object({ kind: z.literal('formula'), invocation: boundFormulaSchema }).strict(),
  z.object({ kind: z.literal('input'), key: idSchema, type: calculationValueTypeSchema, scope: z.enum(['event', 'owner']) }).strict(),
]);
const stateVariableSchema = z.object({
  key: idSchema, label: z.string().min(1).max(120).optional(), type: calculationValueTypeSchema, kind: z.enum(['value', 'stacked']), inactiveValue: calculationValueSchema,
  capacity: finiteSchema.nonnegative().max(10000).nullable(), knownCapacityFloor: finiteSchema.nonnegative().max(10000).optional(),
  duration: stateValueSourceSchema.optional(), overflow: z.enum(['retain-latest', 'unknown']),
  expireUpdates: z.array(z.object({ state: idSchema }).strict()).max(1000).default([]),
}).strict().superRefine((state, validation) => {
  if (!valueMatchesType(state.inactiveValue, state.type)) validation.addIssue({ code: 'custom', path: ['inactiveValue'], message: '过期值与状态类型不符。' });
  if (state.kind === 'stacked' && (state.type.kind !== 'quantity' || state.type.unit !== 'count' || !Number.isSafeInteger(state.capacity) || !state.capacity || !state.duration)) {
    validation.addIssue({ code: 'custom', message: '独立层数须有整数上限及每层时效。' });
  }
  if (state.kind === 'stacked' && (state.inactiveValue.kind !== 'quantity' || state.inactiveValue.value !== 0)) {
    validation.addIssue({ code: 'custom', path: ['inactiveValue'], message: '独立层数清除后必须为零。' });
  }
  if (state.type.kind !== 'quantity' && (state.capacity !== null || state.knownCapacityFloor !== undefined)) {
    validation.addIssue({ code: 'custom', path: ['capacity'], message: '非数量状态不声明数量上限。' });
  }
  if (state.type.kind === 'quantity' && state.capacity === null && state.knownCapacityFloor === undefined) {
    validation.addIssue({ code: 'custom', path: ['capacity'], message: '数量上限未知时须明确给出已核验的容量下界，不能视为无限资源。' });
  }
  if (
    state.type.kind === 'quantity'
    && state.type.unit === 'count'
    && (state.capacity !== null && !Number.isSafeInteger(state.capacity)
      || state.knownCapacityFloor !== undefined && !Number.isSafeInteger(state.knownCapacityFloor))
  ) {
    validation.addIssue({ code: 'custom', path: ['capacity'], message: '次数上限须为安全整数。' });
  }
  if (state.capacity !== null && state.knownCapacityFloor !== undefined && state.knownCapacityFloor > state.capacity) {
    validation.addIssue({ code: 'custom', path: ['knownCapacityFloor'], message: '已知容量下界超过上限。' });
  }
});
const stateMachineDefinitionSchema = z.object({
  identity: definitionRefSchema, template: z.object({ id: z.literal('event-state') }).strict(),
  sources: z.array(idSchema).max(1000).default([]), states: z.array(stateVariableSchema).max(1000),
  requirements: z.array(z.object({ id: idSchema, selector: calculationEventSelectorSchema, predicate: boundFormulaSchema }).strict()).max(1000).default([]),
  transitions: z.array(z.object({
    id: idSchema, selector: calculationEventSelectorSchema, phase: z.enum(['before', 'after']), priority: z.number().int().safe(),
    activation: z.object({ ascension: z.number().int().min(0).max(6).optional(), constellation: z.number().int().min(0).max(6).optional() }).strict().default({}),
    predicate: boundFormulaSchema.optional(),
    updates: z.array(z.object({ state: idSchema, operation: z.enum(['set', 'add', 'consume', 'clear', 'unknown']), value: stateValueSourceSchema.optional() }).strict()
      .refine(update => ['clear', 'unknown'].includes(update.operation) === (update.value === undefined), '清除及明确缺口不提供数值；其他更新必须提供明确数值。')).min(1).max(1000),
  }).strict()).max(1000),
}).strict().superRefine((machine, validation) => {
  const states = new Map(machine.states.map(state => [state.key, state]));
  if (states.size !== machine.states.length || new Set(machine.transitions.map(transition => transition.id)).size !== machine.transitions.length
    || new Set(machine.requirements.map(requirement => requirement.id)).size !== machine.requirements.length) {
    validation.addIssue({ code: 'custom', message: '状态、约束或转换身份重复。' });
  }
  if (new Set(machine.transitions.map(transition => transition.phase + ':' + transition.priority)).size !== machine.transitions.length) {
    validation.addIssue({ code: 'custom', path: ['transitions'], message: '同一阶段的转换顺序必须明确，不能用身份裁定。' });
  }
  for (const [index, state] of machine.states.entries()) for (const update of state.expireUpdates) {
    const target = states.get(update.state);
    if (!target) validation.addIssue({ code: 'custom', path: ['states', index, 'expireUpdates'], message: '过期更新引用不存在。' });
  }
  for (const [index, transition] of machine.transitions.entries()) for (const update of transition.updates) {
    const state = states.get(update.state);
    if (!state || ['add', 'consume'].includes(update.operation) && state.type.kind !== 'quantity') {
      validation.addIssue({ code: 'custom', path: ['transitions', index, 'updates'], message: '状态更新引用或运算类型不符。' });
    }
    if (state?.kind === 'stacked' && update.operation === 'consume') {
      validation.addIssue({ code: 'custom', path: ['transitions', index, 'updates'], message: '独立层数的逐层消耗顺序尚未声明；可使用明确的清除或重新设置。' });
    }
    if (state && update.value?.kind === 'literal' && !valueMatchesType(update.value.value, state.type)) {
      validation.addIssue({ code: 'custom', path: ['transitions', index, 'updates'], message: '状态更新数值单位不符。' });
    }
  }
});
export const stateMachineRequestSchema = z.object({
  id: idSchema.max(80), definition: definitionRefSchema, ownerId: idSchema, targetId: idSchema, startMs: millisecondsSchema,
  initial: z.record(idSchema, z.object({
    value: calculationValueSchema.nullable(),
    expiresAtMs: millisecondsSchema.nullable(),
    stackExpiries: z.array(millisecondsSchema.nullable()).max(10000).optional(),
  }).strict()),
}).strict();
export type StateValueSource = z.infer<typeof stateValueSourceSchema>;
export type StateVariable = z.infer<typeof stateVariableSchema>;
export type StateMachineDefinition = z.infer<typeof stateMachineDefinitionSchema>;
export type StateMachineRequest = z.infer<typeof stateMachineRequestSchema>;

// --- Queries and inventory allocations ---
export const calculationSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('output'), eventId: idSchema, outputId: idSchema }).strict(),
  z.object({ kind: z.literal('event-total'), eventId: idSchema }).strict(),
]);
const inventoryAllocationSchema = z.object({
  actorId: idSchema,
  artifacts: z.array(z.object({
    slot: z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']),
    inventoryAccountId: idSchema.nullable(),
    inventoryItemId: idSchema.nullable(),
  }).strict()).max(5),
}).strict().superRefine((allocation, validation) => {
  if (new Set(allocation.artifacts.map(item => item.slot)).size !== allocation.artifacts.length) validation.addIssue({ code: 'custom', path: ['artifacts'], message: '同一队员装备部位重复。' });
  const identities = allocation.artifacts.filter(item => item.inventoryAccountId !== null && item.inventoryItemId !== null).map(item => JSON.stringify([item.inventoryAccountId, item.inventoryItemId]));
  if (new Set(identities).size !== identities.length) validation.addIssue({ code: 'custom', path: ['artifacts'], message: '同一队员不能将同一库存物品用于多个部位。' });
});
export const inventoryAllocationsSchema = z.array(inventoryAllocationSchema).max(1000)
  .refine(allocations => new Set(allocations.map(allocation => allocation.actorId)).size === allocations.length, '装备占用队员身份重复。');

const damageOccurrenceSchema = z.object({
  eventId: idSchema, outputId: idSchema, actorId: idSchema.nullable(), contributorIds: z.array(idSchema).max(10000), family: idSchema,
  computation: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('formula'), invocation: boundFormulaSchema, frame: combatFrameSchema }).strict(),
    z.object({ kind: z.literal('aggregate'), request: aggregateRequestSchema }).strict(),
    z.object({ kind: z.literal('bound-aggregate'), request: boundAggregateRequestSchema }).strict(),
  ]),
}).strict().superRefine((output, validation) => {
  if (new Set(output.contributorIds).size !== output.contributorIds.length) validation.addIssue({ code: 'custom', path: ['contributorIds'], message: '参与队员不得重复。' });
  if (output.computation.kind === 'formula') {
    const { frame } = output.computation;
    if (output.actorId !== frame.ownerId || output.eventId !== frame.eventId || frame.hit && frame.hit.family !== output.family) {
      validation.addIssue({ code: 'custom', path: ['computation', 'frame'], message: '公式读取帧与输出归属不一致。' });
    }
  } else {
    const ids = output.computation.request.contributors.map(contributor => contributor.id).sort();
    if (JSON.stringify(ids) !== JSON.stringify([...output.contributorIds].sort())) {
      validation.addIssue({ code: 'custom', path: ['contributorIds'], message: '聚合参与队员必须与明确请求完全一致。' });
    }
  }
});
export const damageQuerySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hit'), output: damageOccurrenceSchema, inventoryAllocations: inventoryAllocationsSchema.optional() }).strict()
    .refine(query => query.output.computation.kind === 'formula' && query.output.computation.frame.hit !== null
      && query.output.computation.frame.hit.origin !== 'reaction' && query.output.computation.frame.hit.hitId !== null,
    '技能命中请求必须引用技能公式输出。'),
  z.object({ kind: z.literal('event'), eventId: idSchema, outputs: z.array(damageOccurrenceSchema).max(10000), inventoryAllocations: inventoryAllocationsSchema.optional() }).strict()
    .superRefine((query, validation) => {
      if (new Set(query.outputs.map(output => output.outputId)).size !== query.outputs.length || query.outputs.some(output => output.eventId !== query.eventId)) {
        validation.addIssue({ code: 'custom', path: ['outputs'], message: '事件输出须有唯一身份，且属于该事件。' });
      }
    }),
]);
export type InventoryAllocation = z.infer<typeof inventoryAllocationSchema>;
export type DamageOccurrence = z.infer<typeof damageOccurrenceSchema>;
export type DamageQuery = z.infer<typeof damageQuerySchema>;

// --- Evaluation result types ---
export type EvaluatedValue = { state: 'known'; value: Value; traceId: string }
  | { state: 'unknown' | 'invalid'; reasons: string[]; traceId: string };
export interface CalculationTraceNode {
  id: string;
  kind: 'read' | 'node' | 'call' | 'budget' | 'aggregate' | 'attribute' | 'effect' | 'capture' | 'state';
  definition: DefinitionRef;
  nodeId: string;
  dependencies: string[];
  value: Value | null;
  state: EvaluatedValue['state'];
  sourceRefs: string[];
  provenance?: CalculationFact['provenance'];
  context?: { eventId: string; phase: 'before' | 'after'; actorId?: string; recipientId?: string; effectInstanceId?: string; captureSlot?: string };
}
export interface RequiredInput {
  key: string;
  type: ValueType;
  scope: string;
  requiredBy: string[];
  min?: number;
  max?: number;
  sourceRefs: string[];
}
type CalculationAssumptionCategory = 'hit-setup' | 'actor-state' | 'hit-premise' | 'buff-fallback';
export interface CalculationAssumption {
  category: CalculationAssumptionCategory;
  subject: string;
  key: string;
  value: Value | null;
  label?: string;
}
export interface FormulaEvaluation {
  execution: 'complete' | 'partial' | 'invalid';
  outputs: Record<string, EvaluatedValue>;
  stages: { id: string; value: EvaluatedValue }[];
  trace: CalculationTraceNode[];
  diagnostics: CalculationDiagnostic[];
  requiredInputs: RequiredInput[];
  assumptions?: CalculationAssumption[];
  work: { visits: number; traceNodes: number };
}

export interface AggregateEvaluation {
  execution: 'complete' | 'partial' | 'invalid';
  value: EvaluatedValue;
  states: { id: string; probability: number; ranking: { contributorId: string; value: number; rankMetric: number; weight: number }[]; value: number | null }[];
  trace: CalculationTraceNode[];
  diagnostics: CalculationDiagnostic[];
  requiredInputs: RequiredInput[];
  work: { visits: number; traceNodes: number };
}

export interface CalculationFeasibility {
  category: 'inventory-allocation' | 'resource-cooldown' | 'resource-energy';
  status: 'pass' | 'conflict' | 'unknown';
  actorIds: string[];
  itemRefs: { accountId: string; itemId: string; actorIds: string[] }[];
  diagnostics: CalculationDiagnostic[];
}
export interface StructuredDamageOutput {
  id: string;
  eventId: string;
  outputId: string;
  actorId: string | null;
  contributorIds: string[];
  computation: { kind: 'formula' | 'aggregate' | 'bound-aggregate'; definition: DefinitionRef };
  family: string;
  execution: FormulaEvaluation['execution'];
  value: EvaluatedValue;
  stages: FormulaEvaluation['stages'];
  diagnosticIds: string[];
  aggregation?: { states: AggregateEvaluation['states'] };
}
export interface StructuredDamageEvaluation {
  execution: FormulaEvaluation['execution'];
  outputs: StructuredDamageOutput[];
  events: { eventId: string; outputIds: string[]; total: EvaluatedValue }[];
  totals: { all: EvaluatedValue; objective: EvaluatedValue };
  feasibility: CalculationFeasibility[];
  trace: CalculationTraceNode[];
  diagnostics: CalculationDiagnostic[];
  requiredInputs: RequiredInput[];
  assumptions?: CalculationAssumption[];
  work: FormulaEvaluation['work'];
}

// --- Portable calculation bundle ---
const calculationTableSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('integer'), identity: definitionRefSchema, start: z.number().int().nonnegative().safe(),
    valueType: calculationValueTypeSchema, values: z.array(calculationValueSchema.nullable()).min(1).max(10000), sources: z.array(idSchema).max(1000).default([]),
  }).strict(),
  z.object({
    kind: z.literal('enum'), identity: definitionRefSchema, keys: z.array(idSchema).min(1).max(10000),
    valueType: calculationValueTypeSchema, values: z.record(idSchema, calculationValueSchema.nullable()), sources: z.array(idSchema).max(1000).default([]),
  }).strict(),
]).superRefine((table, context) => {
  if (table.kind === 'integer' && !Number.isSafeInteger(table.start + table.values.length - 1)) {
    context.addIssue({ code: 'custom', path: ['start'], message: '表索引超出安全整数范围。' });
  }
  if (table.kind === 'enum' && (new Set(table.keys).size !== table.keys.length || Object.keys(table.values).length !== table.keys.length
    || table.keys.some(key => !Object.hasOwn(table.values, key)))) {
    context.addIssue({ code: 'custom', path: ['keys'], message: '枚举表的键必须唯一并完整匹配数值项。' });
  }
  const entries = table.kind === 'integer' ? table.values.entries() : Object.entries(table.values);
  for (const [key, value] of entries) if (value !== null && !valueMatchesType(value, table.valueType)) {
    context.addIssue({ code: 'custom', path: ['values', key], message: '表值不符合声明类型。' });
  }
});

/** Portable data definitions; algorithms and event-state operations are fixed by the runtime. */
export const calculationBundleSchema = z.object({
  sources: z.array(calculationSourceSchema).max(20000).default([]),
  tables: z.array(calculationTableSchema).max(1000).default([]),
  formulas: z.array(formulaDefinitionSchema).max(20000).default([]),
  attributes: z.array(attributeDefinitionSchema).max(10000).default([]),
  effects: z.array(effectDefinitionSchema).max(10000).default([]),
  damageFamilies: z.array(idSchema).max(1000).refine(families => new Set(families).size === families.length, '伤害族标识重复。').optional(),
  stateMachines: z.array(stateMachineDefinitionSchema).max(1000).default([]),
  aggregates: z.array(aggregateDefinitionSchema).max(1000).default([]),
}).strict();

export type TableDefinition = z.infer<typeof calculationTableSchema>;
export type CalculationBundle = z.infer<typeof calculationBundleSchema>;

export const calculationClosureRequestSchema = z.object({
  roots: z.array(definitionRefSchema).max(20000),
  sourceIds: z.array(idSchema).max(20000),
  families: z.array(idSchema).max(1000),
}).strict();
