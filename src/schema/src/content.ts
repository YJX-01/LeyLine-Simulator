import { z } from 'zod';
import { metadataAcquisitionPath } from './metadata-fields.ts';
import {
  attackTypeSchema,
  calculationQuantityTypeSchema,
  calculationValueTypeSchema,
  contentSourceSchema,
  definitionKey,
  definitionRefSchema,
  directLunarFamilies,
  elements,
  finiteSchema,
  idSchema,
  namespaceSchema,
  statSchema,
  valueMatchesType,
  type DefinitionRef,
} from './primitives.ts';
import { artifactSlotSchema } from './artifact-tables.ts';
import {
  boundFormulaSchema,
  calculationBundleSchema,
  effectActivationSchema,
  effectDefinitionSchema,
  formulaDefinitionSchema,
  type AttributeDefinition,
  type AttributeDomain,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
} from './calculation.ts';
import {
  combatExpressionSchema as expression,
  combatFactDeclaration,
  commonCombatFacts,
  partyInfusionElements,
} from './buffs.ts';
import { actionKindSchema } from './actions.ts';

// --- Talents, passives, constellations, and rank resolution ---
const damageScalingStatSchema = z.enum(['attack', 'hp', 'defense', 'elementalMastery']);
export type DamageScalingStat = z.infer<typeof damageScalingStatSchema>;
const parameterSchema = z.object({
  id: idSchema,
  unit: z.enum(['ratio', 'scalar', 'seconds', 'energy', 'stamina', 'staminaPerSecond', 'pointsPerSecond', 'hp', 'attack', 'defense', 'elementalMastery', 'count', 'unknown']),
  values: z.array(finiteSchema).min(1).max(30),
}).strict();
const talentInputSchema = z.object({
  id: idSchema, type: calculationQuantityTypeSchema, min: finiteSchema.nonnegative(), max: finiteSchema.nonnegative(), integer: z.boolean(),
  constellationLimits: z.array(z.object({ rank: z.number().int().min(1).max(6), max: finiteSchema.nonnegative() }).strict()).max(6).optional(),
}).strict().refine(input => input.max >= input.min && (!input.integer || (Number.isInteger(input.min) && Number.isInteger(input.max)))
  && (input.constellationLimits ?? []).every(limit => limit.max >= input.min && (!input.integer || Number.isInteger(limit.max)))
  && new Set(input.constellationLimits?.map(limit => limit.rank)).size === (input.constellationLimits ?? []).length, '技能输入范围无效。');
const talentFieldsSchema = z.object({
  id: idSchema, name: idSchema, description: z.string().max(40000), flavorText: z.string().max(10000).optional(),
  category: z.enum(['normal', 'skill', 'burst']), element: z.enum(elements),
  energyCapacity: z.union([z.literal(0), z.object({ parameter: idSchema }).strict()]).optional(),
  cooldownParameter: idSchema.optional(),
  skillCharges: z.number().int().min(1).max(10).optional(),
  parameters: z.array(parameterSchema).max(100),
  details: z.array(z.object({ label: z.string().max(500), template: z.string().max(2000) }).strict()).max(100),
  inputs: z.array(talentInputSchema).max(20).optional(),
  noIndependentDamage: z.literal(true).optional(),
  partyInfusion: z.enum(partyInfusionElements).optional(),
}).strict();
const talentCategory = z.enum(['normal', 'skill', 'burst']);
const talentBonus = z.object({ category: talentCategory, levels: z.literal(3) }).strict();
const passiveSchema = z.object({
  id: idSchema, name: idSchema, description: z.string().max(40000), unlockAscension: z.number().int().min(0).max(6).nullable(), moonsignLevel: z.literal(1).optional(),
  talentBonuses: z.array(talentBonus.extend({
    levels: z.literal(1),
    recipient: z.literal('team'),
    exactPartyElements: z.array(z.enum(elements)).min(1).max(7).refine(list => new Set(list).size === list.length, '队伍元素条件不得重复。').optional(),
  })).min(1).max(3).refine(rules => new Set(rules.map(rule => rule.category)).size === rules.length, '同一被动不得重复授予同类天赋等级。').optional(),
}).strict();
const constellationSchema = z.object({
  rank: z.number().int().min(1).max(6), name: idSchema, description: z.string().max(40000),
  extraSkillCharge: z.literal(1).optional(),
  partyInfusion: z.enum(partyInfusionElements).optional(),
  talentBonuses: z.array(talentBonus).max(3).optional(),
}).strict();
export type Talent = z.infer<typeof talentFieldsSchema>;

export function talentInputMaximum(input: NonNullable<Talent['inputs']>[number], constellation: number): number {
  return (input.constellationLimits ?? []).reduce((current, limit) => limit.rank <= constellation && limit.rank > current.rank ? limit : current, { rank: 0, max: input.max }).max;
}

/** Missing values stay unknown; supplied values must belong to this talent's source-declared range. */
export function talentInputIssues(talent: Pick<Talent, 'inputs'>, values: Record<string, number | null> = {}, constellation = 0): string[] {
  return Object.entries(values).flatMap(([id, value]) => {
    const input = talent.inputs?.find(input => input.id === id);
    if (!input) return [`技能未声明此命中输入：${id}`];
    return value !== null && (!Number.isFinite(value) || value < input.min || value > talentInputMaximum(input, constellation) || (input.integer && !Number.isInteger(value)))
      ? [`命中输入超出技能声明范围或整数要求：${id}`] : [];
  });
}

function talentLevelBonus(
  character: { constellations: readonly { rank: number; talentBonuses?: readonly { category: Talent['category']; levels: number }[] }[] },
  category: Talent['category'],
  constellation: number,
): number {
  return character.constellations.filter(item => item.rank <= constellation).flatMap(item => item.talentBonuses ?? [])
    .filter(item => item.category === category).reduce((total, item) => total + item.levels, 0);
}

interface TalentRank { level: number; upperLevel?: number }
interface TalentOwnerCharacter {
  namespace: string;
  id: string;
  identity: { element: typeof elements[number] };
  passives: readonly Pick<z.infer<typeof passiveSchema>, 'id' | 'unlockAscension' | 'talentBonuses'>[];
  constellations: readonly Pick<z.infer<typeof constellationSchema>, 'rank' | 'talentBonuses'>[];
  sources: readonly string[];
}
interface TalentOwner {
  character: TalentOwnerCharacter;
  ascension: number;
  constellation: number;
  talents: Record<Talent['category'], number>;
}
type PartyMember = { build?: TalentOwner; element?: typeof elements[number] };

