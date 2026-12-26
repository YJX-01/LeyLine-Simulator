import { z } from 'zod';
import {
  calculationSourceSchema,
  elements,
  finiteSchema,
  idSchema,
  statSchema,
} from './primitives.ts';
import {
  artifactInitialSubstatCounts,
  artifactMainTableSchema,
  artifactMaxLevel,
  artifactRaritySchema,
  isFrozenValidatedArtifactMainTable,
  type ArtifactMainTable,
  type ArtifactRarity,
} from './artifact-tables.ts';
import { combatContextSchema, combatFrameSchema } from './calculation.ts';
import {
  hitRefSchema,
  isFrozenValidatedArtifactSet,
  isFrozenValidatedCharacter,
  isFrozenValidatedWeapon,
  structuredArtifactSetDefinitionSchema,
  structuredCharacterDefinitionSchema,
  structuredWeaponDefinitionSchema,
  type StructuredArtifactSetDefinition,
  type StructuredCharacterDefinition,
  type StructuredWeaponDefinition,
} from './content.ts';

// --- Artifact item & enhancement validation ---
const tierCountSchema = z.number().int().min(0).max(6);
const artifactRollTiersSchema = z.tuple([tierCountSchema, tierCountSchema, tierCountSchema, tierCountSchema]);
export type ArtifactRollTiers = z.infer<typeof artifactRollTiersSchema>;

function validateArtifactEnhancement(
  artifact: { rarity: ArtifactRarity; level: number; substats: { rolls?: number; tiers?: ArtifactRollTiers }[] },
  context: z.RefinementCtx,
): void {
  if (artifact.level > artifactMaxLevel(artifact.rarity)) context.addIssue({ code: 'custom', path: ['level'], message: '强化等级超出所选星级上限。' });
  const upgrades = Math.floor(artifact.level / 4);
  const maxSingle = artifact.rarity === 4 ? Math.max(1, upgrades) : upgrades + 1;
  for (const sub of artifact.substats) {
    if (sub.tiers === undefined) continue;
    const total = sub.tiers[0] + sub.tiers[1] + sub.tiers[2] + sub.tiers[3];
    if (total < 1 || total > 6) context.addIssue({ code: 'custom', path: ['substats'], message: '副词条的四档分布总数必须在 1 到 6 之间。' });
    if (sub.rolls !== undefined && total !== sub.rolls) context.addIssue({ code: 'custom', path: ['substats'], message: '副词条的四档分布总数与强化次数不一致。' });
    if (total > maxSingle) context.addIssue({ code: 'custom', path: ['substats'], message: '副词条的四档分布总数超出当前等级上限。' });
  }
  if (artifact.rarity === 4) {
    const initialCounts = artifactInitialSubstatCounts(artifact.rarity).filter(initial => Math.min(4, initial + upgrades) === artifact.substats.length);
    if (!initialCounts.length) context.addIssue({ code: 'custom', path: ['substats'], message: '四星圣遗物的词条数量与强化等级不匹配。' });
    if (artifact.substats.some(sub => sub.rolls !== undefined && sub.rolls > Math.max(1, upgrades))) context.addIssue({ code: 'custom', path: ['substats'], message: '四星圣遗物的单词条强化次数越界。' });
    if (artifact.substats.every(sub => sub.rolls !== undefined) && !initialCounts.some(initial => initial + upgrades === artifact.substats.reduce((total, sub) => total + sub.rolls!, 0))) {
      context.addIssue({ code: 'custom', path: ['substats'], message: '四星圣遗物的强化记录总量与等级不匹配。' });
    }
  }
}

export const artifactItemSchema = z.object({
  id: idSchema,
  setId: idSchema,
  slot: z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']),
  rarity: artifactRaritySchema,
  level: z.number().int().min(0).max(20),
  mainStat: statSchema,
  substats: z.array(z.object({
    stat: statSchema,
    value: finiteSchema.nonnegative(),
    rolls: z.number().int().min(1).max(6).optional(),
    tiers: artifactRollTiersSchema.optional(),
  }).strict()).max(4),
  source: z.object({ format: idSchema, key: idSchema, fingerprint: idSchema }).strict().optional(),
}).strict().superRefine(validateArtifactEnhancement);

export type ArtifactItem = z.infer<typeof artifactItemSchema>;

