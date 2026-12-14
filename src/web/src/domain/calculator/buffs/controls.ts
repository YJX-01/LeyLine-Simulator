import { classifyEffectRecipientScope, formulaTemplateOf } from '@leyline/engine';
import { subjectFacts, type CalculationBinding, type CalculationBundle, type CombatConditions, type DamageRequest, type EffectDefinition, type FactSubject } from '@leyline/schema';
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
} from '../hits';
import type { BuffFactSource, BuffRecipientScope, BuffSelection, CalculatorBuff } from './types';

/** Stable lookup key for a buff fact field (`[subject, key]`). */
export function calculatorFieldKey(field: { key: string; subject?: FactSubject }): string {
  return JSON.stringify([field.subject, field.key]);
}

/** Static maximums for editable buff facts whose bounds are not encoded directly on a formula template. */
export const CALCULATOR_FACT_MAXIMUMS: Readonly<Record<string, number>> = {
  'vesna.disciplineStacks': 6,
  'world.timeMinutes': 1439,
  'furina.excessFanfare': 400,
};

/** Resolve the editable numeric maximum for a buff fact field, honoring stacks, formula bounds, and constellation caps. */
export function resolveCalculatorFactMax(
  buff: Pick<CalculatorBuff, 'stacks' | 'fieldMaxes'>,
  field: { key: string; subject?: FactSubject },
  ownerConstellation?: number,
): number | undefined {
  if (buff.stacks?.key === field.key) {
    let max = buff.stacks.max;
    if (field.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
      max = Math.min(max, 4);
    }
    return max;
  }
  const scopedMax = buff.fieldMaxes?.[calculatorFieldKey(field)];
  if (scopedMax !== undefined) return scopedMax;
  if (field.key === 'furina.fanfarePoints') {
    return ownerConstellation !== undefined && ownerConstellation < 1 ? 300 : 400;
  }
  return CALCULATOR_FACT_MAXIMUMS[field.key];
}

function isDerivedTeamFact(key: string, subject?: CalculatorFactSetting['subject']) {
  return subject?.kind === 'team' && derivedTeamFactKeys.has(key);
}

function flattenAnyTerms(binding: CalculationBinding, bundle: CalculationBundle): CalculationBinding[] {
  if (binding.kind !== 'formula') return [binding];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (template?.id === 'condition-group' && !template.negate && template.operator === 'any') {
    return Object.values(binding.inputs).flatMap(term => flattenAnyTerms(term, bundle));
  }
  return [binding];
}

/** Extract OR-groups (`condition.any`) where every branch resolves cleanly to fact settings. */
function extractAnyBooleanBranches(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  recipient?: string,
): CalculatorFactSetting[][][] {
  if (binding?.kind !== 'formula') return [];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (template?.id !== 'condition-group' || template.negate) return [];
  if (template.operator === 'all') {
    return Object.values(binding.inputs).flatMap(term => extractAnyBooleanBranches(term, bundle, recipient));
  }
  const terms = flattenAnyTerms(binding, bundle);
  const branches = terms.map(term => selectionFacts(term, bundle, true, recipient));
  return branches.length && !branches.some(branch => !branch.length) ? [branches] : [];
}

