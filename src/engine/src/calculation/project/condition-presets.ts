import { definitionKey, putHitFact, subjectFacts, talentInputMaximum, type CalculationBinding, type CalculationBundle, type CalculationFact, type DamageRequest, type FactSubject, type Talent, type Value, type ValueType, type Build, type Project, type findBuildHit } from '@leyline/schema';
import { absorbedElements, authoredHit } from '@leyline/schema/hit-bindings';
import { combatFactDeclaration } from '@leyline/schema/buffs';

type TemplateLookup = (reference: CalculationBundle['formulas'][number]['identity']) => CalculationBundle['formulas'][number]['template'] | undefined;

function templateOf(bundle: CalculationBundle | TemplateLookup, ref: CalculationBundle['formulas'][number]['identity']) {
  return typeof bundle === 'function' ? bundle(ref) : bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(ref))?.template;
}

export const derivedTeamFactKeys = new Set(['fullMoonsign', 'firstMoonsign', 'hexereiSecretRite', 'threeTeamElements']);
const defaultRadianceOptions = ['none', 'stellar-conduct', 'stellar-swirl'] as const;

export function presetCalculatorHitInputs(damage: DamageRequest, inputs: NonNullable<Talent['inputs']>, recorded?: Record<string, CalculationFact>) {
  const event = { kind: 'event' } as const;
  for (const input of inputs) {
    if (input.usage === 'healing') continue;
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
  const value = ['hpRatio', 'targetHpRatio', 'targetsHit', 'targetsDamaged', 'nearbyEnemies', 'reactionCoefficient'].includes(key) ? 1 : 0;
  return { kind: 'quantity', unit: type.unit, value };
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

/** Only facts uniquely implied by an explicit choice. Alternatives and open ranges stay editable. */
export function selectionFacts(binding: CalculationBinding | undefined, bundle: CalculationBundle | TemplateLookup, active = true, recipient?: string): CalculatorFactSetting[] {
  if (!binding) return [];
  if (binding.kind === 'fact' && binding.at !== 'source-event' && binding.type.kind === 'boolean') {
    const subject = selectionScopeSubject(binding.scope, recipient);
    if (subject === null) return [];
    return [{ key: binding.key, ...(subject ? { subject } : {}), value: { kind: 'boolean', value: active } }];
  }
  if (binding.kind !== 'formula') return [];
  const template = templateOf(bundle, binding.formula);
  if (!template) return [];
  if (template.id === 'condition-group') {
    const required = active !== template.negate;
    if (template.terms === 1 || required === (template.operator === 'all')) {
      return Object.values(binding.inputs).flatMap(term => selectionFacts(term, bundle, required, recipient));
    }
    return [];
  }
  if (template.id !== 'enum-condition' && template.id !== 'quantity-condition') return [];
  const input = binding.inputs[template.input];
  if (input?.kind !== 'fact' || input.at === 'source-event') return [];
  const subject = selectionScopeSubject(input.scope, recipient);
  if (subject === null) return [];
  if (template.id === 'enum-condition' && input.type.kind === 'enum') {
    const candidates = input.type.values.filter(value => (value === template.equals) === active);
    return candidates.length === 1 ? [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'enum', value: candidates[0] } }] : [];
  }
  if (template.id === 'quantity-condition' && template.threshold !== undefined && template.relation === 'eq' && active && input.type.kind === 'quantity') {
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'quantity', unit: input.type.unit, value: template.threshold } }];
  }
  return [];
}

export interface HitPremiseOptions {
  recipient?: string;
  active?: boolean;
  constellation?: number;
  ascension?: number;
  hitInputs?: readonly NonNullable<Talent['inputs']>[number][];
}

