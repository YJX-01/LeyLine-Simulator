import {
  buffEndMs,
  calculationEffectInstanceId,
  formulaTemplateOf,
  instanceActive,
  resolveConfirmedBuffPredicateDefaults,
} from '@leyline/engine';
import {
  buffEventSelectors,
  definitionKey,
  subjectFacts,
  type Build,
  type DamageRequest,
  type EffectDefinition,
  type Value,
} from '@leyline/schema';
import { bindingFactFields, setCalculatorFact } from '../hits';
import type { MatchedGrant } from './choice-context';
import { buffConditionsMet } from './controls';
import { sourceAttributes } from './describe';
import type { CalculatorBuff, RuntimeBuffContext, RuntimeEffectInstance } from './types';

type Skill = Build['character']['talents'][number];
type ChoiceCommon = Omit<CalculatorBuff, 'id' | 'checked' | 'disabled' | 'inherent' | 'guaranteedTrigger'>;

export interface CastTriggerContext {
  castSelectors: ReturnType<typeof buffEventSelectors>;
  matchedCastSkills: Skill[];
  matchedCastSkill: Skill | undefined;
  castCategoryLabels: string[];
}

/** Resolve which cast actions on the character can trigger an event-scoped effect. */
export function resolveCastTriggerContext(
  effect: EffectDefinition,
  character: Build['character'],
  skill: Skill | undefined,
  teammate: boolean,
): CastTriggerContext {
  const trigger = effect.trigger;
  const castSelectors = trigger.kind === 'event'
    ? buffEventSelectors(trigger.selector).filter(branch => branch.kinds.includes('action') && !branch.observation)
    : [];
  const matchesCast = (candidateTalent: Skill) => castSelectors.some(branch =>
    (!branch.skillIds || branch.skillIds.includes(candidateTalent.id))
    && (!branch.categories || branch.categories.includes(candidateTalent.category)));
  const matchedCastSkills = castSelectors.length ? character.talents.filter(matchesCast) : [];
  const matchedCastSkill = castSelectors.length
    ? (!teammate && skill && matchesCast(skill) ? skill : matchedCastSkills[0])
    : undefined;
  const castCategoryLabels = [...new Set(matchedCastSkills.map(t => ({ normal: '普通攻击', skill: '元素战技', burst: '元素爆发' }[t.category])))];
  return { castSelectors, matchedCastSkills, matchedCastSkill, castCategoryLabels };
}

/** Filter runtime effect instances active at the queried timeline position. */
export function selectActiveEffectSources(
  context: RuntimeBuffContext,
  ownerId: string,
  effect: EffectDefinition,
  recipientId: string,
  position: { id: string; timeMs: number; order: number },
  disabled: ReadonlySet<string>,
  applications: ReadonlyMap<string, boolean | null>,
): RuntimeEffectInstance[] {
  const trigger = effect.trigger;
  const rawSources = (context.instances.get(calculationEffectInstanceId(ownerId, effect.identity, null)) ?? [])
    .filter(instance => {
      if (!(trigger.kind === 'permanent' || instance.source || instance.buffInterval)) return false;
      if (instance.buffInterval?.recipientId && instance.buffInterval.recipientId !== recipientId) return false;
      return instanceActive(instance, position, 'before') === true;
    });
  const hasActiveEnabledInterval = rawSources.some(instance => {
    if (!instance.buffInterval || instance.buffInterval.disabled) return false;
    const instId = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, instance.buffInterval.id);
    if (disabled.has(instId) || applications.get(instId) === false) return false;
    return true;
  });
  return hasActiveEnabledInterval
    ? rawSources.filter(instance => Boolean(instance.source || instance.buffInterval))
    : rawSources;
}

export interface TriggerableChoiceParams {
  choiceCommon: ChoiceCommon;
  ownerId: string;
  effect: EffectDefinition;
  sources: readonly RuntimeEffectInstance[];
  nextLayer: CalculatorBuff['timing'] | undefined;
  castContext: CastTriggerContext;
  teammate: boolean;
  skill: Skill | undefined;
  hasPredicateFact: boolean;
  hasValueFact: boolean;
  disabled: ReadonlySet<string>;
  current: DamageRequest;
}

