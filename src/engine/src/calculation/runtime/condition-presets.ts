import {
  definitionKey,
  putHitFact,
  subjectFacts,
  talentInputMaximum,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatFrame,
  type DamageRequest,
  type EffectDefinition,
  type FactSubject,
  type Project,
  type Talent,
  type Value,
  type ValueType,
  type findBuildHit,
} from '@leyline/schema';
import { absorbedElements, authoredHit, type AbsorbedElement } from '@leyline/schema/hit-bindings';
import { combatFactDeclaration } from '@leyline/schema/buffs';
import { grantedBuildEffects, hitMatches } from './effects';

type TemplateLookup = (reference: CalculationBundle['formulas'][number]['identity']) => CalculationBundle['formulas'][number]['template'] | undefined;
export type NumericRelation = 'gt' | 'gte' | 'lt' | 'lte' | 'eq';

export function formulaTemplateOf(
  bundle: CalculationBundle | TemplateLookup,
  ref: CalculationBundle['formulas'][number]['identity'],
): CalculationBundle['formulas'][number]['template'] | undefined {
  return typeof bundle === 'function' ? bundle(ref) : bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(ref))?.template;
}

export function compareNumericRelation(value: number, relation: NumericRelation, threshold: number): boolean {
  switch (relation) {
    case 'gt': return value > threshold;
    case 'gte': return value >= threshold;
    case 'lt': return value < threshold;
    case 'lte': return value <= threshold;
    case 'eq': return value === threshold;
  }
}

export function reduceConditionGroup(
  operator: 'all' | 'any',
  negate: boolean,
  results: readonly (boolean | undefined)[],
): boolean | undefined {
  if (!results.length) return undefined;
  const raw = operator === 'all'
    ? (results.includes(false) ? false : results.every(value => value === true) ? true : undefined)
    : (results.includes(true) ? true : results.every(value => value === false) ? false : undefined);
  return raw === undefined ? undefined : raw !== negate;
}

export const derivedTeamFactKeys = new Set(['fullMoonsign', 'firstMoonsign', 'hexereiSecretRite', 'threeTeamElements']);
const defaultOneFactKeys = new Set(['hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies', 'reactionCoefficient']);
const protectedInactiveFactKeys = new Set(['onField', 'shielded', 'hpRatio', 'targetsHit', 'targetsDamaged']);
const inactiveEnumLabels = new Set(['none', '无效果', '未生效', '未触发']);
const defaultRadianceOptions = ['none', 'stellar-conduct', 'stellar-swirl'] as const;

export function presetCalculatorHitInputs(damage: DamageRequest, inputs: NonNullable<Talent['inputs']>, recorded?: Record<string, CalculationFact>) {
  const event = { kind: 'event' } as const;
  for (const input of inputs) {
    const current = subjectFacts(damage.facts, event)?.[input.id];
    if (current?.value === null || !current && recorded?.[input.id]?.value === null) continue;
    const priorFact = current?.value != null ? current : recorded?.[input.id];
    if (priorFact?.provenance === 'preset'
      && priorFact.value?.kind === 'quantity' && priorFact.value.value < input.min) {
      putHitFact(damage.facts ??= [], event, input.id, { ...input.type, value: input.min }, 'preset');
      continue;
    }
    if (current?.value != null) continue;
    const prior = recorded?.[input.id]?.value;
    const hasPrior = prior?.kind === 'quantity' && prior.unit === input.type.unit;
    const value = hasPrior ? prior.value : input.min;
    putHitFact(damage.facts ??= [], event, input.id, { ...input.type, value }, hasPrior ? 'explicit' : 'preset');
  }
}

