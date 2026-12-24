import {
  subjectFacts,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatConditions,
  type DamageRequest,
  type DefinitionRef,
  type EffectDefinition,
  type FactSubject,
  type Project,
  type Value,
} from '@leyline/schema';
import {
  bindingFactFields,
  bindingSubject,
  calculatorFactPreset,
  derivedTeamFactKeys,
  formulaTemplateOf,
  selectionFacts,
  stackChoice,
  type CalculatorFactField,
  type CalculatorFactSetting,
  type NumericRelation,
} from '../project/condition-presets';
import { projectBuffContext } from '../project/project';
import { classifyEffectRecipientScope } from '../runtime/effects';
import {
  bindingFactMaxes,
  calculatorFactValue,
  hpChoice,
  hpMatches,
  setCalculatorCondition,
  setCalculatorFact,
  withCurrentConditions,
} from './conditions';

export type BuffRecipientScope = 'owner' | 'team' | 'on-field' | 'target' | 'specific';

export type BuffControlSpec = {
  fields: CalculatorFactField[];
  fieldMaxes?: Record<string, number>;
  toggleFact?: string;
  toggleSubject?: FactSubject;
  requirements: CalculatorFactSetting[];
  optionalRequirements?: CalculatorFactSetting[];
  anyRequirements?: CalculatorFactSetting[][][];
  stacks?: { key: string; max: number; subject?: FactSubject; allowZero?: boolean; defaultValue?: number };
  hp?: ReturnType<typeof hpChoice>;
};

export type BuffTriggerMeta = {
  skill?: string;
  confirm?: boolean;
  guaranteed?: boolean;
  timing?: { durationMs: number; maxLayers: number; source?: string; remainingMs?: number };
};

export type BuffRuntimeFacts = {
  derived?: Record<string, CalculationFact>;
  team?: Record<string, CalculationFact>;
  interval?: Record<string, Value>;
};

export interface CalculatorBuffEvaluationEntry {
  id: string;
  ownerId: string;
  effect: DefinitionRef;
  target: string;
  modifiers: { id: string; target: string }[];
  checked: boolean;
  explicit: boolean;
  disabled: boolean;
  relevant?: boolean;
  inherent?: boolean;
  exclusive?: { group: string; priority: number };
  trigger?: BuffTriggerMeta;
  facts?: BuffRuntimeFacts;
  controls: BuffControlSpec;
}

export type BuffEntity = Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number];

type BuffFactSource = Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'facts'>;

export type BuffSelection = Pick<
  CalculatorBuffEvaluationEntry,
  'id' | 'ownerId' | 'disabled' | 'explicit' | 'checked' | 'trigger' | 'facts' | 'controls'
>;

export type RuntimeBuffContext = NonNullable<ReturnType<typeof projectBuffContext>>;
export type RuntimeEffectInstance = RuntimeBuffContext['instances'] extends Map<string, (infer V)[]> ? V : never;

export type CalculatorBuffApplyErrorCode = 'STALE_CONFIRMED_BUFF' | 'INVALID_BUFF_LAYERS';

export class CalculatorBuffApplyError extends Error {
  readonly code: CalculatorBuffApplyErrorCode;

  constructor(code: CalculatorBuffApplyErrorCode, message: string) {
    super(message);
    this.name = 'CalculatorBuffApplyError';
    this.code = code;
  }
}

/** Stable lookup key for a buff fact field (`[subject, key]`). */
export function calculatorFieldKey(field: { key: string; subject?: FactSubject }): string {
  return JSON.stringify([field.subject, field.key]);
}

/** Static maximums for editable buff facts whose bounds are not encoded directly on a formula template. */
const CALCULATOR_FACT_MAXIMUMS: Readonly<Record<string, number>> = {
  'vesna.disciplineStacks': 6,
  'world.timeMinutes': 1439,
  'furina.excessFanfare': 400,
};

/** Resolve the editable numeric maximum for a buff fact field, honoring stacks, formula bounds, and constellation caps. */
export function resolveCalculatorFactMax(
  buff: Pick<CalculatorBuffEvaluationEntry, 'controls'>,
  field: { key: string; subject?: FactSubject },
  ownerConstellation?: number,
): number | undefined {
  const { stacks, fieldMaxes } = buff.controls;
  if (stacks?.key === field.key) {
    let max = stacks.max;
    if (field.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
      max = Math.min(max, 4);
    }
    return max;
  }
  const scopedMax = fieldMaxes?.[calculatorFieldKey(field)];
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
  if (item.facts?.interval && Object.hasOwn(item.facts.interval, key)) {
    return item.facts.interval[key].value;
  }
  if (subject?.kind === 'team') {
    const teamDerived = item.facts?.team?.[key];
    return teamDerived ? teamDerived.value?.value ?? null : undefined;
  }
  if (subject && (subject.kind !== 'actor' || subject.id !== item.ownerId)) return explicit;
  const derived = item.facts?.derived?.[key];
  return derived ? derived.value?.value ?? null : undefined;
}

