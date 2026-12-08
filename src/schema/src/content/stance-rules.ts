import { z } from 'zod';
import { calculationEventSelectorSchema } from '../calculation/event';
import { finiteSchema, idSchema, millisecondsSchema } from '../common/values';
import { elements } from './stats';

const rank = z.number().int().min(0).max(6);
const nonnegative = finiteSchema.nonnegative();
const ranked = z.union([nonnegative, z.object({
  base: nonnegative, constellation: rank, upgraded: nonnegative,
}).strict()]);
const ids = z.array(idSchema).min(1).max(64);
const amount = z.union([
  ranked,
  z.object({ pool: idSchema, factor: nonnegative.optional() }).strict(),
  z.object({ observation: idSchema, magnitude: z.literal(true).optional(), fallbackPool: idSchema.optional() }).strict(),
  z.object({ actionDuration: z.literal(true) }).strict(),
]);
const guard = z.object({
  active: ids.optional(), inactive: ids.optional(), full: idSchema.optional(),
  minimum: z.object({ pool: idSchema, value: nonnegative }).strict().optional(),
  ascension: rank.optional(), constellation: rank.optional(), maxConstellation: rank.optional(),
  otherElements: z.object({ elements: z.array(z.enum(elements)).min(1).max(7), count: z.number().int().min(1).max(3) }).strict().optional(),
  offField: z.literal(true).optional(),
}).strict();
const form = z.object({ actions: ids.optional(), variants: ids.optional(), exclude: z.literal(true).optional() }).strict()
  .refine(value => value.actions || value.variants, '动作筛选需声明动作或变体。');
const window = z.object({ pool: idSchema, durationMs: ranked }).strict();
const update = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set'), pool: idSchema, amount, durationMs: amount.optional() }).strict(),
  z.object({ op: z.literal('gain'), pool: idSchema, amount }).strict(),
  z.object({ op: z.literal('spend'), pool: idSchema, amount, convertTo: idSchema.optional() }).strict(),
  z.object({ op: z.literal('clear'), pool: idSchema }).strict(),
  z.object({ op: z.literal('toggle'), pool: idSchema }).strict(),
  z.object({ op: z.literal('layer'), pool: idSchema }).strict(),
  z.object({ op: z.literal('refresh'), pool: idSchema, durationMs: ranked }).strict(),
  z.object({ op: z.literal('startClock'), clock: idSchema }).strict(),
  z.object({ op: z.literal('delayClock'), clock: idSchema, amount }).strict(),
  z.object({ op: z.literal('observe'), fact: idSchema }).strict(),
]);
const step = z.object({ when: guard.optional(), updates: z.array(update).min(1).max(48) }).strict();
const selector = z.union([calculationEventSelectorSchema, z.array(calculationEventSelectorSchema).min(1).max(16)]);
const transition = step.extend({
  selector, form: form.optional(), delayMs: millisecondsSchema.optional(),
  landed: z.literal(true).optional(),
}).strict();

