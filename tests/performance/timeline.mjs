import { resolve } from 'node:path';
import { catalogPlugin } from '../../tools/lib/build/catalog-plugin.mjs';
import { sourceFingerprint } from '../../tools/lib/catalog/source-fingerprint.mjs';
import { withModuleLoader } from '../../tools/lib/shared/module-loader.mjs';
import { REPO_ROOT, repoPath, writeJsonAtomic } from '../../tools/lib/shared/repo.mjs';

const aliases = {
  '@leyline/schema/version': resolve(REPO_ROOT, 'src/schema/src/common/version.ts'),
  '@leyline/schema/content-hash': resolve(REPO_ROOT, 'src/schema/src/common/content-hash.ts'),
  '@leyline/schema/metadata-fields': resolve(REPO_ROOT, 'src/schema/src/content/metadata-fields.ts'),
  '@leyline/schema/buffs': resolve(REPO_ROOT, 'src/schema/src/calculation/buffs.ts'),
  '@leyline/schema/hit-bindings': resolve(REPO_ROOT, 'src/schema/src/calculation/hit-bindings.ts'),
  '@leyline/schema/party-infusion': resolve(REPO_ROOT, 'src/schema/src/calculation/party-infusion.ts'),
  '@leyline/schema': resolve(REPO_ROOT, 'src/schema/src/index.ts'),
  '@leyline/game-data/version': resolve(REPO_ROOT, 'src/game-data/src/version.ts'),
  '@leyline/game-data/character-file': resolve(REPO_ROOT, 'src/game-data/src/character-file.ts'),
  '@leyline/game-data/calculation-library': resolve(REPO_ROOT, 'src/game-data/src/calculation-library.ts'),
  '@leyline/game-data/link-content': resolve(REPO_ROOT, 'src/game-data/src/link-content.ts'),
  '@leyline/game-data/character-metadata': resolve(REPO_ROOT, 'src/game-data/src/character-metadata.ts'),
  '@leyline/game-data/equipment-metadata': resolve(REPO_ROOT, 'src/game-data/src/equipment-metadata.ts'),
  '@leyline/game-data/artifact-probability': resolve(REPO_ROOT, 'src/game-data/src/artifact-probability.ts'),
  '@leyline/game-data': resolve(REPO_ROOT, 'src/game-data/src/index.ts'),
  '@leyline/engine': resolve(REPO_ROOT, 'src/engine/src/index.ts'),
};
const aliasPlugin = {
  name: 'leyline-workspace-aliases',
  config: () => ({ resolve: { alias: aliases } }),
};

const outputPath = repoPath('artifacts/performance/timeline.json');

await withModuleLoader(async loader => {
  const [fixturesModule, engineModule] = await loader.loadMany([
    '/tests/helpers/test-fixtures.ts',
    '/src/engine/src/index.ts',
  ]);
  const { createSampleAccount } = fixturesModule;
  const { evaluateTimeline, resolveBuild } = engineModule;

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
    if (run >= 0) {
      samples.push(performance.now() - start);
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
  writeJsonAtomic(outputPath, report);
  console.log(JSON.stringify(report, null, 2));
}, { plugins: [catalogPlugin(), aliasPlugin] });