/** Check whether a buff card's required facts, HP threshold, and stack count are currently satisfied. */
export function buffConditionsMet(item: Pick<CalculatorBuffEvaluationEntry, 'controls'> & BuffFactSource, damage: DamageRequest) {
  const { requirements, anyRequirements, stacks, hp } = item.controls;
  return requirements.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value)
    && (!anyRequirements?.length || anyRequirements.every(group =>
      group.some(branch => branch.every(({ key, value, subject }) => buffFactValue(item, damage, key, subject) === value.value))))
    && (!hp || hpMatches(hp, buffFactValue(item, damage, 'hpRatio', hp.subject)))
    && (!stacks || stacks.allowZero || Number(buffFactValue(item, damage, stacks.key, stacks.subject)) > 0);
}

/** Determine whether a buff option is currently active given optional selection override and conditions. */
export function calculatorBuffChecked(item: BuffSelection, damage: DamageRequest, selection?: boolean) {
  const enabled = selection ?? (
    !item.disabled && (item.trigger?.guaranteed || (!item.trigger?.skill && !item.trigger?.confirm && item.checked))
  );
  return Boolean(enabled) && buffConditionsMet(item, damage);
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
): BuffControlSpec {
  const predicate = effect.predicate;
  const toggleSubject = predicate?.kind === 'fact' && predicate.type.kind === 'boolean' && predicate.at !== 'source-event'
    && !derivedTeamFactKeys.has(predicate.key)
    && (predicate.scope !== 'owner' || !['onField', 'shielded'].includes(predicate.key))
    ? bindingSubject(predicate.scope, owner, recipient, contributor)
    : undefined;
  const toggleFact = predicate?.kind === 'fact' && toggleSubject && !isDerivedTeamFact(predicate.key, toggleSubject)
    ? predicate.key
    : undefined;
  const requirements = selectionFacts(predicate, bundle, true, recipient);
  const anyRequirements = extractAnyBooleanBranches(predicate, bundle, recipient);
  const fields = [
    ...bindingFactFields(predicate, owner, recipient, contributor),
    ...bindingFactFields(effect.value, owner, recipient, contributor),
  ];
  const target = effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
  if (toggleFact && toggleSubject) addUniqueBooleanRequirement(requirements, toggleFact, toggleSubject);
  if (
    (target.startsWith('attribute.aimCharge') || effect.buff?.id === 'chasca.c6.fatal-round-crit')
    && predicate?.kind === 'fact'
    && predicate.type.kind === 'boolean'
    && (predicate.scope === 'query' || predicate.scope === 'recipient')
  ) {
    const field = fields.find(entry => entry.key === predicate.key);
    if (field?.subject) addUniqueBooleanRequirement(requirements, field.key, field.subject);
  }
  if (effect.windowFact) {
    fields.push({
      fromTrigger: true,
      key: effect.windowFact,
      type: { kind: 'boolean' },
      subject: { kind: 'actor', id: owner },
    });
  }
  const fieldMaxes = bindingFactMaxes(predicate, bundle, owner, recipient, contributor);
  for (const [id, max] of Object.entries(bindingFactMaxes(effect.value, bundle, owner, recipient, contributor))) {
    fieldMaxes[id] = fieldMaxes[id] === undefined ? max : Math.max(fieldMaxes[id], max);
  }
  let stacks = stackChoice(effect.value, bundle, recipient) ?? stackChoice(predicate, bundle, recipient);
  if (stacks?.key === 'odette.splendorStacks' && ownerConstellation !== undefined && ownerConstellation < 1) {
    const max = Math.min(stacks.max, 4);
    stacks = { ...stacks, max, ...(stacks.defaultValue !== undefined ? { defaultValue: Math.min(stacks.defaultValue, max) } : {}) };
  }
  if (ownerConstellation !== undefined) {
    for (const field of fields) {
      if (field.key === 'furina.fanfarePoints') fieldMaxes[calculatorFieldKey(field)] = ownerConstellation < 1 ? 300 : 400;
    }
  }
  return {
    fields,
    ...(Object.keys(fieldMaxes).length ? { fieldMaxes } : {}),
    ...(toggleFact ? { toggleFact, toggleSubject } : {}),
    requirements,
    ...(anyRequirements.length ? { anyRequirements } : {}),
    ...(stacks ? { stacks } : {}),
    ...(hpChoice(predicate, bundle, recipient) ?? hpChoice(effect.value, bundle, recipient)
      ? { hp: hpChoice(predicate, bundle, recipient) ?? hpChoice(effect.value, bundle, recipient) }
      : {}),
  };
}