/** Resolve each party grant once, using only the members in this loadout. */
export function createTalentRankReader(members: readonly PartyMember[]) {
  const party = members.map(member => member.build?.character.identity.element ?? member.element);
  const unknown = party.filter(element => element === undefined).length;
  const bonuses = { normal: { min: 0, max: 0 }, skill: { min: 0, max: 0 }, burst: { min: 0, max: 0 } };
  const sources = { normal: new Set<string>(), skill: new Set<string>(), burst: new Set<string>() };
  const granted = new Set<string>();
  for (const { build } of members) {
    if (!build) continue;
    const { character } = build;
    for (const passive of character.passives) for (const rule of passive.talentBonuses ?? []) {
      if (build.ascension < (passive.unlockAscension ?? 0)) continue;
      const key = JSON.stringify([character.namespace, character.id, passive.id, rule.category]);
      if (granted.has(key)) continue;
      granted.add(key);
      const allowed = rule.exactPartyElements;
      if (allowed && (party.some(element => element !== undefined && !allowed.includes(element))
        || allowed.filter(element => !party.includes(element)).length > unknown)) continue;
      const bonus = bonuses[rule.category];
      bonus.max += rule.levels;
      for (const source of character.sources) sources[rule.category].add(source);
      if (!allowed || unknown === 0) bonus.min += rule.levels;
    }
  }
  return (build: TalentOwner, category: Talent['category']): TalentRank & { sourceRefs: string[] } => {
    const base = build.talents[category] + talentLevelBonus(build.character, category, build.constellation);
    const { min, max } = bonuses[category];
    return { level: base + min, ...(min !== max ? { upperLevel: base + max } : {}), sourceRefs: [...sources[category]] };
  };
}

/** An unresolved party slot only masks values that actually differ between possible ranks. */
export function talentCurveValue<T>(values: readonly T[] | undefined, rank: TalentRank, equal: (a: T, b: T) => boolean = Object.is): T | undefined {
  const first = values?.[rank.level - 1];
  if (first === undefined) return undefined;
  for (let level = rank.level + 1; level <= (rank.upperLevel ?? rank.level); level++) {
    const other = values?.[level - 1];
    if (other === undefined || !equal(first, other)) return undefined;
  }
  return first;
}

export function talentParameterAt(talent: Pick<Talent, 'parameters'>, id: string | undefined, rank: TalentRank) {
  return talentCurveValue(talent.parameters.find(parameter => parameter.id === id)?.values, rank);
}

// --- Structured hits ---
const structuredHitSchema = z.object({
  id: idSchema, name: idSchema, element: z.enum(elements), category: attackTypeSchema,
  critical: z.literal('always').optional(),
  reactions: z.literal(false).optional(),
  selection: z.object({
    kind: z.enum(['variant', 'source-event']).optional(),
    repetitions: z.number().int().min(2).max(100).optional(),
    minConstellation: z.number().int().min(1).max(6).optional(),
  }).strict().optional(),
  elementBy: z.enum(['absorbedElement', 'partyPriorityElement', 'strikingHand']).optional(),
  infusion: z.object({ fact: idSchema, element: z.enum(elements), minConstellation: z.number().int().min(1).max(6).optional() }).strict().optional(),
  coordinated: z.object({
    dealer: z.literal('on-field'), readyFact: idSchema, cooldownMs: z.number().int().positive(),
    window: z.object({ duration: idSchema, charges: idSchema }).strict().optional(),
  }).strict().optional(),
  snapshot: z.object({
    sourceSkillId: idSchema, attributes: z.array(z.union([statSchema, z.literal('damageBonus')])).min(1).max(30),
    sourceKind: z.enum(['capture-only', 'action-or-capture']).optional(), source: contentSourceSchema.optional(),
  }).strict().optional(),
  base: boundFormulaSchema, sources: z.array(idSchema).max(1000).default([]),
  origin: z.enum(['talent', 'triggered']), damage: z.record(idSchema, boundFormulaSchema),
}).strict();

const equipmentHitSchema = structuredHitSchema.extend({ category: structuredHitSchema.shape.category.nullable() });

// --- Calculator display & attribute domain classification ---
export const calculatorDamageGroups = ['skill', 'burst', 'normal', 'charged', 'plunge', 'other', 'weapon', 'set', 'reaction', 'scene'] as const;
export type CalculatorDamageGroup = typeof calculatorDamageGroups[number];

const buffViewProfiles = ['damage-hit', 'timeline-combat', 'timeline-observation', 'all-combat'] as const;
export type BuffViewProfile = typeof buffViewProfiles[number];

const card = z.object({ code: idSchema.optional(), alias: idSchema.optional(), note: z.string().trim().min(1).optional() }).strict();
const calculatorDisplaySchema = z.object({
  hits: z.record(idSchema, card).optional(),
  buffs: z.record(idSchema, card.extend({ scope: z.literal('exploration').optional() })).optional(),
}).strict();

