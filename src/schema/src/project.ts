import { z } from 'zod';
import {
  calculationSourceSchema,
  calculationValueSchema,
  definitionKey,
  definitionRefSchema,
  elements,
  finiteSchema,
  hitReactionSchema,
  idSchema,
  millisecondsSchema,
  quantitySchema,
} from './primitives.ts';
import {
  attributeDefinitionSchema,
  auraObservationSchema,
  calculationBundleSchema,
  calculationEventSelectorSchema,
  calculationFactSchema,
  calculationHitSelectorSchema,
  hitFactsSchema,
  subjectFacts,
  timelineBuffSchema,
  validateCombatObservations,
  type HitFacts,
} from './calculation.ts';
import { combatExpressionSchema as buffExpressionSchema, commonCombatFacts } from './buffs.ts';
import { actionKindSchema, characterActionsDefinitionSchema } from './actions.ts';
import {
  characterMetadataSchema,
  findBuildHit,
  findCharacterHit,
  hitEventFactIssues,
  hitRefSchema,
  type HitRef,
} from './content.ts';
import { buildSchema, type StructuredBuild } from './account.ts';

// --- Enemy & enemy resistance segments ---
export const enemySchema = z.object({
  level: z.number().int().min(1).max(200),
  resistances: z.record(z.enum(elements), finiteSchema.min(-10).max(10)),
  defenseReduction: finiteSchema.min(0).max(1),
  defenseIgnore: finiteSchema.min(0).max(1),
}).strict();

const enemySegmentSchema = z.object({
  id: idSchema,
  label: z.string().min(1).max(80).optional(),
  startMs: millisecondsSchema,
  endMs: millisecondsSchema,
  resistances: z.record(z.enum(elements), finiteSchema.min(-10).max(10)),
  defenseReduction: finiteSchema.min(0).max(1).optional(),
}).strict().refine(segment => segment.endMs > segment.startMs, '怪物状态区间必须为非空左闭右开区间。');

export type Enemy = z.infer<typeof enemySchema>;

// --- Timing settings & derived record provenance ---
const timingModes = ['optimal', 'practical'] as const;
const timingModeSchema = z.enum(timingModes);
export type TimingMode = z.infer<typeof timingModeSchema>;

const timingSources = ['measured', 'estimated', 'override'] as const;
const timingSourceSchema = z.enum(timingSources);
export type TimingSource = z.infer<typeof timingSourceSchema>;

const actionDelayKeys = ['swap', 'skill', 'burst', 'attack', 'charge', 'aim', 'dash', 'jump'] as const;
export type ActionDelayKey = (typeof actionDelayKeys)[number];

/** Integer millisecond action/swap delays following gcsim info.Delays granularity. */
const actionDelaysMsSchema = z.object({
  swap: millisecondsSchema,
  skill: millisecondsSchema,
  burst: millisecondsSchema,
  attack: millisecondsSchema,
  charge: millisecondsSchema,
  aim: millisecondsSchema,
  dash: millisecondsSchema,
  jump: millisecondsSchema,
}).strict();
type ActionDelaysMs = z.infer<typeof actionDelaysMsSchema>;

export const OPTIMAL_ACTION_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 0,
  skill: 0,
  burst: 0,
  attack: 0,
  charge: 0,
  aim: 0,
  dash: 0,
  jump: 0,
});

/** Standard practical delays (~12f swap = 200ms, ~5f human action input = 83ms at 60fps). */
export const DEFAULT_PRACTICAL_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 200,
  skill: 83,
  burst: 83,
  attack: 83,
  charge: 83,
  aim: 83,
  dash: 83,
  jump: 83,
});

/** Fast human delays (~8f swap = 133ms, ~5f action input = 83ms at 60fps). */
export const HUMAN_FAST_DELAYS_MS: Readonly<ActionDelaysMs> = Object.freeze({
  swap: 133,
  skill: 83,
  burst: 83,
  attack: 83,
  charge: 83,
  aim: 83,
  dash: 83,
  jump: 83,
});

export const projectTimingSchema = z.object({
  mode: timingModeSchema,
  delaysMs: actionDelaysMsSchema,
  enableHitlag: z.boolean().optional(),
  inputBufferExemptions: z.boolean().optional(),
  autoExpand: z.boolean().optional(),
}).strict();
export type ProjectTimingSettings = z.infer<typeof projectTimingSchema>;

export const DEFAULT_PROJECT_TIMING: Readonly<ProjectTimingSettings> = Object.freeze({
  mode: 'practical',
  delaysMs: DEFAULT_PRACTICAL_DELAYS_MS,
  enableHitlag: false,
  inputBufferExemptions: true,
  autoExpand: false,
});

const derivedFromSchema = z.object({
  actionRecordId: idSchema,
  slotKey: idSchema,
  ordinal: z.number().int().nonnegative().max(10000),
}).strict();
export type DerivedRecordSource = z.infer<typeof derivedFromSchema>;

const recordProvenanceSchema = z.enum(['manual', 'derived']);

export function derivedSourceKey(source: DerivedRecordSource): string {
  return JSON.stringify([source.actionRecordId, source.slotKey, source.ordinal]);
}

// --- Manual state overrides ---
const stateOverrideSchema = z.object({
  id: idSchema,
  actor: idSchema,
  stateKey: idSchema,
  startMs: millisecondsSchema,
  endMs: millisecondsSchema.optional(),
  parentId: idSchema.optional(),
  disabled: z.boolean().optional(),
  value: calculationValueSchema,
}).strict().refine(
  entry => entry.endMs === undefined || entry.endMs > entry.startMs,
  '状态覆写区间必须为非空左闭右开区间。',
);

export type StateOverride = z.infer<typeof stateOverrideSchema>;

interface ResolvedStateOverrideSpan {
  override: StateOverride;
  kind: 'point' | 'interval';
  startMs: number;
  endMs: number;
  openEnded: boolean;
  disabled?: boolean;
}

interface StateOverrideProject {
  candidate: { actors: { id: string }[] };
  timeline: { id: string }[];
  stateOverrides?: StateOverride[];
}

