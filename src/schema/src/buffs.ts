import { z } from 'zod';
import { finiteSchema, idSchema, quantityUnitSchema, type DefinitionRef } from './primitives.ts';
import {
  sourceAttributeTimeSchema,
  teamCountSchema,
  type CalculationBinding,
  type CalculationHitSelector,
  type EffectDefinition,
} from './calculation.ts';

// --- Combat expression schema ---
const callExpressionSchema = z.object({
  call: idSchema,
  get inputs() { return z.record(idSchema, combatExpressionSchema); },
  output: idSchema.optional(),
}).strict();
export const combatExpressionSchema = z.union([
  finiteSchema,
  z.object({ amount: finiteSchema, unit: quantityUnitSchema }).strict(),
  z.object({ refinement: z.array(finiteSchema).length(5), unit: quantityUnitSchema }).strict(),
  z.object({
    stat: idSchema,
    actor: z.enum(['owner', 'recipient', 'contributor']).optional(),
    at: sourceAttributeTimeSchema.optional(),
    excludeCurrentEffect: z.literal(true).optional(),
    excludeExtraAttack: z.literal(true).optional(),
    excludeOwnerBuffs: z.array(idSchema).min(1).max(32).optional(),
    excludeNonConvertible: z.literal(true).optional(),
  }).strict()
    .refine(read => !read.excludeNonConvertible || ['elementalMastery', 'energyRecharge'].includes(read.stat), '排除不可转化来源只适用于精通和充能效率。')
    .refine(read => !read.excludeExtraAttack || read.stat === 'attack', '非额外攻击力须读取攻击力属性。'),
  z.object({ state: z.enum(['ascension', 'constellation', 'refinement']) }).strict(),
  z.object({ parameter: idSchema, skill: idSchema, unit: quantityUnitSchema.optional() }).strict(),
  z.object({ fact: idSchema, of: z.enum(['owner', 'recipient', 'event-actor']).optional(), at: z.enum(['source-event', 'last-observation', 'hit']).optional() }).strict(),
  z.object({
    teamStat: z.enum(['elementalMastery', 'energyCapacity']),
    aggregate: z.enum(['max', 'sum']),
    at: sourceAttributeTimeSchema.optional(),
    excludeNonConvertible: z.literal(true).optional(),
  }).strict()
    .refine(read => !read.excludeNonConvertible || read.teamStat === 'elementalMastery', '只有队伍元素精通可按转化来源筛选。'),
  z.object({ teamCount: teamCountSchema }).strict(),
  z.object({ teamRegion: idSchema, excludeOwner: z.literal(true).optional(), match: z.literal('exclude').optional() }).strict(),
  callExpressionSchema,
]);
type CombatExpression = z.infer<typeof combatExpressionSchema>;

// --- Common combat facts ---
type FactDeclaration = Omit<Extract<CalculationBinding, { kind: 'fact' }>, 'kind' | 'key'>;
export type FactDeclarations = Readonly<Record<string, FactDeclaration>>;

const actorFlag: FactDeclaration = { scope: 'owner', type: { kind: 'boolean' } };
const targetFlag: FactDeclaration = { scope: 'target', type: { kind: 'boolean' } };
// Kept local to avoid indirect type cycles through hit-bindings -> content.
const absorbedElements = ['pyro', 'hydro', 'electro', 'cryo'] as const;
export const partyInfusionFact = 'partyInfusion' as const;
export const partyInfusionElements = ['pyro', 'hydro', 'cryo'] as const;
export type PartyInfusionElement = typeof partyInfusionElements[number];

