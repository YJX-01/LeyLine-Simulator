import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import {
  characterIconReferences,
  createAssetIndex,
  missingCharacterIcons,
} from '../../lib/assets/asset-index.mjs';
import { pruneGeneratedFiles, syncGeneratedFile } from '../../lib/build/generated-files.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { REPO_ROOT, readJson, repoPath, sha256, walkFiles } from '../../lib/shared/repo.mjs';

const { flags } = parseCliArgs(process.argv.slice(2), {
  flags: ['check'],
  usage: 'pnpm data:build [--check]',
});

const check = flags.check;
const manifest = readJson(repoPath('assets/manifest.json'));
if (manifest.formatVersion !== 4) {
  throw new Error('Asset manifest formatVersion must be 4');
}

const publicRoot = repoPath('.cache/public');
const assetRoot = repoPath('assets');
const revisions = {};
const copies = new Map();

for (const asset of manifest.assets) {
  const source = repoPath(asset.file);
  if (!source.startsWith(assetRoot + sep)) {
    throw new Error(`Asset path outside assets: ${asset.file}`);
  }
  const bytes = readFileSync(source);
  revisions[asset.file] = sha256(bytes).slice(0, 12);
  copies.set(resolve(publicRoot, asset.file), bytes);
}

const charactersDir = repoPath('src/game-data/data/characters');
const characters = readdirSync(charactersDir)
  .filter(file => file.endsWith('.json'))
  .sort()
  .map(file => readJson(resolve(charactersDir, file)));

const index = createAssetIndex(manifest, characters, revisions);
const missing = missingCharacterIcons(index, characters);
if (missing.length) {
  throw new Error(`Unresolved current character artwork: ${JSON.stringify(missing)}`);
}

for (const source of walkFiles(repoPath('assets/ui'), { skipDirs: [] })) {
  const relAsset = relative(assetRoot, source);
  copies.set(resolve(publicRoot, 'assets', relAsset), readFileSync(source));
}

const publicAssetsDir = resolve(publicRoot, 'assets');
const expectedAssetPaths = [...copies.keys()].map(path => relative(publicAssetsDir, path));
pruneGeneratedFiles(REPO_ROOT, publicAssetsDir, expectedAssetPaths, check);

for (const [target, bytes] of copies) {
  syncGeneratedFile(target, bytes, check);
}

console.log(`${check ? 'Validated' : 'Prepared'} ${manifest.assets.length} assets from the resource manifest.`);
console.log(`Resolved ${characterIconReferences(characters).length} current character icon references; no missing artwork.`);
