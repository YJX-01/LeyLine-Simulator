import { hitInvocations } from '@leyline/schema/hit-bindings';
import { characterExpression } from '@leyline/schema/buffs';
import type {
  CalculationBinding,
  CalculationBundle,
  CalculationDiagnostic,
  DefinitionRef,
  StructuredArtifactSetDefinition,
  StructuredCharacterDefinition,
  StructuredWeaponDefinition,
} from '@leyline/schema';

export interface ContentLinkerSchemas {
  definitionKey: (reference: DefinitionRef) => string;
  structuredCharacterDefinitionSchema: { parse: (input: unknown) => StructuredCharacterDefinition };
  structuredWeaponDefinitionSchema: { parse: (input: unknown) => StructuredWeaponDefinition };
  structuredArtifactSetDefinitionSchema: { parse: (input: unknown) => StructuredArtifactSetDefinition };
}

export type CollectCalculationRootsResult =
  | { ok: true; bundle: CalculationBundle; diagnostics?: CalculationDiagnostic[] }
  | { ok: false; diagnostics: CalculationDiagnostic[] };

type LinkableEntity = StructuredCharacterDefinition | StructuredWeaponDefinition | StructuredArtifactSetDefinition;

const bundleCollections = ['tables', 'formulas', 'attributes', 'effects', 'stateMachines', 'aggregates'] as const;

function hasLinkableShape(input: unknown, kind: 'character' | 'weapon' | 'set'): input is LinkableEntity {
  if (!input || typeof input !== 'object') return false;
  const record = input as Record<string, unknown>;
  const calculation = record.calculation as Record<string, unknown> | undefined;
  const attributes = record.attributes as Record<string, unknown> | undefined;
  return Boolean(
    Array.isArray(record.sources)
    && calculation && typeof calculation === 'object'
    && calculation.bundle && typeof calculation.bundle === 'object'
    && Array.isArray(calculation.ruleIds)
    && (kind !== 'character'
      || (attributes && typeof attributes === 'object' && attributes.outputs
        && Array.isArray(record.talents) && Array.isArray(record.passives) && Array.isArray(record.constellations))),
  );
}

