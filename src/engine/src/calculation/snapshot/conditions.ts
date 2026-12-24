import {
  partyInfusionFact,
  partyInfusionOptions,
  putHitFact,
  subjectFacts,
  type CalculationBinding,
  type CalculationBundle,
  type CalculationFact,
  type CombatConditions,
  type DamageRequest,
  type FactSubject,
  type findBuildHit,
  type PartyInfusionElement,
  type Project,
  type RequiredInput,
  type Value,
} from '@leyline/schema';
import { effectiveHitElement } from '@leyline/schema/hit-bindings';
import { createCombatStateReader } from '../../timeline/combat-state';
import {
  bindingSubject,
  calculatorFactPreset,
  calculatorHitFactFields,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  compareNumericRelation,
  formulaTemplateOf,
  selectionFacts,
  type CalculatorFactField,
  type CalculatorFactSetting,
  type NumericRelation,
} from '../project/condition-presets';
import { nextTimelineRecordId } from '../project/project-primitives';

type SelectedHit = NonNullable<ReturnType<typeof findBuildHit>>;

export interface CalculatorMainPageEventField extends CalculatorFactField {
  label?: string;
  min?: number;
  max?: number;
  integer?: boolean;
}

const eventFieldBounds: Record<string, { min: number; max?: number; integer?: boolean; label?: string }> = {};

/** Return a shallow copy of a project with timeline auto-expansion disabled for single-hit evaluation. */
export function withoutAutoExpand(project: Project): Project {
  if (!project.timing?.autoExpand) return project;
  return { ...project, timing: { ...project.timing, autoExpand: false } };
}

/** Fill only editable facts the evaluator actually needs, preserving recorded and inferred values. */
export function missingCalculatorPresets(
  facts: DamageRequest['facts'],
  fields: CalculatorFactField[],
  inputs: RequiredInput[],
  actorId: string,
) {
  return fields.flatMap(field => {
    const { subject, key } = field;
    if (!subject || subjectFacts(facts, subject)?.[key]?.value != null) return [];
    const scope = subject.kind === 'event' ? 'query' : subject.kind === 'actor' ? subject.id : subject.kind;
    const missing = inputs.some(
      input => input.key === key
        && input.requiredBy.length
        && (
          input.scope === scope
          || input.scope.endsWith(`:${scope}`)
          || (
            subject.kind === 'actor'
            && subject.id === actorId
            && (input.scope === 'owner' || input.scope === 'recipient')
          )
        ),
    );
    return missing ? [{ key, subject, value: calculatorFactPreset(field, actorId) }] : [];
  });
}

export function calculatorIntervals(
  project: Project,
  actor: string,
  timeMs: number,
  recordId?: string,
): CombatConditions {
  if (!project.timeline.some(r => r.fieldSwitch)) return {};
  const order = project.timeline.find(r => r.id === recordId)?.order;
  const { reads } = createCombatStateReader(project)(actor, {
    actor,
    id: recordId ?? nextTimelineRecordId(project),
    order,
    timeMs,
    kind: 'damage',
  });
  return Object.fromEntries(
    reads.filter(read => read.source === 'switch').map(read => [read.field, read.value]),
  );
}

export function calculatorOnFieldActor(
  project: Project,
  damage: DamageRequest,
  timeMs: number,
  recordId?: string,
) {
  const active = project.candidate.actors.filter(member => {
    const explicit = subjectFacts(damage.facts, { kind: 'actor', id: member.id })?.onField;
    if (explicit && explicit.provenance !== 'preset') return explicit.value?.value === true;
    const interval = calculatorIntervals(project, member.id, timeMs, recordId).onField;
    return (interval === undefined ? explicit?.value?.value : interval) === true;
  });
  return active.length === 1 ? active[0] : undefined;
}

export function setCalculatorCondition(
  damage: DamageRequest,
  actorId: string,
  field: keyof CombatConditions,
  value: number | boolean | null,
) {
  const wrappedValue = value === null
    ? null
    : typeof value === 'number'
      ? { kind: 'quantity' as const, unit: 'scalar' as const, value }
      : { kind: 'boolean' as const, value };
  putHitFact(damage.facts ??= [], { kind: 'actor', id: actorId }, field, wrappedValue);
}

