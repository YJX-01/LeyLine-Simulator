import {
  isBuffModifierVisibleInView,
  isDamageConditionalTarget,
  resolveAttributeDomain,
  type AttributeDefinition,
  type BuffViewProfile,
  type Build,
  type CalculationBinding,
  type EffectDefinition,
} from '@leyline/schema';
import { grantedBuildEffects } from './grants';

type VisibilityGrant = Pick<
  ReturnType<typeof grantedBuildEffects>[number],
  'effect' | 'entity' | 'scene' | 'resonance' | 'gleam' | 'field'
>;

export function effectTargetId(effect: EffectDefinition): string {
  return effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
}

export function collectAttributeReads(binding: CalculationBinding | undefined, out: Set<string>): void {
  if (!binding) return;
  if (binding.kind === 'attribute' || binding.kind === 'team-attribute' || binding.kind === 'enemy') {
    out.add(binding.key.id);
    return;
  }
  if (binding.kind === 'formula') {
    for (const input of Object.values(binding.inputs)) {
      collectAttributeReads(input, out);
    }
  }
}

function collectBundleAttributes(actors: readonly { id: string; build?: Build }[]): Map<string, AttributeDefinition> {
  const byId = new Map<string, AttributeDefinition>();
  for (const actor of actors) {
    const build = actor.build;
    if (!build) continue;
    const entities = [build.character, ...(build.weapon ? [build.weapon] : []), ...build.sets];
    for (const entity of entities) {
      for (const attribute of entity.calculation.bundle.attributes) {
        if (attribute.domain && !byId.has(attribute.identity.id)) {
          byId.set(attribute.identity.id, attribute);
        }
      }
    }
  }
  return byId;
}

/**
 * Determine which `damage-conditional` attributes (such as `attribute.energyRecharge`
 * or `attribute.healingBonus`) are actually read by any damage-affecting formula or
 * conversion effect across the current party's builds.
 */
export function collectTeamConsumedConditionalTargets(
  actors: readonly { id: string; build?: Build }[],
): Set<string> {
  const attributes = collectBundleAttributes(actors);
  const allGrants: ReturnType<typeof grantedBuildEffects>[number][] = [];
  const consumed = new Set<string>();

  for (const actor of actors) {
    const build = actor.build;
    if (!build) continue;
    for (const grant of grantedBuildEffects(build)) {
      allGrants.push(grant);
    }
    for (const talent of build.character.talents) {
      for (const hit of talent.hits) {
        for (const variant of Object.values(hit.damage)) {
          if (!variant) continue;
          if ('bindings' in variant && variant.bindings) {
            for (const binding of Object.values(variant.bindings)) {
              collectAttributeReads(binding, consumed);
            }
          }
          if ('predicate' in variant && variant.predicate) {
            collectAttributeReads(variant.predicate, consumed);
          }
        }
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const grant of allGrants) {
      const target = effectTargetId(grant.effect);
      const isDamageTarget = resolveAttributeDomain(target, attributes) === 'damage' || consumed.has(target);
      if (!isDamageTarget) continue;
      const before = consumed.size;
      collectAttributeReads(grant.effect.value, consumed);
      collectAttributeReads(grant.effect.predicate, consumed);
      if (consumed.size > before) changed = true;
    }
  }

  const conditional = new Set<string>();
  for (const target of consumed) {
    if (isDamageConditionalTarget(target, attributes)) {
      conditional.add(target);
    }
  }
  return conditional;
}

export function isGrantVisibleInView(
  grant: VisibilityGrant,
  profile: BuffViewProfile,
  consumedConditionalTargets?: ReadonlySet<string>,
): boolean {
  const target = effectTargetId(grant.effect);
  const isGlobal = Boolean(grant.scene || grant.resonance || grant.gleam || grant.field);
  const card = isGlobal
    ? undefined
    : grant.entity.metadata.calculator?.buffs?.[grant.effect.buff?.id ?? grant.effect.identity.id];
  return isBuffModifierVisibleInView(target, profile, {
    card,
    attributes: grant.entity.calculation.bundle.attributes,
    consumedConditionalTargets,
  });
}

export function isBuffVisibleInView(
  grants: readonly VisibilityGrant[],
  profile: BuffViewProfile,
  consumedConditionalTargets?: ReadonlySet<string>,
): boolean {
  return grants.some(grant => isGrantVisibleInView(grant, profile, consumedConditionalTargets));
}
