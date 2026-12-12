import { z } from 'zod';
import { idSchema } from '../common/values';
import type { AttributeDefinition, AttributeDomain } from '../calculation/effect';

export const calculatorDamageGroups = ['skill', 'burst', 'normal', 'charged', 'plunge', 'other', 'weapon', 'set', 'reaction', 'scene'] as const;
export type CalculatorDamageGroup = typeof calculatorDamageGroups[number];

export const buffViewProfiles = ['damage-hit', 'timeline-combat', 'timeline-observation', 'all-combat'] as const;
export type BuffViewProfile = typeof buffViewProfiles[number];

const card = z.object({ code: idSchema.optional(), alias: idSchema.optional(), note: z.string().trim().min(1).optional() }).strict();
export const calculatorDisplaySchema = z.object({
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

export function isCalculatorCombatModifier(target: string, card?: { scope?: 'exploration' }, attributes?: AttributeLookup): boolean {
  return isBuffModifierVisibleInView(target, 'all-combat', { card, attributes });
}

export function isCalculatorDamageModifier(target: string, card?: { scope?: 'exploration' }, attributes?: AttributeLookup): boolean {
  return isBuffModifierVisibleInView(target, 'damage-hit', { card, attributes });
}
export const characterCalculatorDisplaySchema = calculatorDisplaySchema.extend({
  groups: z.array(z.object({ type: z.enum(calculatorDamageGroups), expanded: z.boolean() }).strict()).optional(),
  pinnedHits: z.array(idSchema).optional(),
});

export function validateCalculatorDisplay(display: z.infer<typeof characterCalculatorDisplaySchema> | undefined,
  owners: readonly { hits?: readonly { id: string }[]; buffs?: readonly { id: string }[] }[], ctx: z.RefinementCtx) {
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
