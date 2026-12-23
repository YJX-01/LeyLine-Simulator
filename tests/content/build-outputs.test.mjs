import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { afterEach, test } from 'node:test';
import { copyGeneratedFile, pruneGeneratedFiles, syncGeneratedFile } from '../../tools/lib/build/generated-files.mjs';
import {
  assertBuildOutput,
  assertNoActiveBuilds,
  pruneReleases,
  publishRelease,
  withBuildWorkspace,
} from '../../tools/lib/build/build-outputs.mjs';

const roots = [];
const packageBytes = readFileSync(new URL('../../package.json', import.meta.url));
const htmlBytes = readFileSync(new URL('../../src/web/index.html', import.meta.url));
const fingerprint = createHash('sha256').update(packageBytes).digest('hex');

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'leyline-output-check-'));
  roots.push(root);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '--quiet', root], { windowsHide: true });
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    assert.ok(root.startsWith(resolve(tmpdir()) + sep) && basename(root).startsWith('leyline-output-check-'));
    rmSync(root, { recursive: true, force: true });
  }
});

async function publish(root, kind, attempt) {
  return withBuildWorkspace(root, kind, async workspace => {
    const candidate = join(workspace, 'candidate');
    mkdirSync(candidate);
    if (kind === 'desktop') {
      mkdirSync(join(candidate, 'LeyLine-test'));
      writeFileSync(join(candidate, 'LeyLine-test/package.json'), packageBytes);
    } else {
      mkdirSync(join(candidate, 'site'));
      writeFileSync(join(candidate, 'site/index.html'), htmlBytes);
      writeFileSync(
        join(candidate, 'manifest.json'),
        JSON.stringify({ formatVersion: 1, status: 'local-candidate', sourceFingerprint: fingerprint }),
      );
    }
    return publishRelease(
      root,
      kind,
      candidate,
      directory => ({
        formatVersion: 1,
        sourceFingerprint: fingerprint,
        attempt,
        directory: relative(root, join(directory, kind === 'desktop' ? 'LeyLine-test' : 'site')),
      }),
      kind === 'desktop' ? 'build-' : 'abcdef0-',
    );
  });
}

for (const kind of ['desktop', 'web']) {
  test(`${kind} keeps latest two successful packages and removes staging`, async () => {
    const root = repository();
    const first = await publish(root, kind, 1);
    const second = await publish(root, kind, 2);
    const third = await publish(root, kind, 3);
    assert.deepEqual([first.retained, second.retained, third.retained], [1, 2, 2]);
    assert.deepEqual([existsSync(first.directory), existsSync(second.directory), existsSync(third.directory)], [false, true, true]);
    const pointerPath = join(root, kind === 'desktop' ? 'artifacts/desktop/latest.json' : 'artifacts/releases/latest.json');
    const pointer = JSON.parse(readFileSync(pointerPath, 'utf8'));
    assert.equal(pointer.attempt, 3);
    assert.equal(resolve(root, pointer.previous.releaseDirectory), second.directory);
    const dry = await pruneReleases(root, kind, { dryRun: true });
    assert.deepEqual([dry.kept.length, dry.removed.length], [2, 0]);
    assert.deepEqual(readdirSync(join(root, '.cache/build')), []);
  });
}

test('failed build and malformed pointer preserve previous packages', async () => {
  const root = repository();
  const first = await publish(root, 'desktop', 1);
  const second = await publish(root, 'desktop', 2);
  const pointerFile = join(root, 'artifacts/desktop/latest.json');
  const savedPointer = readFileSync(pointerFile);
  await assert.rejects(withBuildWorkspace(root, 'desktop', async workspace => {
    writeFileSync(join(workspace, 'unfinished-package'), packageBytes);
    throw new Error('Packaging failed');
  }), /Packaging failed/);
  assert.ok(existsSync(first.directory) && existsSync(second.directory));
  assert.deepEqual(readFileSync(pointerFile), savedPointer);
  writeFileSync(pointerFile, JSON.stringify({ releaseDirectory: 'src/game-data/data' }));
  await assert.rejects(publish(root, 'desktop', 3), /Not a managed/);
  assert.ok(existsSync(first.directory) && existsSync(second.directory));
  assert.deepEqual(readdirSync(join(root, '.cache/build')), []);
});

