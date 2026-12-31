import { z } from 'zod';
import { definitionRefSchema, elements, finiteSchema, idSchema, millisecondsSchema } from './primitives.ts';
import { calculationBundleSchema } from './calculation.ts';

const actionKinds = ['normal', 'charged', 'plunge', 'skill', 'burst', 'dash', 'jump', 'walk', 'swap', 'aim', 'other'] as const;
export const actionKindSchema = z.enum(actionKinds);
export type ActionKind = z.infer<typeof actionKindSchema>;

const actionLayers = ['L1', 'L2', 'L3', 'L4'] as const;
const actionLayerSchema = z.enum(actionLayers);
export type ActionLayer = z.infer<typeof actionLayerSchema>;

const cancelActionKinds = ['normal', 'charged', 'plunge', 'skill', 'burst', 'dash', 'jump', 'walk', 'swap', 'aim'] as const;
const cancelActionKindSchema = z.enum(cancelActionKinds);
export type CancelActionKind = z.infer<typeof cancelActionKindSchema>;

const frameCountSchema = z.number().int().nonnegative().max(3600000);

const hitlagDeclarationSchema = z.object({
  haltFrames: finiteSchema.nonnegative().max(3600000).nullable(),
  factor: finiteSchema.min(0).max(1).nullable(),
  canBeDefenseHalted: z.boolean().nullable(),
  deployable: z.boolean().optional(),
}).strict();
export type HitlagDeclaration = z.infer<typeof hitlagDeclarationSchema>;

const actionCancelMatrixSchema = z.object({
  normal: frameCountSchema.nullable().optional(),
  charged: frameCountSchema.nullable().optional(),
  plunge: frameCountSchema.nullable().optional(),
  skill: frameCountSchema.nullable().optional(),
  burst: frameCountSchema.nullable().optional(),
  dash: frameCountSchema.nullable().optional(),
  jump: frameCountSchema.nullable().optional(),
  walk: frameCountSchema.nullable().optional(),
  swap: frameCountSchema.nullable().optional(),
  aim: frameCountSchema.nullable().optional(),
}).strict();

/** Frame timing matrix; unmeasured values must be explicit null and never 0. */
const actionFramesSchema = z.object({
  fps: z.number().int().min(1).max(1000).optional(),
  anim: frameCountSchema.nullable(),
  hit: frameCountSchema.nullable().optional(),
  lands: z.array(frameCountSchema.nullable()).max(1000).optional(),
  windup: frameCountSchema.nullable().optional(),
  canQueueAfter: frameCountSchema.nullable().optional(),
  cancels: actionCancelMatrixSchema.optional(),
  hitlag: hitlagDeclarationSchema.nullable().optional(),
}).strict();
export type ActionFrames = z.infer<typeof actionFramesSchema>;

const actionBehaviorSchema = z.object({
  cooldownStartOffsetMs: millisecondsSchema.nullable().optional(),
  energyDrainOffsetMs: millisecondsSchema.nullable().optional(),
  snapshotOffsetMs: millisecondsSchema.nullable().optional(),
  attackSpeedAffected: z.boolean().nullable().optional(),
  cancelableState: z.boolean().nullable().optional(),
  stanceExtensionMs: millisecondsSchema.nullable().optional(),
  summonSpawnOffsetMs: millisecondsSchema.optional(),
  toggleSummonModeAfterLastHit: z.object({ mode: idSchema, delayMs: millisecondsSchema }).strict().optional(),
}).strict();
export type ActionBehavior = z.infer<typeof actionBehaviorSchema>;

const actionParticleDistributionEntrySchema = z.object({
  count: finiteSchema.nonnegative().max(100),
  probability: finiteSchema.min(0).max(1),
}).strict();

const actionParticleDeclarationSchema = z.object({
  element: z.enum([...elements, 'clear']),
  countMin: finiteSchema.nonnegative().max(100).nullable(),
  countMax: finiteSchema.nonnegative().max(100).nullable(),
  distribution: z.array(actionParticleDistributionEntrySchema).min(1).max(32).optional(),
  spawnOffsetMs: millisecondsSchema.nullable(),
  travelMs: millisecondsSchema.nullable(),
  sourceKind: z.enum(['cast', 'hit', 'tick', 'reaction', 'passive']),
  probability: finiteSchema.min(0).max(1).nullable().optional(),
  icdMs: millisecondsSchema.nullable().optional(),
  summonId: idSchema.optional(),
}).strict();
export type ActionParticleDeclaration = z.infer<typeof actionParticleDeclarationSchema>;