// --- Structured build & combat setup ---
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
  inventory: z.object({ accountId: idSchema, itemId: idSchema }).strict().nullable(),
  sourceRefs: z.array(idSchema).max(1000).default([]),
}).strict().superRefine(validateArtifactEnhancement);
export const buildSchema = buildFieldsSchema.extend({
  kind: z.literal('calculation-build'), character: fastCharacterSchema, weapon: fastWeaponSchema.nullable(),
  sets: z.array(fastArtifactSetSchema).max(100), artifacts: z.array(structuredArtifactItemSchema).max(5),
  theoreticalSetSlots: z.array(z.object({ slot: artifactItemSchema.shape.slot, setId: idSchema }).strict()).max(5).optional(),
  sources: z.array(calculationSourceSchema).max(1000).default([]), artifactMainSourceRefs: z.array(idSchema).max(1000).default([]),
}).strict();
export type StructuredBuild = z.infer<typeof buildSchema>;
export type Build = StructuredBuild;
export const structuredBuildActorsSchema = z.array(z.object({ id: idSchema, build: buildSchema.optional(), element: z.enum(elements).optional() }).strict()).min(1).max(1000)
  .refine(actors => new Set(actors.map(actor => actor.id)).size === actors.length, '配装队员身份重复。');
export const structuredCombatSetupSchema = z.object(combatContextSchema.shape).omit({ actors: true }).strict();
export const structuredHitRequestSchema = z.object({
  actorId: idSchema, hit: hitRefSchema,
  frame: z.object(combatFrameSchema.shape).omit({ ownerId: true, recipientId: true, contributorId: true, hit: true }).strict(),
  critMode: z.enum(['noncritical', 'critical', 'expected']).nullable(), reactionMode: idSchema.nullable(),
}).strict();
export type StructuredCombatSetup = z.infer<typeof structuredCombatSetupSchema>;
export type StructuredHitRequest = z.infer<typeof structuredHitRequestSchema>;

// --- Account inventory ---
export const accountSlots = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;
export type AccountSlot = typeof accountSlots[number];
const text = z.string().min(1).max(160).refine(value => !!value.trim());
const attack = z.number().finite().nonnegative();
const uid = z.string().regex(/^\d{9,10}$/);
const accountArtifactSchema = z.object({
  id: text, inventoryId: z.null().optional(), isCopy: z.literal(true).optional(),
  rollSource: z.enum(['inferred', 'showcase', 'manual']).optional(),
  name: text, alias: text.optional(), slot: z.enum(accountSlots), attack,
  real: artifactItemSchema.optional(),
  mona: z.object({
    mainValue: attack, omit: z.boolean(), contentHash: z.string().optional(),
    equippedBy: text.optional(), sourceSetName: text.optional(), setIdentityPending: z.boolean().optional(),
  }).strict().optional(),
}).strict().superRefine((item, ctx) => {
  if (item.real && (item.id !== item.real.id || item.slot !== item.real.slot)) ctx.addIssue({ code: 'custom', message: '库存与数值快照身份不一致。' });
});
const accountCharacterSchema = z.object({
  id: text, name: text, attack, weapon: z.string().max(160),
  equipment: z.partialRecord(z.enum(accountSlots), text), build: buildSchema.optional(),
  showcase: z.object({
    uid, avatarId: z.number().int(), fetchedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
    rawHash: z.string().regex(/^[a-f0-9]{64}$/), build: buildSchema.extend({ weapon: buildSchema.shape.weapon.unwrap() }),
  }).strict().optional(),
}).strict();
export const accountSchema = z.object({
  kind: z.literal('account'), id: text, name: text, uid: uid.optional(),
  characters: z.array(accountCharacterSchema).max(1000), artifacts: z.array(accountArtifactSchema).max(10000),
}).strict().superRefine((account, ctx) => {
  const ids = [...account.characters, ...account.artifacts].map(item => item.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: '账号实体标识重复。' });
  const artifactById = new Map(account.artifacts.map(item => [item.id, item]));
  for (const character of account.characters) for (const [slot, id] of Object.entries(character.equipment)) {
    const item = artifactById.get(id);
    if (!item || item.slot !== slot) ctx.addIssue({ code: 'custom', message: '穿戴引用或部位无效。' });
  }
});
export type AccountArtifact = z.infer<typeof accountArtifactSchema>;
export type AccountCharacter = z.infer<typeof accountCharacterSchema>;
export type LocalAccount = z.infer<typeof accountSchema>;