export const builtinAttributeDomains: Readonly<Record<string, AttributeDomain>> = {
  // Direct damage & core stat attributes
  'attribute.whiteHp': 'damage',
  'attribute.flatHp': 'damage',
  'attribute.hp': 'damage',
  'attribute.hpPercent': 'damage',
  'attribute.whiteAttack': 'damage',
  'attribute.flatAttack': 'damage',
  'attribute.attack': 'damage',
  'attribute.attackPercent': 'damage',
  'attribute.whiteDefense': 'damage',
  'attribute.flatDefense': 'damage',
  'attribute.defense': 'damage',
  'attribute.defensePercent': 'damage',
  'attribute.critRate': 'damage',
  'attribute.critDamage': 'damage',
  'attribute.elementalMastery': 'damage',
  'attribute.physicalBonus': 'damage',
  'attribute.anemoBonus': 'damage',
  'attribute.geoBonus': 'damage',
  'attribute.electroBonus': 'damage',
  'attribute.hydroBonus': 'damage',
  'attribute.pyroBonus': 'damage',
  'attribute.cryoBonus': 'damage',
  'attribute.dendroBonus': 'damage',
  'attribute.damageBonus': 'damage',
  'attribute.baseDamageBonus': 'damage',
  'attribute.level': 'damage',
  'attribute.defenseIgnore': 'damage',
  'target.level': 'damage',
  'target.defenseReduction': 'damage',
  'target.ordinaryDamageReduction': 'damage',
  'target.resistance.physical': 'damage',
  'target.resistance.anemo': 'damage',
  'target.resistance.geo': 'damage',
  'target.resistance.electro': 'damage',
  'target.resistance.hydro': 'damage',
  'target.resistance.pyro': 'damage',
  'target.resistance.cryo': 'damage',
  'target.resistance.dendro': 'damage',
  'attribute.baseMultiplier': 'damage',
  'attribute.elevationFactor': 'damage',
  'attribute.amplifyingReactionBonus': 'damage',
  'attribute.additiveReactionBonus': 'damage',
  'attribute.skillTalentLevelBonus': 'damage',

  // Conditional damage-converting attributes (only affect damage when consumed by a conversion rule)
  'attribute.energyRecharge': 'damage-conditional',
  'attribute.healingBonus': 'damage-conditional',

  // Energy, cooldown, and combat resource counters (decoupled from damage; resource observation only)
  'attribute.energyCapacity': 'resource',
  'attribute.directEnergyRestored': 'resource',
  'attribute.directEnergyChange': 'resource',
  'attribute.particleEnergyRecharge': 'resource',
  'attribute.skillCooldownReduction': 'resource',
  'attribute.elementalSkillCooldownReduction': 'resource',
  'attribute.elementalSkillCooldownReductionMs': 'resource',
  'attribute.elementalBurstCooldownReductionMs': 'resource',
  'attribute.currentCastSkillCooldownReduction': 'resource',
  'attribute.currentCastBurstCooldownReduction': 'resource',
  'attribute.currentCastSkillCooldownReductionMs': 'resource',
  'attribute.passionOverloadCooldownAfterPassivesMs': 'resource',
  'attribute.northernSpearArrayBaseCooldownOverrideMs': 'resource',
  'attribute.forwardGrappleCooldownReduction': 'resource',
  'attribute.spiritEnvoyFormCooldownReduction': 'resource',
  'attribute.confirmedSkillCooldownResetMs': 'resource',
  'attribute.confirmedSkillChargesRestored': 'resource',
  'attribute.paleHymnFromMoonsong': 'resource',
  'attribute.lohenWillLimit': 'resource',
  'attribute.lohenWillGainMultiplier': 'resource',
  'attribute.lohenWillBonusGain': 'resource',
  'attribute.neferSlitherDewBonus': 'resource',
  'attribute.kinichDesolationNightsoul': 'resource',

  // Combat tempo, movement, and stamina (future frame-rate / tempo extension)
  'attribute.normalAttackSpeed': 'combat-tempo',
  'attribute.chargedAttackSpeed': 'combat-tempo',
  'attribute.aimChargeTimeReductionRatio': 'combat-tempo',
  'attribute.aimChargeTimeReductionMs': 'combat-tempo',
  'attribute.aimChargeInstant': 'combat-tempo',
  'attribute.aimChargeTimeReductionPerEnergy': 'combat-tempo',
  'attribute.movementSpeed': 'combat-tempo',
  'attribute.staminaCostReduction': 'combat-tempo',
  'attribute.staminaCostReduction.charged': 'combat-tempo',
  'attribute.chargedAttackStaminaCost': 'combat-tempo',
  'attribute.staminaCostReduction.sprint': 'combat-tempo',
  'attribute.staminaRestored': 'combat-tempo',

  // Defense, shields, healing, resistance, poise, summon survivability (future defense extension)
  'attribute.incomingHealingBonus': 'combat-defense',
  'attribute.shieldStrength': 'combat-defense',
  'attribute.shieldAbsorption': 'combat-defense',
  'attribute.shieldAbsorptionCap': 'combat-defense',
  'attribute.effectiveShieldAbsorption': 'combat-defense',
  'attribute.shieldAbsorptionAdded': 'combat-defense',
  'attribute.summonInitialHp': 'combat-defense',
  'attribute.talentHealingChance': 'combat-defense',
  'attribute.bondOfLifeFromHealing': 'combat-defense',
  'attribute.equipmentBaseHealingTick': 'combat-defense',
  'attribute.equipmentBaseHealingTotal': 'combat-defense',
  'attribute.equipmentHealing': 'combat-defense',
  'attribute.incomingDamageReduction': 'combat-defense',
  'attribute.actorEndureDelta': 'combat-defense',
  'attribute.incomingPoiseDamageMultiplier': 'combat-defense',
  'attribute.resistance.physical': 'combat-defense',
  'attribute.resistance.anemo': 'combat-defense',
  'attribute.resistance.geo': 'combat-defense',
  'attribute.resistance.electro': 'combat-defense',
  'attribute.resistance.hydro': 'combat-defense',
  'attribute.resistance.pyro': 'combat-defense',
  'attribute.resistance.cryo': 'combat-defense',
  'attribute.resistance.dendro': 'combat-defense',
  'attribute.auraDurationReduction.pyro': 'combat-defense',
  'attribute.auraDurationReduction.hydro': 'combat-defense',
  'attribute.auraDurationReduction.cryo': 'combat-defense',
  'attribute.auraDurationReduction.electro': 'combat-defense',
  'target.attackReduction': 'combat-defense',

  // Attack / impact / reaction range geometry
  'attribute.attackRangeBonus': 'combat-geometry',
  'attribute.impactRangeBonus': 'combat-geometry',
  'attribute.flameReachBonus': 'combat-geometry',
  'attribute.reaction.electro-charged.rangeBonus': 'combat-geometry',

  // Exploration, travel, and terrain utilities
  'attribute.fallDamageReduction': 'exploration',
  'attribute.glideSpeed': 'exploration',
  'attribute.staminaCostReduction.climb': 'exploration',
  'attribute.staminaCostReduction.glide': 'exploration',
  'attribute.staminaCostReduction.swim': 'exploration',
  'attribute.xenochromaticFontemerAbilityCooldownReduction': 'exploration',
  'attribute.nightsoulTransmissionCooldownReduction': 'exploration',
  'attribute.saurianBaseHealing': 'exploration',
  'attribute.foodPhlogistonRestored': 'exploration',
  'attribute.sprintStartStaminaCostAdded': 'exploration',
  'attribute.sprintSustainStaminaCostAdded': 'exploration',
};

type AttributeLookup = readonly AttributeDefinition[] | ReadonlyMap<string, AttributeDefinition>;

function lookupAttributeDomain(target: string, attributes?: AttributeLookup): AttributeDomain | undefined {
  if (!attributes) return undefined;
  if (!Array.isArray(attributes)) {
    return (attributes as ReadonlyMap<string, AttributeDefinition>).get(target)?.domain;
  }
  for (const entry of attributes) {
    if (entry.identity.id === target) return entry.domain;
  }
  return undefined;
}

export function resolveAttributeDomain(target: string, attributes?: AttributeLookup): AttributeDomain {
  const declared = lookupAttributeDomain(target, attributes);
  if (declared) return declared;
  if (target === 'base-flat') return 'damage';
  if (Object.hasOwn(builtinAttributeDomains, target)) return builtinAttributeDomains[target];
  if (target.startsWith('target.resistance.')) return 'damage';
  if (target.startsWith('attribute.reaction.') && target !== 'attribute.reaction.electro-charged.rangeBonus') {
    return 'damage';
  }
  return 'combat-defense';
}