export const commonCombatFacts: Readonly<Record<string, FactDeclaration>> = Object.freeze({
  onField: actorFlag,
  shielded: actorFlag,
  incomingShieldElement: { scope: 'query', type: { kind: 'enum', values: ['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'] } },
  autumnPlatform: { scope: 'owner', type: { kind: 'enum', values: ['none', 'pyro', 'cryo'] } },
  nearbyEnemies: { scope: 'owner', type: { kind: 'quantity', unit: 'count' } },
  'deathmatch.enemiesAtUpdate': { scope: 'owner', type: { kind: 'quantity', unit: 'count' } },
  enemyDefeated: { scope: 'query', type: { kind: 'boolean' } },
  weaponTriggeredOffField: { scope: 'source-event', type: { kind: 'boolean' } },
  targetsDamaged: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  targetsHit: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  criticalTargets: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  triggerRoll: { scope: 'query', type: { kind: 'quantity', unit: 'scalar' } },
  currentEnergy: { scope: 'owner', type: { kind: 'quantity', unit: 'energy' } },
  skillCooldownRemaining: { scope: 'owner', type: { kind: 'quantity', unit: 'milliseconds' } },
  skillCooldownBeforeResetMs: { scope: 'query', type: { kind: 'quantity', unit: 'milliseconds' } },
  radiance: { scope: 'owner', type: { kind: 'enum', values: ['none', 'stellar-conduct', 'stellar-swirl'] } },
  fullMoonsign: { scope: 'team', type: { kind: 'boolean' } },
  firstMoonsign: { scope: 'team', type: { kind: 'boolean' } },
  hexereiSecretRite: { scope: 'team', type: { kind: 'boolean' } },
  threeTeamElements: { scope: 'team', type: { kind: 'boolean' } },
  frostglow: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  absorbedElement: { scope: 'query', type: { kind: 'enum', values: ['none', ...absorbedElements] } },
  [partyInfusionFact]: { scope: 'query', type: { kind: 'enum', values: ['none', ...partyInfusionElements] } },
  strikingHand: { scope: 'query', type: { kind: 'enum', values: ['left', 'right'] } },
  stellarAttachments: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  hpRatio: { scope: 'owner', type: { kind: 'quantity', unit: 'scalar' } },
  targetHpRatio: { scope: 'target', type: { kind: 'quantity', unit: 'scalar' } },
  'aura.frozen': targetFlag,
  'aura.hydro': targetFlag,
  'aura.pyro': targetFlag,
  'aura.electro': targetFlag,
  'aura.cryo': targetFlag,
});

export function combatFactDeclaration(facts: FactDeclarations | undefined, key: string): FactDeclaration | undefined {
  const field = Object.hasOwn(commonCombatFacts, key)
    ? commonCombatFacts[key]
    : facts && Object.hasOwn(facts, key)
      ? facts[key]
      : undefined;
  return field && { scope: field.scope, type: field.type };
}

// --- Buff expression compiler & effect granting ---
export type BuffExpression =
  | CombatExpression
  | { state: 'ascension' | 'constellation' | 'refinement'; actor?: 'owner' | 'recipient' | 'contributor' }
  | { call: string; inputs: Record<string, BuffExpression>; output?: string };

type TalentParameterLike = { id: string; unit: string; values: readonly number[] };
type TalentLike = { id: string; parameters: readonly TalentParameterLike[] };
type BuffTriggerLike = EffectDefinition['trigger'] | 'cast' | { cast: string };
type BuffModifierLike = {
  target: string;
  value: BuffExpression;
  condition?: BuffExpression;
  nonConvertible?: true;
  extraAttack?: true;
  offPanel?: true;
  ownerElements?: EffectDefinition['activation']['elements'];
  appliesTo?: CalculationHitSelector;
  recipientMoonsign?: true;
  recipientHexerei?: true;
  recipientElements?: EffectDefinition['activation']['elements'];
  recipientWeaponTypes?: EffectDefinition['activation']['weaponTypes'];
  recipient?: 'owner' | 'team' | 'target';
  constellation?: number;
};
type BuffEntryLike = {
  id: string;
  modifiers: readonly BuffModifierLike[];
  condition?: BuffExpression;
  trigger?: BuffTriggerLike;
  lifetime?: EffectDefinition['lifetime'];
  duration?: { parameter: string };
  recipient?: 'owner' | 'team' | 'target';
  excludeOwner?: boolean;
  activation?: EffectDefinition['activation'];
  windowFact?: string;
  appliesTo?: CalculationHitSelector;
  application?: EffectDefinition['application'];
  priority?: number;
  stacking?: Partial<EffectDefinition['stacking']>;
};
type BuffOwnerLike = { buffs?: readonly BuffEntryLike[] };

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const mapValues = <T, U>(object: Record<string, T>, convert: (value: T) => U): Record<string, U> => (
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, convert(value)]))
);
const permanent = { kind: 'permanent' } as const;

