import { commonCombatFacts, combatFactDeclaration } from '../calculation/buffs';
import { APP_VERSION } from '../common/version';
import { z } from 'zod';
import { finiteSchema, idSchema } from '../common/values';
import { characterFieldsSchema } from './entity-fields';
import { structuredHitSchema } from './calculation';
import { constellationSchema, damageScalingStatSchema, passiveSchema, talentFieldsSchema } from './talent';
import { effectDefinitionSchema } from '../calculation/effect';
import { actionKindSchema } from './actions';
import { formulaDefinitionSchema } from '../calculation/template';
import { calculationValueTypeSchema, definitionRefSchema } from '../calculation/values';
import { combatExpressionSchema as expression } from './combat-expression';
import { metadataAcquisitionPath } from './metadata-fields';
import { directLunarFamilies } from './reactions';
import { characterCalculatorDisplaySchema, validateCalculatorDisplay } from './calculator-display';

const scaling = z.object({ stat: damageScalingStatSchema, parameter: idSchema.optional(), skill: idSchema.optional(), ratio: finiteSchema.optional(),
  count: idSchema.optional(), countUnit: z.enum(['count','scalar']).optional(), formula: idSchema.optional() }).strict()
  .refine(term => (term.parameter !== undefined) !== (term.ratio !== undefined) && (!term.countUnit || !!term.count), '缩放项须指定一个倍率来源及有效计数。');
export const namedHitBaseSchema = z.object({ template: idSchema, inputs: z.record(idSchema, expression), output: idSchema.optional() }).strict();
const damageFamily = z.enum(['ordinary', 'stellar-swirl', 'stellar-conduct', ...directLunarFamilies]);
const hit = z.object({
  id: idSchema, name: idSchema, element: structuredHitSchema.shape.element.optional(), category: structuredHitSchema.shape.category.optional(),
  elementBy: structuredHitSchema.shape.elementBy, coordinated: structuredHitSchema.shape.coordinated, infusion: structuredHitSchema.shape.infusion, critical: structuredHitSchema.shape.critical, reactions: structuredHitSchema.shape.reactions,
  selection: structuredHitSchema.shape.selection,
  snapshot: structuredHitSchema.shape.snapshot.unwrap().omit({ source: true }).optional(),
  base: z.union([z.array(scaling).min(1).max(128), namedHitBaseSchema]),
  family: z.union([damageFamily, z.literal('unresolved')]).optional(),
  origin: z.enum(['talent', 'triggered']).optional(), when: z.array(z.union([idSchema, expression])).min(1).max(32).optional(),
}).strict();
const grantedHits = z.array(hit.extend({ skill: idSchema }).strict()).max(1000).optional();
const modifier = z.object({ target: idSchema, value: expression, nonConvertible: z.literal(true).optional(), extraAttack: z.literal(true).optional(), condition: expression.optional(), ownerElements:effectDefinitionSchema.shape.activation.shape.elements, appliesTo: effectDefinitionSchema.shape.appliesTo.optional(),
  recipientMoonsign: z.literal(true).optional(), recipientHexerei: z.literal(true).optional(), recipientElements: effectDefinitionSchema.shape.activation.shape.elements, recipientWeaponTypes: effectDefinitionSchema.shape.activation.shape.weaponTypes,
  recipient: z.enum(['owner', 'team', 'target']).optional(), constellation: z.number().int().min(1).max(6).optional() }).strict()
  .refine(entry => !entry.nonConvertible || ['attribute.elementalMastery', 'attribute.energyRecharge'].includes(entry.target), '该标记只适用于精通和充能效率。')
  .refine(entry => !entry.extraAttack || entry.target === 'attribute.attack', '额外攻击力贡献须指向攻击力。');
const damageChange = z.object({
  critical: z.boolean(), categories: effectDefinitionSchema.shape.appliesTo.shape.categories,
  chance: z.array(finiteSchema.min(0).max(1)).length(5), cooldownMs: z.array(z.number().int().nonnegative()).length(5),
  change: z.discriminatedUnion('kind', [z.object({ kind: z.literal('clear-particles'), count: z.number().int().positive().max(20) }).strict(),
    z.object({ kind: z.literal('reset-skill') }).strict()]),
}).strict();
const buff = z.object(effectDefinitionSchema.shape).pick({ trigger: true, lifetime: true, appliesTo: true, application: true, priority: true, activation: true, windowFact: true }).partial().extend({
  trigger: z.union([effectDefinitionSchema.shape.trigger, z.literal('cast'), z.object({ cast: idSchema }).strict()]).optional(), duration: z.object({ parameter: idSchema }).strict().optional(),
  id: idSchema, excludeOwner: z.boolean().optional(), recipient: z.enum(['owner','team','target']).optional(),
  onActionKinds: z.array(actionKindSchema).min(1).max(11).optional(),
  modifiers: z.array(modifier).max(32), condition: expression.optional(), onDamage: damageChange.optional(),
  stacking: effectDefinitionSchema.shape.stacking.partial().optional(),
}).strict().refine(buff => buff.onDamage ? !buff.modifiers.length && !buff.trigger && !buff.condition && !buff.activation
  && !buff.appliesTo && !buff.recipient && !buff.lifetime && !buff.stacking && !buff.application && !buff.duration
  : buff.modifiers.length > 0, '即时变化与属性授予各自声明适用条件。')
  .refine(buff => buff.modifiers.every(modifier => !(modifier.recipientElements || modifier.recipientWeaponTypes || modifier.recipientMoonsign || modifier.recipientHexerei)
    || (modifier.recipient ?? buff.recipient) === 'team'), '受益队员筛选须用于队伍增益。');