export function setCalculatorFact(
  damage: DamageRequest,
  { key, value, subject }: CalculatorFactSetting,
  actorId: string,
  provenance: CalculationFact['provenance'] = 'explicit',
) {
  putHitFact(damage.facts ??= [], subject ?? { kind: 'actor', id: actorId }, key, value, provenance);
}

export function withCurrentConditions(
  damage: DamageRequest,
  intervals: CombatConditions,
  actorId: string,
): DamageRequest {
  const copy: DamageRequest = {
    ...damage,
    facts: damage.facts?.map(row => ({ ...row, values: { ...row.values } })) ?? [],
  };
  const own = subjectFacts(copy.facts, { kind: 'actor', id: actorId });
  for (const key of ['hpRatio', 'onField', 'shielded'] as const) {
    if (
      intervals[key] !== undefined
      && (!Object.hasOwn(own ?? {}, key) || own?.[key]?.provenance === 'preset')
    ) {
      setCalculatorCondition(copy, actorId, key, intervals[key]!);
    }
  }
  return copy;
}

/** Collect `maxInput` bounds for editable facts referenced by `quantity-condition` or `linear-bonus` formulas. */
export function bindingFactMaxes(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  owner: string,
  recipient: string,
  contributor?: string,
): Record<string, number> {
  const maxes: Record<string, number> = {};
  function inspect(node: CalculationBinding | undefined) {
    if (!node || node.kind !== 'formula') return;
    const template = formulaTemplateOf(bundle, node.formula);
    if ((template?.id === 'quantity-condition' || template?.id === 'linear-bonus') && template.maxInput !== undefined) {
      const input = node.inputs[template.input];
      if (input?.kind === 'fact' && input.at !== 'source-event') {
        const subject = bindingSubject(input.scope, owner, recipient, contributor);
        if (subject) {
          const id = JSON.stringify([subject, input.key]);
          maxes[id] = maxes[id] === undefined ? template.maxInput : Math.max(maxes[id], template.maxInput);
        }
      }
    }
    for (const term of Object.values(node.inputs)) {
      inspect(term);
    }
  }
  inspect(binding);
  return maxes;
}

/** Choose a valid value only when a single enum condition excludes one value. */
export function selectionEnumFallback(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  fields: CalculatorFactField[],
  facts: DamageRequest['facts'],
  actorId: string,
): CalculatorFactSetting[] {
  function singleCondition(term: CalculationBinding | undefined): boolean {
    if (term?.kind !== 'formula') return false;
    const template = formulaTemplateOf(bundle, term.formula);
    if (template?.id === 'enum-condition') return true;
    const terms = Object.values(term.inputs);
    return template?.id === 'condition-group'
      && template.terms === 1
      && terms.length === 1
      && singleCondition(terms[0]);
  }
  if (!singleCondition(binding)) return [];
  const excluded = selectionFacts(binding, bundle, false);
  if (excluded.length !== 1 || excluded[0].value.kind !== 'enum') return [];
  const setting = excluded[0];
  const field = fields.find(
    candidate => candidate.key === setting.key
      && candidate.subject?.kind === 'actor'
      && candidate.subject.id === actorId
      && candidate.type.kind === 'enum',
  );
  if (!field || field.type.kind !== 'enum') return [];
  const valid = (value: Value | undefined) => value?.kind === 'enum'
    && field.type.kind === 'enum'
    && field.type.values.includes(value.value)
    && value.value !== setting.value.value;
  const current = subjectFacts(facts, field.subject!)?.[field.key]?.value ?? undefined;
  if (valid(current)) return [];
  const value = valid(field.inherited)
    ? field.inherited
    : field.type.values.find(candidate => candidate !== setting.value.value);
  if (value === undefined) return [];
  return [{
    key: field.key,
    subject: field.subject,
    value: typeof value === 'string' ? { kind: 'enum', value } : value,
  }];
}

