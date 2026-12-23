import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { isMainModule, parseCliArgs } from '../../../tools/lib/shared/cli.mjs';
import {
  createModuleLoader,
  loadWorkspaceModules,
  withModuleLoader,
} from '../../../tools/lib/shared/module-loader.mjs';
import {
  REPO_ROOT,
  portablePath,
  readJson,
  repoPath,
  sha256,
  sha256File,
  walkFiles,
  writeJsonAtomic,
} from '../../../tools/lib/shared/repo.mjs';

test('repo helpers resolve paths, hash content, walk deterministically, and write JSON atomically', () => {
  assert.ok(existsSync(repoPath('package.json')));
  assert.equal(REPO_ROOT.endsWith('/'), false);
  assert.equal(REPO_ROOT.endsWith('\\'), false);
  assert.equal(portablePath(repoPath('tools', 'lib', 'shared', 'repo.mjs')), 'tools/lib/shared/repo.mjs');

  assert.equal(
    sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    sha256(Buffer.from('abc', 'utf8')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    sha256(new Uint8Array([97, 98, 99])),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );

  const sandbox = mkdtempSync(resolve(tmpdir(), 'leyline-tools-shared-'));
  try {
    const nestedFile = resolve(sandbox, 'nested', 'state.json');
    const payload = { version: 1, items: ['b', 'a'] };
    writeJsonAtomic(nestedFile, payload);
    assert.deepEqual(readJson(nestedFile), payload);
    const rawText = readFileSync(nestedFile, 'utf8');
    assert.equal(rawText, `${JSON.stringify(payload, null, 2)}\n`);
    assert.equal(sha256File(nestedFile), sha256(rawText));
    assert.deepEqual(readdirSync(resolve(sandbox, 'nested')), ['state.json']);

    mkdirSync(resolve(sandbox, 'node_modules'), { recursive: true });
    writeFileSync(resolve(sandbox, 'node_modules', 'ignored.mjs'), '', 'utf8');
    mkdirSync(resolve(sandbox, 'dir'), { recursive: true });
    writeFileSync(resolve(sandbox, 'z.txt'), '', 'utf8');
    writeFileSync(resolve(sandbox, 'a.mjs'), '', 'utf8');
    writeFileSync(resolve(sandbox, 'dir', 'b.mjs'), '', 'utf8');

    const absWalk = walkFiles(sandbox, { filter: path => path.endsWith('.mjs') });
    assert.deepEqual(absWalk, [
      resolve(sandbox, 'a.mjs'),
      resolve(sandbox, 'dir', 'b.mjs'),
    ]);
    const relWalk = walkFiles(sandbox, {
      filter: path => path.endsWith('.mjs'),
      relativeTo: sandbox,
    });
    assert.deepEqual(relWalk, ['a.mjs', 'dir/b.mjs']);

    const linkPath = resolve(sandbox, 'link.mjs');
    let symlinkCreated = false;
    try {
      symlinkSync(resolve(sandbox, 'a.mjs'), linkPath, 'file');
      symlinkCreated = true;
    } catch {
      // Skip symlink assertion on environments without symlink privileges.
    }
    if (symlinkCreated) {
      assert.throws(() => walkFiles(sandbox, { rejectSymlinks: true }), /Symlink is not allowed/);
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('cli helpers parse flags, options, positionals, errors, and main module check', () => {
  const schema = {
    flags: ['check', 'dry-run'],
    options: ['dir', 'output'],
    allowPositionals: true,
    minPositionals: 1,
    maxPositionals: 2,
    usage: 'tool [--check] [--dir <path>] <target>',
  };

  assert.deepEqual(
    parseCliArgs(['--check', '--dir=src', '--output', 'dist', 'file-a'], schema),
    {
      flags: { check: true, 'dry-run': false },
      options: { dir: 'src', output: 'dist' },
      positionals: ['file-a'],
    },
  );
  assert.deepEqual(
    parseCliArgs(['--dry-run', '--', '--literal-positional'], schema),
    {
      flags: { check: false, 'dry-run': true },
      options: { dir: undefined, output: undefined },
      positionals: ['--literal-positional'],
    },
  );

  assert.throws(
    () => parseCliArgs(['--unknown', 'file-a'], schema),
    /Unknown option: --unknown[\s\S]*Usage: tool/,
  );
  assert.throws(
    () => parseCliArgs(['--dir'], schema),
    /Missing value for option --dir/,
  );
  assert.throws(
    () => parseCliArgs(['--dir', '--check', 'file-a'], schema),
    /Missing value for option --dir/,
  );
  assert.throws(
    () => parseCliArgs(['--dir=', 'file-a'], schema),
    /Missing or invalid value for option --dir/,
  );
  assert.throws(
    () => parseCliArgs(['--dir=--oops', 'file-a'], schema),
    /Missing or invalid value for option --dir/,
  );
  assert.throws(
    () => parseCliArgs(['--check=true', 'file-a'], schema),
    /Flag --check does not accept a value/,
  );
  assert.throws(
    () => parseCliArgs([], schema),
    /Expected at least 1 positional/,
  );
  assert.throws(
    () => parseCliArgs(['a', 'b', 'c'], schema),
    /Expected at most 2 positional/,
  );
  assert.throws(
    () => parseCliArgs(['extra'], { flags: ['check'], usage: 'strict-tool [--check]' }),
    /Unexpected positional argument: extra[\s\S]*Usage: strict-tool/,
  );

  assert.equal(isMainModule(pathToFileURL(process.argv[1]).href), true);
  assert.equal(isMainModule(pathToFileURL(repoPath('package.json')).href), false);
});

test('module loader reuses a single Vite SSR server across sequential and concurrent loads', async () => {
  const result = await withModuleLoader(async loader => {
    assert.equal(loader.serverStartCount, 0);
    const [schemaMod, engineMod] = await Promise.all([
      loader.load('/src/schema/src/index.ts'),
      loader.load('/src/engine/src/index.ts'),
    ]);
    assert.equal(loader.serverStartCount, 1);
    const reloadedSchema = await loader.load('/src/schema/src/index.ts');
    assert.equal(loader.serverStartCount, 1);
    return {
      hasSchemaExports: Object.keys(schemaMod).length > 0,
      hasEngineExports: Object.keys(engineMod).length > 0,
      sameSchemaModule: schemaMod === reloadedSchema,
    };
  });
  assert.equal(result.hasSchemaExports, true);
  assert.equal(result.hasEngineExports, true);
  assert.equal(result.sameSchemaModule, true);

  const [schemaBatch, engineBatch] = await loadWorkspaceModules([
    '/src/schema/src/index.ts',
    '/src/engine/src/index.ts',
  ]);
  assert.ok(Object.keys(schemaBatch).length > 0);
  assert.ok(Object.keys(engineBatch).length > 0);

  const disposableLoader = createModuleLoader();
  await disposableLoader[Symbol.asyncDispose]();
  await disposableLoader.close();
  assert.equal(disposableLoader.serverStartCount, 0);
});