/** Validate manual state overrides (interval or point keyframes) per actor and state key. */
function validateStateOverrides(project: StateOverrideProject, context: z.RefinementCtx): void {
  const actors = new Set(project.candidate.actors.map(actor => actor.id));
  const records = new Set(project.timeline.map(record => record.id));
  const ids = new Set<string>();
  const groups = new Map<string, { entry: StateOverride; index: number }[]>();

  for (const [index, entry] of (project.stateOverrides ?? []).entries()) {
    if (ids.has(entry.id)) {
      context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'id'], message: '状态覆写标识重复。' });
    }
    ids.add(entry.id);
    if (!actors.has(entry.actor)) {
      context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'actor'], message: '状态覆写引用的队员不存在。' });
    }
    if (entry.parentId !== undefined && !records.has(entry.parentId)) {
      context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'parentId'], message: '状态覆写引用的父记录不存在。' });
    }
    const key = JSON.stringify([entry.actor, entry.stateKey]);
    const list = groups.get(key) ?? [];
    list.push({ entry, index });
    groups.set(key, list);
  }

  for (const list of groups.values()) {
    list.sort((a, b) => a.entry.startMs - b.entry.startMs || (a.entry.endMs ?? a.entry.startMs) - (b.entry.endMs ?? b.entry.startMs));
    let prevStart = -1;
    let prevIntervalEnd = -1;
    for (const { entry, index } of list) {
      if (entry.startMs === prevStart) {
        context.addIssue({ code: 'custom', path: ['stateOverrides', index, 'startMs'], message: '同一队员、同一状态在相同起点不能重复覆写。' });
      }
      if (entry.startMs < prevIntervalEnd) {
        context.addIssue({ code: 'custom', path: ['stateOverrides', index], message: '同一队员、同一状态的覆写区间不能重叠。' });
      }
      prevStart = entry.startMs;
      if (entry.endMs !== undefined && entry.endMs > prevIntervalEnd) {
        prevIntervalEnd = entry.endMs;
      }
    }
  }
}

/**
 * Expand manual overrides into non-overlapping half-open spans `[startMs, endMs)`.
 * Point overrides (`endMs === undefined`) stay active until the next override for the same `(actor, stateKey)`
 * or until `horizonMs` (whichever comes first).
 * Disabled entries (`disabled === true`) are excluded unless `options.includeDisabled` is set.
 */
export function resolveStateOverrideSpans(
  overrides: readonly StateOverride[],
  horizonMs: number,
  options?: { includeDisabled?: boolean },
): ResolvedStateOverrideSpan[] {
  const includeDisabled = options?.includeDisabled === true;
  const groups = new Map<string, StateOverride[]>();
  for (const entry of overrides) {
    if (!includeDisabled && entry.disabled === true) continue;
    const key = JSON.stringify([entry.actor, entry.stateKey]);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }

  const resolved: ResolvedStateOverrideSpan[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.startMs - b.startMs || (a.endMs ?? a.startMs) - (b.endMs ?? b.startMs));
    for (let i = 0; i < list.length; i++) {
      const current = list[i];
      const disabled = current.disabled === true ? { disabled: true } : {};
      if (current.endMs !== undefined) {
        resolved.push({
          override: current,
          kind: 'interval',
          startMs: current.startMs,
          endMs: current.endMs,
          openEnded: false,
          ...disabled,
        });
      } else {
        const next = list[i + 1];
        const openEnded = !next;
        const endMs = next
          ? Math.max(current.startMs + 1, next.startMs)
          : Math.max(current.startMs + 1, horizonMs);
        resolved.push({
          override: current,
          kind: 'point',
          startMs: current.startMs,
          endMs,
          openEnded,
          ...disabled,
        });
      }
    }
  }
  return resolved;
}

// --- Damage & reaction event requests ---
export const damageRequestSchema = z.object({
  hit: hitRefSchema,
  crit: z.enum(['critical', 'noncritical', 'expected']).nullable(),
  reaction: z.union([z.literal('none'), hitReactionSchema]).nullable(),
  facts: hitFactsSchema.optional(),
  // Records which occurrence of the same single-hit multiplier was selected.
  hitOrdinal: z.number().int().min(1).max(100).optional(),
  capture: z.object({ recordId: idSchema.nullable(), phase: z.enum(['before', 'after']).nullable() }).strict().optional(),
  effectApplications: z.array(z.object({ instanceId: z.string().min(1).max(2000), active: z.boolean().nullable() }).strict()).max(1000)
    .refine(applications => new Set(applications.map(application => application.instanceId)).size === applications.length, '同一命中不能重复声明相同效果实例。').optional(),
}).strict();

export type DamageRequest = z.infer<typeof damageRequestSchema>;