export function expression(
  value: BuffExpression,
  facts?: FactDeclarations,
  formulaRef: (id: string) => DefinitionRef = ref,
): CalculationBinding {
  if (typeof value === 'number') return { kind: 'constant', value: { kind: 'quantity', unit: 'scalar', value } };
  if ('refinement' in value && value.refinement) {
    return { kind: 'refinement-parameter', values: value.refinement, type: { kind: 'quantity', unit: value.unit } };
  }
  if ('amount' in value && value.amount !== undefined) {
    return { kind: 'constant', value: { kind: 'quantity', unit: value.unit, value: value.amount } };
  }
  if ('call' in value && value.call) {
    return {
      kind: 'formula',
      formula: formulaRef(value.call),
      inputs: mapValues(value.inputs, input => expression(input, facts, formulaRef)),
      output: value.output ?? 'value',
    };
  }
  if ('teamStat' in value && value.teamStat) {
    return {
      kind: 'team-attribute',
      key: ref('attribute.' + value.teamStat),
      aggregate: value.aggregate,
      ...(value.at && { at: value.at }),
      ...(value.excludeNonConvertible && { excludeNonConvertible: true as const }),
    };
  }
  if ('fact' in value && value.fact) {
    const field = combatFactDeclaration(facts, value.fact);
    if (!field) throw new Error('Unknown combat fact: ' + value.fact);
    return {
      kind: 'fact',
      key: value.fact,
      ...field,
      ...(value.of ? { scope: value.of } : {}),
      ...(value.at ? { at: value.at } : {}),
    };
  }
  if ('stat' in value && value.stat) {
    return {
      kind: 'attribute',
      key: ref('attribute.' + value.stat),
      actor: { role: value.actor ?? 'owner' },
      at: value.at ?? { kind: 'current', phase: 'same' },
      ...(value.excludeCurrentEffect ? { excludeCurrentEffect: true as const } : {}),
      ...(value.excludeNonConvertible && { excludeNonConvertible: true as const }),
      ...(value.excludeExtraAttack ? { excludeExtraAttack: true as const } : {}),
      ...(value.excludeOwnerBuffs ? { excludeOwnerBuffs: value.excludeOwnerBuffs.map(id => ref(id)) } : {}),
    };
  }
  if ('state' in value && value.state) {
    return {
      kind: 'actor-state',
      actor: { role: ('actor' in value && value.actor) ? value.actor : 'owner' },
      property: value.state,
    };
  }
  if ('parameter' in value && value.parameter) {
    return {
      kind: 'talent-parameter',
      actor: { role: 'owner' },
      skillId: value.skill,
      parameterId: value.parameter,
      type: { kind: 'quantity', unit: value.unit ?? 'scalar' },
    };
  }
  if ('teamCount' in value && value.teamCount) return { kind: 'team-count', ...value.teamCount };
  if ('teamRegion' in value && value.teamRegion) {
    return {
      kind: 'team-region',
      region: value.teamRegion,
      ...(value.excludeOwner && { excludeOwner: true as const }),
      ...(value.match && { match: value.match }),
    };
  }
  throw new Error('Unknown character value: ' + JSON.stringify(value));
}

export function all(nodes: readonly CalculationBinding[]): CalculationBinding | undefined {
  return nodes.reduce<CalculationBinding | undefined>(
    (previous, next) => previous
      ? { kind: 'formula', formula: ref('condition.all'), inputs: { term0: previous, term1: next }, output: 'active' }
      : next,
    undefined,
  );
}

function eligibleHits(buff: BuffEntryLike, modifier: BuffModifierLike): CalculationHitSelector {
  const eligible: CalculationHitSelector = { ...buff.appliesTo };
  const entries = Object.entries(modifier.appliesTo ?? {}) as [keyof CalculationHitSelector, readonly string[]][];
  for (const [key, values] of entries) {
    if (key === 'excludeHitIds') {
      eligible.excludeHitIds = [...new Set([...(eligible.excludeHitIds ?? []), ...values])];
      continue;
    }
    const existing = eligible[key] as readonly string[] | undefined;
    const merged = existing ? existing.filter(value => values.includes(value)) : [...values];
    if (!merged.length) throw new Error(buff.id + ': 增益与贡献的命中范围没有交集。');
    (eligible as Record<string, string[]>)[key] = merged;
  }
  return eligible;
}