/** Link current authored content against an explicitly supplied library. */
export function createContentLinker<TLibrary = CalculationBundle>({
  schemas,
  collectCalculationRoots,
  library,
}: {
  schemas: ContentLinkerSchemas;
  collectCalculationRoots: (library: TLibrary, request: unknown) => CollectCalculationRootsResult;
  library: TLibrary;
}): {
  character(input: unknown): StructuredCharacterDefinition;
  weapon(input: unknown): StructuredWeaponDefinition;
  set(input: unknown): StructuredArtifactSetDefinition;
} {
  const referenceKey = (reference: DefinitionRef): string => schemas.definitionKey(reference);
  const bindingRoots = (binding: CalculationBinding, roots: DefinitionRef[]): void => {
    if (binding.kind === 'attribute' || binding.kind === 'enemy' || binding.kind === 'team-attribute') roots.push(binding.key);
    if (binding.kind === 'formula') {
      roots.push(binding.formula);
      Object.values(binding.inputs).forEach(value => bindingRoots(value, roots));
    }
  };

  function link<T extends LinkableEntity>(
    input: unknown,
    schema: { parse: (value: unknown) => T },
    kind: 'character' | 'weapon' | 'set',
  ): T {
    const entity = (hasLinkableShape(input, kind) ? input : schema.parse(input)) as T;
    const roots: DefinitionRef[] = [];
    const sourceIds = new Set<string>(entity.sources);
    const families = new Set<string>(entity.calculation.bundle.damageFamilies ?? []);
    for (const collection of bundleCollections) {
      roots.push(...entity.calculation.bundle[collection].map(definition => definition.identity));
    }
    entity.calculation.bundle.sources.forEach(source => sourceIds.add(source.id));
    roots.push(...entity.calculation.ruleIds);

    if (kind === 'character') {
      const character = entity as StructuredCharacterDefinition;
      if (character.talents.some(talent => talent.heals?.length)) {
        roots.push({ namespace: 'builtin', id: 'attribute.incomingHealingBonus' });
      }
      roots.push(
        ...[
          'shieldStrength', 'shieldAbsorption', 'shieldAbsorptionCap', 'shieldAbsorptionAdded',
          'summonInitialHp', 'talentHealingChance', 'paleHymnFromMoonsong', 'bondOfLifeFromHealing',
          'directEnergyRestored', 'staminaRestored', 'chargedAttackSpeed', 'effectiveShieldAbsorption',
          'actorEndureDelta', 'reaction.electro-charged.rangeBonus',
        ].map(key => ({ namespace: 'builtin', id: 'attribute.' + key })),
        ...(character.calculation.resonances ?? []).flatMap(rule => rule.ruleIds),
      );
      roots.push(...(character.calculation.gleam?.ruleIds ?? []));
      for (const id of [
        'attribute.reaction.transformative.damageBonus',
        'attribute.reaction.stellar-swirl.damageBonus',
        'attribute.reaction.lunar.damageBonus',
        ...['physical', 'anemo', 'cryo', 'dendro', 'electro', 'geo', 'hydro', 'pyro'].map(element => 'target.resistance.' + element),
        'scene.autumn-platform.pyro',
        'scene.autumn-platform.cryo',
        ...['sprint', 'glide', 'swim', 'climb'].map(mode => 'attribute.staminaCostReduction.' + mode),
      ]) {
        roots.push({ namespace: 'builtin', id });
      }
      if (character.talents.some(t => t.cooldownParameter)) {
        roots.push({ namespace: 'builtin', id: 'attribute.skillCooldownReduction' });
      }
      roots.push(
        ...Object.values(character.attributes.outputs),
        ...character.passives.flatMap(passive => passive.ruleIds),
        ...character.constellations.flatMap(constellation => constellation.ruleIds),
      );
      for (const talent of character.talents) {
        roots.push(...talent.ruleIds);
        for (const heal of talent.heals ?? []) {
          for (const term of [
            heal.condition,
            heal.basisFactor,
            heal.basisAmount,
            typeof heal.multiplier === 'object' ? heal.multiplier.condition : undefined,
          ]) {
            if (term !== undefined) bindingRoots(characterExpression(term, character.metadata), roots);
          }
        }
        talent.sources.forEach(source => sourceIds.add(source));
        for (const hit of talent.hits) {
          hit.sources.forEach(source => sourceIds.add(source));
          Object.keys(hit.damage).forEach(family => families.add(family));
          const invocations = hitInvocations(hit, talent.category === 'normal' ? character.identity.weaponType : undefined);
          for (const invocation of invocations) {
            roots.push(invocation.formula, ...invocation.captures.flatMap(capture => capture.attributes));
            Object.values(invocation.bindings).forEach(binding => bindingRoots(binding, roots));
            if (invocation.predicate) bindingRoots(invocation.predicate, roots);
          }
        }
      }
    } else {
      const owners: readonly { ruleIds?: readonly DefinitionRef[]; hits?: StructuredWeaponDefinition['hits'] }[] = kind === 'weapon'
        ? [entity as StructuredWeaponDefinition]
        : (entity as StructuredArtifactSetDefinition).effects;
      for (const owner of owners) {
        roots.push(...(owner.ruleIds ?? []));
        for (const hit of owner.hits ?? []) {
          for (const invocation of hitInvocations(hit)) {
            roots.push(invocation.formula);
            Object.values(invocation.bindings).forEach(binding => bindingRoots(binding, roots));
            if (invocation.predicate) bindingRoots(invocation.predicate, roots);
          }
        }
      }
    }

    const unique = [...new Map(roots.map(reference => [referenceKey(reference), reference])).values()];
    const result = collectCalculationRoots(library, { roots: unique, sourceIds: [...sourceIds], families: [...families] });
    if (!result.ok) throw new Error(entity.id + ': ' + JSON.stringify(result.diagnostics));
    return schema.parse({ ...entity, calculation: { ...entity.calculation, bundle: result.bundle } });
  }

  return {
    character: input => link(input, schemas.structuredCharacterDefinitionSchema, 'character'),
    weapon: input => link(input, schemas.structuredWeaponDefinitionSchema, 'weapon'),
    set: input => link(input, schemas.structuredArtifactSetDefinitionSchema, 'set'),
  };
}