const actionApplicationDeclarationSchema = z.object({
  offsetMs: millisecondsSchema.nullable(),
  element: z.enum(elements),
  units: finiteSchema.nonnegative().max(10).nullable(),
  icdGroup: idSchema.nullable(),
  icdTag: idSchema.nullable(),
  noICD: z.boolean().optional(),
}).strict();
export type ActionApplicationDeclaration = z.infer<typeof actionApplicationDeclarationSchema>;

const actionSummonCadenceSchema = z.object({
  id: idSchema,
  spawnOffsetMs: millisecondsSchema.nullable(),
  firstTickOffsetMs: millisecondsSchema.nullable(),
  intervalMs: millisecondsSchema.nullable().optional(),
  intervalsMs: z.array(millisecondsSchema.nullable()).min(1).max(1000).optional(),
  durationMs: millisecondsSchema.nullable(),
  tickCap: z.number().int().positive().max(1000).nullable().optional(),
  capacity: z.number().int().positive().max(20).nullable().optional(),
  hitId: idSchema.nullable().optional(),
  snapshotOffsetMs: millisecondsSchema.nullable().optional(),
  replayPolicy: z.enum(['replace', 'extend', 'evict-oldest', 'coexist']),
  deployable: z.boolean().optional(),
  hitlagAffected: z.boolean().optional(),
  suspendInMode: idSchema.optional(),
  sharedSlot: z.object({
    key: idSchema,
    stride: z.number().int().positive().max(10000),
    offset: z.number().int().nonnegative().max(10000),
  }).strict().optional(),
}).strict().superRefine((cadence, validation) => {
  const slot = cadence.sharedSlot;
  if (slot && (slot.offset >= slot.stride || ((cadence.tickCap ?? 1000) - 1) * slot.stride + slot.offset > 10000)) {
    validation.addIssue({ code: 'custom', path: ['sharedSlot'], message: '共享槽位的偏移须小于步长，且末次序号须在时间轴范围内。' });
  }
});
export type ActionSummonCadence = z.infer<typeof actionSummonCadenceSchema>;

const actionHitSchema = z.object({
  hitId: idSchema,
  offsetsMs: z.array(millisecondsSchema.nullable()).min(1).max(1000),
  snapshotOffsetMs: millisecondsSchema.nullable().optional(),
  hitlag: hitlagDeclarationSchema.nullable().optional(),
}).strict();
export type ActionHitDeclaration = z.infer<typeof actionHitSchema>;

const actionBuffSpawnSchema = z.object({
  buff: definitionRefSchema,
  offsetMs: millisecondsSchema.optional(),
  durationMs: millisecondsSchema.positive(),
  hitlagAffected: z.boolean().optional(),
  clearOnExitField: z.boolean().optional(),
  activation: z.object({
    ascension: z.number().int().min(0).max(6).optional(),
    constellation: z.number().int().min(0).max(6).optional(),
    maxConstellation: z.number().int().min(0).max(6).optional(),
  }).strict().superRefine((activation, validation) => {
    if (activation.constellation !== undefined && activation.maxConstellation !== undefined && activation.maxConstellation < activation.constellation) {
      validation.addIssue({ code: 'custom', path: ['maxConstellation'], message: '最高命座要求不得低于最低命座要求。' });
    }
  }).optional(),
}).strict();
export type ActionBuffSpawn = z.infer<typeof actionBuffSpawnSchema>;

const actionChannelSchema = z.object({
  defaultDurationMs: millisecondsSchema.positive().default(1000),
  minDurationMs: millisecondsSchema.optional(),
  maxDurationMs: millisecondsSchema.positive().optional(),
  windupMs: millisecondsSchema.optional(),
  recoveryMs: millisecondsSchema.optional(),
  tickIntervalMs: millisecondsSchema.positive(),
  firstTickOffsetMs: millisecondsSchema.optional(),
  tickHitId: idSchema,
  finishHitId: idSchema.optional(),
}).strict().superRefine((channel, validation) => {
  if (channel.minDurationMs !== undefined && channel.maxDurationMs !== undefined && channel.maxDurationMs < channel.minDurationMs) {
    validation.addIssue({ code: 'custom', path: ['maxDurationMs'], message: '持续引导最大时长不得小于最小时长。' });
  }
});
export type ActionChannelDeclaration = z.infer<typeof actionChannelSchema>;

const characterStanceSchema = z.object({
  id: idSchema,
  role: z.enum(['enhanced', 'alt']).default('enhanced'),
  entersOnActionIds: z.array(idSchema).max(32).optional(),
  exitsOnActionIds: z.array(idSchema).max(32).optional(),
  activation: z.object({
    ascension: z.number().int().min(0).max(6).optional(),
    constellation: z.number().int().min(0).max(6).optional(),
  }).strict().optional(),
}).strict();

