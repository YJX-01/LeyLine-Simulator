import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { publishRelease, withBuildWorkspace } from '../../lib/build/build-outputs.mjs';
import { DATA_VERSION } from '../../lib/catalog/domain-modules.mjs';
import { sourceFingerprint } from '../../lib/catalog/source-fingerprint.mjs';
import { REPO_ROOT, readJson, repoPath, sha256, walkFiles, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const REQUIRED_NOTICES = [
  'licenses/LICENSE',
  'licenses/NOTICE.md',
  'licenses/npm-licenses.txt',
  'licenses/bundled-packages.json',
];

const EVIDENCE_SUITES = [
  ['results', 'playwright.config.ts'],
  ['production-results', 'playwright.production.config.ts'],
];

const RELEASE_README = [
  '# 本地交付候选',
  '',
  '静态站点位于 site/，manifest.json 记录源码、验证证据与每个站点文件的SHA-256。此目录没有发布到外部服务。',
  '',
  '本地查看：在本目录执行 `node tools/scripts/dev/serve-dist.mjs --dir=site`，'
    + '打开 http://127.0.0.1:5175/。不要通过file://打开页面。',
  '',
  'HTML使用no-cache，带哈希assets使用immutable；正式托管须配置相同策略。'
    + '规则范围与浏览器本地方案说明见USER-GUIDE.md。',
  '',
].join('\n');

function collectCases(suites, passedOnly = false) {
  const found = new Map();
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const key = `${spec.file}:${spec.line}:${spec.column}:${spec.title}:${test.projectName}`;
        if (!passedOnly || test.results.at(-1)?.status === 'passed') {
          found.set(key, test.projectName);
        }
      }
    }
    for (const [key, value] of collectCases(suite.suites ?? [], passedOnly)) {
      found.set(key, value);
    }
  }
  return found;
}

function verifyBrowserEvidence(fingerprint) {
  const evidence = [];
  const playwrightCli = repoPath('node_modules/@playwright/test/cli.js');
  for (const [name, config] of EVIDENCE_SUITES) {
    const report = readJson(repoPath(`artifacts/playwright/${name}.json`));
    const hasBadStats = report.stats.unexpected || report.stats.flaky || report.stats.skipped;
    if (report.config.metadata?.sourceFingerprint !== fingerprint || hasBadStats) {
      throw new Error(`${name}: stale or unsuccessful browser evidence. Run the full suite first.`);
    }
    const listingJson = execFileSync(
      process.execPath,
      [playwrightCli, 'test', '--config', config, '--list', '--reporter=json'],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    );
    const listing = JSON.parse(listingJson);
    const expected = collectCases(listing.suites);
    const actual = collectCases(report.suites, true);
    const incomplete = !expected.size
      || actual.size !== expected.size
      || [...expected.keys()].some(key => !actual.has(key));
    if (incomplete) {
      throw new Error(`${name}: focused or incomplete browser evidence; the current full case list must match.`);
    }
    const browsers = {};
    for (const browser of actual.values()) {
      browsers[browser] = (browsers[browser] ?? 0) + 1;
    }
    if (!browsers.chromium) {
      throw new Error(`${name}: missing Chromium release evidence.`);
    }
    evidence.push({
      suite: name,
      passed: actual.size,
      browsers,
      durationMs: report.stats.duration,
      sourceFingerprint: fingerprint,
    });
  }
  return evidence;
}

const fingerprint = sourceFingerprint();
const evidence = verifyBrowserEvidence(fingerprint);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();

await withBuildWorkspace(REPO_ROOT, 'web', async workspace => {
  const destination = resolve(workspace, 'candidate');
  await mkdir(destination);
  const site = resolve(destination, 'site');
  await mkdir(site);

  const dist = repoPath('src/web/dist');
  for (const entry of await readdir(dist, { withFileTypes: true })) {
    if (entry.name === '.vite') continue;
    await cp(resolve(dist, entry.name), resolve(site, entry.name), { recursive: entry.isDirectory() });
  }

  const files = [];
  for (const relPath of walkFiles(site, { relativeTo: site, skipDirs: [] })) {
    const buffer = await readFile(resolve(site, relPath));
    files.push({
      path: relPath,
      bytes: buffer.length,
      sha256: sha256(buffer),
    });
  }
  for (const required of REQUIRED_NOTICES) {
    if (!files.some(file => file.path === required)) {
      throw new Error(`Missing release notice: ${required}`);
    }
  }

  const pkg = readJson(repoPath('package.json'));
  const engineSource = await readFile(repoPath('src/engine/src/index.ts'), 'utf8');
  const engineMatch = engineSource.match(/export const ENGINE_VERSION = '([\d.]+)'/);
  if (!engineMatch) {
    throw new Error('Missing ENGINE_VERSION in src/engine/src/index.ts');
  }

  const manifest = {
    formatVersion: 1,
    status: 'local-candidate',
    version: pkg.version,
    createdAt: new Date().toISOString(),
    commit,
    sourceFingerprint: fingerprint,
    versions: {
      engine: engineMatch[1],
      data: DATA_VERSION,
      rules: 'timeline-v1',
    },
    base: '/',
    evidence,
    files,
  };
  writeJsonAtomic(resolve(destination, 'manifest.json'), manifest);

  await mkdir(resolve(destination, 'tools/scripts/dev'), { recursive: true });
  await cp(repoPath('tools/scripts/dev/serve-dist.mjs'), resolve(destination, 'tools/scripts/dev/serve-dist.mjs'));
  await mkdir(resolve(destination, 'src/web/server'), { recursive: true });
  await cp(repoPath('src/web/server/enka.mjs'), resolve(destination, 'src/web/server/enka.mjs'));

  const webReadme = await readFile(repoPath('src/web/README.md'), 'utf8');
  const guideHeading = '## 地脉工作台使用说明\n';
  const guideStart = webReadme.indexOf(guideHeading);
  if (guideStart < 0) {
    throw new Error('Missing user guide in src/web/README.md');
  }
  const guideEnd = webReadme.indexOf('\n## ', guideStart + guideHeading.length);
  const guideSection = webReadme.slice(guideStart, guideEnd < 0 ? undefined : guideEnd);
  const guide = `${guideSection.replace(/^#(#{1,5} )/gm, '$1').trimEnd()}\n`;
  await writeFile(resolve(destination, 'USER-GUIDE.md'), guide);
  await writeFile(resolve(destination, 'README.md'), RELEASE_README);

  if (sourceFingerprint() !== fingerprint) {
    throw new Error('Source changed while preparing the release.');
  }

  const published = await publishRelease(
    REPO_ROOT,
    'web',
    destination,
    () => ({
      formatVersion: 1,
      status: 'local-candidate',
      version: pkg.version,
      commit,
      sourceFingerprint: fingerprint,
      base: '/',
    }),
    `${commit.slice(0, 7)}-`,
  );
  console.log(published.directory);
});
