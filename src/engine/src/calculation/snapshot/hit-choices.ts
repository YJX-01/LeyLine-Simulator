import {
  characterHitRef,
  equipmentHits,
  findBuildHit,
  type Build,
  type CalculationBinding,
  type CalculationBundle,
  type CalculatorDamageGroup,
  type CharacterDefinition,
  type Element,
  type HitRef,
  type Project,
} from '@leyline/schema';
import { authoredHitEntries } from '@leyline/schema/hit-bindings';
import {
  compareNumericRelation,
  formulaTemplateOf,
  staticRankSatisfied,
  type NumericRelation,
} from '../runtime/condition-presets';
import { isHexerei, suppliesMoonsign } from '../runtime/effects';
import { countMatchingTeamActors } from './conditions';

export type TeamPremiseActor = {
  id: string;
  element?: Project['candidate']['actors'][number]['element'];
  build?: Build;
};

export type TeamPremiseRequirement =
  | { kind: 'fullMoonsign' }
  | { kind: 'firstMoonsign' }
  | { kind: 'hexereiSecretRite' }
  | {
    kind: 'team-count';
    binding: Extract<CalculationBinding, { kind: 'team-count' }>;
    relation: NumericRelation;
    threshold: number;
  };

export type HitLockReason =
  | { kind: 'constellation'; rank: number }
  | { kind: 'ascension'; rank: number }
  | { kind: 'rank-replaced' };

type EquipmentHitEntry = ReturnType<typeof equipmentHits>[number];

export interface EnumeratedCharacterHit {
  origin: 'talent' | 'weapon' | 'set';
  entity: CharacterDefinition | NonNullable<Build['weapon']> | Build['sets'][number];
  talent?: CharacterDefinition['talents'][number];
  hit: CharacterDefinition['talents'][number]['hits'][number] | EquipmentHitEntry['hit'];
  ref: HitRef;
  skillId: string;
  group: CalculatorDamageGroup;
  element: Element;
  available: boolean;
  lockReason?: HitLockReason;
  independent: boolean;
  families: string[];
  teamPremiseMet: boolean;
  unmetTeamPremises: TeamPremiseRequirement[];
  name: string;
  alias?: string;
  code?: string;
}

function deduplicateRequirements(requirements: readonly TeamPremiseRequirement[]): TeamPremiseRequirement[] {
  const seen = new Set<string>();
  const unique: TeamPremiseRequirement[] = [];
  for (const requirement of requirements) {
    const key = JSON.stringify(requirement);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(requirement);
  }
  return unique;
}

/** Collect unmet team-composition premises (moonsign, hexerei, element counts) from a calculation binding. */
function collectUnmetTeamPremises(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): TeamPremiseRequirement[] {
  if (!binding) return [];
  if (binding.kind === 'fact' && binding.scope === 'team') {
    const moonsignBearers = actors.filter(actor => Boolean(actor.build && suppliesMoonsign(actor.build))).length;
    if (binding.key === 'fullMoonsign' && moonsignBearers < 2) return [{ kind: 'fullMoonsign' }];
    if (binding.key === 'firstMoonsign' && moonsignBearers < 1) return [{ kind: 'firstMoonsign' }];
    const hexereiBearers = actors.filter(actor => Boolean(actor.build && isHexerei(actor.build))).length;
    if (binding.key === 'hexereiSecretRite' && hexereiBearers < 2) return [{ kind: 'hexereiSecretRite' }];
    return [];
  }
  if (binding.kind !== 'formula') return [];
  const formula = formulaTemplateOf(bundle, binding.formula);
  if (!formula) return [];
  if (formula.id === 'condition-group') {
    if (formula.negate) return [];
    const results = Object.keys(binding.inputs)
      .sort()
      .map(key => collectUnmetTeamPremises(binding.inputs[key], bundle, actors, ownerId));
    if (formula.operator === 'all' || formula.terms === 1) {
      return deduplicateRequirements(results.flat());
    }
    return results.length && results.every(list => list.length > 0) ? results[0] : [];
  }
  if ((formula.id === 'quantity-condition' || formula.id === 'threshold-condition') && formula.threshold !== undefined) {
    const input = binding.inputs[formula.input];
    if (input?.kind !== 'team-count') return [];
    const count = countMatchingTeamActors(input, actors, ownerId);
    if (!compareNumericRelation(count, formula.relation, formula.threshold)) {
      return [{
        kind: 'team-count',
        binding: input,
        relation: formula.relation,
        threshold: formula.threshold,
      }];
    }
  }
  return [];
}

