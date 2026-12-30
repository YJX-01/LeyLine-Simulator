import {
  type CalculationBinding,
  type CalculationBundle,
  type Project,
  type Talent,
  type ValueType,
  definitionKey,
} from '@leyline/schema';
import { isHexerei, readActorEnergyCapacity, suppliesMoonsign } from './effects';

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

type RawFactDep = {
  key: string;
  scope: Extract<CalculationBinding, { kind: 'fact' }>['scope'];
  type: ValueType;
  at: Extract<CalculationBinding, { kind: 'fact' }>['at'];
};

export function collectBindingFactDeps(binding: CalculationBinding | undefined, out: RawFactDep[] = []): RawFactDep[] {
  if (!binding) return out;
  if (binding.kind === 'formula') {
    for (const term of Object.values(binding.inputs)) collectBindingFactDeps(term, out);
  } else if (binding.kind === 'fact') {
    out.push({ key: binding.key, scope: binding.scope, type: binding.type, at: binding.at });
  }
  return out;
}

/** Return the set of hit-level input IDs declared on a character definition, or `undefined` when none exist. */
export function entityHitInputKeys(
  entity: { kind?: string; talents?: readonly Pick<Talent, 'inputs'>[] } | undefined,
): ReadonlySet<string> | undefined {
  if (entity?.kind !== 'character-definition' || !entity.talents?.length) return undefined;
  const keys = new Set<string>();
  for (const talent of entity.talents) {
    for (const input of talent.inputs ?? []) {
      keys.add(input.id);
    }
  }
  return keys.size ? keys : undefined;
}

/** Collect non-derived dynamic fact dependencies from an effect's predicate and value bindings. */
export function effectDynamicFactDeps(
  effect: { predicate?: CalculationBinding; value?: CalculationBinding },
  options?: { excludeKeys?: ReadonlySet<string>; hitInputKeys?: ReadonlySet<string> },
): { predicate: RawFactDep[]; value: RawFactDep[] } {
  const keep = (dep: RawFactDep) =>
    !(dep.scope === 'team' && derivedTeamFactKeys.has(dep.key)) && !options?.excludeKeys?.has(dep.key);
  return {
    predicate: collectBindingFactDeps(effect.predicate).filter(keep),
    value: collectBindingFactDeps(effect.value).filter(
      dep => keep(dep) && !(dep.scope === 'query' && options?.hitInputKeys?.has(dep.key)),
    ),
  };
}