export function isDamageConditionalTarget(target: string, attributes?: AttributeLookup): boolean {
  return resolveAttributeDomain(target, attributes) === 'damage-conditional';
}

export function isBuffModifierVisibleInView(
  target: string,
  profile: BuffViewProfile,
  options?: {
    card?: { scope?: 'exploration' };
    attributes?: AttributeLookup;
    consumedConditionalTargets?: ReadonlySet<string>;
  },
): boolean {
  if (options?.card?.scope === 'exploration') return false;
  const domain = resolveAttributeDomain(target, options?.attributes);
  if (domain === 'exploration') return false;
  switch (profile) {
    case 'damage-hit':
    case 'timeline-combat':
      if (domain === 'damage') return true;
      if (domain === 'damage-conditional') {
        return options?.consumedConditionalTargets ? options.consumedConditionalTargets.has(target) : true;
      }
      return false;
    case 'timeline-observation':
      return domain === 'resource';
    case 'all-combat':
      return true;
  }
}

export function isCalculatorDamageModifier(target: string, card?: { scope?: 'exploration' }, attributes?: AttributeLookup): boolean {
  return isBuffModifierVisibleInView(target, 'damage-hit', { card, attributes });
}
const characterCalculatorDisplaySchema = calculatorDisplaySchema.extend({
  groups: z.array(z.object({ type: z.enum(calculatorDamageGroups), expanded: z.boolean() }).strict()).optional(),
  pinnedHits: z.array(idSchema).optional(),
});

function validateCalculatorDisplay(
  display: z.infer<typeof characterCalculatorDisplaySchema> | undefined,
  owners: readonly { hits?: readonly { id: string }[]; buffs?: readonly { id: string }[] }[],
  ctx: z.RefinementCtx,
) {
  if (!display) return;
  for (const field of ['hits', 'buffs'] as const) {
    const known = new Set(owners.flatMap(owner => (owner[field] ?? []).map(entry => entry.id)));
    for (const id of Object.keys(display[field] ?? {})) {
      if (!known.has(id)) ctx.addIssue({ code: 'custom', path: ['calculator', field, id], message: '卡片须引用本定义已有的条目。' });
    }
    if (field === 'hits') for (const [index, id] of (display.pinnedHits ?? []).entries()) {
      if (!known.has(id) || display.pinnedHits!.indexOf(id) !== index) ctx.addIssue({
        code: 'custom', path: ['calculator', 'pinnedHits', index], message: '置顶伤害须引用本定义内不同的命中。',
      });
    }
  }
  const groups = display.groups?.map(group => group.type) ?? [];
  if (new Set(groups).size !== groups.length) ctx.addIssue({ code: 'custom', path: ['calculator', 'groups'], message: '伤害类型不能重复。' });
}

// --- Character & equipment authored metadata ---
const scaling = z.object({
  stat: damageScalingStatSchema, parameter: idSchema.optional(), skill: idSchema.optional(), ratio: finiteSchema.optional(),
  count: idSchema.optional(), countUnit: z.enum(['count', 'scalar']).optional(), formula: idSchema.optional(),
}).strict()
  .refine(term => (term.parameter !== undefined) !== (term.ratio !== undefined) && (!term.countUnit || !!term.count), '缩放项须指定一个倍率来源及有效计数。');
const namedHitBaseSchema = z.object({ template: idSchema, inputs: z.record(idSchema, expression), output: idSchema.optional() }).strict();
const damageFamily = z.enum(['ordinary', 'stellar-swirl', 'stellar-conduct', ...directLunarFamilies]);
const metadataHit = z.object({
  id: idSchema, name: idSchema, element: structuredHitSchema.shape.element.optional(), category: structuredHitSchema.shape.category.optional(),
  elementBy: structuredHitSchema.shape.elementBy, coordinated: structuredHitSchema.shape.coordinated, infusion: structuredHitSchema.shape.infusion,
  critical: structuredHitSchema.shape.critical, reactions: structuredHitSchema.shape.reactions,
  selection: structuredHitSchema.shape.selection,
  snapshot: structuredHitSchema.shape.snapshot.unwrap().omit({ source: true }).optional(),
  base: z.union([z.array(scaling).min(1).max(128), namedHitBaseSchema]),
  family: z.union([damageFamily, z.literal('unresolved')]).optional(),
  origin: z.enum(['talent', 'triggered']).optional(), when: z.array(z.union([idSchema, expression])).min(1).max(32).optional(),
}).strict();
const grantedHits = z.array(metadataHit.extend({ skill: idSchema }).strict()).max(1000).optional();
const metadataModifier = z.object({
  target: idSchema, value: expression, nonConvertible: z.literal(true).optional(), extraAttack: z.literal(true).optional(),
  offPanel: z.literal(true).optional(), condition: expression.optional(), ownerElements: effectActivationSchema.shape.elements,
  appliesTo: effectDefinitionSchema.shape.appliesTo.optional(),
  recipientMoonsign: z.literal(true).optional(), recipientHexerei: z.literal(true).optional(),
  recipientElements: effectActivationSchema.shape.elements, recipientWeaponTypes: effectActivationSchema.shape.weaponTypes,
  recipient: z.enum(['owner', 'team', 'target']).optional(), constellation: z.number().int().min(1).max(6).optional(),
}).strict()
  .refine(entry => !entry.nonConvertible || ['attribute.elementalMastery', 'attribute.energyRecharge'].includes(entry.target), '该标记只适用于精通和充能效率。')
  .refine(entry => !entry.extraAttack || entry.target === 'attribute.attack', '额外攻击力贡献须指向攻击力。');
const damageChange = z.object({
  critical: z.boolean(), categories: effectDefinitionSchema.shape.appliesTo.shape.categories,
  chance: z.array(finiteSchema.min(0).max(1)).length(5), cooldownMs: z.array(z.number().int().nonnegative()).length(5),
  change: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('clear-particles'), count: z.number().int().positive().max(20) }).strict(),
    z.object({ kind: z.literal('reset-skill') }).strict(),
  ]),
}).strict();
const metadataBuff = z.object(effectDefinitionSchema.shape).pick({ trigger: true, lifetime: true, appliesTo: true, application: true, priority: true, windowFact: true }).partial().extend({
  activation: effectActivationSchema.optional(),
  trigger: z.union([effectDefinitionSchema.shape.trigger, z.literal('cast'), z.object({ cast: idSchema }).strict()]).optional(),
  duration: z.object({ parameter: idSchema }).strict().optional(),
  id: idSchema, excludeOwner: z.boolean().optional(), recipient: z.enum(['owner', 'team', 'target']).optional(),
  onActionKinds: z.array(actionKindSchema).min(1).max(11).optional(),
  modifiers: z.array(metadataModifier).max(32), condition: expression.optional(), onDamage: damageChange.optional(),
  stacking: effectDefinitionSchema.shape.stacking.partial().optional(),
}).strict().refine(buff => buff.onDamage ? !buff.modifiers.length && !buff.trigger && !buff.condition && !buff.activation
  && !buff.appliesTo && !buff.recipient && !buff.lifetime && !buff.stacking && !buff.application && !buff.duration
  : buff.modifiers.length > 0, '即时变化与属性授予各自声明适用条件。')
  .refine(buff => buff.modifiers.every(modifier => !(modifier.recipientElements || modifier.recipientWeaponTypes || modifier.recipientMoonsign || modifier.recipientHexerei)
    || (modifier.recipient ?? buff.recipient) === 'team'), '受益队员筛选须用于队伍增益。');
