import { artifactSetMetadataSchema, weaponMetadataSchema } from './equipment-metadata';
import { APP_VERSION } from '../common/version';
import { z } from 'zod';
import { idSchema } from '../common/values';
import { characterFieldsSchema, weaponFieldsSchema, artifactSetFieldsSchema } from './entity-fields';
import { talentFieldsSchema, passiveSchema, constellationSchema } from './talent';
import { elements, statSchema } from './stats';
import { boundFormulaSchema, type CalculationBinding } from '../calculation/binding';
import { calculationBundleSchema, type CalculationBundle } from '../calculation/bundle';
import { definitionKey, definitionRefSchema } from '../calculation/values';
import { characterMetadataSchema } from './character-metadata';
import { structuredHitSchema, equipmentHitSchema } from './calculation';
export { structuredHitSchema } from './calculation';

const refs = z.array(definitionRefSchema).max(1000);
const sources = z.array(idSchema).min(1).max(1000);
const profile = z.object({ bundle: calculationBundleSchema, ruleIds: refs }).strict();
const resonanceParticles = z.object({ id: idSchema, element: z.enum(elements), count: z.number().int().positive(),
  cooldownMs: z.number().int().nonnegative(), reactions: z.array(idSchema).min(1), swirlElements: z.array(z.enum(elements)) }).strict();
export const structuredTalentSchema = talentFieldsSchema.extend({
  hits: z.array(structuredHitSchema).max(1000), sources, ruleIds: refs,
}).strict();
const structuredPassiveSchema = passiveSchema.extend({ ruleIds: refs }).strict();
const structuredConstellationSchema = constellationSchema.extend({ ruleIds: refs }).strict();

function validateProfile(bundle: CalculationBundle, ruleIds: z.infer<typeof refs>, validation: z.RefinementCtx): void {
  const effects = new Set(bundle.effects.map(effect => definitionKey(effect.identity)));
  if (ruleIds.some(reference => !effects.has(definitionKey(reference)))) validation.addIssue({ code: 'custom', path: ['calculation', 'ruleIds'], message: '内容快照缺少规则的精确版本。' });
}
export const structuredCharacterDefinitionSchema = characterFieldsSchema.extend({
  metadata: characterMetadataSchema, schemaVersion: z.literal(APP_VERSION), namespace: definitionRefSchema.shape.namespace, attributes: characterFieldsSchema.shape.attributes.extend({ outputs: z.record(statSchema, definitionRefSchema) }),
  talents: z.array(structuredTalentSchema).max(30), passives: z.array(structuredPassiveSchema).max(30),
  constellations: z.array(structuredConstellationSchema).max(6), sources, calculation: profile.extend({ gleam:z.object({name:idSchema,ruleIds:refs}).strict().optional(), resonances: z.array(z.object({ element: z.union([z.enum(elements), z.literal('distinct')]), name: idSchema, ruleIds: refs, particles: resonanceParticles.optional() }).strict()).max(8).optional() }).strict(),
}).strict().superRefine((character, validation) => {
  const bundle = character.calculation.bundle;
  const allRules = [...character.calculation.ruleIds, ...character.talents.flatMap(talent => talent.ruleIds), ...character.passives.flatMap(passive => passive.ruleIds), ...character.constellations.flatMap(constellation => constellation.ruleIds)];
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
  if (talentIds.size !== character.talents.length || new Set(character.constellations.map(item => item.rank)).size !== character.constellations.length) validation.addIssue({ code: 'custom', path: ['talents'], message: '技能或命座身份重复。' });
  for (const [index, talent] of character.talents.entries()) {
    const inputs = new Map(talent.inputs?.map(input => [input.id, input]));
    if (inputs.size !== (talent.inputs?.length ?? 0)) validation.addIssue({ code: 'custom', path: ['talents', index, 'inputs'], message: '技能输入身份重复。' });
    if (talent.noIndependentDamage && talent.hits.some(hit => hit.origin === 'talent')) validation.addIssue({ code: 'custom', path: ['talents', index], message: '无独立伤害技能不得声明自身的伤害命中。' });
    if (new Set(talent.parameters.map(parameter => parameter.id)).size !== talent.parameters.length || new Set(talent.hits.map(hit => hit.id)).size !== talent.hits.length) validation.addIssue({ code: 'custom', path: ['talents', index], message: '技能参数或命中身份重复。' });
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
        if (binding.kind === 'fact' && binding.scope === 'query' && (binding.type.kind !== 'quantity' || inputs.get(binding.key)?.usage === 'healing' || inputs.get(binding.key)?.type.unit !== binding.type.unit)) {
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
  metadata: weaponMetadataSchema, schemaVersion: z.literal(APP_VERSION), kind: z.literal('weapon-definition'), hits: z.array(equipmentHitSchema).optional(), namespace: definitionRefSchema.shape.namespace, sources, calculation: profile,
}).strict().superRefine((weapon, validation) => {
  validateProfile(weapon.calculation.bundle, weapon.calculation.ruleIds, validation);
});
export const structuredArtifactSetDefinitionSchema = artifactSetFieldsSchema.extend({
  metadata: artifactSetMetadataSchema, schemaVersion: z.literal(APP_VERSION), kind: z.literal('artifact-set-definition'), namespace: definitionRefSchema.shape.namespace, sources, rarity: z.number().int().min(1).max(5),
  effects: z.array(z.object({ pieces: z.number().int().min(1).max(5), hits: z.array(equipmentHitSchema).optional(), ruleIds: refs }).strict()).max(5), calculation: profile,
}).strict().superRefine((set, validation) => {
  validateProfile(set.calculation.bundle, [...set.calculation.ruleIds, ...set.effects.flatMap(effect => effect.ruleIds)], validation);
  if (new Set(set.effects.map(effect => effect.pieces)).size !== set.effects.length) validation.addIssue({ code: 'custom', path: ['effects'], message: '套装件数重复。' });
});
export type StructuredCharacterDefinition = z.infer<typeof structuredCharacterDefinitionSchema>;
export type StructuredWeaponDefinition = z.infer<typeof structuredWeaponDefinitionSchema>;
export type StructuredArtifactSetDefinition = z.infer<typeof structuredArtifactSetDefinitionSchema>;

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