/** Build a triggerable or confirm-before-hit candidate choice when an event buff still has open layers. */
export function buildTriggerableChoice(params: TriggerableChoiceParams): CalculatorBuff | undefined {
  const {
    choiceCommon,
    ownerId,
    effect,
    sources,
    nextLayer,
    castContext,
    teammate,
    skill,
    hasPredicateFact,
    hasValueFact,
    disabled,
    current,
  } = params;
  const { castSelectors, matchedCastSkills, matchedCastSkill, castCategoryLabels } = castContext;
  const { trigger } = effect;

  if ((!sources.length || nextLayer) && castSelectors.length) {
    if (!matchedCastSkill) return undefined;
    const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null);
    const guaranteedTrigger = Boolean(
      !sources.length && !teammate && skill && matchedCastSkill.id === skill.id && !choiceCommon.explicit
      && !choiceCommon.toggleFact && !choiceCommon.requirements.length && !choiceCommon.anyRequirements?.length
      && !choiceCommon.hp && !choiceCommon.stacks
      && !hasPredicateFact && !hasValueFact && !effect.windowFact,
    );
    const triggerLabel = matchedCastSkills.length === 1 ? matchedCastSkill.name : castCategoryLabels.join('或');
    return {
      ...choiceCommon,
      id,
      checked: guaranteedTrigger && !disabled.has(id) && buffConditionsMet(choiceCommon, current),
      disabled: disabled.has(id),
      triggerSkill: matchedCastSkill.id,
      guaranteedTrigger,
      inherent: false,
      timing: nextLayer,
      note: '施放' + triggerLabel + '后' + (effect.lifetime.kind === 'interval' ? '持续' + effect.lifetime.durationMs / 1000 + '秒' : '生效'),
    };
  }

  if (nextLayer && trigger.kind === 'event' && effect.lifetime.kind === 'interval') {
    return {
      ...choiceCommon,
      id: calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, null),
      checked: false,
      disabled: false,
      confirmTrigger: true,
      guaranteedTrigger: false,
      inherent: false,
      timing: nextLayer,
      note: '确认命中前已触发，持续' + effect.lifetime.durationMs / 1000 + '秒',
    };
  }

  return undefined;
}

/**
 * Clone `current` and layer inherited presets, confirmed predicate defaults, and explicit interval facts.
 * Priority: explicit intervalFacts > explicit facts already on `current` > confirmedDefaults > field.inherited.
 */
export function materializeIntervalCurrent(
  current: DamageRequest,
  buffInterval: NonNullable<RuntimeEffectInstance['buffInterval']>,
  ownerId: string,
  recipientId: string,
  fields: readonly CalculatorBuff['fields'][number][],
  confirmedDefaults?: ReadonlyMap<string, Value>,
): DamageRequest {
  const cloned: DamageRequest = {
    ...current,
    facts: current.facts ? current.facts.map(row => ({ subject: row.subject, values: { ...row.values } })) : [],
  };
  const hasExplicit = (subj: NonNullable<CalculatorBuff['fields'][number]['subject']>, key: string) => {
    const existing = subjectFacts(cloned.facts, subj)?.[key];
    return existing !== undefined && existing.provenance !== 'preset' && existing.value != null;
  };
  for (const field of fields) {
    if (field.inherited === undefined) continue;
    const subj = field.subject ?? { kind: 'actor' as const, id: ownerId };
    if (!hasExplicit(subj, field.key)) {
      setCalculatorFact(cloned, { key: field.key, subject: subj, value: field.inherited }, ownerId, 'preset');
    }
  }
  if (confirmedDefaults) {
    for (const [key, val] of confirmedDefaults) {
      if (key.startsWith('source:')) continue;
      if (key === 'recipient:onField') {
        if (buffInterval.recipientId === recipientId) {
          const subj = { kind: 'actor' as const, id: recipientId };
          if (!hasExplicit(subj, 'onField')) {
            setCalculatorFact(cloned, { key: 'onField', subject: subj, value: val }, ownerId, 'preset');
          }
        }
        continue;
      }
      const matchedFields = fields.filter(f => f.key === key);
      if (matchedFields.length) {
        for (const field of matchedFields) {
          const subj = field.subject ?? { kind: 'actor' as const, id: ownerId };
          if (!hasExplicit(subj, key)) {
            setCalculatorFact(cloned, { key, subject: subj, value: val }, ownerId, 'preset');
          }
        }
      } else {
        const subj = { kind: 'actor' as const, id: ownerId };
        if (!hasExplicit(subj, key)) {
          setCalculatorFact(cloned, { key, subject: subj, value: val }, ownerId, 'preset');
        }
      }
    }
  }
  const intervalFacts = buffInterval.facts;
  if (intervalFacts) {
    for (const [key, val] of Object.entries(intervalFacts)) {
      const matchedFields = fields.filter(f => f.key === key);
      if (matchedFields.length) {
        for (const field of matchedFields) {
          setCalculatorFact(cloned, { key, subject: field.subject, value: val }, ownerId, 'explicit');
        }
      } else {
        setCalculatorFact(cloned, { key, value: val }, ownerId, 'explicit');
      }
    }
  }
  return cloned;
}

/** Merge confirmed predicate defaults (excluding scoped source/recipient flags) with explicit interval facts. */
export function mergeEffectiveIntervalFacts(
  confirmedDefaults: ReadonlyMap<string, Value> | undefined,
  intervalFacts: Readonly<Record<string, Value>> | undefined,
): Record<string, Value> | undefined {
  const merged: Record<string, Value> = {};
  if (confirmedDefaults) {
    for (const [key, val] of confirmedDefaults) {
      if (key.startsWith('source:') || key === 'recipient:onField') continue;
      merged[key] = val;
    }
  }
  if (intervalFacts) Object.assign(merged, intervalFacts);
  return Object.keys(merged).length ? merged : undefined;
}