const actionLabelSchema = z.string().trim().min(1).max(80);

const actionVariantOverrideSchema = z.object({
  label: actionLabelSchema.optional(),
  durationMs: millisecondsSchema.nullable().optional(),
  cancelAfterMs: millisecondsSchema.nullable().optional(),
  frames: actionFramesSchema.optional(),
  behavior: actionBehaviorSchema.optional(),
  hits: z.array(actionHitSchema).max(1000).optional(),
  particles: z.array(actionParticleDeclarationSchema).max(100).optional(),
  applications: z.array(actionApplicationDeclarationSchema).max(200).optional(),
  summonCadence: actionSummonCadenceSchema.nullable().optional(),
  summonCadences: z.array(actionSummonCadenceSchema).max(20).optional(),
  spawnsBuffs: z.array(actionBuffSpawnSchema).max(32).optional(),
  channel: actionChannelSchema.nullable().optional(),
}).strict();
export type ActionVariantOverride = z.infer<typeof actionVariantOverrideSchema>;

function validateActionTimingBlock(
  block: {
    durationMs?: number | null;
    cancelAfterMs?: number | null;
    frames?: ActionFrames;
    hits?: ActionHitDeclaration[];
    particles?: ActionParticleDeclaration[];
    summonCadences?: ActionSummonCadence[];
  },
  basePath: (string | number)[],
  validation: z.RefinementCtx,
): void {
  if (block.durationMs !== null && block.durationMs !== undefined && block.cancelAfterMs !== null && block.cancelAfterMs !== undefined && block.cancelAfterMs > block.durationMs) {
    validation.addIssue({ code: 'custom', path: [...basePath, 'cancelAfterMs'], message: '取消时点超出动作持续。' });
  }
  if (block.frames?.anim !== null && block.frames?.anim !== undefined && block.frames.cancels) {
    for (const [cancelKey, cancelFrame] of Object.entries(block.frames.cancels)) {
      if (typeof cancelFrame === 'number' && cancelFrame > block.frames.anim) {
        validation.addIssue({ code: 'custom', path: [...basePath, 'frames', 'cancels', cancelKey], message: '取消帧超出动作动画总帧数。' });
      }
    }
  }
  if (block.hits) {
    if (new Set(block.hits.map(hit => hit.hitId)).size !== block.hits.length) {
      validation.addIssue({ code: 'custom', path: [...basePath, 'hits'], message: '动作命中身份重复。' });
    }
  }
  for (const [particleIndex, particle] of (block.particles ?? []).entries()) {
    if (particle.countMin !== null && particle.countMax !== null && particle.countMax < particle.countMin) {
      validation.addIssue({ code: 'custom', path: [...basePath, 'particles', particleIndex, 'countMax'], message: '产球最大数量不得小于最小数量。' });
    }
    if (particle.distribution?.length) {
      const probSum = particle.distribution.reduce((sum, entry) => sum + entry.probability, 0);
      if (probSum <= 0 || probSum > 1 + 1e-6) {
        validation.addIssue({ code: 'custom', path: [...basePath, 'particles', particleIndex, 'distribution'], message: '产球概率分布之和须位于 (0, 1] 区间。' });
      }
    }
  }
  if (block.summonCadences && new Set(block.summonCadences.map(c => c.id)).size !== block.summonCadences.length) {
    validation.addIssue({ code: 'custom', path: [...basePath, 'summonCadences'], message: '召唤物节拍身份重复。' });
  }
  const groups = new Map<string, { stride: number; offsets: Set<number> }>();
  for (const [index, cadence] of (block.summonCadences ?? []).entries()) {
    if (!cadence.hitId) continue;
    const { key, stride, offset } = cadence.sharedSlot ?? { key: cadence.id, stride: 1, offset: 0 };
    const group = groups.get(key) ?? { stride, offsets: new Set<number>() };
    if (group.stride !== stride || group.offsets.has(offset)) {
      validation.addIssue({ code: 'custom', path: [...basePath, 'summonCadences', index], message: '同一命中槽位须使用相同的步长和不同的偏移。' });
    }
    group.offsets.add(offset);
    groups.set(key, group);
  }
}