export function staticRankSatisfied(binding: CalculationBinding | undefined, bundle: CalculationBundle, options: HitPremiseOptions): boolean | undefined {
  if (binding?.kind !== 'formula') return undefined;
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const results = Object.values(binding.inputs).map(term => staticRankSatisfied(term, bundle, options));
    if (template.terms === 1) return results[0] === undefined ? undefined : results[0] !== template.negate;
    if (template.operator === 'all') {
      const value = results.includes(false) ? false : results.every(v => v === true) ? true : undefined;
      return value === undefined ? undefined : value !== template.negate;
    }
    const value = results.includes(true) ? true : results.every(v => v === false) ? false : undefined;
    return value === undefined ? undefined : value !== template.negate;
  }
  if (template.id !== 'threshold-condition' && template.id !== 'quantity-condition') return undefined;
  const input = binding.inputs[template.input];
  if (input?.kind !== 'actor-state' || template.threshold === undefined) return undefined;
  const rank = input.property === 'constellation' ? options.constellation : options.ascension;
  if (rank === undefined) return undefined;
  switch (template.relation) {
    case 'gt': return rank > template.threshold;
    case 'gte': return rank >= template.threshold;
    case 'lt': return rank < template.threshold;
    case 'lte': return rank <= template.threshold;
    case 'eq': return rank === template.threshold;
  }
}

function thresholdSatisfaction(relation: 'gt' | 'gte' | 'lt' | 'lte' | 'eq', threshold: number, unit: Extract<Value, { kind: 'quantity' }>['unit'],
  key: string, maxInput?: number, inputSpec?: NonNullable<Talent['inputs']>[number]): number {
  const step = unit === 'count' || inputSpec?.integer ? 1 : key === 'hpRatio' || key === 'targetHpRatio' ? 0.25 : 1;
  let value = relation === 'gte' || relation === 'lte' || relation === 'eq' ? threshold
    : relation === 'gt' ? (key === 'hpRatio' && threshold < 1 ? 1 : threshold + step)
    : Math.max(0, key === 'hpRatio' || key === 'targetHpRatio' ? threshold / 2 : threshold - step);
  if (inputSpec) {
    value = Math.max(inputSpec.min, value);
    const limit = inputSpec.max;
    if (limit !== undefined) value = Math.min(limit, value);
  }
  if (maxInput !== undefined) value = Math.min(maxInput, value);
  return value;
}

/** Resolve fact presets needed so a selected hit's own `when` predicate evaluates active without missing-fact errors. */
export function hitPremiseFacts(binding: CalculationBinding | undefined, bundle: CalculationBundle, options: HitPremiseOptions = {}): CalculatorFactSetting[] {
  const active = options.active ?? true;
  if (!binding) return [];
  if (binding.kind === 'fact' && binding.at !== 'source-event' && binding.type.kind === 'boolean') {
    if (binding.scope === 'team' && derivedTeamFactKeys.has(binding.key)) return [];
    const subject = selectionScopeSubject(binding.scope, options.recipient);
    if (subject === null) return [];
    return [{ key: binding.key, ...(subject ? { subject } : {}), value: { kind: 'boolean', value: active } }];
  }
  if (binding.kind !== 'formula') return [];
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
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
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact' || input.at === 'source-event' || input.type.kind !== 'enum') return [];
    if (input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return [];
    const subject = selectionScopeSubject(input.scope, options.recipient);
    if (subject === null) return [];
    const candidates = input.type.values.filter(value => (value === template.equals) === active);
    if (!candidates.length) return [];
    const chosen = input.key === 'radiance' && !active && candidates.includes('stellar-conduct') ? 'stellar-conduct' : candidates[0];
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'enum', value: chosen } }];
  }
  if ((template.id === 'quantity-condition' || template.id === 'threshold-condition') && template.threshold !== undefined) {
    const input = binding.inputs[template.input];
    if (input?.kind !== 'fact' || input.at === 'source-event' || input.type.kind !== 'quantity') return [];
    if (input.scope === 'team' && derivedTeamFactKeys.has(input.key)) return [];
    const subject = selectionScopeSubject(input.scope, options.recipient);
    if (subject === null) return [];
    const inverted = { gt: 'lte', gte: 'lt', lt: 'gte', lte: 'gt', eq: 'gt' } as const;
    const relation = active ? template.relation : inverted[template.relation];
    const inputSpec = options.hitInputs?.find(entry => entry.id === input.key);
    const maxInput = 'maxInput' in template ? template.maxInput : undefined;
    const value = thresholdSatisfaction(relation, template.threshold, input.type.unit, input.key, maxInput, inputSpec);
    return [{ key: input.key, ...(subject ? { subject } : {}), value: { kind: 'quantity', unit: input.type.unit, value } }];
  }
  return [];
}

