import { subjectFacts, type CalculationBundle, type CombatConditions, type DamageRequest, type EffectDefinition } from '@leyline/schema';
import {
  bindingFactFields,
  bindingSubject,
  calculatorFactPreset,
  calculatorFactValue,
  derivedTeamFactKeys,
  hpChoice,
  hpMatches,
  selectionFacts,
  setCalculatorCondition,
  setCalculatorFact,
  stackChoice,
  withCurrentConditions,
  type CalculatorFactSetting,
} from '../conditions';
import type { BuffFactSource, BuffSelection, CalculatorBuff } from './types';

/** Read a buff-scoped fact value, falling back from explicit request facts to derived runtime facts. */
export function buffFactValue(item: BuffFactSource, damage: DamageRequest, key: string, subject?: CalculatorFactSetting['subject']) {
  const explicit = calculatorFactValue(damage, key, item.ownerId, subject);
  if (explicit !== undefined) return explicit;
  if (subject?.kind === 'team') {
    const teamDerived = item.derivedTeamFacts?.[key];
    return teamDerived ? teamDerived.value?.value ?? null : undefined;
  }
  if (subject && (subject.kind !== 'actor' || subject.id !== item.ownerId)) return explicit;
  const derived = item.derivedFacts?.[key];
  return derived ? derived.value?.value ?? null : undefined;
}

/** Check whether a buff card's required facts, HP threshold, and stack count are currently satisfied. */
export function buffConditionsMet(item: Pick<CalculatorBuff, 'requirements' | 'stacks' | 'hp'> & BuffFactSource, damage: DamageRequest) {
  return item.requirements.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value)
    && (!item.hp || hpMatches(item.hp, calculatorFactValue(damage, 'hpRatio', item.ownerId)))
    && (!item.stacks || Number(calculatorFactValue(damage, item.stacks.key, item.ownerId, item.stacks.subject)) > 0);
}

/** Determine whether a buff option is currently active given optional selection override and conditions. */
export function calculatorBuffChecked(item: BuffSelection, damage: DamageRequest, selection?: boolean) {
  if (item.hasPredicateFact === undefined && item.hasValueFact === undefined && item.guaranteedTrigger === undefined && item.hitSatisfied === undefined) {
    const enabled = selection ?? (!item.disabled && !item.triggerSkill && !item.confirmTrigger && (!item.explicit || item.checked));
    return enabled && buffConditionsMet(item, damage);
  }
  const enabled = selection ?? (!item.disabled && (item.guaranteedTrigger || (!item.triggerSkill && !item.confirmTrigger && item.checked)));
  return enabled && buffConditionsMet(item, damage);
}

/** Convert remaining or total interval duration in milliseconds to seconds for display. */
export function calculatorLayerSeconds(timing: NonNullable<CalculatorBuff['timing']>) {
  return (timing.remainingMs ?? timing.durationMs) / 1000;
}

/** Derive editable fields, activation toggle facts, requirements, stack controls, and HP controls for an effect. */
export function calculatorEffectControls(effect: EffectDefinition, bundle: CalculationBundle, owner: string, recipient: string, contributor: string) {
  const predicate = effect.predicate;
  const toggleSubject = predicate?.kind === 'fact' && predicate.type.kind === 'boolean' && predicate.at !== 'source-event'
    && !derivedTeamFactKeys.has(predicate.key)
    && (predicate.scope !== 'owner' || !['onField', 'shielded'].includes(predicate.key))
    ? bindingSubject(predicate.scope, owner, recipient, contributor)
    : undefined;
  const toggleFact = predicate?.kind === 'fact' && toggleSubject ? predicate.key : undefined;
  const requirements = selectionFacts(predicate, bundle, true, recipient);
  const fields = [...bindingFactFields(predicate, owner, recipient, contributor), ...bindingFactFields(effect.value, owner, recipient, contributor)];
  const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
  if (toggleFact && toggleSubject && !requirements.some(entry => entry.key === toggleFact && JSON.stringify(entry.subject) === JSON.stringify(toggleSubject))) {
    requirements.push({ key: toggleFact, subject: toggleSubject, value: { kind: 'boolean', value: true } });
  }
  if ((target.startsWith('attribute.aimCharge') || effect.buff?.id === 'chasca.c6.fatal-round-crit')
    && predicate?.kind === 'fact' && predicate.type.kind === 'boolean' && (predicate.scope === 'query' || predicate.scope === 'recipient')) {
    const field = fields.find(entry => entry.key === predicate.key);
    if (field?.subject && !requirements.some(entry => entry.key === field.key && JSON.stringify(entry.subject) === JSON.stringify(field.subject))) {
      requirements.push({ key: field.key, subject: field.subject, value: { kind: 'boolean', value: true } });
    }
  }
  if (effect.windowFact) fields.push({ fromTrigger: true, key: effect.windowFact, type: { kind: 'boolean' }, subject: { kind: 'actor', id: owner } });
  return {
    fields,
    toggleFact,
    toggleSubject,
    requirements,
    stacks: stackChoice(effect.value, bundle, recipient) ?? stackChoice(predicate, bundle, recipient),
    hp: hpChoice(predicate, bundle) ?? hpChoice(effect.value, bundle),
  };
}

/** Apply the card's editable defaults before evaluating its activation requirements. */
export function enableCalculatorBuff(
  item: Pick<CalculatorBuff, 'ownerId' | 'fields' | 'requirements' | 'hp' | 'stacks' | 'derivedFacts' | 'derivedTeamFacts'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
) {
  const current = withCurrentConditions(damage, intervals, actorId);
  for (const field of item.fields) {
    if (field.fromTrigger || field.inherited) continue;
    const subject = field.subject ?? { kind: 'actor', id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[field.key];
    if (existing?.value != null && existing.provenance === 'preset') {
      setCalculatorFact(damage, { ...field, value: existing.value }, actorId, 'explicit');
      continue;
    }
    if (buffFactValue(item, current, field.key, field.subject) != null) continue;
    setCalculatorFact(damage, { ...field, value: calculatorFactPreset(field, actorId) }, actorId);
  }
  for (const setting of item.requirements) setCalculatorFact(damage, setting, item.ownerId);
  if (item.hp) {
    const existing = subjectFacts(damage.facts, { kind: 'actor', id: item.ownerId })?.hpRatio;
    if (!hpMatches(item.hp, calculatorFactValue(current, 'hpRatio', item.ownerId))) {
      setCalculatorCondition(damage, item.ownerId, 'hpRatio', item.hp.preset);
    } else if (existing?.provenance === 'preset' && existing.value?.kind === 'quantity') {
      setCalculatorFact(damage, { key: 'hpRatio', value: existing.value }, item.ownerId, 'explicit');
    }
  }
  if (item.stacks && !(Number(calculatorFactValue(damage, item.stacks.key, item.ownerId, item.stacks.subject)) > 0)) {
    setCalculatorFact(damage, { key: item.stacks.key, subject: item.stacks.subject, value: { kind: 'quantity', unit: 'count', value: item.stacks.max } }, item.ownerId);
  }
}
