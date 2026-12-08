import { z } from 'zod';
import { combatFactDeclaration } from '../calculation/buffs.mjs';
import { finiteSchema, idSchema, millisecondsSchema } from '../common/values';
import { elements } from './stats';

const rank = z.number().int().min(1).max(6);
const duration = millisecondsSchema.positive();
const reactionCharge = z.object({
  id: idSchema,
  kind: z.literal('reaction-charge'),
  sourceSkill: idSchema,
  castAvailabilityFact: idSchema.optional(),
  contactFact: idSchema.optional(),
  startDelayMs: millisecondsSchema,
  durationMs: duration,
  activityMs: duration,
  tickMs: duration,
  gain: finiteSchema.positive(),
  gainOverride: z.object({ constellation: rank, gain: finiteSchema.positive() }).strict().optional(),
  threshold: finiteSchema.positive(),
  releaseOnCast: z.object({ constellation: rank, cooldownMs: duration }).strict().optional(),
  releaseFact: idSchema,
  fps: z.number().int().min(1).max(240),
  channels: z.array(z.object({
    family: idSchema, teamElement: z.enum(elements), hit: idSchema, readyFact: idSchema,
    impactFrames: z.array(z.number().int().nonnegative().max(36000)).min(1).max(128),
  }).strict()).min(1).max(32),
}).strict();

const hitFollowup = z.object({
  id: idSchema,
  kind: z.literal('hit-followup'),
  contactFact: idSchema.optional(),
  modeFact: idSchema,
  reactionModes: z.array(z.object({
    reaction: idSchema, mode: idSchema, durationMs: duration, standardOnly: z.literal(true).optional(),
  }).strict()).max(32),
  window: z.object({ openHits: z.array(idSchema).min(1).max(128), durationMs: duration }).strict().optional(),
  triggers: z.array(z.object({
    hit: idSchema, requiresWindow: z.literal(true).optional(), constellation: rank.optional(),
    fallbackMode: idSchema.optional(), readyFact: idSchema.optional(), outputs: z.record(idSchema, idSchema),
  }).strict()).min(1).max(128),
}).strict();

export const followupRulesSchema = z.array(z.discriminatedUnion('kind', [reactionCharge, hitFollowup])).max(32);
type Rule = z.infer<typeof followupRulesSchema>[number];
type HitOwner = { hits?: { id: string }[] };

/** Entity-local references also work when the containing character is imported under a different ID. */
export function validateFollowupRules(character: {
  followupRules?: Rule[]; facts?: Parameters<typeof combatFactDeclaration>[0];
  talents: (HitOwner & { id: string })[]; passives: HitOwner[]; constellations: HitOwner[];
}, validation: z.RefinementCtx) {
  if (!character.followupRules?.length) return;
  if (new Set(character.followupRules.map(rule => rule.id)).size !== character.followupRules.length) {
    validation.addIssue({ code: 'custom', path: ['followupRules'], message: '追加命中规则标识重复。' });
  }
  const hits = new Set([...character.talents, ...character.passives, ...character.constellations].flatMap(t => t.hits?.map(h => h.id) ?? []));
  for (const [index, rule] of character.followupRules.entries()) {
    const issue = (message: string) => validation.addIssue({ code: 'custom', path: ['followupRules', index], message });
    const checkHit = (id: string) => { if (!hits.has(id)) issue('追加命中规则引用了未登记的命中：' + id); };
    const checkReady = (key: string) => {
      const fact = combatFactDeclaration(character.facts, key);
      if (fact?.scope !== 'query' || fact.type.kind !== 'boolean') issue('命中就绪条件须为已声明的布尔事件事实：' + key);
    };
    if (rule.contactFact) {
      const contact = combatFactDeclaration(character.facts, rule.contactFact);
      if (contact?.scope !== 'query' || contact.type.kind !== 'quantity' || contact.type.unit !== 'count') issue('命中目标数须引用事件计数。');
    }
    if (rule.kind === 'reaction-charge') {
      if (!character.talents.some(t => t.id === rule.sourceSkill)) issue('蓄能窗口引用的技能不存在。');
      if (rule.castAvailabilityFact && !combatFactDeclaration(character.facts, rule.castAvailabilityFact)) issue('施放可用性事实尚未声明。');
      if (new Set(rule.channels.map(c => c.family)).size !== rule.channels.length) issue('蓄能反应族重复。');
      for (const channel of rule.channels) { checkHit(channel.hit); checkReady(channel.readyFact); }
    } else {
      const mode = combatFactDeclaration(character.facts, rule.modeFact);
      if (mode?.scope !== 'owner' || mode.type.kind !== 'enum') { issue('追击形态须为持有者的枚举事实。'); continue; }
      const modes = new Set(mode.type.values);
      for (const reaction of rule.reactionModes) if (!modes.has(reaction.mode)) issue('触发反应指定的形态不存在。');
      rule.window?.openHits.forEach(checkHit);
      if (new Set(rule.triggers.map(t => t.hit)).size !== rule.triggers.length) issue('追加命中的触发段重复。');
      for (const trigger of rule.triggers) {
        checkHit(trigger.hit);
        if (trigger.readyFact) checkReady(trigger.readyFact);
        if (trigger.requiresWindow && !rule.window) issue('窗口内追击缺少启用窗口。');
        if (!Object.keys(trigger.outputs).length || Object.keys(trigger.outputs).some(key => !modes.has(key))
          || trigger.fallbackMode && !Object.hasOwn(trigger.outputs, trigger.fallbackMode)) issue('追击形态与输出映射无效。');
        Object.values(trigger.outputs).forEach(checkHit);
      }
    }
  }
}