export interface CalculatorFactSetting { key: string; value: Value; subject?: FactSubject }
export interface CalculatorFactField { key: string; type: ValueType; subject?: FactSubject; label?: string; inherited?: Value; fromTrigger?: boolean }
export function calculatorFactPreset(field: CalculatorFactField, actorId: string): Value {
  const { type, key, subject } = field;
  if (type.kind === 'boolean') return { kind: 'boolean', value: key === 'onField' && subject?.kind === 'actor' && subject.id === actorId };
  if (type.kind === 'enum') return { kind: 'enum', value: type.values.includes('none') ? 'none' : type.values[0] };
  if (key === 'mavuika.initialKiongoziSpirit') return { kind: 'quantity', unit: type.unit, value: 100 };
  return { kind: 'quantity', unit: type.unit, value: defaultOneFactKeys.has(key) ? 1 : 0 };
}

export function bindingSubject(scope: Extract<CalculationBinding, { kind: 'fact' }>['scope'], owner: string, recipient: string, contributor?: string): FactSubject | undefined {
  if (scope === 'owner' || scope === 'recipient') return { kind: 'actor', id: scope === 'owner' ? owner : recipient };
  if (scope === 'contributor' && contributor) return { kind: 'actor', id: contributor };
  if (scope === 'event-actor') return { kind: 'actor', id: recipient };
  if (scope === 'query') return { kind: 'event' };
  if (scope === 'team') return { kind: 'team' };
  if (scope === 'target') return { kind: 'target', id: 'target' };
}
export function bindingFactFields(binding: CalculationBinding | undefined, owner: string, recipient: string, contributor?: string): CalculatorFactField[] {
  if (binding?.kind === 'formula') return Object.values(binding.inputs).flatMap(term => bindingFactFields(term, owner, recipient, contributor));
  if (binding?.kind !== 'fact' || binding.at === 'source-event') return [];
  const subject = bindingSubject(binding.scope, owner, recipient, contributor);
  return subject ? [{ key: binding.key, type: binding.type, subject }] : [];
}

type RawFactDep = {
  key: string;
  scope: Extract<CalculationBinding, { kind: 'fact' }>['scope'];
  type: ValueType;
  at: Extract<CalculationBinding, { kind: 'fact' }>['at'];
};

function collectBindingFactDeps(binding: CalculationBinding | undefined, out: RawFactDep[] = []): RawFactDep[] {
  if (!binding) return out;
  if (binding.kind === 'formula') {
    for (const term of Object.values(binding.inputs)) collectBindingFactDeps(term, out);
  } else if (binding.kind === 'fact') {
    out.push({ key: binding.key, scope: binding.scope, type: binding.type, at: binding.at });
  }
  return out;
}

/** Collect non-derived dynamic fact dependencies from an effect's predicate and value bindings. */
export function effectDynamicFactDeps(
  effect: EffectDefinition,
  options?: { excludeKeys?: ReadonlySet<string>; ignoreQueryValueFacts?: boolean },
): { predicate: RawFactDep[]; value: RawFactDep[] } {
  const keep = (dep: RawFactDep) =>
    !(dep.scope === 'team' && derivedTeamFactKeys.has(dep.key)) && !options?.excludeKeys?.has(dep.key);
  return {
    predicate: collectBindingFactDeps(effect.predicate).filter(keep),
    value: collectBindingFactDeps(effect.value).filter(
      dep => keep(dep) && (!options?.ignoreQueryValueFacts || dep.scope !== 'query'),
    ),
  };
}

/** True when an effect is permanently triggered with zero explicit/window/fact-actor/dynamic-fact conditions. */
export function isUnconditionalPermanentEffect(
  effect: EffectDefinition,
  options?: { excludeKeys?: ReadonlySet<string>; ignoreQueryValueFacts?: boolean },
): boolean {
  if (
    effect.trigger.kind !== 'permanent'
    || effect.application === 'explicit'
    || effect.windowFact
    || effect.recipient.role === 'fact-actor'
  ) {
    return false;
  }
  const { predicate, value } = effectDynamicFactDeps(effect, options);
  return predicate.length === 0 && value.length === 0;
}

