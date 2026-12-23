import { displayData } from '../../lib/assets/display-data.mjs';
import { assertNumericAudit, numericAudit } from '../../lib/audit/calculation/numeric-audit.mjs';
import { checkCatalog } from '../../lib/catalog/catalog-check.mjs';
import { readContentSource } from '../../lib/catalog/content-source.mjs';
import { metadataAcquisitionPath } from '../../lib/catalog/domain-modules.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { withModuleLoader } from '../../lib/shared/module-loader.mjs';
import { REPO_ROOT, repoPath, walkFiles, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const CONTENT_DIRS = ['src/game-data/data', 'assets', 'tools/data'];
const EFFECTIVE_GROUPS = new Set([
  'hp',
  'attack',
  'defense',
  'critRate',
  'critDamage',
  'elementalMastery',
  'energyRecharge',
]);
const NUMERIC_AUDIT_PATH = 'tools/data/audits/numeric-precision.json';

function readSource(relPath) {
  return readContentSource(repoPath(relPath));
}

function checkRuntimeMetadata(value, path) {
  const field = metadataAcquisitionPath(value);
  if (field) {
    throw new Error(`${[path, ...field].join('/')}: acquisition data in runtime metadata`);
  }
}

function validateContentFiles() {
  let sources = 0;
  for (const directory of CONTENT_DIRS) {
    const files = walkFiles(repoPath(directory), { relativeTo: REPO_ROOT, skipDirs: [] });
    if (files.some(path => /\.(yaml|yml|jsonc|json5)$/.test(path))) {
      throw new Error(`${directory}: maintained content uses strict JSON`);
    }
    for (const path of files.filter(item => item.endsWith('.json'))) {
      const value = readSource(path);
      if (path.startsWith('src/game-data/data/')) {
        checkRuntimeMetadata(value, path);
      }
      sources++;
    }
  }
  return sources;
}

function validateDisplayAndAbbreviations() {
  const sets = readSource('tools/data/sources/anime-game-data/sets.json');
  const setShortNames = readSource('src/game-data/data/tables/artifact-set-short-names.json').sets;
  for (const [id, entry] of Object.entries(setShortNames)) {
    if (sets[id]?.name !== entry.name || !entry.shortName) {
      throw new Error(`Invalid set abbreviation: ${id}`);
    }
  }

  const weapons = readSource('tools/data/sources/anime-game-data/weapons.json');
  const weaponShortNames = readSource('src/game-data/data/tables/weapon-short-names.json').weapons;
  for (const [id, entry] of Object.entries(weaponShortNames)) {
    if (weapons[id]?.metadata?.name !== entry.name || !entry.shortName) {
      throw new Error(`Invalid weapon abbreviation: ${id}`);
    }
  }

  for (const id of Object.keys(weapons)) {
    if (!weaponShortNames[id]?.shortName) {
      throw new Error(`Missing weapon abbreviation: ${id}`);
    }
    const weapon = readSource(`src/game-data/data/weapons/${id}.json`);
    const shortName = weaponShortNames[id].shortName;
    for (const [buffId, card] of Object.entries(weapon.calculator?.buffs ?? {})) {
      if (card?.alias && !card.alias.startsWith(shortName)) {
        throw new Error(`Weapon buff alias must start with shortName "${shortName}": ${buffId} -> ${card.alias}`);
      }
    }
  }

  for (const [name, groups] of Object.entries(displayData('character-effective-stats').characters)) {
    if (!name || !Array.isArray(groups) || !groups.length || groups.some(group => !EFFECTIVE_GROUPS.has(group))) {
      throw new Error(`Invalid character effective attributes: ${name}`);
    }
  }

  for (const value of Object.values(displayData('effective-roll-basis').defaults)) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error('Invalid effective roll fallback.');
    }
  }

  const enka = displayData('enka-catalog');
  const characters = readSource('tools/data/sources/anime-game-data/characters.json');
  const formSource = readSource('tools/data/sources/anime-game-data/base-and-manekin.json');
  const enkaIds = readSource('tools/data/sources/anime-game-data/enka-ids.json').characters;

  for (const [id, binding] of Object.entries(formSource.bindings)) {
    const avatarId = characters[binding.baseId].metadata.id;
    const depot = formSource.skillDepots[binding.skillDepotId];
    const skills = [...depot.skills, depot.energySkill].filter(skill => skill !== 0);
    const entry = enka.characters[`${avatarId}-${binding.skillDepotId}`];
    if (
      entry?.id !== id
      || entry.skillDepotId !== binding.skillDepotId
      || JSON.stringify(entry.skills) !== JSON.stringify(skills)
    ) {
      throw new Error(`Enka form differs from the adopted skill depot: ${id}/${binding.skillDepotId}`);
    }
  }

  for (const [key, expected] of Object.entries(enkaIds)) {
    if (!key.includes('-') && ['aether', 'lumine', 'manekin', 'manekina'].includes(expected.id)) {
      continue;
    }
    const entry = enka.characters[key];
    if (
      entry?.id !== expected.id
      || JSON.stringify(entry.skills) !== JSON.stringify(expected.skills)
      || entry.skillDepotId !== expected.skillDepotId
    ) {
      throw new Error(`Enka catalog entry differs from the adopted AnimeGameData skills: ${key}`);
    }
  }

  for (const [alias, setId] of Object.entries(displayData('mona-set-aliases'))) {
    if (!alias || !Object.hasOwn(sets, setId)) {
      throw new Error(`Invalid Mona set alias: ${alias} -> ${setId}`);
    }
  }
}

const { flags } = parseCliArgs(process.argv.slice(2), {
  flags: ['write-audit'],
  usage: 'node tools/scripts/checks/check-content-sources.mjs [--write-audit]',
});

const sources = validateContentFiles();
validateDisplayAndAbbreviations();

const audit = await withModuleLoader(async loader => {
  await checkCatalog({ loader });
  const report = await numericAudit(undefined, { loader });
  assertNumericAudit(report);
  return report;
});

if (flags['write-audit']) {
  writeJsonAtomic(repoPath(NUMERIC_AUDIT_PATH), audit);
  console.log(
    JSON.stringify(
      {
        compared: audit.comparedValues,
        differences: audit.differences.length,
        templateGaps: audit.templateParameterGaps.length,
      },
      null,
      2,
    ),
  );
} else {
  const comparedCount = Object.values(audit.comparedValues).reduce((total, count) => total + count, 0);
  console.log(`Validated ${sources} content sources, catalog dependencies and display data.`);
  console.log(`Compared ${comparedCount} numeric fields against adopted source values.`);
}
