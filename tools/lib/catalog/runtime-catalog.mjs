import { withModuleLoader } from '../shared/module-loader.mjs';
import { repoPath } from '../shared/repo.mjs';
import { readCalculationLibrary } from './calculation-library.mjs';
import { catalogInventory, readCalculationData } from './catalog-data.mjs';
import { readContentSource } from './content-source.mjs';
import { DATA_VERSION, createContentLinker } from './domain-modules.mjs';

const folders = {
  characters: 'characters',
  weapons: 'weapons',
  sets: 'artifact-sets',
  actions: 'actions',
};

function readTableEntry(relPath) {
  return readContentSource(repoPath('src/game-data/data', relPath));
}

export function catalogList(inventory = catalogInventory()) {
  return {
    version: inventory.dataVersion,
    characters: inventory.characters.map(id => {
      const { identity } = readTableEntry(`characters/${id}.json`);
      return { id, name: identity.name, element: identity.element, weaponType: identity.weaponType };
    }),
    weapons: inventory.weapons.map(id => {
      const weapon = readTableEntry(`weapons/${id}.json`);
      return { id, name: weapon.name, weaponType: weapon.weaponType, rarity: weapon.rarity };
    }),
    sets: inventory.sets.map(id => {
      const { name, rarity, rarities, slots } = readTableEntry(`artifact-sets/${id}.json`);
      return { id, name, rarity, rarities, slots };
    }),
  };
}

async function loadDomainModules(loader) {
  return loader.loadMany(['/src/schema/src/index.ts', '/src/engine/src/index.ts']);
}

export async function createRuntimeCatalog(selection, { loader } = {}) {
  const inventory = selection ? { dataVersion: DATA_VERSION, ...selection } : catalogInventory();
  const [schemas, engine] = loader
    ? await loadDomainModules(loader)
    : await withModuleLoader(loadDomainModules);

  const definitions = new Map();
  const library = readCalculationLibrary(path => {
    const definition = readCalculationData(path);
    definitions.set(path, definition);
    return definition;
  }, inventory);
  const compiled = engine.compileCalculation(library);
  if (!compiled.ok) {
    throw new Error(JSON.stringify(compiled.diagnostics));
  }
  const linker = createContentLinker({ schemas, ...engine, library: compiled.program });

  async function get(group, id) {
    if (!inventory[group]?.includes(id)) {
      throw new Error(`Undefined catalog entry: ${group}/${id}`);
    }
    const definition = definitions.get(`src/game-data/data/${folders[group]}/${id}.json`);
    if (group === 'characters') {
      schemas.characterMetadataSchema.parse(definition.metadata);
      return linker.character(definition);
    }
    if (group === 'weapons') return linker.weapon(definition);
    if (group === 'sets') return linker.set(definition);

    const actions = schemas.characterActionsDefinitionSchema.parse(definition);
    let linked = actions;
    if (actions.calculation) {
      const sourceIds = [
        ...new Set([
          ...actions.sources,
          ...actions.actions.flatMap(action => action.sources),
          ...actions.gaps.flatMap(gap => gap.sources),
        ]),
      ];
      const closure = engine.collectCalculationRoots(compiled.program, {
        roots: [actions.calculation.stateMachine],
        sourceIds,
        families: [],
      });
      if (!closure.ok) {
        throw new Error(JSON.stringify(closure.diagnostics));
      }
      linked = { ...actions, calculation: { ...actions.calculation, bundle: closure.bundle } };
    }
    const checked = engine.compileCharacterActions(linked, await get('characters', actions.character.id));
    if (!checked.ok) {
      throw new Error(JSON.stringify(checked.diagnostics));
    }
    return linked;
  }

  function own(group, id) {
    return definitions.get(`src/game-data/data/${folders[group]}/${id}.json`);
  }

  return { inventory, library, get, own, schemas, engine };
}