const buffsSchema = z.array(metadataBuff).max(1000).optional();
function validateMetadataFields(value: unknown, validation: z.RefinementCtx) {
  const path = metadataAcquisitionPath(value);
  if (path) validation.addIssue({ code: 'custom', path, message: '正式元数据不得包含采集摘要、上游路径、来源地址或提交号。' });
}
// --- Shared entity base fields ---
const curve = z.array(finiteSchema.nonnegative()).min(91).max(101);
const characterFieldsSchema = z.object({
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
const weaponFieldsSchema = z.object({
  maxRefinement: z.number().int().min(1).max(5).optional(),
  id: idSchema, name: idSchema, weaponType: idSchema, rarity: z.number().int().min(1).max(5), baseAttack: finiteSchema, baseStat: finiteSchema, stat: statSchema,
  attackCurve: curve, statCurve: curve, promotion: z.array(finiteSchema).min(5).max(8),
}).strict();
const artifactSetFieldsSchema = z.object({
  id: idSchema, name: idSchema,
  slots: z.array(artifactSlotSchema).min(1).max(5).refine(values => new Set(values).size === values.length, '套装部位重复。'),
  rarities: z.array(z.number().int().min(1).max(5)).min(1).max(5).refine(values => new Set(values).size === values.length, '套装星级重复。'),
}).strict();

export const characterMetadataSchema = characterFieldsSchema.pick({ kind: true, id: true, identity: true, attributes: true, derivedFrom: true }).extend({
  namespace: namespaceSchema.default('builtin'),
  calculator: characterCalculatorDisplaySchema.optional(),
  progression: z.object({ curveIds: z.object({ hp: idSchema, attack: idSchema, defense: idSchema }).strict(), promotion: characterFieldsSchema.shape.progression.shape.promotion }).strict(),
  talents: z.array(talentFieldsSchema.extend({ hits: z.array(metadataHit).max(1000), buffs: buffsSchema })).max(30),
  passives: z.array(passiveSchema.extend({ buffs: buffsSchema, hits: grantedHits })).max(30),
  constellations: z.array(constellationSchema.extend({ buffs: buffsSchema, hits: grantedHits })).max(6),
  curves: z.record(idSchema, z.array(finiteSchema.nonnegative()).min(91).max(101)).optional(),
  facts: z.record(idSchema, z.object({
    scope: z.enum(['owner', 'recipient', 'query', 'team', 'target', 'contributor', 'source-event']),
    type: calculationValueTypeSchema, label: idSchema.optional(),
  }).strict()).optional(),
  formulas: z.array(z.object({ id: idSchema, template: formulaDefinitionSchema.shape.template }).strict()).optional(),
  buffs: buffsSchema,
}).strict().superRefine((character, validation) => {
  validateMetadataFields(character, validation);
  validateCalculatorDisplay(character.calculator, [character, ...character.talents, ...character.passives, ...character.constellations], validation);
  const unique = (ids: string[], field: string) => {
    if (new Set(ids).size !== ids.length) validation.addIssue({ code: 'custom', path: [field], message: '身份重复。' });
  };
  unique(character.talents.map(skill => skill.id), 'talents');
  for (const [index, talent] of character.talents.entries()) {
    for (const field of ['parameters', 'inputs'] as const) {
      const entries = talent[field] ?? [];
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) validation.addIssue({ code: 'custom', path: ['talents', index, field], message: '同一天赋内的标识须唯一。' });
    }
    if (talent.noIndependentDamage && talent.hits.length) validation.addIssue({ code: 'custom', path: ['talents', index, 'hits'], message: '已声明无独立伤害的技能不能同时登记伤害命中。' });
  }
  for (const [index, talent] of character.talents.entries()) if (talent.cooldownParameter) {
    const parameter = talent.parameters.find(p => p.id === talent.cooldownParameter);
    if (talent.category === 'normal' || parameter?.unit !== 'seconds' || !parameter.values.every(v => v > 0)) {
      validation.addIssue({ code: 'custom', path: ['talents', index, 'cooldownParameter'], message: '施放冷却须引用正数秒数。' });
    }
  }
  for (const [i, talent] of character.talents.entries()) if (talent.skillCharges && (talent.category !== 'skill' || !talent.cooldownParameter)) {
    validation.addIssue({ code: 'custom', path: ['talents', i, 'skillCharges'], message: '多充能战技须声明战技冷却。' });
  }
  for (const [index, talent] of character.talents.entries()) if (talent.energyCapacity !== undefined) {
    const cost = talent.energyCapacity;
    const param = cost === 0 ? undefined : talent.parameters.find(p => p.id === cost.parameter);
    if (talent.category !== 'burst' || cost !== 0 && (param?.unit !== 'energy' || !param.values.every(v => v >= 0 && v === param.values[0]))) {
      validation.addIssue({ code: 'custom', path: ['talents', index, 'energyCapacity'], message: '爆发能量上限须引用固定的能量参数。' });
    }
  }
  for (const key of Object.keys(character.facts ?? {})) if (Object.hasOwn(commonCombatFacts, key)) {
    validation.addIssue({ code: 'custom', path: ['facts', key], message: '公共事实只需引用，无须重复声明。' });
  }
  const granted = [...character.passives, ...character.constellations].flatMap(owner => owner.hits ?? []);
  const allHits = [...character.talents.flatMap(talent => talent.hits), ...granted];
  unique(allHits.map(hit => hit.id), 'hits');
  for (const hit of granted) if (!character.talents.some(t => t.id === hit.skill)) {
    validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'skill'], message: '命中须关联同一角色的技能。' });
  }
  const grants = [character, ...character.talents, ...character.passives, ...character.constellations].flatMap(owner => owner.buffs ?? []);
  unique(grants.map(buff => buff.id), 'buffs');
  for (const buff of grants) {
    if (buff.modifiers.some(modifier => modifier.recipient) && buff.recipient !== 'team') {
      validation.addIssue({ code: 'custom', path: ['buffs', buff.id, 'modifiers'], message: '仅全队增益可以单独指定贡献只给持有者。' });
    }
  }
  for (const hit of allHits) {
    const rank = hit.selection?.minConstellation;
    if (rank && ('skill' in hit || !character.constellations.some(entry => entry.rank === rank))) {
      validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'selection', 'minConstellation'], message: '技能内命中的解锁条件须引用自身已有的命座。' });
    }
    if (hit.infusion && (hit.elementBy || hit.coordinated || hit.family && hit.family !== 'ordinary' || character.facts?.[hit.infusion.fact]?.scope !== 'owner'
      || character.facts[hit.infusion.fact].type.kind !== 'boolean')) {
      validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'infusion'], message: '属性转化须引用自身布尔状态和普通直伤。' });
    }
    if (hit.coordinated) {
      const rule = hit.coordinated;
      const gate = combatFactDeclaration(character.facts, rule.readyFact);
      const talent = character.talents.find(t => t.hits.some(h => h.id === hit.id) || 'skill' in hit && hit.skill === t.id);
      const duration = talent?.parameters.find(p => p.id === rule.window?.duration);
      const charges = talent?.parameters.find(p => p.id === rule.window?.charges);
      if (hit.elementBy || hit.family && hit.family !== 'ordinary' || gate?.scope !== 'query' || gate.type.kind !== 'boolean'
        || rule.window && (duration?.unit !== 'seconds' || !duration.values.every(v => v > 0) || charges?.unit !== 'count' || !charges.values.every(v => Number.isSafeInteger(v) && v > 0))) {
        validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'coordinated'], message: '协同攻击须有独立的就绪事实及有效的技能时长和次数。' });
      }
    }
    if (hit.elementBy && hit.family && hit.family !== 'ordinary') validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'elementBy'], message: '元素转化段须使用普通伤害乘区。' });
  }
});
export type CharacterMetadata = z.infer<typeof characterMetadataSchema>;