export function calculatorHitFactFields(selected: ReturnType<typeof findBuildHit>, owner: string, dealer = owner, constellation = 6): CalculatorFactField[] {
  if (!selected) return [];
  const { entity, hit } = selected;
  const bindings = [...Object.values(hit.base.bindings), ...Object.values(hit.damage).flatMap(branch => [...Object.values(branch.bindings), branch.predicate])];
  const infusion = hit.infusion && constellation >= (hit.infusion.minConstellation ?? 0) ? hit.infusion.fact : undefined;
  for (const key of [infusion, hit.elementBy]) {
    const field = key && combatFactDeclaration(entity.metadata.facts, key);
    if (field && key) bindings.push({ kind: 'fact', key, ...field });
  }
  return bindings.flatMap(binding => bindingFactFields(binding, dealer, dealer, owner))
    .map(field => ({ ...field, label: entity.metadata.facts?.[field.key]?.label }));
}

function selectionScopeSubject(scope: Extract<CalculationBinding, { kind: 'fact' }>['scope'], recipient?: string): FactSubject | undefined | null {
  if (scope === 'owner') return undefined;
  if (scope === 'recipient') return recipient ? { kind: 'actor', id: recipient } : null;
  if (scope === 'query') return { kind: 'event' };
  if (scope === 'target') return { kind: 'target', id: 'target' };
  if (scope === 'team') return { kind: 'team' };
  return null;
}

function editableSettingTarget(
  input: CalculationBinding | undefined,
  recipient: string | undefined,
  skipDerivedTeam: boolean,
): { input: Extract<CalculationBinding, { kind: 'fact' }>; subject: FactSubject | undefined } | undefined {
  if (input?.kind !== 'fact' || input.at === 'source-event') return undefined;
  if (skipDerivedTeam && input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return undefined;
  const subject = selectionScopeSubject(input.scope, recipient);
  return subject === null ? undefined : { input, subject };
}

/** Only facts uniquely implied by an explicit choice. Alternatives and open ranges stay editable. */
export function selectionFacts(binding: CalculationBinding | undefined, bundle: CalculationBundle | TemplateLookup, active = true, recipient?: string): CalculatorFactSetting[] {
  if (!binding) return [];
  if (binding.kind === 'fact') {
    const target = binding.type.kind === 'boolean' ? editableSettingTarget(binding, recipient, false) : undefined;
    return target ? [{ key: binding.key, ...(target.subject ? { subject: target.subject } : {}), value: { kind: 'boolean', value: active } }] : [];
  }
  if (binding.kind !== 'formula') return [];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return [];
  if (template.id === 'condition-group') {
    const required = active !== template.negate;
    return template.terms === 1 || required === (template.operator === 'all')
      ? Object.values(binding.inputs).flatMap(term => selectionFacts(term, bundle, required, recipient))
      : [];
  }
  if (template.id !== 'enum-condition' && template.id !== 'quantity-condition') return [];
  const target = editableSettingTarget(binding.inputs[template.input], recipient, false);
  if (!target) return [];
  const { input, subject } = target;
  if (template.id === 'enum-condition' && input.type.kind === 'enum') {
    const candidates = input.type.values.filter(value => (value === template.equals) === active);
    return candidates.length === 1 ? [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'enum', value: candidates[0] } }] : [];
  }
  if (template.id === 'quantity-condition' && template.threshold !== undefined && template.relation === 'eq' && active && input.type.kind === 'quantity') {
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'quantity', unit: input.type.unit, value: template.threshold } }];
  }
  return [];
}

interface HitPremiseOptions {
  recipient?: string;
  active?: boolean;
  constellation?: number;
  ascension?: number;
  hitInputs?: readonly NonNullable<Talent['inputs']>[number][];
}

export function staticRankSatisfied(binding: CalculationBinding | undefined, bundle: CalculationBundle, options: HitPremiseOptions): boolean | undefined {
  if (binding?.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const results = Object.values(binding.inputs).map(term => staticRankSatisfied(term, bundle, options));
    return reduceConditionGroup(template.operator, template.negate, results);
  }
  if (template.id !== 'threshold-condition' && template.id !== 'quantity-condition') return undefined;
  const input = binding.inputs[template.input];
  if (input?.kind !== 'actor-state' || template.threshold === undefined) return undefined;
  const rank = input.property === 'constellation' ? options.constellation : options.ascension;
  return rank === undefined ? undefined : compareNumericRelation(rank, template.relation, template.threshold);
}