export interface ActiveInstanceChoiceParams {
  instance: RuntimeEffectInstance;
  grant: MatchedGrant;
  choiceCommon: ChoiceCommon;
  recipientId: string;
  timeMs: number;
  timing: CalculatorBuff['timing'] | undefined;
  current: DamageRequest;
  disabled: ReadonlySet<string>;
  applications: ReadonlyMap<string, boolean | null>;
  predicateFactsExplicit: boolean;
  hasPredicateFact: boolean;
  hasValueFact: boolean;
  valueFields: ReturnType<typeof bindingFactFields>;
  hasExplicitFact: (factKey: string, defaultOwner: string, subject?: CalculatorBuff['fields'][number]['subject']) => boolean;
}

/** Build a choice entry for one active runtime instance (permanent, action-triggered, or BuffInterval). */
export function buildActiveInstanceChoice(params: ActiveInstanceChoiceParams): CalculatorBuff {
  const {
    instance,
    grant,
    choiceCommon,
    recipientId,
    timeMs,
    timing,
    current,
    disabled,
    applications,
    predicateFactsExplicit,
    hasPredicateFact,
    hasValueFact,
    valueFields,
    hasExplicitFact,
  } = params;
  const { ownerId, entity, effect } = grant;
  const sourceEvent = instance.source;
  const buffInterval = instance.buffInterval;
  const sourceKey = buffInterval?.id ?? sourceEvent?.id ?? null;
  const captured = sourceEvent?.kind === 'action' ? sourceAttributes(effect.value) : [];
  const endMs = buffInterval ? buffInterval.endMs : buffEndMs(effect, sourceEvent, instance.until);
  const explicit = choiceCommon.explicit;
  const id = calculationEffectInstanceId(ownerId, effect.buff ?? effect.identity, sourceKey);
  const isDisabled = disabled.has(id) || Boolean(buffInterval?.disabled);
  const intervalFacts = buffInterval?.facts;
  const confirmedDefaults = buffInterval
    ? resolveConfirmedBuffPredicateDefaults(
        entity.calculation.bundle.effects,
        definitionKey(effect.buff ?? effect.identity),
        ref => formulaTemplateOf(entity.calculation.bundle, ref),
        definitionKey,
      )
    : undefined;
  const instanceCurrent = buffInterval
    ? materializeIntervalCurrent(current, buffInterval, ownerId, recipientId, choiceCommon.fields, confirmedDefaults)
    : current;
  const instanceFields = intervalFacts && Object.keys(intervalFacts).length
    ? choiceCommon.fields.map(field => Object.hasOwn(intervalFacts, field.key)
        ? { ...field, inherited: intervalFacts[field.key] }
        : field)
    : choiceCommon.fields;
  const instanceValueFactsActive = !hasValueFact || valueFields.every(field =>
    (intervalFacts && Object.hasOwn(intervalFacts, field.key))
    || hasExplicitFact(field.key, ownerId, field.subject),
  );
  const checked = !isDisabled
    && (explicit ? applications.get(id) === true : (Boolean(buffInterval) || predicateFactsExplicit) && instanceValueFactsActive)
    && buffConditionsMet(choiceCommon, instanceCurrent);
  const inherent = Boolean(
    !sourceEvent
    && !buffInterval
    && effect.trigger.kind === 'permanent'
    && !explicit
    && !hasPredicateFact
    && !hasValueFact
    && !choiceCommon.toggleFact
    && !choiceCommon.stacks
    && !choiceCommon.hp
    && !effect.windowFact
    && buffConditionsMet(choiceCommon, instanceCurrent),
  );
  const effectiveIntervalFacts = buffInterval
    ? mergeEffectiveIntervalFacts(confirmedDefaults, intervalFacts)
    : undefined;
  return {
    ...choiceCommon,
    fields: instanceFields,
    ...(effectiveIntervalFacts ? { intervalFacts: effectiveIntervalFacts } : {}),
    id,
    explicit,
    unknownExpiry: false,
    guaranteedTrigger: false,
    inherent,
    disabled: isDisabled,
    checked,
    triggerTime: buffInterval?.startMs ?? sourceEvent?.timeMs,
    ...(buffInterval && buffInterval.startMs === timeMs && timing
      ? { timing: { ...timing, maxLayers: 1, source: buffInterval.id, remainingMs: Math.max(1, endMs - timeMs) } }
      : {}),
    ...(sourceEvent && captured.length ? { capturedStats: { recordId: sourceEvent.id, attributes: captured } } : {}),
    note: (buffInterval || sourceEvent) && timing ? '剩余' + (endMs - timeMs) / 1000 + '秒' : undefined,
  };
}
