import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { catalogPlugin } from '../../tools/lib/build/catalog-plugin.mjs';
import { sourceFingerprint } from '../../tools/lib/catalog/source-fingerprint.mjs';
import { withModuleLoader } from '../../tools/lib/shared/module-loader.mjs';
import { repoPath, sha256, writeJsonAtomic } from '../../tools/lib/shared/repo.mjs';

const input = '.references/enka/official-example.json';
const outputPath = repoPath('artifacts/performance/timeline.json');

if (!existsSync(repoPath(input))) {
  const report = {
    status: 'skipped',
    sourceFingerprint: sourceFingerprint(),
    input,
    gap: 'Original public showcase is unavailable; no replacement data was generated.',
  };
  writeJsonAtomic(outputPath, report);
  console.log(JSON.stringify(report));
  process.exit(0);
}

await withModuleLoader(async loader => {
  // The input is an actual public showcase, without an observed combat timeline.
  const [enkaImportModule, accountModule, engineModule] = await loader.loadMany([
    '/src/web/src/domain/imports/enka-import.ts',
    '/src/web/src/domain/account/account.ts',
    '/src/engine/src/index.ts',
  ]);
  const { previewEnkaImport } = enkaImportModule;
  const { createAccount } = accountModule;
  const { evaluateTimeline, resolveBuild } = engineModule;

  const bytes = await readFile(repoPath(input));
  const raw = JSON.parse(bytes.toString('utf8'));
  const preview = await previewEnkaImport(raw, String(raw.uid), createAccount());
  const builds = preview.rows.map(row => row.character.showcase?.build).filter(Boolean);
  if (!builds.length) {
    throw new Error('The actual showcase contains no parsed builds.');
  }

  const samples = [];
  let statuses;
  for (let run = -1; run < 7; run++) {
    const begin = performance.now();
    statuses = builds.map(build => resolveBuild(build).status);
    if (run >= 0) {
      samples.push(performance.now() - begin);
    }
  }
  samples.sort((a, b) => a - b);

  // Empty axes sum to zero independently of engine mechanics; no game events are invented.
  const empty = evaluateTimeline({
    calculationProfile: 'direct',
    id: 'empty-axis',
    candidate: { id: 'empty', actors: [] },
    conditions: {},
    timeline: [],
    objective: {},
  });
  if (empty.status !== 'complete' || empty.totalValue !== 0) {
    throw new Error('Empty aggregation failed.');
  }
  if (samples[6] > 2000) {
    throw new Error('Recorded build resolution exceeded 2 seconds.');
  }

  const report = {
    measuredAt: new Date().toISOString(),
    sourceFingerprint: sourceFingerprint(),
    input,
    sha256: sha256(bytes),
    method: 'One warmup and seven runs resolving every build in the original public showcase; '
      + 'p95 is the maximum of seven.',
    builds: builds.length,
    statuses,
    medianMs: samples[3],
    p95Ms: samples[6],
    budgetMs: 2000,
    gap: 'No recorded combat timeline exists. This measures build resolution and empty aggregation, '
      + 'not full-axis throughput or game damage acceptance.',
  };
  writeJsonAtomic(outputPath, report);
  console.log(JSON.stringify(report, null, 2));
}, { plugins: [catalogPlugin()] });
