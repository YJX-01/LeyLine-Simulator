import { z } from 'zod';
import { attackTypeSchema } from './effects';
import { calculationBundleSchema } from '../calculation/bundle';
import { reactionRulesSchema } from './reactions';
import { contentSourceSchema, idSchema } from '../common/values';
import { elements, statSchema } from './stats';
import { boundFormulaSchema, calculationBindingSchema } from '../calculation/binding';

export const structuredHitSchema = z.object({
  id: idSchema, name: idSchema, element: z.enum(elements), category: attackTypeSchema,
  critical: z.literal('always').optional(),
  reactions: z.literal(false).optional(),
  selection: z.object({
    kind: z.enum(['variant', 'source-event']).optional(),
    repetitions: z.number().int().min(2).max(100).optional(),
    minConstellation: z.number().int().min(1).max(6).optional(),
  }).strict().optional(),
  elementBy: z.enum(['absorbedElement', 'partyPriorityElement', 'strikingHand']).optional(),
  infusion: z.object({ fact:idSchema, element:z.enum(elements), minConstellation:z.number().int().min(1).max(6).optional() }).strict().optional(),
  coordinated: z.object({ dealer: z.literal('on-field'), readyFact: idSchema, cooldownMs: z.number().int().positive(),
    window: z.object({ duration: idSchema, charges: idSchema }).strict().optional() }).strict().optional(),
  snapshot: z.object({ sourceSkillId: idSchema, attributes: z.array(z.union([statSchema, z.literal('damageBonus')])).min(1).max(30),
    sourceKind: z.enum(['capture-only', 'action-or-capture']).optional(), source: contentSourceSchema.optional() }).strict().optional(),
  base: boundFormulaSchema, sources: z.array(idSchema).max(1000).default([]),
  origin: z.enum(['talent', 'triggered']), damage: z.record(idSchema, boundFormulaSchema),
}).strict();

export const equipmentHitSchema = structuredHitSchema.extend({ category: structuredHitSchema.shape.category.nullable() });

export const reactionLibrarySchema = z.object({
  rules: reactionRulesSchema,
  calculation: calculationBundleSchema,
}).strict();
