import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { copyGeneratedFile, pruneGeneratedFiles } from '../../lib/build/generated-files.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { REPO_ROOT, portablePath, readJson, repoPath, sha256, walkFiles, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const canonical = repoPath('licenses');
const publicDirectory = repoPath('.cache/public/licenses');
const importers = [
  'package.json',
  'src/web/package.json',
  'src/schema/package.json',
  'src/engine/package.json',
  'src/game-data/package.json',
];
const groups = ['dependencies', 'devDependencies', 'optionalDependencies'];
const legalFiles = ['THIRD_PARTY_NOTICES.md', 'CREDITS.md'];

const ARCHIVE_HEADER = [
  'Third-party npm licenses and notices. Original texts are preserved below.',
  'Scope: installed dependency graph, including development and optional platform packages.',
  'Actual browser modules are listed separately in bundled-packages.json.',
  '',
].join('\n');

async function computeFingerprint() {
  const manifests = await Promise.all(
    importers.map(async path => {
      const manifest = readJson(repoPath(path));
      const deps = Object.fromEntries(groups.map(group => [group, manifest[group] ?? {}]));
      return { path, sha256: sha256(JSON.stringify(deps)) };
    }),
  );
  return {
    lockfile: sha256(await readFile(repoPath('pnpm-lock.yaml'))),
    manifests,
    workspace: sha256(await readFile(repoPath('pnpm-workspace.yaml'))),
  };
}

async function listLicenseFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter(file => file.isFile() && /licen[cs]e|notice|copying|copyright/i.test(file.name))
    .map(file => file.name)
    .sort();
}

