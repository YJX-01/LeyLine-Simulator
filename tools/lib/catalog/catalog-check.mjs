import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withModuleLoader } from '../shared/module-loader.mjs';
import { repoPath } from '../shared/repo.mjs';
import { readContentSource } from './content-source.mjs';
import { formatMetadata } from './metadata-order.mjs';
import { createRuntimeCatalog } from './runtime-catalog.mjs';

const foldersByGroup = {
  characters: 'characters',
  weapons: 'weapons',
  sets: 'artifact-sets',
  actions: 'actions',
};
const travelerElements = ['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo'];

function readSource(relPath) {
  return readContentSource(repoPath(relPath));
}

async function runCatalogCheck(loader) {
  const catalog = await createRuntimeCatalog(undefined, { loader });
  const { schemas, engine } = catalog;
  const compiled = engine.compileCalculation(catalog.library);
  if (!compiled.ok) {
    throw new Error(JSON.stringify(compiled.diagnostics));
  }

  for (const [group, folder] of Object.entries(foldersByGroup)) {
    const ids = catalog.inventory[group];
    if (group !== 'actions') {
      const expected = new Set(Object.keys(readSource(`tools/data/sources/anime-game-data/${group}.json`)));
      if (group === 'characters') {
        const forms = readSource('tools/data/sources/anime-game-data/base-and-manekin.json').bindings;
        for (const id of Object.keys(forms)) expected.add(id);
        for (const owner of ['aether', 'lumine']) {
          for (const element of travelerElements) {
            expected.add(`${owner}-${element}`);
          }
        }
      }
      assert.deepEqual(new Set(ids), expected, `${folder}: missing or unexpected entity`);
    }
    for (const id of ids) {
      const file = repoPath('src/game-data/data', folder, `${id}.json`);
      const raw = readContentSource(file);
      const expected = group === 'actions' ? raw : formatMetadata(group, raw);
      assert.equal(readFileSync(file, 'utf8'), `${JSON.stringify(expected, null, 2)}\n`, file);
      assert.equal(group === 'actions' ? raw.character.id : raw.id, id, file);
      if (group === 'characters') {
        assert.equal(raw.namespace ?? 'builtin', 'builtin', file);
        const entries = [...raw.talents, ...raw.passives, ...raw.constellations];
        assert.ok(
          raw.identity.description.trim()
            && raw.talents.length
            && entries.every(entry => entry.name.trim() && entry.description.trim()),
          file,
        );
      }
      const entity = await catalog.get(group, id);
      if (group === 'characters' || entity.calculation?.bundle) {
        const result = group === 'characters'
          ? engine.compileStructuredCharacter(entity)
          : engine.compileCalculation(entity.calculation.bundle);
        if (!result.ok) {
          throw new Error(`${file}: ${JSON.stringify(result.diagnostics)}`);
        }
      }
    }
  }
  schemas.artifactMainTableSchema.parse(readSource('src/game-data/data/tables/artifact-main.json'));
}

export async function checkCatalog({ loader } = {}) {
  if (loader) {
    return runCatalogCheck(loader);
  }
  return withModuleLoader(runCatalogCheck);
}