const equipmentMetadataHits = z.array(z.object({
  id: idSchema, name: idSchema, element: equipmentHitSchema.shape.element,
  category: equipmentHitSchema.shape.category, critical: equipmentHitSchema.shape.critical, reactions: equipmentHitSchema.shape.reactions,
  base: namedHitBaseSchema, family: z.enum(['ordinary', 'resistance-only']), when: z.array(z.union([idSchema, expression])).optional(),
}).strict()).optional();
const equipmentMetadataFields = {
  namespace: namespaceSchema.default('builtin'),
  calculator: calculatorDisplaySchema.optional(),
  facts: characterMetadataSchema.shape.facts, formulas: characterMetadataSchema.shape.formulas, buffs: buffsSchema,
};
export const weaponMetadataSchema = weaponFieldsSchema.extend({
  ...equipmentMetadataFields, kind: z.literal('weapon-definition'), hits: equipmentMetadataHits,
}).strict().superRefine(validateMetadataFields).superRefine((weapon, ctx) => {
  validateCalculatorDisplay(weapon.calculator, [weapon], ctx);
});
export const artifactSetMetadataSchema = artifactSetFieldsSchema.extend({
  ...equipmentMetadataFields,
  kind: z.literal('artifact-set-definition'),
  rarity: z.number().int().min(1).max(5),
  effects: z.array(z.object({ pieces: z.number().int().min(1).max(5), buffs: buffsSchema, hits: equipmentMetadataHits }).strict()).max(5),
}).strict().superRefine(validateMetadataFields).superRefine((set, ctx) => {
  validateCalculatorDisplay(set.calculator, [set, ...set.effects], ctx);
});

// --- Assembled structured character, weapon, and artifact set definitions ---
const refs = z.array(definitionRefSchema).max(1000);
const contentSources = z.array(idSchema).max(1000).default([]);
const profile = z.object({ bundle: calculationBundleSchema, ruleIds: refs }).strict();
const resonanceParticles = z.object({
  id: idSchema, element: z.enum(elements), count: z.number().int().positive(),
  cooldownMs: z.number().int().nonnegative(), reactions: z.array(idSchema).min(1), swirlElements: z.array(z.enum(elements)),
}).strict();
const structuredTalentSchema = talentFieldsSchema.extend({
  hits: z.array(structuredHitSchema).max(1000), sources: contentSources, ruleIds: refs,
}).strict();
const structuredPassiveSchema = passiveSchema.extend({ ruleIds: refs }).strict();
const structuredConstellationSchema = constellationSchema.extend({ ruleIds: refs }).strict();