function thresholdSatisfaction(relation: NumericRelation, threshold: number, unit: Extract<Value, { kind: 'quantity' }>['unit'],
  key: string, maxInput?: number, inputSpec?: NonNullable<Talent['inputs']>[number]): number {
  const step = unit === 'count' || inputSpec?.integer ? 1 : key === 'hpRatio' || key === 'targetHpRatio' ? 0.25 : 1;
  let value = relation === 'gte' || relation === 'lte' || relation === 'eq' ? threshold
    : relation === 'gt' ? (key === 'hpRatio' && threshold < 1 ? 1 : threshold + step)
    : Math.max(0, key === 'hpRatio' || key === 'targetHpRatio' ? threshold / 2 : threshold - step);
  if (inputSpec) {
    value = Math.max(inputSpec.min, value);
    if (inputSpec.max !== undefined) value = Math.min(inputSpec.max, value);
  }
  if (maxInput !== undefined) value = Math.min(maxInput, value);
  return value;
}

const invertedRelation: Record<NumericRelation, NumericRelation> = { gt: 'lte', gte: 'lt', lt: 'gte', lte: 'gt', eq: 'gt' };

/** Resolve fact presets needed so a selected hit's own `when` predicate evaluates active without missing-fact errors. */
export function hitPremiseFacts(binding: CalculationBinding | undefined, bundle: CalculationBundle, options: HitPremiseOptions = {}): CalculatorFactSetting[] {
  const active = options.active ?? true;
  if (!binding) return [];
  if (binding.kind === 'fact') {
    const target = binding.type.kind === 'boolean' ? editableSettingTarget(binding, options.recipient, true) : undefined;
    return target ? [{ key: binding.key, ...(target.subject ? { subject: target.subject } : {}), value: { kind: 'boolean', value: active } }] : [];
  }
  if (binding.kind !== 'formula') return [];
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return [];
  if (template.id === 'condition-group') {
    const required = active !== template.negate;
    const terms = Object.values(binding.inputs);
    if (template.terms === 1 || required === (template.operator === 'all')) {
      return terms.flatMap(term => hitPremiseFacts(term, bundle, { ...options, active: required }));
    }
    if (terms.some(term => staticRankSatisfied(term, bundle, options) === required)) return [];
    for (const term of terms) {
      const resolved = hitPremiseFacts(term, bundle, { ...options, active: required });
      if (resolved.length) return resolved;
    }
    return [];
  }
  if (template.id === 'enum-condition') {
    const target = editableSettingTarget(binding.inputs[template.input], options.recipient, true);
    if (!target) return [];
    const { input, subject } = target;
    if (input.type.kind !== 'enum') return [];
    const candidates = input.type.values.filter(value => (value === template.equals) === active);
    if (!candidates.length) return [];
    const chosen = input.key === 'radiance' && !active && candidates.includes('stellar-conduct') ? 'stellar-conduct' : candidates[0];
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'enum', value: chosen } }];
  }
  if ((template.id === 'quantity-condition' || template.id === 'threshold-condition') && template.threshold !== undefined) {
    const target = editableSettingTarget(binding.inputs[template.input], options.recipient, true);
    if (!target) return [];
    const { input, subject } = target;
    if (input.type.kind !== 'quantity') return [];
    const relation = active ? template.relation : invertedRelation[template.relation];
    const inputSpec = options.hitInputs?.find(entry => entry.id === input.key);
    const maxInput = 'maxInput' in template ? template.maxInput : undefined;
    const value = thresholdSatisfaction(relation, template.threshold, input.type.unit, input.key, maxInput, inputSpec);
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'quantity', unit: input.type.unit, value } }];
  }
  return [];
}