/** True when an effect is permanently triggered with zero explicit/window/fact-actor/dynamic-fact conditions. */
export function isUnconditionalPermanentEffect(
  effect: {
    trigger: { kind: string };
    application?: string;
    windowFact?: unknown;
    recipient: { role: string };
    predicate?: CalculationBinding;
    value?: CalculationBinding;
  },
  options?: { excludeKeys?: ReadonlySet<string>; hitInputKeys?: ReadonlySet<string> },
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

type TeamCountActors = readonly {
  id: string;
  element?: Project['candidate']['actors'][number]['element'];
  build?: Project['candidate']['actors'][number]['build'];
}[];

function resolveTeamActorCount(
  binding: Extract<CalculationBinding, { kind: 'team-count' }>,
  actors: TeamCountActors,
  ownerId: string | undefined,
  strict: boolean,
): number | undefined {
  const owner = ownerId ? actors.find(actor => actor.id === ownerId) : undefined;
  const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
  const relative = binding.elements === 'owner';
  if (strict && relative && !ownerElement) return undefined;
  const distinct = new Set<string>();
  let count = 0;
  for (const actor of actors) {
    if (binding.excludeOwner && actor.id === ownerId) continue;
    const element = actor.build?.character.identity.element ?? actor.element;
    const self = relative && actor.id === ownerId;
    if (strict && !self && !element) return undefined;
    const matches = relative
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

/** Count party actors matching a `team-count` calculation binding (shared by reverse search, premise labels & static predicates). */
export function countMatchingTeamActors(
  binding: Extract<CalculationBinding, { kind: 'team-count' }>,
  actors: TeamCountActors,
  ownerId?: string,
): number {
  return resolveTeamActorCount(binding, actors, ownerId, false)!;
}

/** Derive static party composition boolean facts shared by calculator and timeline evaluation. */
export function buildStaticTeamFacts(actors: Project['candidate']['actors']): Record<string, boolean> {
  const elements = new Set<string>();
  let moonsignCount = 0;
  let hexereiCount = 0;
  for (const actor of actors) {
    const el = actor.build?.character.identity.element ?? actor.element;
    if (el) elements.add(el);
    if (actor.build && suppliesMoonsign(actor.build)) moonsignCount++;
    if (actor.build && isHexerei(actor.build)) hexereiCount++;
  }
  return {
    threeTeamElements: elements.size >= 3,
    firstMoonsign: moonsignCount >= 1,
    fullMoonsign: moonsignCount >= 2,
    hexereiSecretRite: hexereiCount >= 2,
  };
}

function evaluateStaticNumericInput(
  input: CalculationBinding | undefined,
  ownerId: string,
  project: Project,
): number | undefined {
  if (!input) return undefined;
  const actors = project.candidate.actors;
  const owner = actors.find(actor => actor.id === ownerId);
  if (input.kind === 'actor-state') {
    if (input.actor.role !== 'owner' || !owner?.build) return undefined;
    if (input.property === 'constellation') return owner.build.constellation;
    return input.property === 'ascension' ? owner.build.ascension : undefined;
  }
  if (input.kind === 'attribute' && input.actor.role === 'owner' && input.key.id === 'attribute.energyCapacity') {
    return readActorEnergyCapacity(project, owner);
  }
  if (input.kind === 'team-count') {
    return resolveTeamActorCount(input, actors, ownerId, true);
  }
  if (input.kind === 'team-region') {
    let count = 0;
    for (const actor of actors) {
      if (input.excludeOwner && actor.id === ownerId) continue;
      const region = actor.build?.character.identity.region;
      if (region === undefined) return undefined;
      if ((region === input.region) !== (input.match === 'exclude')) count++;
    }
    return count;
  }
  return undefined;
}

function evaluateStaticPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle | TemplateLookup,
  evalNumeric: (input: CalculationBinding | undefined) => number | undefined,
  teamFacts?: Record<string, boolean>,
): boolean | undefined {
  if (!binding) return teamFacts ? true : undefined;
  if (binding.kind === 'fact') {
    return teamFacts && binding.scope === 'team' && derivedTeamFactKeys.has(binding.key)
      ? teamFacts[binding.key]
      : undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const template = formulaTemplateOf(bundle, binding.formula);
  if (!template) return undefined;
  if (template.id === 'condition-group') {
    const terms = Object.values(binding.inputs).map(term =>
      evaluateStaticPredicate(term, bundle, evalNumeric, teamFacts),
    );
    return reduceConditionGroup(template.operator, template.negate, terms);
  }
  if ((template.id === 'threshold-condition' || template.id === 'quantity-condition') && template.threshold !== undefined) {
    const num = evalNumeric(binding.inputs[template.input]);
    return num === undefined ? undefined : compareNumericRelation(num, template.relation, template.threshold);
  }
  return undefined;
}

export function staticRankSatisfied(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  options: { constellation?: number; ascension?: number },
): boolean | undefined {
  return evaluateStaticPredicate(binding, bundle, input => {
    if (input?.kind !== 'actor-state') return undefined;
    return input.property === 'constellation' ? options.constellation : options.ascension;
  });
}

/** Statically evaluate team, constellation, ascension, and energy permanent predicates across calculator and timeline. */
export function evaluateStaticPermanentPredicate(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle | TemplateLookup,
  ownerId: string,
  project: Project,
  teamFacts: Record<string, boolean>,
): boolean | undefined {
  return evaluateStaticPredicate(binding, bundle, input => evaluateStaticNumericInput(input, ownerId, project), teamFacts);
}