function validateProfile(bundle: CalculationBundle, ruleIds: z.infer<typeof refs>, validation: z.RefinementCtx): void {
  const effects = new Set(bundle.effects.map(effect => definitionKey(effect.identity)));
  if (ruleIds.some(reference => !effects.has(definitionKey(reference)))) validation.addIssue({ code: 'custom', path: ['calculation', 'ruleIds'], message: '内容快照缺少规则的精确版本。' });
}
export const structuredCharacterDefinitionSchema = characterFieldsSchema.extend({
  metadata: characterMetadataSchema,
  namespace: namespaceSchema.default('builtin'),
  attributes: characterFieldsSchema.shape.attributes.extend({ outputs: z.record(statSchema, definitionRefSchema) }),
  talents: z.array(structuredTalentSchema).max(30),
  passives: z.array(structuredPassiveSchema).max(30),
  constellations: z.array(structuredConstellationSchema).max(6),
  sources: contentSources,
  calculation: profile.extend({
    gleam: z.object({ name: idSchema, ruleIds: refs }).strict().optional(),
    resonances: z.array(z.object({ element: z.union([z.enum(elements), z.literal('distinct')]), name: idSchema, ruleIds: refs, particles: resonanceParticles.optional() }).strict()).max(8).optional(),
  }).strict(),
}).strict().superRefine((character, validation) => {
  const bundle = character.calculation.bundle;
  const allRules = [
    ...character.calculation.ruleIds,
    ...character.talents.flatMap(talent => talent.ruleIds),
    ...character.passives.flatMap(passive => passive.ruleIds),
    ...character.constellations.flatMap(constellation => constellation.ruleIds),
  ];
  validateProfile(bundle, allRules, validation);
  if ((character.origin === 'builtin') !== (character.namespace === 'builtin')) validation.addIssue({ code: 'custom', path: ['namespace'], message: '内容来源与命名空间不匹配。' });
  if (new Set(allRules.map(definitionKey)).size !== allRules.length) validation.addIssue({ code: 'custom', path: ['calculation', 'ruleIds'], message: '角色规则重复归属。' });
  for (const passive of character.passives) for (const reference of passive.ruleIds) {
    const effect = bundle.effects.find(effect => definitionKey(effect.identity) === definitionKey(reference));
    if (effect && (effect.activation.ascension ?? 0) < (passive.unlockAscension ?? 0)) validation.addIssue({ code: 'custom', path: ['passives'], message: '被动规则与解锁阶段不匹配。' });
  }
  for (const constellation of character.constellations) for (const reference of constellation.ruleIds) {
    const effect = bundle.effects.find(effect => definitionKey(effect.identity) === definitionKey(reference));
    if (effect && (effect.activation.constellation === undefined || effect.activation.constellation < constellation.rank)) validation.addIssue({ code: 'custom', path: ['constellations'], message: '命座规则与解锁等级不匹配。' });
  }
  const talentIds = new Set(character.talents.map(talent => talent.id));
  if (talentIds.size !== character.talents.length || new Set(character.constellations.map(item => item.rank)).size !== character.constellations.length) {
    validation.addIssue({ code: 'custom', path: ['talents'], message: '技能或命座身份重复。' });
  }
  for (const [index, talent] of character.talents.entries()) {
    const inputs = new Map(talent.inputs?.map(input => [input.id, input]));
    if (inputs.size !== (talent.inputs?.length ?? 0)) validation.addIssue({ code: 'custom', path: ['talents', index, 'inputs'], message: '技能输入身份重复。' });
    if (talent.noIndependentDamage && talent.hits.some(hit => hit.origin === 'talent')) validation.addIssue({ code: 'custom', path: ['talents', index], message: '无独立伤害技能不得声明自身的伤害命中。' });
    if (new Set(talent.parameters.map(parameter => parameter.id)).size !== talent.parameters.length || new Set(talent.hits.map(hit => hit.id)).size !== talent.hits.length) {
      validation.addIssue({ code: 'custom', path: ['talents', index], message: '技能参数或命中身份重复。' });
    }
    function visit(binding: CalculationBinding): void {
      if (binding.kind === 'talent-parameter' && binding.actor.role === 'owner') {
        const owner = character.talents.find(candidate => candidate.id === binding.skillId);
        if (!owner?.parameters.some(parameter => parameter.id === binding.parameterId)) validation.addIssue({ code: 'custom', path: ['talents', index], message: '命中绑定引用了不存在的角色技能参数。' });
      }
      if (binding.kind === 'formula') Object.values(binding.inputs).forEach(visit);
    }
    for (const hit of talent.hits) {
      const capture = hit.snapshot;
      if (capture && (!talentIds.has(capture.sourceSkillId) || new Set(capture.attributes).size !== capture.attributes.length
        || !hit.base.captures.some(slot => slot.sourceSkillId === capture.sourceSkillId && capture.attributes.every(stat => slot.attributes.some(reference => reference.id === `attribute.${stat}`))))) {
        validation.addIssue({ code: 'custom', path: ['talents', index, 'hits'], message: '命中捕获来源或展示属性与绑定不一致。' });
      }
      function validateBaseInput(binding: CalculationBinding): void {
        if (binding.kind === 'fact' && binding.scope === 'query' && (binding.type.kind !== 'quantity' || inputs.get(binding.key)?.type.unit !== binding.type.unit)) {
          validation.addIssue({ code: 'custom', path: ['talents', index, 'hits'], message: '伤害基数引用了未声明或单位不一致的技能输入。' });
        }
        if (binding.kind === 'formula') Object.values(binding.inputs).forEach(validateBaseInput);
      }
      Object.values(hit.base.bindings).forEach(validateBaseInput);
      for (const invocation of [hit.base, ...Object.values(hit.damage)]) {
        Object.values(invocation.bindings).forEach(visit);
        if (invocation.predicate) visit(invocation.predicate);
        if (invocation.captures.some(slot => !talentIds.has(slot.sourceSkillId))) validation.addIssue({ code: 'custom', path: ['talents', index], message: '捕获槽引用了不存在的来源技能。' });
      }
    }
  }
});

export const structuredWeaponDefinitionSchema = weaponFieldsSchema.extend({
  metadata: weaponMetadataSchema, kind: z.literal('weapon-definition'), hits: z.array(equipmentHitSchema).optional(), namespace: namespaceSchema.default('builtin'), sources: contentSources, calculation: profile,
}).strict().superRefine((weapon, validation) => {
  validateProfile(weapon.calculation.bundle, weapon.calculation.ruleIds, validation);
});
export const structuredArtifactSetDefinitionSchema = artifactSetFieldsSchema.extend({
  metadata: artifactSetMetadataSchema, kind: z.literal('artifact-set-definition'), namespace: namespaceSchema.default('builtin'), sources: contentSources, rarity: z.number().int().min(1).max(5),
  effects: z.array(z.object({ pieces: z.number().int().min(1).max(5), hits: z.array(equipmentHitSchema).optional(), ruleIds: refs }).strict()).max(5), calculation: profile,
}).strict().superRefine((set, validation) => {
  validateProfile(set.calculation.bundle, [...set.calculation.ruleIds, ...set.effects.flatMap(effect => effect.ruleIds)], validation);
  if (new Set(set.effects.map(effect => effect.pieces)).size !== set.effects.length) validation.addIssue({ code: 'custom', path: ['effects'], message: '套装件数重复。' });
});
export type StructuredCharacterDefinition = z.infer<typeof structuredCharacterDefinitionSchema>;
export type StructuredWeaponDefinition = z.infer<typeof structuredWeaponDefinitionSchema>;
export type StructuredArtifactSetDefinition = z.infer<typeof structuredArtifactSetDefinitionSchema>;

export const characterDefinitionSchema = structuredCharacterDefinitionSchema;
export type CharacterDefinition = StructuredCharacterDefinition;
export type WeaponDefinition = StructuredWeaponDefinition;
export type ArtifactSetDefinition = StructuredArtifactSetDefinition;

export function weaponRefinementLimit(weapon: { rarity: number; maxRefinement?: number }) {
  return weapon.maxRefinement ?? (weapon.rarity < 3 ? 1 : 5);
}

const validatedCharacters = new WeakSet<object>();
const validatedWeapons = new WeakSet<object>();
const validatedArtifactSets = new WeakSet<object>();

function deepFreezeValue<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeValue(child);
  return value;
}

export function isFrozenValidatedCharacter(value: unknown): value is StructuredCharacterDefinition {
  return Boolean(value && typeof value === 'object' && Object.isFrozen(value) && validatedCharacters.has(value));
}

export function isFrozenValidatedWeapon(value: unknown): value is StructuredWeaponDefinition {
  return Boolean(value && typeof value === 'object' && Object.isFrozen(value) && validatedWeapons.has(value));
}