/** Read the same declared stack control from either a catalog bundle or a compiled formula index. */
export function stackChoice(binding: CalculationBinding | undefined, bundle: CalculationBundle | TemplateLookup, recipient?: string): {
  key: string;
  max: number;
  subject?: FactSubject;
  allowZero?: boolean;
  defaultValue?: number;
} | undefined {
  if (!binding || binding.kind !== 'formula') return;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return;
  if (template.id === 'stat-product') {
    return stackChoice(binding.inputs.basis, bundle, recipient) ?? stackChoice(binding.inputs.rate, bundle, recipient);
  }
  if (template.id === 'count-coefficient' && template.max) {
    const input = binding.inputs.count;
    if (input?.kind === 'fact') {
      const table = 'tables' in bundle
        ? bundle.tables.find(entry => entry.identity.namespace === template.table.namespace && entry.identity.id === template.table.id)
        : undefined;
      const zeroEntry = Array.isArray(table?.values) ? table.values[0] : table?.values?.['0'];
      const allowZero = Boolean((zeroEntry?.kind === 'quantity' && zeroEntry.value !== 0) || input.key === 'stellarAttachments');
      const zeroMeta = allowZero ? { allowZero: true, defaultValue: 0 } : {};
      if (input.scope === 'query') {
        return { key: input.key, max: template.max, subject: { kind: 'event' }, ...zeroMeta };
      }
      if (input.scope === 'owner' || (input.scope === 'recipient' && Boolean(recipient))) {
        return {
          key: input.key,
          max: template.max,
          ...(input.scope === 'recipient' && recipient ? { subject: { kind: 'actor' as const, id: recipient } } : {}),
          ...zeroMeta,
        };
      }
    }
  }
  const isLinearStack = template.id === 'linear-bonus' && template.inputUnit === 'count' && template.maxInput;
  const isCountGate = template.id === 'quantity-condition' && template.unit === 'count' && template.relation === 'gt' && template.threshold === 0 && template.maxInput;
  if (!isLinearStack && !isCountGate) return;
  const input = binding.inputs[template.input];
  if (input?.kind === 'fact' && (input.scope === 'owner' || (input.scope === 'recipient' && Boolean(recipient)))) {
    return {
      key: input.key,
      max: template.maxInput!,
      ...(input.scope === 'recipient' && recipient ? { subject: { kind: 'actor' as const, id: recipient } } : {}),
    };
  }
}

function bindingUsesFact(binding: CalculationBinding | undefined, key: string): boolean {
  if (!binding) return false;
  if (binding.kind === 'fact') return binding.key === key;
  if (binding.kind === 'formula') return Object.values(binding.inputs).some(input => bindingUsesFact(input, key));
  return false;
}

function radianceBranchMatches(binding: CalculationBinding | undefined, bundle: CalculationBundle, value: string): boolean | undefined {
  if (!binding || binding.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'enum-condition') {
    const input = binding.inputs[template.input];
    return input?.kind === 'fact' && input.key === 'radiance' ? value === template.equals : undefined;
  }
  if (template.id !== 'condition-group') return undefined;
  const results = Object.values(binding.inputs).map(term => radianceBranchMatches(term, bundle, value)).filter((v): v is boolean => v !== undefined);
  return reduceConditionGroup(template.operator, template.negate, results);
}

export interface CalculatorRadianceSpec {
  key: 'radiance';
  options: readonly string[];
  validOptions: readonly string[];
  defaultValue: string;
}

export function calculatorHitRadiance(selected: ReturnType<typeof findBuildHit>): CalculatorRadianceSpec | undefined {
  if (!selected) return undefined;
  const { entity, hit } = selected;
  const branchesOnRadiance = Object.values(hit.damage).some(branch => bindingUsesFact(branch.predicate, 'radiance'));
  if (!branchesOnRadiance) return undefined;
  const declaration = combatFactDeclaration(entity.metadata.facts, 'radiance')?.type;
  const options = declaration?.kind === 'enum' ? [...declaration.values] : [...defaultRadianceOptions];
  const branches = Object.values(hit.damage);
  const validOptions = options.filter(option =>
    branches.some(branch => !branch.predicate || radianceBranchMatches(branch.predicate, entity.calculation.bundle, option) !== false),
  );
  const candidates = validOptions.length ? validOptions : options;
  const defaultValue = candidates.includes('none') ? 'none'
    : candidates.includes('stellar-conduct') ? 'stellar-conduct' : candidates[0];
  return { key: 'radiance', options, validOptions: candidates, defaultValue };
}