/** Read the same declared stack control from either a catalog bundle or a compiled formula index. */
export function stackChoice(binding: CalculationBinding | undefined, bundle: CalculationBundle | TemplateLookup, recipient?: string): { key: string; max: number; subject?: FactSubject } | undefined {
  if (!binding || binding.kind !== 'formula') return;
  const template = templateOf(bundle, binding.formula);
  if (!template) return;
  if (template.id === 'stat-product') {
    return stackChoice(binding.inputs.basis, bundle, recipient) ?? stackChoice(binding.inputs.rate, bundle, recipient);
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
  const template = bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (!template) return undefined;
  if (template.id === 'enum-condition') {
    const input = binding.inputs[template.input];
    return input?.kind === 'fact' && input.key === 'radiance' ? value === template.equals : undefined;
  }
  if (template.id !== 'condition-group') return undefined;
  const results = Object.values(binding.inputs).map(term => radianceBranchMatches(term, bundle, value)).filter((v): v is boolean => v !== undefined);
  if (!results.length) return undefined;
  const combined = template.operator === 'all' ? results.every(Boolean) : results.some(Boolean);
  return combined !== template.negate;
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
  if (!selected) return undefined;
  const entries = Object.entries(selected.hit.damage);
  return entries.length === 1 ? entries[0][1].predicate : entries[0]?.[1].predicate;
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
    const input = selected.talent?.inputs?.find(entry => entry.id === term.count && entry.usage !== 'healing');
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
  if (derivedTeamFactKeys.has(key) || ['onField', 'shielded', 'hpRatio', 'targetsHit', 'targetsDamaged'].includes(key)) return;
  if (type.kind === 'boolean') return { kind: 'boolean', value: false };
  if (type.kind === 'quantity' && (type.unit === 'count' || type.unit === 'scalar')) return calculatorFactPreset({ key, type }, '');
  if (type.kind === 'enum') {
    const inactive = type.values.find(option => ['none', '无效果', '未生效', '未触发'].includes(option));
    if (inactive !== undefined) return { kind: 'enum', value: inactive };
  }
}

export function eligibleAbsorbedElements(members: Project['candidate']['actors'], actorId: string) {
  const elements = members.filter(member => member.id !== actorId)
    .map(member => member.build?.character.identity.element ?? member.element);
  return absorbedElements.filter(element => elements.includes(element));
}

/** Apply the selected hit's premises only to absent facts. Recorded zero, false and null are authoritative. */
export function presetDerivedHit(damage: DamageRequest, build: Build, actorId: string,
  selected: NonNullable<ReturnType<typeof findBuildHit>>, recorded?: Record<string, CalculationFact>, members?: Project['candidate']['actors']) {
  const owner = { kind: 'actor', id: actorId } as const;
  const setMissing = ({ key, value, subject = owner }: CalculatorFactSetting) => {
    if (subjectFacts(damage.facts, subject)?.[key] || subject.kind === 'event' && recorded?.[key]) return;
    putHitFact(damage.facts ??= [], subject, key, value, 'preset');
  };
  const inputs = selected.talent?.inputs ?? [];
  const bundle = selected.entity.calculation.bundle;
  const radiance = calculatorHitRadiance(selected);
  if (radiance) setMissing({ key: radiance.key, value: { kind: 'enum', value: radiance.defaultValue } });
  for (const setting of hitPremiseFacts(selectedHitBranchPredicate(selected), bundle, {
    recipient: actorId, constellation: build.constellation, ascension: build.ascension, hitInputs: inputs,
  })) setMissing(setting);
  for (const setting of hitBaseRequiredCountFacts(selected, actorId, build.constellation)) setMissing(setting);
  presetCalculatorHitInputs(damage, inputs, recorded);
  const infusion = calculatorPersonalInfusion(selected, build.constellation, actorId);
  if (infusion) setMissing({ key: infusion.key, value: { kind: 'boolean', value: infusion.defaultValue } });
  const elementKey = selected.hit.elementBy;
  if (elementKey) {
    const field = calculatorHitFactFields(selected, actorId, actorId, build.constellation).find(field => field.key === elementKey);
    if (field) {
      const value = selected.entity.id === 'chasca' && elementKey === 'absorbedElement' && members
        ? { kind: 'enum' as const, value: eligibleAbsorbedElements(members, actorId)[0] ?? 'none' } : calculatorFactPreset(field, actorId);
      setMissing({ ...field, value });
    }
  }
}