/** Keep an entered HP value when it already activates the selected rule. */
export function hpChoice(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  recipient?: string,
): {
  relation: NumericRelation;
  threshold: number;
  preset: number;
  subject?: { kind: 'actor'; id: string };
} | undefined {
  if (binding?.kind !== 'formula') return;
  const rule = formulaTemplateOf(bundle, binding.formula);
  if (!rule) return;
  if (rule.id === 'condition-group' && !rule.negate && (rule.terms === 1 || rule.operator === 'all')) {
    for (const term of Object.values(binding.inputs)) {
      const match = hpChoice(term, bundle, recipient);
      if (match) return match;
    }
    return;
  }
  if (!('input' in rule)) return;
  const input = binding.inputs[rule.input];
  if (input?.kind !== 'fact' || input.key !== 'hpRatio') return;
  if (input.scope !== 'owner' && !(input.scope === 'recipient' && Boolean(recipient))) return;
  if (rule.id === 'conditional-bonus' && (rule.otherwise !== 0 || rule.value === 0)) return;
  if (
    rule.id !== 'threshold-condition'
    && rule.id !== 'quantity-condition'
    && rule.id !== 'conditional-bonus'
    && rule.id !== 'bounded-stat-bonus'
  ) {
    return;
  }
  if (rule.threshold === undefined) return;
  const relation = rule.id === 'bounded-stat-bonus' ? 'gt' : rule.relation;
  const preset = relation === 'gt' || relation === 'gte'
    ? 1
    : relation === 'lt'
      ? rule.threshold / 2
      : rule.threshold;
  if (
    preset < 0
    || preset > 1
    || (relation === 'gt' && preset <= rule.threshold)
    || (relation === 'lt' && preset >= rule.threshold)
  ) {
    return;
  }
  return {
    relation,
    threshold: rule.threshold,
    preset,
    ...(input.scope === 'recipient' && recipient ? { subject: { kind: 'actor' as const, id: recipient } } : {}),
  };
}

export function calculatorFactValue(damage: DamageRequest, key: string, actorId: string, subject?: FactSubject) {
  const fact = subjectFacts(damage.facts, subject ?? { kind: 'actor', id: actorId })?.[key];
  return fact ? fact.value?.value ?? null : undefined;
}

export function hpMatches(
  choice: NonNullable<ReturnType<typeof hpChoice>>,
  value: ReturnType<typeof calculatorFactValue>,
) {
  return typeof value === 'number' && compareNumericRelation(value, choice.relation, choice.threshold);
}

function personalInfusion(
  project: Project,
  damage: DamageRequest,
  selected: SelectedHit,
  actor: string,
) {
  const { infusion } = selected.hit;
  if (!infusion) return;
  const build = project.candidate.actors.find(member => member.id === actor)?.build;
  if ((build?.constellation ?? 0) < (infusion.minConstellation ?? 0)) return false;
  const selectedFact = subjectFacts(damage.facts, { kind: 'actor', id: actor })?.[infusion.fact];
  return selectedFact ? (selectedFact.value?.kind === 'boolean' ? selectedFact.value.value : null) : undefined;
}

export function calculatorPartyInfusionOptions(
  project: Project,
  damage: DamageRequest,
  selected: SelectedHit,
  actor: string,
  _timeMs?: number,
  _recordId?: string,
  own = personalInfusion(project, damage, selected, actor),
) {
  if (selected.talent?.category !== 'normal') return new Map<PartyInfusionElement, string[]>();
  const builds = project.candidate.actors.flatMap(member => (member.build ? [member.build] : []));
  const weapon = project.candidate.actors.find(member => member.id === actor)?.build?.weapon;
  return partyInfusionOptions(selected.hit, weapon?.weaponType, builds, own);
}

export function calculatorHitElement(
  project: Project,
  damage: DamageRequest,
  selected: SelectedHit,
  actor: string,
  timeMs: number,
  recordId?: string,
  family = 'ordinary',
) {
  const { hit } = selected;
  const event = subjectFacts(damage.facts, { kind: 'event' });
  const observations = project.timeline.find(record => record.id === recordId)?.facts;
  const own = personalInfusion(project, damage, selected, actor);
  const infusion = family === 'ordinary' && (event?.[partyInfusionFact] ?? observations?.[partyInfusionFact])?.value;
  const party = infusion && infusion.kind === 'enum'
    ? [...calculatorPartyInfusionOptions(project, damage, selected, actor, timeMs, recordId, own).keys()]
      .find(element => element === infusion.value)
    : undefined;
  const elementByValue = hit.elementBy
    ? (event?.[hit.elementBy] ?? observations?.[hit.elementBy])?.value
    : undefined;
  const actorElements = project.candidate.actors.map(
    member => member.build?.character.identity.element ?? member.element,
  );
  return effectiveHitElement(hit, elementByValue, actorElements, own, party);
}