export function selectedHitBranchPredicate(selected: ReturnType<typeof findBuildHit>): CalculationBinding | undefined {
  return selected ? Object.values(selected.hit.damage)[0]?.predicate : undefined;
}

export interface CalculatorPersonalInfusionSpec {
  key: string;
  element: string;
  label: string;
  subject?: FactSubject;
  defaultValue: boolean;
}

export function calculatorPersonalInfusion(selected: ReturnType<typeof findBuildHit>, constellation = 0, ownerId?: string): CalculatorPersonalInfusionSpec | undefined {
  if (!selected?.hit.infusion) return undefined;
  const { infusion } = selected.hit;
  if (constellation < (infusion.minConstellation ?? 0)) return undefined;
  const required = Object.values(selected.hit.damage).some(branch =>
    selectionFacts(branch.predicate, selected.entity.calculation.bundle).some(setting => setting.key === infusion.fact && setting.value.value === true));
  return {
    key: infusion.fact,
    element: infusion.element,
    label: selected.entity.metadata.facts?.[infusion.fact]?.label ?? infusion.fact,
    ...(ownerId ? { subject: { kind: 'actor', id: ownerId } } : {}),
    defaultValue: required,
  };
}

export function hitBaseRequiredCountFacts(selected: ReturnType<typeof findBuildHit>, actorId: string, constellation = 0): CalculatorFactSetting[] {
  if (!selected || !('kind' in selected.entity) || selected.entity.kind !== 'character-definition') return [];
  const base = authoredHit(selected.entity.metadata, selected.talent?.id, selected.hit.id)?.base;
  if (!Array.isArray(base) || !base.length || base.some(term => typeof term.count !== 'string')) return [];
  const settings: CalculatorFactSetting[] = [];
  const seen = new Set<string>();
  for (const term of base) {
    if (typeof term.count !== 'string' || seen.has(term.count)) continue;
    seen.add(term.count);
    const input = selected.talent?.inputs?.find(entry => entry.id === term.count);
    if (input) {
      const value = Math.min(talentInputMaximum(input, constellation), Math.max(1, input.min));
      if (value > 0) settings.push({ key: input.id, value: { ...input.type, value }, subject: { kind: 'event' } });
      continue;
    }
    const factSpec = selected.entity.metadata.facts?.[term.count];
    if (factSpec?.type.kind === 'quantity' && factSpec.type.unit === 'count') {
      settings.push({ key: term.count, value: { kind: 'quantity', unit: 'count', value: 1 }, subject: { kind: 'actor', id: actorId } });
    }
  }
  return settings;
}

/** Only absent activation controls receive inactive values. Required effect magnitudes are read normally. */
export function inactiveBuffControl(key: string, type: ValueType): Value | undefined {
  if (derivedTeamFactKeys.has(key) || protectedInactiveFactKeys.has(key)) return;
  if (type.kind === 'boolean') return { kind: 'boolean', value: false };
  if (type.kind === 'quantity' && (type.unit === 'count' || type.unit === 'scalar')) return calculatorFactPreset({ key, type }, '');
  if (type.kind === 'enum') {
    const inactive = type.values.find(option => inactiveEnumLabels.has(option));
    if (inactive !== undefined) return { kind: 'enum', value: inactive };
  }
}

export function eligibleAbsorbedElements(members: Project['candidate']['actors'], actorId: string) {
  const elements = members.filter(member => member.id !== actorId)
    .map(member => member.build?.character.identity.element ?? member.element);
  return absorbedElements.filter(element => elements.includes(element));
}

export interface CalculatorAbsorbedElementSpec {
  options: readonly AbsorbedElement[];
  allowNone: boolean;
}

