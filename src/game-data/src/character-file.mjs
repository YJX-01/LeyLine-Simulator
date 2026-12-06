import { assembleEquipment } from './equipment-metadata.mjs';
import {
  definitionKey,
  freezeValidatedArtifactSet,
  freezeValidatedCharacter,
  freezeValidatedWeapon,
  structuredArtifactSetDefinitionSchema,
  structuredCharacterDefinitionSchema,
  structuredWeaponDefinitionSchema,
} from '@leyline/schema';
import { createCalculationLibraryOverlay } from './calculation-library.mjs';
import { createContentLinker } from './link-content.mjs';
import { assembleCharacter } from './character-metadata.mjs';
import standardCurves from '../data/tables/character-curves.json';
import common from '../data/calculation/common.json';
import reactions from '../data/calculation/reactions.json';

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

export function linkCharacterFile(metadata, dataVersion, collectCalculationRoots, curves = standardCurves, freeze = false) {
  const character = assembleCharacter(metadata, curves, dataVersion);
  const library = createCalculationLibraryOverlay(common, reactions, [character]);
  return createContentLinker({ schemas: freeze ? frozenSchemas : mutableSchemas, collectCalculationRoots, library }).character(character);
}

export function linkEquipmentFile(metadata, collectCalculationRoots, freeze = false) {
  const entity = assembleEquipment(metadata);
  const library = createCalculationLibraryOverlay(common, reactions, [entity]);
  const linker = createContentLinker({ schemas: freeze ? frozenSchemas : mutableSchemas, collectCalculationRoots, library });
  return entity.kind === 'weapon-definition' ? linker.weapon(entity) : linker.set(entity);
}