export function isFrozenValidatedArtifactSet(value: unknown): value is StructuredArtifactSetDefinition {
  return Boolean(value && typeof value === 'object' && Object.isFrozen(value) && validatedArtifactSets.has(value));
}

export function freezeValidatedCharacter(value: unknown): StructuredCharacterDefinition {
  if (isFrozenValidatedCharacter(value)) return value;
  const parsed = deepFreezeValue(structuredCharacterDefinitionSchema.parse(value));
  validatedCharacters.add(parsed);
  return parsed;
}

export function freezeValidatedWeapon(value: unknown): StructuredWeaponDefinition {
  if (isFrozenValidatedWeapon(value)) return value;
  const parsed = deepFreezeValue(structuredWeaponDefinitionSchema.parse(value));
  validatedWeapons.add(parsed);
  return parsed;
}

export function freezeValidatedArtifactSet(value: unknown): StructuredArtifactSetDefinition {
  if (isFrozenValidatedArtifactSet(value)) return value;
  const parsed = deepFreezeValue(structuredArtifactSetDefinitionSchema.parse(value));
  validatedArtifactSets.add(parsed);
  return parsed;
}

// --- Hit references and build hit lookup ---
interface HitBuildLike {
  character: StructuredCharacterDefinition;
  weapon: StructuredWeaponDefinition | null;
  sets: readonly StructuredArtifactSetDefinition[];
  artifacts: readonly { setId: string }[];
  theoreticalSetSlots?: readonly { setId: string }[];
}

export const hitRefSchema = z.object({
  definition: definitionRefSchema.extend({ group: z.enum(['characters', 'weapons', 'sets']) }).strict(),
  hitId: idSchema,
}).strict();
export type HitRef = z.infer<typeof hitRefSchema>;

export function characterHitRef(character: DefinitionRef, hitId: string): HitRef {
  const { namespace, id } = character;
  return { definition: { group: 'characters', namespace, id }, hitId };
}

export function hitBelongsToCharacter(ref: HitRef, character: DefinitionRef): boolean {
  return ref.definition.group === 'characters' && definitionKey(character) === definitionKey(ref.definition);
}

export function findCharacterHit(character?: StructuredCharacterDefinition, ref?: HitRef) {
  if (!character || !ref || !hitBelongsToCharacter(ref, character)) return;
  for (const talent of character.talents) {
    const hit = talent.hits.find(hit => hit.id === ref.hitId);
    if (hit) return { talent, hit };
  }
}

export function hitEventFactIssues(
  entity: Pick<StructuredCharacterDefinition, 'metadata'> | StructuredWeaponDefinition | StructuredArtifactSetDefinition,
  talent: StructuredCharacterDefinition['talents'][number] | undefined,
  facts: Record<string, CalculationFact>,
  constellation: number,
  builds: Iterable<HitBuildLike> = [],
): string[] {
  const counts: Record<string, number | null> = {};
  const issues: string[] = [];
  const party = [...builds];
  for (const [key, fact] of Object.entries(facts)) {
    const input = talent?.inputs?.find(input => input.id === key);
    if (['targetsDamaged', 'criticalTargets'].includes(key) && fact.value?.kind === 'quantity'
      && (!Number.isSafeInteger(fact.value.value) || fact.value.value < 0 || fact.value.value > 1000)) {
      issues.push('伤害目标数须为 0 到 1000 的整数。');
    }
    if (key === 'triggerRoll' && fact.value?.kind === 'quantity' && (fact.value.value < 0 || fact.value.value >= 1)) issues.push('触发抽样值须在 [0,1) 内。');
    if (key === 'criticalTargets' && fact.value?.kind === 'quantity' && facts.targetsDamaged?.value?.kind === 'quantity'
      && fact.value.value > facts.targetsDamaged.value.value) {
      issues.push('暴击目标数不能超过实际受到伤害的目标数。');
    }
    let declaration = combatFactDeclaration(entity.metadata.facts, key);
    if (!input && (key === 'frostglow' || 'talents' in entity.metadata && entity.metadata.talents.some(skill => skill.inputs?.some(candidate => candidate.id === key)))) {
      issues.push('所选命中不使用此技能计数：' + key);
      continue;
    }
    if (key === 'stellarAttachments' && fact.value?.kind === 'quantity' && (!Number.isInteger(fact.value.value) || fact.value.value < 0 || fact.value.value > 12)) {
      issues.push('极星辉域附着次数须为 0 到 12 的整数。');
    }
    if (!declaration && !input) for (const build of party) {
      for (const source of [build.character, build.weapon, ...build.sets]) {
        const field = source?.metadata.facts?.[key];
        if (field?.scope === 'query') declaration = field;
      }
    }
    if (input) counts[key] = fact.value === null ? null : fact.value.kind === 'quantity' && valueMatchesType(fact.value, input.type) ? fact.value.value : NaN;
    else if (declaration?.scope !== 'query' || fact.value && !valueMatchesType(fact.value, declaration.type)) issues.push('未声明或类型错误的本击事实：' + key);
  }
  return [...issues, ...talentInputIssues(talent ?? {}, counts, constellation)];
}

export function buildSetCounts(build: Pick<HitBuildLike, 'artifacts' | 'theoreticalSetSlots'>): Record<string, number> {
  const counts: Record<string, number> = Object.create(null);
  for (const item of [...build.artifacts, ...build.theoreticalSetSlots ?? []]) counts[item.setId] = (counts[item.setId] ?? 0) + 1;
  return counts;
}

export function equipmentHits(build: HitBuildLike) {
  const counts = buildSetCounts(build);
  return [build.weapon, ...build.sets].flatMap(entity => {
    if (!entity) return [];
    const group = entity.kind === 'weapon-definition' ? 'weapons' as const : 'sets' as const;
    const hits = entity.kind === 'weapon-definition' ? entity.hits ?? [] : entity.effects.flatMap(piece => (counts[entity.id] ?? 0) >= piece.pieces ? piece.hits ?? [] : []);
    const { id, namespace } = entity;
    return hits.map(hit => ({ entity, hit, ref: { definition: { group, namespace, id }, hitId: hit.id } }));
  });
}

export function findBuildHit(build?: HitBuildLike, ref?: HitRef) {
  if (!build || !ref) return;
  const character = findCharacterHit(build.character, ref);
  if (character) return { ...character, entity: build.character };
  const equipment = equipmentHits(build).find(item => item.ref.definition.group === ref.definition.group && definitionKey(item.entity) === definitionKey(ref.definition) && item.hit.id === ref.hitId);
  if (equipment) return { hit: equipment.hit, entity: equipment.entity, talent: undefined };
}
