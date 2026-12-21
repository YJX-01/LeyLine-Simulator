import { ensureRawFiles, loadRawTables, parseOptions } from '../../lib/capture/anime-game-data-sources.mjs';
import { extractCharactersAndDepots } from '../../lib/capture/anime-game-data-characters.mjs';
import { extractArtifactSets, extractTablesAndExcerpts, extractWeapons } from '../../lib/capture/anime-game-data-equipment.mjs';
import { writeNormalizedSnapshot } from '../../lib/capture/anime-game-data-writer.mjs';
import { verifyNormalizedSnapshot } from '../../lib/capture/anime-game-data-verify.mjs';
import { OUTPUT_ROOT, portable } from '../../lib/capture/anime-game-data-text.mjs';

function normalizeSnapshot(rawRoot, manifest, options) {
  const tables = loadRawTables(rawRoot);
  const characters = extractCharactersAndDepots(tables);
  const weapons = extractWeapons(tables);
  const sets = extractArtifactSets(tables);
  const extras = extractTablesAndExcerpts(tables);
  const snapshot = {
    characters: characters.baseCharacters,
    weapons,
    sets,
    characterCurves: extras.characterCurves,
    weaponCurves: extras.weaponCurves,
    talentParams: characters.talentParams,
    reliquary: extras.reliquary,
    elementCoeff: extras.elementCoeff,
    enkaIds: characters.enkaCharacters,
    talentTexts: characters.talentTexts,
    constellationTexts: characters.constellationTexts,
    baseAndManekin: characters.baseAndManekin,
    englishExcerpts: extras.englishExcerpts,
  };
  snapshot.skillIcons = writeNormalizedSnapshot(rawRoot, manifest, options, snapshot);
  return snapshot;
}

const options = parseOptions(process.argv.slice(2));
const { rawRoot, manifest } = await ensureRawFiles(options);
if (options.fetchOnly) {
  console.log(JSON.stringify({
    mode: 'fetch-only',
    revision: options.revision,
    rawRoot: portable(rawRoot),
    fileCount: manifest.files.length,
    totalBytes: manifest.files.reduce((sum, item) => sum + item.bytes, 0),
  }, null, 2));
} else {
  const snapshot = normalizeSnapshot(rawRoot, manifest, options);
  const report = options.verify
    ? verifyNormalizedSnapshot(snapshot)
    : {
        mode: 'normalize',
        outputRoot: portable(OUTPUT_ROOT),
        characters: Object.keys(snapshot.characters).length,
        weapons: Object.keys(snapshot.weapons).length,
        sets: Object.keys(snapshot.sets).length,
      };
  console.log(JSON.stringify(report, null, 2));
}