/** Return unmet team premises for a resolved hit; returns non-empty only when every damage branch fails. */
function hitUnmetTeamPremises(
  selected: ReturnType<typeof findBuildHit>,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): TeamPremiseRequirement[] {
  if (!selected) return [];
  const branches = Object.values(selected.hit.damage);
  if (!branches.length) return [];
  const branchRequirements = branches.map(
    branch => collectUnmetTeamPremises(branch.predicate, selected.entity.calculation.bundle, actors, ownerId),
  );
  return branchRequirements.every(list => list.length > 0) ? branchRequirements[0] : [];
}

/** Enumerate character talent hits (supporting build-less previews) and equipped weapon/set hits with lock and team metadata. */
export function enumerateCharacterHits(
  character: CharacterDefinition,
  build?: Build,
  actors?: readonly TeamPremiseActor[],
  ownerId?: string,
): EnumeratedCharacterHit[] {
  const display = character.metadata.calculator;
  const resolvedOwnerId = ownerId ?? 'owner';
  const teamActors = actors ?? (build ? [{ id: resolvedOwnerId, element: build.character.identity.element, build }] : undefined);
  const choices: EnumeratedCharacterHit[] = [];

  for (const talent of character.talents) {
    const grants = new Map(authoredHitEntries(character.metadata, talent.id).map(entry => [entry.hit.id, entry.unlock]));
    for (const hit of talent.hits) {
      const families = Object.keys(hit.damage);
      const unlock = grants.get(hit.id);
      const ref = characterHitRef(character, hit.id);
      const selected = build ? findBuildHit(build, ref) : undefined;
      const branches = selected ? Object.values(selected.hit.damage) : [];
      const rankReplaced = Boolean(
        build && selected && branches.length > 0 && branches.every(
          branch => staticRankSatisfied(branch.predicate, selected.entity.calculation.bundle, {
            constellation: build.constellation,
            ascension: build.ascension,
          }) === false,
        ),
      );
      const lockReason: HitLockReason | undefined = build && unlock && build[unlock.state] < unlock.rank
        ? { kind: unlock.state, rank: unlock.rank }
        : rankReplaced
          ? { kind: 'rank-replaced' }
          : undefined;
      const independent = !talent.noIndependentDamage || hit.origin === 'triggered';
      const available = !lockReason && families.length > 0 && independent;
      const unmetTeamPremises = available && selected && teamActors?.length
        ? hitUnmetTeamPremises(selected, teamActors, resolvedOwnerId)
        : [];
      const card = display?.hits?.[hit.id];
      choices.push({
        origin: 'talent',
        entity: character,
        talent,
        hit,
        ref,
        skillId: talent.id,
        group: hit.category,
        element: hit.element as Element,
        available,
        ...(lockReason ? { lockReason } : {}),
        independent,
        families,
        teamPremiseMet: unmetTeamPremises.length === 0,
        unmetTeamPremises,
        name: hit.name,
        ...(card?.alias ? { alias: card.alias } : {}),
        ...(card?.code ? { code: card.code } : {}),
      });
    }
  }

  if (build) {
    for (const { entity, ref, hit } of equipmentHits(build)) {
      const origin = entity.kind === 'weapon-definition' ? 'weapon' : 'set';
      const card = entity.metadata.calculator?.hits?.[hit.id];
      choices.push({
        origin,
        entity,
        hit,
        ref,
        skillId: entity.id,
        group: hit.category ?? origin,
        element: hit.element as Element,
        available: true,
        independent: true,
        families: Object.keys(hit.damage),
        teamPremiseMet: true,
        unmetTeamPremises: [],
        name: hit.name,
        ...(card?.alias ? { alias: card.alias } : {}),
        ...(card?.code ? { code: card.code } : {}),
      });
    }
  }

  return choices;
}