const aggregateReactionFamilies = ['lunar-charged', 'lunar-crystallize', 'stellar-swirl'] as const;
export const transformativeFamilies = ['burning', 'superconduct', 'swirl', 'electro-charged', 'shatter', 'overloaded', 'bloom', 'burgeon', 'hyperbloom'] as const;
export type TransformativeFamily = typeof transformativeFamilies[number];
export const transformativeElements: Record<TransformativeFamily, readonly typeof elements[number][]> = {
  burning: ['pyro'], superconduct: ['cryo'], swirl: ['pyro', 'hydro', 'electro', 'cryo'], 'electro-charged': ['electro'],
  shatter: ['physical'], overloaded: ['pyro'], bloom: ['dendro'], burgeon: ['dendro'], hyperbloom: ['dendro'],
};
export const isTransformative = (family: string): family is TransformativeFamily => Object.hasOwn(transformativeElements, family);
export const projectReactionSchema = z.object({
  family: z.enum([...aggregateReactionFamilies, ...transformativeFamilies]),
  triggerActorId: idSchema.nullable().optional(),
  element: z.enum(elements),
  facts: damageRequestSchema.shape.facts, effectApplications: damageRequestSchema.shape.effectApplications,
  coefficient: finiteSchema.nonnegative().nullable().optional(),
  contributors: z.array(z.object({
    actorId: idSchema,
    qualified: z.boolean().nullable(),
    crit: damageRequestSchema.shape.crit,
    facts: z.record(idSchema, calculationFactSchema).optional(),
  }).strict()).min(1).max(4),
  jointCrit: z.array(z.object({ id: idSchema, probability: finiteSchema.min(0).max(1), critical: z.record(idSchema, z.boolean()) }).strict()).min(1).max(256).optional(),
}).strict().superRefine((reaction, context) => {
  const contributors = reaction.contributors.map(contributor => contributor.actorId);
  if (isTransformative(reaction.family) && (contributors.length !== 1 || reaction.triggerActorId !== contributors[0] || reaction.contributors[0].qualified !== true
    || reaction.jointCrit || !transformativeElements[reaction.family].includes(reaction.element))) {
    context.addIssue({ code: 'custom', message: '普通剧变反应的每次伤害须记录触发队员与对应元素。' });
  }
  if (new Set(contributors).size !== contributors.length) context.addIssue({ code: 'custom', path: ['contributors'], message: '参与队员不得重复。' });
  if (reaction.family !== 'stellar-swirl' && reaction.coefficient !== undefined) context.addIssue({ code: 'custom', path: ['coefficient'], message: '此反应使用固定系数。' });
  if (reaction.family === 'lunar-charged' && reaction.element !== 'electro' || reaction.family === 'lunar-crystallize' && reaction.element !== 'geo') {
    context.addIssue({ code: 'custom', path: ['element'], message: '伤害元素与月曜反应不符。' });
  }
  const expected = reaction.contributors.filter(contributor => contributor.crit === 'expected').map(contributor => contributor.actorId);
  for (const [index, state] of (reaction.jointCrit ?? []).entries()) {
    if (Object.keys(state.critical).length !== expected.length || expected.some(id => !Object.hasOwn(state.critical, id))) {
      context.addIssue({ code: 'custom', path: ['jointCrit', index, 'critical'], message: '联合概率状态须明确填写每位采用期望口径的队员。' });
    }
  }
});
export type ProjectReaction = z.infer<typeof projectReactionSchema>;

// --- Field presence & combat baseline ---
const combatBaselineSchema = z.object({
  mode: z.enum(['standard', 'strict']),
  shielded: z.boolean().nullable(),
  targetsHit: z.number().int().nonnegative().nullable(),
}).strict();
export const DEFAULT_COMBAT_BASELINE = { mode: 'standard', shielded: false, targetsHit: 1 } as const;

export const combatStateFields = ['onField', 'shielded'] as const;
export type CombatStateField = typeof combatStateFields[number];

interface StateProject {
  candidate: { actors: { id: string; build?: StructuredBuild }[] };
  combatBaseline?: z.infer<typeof combatBaselineSchema>;
  timeline: {
    actor: string;
    timeMs: number;
    kind: string;
    order?: number;
    id?: string;
    fieldSwitch?: object;
    derivedFrom?: object;
    sceneHit?: object;
    reactionEvent?: object;
    damage?: {
      hit?: HitRef;
      facts?: HitFacts;
    };
  }[];
}

/** Read explicit switches in event order with single-hit overrides and opening default. */
export function createFieldPresenceReader(project: StateProject, options: { legacyCanvasOpening?: boolean } = {}) {
  void options;
  const switches = project.timeline.filter(r => Boolean(r.fieldSwitch))
    .sort((a, b) => a.timeMs - b.timeMs || (a.order ?? 0) - (b.order ?? 0));
  function last<T>(values: readonly T[], eligible: (value: T) => boolean) {
    let left = 0;
    let right = values.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (eligible(values[mid])) left = mid + 1;
      else right = mid;
    }
    return values[left - 1] as T | undefined;
  }
  return (actor: string, time: number, order = Infinity, after = false, overrides?: HitFacts) => {
    const fact = overrides && subjectFacts(overrides, { kind: 'actor', id: actor })?.onField;
    const value = fact?.value?.kind === 'boolean' ? fact.value.value : null;
    if (fact && fact.provenance !== 'preset') return { value, source: 'override' as const };
    if (fact) return { value, source: 'override' as const };
    const sw = last(switches, r => r.timeMs < time || r.timeMs === time
      && ((r.order ?? 0) < order || after && r.order === order));
    if (sw) return { value: sw.actor === actor, source: 'switch' as const, id: sw.id };
    if (overrides?.some(row => row.subject.kind === 'actor' && row.values.onField?.value?.value === true)) {
      return { value: false, source: 'override' as const };
    }
    if (project.candidate.actors.length) return { value: project.candidate.actors[0].id === actor, source: 'default' as const, id: undefined };
  };
}

/** Validate hit fact overrides and on-field uniqueness across damage records. */
function validateCombatStates(project: StateProject, context: z.RefinementCtx): void {
  const actors = new Set(project.candidate.actors.map(actor => actor.id));
  let invalid = false;
  const issue = (path: (string | number)[], message: string) => {
    invalid = true;
    context.addIssue({ code: 'custom', path, message });
  };
  const presence = createFieldPresenceReader(project);
  project.timeline.forEach((record, index) => {
    for (const [rowIndex, row] of (record.damage?.facts ?? []).entries()) {
      if (row.subject.kind === 'actor') {
        if (!actors.has(row.subject.id)) issue(['timeline', index, 'damage', 'facts', rowIndex], '命中覆盖引用的队员不存在。');
      }
      if (row.subject.kind === 'target' && row.subject.id !== 'target') issue(['timeline', index, 'damage', 'facts', rowIndex], '命中目标不存在。');
    }
    if (invalid || record.kind !== 'damage') return;
    const active = [...actors].filter(actor => presence(actor, record.timeMs, record.order, false, record.damage?.facts)?.value === true);
    if (active.length > 1) issue(['timeline', index, 'damage'], '命中覆盖与切人记录合并后不能有多位队员站场。');
  });
}

// --- Scenes & field hits ---
const sceneAttributeScopes = {
  'attribute.reaction.electro-charged.rangeBonus': 'hit',
  'attribute.actorEndureDelta': 'actor',
} as const;
const sceneAttributeIds = Object.keys(sceneAttributeScopes) as (keyof typeof sceneAttributeScopes)[];

export function sceneAttributeReferences(buffs: readonly { modifiers: readonly { target: string }[] }[]) {
  const targets = new Set(buffs.flatMap(buff => buff.modifiers.map(modifier => modifier.target)));
  return sceneAttributeIds.filter(id => targets.has(id)).map(id => ({ namespace: 'builtin', id }));
}