function readDependencyTree(treeArg) {
  if (treeArg) {
    return readJson(repoPath(treeArg));
  }
  const command = process.platform === 'win32' ? 'cmd.exe' : 'pnpm';
  const args = process.platform === 'win32'
    ? ['/d', '/s', '/c', 'pnpm list -r --depth Infinity --json']
    : ['list', '-r', '--depth', 'Infinity', '--json'];
  const stdout = execFileSync(command, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(stdout);
}

function collectInstalledPackages(tree) {
  const packages = new Map();

  function visit(node, fallbackName) {
    const name = node.name ?? fallbackName;
    if (node.path?.includes('node_modules') && name) {
      const id = `${name}@${node.version}`;
      const prior = packages.get(id) ?? {
        id,
        name,
        version: node.version,
        directory: node.path,
        children: new Set(),
        direct: [],
        production: false,
      };
      for (const group of ['dependencies', 'optionalDependencies']) {
        for (const [childName, child] of Object.entries(node[group] ?? {})) {
          prior.children.add(`${childName}@${child.version}`);
        }
      }
      packages.set(id, prior);
    }
    for (const group of groups) {
      for (const [childName, child] of Object.entries(node[group] ?? {})) {
        visit(child, childName);
      }
    }
  }

  for (const project of tree) {
    visit(project);
  }

  const productionRoots = new Set();
  for (const project of tree) {
    const path = portablePath(resolve(project.path, 'package.json'), REPO_ROOT);
    const manifest = readJson(repoPath(path));
    for (const group of groups) {
      for (const name of Object.keys(manifest[group] ?? {})) {
        if (name.startsWith('@leyline/')) continue;
        const dependency = project[group]?.[name];
        if (!dependency) {
          throw new Error(`Missing installed dependency: ${path}: ${name}`);
        }
        const item = packages.get(`${name}@${dependency.version}`);
        if (!item) {
          throw new Error(`Missing dependency record: ${name}`);
        }
        item.direct.push({ importer: path, group });
        if (group !== 'devDependencies') {
          productionRoots.add(item.id);
        }
      }
    }
  }

  function markProduction(id) {
    const item = packages.get(id);
    if (!item || item.production) return;
    item.production = true;
    for (const child of item.children) {
      markProduction(child);
    }
  }

  for (const id of productionRoots) {
    markProduction(id);
  }
  return packages;
}

async function readPriorNotices() {
  const inventoryPath = resolve(canonical, 'dependencies.json');
  const priorInventory = existsSync(inventoryPath)
    ? await readFile(inventoryPath, 'utf8').then(text => JSON.parse(text)).catch(() => null)
    : null;
  const priorRecords = new Map((priorInventory?.packages ?? []).map(pkg => [pkg.id, pkg]));
  const priorBlocks = new Map();
  const archivePath = resolve(canonical, 'npm-LICENSES.txt');
  if (existsSync(archivePath)) {
    const priorArchive = await readFile(archivePath, 'utf8');
    const parts = priorArchive.split(/\n\n(?=========== )/);
    for (const part of parts.slice(1)) {
      const match = /^========== ([^ ]+) \/ /.exec(part);
      if (!match) continue;
      const list = priorBlocks.get(match[1]) ?? [];
      list.push(`\n\n${part}`);
      priorBlocks.set(match[1], list);
    }
  }
  return { priorRecords, priorBlocks };
}

function formatUsageLabel(item) {
  let role;
  if (item.desktopRuntime) {
    role = '桌面运行时';
  } else if (item.direct.length && item.direct.every(usage => usage.group === 'devDependencies')) {
    role = '构建 / 测试工具';
  } else if (item.productionDependencyClosure) {
    role = '生产依赖闭包';
  } else {
    role = '构建 / 测试 / 可选平台工具';
  }
  const directLabel = item.direct.length ? '；直接声明' : '；间接依赖';
  const patchLabel = item.modified.length ? '；有本地补丁' : '';
  return `${role}${directLabel}${patchLabel}`;
}

function formatNoticeColumn(item) {
  if (item.noticeStatus === 'declaration-only') {
    return '仅包声明 / README，原文缺口';
  }
  const familyNote = item.noticeSource ? '（同版本上游家族）' : '';
  return `[许可与声明](npm-LICENSES.txt)${familyNote}`;
}

async function captureNotices(treeArg) {
  const tree = readDependencyTree(treeArg);
  const packages = collectInstalledPackages(tree);
  const { priorRecords, priorBlocks } = await readPriorNotices();
  const records = [];
  const blocks = [ARCHIVE_HEADER];
  const sortedPackages = [...packages.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));

  for (const item of sortedPackages) {
    const manifestPath = resolve(item.directory, 'package.json');
    if (!existsSync(manifestPath)) {
      const reused = priorRecords.get(item.id);
      if (reused) {
        records.push({ ...reused, direct: item.direct, productionDependencyClosure: item.production });
        for (const text of priorBlocks.get(item.id) ?? []) {
          blocks.push(text);
        }
      }
      continue;
    }

    const manifest = readJson(manifestPath);
    const repo = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
    const record = {
      id: item.id,
      name: item.name,
      version: item.version,
      license: manifest.license ?? manifest.licenses ?? 'UNDECLARED',
      repository: repo?.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '') ?? null,
      author: typeof manifest.author === 'string' ? manifest.author : manifest.author?.name ?? null,
      direct: item.direct,
      productionDependencyClosure: item.production,
      desktopRuntime: item.name === 'electron',
      os: manifest.os ?? null,
      cpu: manifest.cpu ?? null,
      licenseFiles: [],
      modified: item.name === '@vue/devtools-kit' ? ['tools/patches/@vue__devtools-kit@8.2.1.patch'] : [],
    };

    let directory = item.directory;
    let files = await listLicenseFiles(directory);
    if (!files.length && (item.name.startsWith('@esbuild/') || item.name.startsWith('@rollup/rollup-'))) {
      const family = item.name.startsWith('@esbuild/') ? 'esbuild' : 'rollup';
      const parent = [...packages.values()].find(
        candidate => candidate.name === family && candidate.version === item.version,
      );
      if (parent) {
        directory = parent.directory;
        files = await listLicenseFiles(directory);
        record.noticeSource = `${family}@${item.version} `
          + '(same upstream repository/version; platform package omits a separate license file)';
      }
    }

    for (const name of files) {
      const bytes = await readFile(resolve(directory, name));
      record.licenseFiles.push({ name, sha256: sha256(bytes) });
      blocks.push(`\n\n========== ${item.id} / ${name} ==========\n${bytes.toString('utf8')}`);
    }

    if (!files.length) {
      record.noticeStatus = 'declaration-only';
      const readme = await readFile(resolve(item.directory, 'README.md'), 'utf8').catch(() => '');
      const excerpt = readme.match(/## License[\s\S]*$/i)?.[0];
      const fallbackBlock = [
        `\n\n========== ${item.id} / package declaration ==========`,
        `Declared license: ${record.license}`,
        `Published author: ${record.author ?? 'not stated'}`,
        'Package records contain the license declaration and any published README license section. '
          + 'A separate LICENSE/NOTICE file is absent.',
        excerpt ?? '',
      ].join('\n');
      blocks.push(fallbackBlock);
    } else {
      record.noticeStatus = record.noticeSource ? 'upstream-family-text' : 'packaged-text';
    }
    records.push(record);
  }

  const counts = {};
  for (const item of records) {
    counts[item.license] = (counts[item.license] ?? 0) + 1;
  }
  const archiveText = blocks.join('');
  const inventory = {
    formatVersion: 1,
    inputs: await computeFingerprint(),
    scope: 'pnpm installed dependency graph including development/optional platform packages; '
      + 'SPDX declarations from package.json; complete upstream notices are archived in npm-LICENSES.txt',
    archives: { 'npm-LICENSES.txt': sha256(archiveText) },
    summary: {
      packages: records.length,
      directPackages: records.filter(item => item.direct.length).length,
      productionClosure: records.filter(item => item.productionDependencyClosure).length,
      licenseDeclarations: counts,
      declarationOnly: records.filter(item => item.noticeStatus === 'declaration-only').map(item => item.id),
    },
    packages: records,
  };

  await mkdir(canonical, { recursive: true });
  writeJsonAtomic(resolve(canonical, 'dependencies.json'), inventory);
  await writeFile(resolve(canonical, 'npm-LICENSES.txt'), archiveText);

  const table = [
    '# 依赖与许可证清单',
    '',
    '由 `node tools/scripts/build/third-party-notices.mjs --capture` 从实际依赖树、'
      + 'package.json 和原始许可文本生成。生产依赖闭包与实际入包模块分别记录，'
      + '构建产物提供 `bundled-packages.json`。',
    '',
    `共 ${records.length} 个名称/版本组合，${inventory.summary.directPackages} 个直接依赖。`,
    '',
    '| 包 / 版本 | 声明协议 | 使用情况 | 原始许可文本 |',
    '| --- | --- | --- | --- |',
  ];
  for (const item of records) {
    table.push(`| ${item.id} | ${item.license} | ${formatUsageLabel(item)} | ${formatNoticeColumn(item)} |`);
  }
  await writeFile(resolve(canonical, 'DEPENDENCIES.md'), `${table.join('\n')}\n`);

  for (const [file, key] of [['sources.json', 'sources'], ['tooling.json', 'pythonTools']]) {
    const filePath = resolve(canonical, file);
    const data = readJson(filePath);
    for (const item of data[key]) {
      if (item.licenseFile) {
        item.licenseSha256 = sha256(await readFile(repoPath(item.licenseFile)));
      }
    }
    writeJsonAtomic(filePath, data);
  }
}

