import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceFingerprint } from '../../tools/lib/catalog/source-fingerprint.mjs';
import { catalogPlugin } from '../../tools/scripts/build/catalog-plugin.mjs';

const root = resolve(import.meta.dirname, '../..');
const aliases = {
  '@leyline/schema/version': resolve(root, 'src/schema/src/common/version.ts'),
  '@leyline/schema/content-hash': resolve(root, 'src/schema/src/common/content-hash.ts'),
  '@leyline/schema/metadata-fields': resolve(root, 'src/schema/src/content/metadata-fields.ts'),
  '@leyline/schema/buffs': resolve(root, 'src/schema/src/calculation/buffs.ts'),
  '@leyline/schema/hit-bindings': resolve(root, 'src/schema/src/calculation/hit-bindings.ts'),
  '@leyline/schema/party-infusion': resolve(root, 'src/schema/src/calculation/party-infusion.ts'),
  '@leyline/schema': resolve(root, 'src/schema/src/index.ts'),
  '@leyline/game-data/version': resolve(root, 'src/game-data/src/version.ts'),
  '@leyline/game-data/character-file': resolve(root, 'src/game-data/src/character-file.ts'),
  '@leyline/game-data/calculation-library': resolve(root, 'src/game-data/src/calculation-library.ts'),
  '@leyline/game-data/link-content': resolve(root, 'src/game-data/src/link-content.ts'),
  '@leyline/game-data/character-metadata': resolve(root, 'src/game-data/src/character-metadata.ts'),
  '@leyline/game-data/equipment-metadata': resolve(root, 'src/game-data/src/equipment-metadata.ts'),
  '@leyline/game-data/artifact-probability': resolve(root, 'src/game-data/src/artifact-probability.ts'),
  '@leyline/game-data': resolve(root, 'src/game-data/src/index.ts'),
  '@leyline/engine': resolve(root, 'src/engine/src/index.ts'),
};

const require = createRequire(new URL('../../src/web/package.json', import.meta.url));
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
const server = await createServer({
  root,
  configFile: false,
  plugins: [catalogPlugin()],
  resolve: { alias: aliases },
  logLevel: 'silent',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null },
});

try {
  const { createSampleAccount } = await server.ssrLoadModule('/tests/helpers/test-fixtures.ts');
  const { evaluateTimeline, resolveBuild } = await server.ssrLoadModule('/src/engine/src/index.ts');

  const record = await createSampleAccount({
    id: 'perf-timeline-account',
    characterIds: ['jean', 'bennett', 'xiangling', 'kaeya'],
    artifactCount: 20,
    seed: 20260401,
  });
  const builds = record.extras.teams[0]?.project.candidate.actors
    .map(actor => actor.build)
    .filter(Boolean) ?? [];
  if (builds.length !== 4 || builds.some(build => build.artifacts.length !== 5)) {
    throw new Error(`Expected 4 fully equipped builds, got ${builds.length}.`);
  }

  const samples = [];
  let statuses = [];
  for (let run = -1; run < 7; run++) {
    const start = performance.now();
    statuses = builds.map(build => resolveBuild(build).status);
    if (run >= 0) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);

  const empty = evaluateTimeline({
    calculationProfile: 'direct',
    id: 'empty-axis',
    candidate: { id: 'empty', actors: [] },
    conditions: {},
    timeline: [],
    objective: {},
  });
  if (empty.status !== 'complete' || empty.totalValue !== 0) {
    throw new Error('Empty timeline aggregation failed.');
  }

  const budgetMs = 2000;
  if (samples[6] > budgetMs) {
    throw new Error(`Generated 4-member build resolution exceeded ${budgetMs}ms (p95=${samples[6].toFixed(2)}ms).`);
  }

  const report = {
    measuredAt: new Date().toISOString(),
    sourceFingerprint: sourceFingerprint(),
    input: 'generated:4-member-full-builds(seed=20260401)',
    method: 'One warmup and seven runs resolving 4 fully equipped generated builds; p95 is the maximum of seven.',
    builds: builds.length,
    statuses,
    samplesMs: samples.map(value => Number(value.toFixed(3))),
    medianMs: Number(samples[3].toFixed(3)),
    p95Ms: Number(samples[6].toFixed(3)),
    budgetMs,
  };
  await mkdir(resolve(root, 'artifacts/performance'), { recursive: true });
  await writeFile(resolve(root, 'artifacts/performance/timeline.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await server.close();
}