/** Determine whether `absorbedElement` actually needs user selection for the selected hit and party. */
export function calculatorAbsorbedElementSpec(
  selected: ReturnType<typeof findBuildHit>,
  members: Project['candidate']['actors'] | undefined,
  actorId: string | undefined,
): CalculatorAbsorbedElementSpec | undefined {
  if (selected?.hit.elementBy !== 'absorbedElement') return undefined;
  if (selected.entity.id === 'chasca') {
    const eligible = members && actorId ? eligibleAbsorbedElements(members, actorId) : [];
    // Chasca only converts to teammate elements; 0 or 1 eligible element is already uniquely determined.
    return eligible.length > 1 ? { options: eligible, allowNone: false } : undefined;
  }
  return { options: [...absorbedElements], allowNone: true };
}

/** Return only the talent inputs actually referenced by the selected hit or by unlocked build effects applicable to it. */
export function calculatorApplicableHitInputs(
  selected: ReturnType<typeof findBuildHit>,
  build: Build | undefined,
): NonNullable<Talent['inputs']> {
  const inputs = selected?.talent?.inputs;
  if (!selected || !inputs?.length) return [];
  const { hit, talent } = selected;
  const hitBindings: (CalculationBinding | undefined)[] = [
    ...Object.values(hit.base.bindings),
    ...Object.values(hit.damage).flatMap(branch => [...Object.values(branch.bindings), branch.predicate]),
  ];
  const families = Object.keys(hit.damage);
  const candidateFamilies: string[] = families.length ? families : ['ordinary'];
  const candidateElements = new Set<NonNullable<CombatFrame['hit']>['element']>([hit.element]);
  if (hit.infusion && (!build || build.constellation >= (hit.infusion.minConstellation ?? 0))) {
    candidateElements.add(hit.infusion.element);
  }
  if (hit.elementBy === 'absorbedElement') {
    for (const element of absorbedElements) candidateElements.add(element);
  }
  const frames: NonNullable<CombatFrame['hit']>[] = [];
  for (const family of candidateFamilies) {
    for (const element of candidateElements) {
      frames.push({
        skillId: talent?.id ?? null,
        hitId: hit.id,
        category: hit.category,
        element,
        family,
        origin: hit.origin,
        reactionId: null,
      });
    }
  }
  const effectBindings: (CalculationBinding | undefined)[] = [];
  if (build) {
    for (const { effect } of grantedBuildEffects(build)) {
      if (!frames.some(frame => hitMatches(effect.appliesTo, frame) !== false)) continue;
      effectBindings.push(effect.predicate, effect.value);
    }
  }
  return inputs.filter(input =>
    hitBindings.some(binding => bindingUsesFact(binding, input.id))
    || effectBindings.some(binding => bindingUsesFact(binding, input.id)),
  );
}

/** Return radiance selection spec only when multiple valid modes exist and the hit branch or an effect value itself distinguishes them (conditional buff predicates are controlled by buff cards). */
export function calculatorSelectableRadiance(
  selected: ReturnType<typeof findBuildHit>,
  build: Build | undefined,
): CalculatorRadianceSpec | undefined {
  const spec = calculatorHitRadiance(selected);
  if (!spec || spec.validOptions.length <= 1 || !selected) return undefined;
  const distinguishes = (binding: CalculationBinding | undefined, bundle: CalculationBundle): boolean => {
    if (!binding || !bindingUsesFact(binding, 'radiance')) return false;
    let sawTrue = false;
    let sawFalse = false;
    for (const option of spec.validOptions) {
      const outcome = radianceBranchMatches(binding, bundle, option);
      if (outcome === true) sawTrue = true;
      else if (outcome === false) sawFalse = true;
      if (sawTrue && sawFalse) return true;
    }
    return false;
  };
  if (Object.values(selected.hit.damage).some(branch => distinguishes(branch.predicate, selected.entity.calculation.bundle))) {
    return spec;
  }
  if (build) {
    for (const { entity, effect } of grantedBuildEffects(build)) {
      if (distinguishes(effect.value, entity.calculation.bundle)) {
        return spec;
      }
    }
  }
  return undefined;
}