/** Bounded resources, independent layers and repeating clocks are local to one equipped build. */
export const stanceRulesSchema = z.object({
  pools: z.record(idSchema, z.object({
    capacity: ranked, gainFactor: ranked.optional(), onGainWindow: window.optional(),
    layerDurationMs: millisecondsSchema.positive().optional(), clearOnExpiry: ids.optional(),
  }).strict()),
  clocks: z.record(idSchema, z.object({
    whileActive: idSchema, intervalMs: finiteSchema.min(1).max(3600000), steps: z.array(step).min(1).max(32),
  }).strict()).optional(),
  transitions: z.array(transition).min(1).max(128),
  outputs: z.array(z.object({
    fact: idSchema, scope: z.enum(['owner','other-members','event','standard-target']),
    type: z.enum(['boolean','count','scalar']), pool: idSchema.optional(), when: guard.optional(),
    selector: selector.optional(), onElapsedDepletion: idSchema.optional(), omitInactive: z.literal(true).optional(),
    remainingSteps: z.object({ window: idSchema, stepMs: millisecondsSchema.positive(), steps: z.number().int().positive() }).strict().optional(),
  }).strict()).min(1).max(128),
}).strict().superRefine((rules, validation) => {
  const pools = new Set(Object.keys(rules.pools)), clocks = new Set(Object.keys(rules.clocks ?? {}));
  if (!pools.size || pools.size > 128 || clocks.size > 32) validation.addIssue({ code: 'custom', message: '姿态定义需要 1–128 个资源池，最多 32 个节拍。' });
  const check = (key: string | undefined, keys = pools) => {
    if (key !== undefined && !keys.has(key)) validation.addIssue({ code: 'custom', message: '姿态资源或节拍引用不存在：' + key });
  };
  function checkGuard(value?: z.infer<typeof guard>) {
    for (const key of [...value?.active ?? [], ...value?.inactive ?? [], value?.minimum?.pool, value?.full]) check(key);
  }
  for (const pool of Object.values(rules.pools)) {
    check(pool.onGainWindow?.pool);
    for (const key of pool.clearOnExpiry ?? []) check(key);
    if (pool.layerDurationMs) {
      const caps = typeof pool.capacity === 'number' ? [pool.capacity] : [pool.capacity.base, pool.capacity.upgraded];
      if (caps.some(cap => !Number.isInteger(cap) || cap < 1 || cap > 1000)) validation.addIssue({ code: 'custom', message: '独立层数容量必须是 1–1000 的整数。' });
    }
  }
  for (const clock of Object.values(rules.clocks ?? {})) check(clock.whileActive);
  for (const s of [...rules.transitions, ...Object.values(rules.clocks ?? {}).flatMap(clock => clock.steps)]) {
    checkGuard(s.when);
    for (const u of s.updates) {
      if ('pool' in u) check(u.pool);
      if ('clock' in u) check(u.clock, clocks);
      if (u.op === 'spend') {
        check(u.convertTo);
        if (u.convertTo && rules.pools[u.convertTo]?.layerDurationMs) validation.addIssue({ code: 'custom', message: '资源消耗转化须写入普通数量池。' });
      }
      if (u.op === 'layer' && !rules.pools[u.pool]?.layerDurationMs) validation.addIssue({ code: 'custom', message: '独立层数需声明持续时间。' });
      if ('pool' in u && rules.pools[u.pool]?.layerDurationMs && u.op !== 'layer' && u.op !== 'clear') {
        validation.addIssue({ code: 'custom', message: '独立层数只能逐层授予或整体清空。' });
      }
      for (const value of ['amount' in u ? u.amount : undefined, 'durationMs' in u ? u.durationMs : undefined]) {
        if (typeof value === 'object' && 'pool' in value) check(value.pool);
        if (typeof value === 'object' && 'fallbackPool' in value) check(value.fallbackPool);
      }
    }
  }
  for (const output of rules.outputs) {
    checkGuard(output.when); check(output.pool); check(output.onElapsedDepletion); check(output.remainingSteps?.window);
  }
});

type DeclaredFact = { scope: string; type: { kind: string; unit?: string } };

/** External action and variant IDs remain in the optional action definition. Owner talent and hit references are local. */
export function validateStanceBindings(
  rules: z.infer<typeof stanceRulesSchema>, talents: { id: string }[], hits: { id: string }[],
  factAt: (key: string) => DeclaredFact | null | undefined, validation: z.RefinementCtx,
) {
  const skillIds = new Set(talents.map(talent => talent.id)), hitIds = new Set(hits.map(hit => hit.id));
  function checkSelector(s: z.infer<typeof selector>, path: (string | number)[]) {
    for (const branch of Array.isArray(s) ? s : [s]) {
      if (branch.actor !== 'owner') continue;
      for (const id of branch.skillIds ?? []) if (!skillIds.has(id)) {
        validation.addIssue({ code: 'custom', path, message: '姿态规则引用不存在的本角色技能：' + id });
      }
      for (const id of branch.hitIds ?? []) if (!hitIds.has(id)) {
        validation.addIssue({ code: 'custom', path, message: '姿态规则引用不存在的本角色命中：' + id });
      }
    }
  }
  rules.transitions.forEach((entry, i) => checkSelector(entry.selector, ['stanceRules', 'transitions', i, 'selector']));
  rules.outputs.forEach((output, i) => {
    const path = ['stanceRules', 'outputs', i];
    if (output.selector) checkSelector(output.selector, [...path, 'selector']);
    const fact = factAt(output.fact);
    if (!fact) return;
    const scopes = output.scope === 'standard-target' ? ['target'] : output.scope === 'event' ? ['query','source-event'] : ['owner','recipient'];
    if (!scopes.includes(fact.scope) || (output.type === 'boolean' ? fact.type.kind !== 'boolean'
      : fact.type.kind !== 'quantity' || fact.type.unit !== output.type)) {
      validation.addIssue({ code: 'custom', path, message: '姿态输出与事实声明的作用域或类型不符：' + output.fact });
    }
  });
}