const sceneTarget = z.enum([
  'attribute.flatAttack', 'attribute.flatDefense', 'attribute.hpPercent', 'attribute.critRate', 'attribute.critDamage',
  'attribute.physicalBonus', 'attribute.pyroBonus', 'attribute.hydroBonus', 'attribute.cryoBonus', 'attribute.electroBonus', 'attribute.anemoBonus',
  'attribute.geoBonus', 'attribute.dendroBonus', 'attribute.healingBonus', 'attribute.energyRecharge', 'attribute.shieldStrength', 'attribute.elementalMastery',
  'attribute.attackPercent', 'attribute.defensePercent', 'attribute.damageBonus',
  'attribute.reaction.lunar.damageBonus', 'attribute.reaction.stellar-swirl.damageBonus', 'attribute.reaction.transformative.damageBonus',
  ...sceneAttributeIds,
  'target.resistance.physical', 'target.resistance.pyro', 'target.resistance.hydro', 'target.resistance.electro', 'target.resistance.cryo',
  'target.resistance.geo', 'target.resistance.anemo', 'target.resistance.dendro',
]);
const sceneModifier = z.object({ target: sceneTarget, value: buffExpressionSchema }).strict();
const sceneHitFields = {
  systemValue: z.literal('ElementLevelCo'),
  multiplier: z.number().finite().positive(),
  trigger: idSchema,
  radius: z.number().finite().positive().optional(),
  cooldownMs: millisecondsSchema.positive().optional(),
  delayMs: millisecondsSchema.positive().optional(),
  element: z.enum(elements).optional(),
  sourceRefs: z.array(z.string().min(1).max(500)).min(1).max(8),
};
const sceneHitDefinitionSchema = z.union([
  z.object({ ...sceneHitFields, recipient: z.literal('enemy'), trueDamage: z.literal(true) }).strict(),
  z.object({ ...sceneHitFields, recipient: z.enum(['enemy', 'character']), settlement: z.literal('unverified') }).strict(),
]);

const sceneHitRequestSchema = z.object({
  scene: definitionRefSchema.extend({ namespace: z.literal('builtin'), id: idSchema.startsWith('scene.field.') }).strict(),
  elementLevelCo: z.number().finite().nonnegative().nullable(),
  triggered: z.boolean().nullable(),
  targetHit: z.boolean().nullable(),
}).strict();

export const sceneDefinitionSchema = definitionRefSchema.extend({
  name: idSchema, group: z.enum(['attack-food', 'defense-food', 'potion', 'field']), durationMs: millisecondsSchema.nullable(),
  facts: characterMetadataSchema.shape.facts, formulas: characterMetadataSchema.shape.formulas,
  buffs: z.array(z.object({
    id: idSchema, recipient: z.enum(['team', 'owner', 'target']), condition: buffExpressionSchema.optional(),
    trigger: z.object({ kind: z.literal('event'), selector: calculationEventSelectorSchema, cooldownMs: millisecondsSchema.positive().optional() }).strict().optional(),
    lifetime: z.object({ kind: z.literal('interval'), durationMs: millisecondsSchema.positive(), phase: z.literal('after') }).strict().optional(),
    stacking: z.object({ maxStacks: z.number().int().min(1).max(100) }).strict().optional(),
    appliesTo: calculationHitSelectorSchema.optional(), modifiers: z.array(sceneModifier).min(1).max(8),
  }).strict()).max(8),
  hits: z.array(sceneHitDefinitionSchema).length(1).optional(),
  dependencies: z.object({
    attributes: z.array(attributeDefinitionSchema).min(1).max(sceneAttributeIds.length),
    sources: z.array(calculationSourceSchema).max(8).default([]),
  }).strict().optional(),
}).strict().superRefine((scene, ctx) => {
  if (scene.namespace !== 'builtin' || !scene.id.startsWith('scene.') || scene.durationMs === 0) ctx.addIssue({ code: 'custom', message: '场景定义无效。' });
  if ((!scene.buffs.length && !scene.hits) || (scene.hits && (scene.group !== 'field' || !scene.id.startsWith('scene.field.')))) {
    ctx.addIssue({ code: 'custom', message: '场景须包含增益或已确认的场地冲击。' });
  }
  if (scene.dependencies) {
    const { attributes, sources } = scene.dependencies;
    const required = new Set(sceneAttributeReferences(scene.buffs).map(definitionKey));
    for (const [index, attribute] of attributes.entries()) {
      const id = attribute.identity.id as keyof typeof sceneAttributeScopes;
      if (!required.delete(definitionKey(attribute.identity)) || attribute.scope !== sceneAttributeScopes[id]
        || attribute.type.kind !== 'quantity' || attribute.type.unit !== 'scalar' || attribute.base.kind !== 'constant') {
        ctx.addIssue({ code: 'custom', path: ['dependencies', 'attributes', index], message: '场景属性快照的目标、修订或定义无效。' });
      }
    }
    if (required.size) ctx.addIssue({ code: 'custom', path: ['dependencies', 'attributes'], message: '场景缺少所需的属性快照。' });
    if (sources.length) {
      const sourceIds = new Set(attributes.flatMap(attribute => attribute.sources));
      if (!sources.every(source => sourceIds.delete(source.id)) || sourceIds.size) {
        ctx.addIssue({ code: 'custom', path: ['dependencies', 'sources'], message: '场景来源快照缺失、重复或未被引用。' });
      }
    }
  }
  for (const key of Object.keys(scene.facts ?? {})) if (key === scene.id || Object.hasOwn(commonCombatFacts, key)) {
    ctx.addIssue({ code: 'custom', path: ['facts', key], message: '场景事实与已有定义重名。' });
  }
  function checkFacts(value: z.infer<typeof buffExpressionSchema>) {
    if (typeof value === 'number') return;
    if ('call' in value) Object.values(value.inputs).forEach(checkFacts);
    if ('fact' in value && !Object.hasOwn(commonCombatFacts, value.fact) && !Object.hasOwn(scene.facts ?? {}, value.fact)) {
      ctx.addIssue({ code: 'custom', message: '场景使用了未声明的战斗事实。' });
    }
  }
  const ids = new Set<string>();
  for (const buff of scene.buffs) {
    if (!!buff.trigger !== !!buff.lifetime || buff.trigger && buff.recipient === 'owner' && buff.trigger.selector.actor !== 'owner') {
      ctx.addIssue({ code: 'custom', message: '限时场地增益须对应触发时长及受益者。' });
    }
    if (!buff.id.startsWith(scene.id + '.') || ids.has(buff.id)) ctx.addIssue({ code: 'custom', message: '场景增益标识冲突。' });
    ids.add(buff.id);
    if (buff.condition !== undefined) checkFacts(buff.condition);
    for (const modifier of buff.modifiers) {
      checkFacts(modifier.value);
      if (modifier.target.startsWith('target.') !== (buff.recipient === 'target')) ctx.addIssue({ code: 'custom', message: '场景增益受益者与目标属性不符。' });
      const unit = modifier.target === 'attribute.flatAttack' ? 'attack' : modifier.target === 'attribute.flatDefense' ? 'defense' : modifier.target === 'attribute.elementalMastery' ? 'elementalMastery' : 'scalar';
      const literalUnit = typeof modifier.value === 'number' ? 'scalar' : 'amount' in modifier.value ? modifier.value.unit : undefined;
      if (literalUnit !== undefined && literalUnit !== unit) ctx.addIssue({ code: 'custom', message: '场景增益数值单位不符。' });
    }
  }
});
export const sceneSelectionsSchema = z.array(z.object({ definition: sceneDefinitionSchema, startMs: millisecondsSchema, endMs: millisecondsSchema }).strict()).max(16)
  .superRefine((entries, ctx) => {
    for (const [i, entry] of entries.entries()) {
      if (entry.endMs <= entry.startMs || entry.definition.durationMs !== null && entry.endMs - entry.startMs > entry.definition.durationMs) {
        ctx.addIssue({ code: 'custom', path: [i, 'endMs'], message: '场景效果时间超出有效范围。' });
      }
      if (entries.slice(0, i).some(other => other.definition.group === entry.definition.group && other.endMs > entry.startMs && entry.endMs > other.startMs
        && !(entry.definition.group === 'field' && entry.definition.id !== other.definition.id && sceneDomain(entry.definition.id) === sceneDomain(other.definition.id)))) {
        ctx.addIssue({ code: 'custom', path: [i], message: '同类场景效果的有效区间重叠。' });
      }
    }
  });
