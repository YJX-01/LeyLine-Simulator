import { hitRefSchema } from '../content/hit-ref';
import { z } from 'zod';
import { idSchema } from '../common/values';
import { artifactMainTableSchema, isFrozenValidatedArtifactMainTable, type ArtifactMainTable } from '../content/artifact-rarity';
import { artifactItemSchema, validateArtifactEnhancement } from './artifact';
import { calculationSourceSchema } from '../calculation/source';
import {
  isFrozenValidatedArtifactSet,
  isFrozenValidatedCharacter,
  isFrozenValidatedWeapon,
  structuredArtifactSetDefinitionSchema,
  structuredCharacterDefinitionSchema,
  structuredWeaponDefinitionSchema,
  type StructuredArtifactSetDefinition,
  type StructuredCharacterDefinition,
  type StructuredWeaponDefinition,
} from '../content/structured-content';
import { combatContextSchema, combatFrameSchema } from '../calculation/context';
import { elements } from '../content/stats';

const fastArtifactMainTableSchema = z.union([
  z.custom<ArtifactMainTable>(isFrozenValidatedArtifactMainTable),
  artifactMainTableSchema,
]);
const buildFieldsSchema = z.object({
  dataVersion: idSchema, artifactMain: fastArtifactMainTableSchema,
  level: z.number().int().min(1).max(100).refine(value => value <= 90 || value === 95 || value === 100, '角色等级须为1–90、95或100'),
  ascension: z.number().int().min(0).max(6), constellation: z.number().int().min(0).max(6),
  talents: z.object({ normal: z.number().int().min(1).max(15), skill: z.number().int().min(1).max(15), burst: z.number().int().min(1).max(15) }).strict(),
  weaponLevel: z.number().int().min(1).max(90), weaponAscension: z.number().int().min(0).max(6), refinement: z.number().int().min(1).max(5),
}).strict();

const fastCharacterSchema = z.union([
  z.custom<StructuredCharacterDefinition>(isFrozenValidatedCharacter),
  structuredCharacterDefinitionSchema,
]);
const fastWeaponSchema = z.union([
  z.custom<StructuredWeaponDefinition>(isFrozenValidatedWeapon),
  structuredWeaponDefinitionSchema,
]);
const fastArtifactSetSchema = z.union([
  z.custom<StructuredArtifactSetDefinition>(isFrozenValidatedArtifactSet),
  structuredArtifactSetDefinitionSchema,
]);

const structuredArtifactItemSchema = z.object(artifactItemSchema.shape).extend({
  inventory: z.object({ accountId: idSchema, itemId: idSchema }).strict().nullable(), sourceRefs: z.array(idSchema).max(1000).default([]),
}).strict().superRefine(validateArtifactEnhancement);
export const structuredBuildSchema = buildFieldsSchema.extend({
  kind: z.literal('calculation-build'), character: fastCharacterSchema, weapon: fastWeaponSchema.nullable(),
  sets: z.array(fastArtifactSetSchema).max(100), artifacts: z.array(structuredArtifactItemSchema).max(5),
  theoreticalSetSlots: z.array(z.object({ slot: artifactItemSchema.shape.slot, setId: idSchema }).strict()).max(5).optional(),
  sources: z.array(calculationSourceSchema).max(1000).default([]), artifactMainSourceRefs: z.array(idSchema).max(1000).default([]),
}).strict();
export type StructuredBuild = z.infer<typeof structuredBuildSchema>;
export const structuredBuildActorsSchema = z.array(z.object({ id: idSchema, build: structuredBuildSchema.optional(), element: z.enum(elements).optional() }).strict()).min(1).max(1000)
  .refine(actors => new Set(actors.map(actor => actor.id)).size === actors.length, '配装队员身份重复。');
export const structuredCombatSetupSchema = z.object(combatContextSchema.shape).omit({ actors: true }).strict();
export const structuredHitRequestSchema = z.object({ actorId: idSchema, hit: hitRefSchema,
  frame: z.object(combatFrameSchema.shape).omit({ ownerId: true, recipientId: true, contributorId: true, hit: true }).strict(),
  critMode: z.enum(['noncritical', 'critical', 'expected']).nullable(), reactionMode: idSchema.nullable(),
}).strict();
export type StructuredCombatSetup = z.infer<typeof structuredCombatSetupSchema>;
export type StructuredHitRequest = z.infer<typeof structuredHitRequestSchema>;
