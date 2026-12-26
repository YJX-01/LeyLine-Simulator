import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { readJson, repoPath, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const RETIRED_UI_PATTERN = new RegExp(
  '(?:LegacyWorkspaceShell|LegacyAccountLibrary|DeveloperTools|AnnotationWorkbench'
    + '|(?:^|/)Workbench|P3Panel|RealGamePanel|AxisCreation|attack\\.worker|charts/runtime)\\.(?:vue|ts)',
);
const FORBIDDEN_WORKBENCH_PATTERN = /chart-|echarts-|EChartCanvas|shared\/charts\/|charts\/runtime|DeveloperTools/;

const { options } = parseCliArgs(process.argv.slice(2), {
  options: ['dist', 'output'],
  usage: 'node tools/scripts/checks/check-build.mjs [--dist=<dir>] [--output=<file>]',
});

const dist = repoPath(options.dist ?? 'src/web/dist');
const manifest = readJson(resolve(dist, '.vite/manifest.json'));
const entry = Object.keys(manifest).find(key => manifest[key].isEntry);
const shellEntry = Object.keys(manifest).find(
  key => key === 'src/app/WorkspaceShell.vue' || (manifest[key].name === 'WorkspaceShell' && manifest[key].isDynamicEntry),
);

if (!entry || !shellEntry) {
  throw new Error('Missing application entries.');
}

function closure(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  if (!manifest[key]) {
    throw new Error(`Missing manifest dependency: ${key}`);
  }
  seen.add(key);
  for (const dependency of manifest[key].imports ?? []) {
    closure(dependency, seen);
  }
  return seen;
}

const files = [];
for (const file of await readdir(resolve(dist, 'assets'))) {
  if (!file.endsWith('.js')) continue;
  const buffer = await readFile(resolve(dist, 'assets', file));
  files.push({
    file: `assets/${file}`,
    bytes: buffer.length,
    gzipBytes: gzipSync(buffer).length,
  });
}

function sumGzipBytes(keys) {
  return [...keys].reduce((total, key) => {
    const matched = files.find(file => file.file === manifest[key].file);
    return total + (matched?.gzipBytes ?? 0);
  }, 0);
}

const boot = closure(entry);
const workbench = closure(shellEntry);

if (Object.keys(manifest).some(key => RETIRED_UI_PATTERN.test(key))) {
  throw new Error('Retired UI entered the production build.');
}
if ([...workbench].some(key => FORBIDDEN_WORKBENCH_PATTERN.test(key))) {
  throw new Error('Developer tools or charts entered the default static dependency graph.');
}

const budgets = {
  largestJavaScriptBytes: 500_000,
  bootstrapGzipBytes: 50_000,
  workbenchGzipBytes: 150_000,
};
const report = {
  formatVersion: 1,
  budgets,
  bootstrapGzipBytes: sumGzipBytes(boot),
  workbenchGzipBytes: sumGzipBytes(workbench),
  files,
};

const overBudget = files.some(file => file.bytes > budgets.largestJavaScriptBytes)
  || report.bootstrapGzipBytes > budgets.bootstrapGzipBytes
  || report.workbenchGzipBytes > budgets.workbenchGzipBytes;
if (overBudget) {
  throw new Error(`Build budget exceeded: ${JSON.stringify(report)}`);
}

const output = repoPath(options.output ?? 'artifacts/performance/build.json');
writeJsonAtomic(output, report);
console.log(JSON.stringify(report, null, 2));
