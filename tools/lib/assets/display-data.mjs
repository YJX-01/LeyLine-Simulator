import { catalogInventory } from '../catalog/catalog-data.mjs';
import { readJson, repoPath, sha256File } from '../shared/repo.mjs';
import { createAssetIndex } from './asset-index.mjs';

function readTable(name) {
  return readJson(repoPath('src/game-data/data/tables', `${name}.json`));
}

function readCharacters() {
  return catalogInventory().characters.map(id => readJson(repoPath('src/game-data/data/characters', `${id}.json`)));
}

export function currentAssetIndex() {
  const manifest = readJson(repoPath('assets/manifest.json'));
  const revisions = Object.fromEntries(
    manifest.assets.map(({ file }) => [file, sha256File(repoPath(file)).slice(0, 12)]),
  );
  return createAssetIndex(manifest, readCharacters(), revisions);
}

export function displayData(name) {
  switch (name) {
    case 'artifact-rolls':
      return readTable(name).affixes;
    case 'artifact-set-short-names':
      return Object.fromEntries(
        Object.entries(readTable(name).sets).map(([id, row]) => [id, row.shortName]),
      );
    case 'effective-roll-basis':
      return { defaults: readTable(name).defaults };
    case 'character-effective-stats':
      return { characters: readTable(name).characters };
    case 'catalog-release-metadata': {
      const { characters, weapons, artifacts } = readTable(name);
      return { characters, weapons, artifacts };
    }
    case 'enka-catalog':
      return readTable('enka-catalog');
    case 'mona-set-aliases':
      return readTable('mona-set-aliases').aliases;
    case 'character-talent-display': {
      const characters = {};
      const slots = { normal: ['A', 1], skill: ['E', 2], burst: ['Q', 3] };
      for (const role of readCharacters()) {
        const rows = role.talents.map(talent => ({
          key: talent.category,
          label: slots[talent.category][0],
          icon: `${role.id}-combat${slots[talent.category][1]}`,
          name: talent.name,
          constellations: role.constellations
            .filter(item => (item.talentBonuses ?? []).some(bonus => bonus.category === talent.category))
            .map(item => item.rank),
        }));
        characters[role.identity.name] = rows;
        characters[role.id] = rows;
      }
      return { characters };
    }
    case 'game-icon-index':
    case 'game-detail-icon-index': {
      const detailKinds = ['skills', 'constellations', 'buffs'];
      const wantDetail = name === 'game-detail-icon-index';
      return Object.fromEntries(
        Object.entries(currentAssetIndex()).filter(([kind]) => detailKinds.includes(kind) === wantDetail),
      );
    }
    default:
      throw new Error(`Unknown display table: ${name}`);
  }
}