export { expression as buffExpressionSchema };
export const buffsSchema = z.array(buff).max(1000).optional();
const buffs = buffsSchema;
export function validateMetadataFields(value:unknown, validation:z.RefinementCtx) {
  const path=metadataAcquisitionPath(value);
  if (path) validation.addIssue({code:'custom',path,message:'正式元数据不得包含采集摘要、上游路径、来源地址或提交号。'});
}
export const characterMetadataSchema = characterFieldsSchema.pick({ kind: true, id: true, identity: true, attributes: true, derivedFrom: true }).extend({
  schemaVersion: z.literal(APP_VERSION), namespace: definitionRefSchema.shape.namespace,
  calculator: characterCalculatorDisplaySchema.optional(),
  progression: z.object({ curveIds: z.object({ hp: idSchema, attack: idSchema, defense: idSchema }).strict(), promotion: characterFieldsSchema.shape.progression.shape.promotion }).strict(),
  talents: z.array(talentFieldsSchema.extend({ hits: z.array(hit).max(1000), buffs })).max(30),
  passives: z.array(passiveSchema.extend({ buffs, hits: grantedHits })).max(30),
  constellations: z.array(constellationSchema.extend({ buffs, hits: grantedHits })).max(6),
  curves: z.record(idSchema, z.array(finiteSchema.nonnegative()).min(91).max(101)).optional(),
  facts: z.record(idSchema, z.object({ scope: z.enum(['owner','recipient','query','team','target','contributor','source-event']),
    type: calculationValueTypeSchema, label: idSchema.optional() }).strict()).optional(),
  formulas: z.array(z.object({ id: idSchema, template: formulaDefinitionSchema.shape.template }).strict()).optional(), buffs,
}).strict().superRefine((character, validation) => {
  validateMetadataFields(character,validation);
  validateCalculatorDisplay(character.calculator, [character, ...character.talents, ...character.passives, ...character.constellations], validation);
  const unique = (ids: string[], field: string) => {
    if (new Set(ids).size !== ids.length) validation.addIssue({ code: 'custom', path: [field], message: '身份重复。' });
  };
  unique(character.talents.map(skill => skill.id), 'talents');
  for (const [index, talent] of character.talents.entries()) {
    for (const field of ['parameters', 'inputs'] as const) {
      const entries = talent[field] ?? [];
      if (new Set(entries.map(entry => entry.id)).size !== entries.length) validation.addIssue({code:'custom',path:['talents',index,field],message:'同一天赋内的标识须唯一。'});
    }
    if (talent.noIndependentDamage && talent.hits.length) validation.addIssue({code:'custom',path:['talents',index,'hits'],message:'已声明无独立伤害的技能不能同时登记伤害命中。'});
  }
  for (const [index, talent] of character.talents.entries()) if (talent.cooldownParameter) {
    const parameter = talent.parameters.find(p => p.id === talent.cooldownParameter);
    if (talent.category === 'normal' || parameter?.unit !== 'seconds' || !parameter.values.every(v => v > 0)) {
      validation.addIssue({ code: 'custom', path: ['talents', index, 'cooldownParameter'], message: '施放冷却须引用正数秒数。' });
    }
  }
  for (const [i,talent] of character.talents.entries()) if (talent.skillCharges && (talent.category !== 'skill' || !talent.cooldownParameter)) {
    validation.addIssue({ code:'custom', path:['talents',i,'skillCharges'], message:'多充能战技须声明战技冷却。' });
  }
  for (const [index, talent] of character.talents.entries()) if (talent.energyCapacity !== undefined) {
    const cost = talent.energyCapacity, param = cost === 0 ? undefined : talent.parameters.find(p => p.id === cost.parameter);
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
      || character.facts[hit.infusion.fact].type.kind !== 'boolean')) validation.addIssue({ code:'custom',path:['hits',hit.id,'infusion'],message:'属性转化须引用自身布尔状态和普通直伤。' });
    if (hit.coordinated) {
      const rule = hit.coordinated, gate = combatFactDeclaration(character.facts, rule.readyFact);
      const talent = character.talents.find(t => t.hits.some(h => h.id === hit.id) || 'skill' in hit && hit.skill === t.id);
      const duration = talent?.parameters.find(p => p.id === rule.window?.duration), charges = talent?.parameters.find(p => p.id === rule.window?.charges);
      if (hit.elementBy || hit.family && hit.family !== 'ordinary' || gate?.scope !== 'query' || gate.type.kind !== 'boolean'
        || rule.window && (duration?.unit !== 'seconds' || !duration.values.every(v => v > 0) || charges?.unit !== 'count' || !charges.values.every(v => Number.isSafeInteger(v) && v > 0))) {
        validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'coordinated'], message: '协同攻击须有独立的就绪事实及有效的技能时长和次数。' });
      }
    }
    if (hit.elementBy && hit.family && hit.family !== 'ordinary') validation.addIssue({ code: 'custom', path: ['hits', hit.id, 'elementBy'], message: '元素转化段须使用普通伤害乘区。' });
  }
});
export type CharacterMetadata = z.infer<typeof characterMetadataSchema>;
