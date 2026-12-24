import {
  compareNumericRelation,
  countMatchingTeamActors,
  formulaTemplateOf,
  isHexerei,
  suppliesMoonsign,
} from '@leyline/engine';
import type {
  Build,
  CalculationBinding,
  CalculationBundle,
  findBuildHit,
  Project,
} from '@leyline/schema';
import { realElementLabel } from '../../shared/workbench-labels';

export type TeamPremiseActor = {
  id: string;
  element?: Project['candidate']['actors'][number]['element'];
  build?: Build;
};

const TEAM_ELEMENT_ORDER = ['pyro', 'hydro', 'electro', 'cryo', 'anemo', 'geo', 'dendro'] as const;

function formatTeamCountRequirement(
  binding: Extract<CalculationBinding, { kind: 'team-count' }>,
  relation: 'gt' | 'gte' | 'lt' | 'lte' | 'eq',
  threshold: number,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string {
  const needed = relation === 'gt'
    ? Math.floor(threshold) + 1
    : relation === 'gte'
      ? Math.ceil(threshold)
      : undefined;
  const owner = ownerId ? actors.find(actor => actor.id === ownerId) : undefined;
  const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
  const elementOrderIndex = (el: string) =>
    TEAM_ELEMENT_ORDER.indexOf(el as typeof TEAM_ELEMENT_ORDER[number]);
  const targetElements = binding.elements === 'owner'
    ? (ownerElement && ownerElement !== 'physical' ? [ownerElement] : [])
    : [...binding.elements].sort((a, b) => elementOrderIndex(a) - elementOrderIndex(b));
  if (binding.match === 'include' && targetElements.length && (relation === 'gt' || relation === 'gte')) {
    const labels = targetElements.map(realElementLabel).join('/');
    const roleLabel = binding.excludeOwner ? '队友' : '角色';
    const countPrefix = needed && needed > 1 ? `${needed}名` : '';
    return `需要队内含${countPrefix}${labels}元素${roleLabel}`;
  }
  return '需要满足特定配队条件';
}

function unmetTeamBindingReason(
  binding: CalculationBinding | undefined,
  bundle: CalculationBundle,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string | undefined {
  if (!binding) return undefined;
  if (binding.kind === 'fact' && binding.scope === 'team') {
    const moonsignBearers = actors.filter(actor => Boolean(actor.build && suppliesMoonsign(actor.build))).length;
    if (binding.key === 'fullMoonsign' && moonsignBearers < 2) return '需要月兆·满辉（队内至少2名月兆角色）';
    if (binding.key === 'firstMoonsign' && moonsignBearers < 1) return '需要月兆·初辉（队内至少1名月兆角色）';
    const hexereiBearers = actors.filter(actor => Boolean(actor.build && isHexerei(actor.build))).length;
    if (binding.key === 'hexereiSecretRite' && hexereiBearers < 2) return '需要魔导·秘仪（队内至少2名魔导角色）';
    return undefined;
  }
  if (binding.kind !== 'formula') return undefined;
  const formula = formulaTemplateOf(bundle, binding.formula);
  if (!formula) return undefined;
  if (formula.id === 'condition-group') {
    if (formula.negate) return undefined;
    const reasons = Object.keys(binding.inputs)
      .sort()
      .map(key => unmetTeamBindingReason(binding.inputs[key], bundle, actors, ownerId));
    if (formula.operator === 'all' || formula.terms === 1) {
      const unmet = reasons.filter((reason): reason is string => Boolean(reason));
      return unmet.length ? [...new Set(unmet)].join('；') : undefined;
    }
    return reasons.length && reasons.every(Boolean) ? reasons[0] : undefined;
  }
  if ((formula.id === 'quantity-condition' || formula.id === 'threshold-condition') && formula.threshold !== undefined) {
    const input = binding.inputs[formula.input];
    if (input?.kind !== 'team-count') return undefined;
    const count = countMatchingTeamActors(input, actors, ownerId);
    if (!compareNumericRelation(count, formula.relation, formula.threshold)) {
      return formatTeamCountRequirement(input, formula.relation, formula.threshold, actors, ownerId);
    }
  }
  return undefined;
}

/** Describe unmet team composition premises (e.g. fullMoonsign or teammate element counts) for a hit. */
export function hitUnmetTeamPremise(
  selected: ReturnType<typeof findBuildHit>,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string | undefined {
  if (!selected) return undefined;
  const branches = Object.values(selected.hit.damage);
  if (!branches.length) return undefined;
  const reasons = branches.map(
    branch => unmetTeamBindingReason(branch.predicate, selected.entity.calculation.bundle, actors, ownerId),
  );
  return reasons.every(Boolean) ? reasons[0] : undefined;
}
