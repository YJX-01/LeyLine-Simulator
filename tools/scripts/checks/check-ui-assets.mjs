import { readFile, readdir } from 'node:fs/promises';
import { readAssetCapture } from '../../lib/assets/asset-capture.mjs';
import { characterIconReferences, missingCharacterIcons } from '../../lib/assets/asset-index.mjs';
import { currentAssetIndex } from '../../lib/assets/display-data.mjs';
import { readJson, repoPath, sha256 } from '../../lib/shared/repo.mjs';

const EXPECTED_TRANSFORMS = {
  elements: () => 'element-hq-v2',
  weapons: asset => (asset.weaponType === 'WEAPON_CATALYST' ? 'full-weapon-square-v4' : 'equipment-detail-square-v4'),
  artifacts: () => 'artifact-square-v2',
  artifactSlots: () => 'artifact-slot-vector-v1',
  characters: asset => (['manekin', 'manekina'].includes(asset.key) ? 'square-transparent-v2' : 'square-portrait-v1'),
  skills: () => 'transparent-contain-hq-v1',
  constellations: () => 'transparent-contain-hq-v1',
  buffs: () => 'combat-glyph-contain-v2',
  stats: () => 'stat-vector-v6',
};

const icons = readJson(repoPath('assets/manifest.json'));
if (icons.formatVersion !== 4) {
  throw new Error('Asset manifest formatVersion must be 4');
}

const capture = readAssetCapture();
const index = currentAssetIndex();
let iconBytes = 0;
const files = new Set();

function validateSvgAsset(asset, content) {
  const svg = content.toString('utf8');
  const invalidStructure = !svg.startsWith('<svg ')
    || !svg.includes('viewBox="0 0 24 24"')
    || !svg.includes('<path ')
    || /<(?:script|image|foreignObject)\b|(?:href|onload)=/i.test(svg);
  if (invalidStructure) {
    throw new Error(`Invalid icon SVG: ${asset.file}`);
  }
  if ('vectorPath' in asset || !asset.sourceFilename) {
    throw new Error(`Incomplete vector source: ${asset.key}`);
  }
  const source = new URL(asset.sourceUrl);
  if (asset.sourceModule) {
    const validBundled = source.origin === 'https://gi.yatta.moe'
      && source.pathname === `/js/${asset.sourceVersion}`
      && /^app\.[a-f0-9]+\.js$/.test(asset.sourceVersion)
      && /^[a-f0-9]{4}$/.test(asset.sourceModule)
      && /^prop\/FIGHT_PROP_(ATTACK|HP|DEFENSE)_PERCENT\.svg$/.test(asset.sourceFilename);
    if (!validBundled) {
      throw new Error(`Invalid bundled vector source: ${asset.key}`);
    }
    return;
  }
  const [owner, repository, commit] = source.pathname.slice(1).split('/');
  if (
    capture.sourceCommits[`${owner}/${repository}`] !== commit
    || !asset.sourceUrl.endsWith(`/${asset.sourceFilename}.tsx`)
  ) {
    throw new Error(`Vector source version mismatch: ${asset.key}`);
  }
}

