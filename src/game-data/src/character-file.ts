import { assembleEquipment, type EquipmentMetadata } from './equipment-metadata.ts';
import {
  definitionKey,
  freezeValidatedArtifactSet,
  freezeValidatedCharacter,
  freezeValidatedWeapon,
  structuredArtifactSetDefinitionSchema,
  structuredCharacterDefinitionSchema,
  structuredWeaponDefinitionSchema,
  type ArtifactSetDefinition,
  type CalculationBundle,
  type CalculationDiagnostic,
  type CharacterDefinition,
  type CharacterMetadata,
  type WeaponDefinition,
} from '@leyline/schema';
import { createCalculationLibraryOverlay } from './calculation-library.ts';
import { createContentLinker } from './link-content.ts';
import { assembleCharacter } from './character-metadata.ts';
import standardCurves from '../data/tables/character-curves.json' with { type: 'json' };
import common from '../data/calculation/common.json' with { type: 'json' };
import reactions from '../data/calculation/reactions.json' with { type: 'json' };

export type CollectCalculationRootsFn = (
  library: unknown,
  input: unknown,
) =>
  | { ok: true; bundle: CalculationBundle; diagnostics: CalculationDiagnostic[] }
  | { ok: false; diagnostics: CalculationDiagnostic[] };

const mutableSchemas = {
  definitionKey,
  structuredCharacterDefinitionSchema,
  structuredWeaponDefinitionSchema,
  structuredArtifactSetDefinitionSchema,
};

const frozenSchemas = {
  definitionKey,
  structuredCharacterDefinitionSchema: { parse: freezeValidatedCharacter },
  structuredWeaponDefinitionSchema: { parse: freezeValidatedWeapon },
  structuredArtifactSetDefinitionSchema: { parse: freezeValidatedArtifactSet },
};

export function linkCharacterFile(
  metadata: CharacterMetadata,
  dataVersion: string,
  collectCalculationRoots: CollectCalculationRootsFn,
  curves: Record<string, unknown> = standardCurves,
  freeze = false,
): CharacterDefinition {
  const character = assembleCharacter(metadata, curves, dataVersion);
  const library = createCalculationLibraryOverlay(common, reactions, [character]);
  return createContentLinker({
    schemas: freeze ? frozenSchemas : mutableSchemas,
    collectCalculationRoots,
    library,
  }).character(character);
}

export function linkEquipmentFile<T extends WeaponDefinition | ArtifactSetDefinition>(
  metadata: T['metadata'],
  collectCalculationRoots: CollectCalculationRootsFn,
  freeze = false,
): T {
  const entity = assembleEquipment(metadata as EquipmentMetadata);
  const library = createCalculationLibraryOverlay(common, reactions, [entity]);
  const linker = createContentLinker({
    schemas: freeze ? frozenSchemas : mutableSchemas,
    collectCalculationRoots,
    library,
  });
  return (entity.kind === 'weapon-definition' ? linker.weapon(entity) : linker.set(entity)) as T;
}