export type SceneDefinition = z.infer<typeof sceneDefinitionSchema>;
export type SceneSelection = z.infer<typeof sceneSelectionsSchema>[number];
export type SceneHitRequest = z.infer<typeof sceneHitRequestSchema>;

function sceneDomain(id: string) { return id.replace(/\.\d+$/, ''); }

export function matchingSceneHits(selections: readonly SceneSelection[] | undefined, scene: SceneHitRequest['scene']) {
  return (selections ?? []).filter(entry => entry.definition.hits?.length && definitionKey(entry.definition) === definitionKey(scene));
}

export function sceneHitInInterval(selection: SceneSelection, timeMs: number) {
  const hit = selection.definition.hits?.[0];
  return !!hit && timeMs - (hit.delayMs ?? 0) >= selection.startMs && timeMs < selection.endMs;
}

// --- Timeline project ---
const timelineRecordSchema = z.object({
  id: idSchema, timeMs: millisecondsSchema, order: z.number().int().nonnegative(), actor: idSchema,
  kind: z.enum(['action', 'damage', 'capture', 'state-change']), definition: idSchema.optional(), skillId: idSchema.optional(), damage: damageRequestSchema.optional(),
  actionVariant: idSchema.optional(), actionKind: actionKindSchema.optional(),
  durationOverrideMs: millisecondsSchema.optional(), holdDurationMs: millisecondsSchema.optional(), timingSource: timingSourceSchema.optional(),
  provenance: recordProvenanceSchema.optional(), derivedFrom: derivedFromSchema.optional(),
  timeOverrideMs: millisecondsSchema.optional(),
  reactionEvent: projectReactionSchema.optional(), sceneHit: sceneHitRequestSchema.optional(), actionId: idSchema.optional(), captureFacts: hitFactsSchema.optional(),
  particleSource: idSchema.optional(),
  particleEffect: idSchema.optional(),
  derivedParticle: z.object({
    element: z.enum([...elements, 'clear']),
    countMin: finiteSchema.nonnegative().max(100),
    countMax: finiteSchema.nonnegative().max(100),
    expectedCount: finiteSchema.nonnegative().max(100),
    spawnMs: millisecondsSchema,
    sourceKind: z.enum(['cast', 'hit', 'tick', 'reaction', 'passive']),
    effect: idSchema.optional(),
  }).strict().optional(),
  observedReaction: z.enum(['quicken', 'freeze', 'crystallize', 'lunar-bloom', 'stellar-conduct']).optional(),
  crystalElement: z.enum(['pyro', 'hydro', 'electro', 'cryo']).optional(),
  aura: auraObservationSchema.optional(),
  fieldSwitch: z.object({ crit: damageRequestSchema.shape.crit.optional(), reaction: damageRequestSchema.shape.reaction.optional() }).strict().optional(),
  facts: z.record(idSchema, calculationFactSchema).optional(), sourceEventIds: z.array(idSchema).max(1000).optional(),
}).strict();