export function grantBuffs(
  owner: object,
  effects: EffectDefinition[],
  sources: string[],
  facts: object,
  unlock: object = {},
  parentTalent?: object,
  talents: readonly object[] = [],
): DefinitionRef[] {
  const typedOwner = owner as BuffOwnerLike;
  const typedFacts = facts as FactDeclarations;
  const typedUnlock = unlock as EffectDefinition['activation'];
  const typedParentTalent = parentTalent as TalentLike | undefined;
  const typedTalents = talents as readonly TalentLike[];
  const ruleIds: DefinitionRef[] = [];

  for (const buff of typedOwner.buffs ?? []) {
    for (const [index, modifier] of buff.modifiers.entries()) {
      const key = index === 0 ? buff.id : buff.id + '.' + index;
      const predicate = all(
        [buff.condition, modifier.condition]
          .filter((value): value is BuffExpression => value !== undefined)
          .map(value => expression(value, typedFacts)),
      );
      const rawTrigger = buff.trigger ?? permanent;
      let trigger: EffectDefinition['trigger'];
      let lifetime: EffectDefinition['lifetime'] = buff.lifetime ?? permanent;
      const talent = typeof rawTrigger === 'object' && 'cast' in rawTrigger
        ? typedTalents.find(entry => entry.id === rawTrigger.cast)
        : typedParentTalent;
      if (rawTrigger === 'cast' || 'cast' in rawTrigger) {
        const duration = talent?.parameters.find(parameter => parameter.id === buff.duration?.parameter);
        if (!talent || !duration || duration.unit !== 'seconds' || !duration.values.every(seconds => seconds === duration.values[0])) {
          throw new Error(buff.id + ': 技能持续时间曲线缺失或随等级变化。');
        }
        trigger = { kind: 'event', selector: { kinds: ['action'], skillIds: [talent.id], actor: 'owner', target: 'any' } };
        lifetime = { kind: 'interval', durationMs: Math.round(duration.values[0] * 1000), phase: 'after' };
      } else {
        trigger = rawTrigger;
      }

      const recipient = modifier.recipient ?? buff.recipient ?? 'owner';
      const activation: EffectDefinition['activation'] = {
        ...typedUnlock,
        ...buff.activation,
        ...(modifier.ownerElements ? { elements: modifier.ownerElements } : {}),
      };
      if (modifier.constellation) {
        activation.constellation = Math.max(activation.constellation ?? 0, modifier.constellation);
      }
      ruleIds.push(ref(key));
      effects.push({
        identity: ref(key),
        ...(buff.modifiers.length > 1 ? { buff: ref(buff.id) } : {}),
        sources,
        activation,
        trigger,
        lifetime,
        ...(modifier.nonConvertible && { nonConvertible: true as const }),
        ...(modifier.extraAttack ? { extraAttack: true as const } : {}),
        ...(modifier.offPanel ? { offPanel: true as const } : {}),
        ...(buff.windowFact ? { windowFact: buff.windowFact } : {}),
        recipient: recipient === 'team'
          ? {
            role: 'team',
            excludeOwner: buff.excludeOwner ?? false,
            ...(modifier.recipientMoonsign && { moonsign: true as const }),
            ...(modifier.recipientHexerei && { hexerei: true as const }),
            ...(modifier.recipientElements && { elements: modifier.recipientElements }),
            ...(modifier.recipientWeaponTypes && { weaponTypes: modifier.recipientWeaponTypes }),
          }
          : { role: recipient },
        target: { kind: 'attribute', attribute: ref(modifier.target) },
        value: expression(modifier.value, typedFacts),
        ...(predicate ? { predicate } : {}),
        appliesTo: eligibleHits(buff, modifier),
        application: buff.application ?? 'always',
        priority: buff.priority ?? 0,
        stacking: { group: key, scope: 'owner', policy: 'add', maxStacks: 1, retain: 'latest', ...buff.stacking },
      });
    }
  }
  return ruleIds;
}