test('dry-run pruning preserves unrelated directories and removes only excess old releases', async () => {
  const root = repository();
  const current = await publish(root, 'desktop', 1);
  const parent = join(root, 'artifacts/desktop/releases');
  const older = ['build-old-1', 'build-old-2'].map(name => join(parent, name));
  for (const directory of older) {
    mkdirSync(join(directory, 'LeyLine-test'), { recursive: true });
    writeFileSync(
      join(directory, 'build-info.json'),
      JSON.stringify({ sourceFingerprint: fingerprint, completedAt: '2020-01-01T00:00:00Z' }),
    );
  }
  const unrelated = join(parent, 'personal-files');
  mkdirSync(unrelated);
  writeFileSync(join(unrelated, 'keep.txt'), packageBytes);
  const plan = await pruneReleases(root, 'desktop', { dryRun: true });
  assert.equal(plan.removed.length, 1);
  assert.ok(older.every(existsSync));
  await pruneReleases(root, 'desktop');
  assert.ok(existsSync(current.directory) && existsSync(unrelated));
  assert.equal(older.filter(existsSync).length, 1);
});

test('output guards reject sources, traversal, links, tracked files and active workspaces', async () => {
  const root = repository();
  const outside = repository();
  assert.throws(() => assertBuildOutput(root, 'src/game-data/data'), /Not a managed/);
  assert.throws(() => assertBuildOutput(root, '../outside'), /Not a managed/);
  const cache = join(root, '.cache');
  let linked = false;
  try {
    symlinkSync(outside, cache, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
  }
  if (linked) {
    assert.throws(() => assertBuildOutput(root, '.cache/public'), /linked output/);
    rmSync(cache);
  }
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'tracked'), packageBytes);
  execFileSync('git', ['-C', root, 'add', '-f', '.cache/tracked'], { windowsHide: true });
  assert.throws(() => assertBuildOutput(root, '.cache'), /tracked build output/);
  await withBuildWorkspace(root, 'desktop', async () => {
    assert.throws(() => assertNoActiveBuilds(root), /Build still running/);
  });
  assert.doesNotThrow(() => assertNoActiveBuilds(root));
});

test('generated files detect missing, stale and obsolete copies without rewriting identical bytes', () => {
  const root = repository();
  const directory = join(root, 'src/web/generated');
  const file = join(directory, 'current.json');
  assert.throws(() => syncGeneratedFile(file, packageBytes, true), /Missing or stale generated file/);
  assert.equal(syncGeneratedFile(file, packageBytes), true);
  utimesSync(file, new Date('2000-01-01T00:00:00Z'), new Date('2000-01-01T00:00:00Z'));
  const before = statSync(file).mtimeMs;
  assert.equal(syncGeneratedFile(file, packageBytes), false);
  assert.equal(syncGeneratedFile(file, packageBytes, true), false);
  assert.throws(() => syncGeneratedFile(file, htmlBytes, true), /Missing or stale generated file/);
  assert.equal(copyGeneratedFile(new URL('../../package.json', import.meta.url), file), false);
  assert.equal(statSync(file).mtimeMs, before);
  const obsolete = join(directory, 'retired.json');
  writeFileSync(obsolete, packageBytes);
  assert.throws(() => pruneGeneratedFiles(root, directory, ['current.json'], true), /Obsolete generated/);
  assert.ok(existsSync(obsolete));
  pruneGeneratedFiles(root, directory, ['current.json']);
  assert.equal(existsSync(obsolete), false);
  assert.deepEqual(readFileSync(file), packageBytes);
});
