import { existsSync, realpathSync } from 'node:fs';
import { relative } from 'node:path';
import {
  assertBuildOutput,
  assertNoActiveBuilds,
  pruneReleases,
  removeBuildOutput,
} from '../../lib/build/build-outputs.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { REPO_ROOT } from '../../lib/shared/repo.mjs';

const DEFAULT_CLEAN_PATHS = [
  'artifacts/performance',
  'artifacts/playwright',
  'test-results',
  'playwright-report',
  'coverage',
  'src/web/dist',
  'src/web/dist-subpath',
  'src/web/dist-desktop',
  'src/game-data/generated',
  'src/web/generated',
  '.cache/public',
  '.cache/build',
  'artifacts/desktop-stage',
  'artifacts/desktop-preview',
];

const { flags } = parseCliArgs(process.argv.slice(2), {
  flags: ['cache', 'releases', 'dry-run'],
  usage: 'node tools/scripts/dev/clean.mjs [--cache | --releases] [--dry-run]',
});

if (flags.cache && flags.releases) {
  throw new Error('Cannot combine --cache and --releases in a single invocation.');
}

const root = realpathSync(REPO_ROOT);
const dryRun = flags['dry-run'];

if (flags.releases) {
  for (const kind of ['desktop', 'web']) {
    const result = await pruneReleases(root, kind, { dryRun });
    for (const path of result.removed) {
      console.log(`${dryRun ? 'Would remove' : 'Removed'} ${relative(root, path)}`);
    }
    console.log(`${kind}: ${result.kept.length} completed releases retained (limit 2).`);
  }
} else {
  const paths = flags.cache ? ['.cache'] : DEFAULT_CLEAN_PATHS;
  // Validate every target before deleting anything. Never accept caller-supplied paths.
  assertNoActiveBuilds(root);
  const targets = paths.map(path => ({ path, target: assertBuildOutput(root, path) }));
  for (const { path, target } of targets) {
    if (!existsSync(target)) continue;
    if (dryRun) {
      console.log(`Would remove ${path}/`);
    } else {
      removeBuildOutput(root, target);
      console.log(`Removed ${path}/`);
    }
  }
  console.log(dryRun ? 'Cleanup preview complete.' : 'Cleanup complete.');
}