/** Apply the card's editable defaults before evaluating its activation requirements. */
export function enableCalculatorBuff(
  item: Pick<CalculatorBuffEvaluationEntry, 'ownerId' | 'controls' | 'facts'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
) {
  const { fields, requirements, optionalRequirements, anyRequirements, hp, stacks } = item.controls;
  const current = withCurrentConditions(damage, intervals, actorId);
  const applyRequirement = (setting: CalculatorFactSetting) => {
    if (!isDerivedTeamFact(setting.key, setting.subject)) setCalculatorFact(damage, setting, item.ownerId);
  };
  for (const field of fields) {
    if (field.fromTrigger || isDerivedTeamFact(field.key, field.subject)) continue;
    const subject = field.subject ?? { kind: 'actor', id: actorId };
    const existing = subjectFacts(damage.facts, subject)?.[field.key];
    if (existing?.value != null && existing.provenance === 'preset') {
      setCalculatorFact(damage, { ...field, value: existing.value }, actorId, 'explicit');
      continue;
    }
    if (field.inherited || buffFactValue(item, current, field.key, field.subject) != null) continue;
    setCalculatorFact(damage, { ...field, value: calculatorFactPreset(field, actorId) }, actorId);
  }
  for (const setting of requirements) applyRequirement(setting);
  for (const setting of optionalRequirements ?? []) applyRequirement(setting);
  for (const group of anyRequirements ?? []) {
    const matchedBranch = group.find(
      branch => branch.every(({ key, value, subject }) => buffFactValue(item, current, key, subject) === value.value),
    );
    if (matchedBranch) {
      for (const setting of matchedBranch) {
        const subject = setting.subject ?? { kind: 'actor', id: item.ownerId };
        if (subjectFacts(damage.facts, subject)?.[setting.key]?.provenance === 'preset') applyRequirement(setting);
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
  if (hp) {
    const hpSubject = hp.subject ?? { kind: 'actor', id: item.ownerId };
    const existing = subjectFacts(damage.facts, hpSubject)?.hpRatio;
    if (!hpMatches(hp, calculatorFactValue(current, 'hpRatio', item.ownerId, hp.subject))) {
      setCalculatorCondition(damage, hpSubject.id, 'hpRatio', hp.preset);
    } else if (existing?.provenance === 'preset' && existing.value?.kind === 'quantity') {
      setCalculatorFact(damage, { key: 'hpRatio', subject: hpSubject, value: existing.value }, item.ownerId, 'explicit');
    }
  }
  if (stacks) {
    const currentStacks = calculatorFactValue(damage, stacks.key, item.ownerId, stacks.subject);
    const satisfied = stacks.allowZero ? currentStacks != null && Number(currentStacks) >= 0 : Number(currentStacks) > 0;
    if (!satisfied) {
      setCalculatorFact(damage, {
        key: stacks.key,
        subject: stacks.subject,
        value: { kind: 'quantity', unit: 'count', value: stacks.defaultValue ?? stacks.max },
      }, item.ownerId);
    }
  }
}

const protectedActorConditions = new Set(['onField', 'hpRatio', 'shielded']);
const genericCombatFactKeys = new Set(['targetHpRatio', 'nearbyEnemies', 'targetsHit', 'targetsDamaged', 'critMode', 'reactionMode']);

/** Return true for shared combat/team conditions that should not bind unrelated buff cards into one toggle group. */
export function isGenericBuffFact(key: string, subject?: FactSubject): boolean {
  return protectedActorConditions.has(key)
    || genericCombatFactKeys.has(key)
    || derivedTeamFactKeys.has(key)
    || isDerivedTeamFact(key, subject);
}

function allCardRequirements(controls: BuffControlSpec): CalculatorFactSetting[] {
  return [...controls.requirements, ...(controls.optionalRequirements ?? []), ...(controls.anyRequirements?.flat(2) ?? [])];
}

/** Reset a buff's exclusive requirements/stacks when unchecked unless kept by hit facts or other active buffs. */
export function disableCalculatorBuff(
  item: Pick<CalculatorBuffEvaluationEntry, 'id' | 'ownerId' | 'controls'>,
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
  allChoices: readonly CalculatorBuffEvaluationEntry[],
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
    if (other.controls.toggleFact) protectedFacts.add(factKey(other.controls.toggleFact, other.controls.toggleSubject, other.ownerId));
    for (const req of allCardRequirements(other.controls)) protectedFacts.add(factKey(req.key, req.subject, other.ownerId));
    if (other.controls.stacks) protectedFacts.add(factKey(other.controls.stacks.key, other.controls.stacks.subject, other.ownerId));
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
      const field = item.controls.fields.find(f => factKey(f.key, f.subject, item.ownerId) === id);
      if (field?.type.kind !== 'enum' || !field.type.values.includes('none')) return;
      setCalculatorFact(damage, { key, subject, value: { kind: 'enum', value: 'none' } }, item.ownerId);
    }
  };

  if (item.controls.toggleFact) resetSetting(item.controls.toggleFact, item.controls.toggleSubject, 'boolean');
  for (const req of allCardRequirements(item.controls)) {
    if (req.value.kind === 'boolean') resetSetting(req.key, req.subject, 'boolean');
    else if (req.value.kind === 'quantity' && req.value.unit === 'count') resetSetting(req.key, req.subject, 'quantity');
    else if (req.value.kind === 'enum') resetSetting(req.key, req.subject, 'enum');
  }
  if (item.controls.stacks) resetSetting(item.controls.stacks.key, item.controls.stacks.subject, 'quantity');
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
