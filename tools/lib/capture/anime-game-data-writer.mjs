import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { writeContentSource } from '../catalog/content-source.mjs';
import { OUTPUT_ROOT, REPO_URL } from './anime-game-data-text.mjs';

function writeStrictJson(relativePath, value) {
  const fullPath = resolve(OUTPUT_ROOT, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeContentSource(fullPath, value);
}

export function writeNormalizedSnapshot(rawRoot, manifest, options, snapshot) {
  mkdirSync(OUTPUT_ROOT, { recursive: true });
  rmSync(resolve(OUTPUT_ROOT, 'text'), { recursive: true, force: true });
  rmSync(resolve(OUTPUT_ROOT, 'ability-facts'), { recursive: true, force: true });
  writeStrictJson('manifest.json', {
    formatVersion: 1,
    repository: REPO_URL,
    revision: options.revision,
    capturedAt: manifest.capturedAt,
    rawFiles: manifest.files.map(({ path: filePath, bytes, sha256: hash }) => ({
      path: filePath,
      bytes,
      sha256: hash,
    })),
  });
  writeStrictJson('characters.json', snapshot.characters);
  writeStrictJson('weapons.json', snapshot.weapons);
  writeStrictJson('sets.json', snapshot.sets);
  writeStrictJson('character-curves.json', snapshot.characterCurves);
  writeStrictJson('weapon-curves.json', snapshot.weaponCurves);
  writeStrictJson('talent-params.json', snapshot.talentParams);
  writeStrictJson('reliquary.json', snapshot.reliquary);
  writeStrictJson('element-coeff.json', snapshot.elementCoeff);
  writeStrictJson('enka-ids.json', { characters: snapshot.enkaIds });
  writeStrictJson('base-and-manekin.json', snapshot.baseAndManekin);

  const pickIconSlots = (record, slots) => Object.fromEntries(
    slots
      .filter(slot => record[slot]?.icon && record[slot].icon !== 'None')
      .map(slot => [slot, { name: record[slot].name, icon: record[slot].icon }]),
  );
  const sortByKey = object => Object.fromEntries(
    Object.entries(object).sort(([left], [right]) => left.localeCompare(right, 'en')),
  );
  const skillIcons = {
    talents: sortByKey(Object.fromEntries(
      Object.entries(snapshot.talentTexts).map(([key, record]) => [
        key,
        pickIconSlots(record, ['combat1', 'combat2', 'combat3', 'passive1', 'passive2', 'passive3', 'passive4']),
      ]),
    )),
    constellations: sortByKey(Object.fromEntries(
      Object.entries(snapshot.constellationTexts).map(([key, record]) => [
        key,
        pickIconSlots(record, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']),
      ]),
    )),
  };
  writeStrictJson('skill-icons.json', skillIcons);

  const refTextRoot = resolve(rawRoot, '.normalized', 'text');
  rmSync(refTextRoot, { recursive: true, force: true });
  const writeRefText = (relativePath, value) => {
    const fullPath = resolve(refTextRoot, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeContentSource(fullPath, value);
  };
  for (const [key, value] of Object.entries(snapshot.talentTexts)) {
    writeRefText(`talents/${key}.json`, value);
  }
  for (const [key, value] of Object.entries(snapshot.constellationTexts)) {
    writeRefText(`constellations/${key}.json`, value);
  }
  writeRefText('english-excerpts.json', snapshot.englishExcerpts);
  return skillIcons;
}