/** Optional companion to one character definition. Unknown timing is never zero delay. */
export const characterActionsDefinitionSchema = z.object({
  kind: z.literal('character-actions'), identity: definitionRefSchema, character: definitionRefSchema,
  sources: z.array(idSchema).max(1000).default([]),
  stances: z.array(characterStanceSchema).max(16).optional(),
  actions: z.array(z.object({
    id: idSchema, skillId: idSchema.nullable(),
    kind: actionKindSchema.optional(),
    label: actionLabelSchema.optional(),
    layer: actionLayerSchema.optional(),
    slotOrder: z.number().int().min(1).max(10).optional(),
    stance: idSchema.optional(),
    comboStep: z.number().int().min(1).max(10).optional(),
    hiddenFromActionBar: z.boolean().optional(),
    variant: idSchema.optional(),
    summonModeVariant: z.object({ mode: idSchema, variant: idSchema }).strict().optional(),
    activation: z.object({ ascension: z.number().int().min(0).max(6).optional(), constellation: z.number().int().min(0).max(6).optional() }).strict().default({}),
    durationMs: millisecondsSchema.nullable(), cancelAfterMs: millisecondsSchema.nullable(),
    frames: actionFramesSchema.optional(),
    behavior: actionBehaviorSchema.optional(),
    channel: actionChannelSchema.nullable().optional(),
    hits: z.array(actionHitSchema).max(1000),
    particles: z.array(actionParticleDeclarationSchema).max(100).optional(),
    applications: z.array(actionApplicationDeclarationSchema).max(200).optional(),
    summonCadence: actionSummonCadenceSchema.nullable().optional(),
    summonCadences: z.array(actionSummonCadenceSchema).max(20).optional(),
    spawnsBuffs: z.array(actionBuffSpawnSchema).max(32).optional(),
    variants: z.record(idSchema, actionVariantOverrideSchema).optional(),
    sources: z.array(idSchema).max(1000).default([]),
  }).strict()).min(1).max(1000),
  calculation: z.object({ bundle: calculationBundleSchema, stateMachine: definitionRefSchema }).strict().optional(),
  gaps: z.array(z.object({ id: idSchema, area: z.enum(['timing', 'resource', 'transition', 'observation']), sources: z.array(idSchema).max(1000).default([]) }).strict()).max(1000).default([]),
}).strict().superRefine((definition, validation) => {
  const actionIds = new Set(definition.actions.map(action => action.id));
  if (actionIds.size !== definition.actions.length) validation.addIssue({ code: 'custom', path: ['actions'], message: '动作身份重复。' });
  if (new Set(definition.gaps.map(gap => gap.id)).size !== definition.gaps.length) validation.addIssue({ code: 'custom', path: ['gaps'], message: '动作缺口身份重复。' });
  const stanceIds = new Set<string>();
  for (const [stanceIndex, stance] of (definition.stances ?? []).entries()) {
    if (stanceIds.has(stance.id)) {
      validation.addIssue({ code: 'custom', path: ['stances', stanceIndex, 'id'], message: '角色姿态身份重复。' });
    }
    stanceIds.add(stance.id);
    for (const [refIdx, refId] of (stance.entersOnActionIds ?? []).entries()) {
      if (!actionIds.has(refId)) {
        validation.addIssue({ code: 'custom', path: ['stances', stanceIndex, 'entersOnActionIds', refIdx], message: '姿态进入动作引用不存在。' });
      }
    }
    for (const [refIdx, refId] of (stance.exitsOnActionIds ?? []).entries()) {
      if (!actionIds.has(refId)) {
        validation.addIssue({ code: 'custom', path: ['stances', stanceIndex, 'exitsOnActionIds', refIdx], message: '姿态退出动作引用不存在。' });
      }
    }
  }
  const seenSlots = new Set<string>();
  for (const [index, action] of definition.actions.entries()) {
    if (action.stance !== undefined && !stanceIds.has(action.stance)) {
      validation.addIssue({ code: 'custom', path: ['actions', index, 'stance'], message: '动作引用的角色姿态未在 stances 中声明。' });
    }
    if (action.slotOrder !== undefined) {
      const slotKey = `${action.stance ?? ''}|${action.layer ?? ''}|${action.kind ?? ''}|${action.slotOrder}`;
      if (seenSlots.has(slotKey)) {
        validation.addIssue({ code: 'custom', path: ['actions', index, 'slotOrder'], message: '同一姿态和键位下的动作槽位序号重复。' });
      }
      seenSlots.add(slotKey);
    }
    if (action.summonModeVariant && !Object.hasOwn(action.variants ?? {}, action.summonModeVariant.variant)) {
      validation.addIssue({ code: 'custom', path: ['actions', index, 'summonModeVariant', 'variant'], message: '召唤形态引用的动作变体不存在。' });
    }
    validateActionTimingBlock(action, ['actions', index], validation);
    for (const [variantKey, variant] of Object.entries(action.variants ?? {})) {
      validateActionTimingBlock(variant, ['actions', index, 'variants', variantKey], validation);
    }
  }
});
export type CharacterActionsDefinition = z.infer<typeof characterActionsDefinitionSchema>;