const projectFields = z.object({
  seed: z.number().int().min(0).max(4294967295).optional(),
  calculationProfile: z.enum(['direct', 'dependency']).optional(), id: idSchema, name: idSchema.optional(),
  candidate: z.object({
    id: idSchema,
    actors: z.array(z.object({
      id: idSchema, name: idSchema.optional(), character: idSchema.optional(), weapon: idSchema.optional(), element: z.enum(elements).optional(),
      inputs: z.record(idSchema, quantitySchema), build: buildSchema.optional(),
      accountSnapshot: z.object({
        accountId: idSchema, characterId: idSchema, weapon: z.string().max(160),
        artifacts: z.array(z.object({ id: idSchema, name: idSchema, slot: z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']), attack: z.number().finite().nonnegative() }).strict()).max(5),
      }).strict().optional(),
    }).strict()).max(100),
  }).strict(),
  effectRevisions: z.array(z.object({ instanceId: z.string().min(1).max(2000), disabled: z.boolean(), value: quantitySchema.optional() }).strict()).max(10000).optional(),
  conditions: z.record(idSchema, z.boolean().nullable()),
  sceneEffects: sceneSelectionsSchema.optional(),
  combatBaseline: combatBaselineSchema.optional(),
  stateOverrides: z.array(stateOverrideSchema).max(10000).optional(),
  buffs: z.array(timelineBuffSchema).max(10000).optional(),
  reactionRules: calculationBundleSchema.optional(),
  actorActions: z.array(z.object({
    actorId: idSchema,
    actions: characterActionsDefinitionSchema,
  }).strict()).max(100).optional(),
  timing: projectTimingSchema.optional(),
  enemy: enemySchema.optional(),
  enemySegments: z.array(enemySegmentSchema).max(1000).optional(),
  timeline: z.array(timelineRecordSchema).max(10000),
  objective: z.object({ damageIds: z.array(idSchema).optional() }).strict(),
}).strict();
const refineProject = (project: z.infer<typeof projectFields>, context: z.RefinementCtx) => {
  validateCombatStates(project, context);
  validateStateOverrides(project, context);
  for (const [index, record] of project.timeline.entries()) validateCombatObservations(record.kind, record.facts, context, ['timeline', index]);
  const captureActors = new Map(project.candidate.actors.map(actor => [actor.id, actor]));
  const captureRecords = new Map(project.timeline.map(record => [record.id, record]));
  const seenEnemySegmentIds = new Set<string>();
  const sortedEnemySegments = (project.enemySegments ?? [])
    .map((segment, index) => ({ segment, index }))
    .sort((a, b) => a.segment.startMs - b.segment.startMs || a.segment.endMs - b.segment.endMs);
  let lastEnemySegmentEnd = -1;
  for (const { segment, index } of sortedEnemySegments) {
    if (seenEnemySegmentIds.has(segment.id)) {
      context.addIssue({ code: 'custom', path: ['enemySegments', index, 'id'], message: '怪物抗性区间标识重复。' });
    }
    seenEnemySegmentIds.add(segment.id);
    if (segment.startMs < lastEnemySegmentEnd) {
      context.addIssue({ code: 'custom', path: ['enemySegments', index], message: '怪物抗性区间不能重叠。' });
    }
    lastEnemySegmentEnd = Math.max(lastEnemySegmentEnd, segment.endMs);
  }
  const seenBuffIds = new Set<string>();
  for (const [index, interval] of (project.buffs ?? []).entries()) {
    if (seenBuffIds.has(interval.id)) {
      context.addIssue({ code: 'custom', path: ['buffs', index, 'id'], message: '增益区间标识重复。' });
    }
    seenBuffIds.add(interval.id);
    if (!captureActors.has(interval.actorId)) {
      context.addIssue({ code: 'custom', path: ['buffs', index, 'actorId'], message: '增益区间引用的持有者队员不存在。' });
    }
    if (interval.recipientId !== undefined && !captureActors.has(interval.recipientId)) {
      context.addIssue({ code: 'custom', path: ['buffs', index, 'recipientId'], message: '增益区间引用的受益队员不存在。' });
    }
    if (interval.parentId !== undefined && !captureRecords.has(interval.parentId)) {
      context.addIssue({ code: 'custom', path: ['buffs', index, 'parentId'], message: '增益区间引用的父记录不存在。' });
    }
  }
  const seenDerivedKeys = new Set<string>();
  const actorActions = new Map((project.actorActions ?? []).map(entry => [entry.actorId, entry]));
  if (actorActions.size !== (project.actorActions?.length ?? 0)) {
    context.addIssue({ code: 'custom', path: ['actorActions'], message: '同一队员只能配置一份动作定义。' });
  }
  for (const [index, entry] of (project.actorActions ?? []).entries()) {
    const build = captureActors.get(entry.actorId)?.build;
    if (!build || definitionKey(build.character) !== definitionKey(entry.actions.character)) {
      context.addIssue({ code: 'custom', path: ['actorActions', index], message: '动作定义必须属于队员的当前角色快照。' });
    }
  }
  project.timeline.forEach((record, index) => {
    if (record.particleEffect && !record.particleSource) context.addIssue({ code: 'custom', path: ['timeline', index, 'particleEffect'], message: '微粒效果须引用来源记录。' });
    if (record.crystalElement && record.observedReaction !== 'crystallize') context.addIssue({ code: 'custom', path: ['timeline', index, 'crystalElement'], message: '结晶元素须与结晶反应一同记录。' });
    if (record.observedReaction && (record.kind !== 'state-change' || !captureActors.get(record.actor)?.build || record.particleSource || record.aura || record.fieldSwitch)) {
      context.addIssue({ code: 'custom', path: ['timeline', index, 'observedReaction'], message: '无独立伤害的反应须记录在触发者的独立状态事件。' });
    }
    if (record.fieldSwitch && record.kind !== 'state-change') context.addIssue({ code: 'custom', path: ['timeline', index, 'fieldSwitch'], message: '换人须记录为独立状态事件。' });
    for (const [key, unit] of Object.entries({ currentEnergy: 'energy', energySpent: 'energy', skillCooldownMs: 'milliseconds', skillCooldownRemaining: 'milliseconds' })) {
      const value = record.facts?.[key]?.value;
      if (value && (value.kind !== 'quantity' || value.unit !== unit || value.value < 0 || unit === 'milliseconds' && !Number.isSafeInteger(value.value))) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'facts', key], message: '能量和冷却须使用对应单位及非负数值。' });
      }
    }
    if (record.aura && (record.kind !== 'state-change' || !captureActors.get(record.actor)?.build)) context.addIssue({ code: 'custom', path: ['timeline', index, 'aura'], message: '元素附着须记录在受影响队员的状态事件中。' });
    if (record.particleSource) {
      const source = captureRecords.get(record.particleSource);
      if (record.kind !== 'state-change' || !source || source.kind !== 'damage' && !source.observedReaction || !record.sourceEventIds?.includes(source.id)
        || source.timeMs > record.timeMs || source.timeMs === record.timeMs && source.order >= record.order) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'particleSource'], message: '拾取微粒须引用此前的产球命中。' });
      }
    }
    if (record.derivedParticle) {
      if (
        record.kind !== 'state-change'
        || record.particleSource
        || record.aura
        || record.fieldSwitch
        || record.observedReaction
        || record.derivedParticle.countMax < record.derivedParticle.countMin
      ) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'derivedParticle'], message: '微粒拾取须为独立状态事件，且上限不得小于下限。' });
      }
    }
    const sources = record.sourceEventIds ?? [];
    if (new Set(sources).size !== sources.length || sources.some(id => id === record.id || !captureRecords.has(id))) {
      context.addIssue({ code: 'custom', path: ['timeline', index, 'sourceEventIds'], message: '来源事件须引用当前项目的不同记录。' });
    }
    if (
      record.reactionEvent
      && (record.kind !== 'damage'
        || record.damage
        || record.reactionEvent.triggerActorId && !captureActors.has(record.reactionEvent.triggerActorId)
        || record.reactionEvent.contributors.some(({ actorId }) => !captureActors.has(actorId)))
    ) {
      context.addIssue({ code: 'custom', path: ['timeline', index, 'reactionEvent'], message: '反应伤害须明确引用项目队员，并单独记录。' });
    }
    if (record.sceneHit && (record.kind !== 'damage' || record.damage || record.reactionEvent || record.skillId || record.actionId
      || record.facts || record.sourceEventIds?.length || !captureActors.has(record.actor))) {
      context.addIssue({ code: 'custom', path: ['timeline', index, 'sceneHit'], message: '场景冲击须使用独立伤害记录及自身条件。' });
    }
    if (record.derivedFrom) {
      const parentId = record.derivedFrom.actionRecordId;
      if (parentId === record.id || !captureRecords.has(parentId)) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'derivedFrom', 'actionRecordId'], message: '派生来源须引用当前项目中已存在的动作记录。' });
      }
      const key = derivedSourceKey(record.derivedFrom);
      if (seenDerivedKeys.has(key)) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'derivedFrom'], message: '同一动作来源槽位不能重复派生多条记录。' });
      }
      seenDerivedKeys.add(key);
    }
    if (record.actionId !== undefined) {
      const action = actorActions.get(record.actor)?.actions.actions.find(action => action.id === record.actionId);
      const matchesHit = record.damage && (
        action?.hits.some(hit => hit.hitId === record.damage!.hit.hitId)
        || Object.values(action?.variants ?? {}).some(variant =>
          variant.hits?.some(hit => hit.hitId === record.damage!.hit.hitId)
          || variant.summonCadence?.hitId === record.damage!.hit.hitId
          || variant.summonCadences?.some(cadence => cadence.hitId === record.damage!.hit.hitId),
        )
        || action?.summonCadence?.hitId === record.damage!.hit.hitId
        || action?.summonCadences?.some(cadence => cadence.hitId === record.damage!.hit.hitId)
      );
      if (!action || !(record.kind === 'damage' ? matchesHit : record.kind !== 'capture' && (record.skillId ?? null) === action.skillId)) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'actionId'], message: '动作必须引用该队员定义的技能、命中或独立事件。' });
      }
    }
    if (record.captureFacts && record.kind !== 'capture' && !(record.kind === 'action' && record.skillId)) {
      context.addIssue({ code: 'custom', path: ['timeline', index, 'captureFacts'], message: '捕获时的条件须附在属性捕获点或技能施放记录上。' });
    }
    for (const row of record.damage?.facts ?? record.reactionEvent?.facts ?? record.captureFacts ?? []) {
      if (row.subject.kind === 'actor' && !captureActors.has(row.subject.id) || row.subject.kind === 'target' && row.subject.id !== 'target') {
        context.addIssue({ code: 'custom', path: ['timeline', index, ...record.captureFacts ? ['captureFacts'] : [record.damage ? 'damage' : 'reactionEvent', 'facts']], message: '条件引用了不存在的队员或目标。' });
      }
    }
    if (record.damage) {
      const build = captureActors.get(record.actor)?.build;
      const found = findBuildHit(build, record.damage.hit);
      if (record.damage.hitOrdinal !== undefined && record.damage.hitOrdinal > (found?.hit.selection?.repetitions ?? 0)) {
        context.addIssue({ code: 'custom', path: ['timeline', index, 'damage', 'hitOrdinal'], message: '命中序号须在所选单击的重复次数内。' });
      }
      if (found && build) {
        const partyBuilds = project.candidate.actors.flatMap(actor => actor.build ? [actor.build] : []);
        const eventFacts = subjectFacts(record.damage.facts, { kind: 'event' }) ?? {};
        for (const message of hitEventFactIssues(found.entity, found.talent, eventFacts, build.constellation, partyBuilds)) {
          context.addIssue({ code: 'custom', path: ['timeline', index, 'damage', 'facts'], message });
        }
      }
      if (record.kind !== 'damage' || !found) {
        context.addIssue({ code: 'custom', message: '伤害必须引用当前角色快照中的技能和命中，所选输出须存在。', path: ['timeline', index, 'damage'] });
      }
    }
    if (record.skillId !== undefined && (record.kind === 'damage' || !captureActors.get(record.actor)?.build?.character.talents.some(talent => talent.id === record.skillId))) {
      context.addIssue({ code: 'custom', message: '记录的技能引用必须属于当前队员快照。', path: ['timeline', index, 'skillId'] });
    }
    if (record.kind === 'capture' && (!record.skillId || record.damage !== undefined)) {
      context.addIssue({ code: 'custom', message: '独立捕获点须指定所属技能且不包含伤害。', path: ['timeline', index] });
    }
    const capture = record.damage?.capture;
    if (!capture) return;
    const hit = findCharacterHit(captureActors.get(record.actor)?.build?.character, record.damage?.hit)?.hit;
    const path = ['timeline', index, 'damage', 'capture'];
    const issue = (message: string) => context.addIssue({ code: 'custom', message, path });
    if (!hit?.snapshot) {
      issue('此命中未声明属性捕获规则，不能附加捕获引用。');
      return;
    }
    if (capture.recordId === null) return;
    const source = captureRecords.get(capture.recordId);
    if (hit.snapshot.sourceKind === 'capture-only' && source?.kind !== 'capture') {
      issue('此命中的实际快照时刻必须使用单独记录的属性捕获点。');
      return;
    }
    if (hit.snapshot.sourceKind === 'action-or-capture' && source?.kind !== 'capture' && source?.kind !== 'action') {
      issue('此命中的捕获来源须是对应技能施放或单独记录的属性捕获点。');
      return;
    }
    const skillId = source?.kind === 'damage' ? findCharacterHit(captureActors.get(source.actor)?.build?.character, source.damage?.hit)?.talent.id : source?.skillId;
    if (!source || source.actor !== record.actor || skillId !== hit.snapshot.sourceSkillId) {
      issue('捕获来源必须是同一队员快照中指定技能的明确记录。');
      return;
    }
    if (source.timeMs > record.timeMs || (source.timeMs === record.timeMs && (source.order > record.order
      || (source.order === record.order && (source.id !== record.id || capture.phase === 'after'))))) {
      issue('捕获来源须在命中之前；同刻依赖必须提供明确顺序。');
    }
  });
  project.candidate.actors.forEach((actor, index) => {
    const snapshot = actor.accountSnapshot;
    if (!snapshot || actor.build) return;
    const slots = new Set<string>();
    const ids = new Set<string>();
    snapshot.artifacts.forEach((artifact, artifactIndex) => {
      const key = artifact.id;
      if (ids.has(key) || slots.has(artifact.slot)) {
        context.addIssue({ code: 'custom', message: '实物圣遗物不能重复占用，同一角色每个部位只能装备一件。', path: ['candidate', 'actors', index, 'accountSnapshot', 'artifacts', artifactIndex] });
      }
      ids.add(key);
      slots.add(artifact.slot);
    });
  });
};
export const projectSchema = projectFields.superRefine(refineProject);