for (const entry of icons.assets) {
  const sourceInput = capture.inputs.get(entry.file);
  if (!sourceInput) {
    throw new Error(`Missing capture input: ${entry.file}`);
  }
  const asset = { ...entry, ...sourceInput };
  const folder = asset.kind === 'artifactSlots' ? 'artifact-slots' : asset.kind;
  if (!asset.file.startsWith(`assets/game/${folder}/`) || asset.file.includes('..')) {
    throw new Error(`Unclassified icon path: ${asset.file}`);
  }

  const content = await readFile(repoPath(asset.file));
  if (['characters', 'weapons'].includes(asset.kind)) {
    const validRarity = Number.isInteger(asset.rarity)
      && asset.rarity >= 1
      && asset.rarity <= 5
      && index[asset.kind]?.[asset.key]?.rarity === asset.rarity;
    if (!validRarity) {
      throw new Error(`Missing rarity identity: ${asset.key}`);
    }
  }

  const expectedTransform = EXPECTED_TRANSFORMS[asset.kind]?.(asset);
  if (expectedTransform && asset.transform !== expectedTransform) {
    throw new Error(`Invalid asset transform for ${asset.kind}/${asset.key}: ${asset.transform}`);
  }
  if (
    asset.kind === 'artifactSlots'
    && (!asset.file.endsWith('.svg') || !content.toString('utf8').includes('fill="white"'))
  ) {
    throw new Error(`Invalid artifact slot vector: ${asset.key}`);
  }

  const revision = sha256(content).slice(0, 12);
  if (index[asset.kind]?.[asset.key]?.revision !== revision) {
    throw new Error(`Icon cache revision mismatch: ${asset.key}`);
  }
  if (files.has(asset.file)) {
    throw new Error(`Duplicate icon: ${asset.file}`);
  }
  files.add(asset.file);

  if (asset.file.endsWith('.svg')) {
    validateSvgAsset(asset, content);
  } else if (content.toString('ascii', 0, 4) !== 'RIFF' || content.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error(`Invalid icon WebP: ${asset.file}`);
  }

  if (content.length > icons.budgets.maxAssetBytes) {
    throw new Error(`Icon size or budget failure: ${asset.file}`);
  }
  if (index[asset.kind]?.[asset.key]?.file !== asset.file) {
    throw new Error(`Icon index mismatch: ${asset.key}`);
  }
  for (const alias of asset.aliases ?? []) {
    if (index[asset.kind]?.[alias.key]?.file !== asset.file) {
      throw new Error(`Shared icon alias mismatch: ${alias.key}`);
    }
  }
  iconBytes += content.length;
}

for (const alias of icons.sharedBuffStatIcons ?? []) {
  if (index.buffs[alias.key]?.file !== index.stats[alias.stat]?.file) {
    throw new Error(`Shared buff/stat icon mismatch: ${alias.key}`);
  }
}

const normalAttackIcons = icons.assets.filter(asset => asset.kind === 'skills' && asset.slot === 'combat1');
const normalContents = await Promise.all(
  normalAttackIcons.map(async asset => sha256(await readFile(repoPath(asset.file)))),
);
if (new Set(normalContents).size !== normalAttackIcons.length || normalAttackIcons.some(asset => !asset.aliases?.length)) {
  throw new Error('Normal attack images must be shared by aliases');
}

for (const omitted of capture.excluded ?? []) {
  if (index[omitted.kind]?.[omitted.key]) {
    throw new Error(`Excluded utility passive entered the library: ${omitted.key}`);
  }
}

if (iconBytes > icons.budgets.maxTotalBytes) {
  throw new Error('Offline icon library exceeds declared budget');
}

const ornamentPaths = ['knot-corner.svg', 'close-arrows.svg'];
let ornamentBytes = 0;
for (const name of ornamentPaths) {
  ornamentBytes += (await readFile(repoPath('assets/ui/ornaments', name))).length;
}
// The user-approved CC0 vine corner retains its full curve paths (~7 KiB).
if (ornamentBytes > 10240) {
  throw new Error('SVG ornament budget exceeded');
}

const characterDirectory = repoPath('src/game-data/data/characters');
const characterFiles = (await readdir(characterDirectory)).filter(file => file.endsWith('.json'));
const characters = characterFiles.map(file => readJson(repoPath('src/game-data/data/characters', file)));
const missing = missingCharacterIcons(index, characters);
if (missing.length) {
  throw new Error(`Unresolved current character artwork: ${JSON.stringify(missing)}`);
}

console.log(
  JSON.stringify(
    {
      ornamentBytes,
      catalogIcons: icons.assets.length,
      iconBytes,
      characterIconReferences: characterIconReferences(characters).length,
      missingIcons: missing.length,
      sharedNormalAttackIcons: normalAttackIcons.length,
      excludedUtilityPassives: capture.excluded?.length ?? 0,
    },
    null,
    2,
  ),
);
