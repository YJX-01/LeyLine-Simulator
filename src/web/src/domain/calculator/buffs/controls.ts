import { definitionKey, subjectFacts, type CalculationBinding, type CalculationBundle, type CombatConditions, type DamageRequest, type EffectDefinition } from '@leyline/schema';
import {
  bindingFactFields,
  bindingFactMaxes,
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
import type { BuffFactSource, BuffRecipientScope, BuffSelection, CalculatorBuff } from './types';

function isDerivedTeamFact(key: string, subject?: CalculatorFactSetting['subject']) {
  return subject?.kind === 'team' && derivedTeamFactKeys.has(key);
}

function flattenAnyTerms(binding: CalculationBinding, bundle: CalculationBundle): CalculationBinding[] {
  if (binding.kind !== 'formula') return [binding];
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (template?.id === 'condition-group' && !template.negate && template.operator === 'any') {
    return Object.values(binding.inputs).flatMap(term => flattenAnyTerms(term, bundle));
  }
  return [binding];
}

/** Extract OR-groups (`condition.any`) where every branch resolves cleanly to fact settings. */
export function extractAnyBooleanBranches(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  recipient?: string,
): CalculatorFactSetting[][][] {
  if (binding?.kind !== 'formula') return [];
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (template?.id !== 'condition-group' || template.negate) return [];
  if (template.operator === 'all') {
    return Object.values(binding.inputs).flatMap(term => extractAnyBooleanBranches(term, bundle, recipient));
  }
  const terms = flattenAnyTerms(binding, bundle);
  const branches = terms.map(term => selectionFacts(term, bundle, true, recipient));
  if (!branches.length || branches.some(branch => !branch.length)) return [];
  return [branches];
}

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
export function buffConditionsMet(item: Pick<CalculatorBuff, 'requirements' | 'anyRequirements' | 'stacks' | 'hp'> & BuffFactSource, damage: DamageRequest) {
  return item.requirements.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value)
    && (!item.anyRequirements?.length || item.anyRequirements.every(group =>
      group.some(branch => branch.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value))))
    && (!item.hp || hpMatches(item.hp, calculatorFactValue(damage, 'hpRatio', item.ownerId, item.hp.subject)))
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
  const toggleFact = predicate?.kind === 'fact' && toggleSubject && !isDerivedTeamFact(predicate.key, toggleSubject) ? predicate.key : undefined;
  const requirements = selectionFacts(predicate, bundle, true, recipient);
  const anyRequirements = extractAnyBooleanBranches(predicate, bundle, recipient);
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
  const fieldMaxes = bindingFactMaxes(predicate, bundle, owner, recipient, contributor);
  for (const [id, max] of Object.entries(bindingFactMaxes(effect.value, bundle, owner, recipient, contributor))) {
    fieldMaxes[id] = fieldMaxes[id] === undefined ? max : Math.max(fieldMaxes[id], max);
  }
  return {
    fields,
    ...(Object.keys(fieldMaxes).length ? { fieldMaxes } : {}),
    toggleFact,
    toggleSubject,
    requirements,
    anyRequirements,
    stacks: stackChoice(effect.value, bundle, recipient) ?? stackChoice(predicate, bundle, recipient),
    hp: hpChoice(predicate, bundle, recipient) ?? hpChoice(effect.value, bundle, recipient),
  };
}