const projectFieldsFast = projectFields.extend({
  candidate: z.object({
    id: idSchema,
    actors: z.array(z.object({
      id: idSchema,
      name: idSchema.optional(),
      character: idSchema.optional(),
      weapon: idSchema.optional(),
      element: z.enum(elements).optional(),
      inputs: z.record(idSchema, quantitySchema),
      build: z.any().optional(),
      accountSnapshot: z.object({
        accountId: idSchema,
        characterId: idSchema,
        weapon: z.string().max(160),
        artifacts: z.array(z.object({
          id: idSchema,
          name: idSchema,
          slot: z.enum(['flower', 'plume', 'sands', 'goblet', 'circlet']),
          attack: z.number().finite().nonnegative(),
        }).strict()).max(5),
      }).strict().optional(),
    }).strict()).max(100),
  }).strict(),
  reactionRules: z.any().optional(),
  actorActions: z.array(z.object({
    actorId: idSchema,
    actions: z.any(),
  }).strict()).max(100).optional(),
}).strict();
const projectSchemaFast = projectFieldsFast.superRefine((project, context) =>
  refineProject(project as z.infer<typeof projectFields>, context),
);

/**
 * Fast-path project validation for timeline/buff/state edits where immutable heavy subtrees
 * (`actor.build`, `actorActions[].actions`, `reactionRules`) are strictly referentially unchanged
 * from an already-validated `previous` project snapshot. Falls back to full `projectSchema.safeParse`.
 */
