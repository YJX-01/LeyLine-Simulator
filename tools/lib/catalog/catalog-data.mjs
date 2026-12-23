import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { repoPath } from '../shared/repo.mjs';
import { readContentSource } from './content-source.mjs';
import { DATA_VERSION, assembleCharacter, assembleEquipment } from './domain-modules.mjs';

const travelerElements = ['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo'];

function formOrder(id) {
  const [owner, element] = id.split('-');
  if (!element) return 0;
  if (owner === 'aether') return 1 + travelerElements.indexOf(element);
  if (owner === 'lumine') return 8 + travelerElements.indexOf(element);
  return 15;
}

function readCatalogIds(folder) {
  return readdirSync(repoPath('src/game-data/data', folder))
    .sort()
    .map(file => {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/.test(file)) {
        throw new Error(`Invalid catalog filename: ${file}`);
      }
      return file.slice(0, -5);
    });
}

export function catalogInventory() {
  // Base entries precede alternate forms. Traveler elements follow their in-game release order.
  const characters = readCatalogIds('characters').sort((left, right) => formOrder(left) - formOrder(right));
  return {
    dataVersion: DATA_VERSION,
    characters,
    weapons: readCatalogIds('weapons'),
    sets: readCatalogIds('artifact-sets'),
    actions: readCatalogIds('actions'),
  };
}

/** Tools that evaluate calculations consume the same in-memory view as the application. */
let cachedCurves;

export function readCalculationData(path) {
  const file = path instanceof URL ? fileURLToPath(path) : repoPath(path);
  const raw = readContentSource(file);
  if (raw.kind === 'weapon-definition' || raw.kind === 'artifact-set-definition') {
    return assembleEquipment(raw);
  }
  if (raw.kind !== 'character-definition') return raw;
  cachedCurves ??= readContentSource(repoPath('src/game-data/data/tables/character-curves.json'));
  return assembleCharacter(raw, cachedCurves, DATA_VERSION);
}
