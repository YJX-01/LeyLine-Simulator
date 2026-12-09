import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_VERSION } from '../../../src/schema/src/common/version.ts';
import { formatMetadata } from '../../lib/catalog/metadata-order.mjs';

const root = resolve(import.meta.dirname, '../../..');
const groups = {
  characters: 'src/game-data/data/characters',
  weapons: 'src/game-data/data/weapons',
  sets: 'src/game-data/data/artifact-sets',
};

function stripHitCoverage(hits) {
  if (!Array.isArray(hits)) return;
  for (const hit of hits) {
    delete hit.support;
    delete hit.coverageId;
  }
}

let updated = 0;
for (const [group, directory] of Object.entries(groups)) {
  const folder = resolve(root, directory);
  for (const name of readdirSync(folder).filter(entry => entry.endsWith('.json')).sort()) {
    const file = resolve(folder, name);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.schemaVersion = APP_VERSION;
    if (group === 'characters') {
      delete data.support;
      delete data.contextSupport;
      delete data.contextCoverageId;
      for (const talent of data.talents ?? []) stripHitCoverage(talent.hits);
      for (const passive of data.passives ?? []) stripHitCoverage(passive.hits);
      for (const constellation of data.constellations ?? []) stripHitCoverage(constellation.hits);
    } else if (group === 'weapons') {
      delete data.support;
    } else if (group === 'sets') {
      for (const effect of data.effects ?? []) delete effect.support;
    }
    const text = JSON.stringify(formatMetadata(group, data), null, 2) + '\n';
    if (readFileSync(file, 'utf8') !== text) {
      writeFileSync(file, text, 'utf8');
      updated++;
    }
  }
}

console.log(`Formatted ${updated} metadata files to ${APP_VERSION}.`);