export function safeParseProjectEdit(previous: Project, draft: Project) {
  if (draft.reactionRules !== previous.reactionRules) {
    return projectSchema.safeParse(draft);
  }
  const prevBuilds = new Set<unknown>(previous.candidate.actors.map(actor => actor.build).filter(Boolean));
  for (const actor of draft.candidate.actors) {
    if (actor.build !== undefined && !prevBuilds.has(actor.build)) {
      return projectSchema.safeParse(draft);
    }
  }
  const prevActions = new Set<unknown>((previous.actorActions ?? []).map(entry => entry.actions));
  for (const entry of draft.actorActions ?? []) {
    if (!prevActions.has(entry.actions)) {
      return projectSchema.safeParse(draft);
    }
  }
  return projectSchemaFast.safeParse(draft) as ReturnType<typeof projectSchema.safeParse>;
}
export type Project = z.infer<typeof projectSchema>;
export interface Diagnostic {
  code: 'invalid-input' | 'missing-reference' | 'duplicate-id' | 'cycle' | 'unit' | 'unknown' | 'unsupported' | 'arithmetic' | 'budget' | 'stale-revision';
  path: string;
  message: string;
}

// --- Standalone damage calculator document ---
export const damageCalculatorSchema = z.object({
  kind: z.literal('damage-calculator'),
  team: z.object({ id: idSchema, name: z.string().trim().min(1).max(160) }).strict().optional(),
  project: projectSchema,
  baseline: projectSchema.optional(),
  actorId: idSchema,
  recordId: idSchema.optional(),
}).strict().superRefine((document, context) => {
  if (!document.project.candidate.actors.some(actor => actor.id === document.actorId && actor.build)) {
    context.addIssue({ code: 'custom', message: '计算器选定队员的配装缺失。' });
  }
  if (document.recordId && !document.project.timeline.some(record => record.id === document.recordId && record.kind === 'damage')) {
    context.addIssue({ code: 'custom', message: '计算器选定命中不存在。' });
  }
});
export type DamageCalculatorDocument = z.infer<typeof damageCalculatorSchema>;

// --- Timeline snippets ---
const timelineSnippetActorSchema = z.object({
  actorId: idSchema,
  characterId: idSchema,
  name: z.string().min(1).max(80),
}).strict();

export const timelineSnippetSchema = z.object({
  id: idSchema,
  accountId: idSchema,
  name: z.string().trim().min(1).max(60),
  createdAt: z.number().int().nonnegative(),
  durationMs: millisecondsSchema,
  actors: z.array(timelineSnippetActorSchema).max(100),
  records: z.array(timelineRecordSchema).max(5000),
  buffs: z.array(timelineBuffSchema).max(2000).optional(),
  stateOverrides: z.array(stateOverrideSchema).max(2000).optional(),
  objectiveSelectedIds: z.array(idSchema).max(5000),
}).strict();
export type TimelineSnippet = z.infer<typeof timelineSnippetSchema>;