/** Apply the card's editable defaults before evaluating its activation requirements. */
export function enableCalculatorBuff(
  item: Pick<CalculatorBuff, 'ownerId' | 'fields' | 'requirements' | 'optionalRequirements' | 'anyRequirements' | 'hp' | 'stacks' | 'derivedFacts' | 'derivedTeamFacts'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
) {
  const current = withCurrentConditions(damage, intervals, actorId);
  const applyRequirement = (setting: CalculatorFactSetting) => {
    if (!isDerivedTeamFact(setting.key, setting.subject)) setCalculatorFact(damage, setting, item.ownerId);
  };
  for (const field of item.fields) {
    if (field.fromTrigger || isDerivedTeamFact(field.key, field.subject)) continue;
    const subject = field.subject ?? { kind: 'actor', id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[field.key];
    if (existing?.value != null && existing.provenance === 'preset') {
      setCalculatorFact(damage, { ...field, value: existing.value }, actorId, 'explicit');
      continue;
    }
    if (field.inherited) continue;
    if (buffFactValue(item, current, field.key, field.subject) != null) continue;
    setCalculatorFact(damage, { ...field, value: calculatorFactPreset(field, actorId) }, actorId);
  }
  for (const setting of item.requirements) applyRequirement(setting);
  for (const setting of item.optionalRequirements ?? []) applyRequirement(setting);
  for (const group of item.anyRequirements ?? []) {
    const matchedBranch = group.find(branch => branch.every(({ key, value, subject }) => buffFactValue(item, current, key, subject) === value.value));
    if (matchedBranch) {
      for (const setting of matchedBranch) {
        const subject = setting.subject ?? { kind: 'actor', id: item.ownerId };
        if (subjectFacts(damage.facts, subject)?.[setting.key]?.provenance === 'preset') {
          applyRequirement(setting);
        }
      }
      continue;
    }
    const compatible = group.find(branch => branch.every(({ key, value, subject }) => {
      if (!['onField', 'hpRatio', 'shielded'].includes(key)) return true;
      const val = buffFactValue(item, current, key, subject);
      return val == null || val === value.value;
    })) ?? group[0];
    for (const setting of compatible) applyRequirement(setting);
  }
  if (item.hp) {
    const hpSubject = item.hp.subject ?? { kind: 'actor', id: item.ownerId };
    const existing = subjectFacts(damage.facts, hpSubject)?.hpRatio;
    if (!hpMatches(item.hp, calculatorFactValue(current, 'hpRatio', item.ownerId, item.hp.subject))) {
      setCalculatorCondition(damage, hpSubject.id, 'hpRatio', item.hp.preset);
    } else if (existing?.provenance === 'preset' && existing.value?.kind === 'quantity') {
      setCalculatorFact(damage, { key: 'hpRatio', subject: hpSubject, value: existing.value }, item.ownerId, 'explicit');
    }
  }
  if (item.stacks && !(Number(calculatorFactValue(damage, item.stacks.key, item.ownerId, item.stacks.subject)) > 0)) {
    setCalculatorFact(damage, { key: item.stacks.key, subject: item.stacks.subject, value: { kind: 'quantity', unit: 'count', value: item.stacks.max } }, item.ownerId);
  }
}

const protectedActorConditions = new Set(['onField', 'hpRatio', 'shielded']);

/** Reset a buff's exclusive requirements/stacks when unchecked unless kept by hit facts or other active buffs. */
export function disableCalculatorBuff(
  item: Pick<CalculatorBuff, 'id' | 'ownerId' | 'toggleFact' | 'toggleSubject' | 'requirements' | 'optionalRequirements' | 'anyRequirements' | 'stacks' | 'fields'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
  allChoices: readonly CalculatorBuff[],
  changes: ReadonlyMap<string, boolean>,
  initialCheckedIds: ReadonlySet<string>,
  hitFacts: readonly CalculatorFactSetting[],
  excludedIds: ReadonlySet<string> = new Set([item.id]),
) {
  const current = withCurrentConditions(damage, intervals, actorId);
  const factKey = (key: string, subject: CalculatorFactSetting['subject'] | undefined, defaultOwner: string) =>
    JSON.stringify([subject ?? { kind: 'actor', id: defaultOwner }, key]);

  const protectedFacts = new Set<string>();
  for (const hitFact of hitFacts) {
    protectedFacts.add(factKey(hitFact.key, hitFact.subject, actorId));
  }
  for (const other of allChoices) {
    if (excludedIds.has(other.id)) continue;
    const explicit = changes.get(other.id);
    if (explicit === false) continue;
    const kept = explicit === true || (initialCheckedIds.has(other.id) && calculatorBuffChecked(other, current, explicit));
    if (!kept) continue;
    if (other.toggleFact) protectedFacts.add(factKey(other.toggleFact, other.toggleSubject, other.ownerId));
    for (const req of other.requirements) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
    for (const req of other.optionalRequirements ?? []) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
    for (const group of other.anyRequirements ?? []) {
      for (const branch of group) {
        for (const req of branch) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
      }
    }
    if (other.stacks) protectedFacts.add(factKey(other.stacks.key, other.stacks.subject, other.ownerId));
  }

  const resetSetting = (key: string, subject: CalculatorFactSetting['subject'] | undefined, type: 'boolean' | 'quantity' | 'enum') => {
    if (protectedActorConditions.has(key) || isDerivedTeamFact(key, subject)) return;
    const id = factKey(key, subject, item.ownerId);
    if (protectedFacts.has(id)) return;
    if (type === 'boolean') {
      setCalculatorFact(damage, { key, subject, value: { kind: 'boolean', value: false } }, item.ownerId);
    } else if (type === 'quantity') {
      setCalculatorFact(damage, { key, subject, value: { kind: 'quantity', unit: 'count', value: 0 } }, item.ownerId);
    } else if (type === 'enum') {
      const field = item.fields?.find(f => factKey(f.key, f.subject, item.ownerId) === id);
      if (field?.type.kind !== 'enum' || !field.type.values.includes('none')) return;
      setCalculatorFact(damage, { key, subject, value: { kind: 'enum', value: 'none' } }, item.ownerId);
    }
  };

  if (item.toggleFact) resetSetting(item.toggleFact, item.toggleSubject, 'boolean');
  for (const req of item.requirements) {
    if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
  }
  for (const req of item.optionalRequirements ?? []) {
    if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
  }
  for (const group of item.anyRequirements ?? []) {
    for (const branch of group) {
      for (const req of branch) {
        if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
        else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
        else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
      }
    }
  }
  if (item.stacks) resetSetting(item.stacks.key, item.stacks.subject, 'quantity');
}

/** Classify a buff's recipient scope into normalized display categories (`owner`, `team`, `on-field`, `target`, `specific`). */
export function resolveBuffRecipientScope(effect: EffectDefinition, bundle: CalculationBundle): BuffRecipientScope {
  if (effect.recipient.role === 'target') return 'target';
  if (effect.recipient.role === 'owner') return 'owner';
  if (effect.recipient.role === 'fact-actor') return 'specific';
  if (effect.recipient.excludeOwner || effect.recipient.elements?.length || effect.recipient.weaponTypes?.length || effect.recipient.moonsign || effect.recipient.hexerei) {
    return 'specific';
  }
  let recipientOnField = false;
  let recipientOffField = false;
  const formulas = new Map(bundle.formulas.map(entry => [definitionKey(entry.identity), entry.template]));
  function inspect(binding: CalculationBinding | undefined, negated: boolean) {
    if (!binding) return;
    if (binding.kind === 'fact') {
      if (binding.key === 'onField' && binding.scope === 'recipient') {
        if (negated) recipientOffField = true;
        else recipientOnField = true;
      }
      return;
    }
    if (binding.kind !== 'formula') return;
    const tpl = formulas.get(definitionKey(binding.formula));
    if (tpl?.id !== 'condition-group') return;
    const nextNegated = tpl.negate ? !negated : negated;
    const inputs = Object.values(binding.inputs);
    if (inputs.length === 1 || (!nextNegated && tpl.operator === 'all') || (nextNegated && tpl.operator === 'any')) {
      for (const input of inputs) inspect(input, nextNegated);
    }
  }
  inspect(effect.predicate, false);
  if (recipientOffField) return 'specific';
  return recipientOnField ? 'on-field' : 'team';
}

/** Return the null-source instance ID counterpart for an event-triggered effect instance ID. */
export function nullSourceInstanceId(instanceId: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(instanceId);
    if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[3] === null) return undefined;
    return JSON.stringify([parsed[0], parsed[1], parsed[2], null]);
  } catch {
    return undefined;
  }
}