export function readCalculatorRadiance(damage: DamageRequest, actorId: string): string | undefined {
  const value = subjectFacts(damage.facts, { kind: 'actor', id: actorId })?.radiance?.value;
  return value?.kind === 'enum' ? value.value : undefined;
}

export function writeCalculatorRadiance(
  damage: DamageRequest,
  actorId: string,
  value: string,
  provenance: CalculationFact['provenance'] = 'explicit',
) {
  setCalculatorFact(damage, { key: 'radiance', value: { kind: 'enum', value } }, actorId, provenance);
}

export function readCalculatorPersonalInfusion(
  damage: DamageRequest,
  actorId: string,
  key: string,
): boolean | undefined {
  const value = subjectFacts(damage.facts, { kind: 'actor', id: actorId })?.[key]?.value;
  return value?.kind === 'boolean' ? value.value : undefined;
}

export function writeCalculatorPersonalInfusion(
  damage: DamageRequest,
  actorId: string,
  key: string,
  value: boolean,
  provenance: CalculationFact['provenance'] = 'explicit',
) {
  setCalculatorFact(damage, { key, value: { kind: 'boolean', value } }, actorId, provenance);
}

function baseMainPageFactKeys(selected: ReturnType<typeof findBuildHit>, constellation: number): Set<string> {
  const keys = new Set<string>(['critMode', 'reactionMode', partyInfusionFact]);
  for (const input of selected?.talent?.inputs ?? []) {
    keys.add(input.id);
  }
  if (selected?.hit.elementBy === 'absorbedElement') {
    keys.add('absorbedElement');
  }
  if (calculatorHitRadiance(selected)) {
    keys.add('radiance');
  }
  const infusion = calculatorPersonalInfusion(selected, constellation);
  if (infusion) {
    keys.add(infusion.key);
  }
  return keys;
}

/** Collect non-boolean event-level hit fields (e.g. stellarAttachments) shown in main-page hit conditions. */
export function calculatorMainPageEventFields(
  selected: ReturnType<typeof findBuildHit>,
  ownerId: string,
  constellation = 0,
): CalculatorMainPageEventField[] {
  if (!selected) return [];
  const occupied = baseMainPageFactKeys(selected, constellation);
  const unique = new Map<string, CalculatorMainPageEventField>();
  for (const field of calculatorHitFactFields(selected, ownerId, ownerId, constellation)) {
    if (
      field.subject?.kind !== 'event'
      || field.type.kind === 'boolean'
      || occupied.has(field.key)
      || unique.has(field.key)
    ) {
      continue;
    }
    const bounds = eventFieldBounds[field.key];
    unique.set(field.key, {
      ...field,
      ...(bounds ?? {}),
      label: field.label ?? bounds?.label,
    });
  }
  return [...unique.values()];
}

export function calculatorMainPageFactKeys(selected: ReturnType<typeof findBuildHit>, constellation = 0): Set<string> {
  const keys = baseMainPageFactKeys(selected, constellation);
  for (const field of calculatorMainPageEventFields(selected, 'owner', constellation)) {
    keys.add(field.key);
  }
  return keys;
}

/** Count party actors matching a `team-count` calculation binding (shared by reverse search & premise labels). */
export function countMatchingTeamActors(
  binding: Extract<CalculationBinding, { kind: 'team-count' }>,
  actors: readonly {
    id: string;
    element?: Project['candidate']['actors'][number]['element'];
    build?: Project['candidate']['actors'][number]['build'];
  }[],
  ownerId?: string,
): number {
  const owner = ownerId ? actors.find(actor => actor.id === ownerId) : undefined;
  const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
  let count = 0;
  const distinct = new Set<string>();
  for (const actor of actors) {
    if (binding.excludeOwner && actor.id === ownerId) continue;
    const element = actor.build?.character.identity.element ?? actor.element;
    const matches = binding.elements === 'owner'
      ? Boolean(ownerElement && element === ownerElement)
      : Boolean(element && (binding.elements as readonly string[]).includes(element));
    if (matches === (binding.match === 'include')) {
      distinct.add(element ?? actor.id);
      count = binding.distinctElements ? distinct.size : count + 1;
    }
    if (binding.cap !== undefined && count >= binding.cap) return binding.cap;
  }
  return count;
}