async function verifyAndDistribute(checkOnly) {
  const inventory = readJson(resolve(canonical, 'dependencies.json'));
  const currentInputs = await computeFingerprint();
  if (JSON.stringify(inventory.inputs) !== JSON.stringify(currentInputs)) {
    throw new Error(
      'Third-party inventory is stale; run node tools/scripts/build/third-party-notices.mjs --capture.',
    );
  }
  for (const [file, expected] of Object.entries(inventory.archives)) {
    if (sha256(await readFile(resolve(canonical, file))) !== expected) {
      throw new Error(`License archive checksum mismatch: ${file}`);
    }
  }

  const sources = readJson(resolve(canonical, 'sources.json'));
  const tooling = readJson(resolve(canonical, 'tooling.json'));
  const assetRequirements = await readFile(repoPath('tools/requirements-assets.txt'), 'utf8');
  for (const [, name, version] of assetRequirements.matchAll(/^([A-Za-z0-9_-]+)==([^\s]+)$/gm)) {
    const matched = tooling.pythonTools.some(
      tool => tool.name.toLowerCase() === name.toLowerCase() && tool.version === version,
    );
    if (!matched) {
      throw new Error(`Asset tool notice is stale: ${name}@${version}`);
    }
  }
  for (const item of [...sources.sources, ...tooling.pythonTools]) {
    if (item.licenseFile && sha256(await readFile(repoPath(item.licenseFile))) !== item.licenseSha256) {
      throw new Error(`Source license checksum mismatch: ${item.name}`);
    }
  }

  const canonicalFiles = walkFiles(canonical, { relativeTo: canonical, skipDirs: [] });
  if (checkOnly) {
    for (const relPath of canonicalFiles) {
      const expected = await readFile(resolve(canonical, relPath));
      const actual = await readFile(resolve(publicDirectory, relPath));
      if (!expected.equals(actual)) {
        throw new Error(`Stale distributed notice: ${relPath}`);
      }
    }
    for (const relPath of legalFiles) {
      const expected = await readFile(repoPath(relPath));
      const actual = await readFile(resolve(publicDirectory, relPath));
      if (!expected.equals(actual)) {
        throw new Error(`Stale distributed notice: ${relPath}`);
      }
    }
    if ((await readdir(repoPath('assets/game/stats'))).some(name => /license/i.test(name))) {
      throw new Error('License files belong in the central licenses directory, not stats/');
    }
  } else {
    await mkdir(publicDirectory, { recursive: true });
    pruneGeneratedFiles(REPO_ROOT, publicDirectory, [...canonicalFiles, ...legalFiles]);
    for (const relPath of canonicalFiles) {
      copyGeneratedFile(resolve(canonical, relPath), resolve(publicDirectory, relPath));
    }
    for (const relPath of legalFiles) {
      copyGeneratedFile(repoPath(relPath), resolve(publicDirectory, relPath));
    }
  }

  console.log(JSON.stringify(inventory.summary));
}

const { flags, options } = parseCliArgs(process.argv.slice(2), {
  flags: ['capture', 'check'],
  options: ['tree'],
  usage: 'node tools/scripts/build/third-party-notices.mjs [--capture [--tree=<file>]] [--check]',
});

if (flags.capture) {
  await captureNotices(options.tree);
}
await verifyAndDistribute(flags.check);