/** Read a buff-scoped fact value, falling back from explicit request facts to interval/derived runtime facts. */
export function buffFactValue(item: BuffFactSource, damage: DamageRequest, key: string, subject?: CalculatorFactSetting['subject']) {
  const explicit = calculatorFactValue(damage, key, item.ownerId, subject);
  if (explicit !== undefined) return explicit;
  if (item.intervalFacts && Object.hasOwn(item.intervalFacts, key)) {
    return item.intervalFacts[key].value;
  }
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
    && (!item.hp || hpMatches(item.hp, buffFactValue(item, damage, 'hpRatio', item.hp.subject)))
    && (!item.stacks || item.stacks.allowZero
      || Number(buffFactValue(item, damage, item.stacks.key, item.stacks.subject)) > 0);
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

function addUniqueBooleanRequirement(requirements: CalculatorFactSetting[], key: string, subject: CalculatorFactSetting['subject']) {
  const subjectSig = JSON.stringify(subject);
  if (!requirements.some(entry => entry.key === key && JSON.stringify(entry.subject) === subjectSig)) {
    requirements.push({ key, subject, value: { kind: 'boolean', value: true } });
  }
}

/** Derive editable fields, activation toggle facts, requirements, stack controls, and HP controls for an effect. */
export function calculatorEffectControls(
  effect: EffectDefinition,
  bundle: CalculationBundle,
  owner: string,
  recipient: string,
  contributor: string,
  ownerConstellation?: number,
) {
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
  if (toggleFact && toggleSubject) addUniqueBooleanRequirement(requirements, toggleFact, toggleSubject);
  if ((target.startsWith('attribute.aimCharge') || effect.buff?.id === 'chasca.c6.fatal-round-crit')
    && predicate?.kind === 'fact' && predicate.type.kind === 'boolean' && (predicate.scope === 'query' || predicate.scope === 'recipient')) {
    const field = fields.find(entry => entry.key === predicate.key);
    if (field?.subject) addUniqueBooleanRequirement(requirements, field.key, field.subject);
  }
  if (effect.windowFact) fields.push({ fromTrigger: true, key: effect.windowFact, type: { kind: 'boolean' }, subject: { kind: 'actor', id: owner } });
  const fieldMaxes = bindingFactMaxes(predicate, bundle, owner, recipient, contributor);
  for (const [id, max] of Object.entries(bindingFactMaxes(effect.value, bundle, owner, recipient, contributor))) {
    fieldMaxes[id] = fieldMaxes[id] === undefined ? max : Math.max(fieldMaxes[id], max);
  }
  let stacks = stackChoice(effect.value, bundle, recipient) ?? stackChoice(predicate, bundle, recipient);
  if (stacks?.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
    const max = Math.min(stacks.max, 4);
    stacks = {
      ...stacks,
      max,
      ...(stacks.defaultValue !== undefined ? { defaultValue: Math.min(stacks.defaultValue, max) } : {}),
    };
  }
  if (ownerConstellation !== undefined) {
    for (const field of fields) {
      if (field.key === 'furina.fanfarePoints') {
        const id = calculatorFieldKey(field);
        fieldMaxes[id] = ownerConstellation < 1 ? 300 : 400;
      }
    }
  }
  return {
    fields,
    ...(Object.keys(fieldMaxes).length ? { fieldMaxes } : {}),
    toggleFact,
    toggleSubject,
    requirements,
    anyRequirements,
    stacks,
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
  if (item.stacks) {
    const currentStacks = calculatorFactValue(damage, item.stacks.key, item.ownerId, item.stacks.subject);
    const satisfied = item.stacks.allowZero
      ? currentStacks != null && Number(currentStacks) >= 0
      : Number(currentStacks) > 0;
    if (!satisfied) {
      const initial = item.stacks.defaultValue ?? item.stacks.max;
      setCalculatorFact(damage, { key: item.stacks.key, subject: item.stacks.subject, value: { kind: 'quantity', unit: 'count', value: initial } }, item.ownerId);
    }
  }
}

export const protectedActorConditions = new Set(['onField', 'hpRatio', 'shielded']);

const genericCombatFactKeys = new Set([
  'targetHpRatio', 'nearbyEnemies', 'targetsHit', 'targetsDamaged', 'critMode', 'reactionMode',
]);

/** Return true for shared combat/team conditions that should not bind unrelated buff cards into one toggle group. */
export function isGenericBuffFact(key: string, subject?: FactSubject): boolean {
  return protectedActorConditions.has(key)
    || genericCombatFactKeys.has(key)
    || derivedTeamFactKeys.has(key)
    || isDerivedTeamFact(key, subject);
}

function allCardRequirements(
  item: Pick<CalculatorBuff, 'requirements' | 'optionalRequirements' | 'anyRequirements'>,
): CalculatorFactSetting[] {
  return [
    ...item.requirements,
    ...(item.optionalRequirements ?? []),
    ...(item.anyRequirements?.flat(2) ?? []),
  ];
}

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

  const protectedFacts = new Set<string>(hitFacts.map(hitFact => factKey(hitFact.key, hitFact.subject, actorId)));
  for (const other of allChoices) {
    if (excludedIds.has(other.id)) continue;
    const explicit = changes.get(other.id);
    if (explicit === false) continue;
    if (explicit !== true && !(initialCheckedIds.has(other.id) && calculatorBuffChecked(other, current, explicit))) continue;
    if (other.toggleFact) protectedFacts.add(factKey(other.toggleFact, other.toggleSubject, other.ownerId));
    for (const req of allCardRequirements(other)) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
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
    } else {
      const field = item.fields?.find(f => factKey(f.key, f.subject, item.ownerId) === id);
      if (field?.type.kind !== 'enum' || !field.type.values.includes('none')) return;
      setCalculatorFact(damage, { key, subject, value: { kind: 'enum', value: 'none' } }, item.ownerId);
    }
  };

  if (item.toggleFact) resetSetting(item.toggleFact, item.toggleSubject, 'boolean');
  for (const req of allCardRequirements(item)) {
    if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
  }
  if (item.stacks) resetSetting(item.stacks.key, item.stacks.subject, 'quantity');
}

/** Classify a buff's recipient scope into normalized display categories (`owner`, `team`, `on-field`, `target`, `specific`). */
export function resolveBuffRecipientScope(effect: EffectDefinition, bundle: CalculationBundle): BuffRecipientScope {
  return classifyEffectRecipientScope(effect, bundle);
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
