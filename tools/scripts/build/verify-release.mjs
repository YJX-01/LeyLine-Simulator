import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { readJson, sha256, walkFiles } from '../../lib/shared/repo.mjs';

const { options } = parseCliArgs(process.argv.slice(2), {
  options: ['dir'],
  usage: 'node tools/scripts/build/verify-release.mjs --dir=artifacts/releases/<candidate>',
});

if (!options.dir) {
  throw new Error('Usage: node tools/scripts/build/verify-release.mjs --dir=artifacts/releases/<candidate>');
}

const root = resolve(options.dir);
const site = resolve(root, 'site');
const manifest = readJson(resolve(root, 'manifest.json'));
if (manifest.formatVersion !== 1 || !Array.isArray(manifest.files)) {
  throw new Error('Unknown release manifest.');
}

const actual = walkFiles(site, { skipDirs: [] });
const expected = new Set();

for (const file of manifest.files) {
  const target = resolve(site, file.path);
  if (!target.startsWith(site + sep) || expected.has(target)) {
    throw new Error('Invalid manifest file path.');
  }
  expected.add(target);
  const buffer = await readFile(target);
  if (buffer.length !== file.bytes || sha256(buffer) !== file.sha256) {
    throw new Error(`Checksum mismatch: ${file.path}`);
  }
}

if (actual.length !== expected.size || actual.some(path => !expected.has(path))) {
  throw new Error('Unlisted release files detected.');
}

console.log(`Verified ${expected.size} site files for ${manifest.commit}.`);
