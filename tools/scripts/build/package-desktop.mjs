import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { packager } from '@electron/packager';
import {
  assertBuildOutput,
  publishRelease,
  removeBuildOutput,
  withBuildWorkspace,
  writeOutputAtomic,
} from '../../lib/build/build-outputs.mjs';
import { sourceFingerprint } from '../../lib/catalog/source-fingerprint.mjs';
import { REPO_ROOT, readJson, repoPath, sha256 } from '../../lib/shared/repo.mjs';

const startedAt = performance.now();
const fingerprint = sourceFingerprint();
const version = readJson(repoPath('package.json')).version;
const require = createRequire(repoPath('src/web/package.json'));
const vite = resolve(dirname(require.resolve('vite/package.json')), 'bin/vite.js');

await withBuildWorkspace(REPO_ROOT, 'desktop', async workspace => {
  const stage = resolve(workspace, 'app');
  const outputDirectory = resolve(workspace, 'output');
  await mkdir(stage);
  await cp(repoPath('src/web/desktop'), resolve(stage, 'desktop'), { recursive: true });
  await cp(repoPath('src/web/server'), resolve(stage, 'server'), { recursive: true });

  const stageManifest = {
    name: 'leyline-desktop',
    productName: 'LeyLine',
    version,
    type: 'module',
    main: 'desktop/main.mjs',
  };
  await writeFile(resolve(stage, 'package.json'), `${JSON.stringify(stageManifest, null, 2)}\n`);

  // Build into the temporary app directly; do not keep a second dist-desktop copy.
  execFileSync(
    process.execPath,
    [vite, 'build', '--base=./', `--outDir=${resolve(stage, 'renderer')}`, '--emptyOutDir'],
    { cwd: repoPath('src/web'), stdio: 'inherit', windowsHide: true },
  );

  const electronVersion = readJson(repoPath('node_modules/electron/package.json')).version;
  const electronChecksums = readJson(repoPath('node_modules/electron/checksums.json'));
  const electronSource = process.env.LEYLINE_ELECTRON_ZIP_DIR
    ? { electronZipDir: resolve(process.env.LEYLINE_ELECTRON_ZIP_DIR) }
    : { download: { checksums: electronChecksums } };

  const output = await packager({
    dir: stage,
    out: outputDirectory,
    name: 'LeyLine',
    platform: process.platform,
    arch: process.arch,
    electronVersion,
    overwrite: false,
    asar: true,
    prune: false,
    ...electronSource,
    appCopyright: 'LeyLine contributors',
    executableName: 'LeyLine',
  });

  for (const directory of output) {
    for (const name of ['LICENSE', 'LICENSES.chromium.html']) {
      const bundled = await readFile(resolve(directory, name));
      if (!bundled.length) {
        throw new Error(`Desktop notice is empty: ${name}`);
      }
      const distOriginal = repoPath('node_modules/electron/dist', name);
      const reference = existsSync(distOriginal)
        ? distOriginal
        : name === 'LICENSE'
          ? repoPath('node_modules/electron/LICENSE')
          : null;
      if (reference && existsSync(reference)) {
        const original = await readFile(reference);
        if (sha256(original) !== sha256(bundled)) {
          throw new Error(`Desktop notice mismatch: ${name}`);
        }
      }
    }
  }

  const appPath = relative(outputDirectory, output[0]);
  const executableName = process.platform === 'win32' ? 'LeyLine.exe' : 'LeyLine';
  const executable = process.platform === 'darwin'
    ? resolve(output[0], 'LeyLine.app/Contents/MacOS/LeyLine')
    : resolve(output[0], executableName);
  const asar = process.platform === 'darwin'
    ? resolve(output[0], 'LeyLine.app/Contents/Resources/app.asar')
    : resolve(output[0], 'resources/app.asar');

  if (!(await stat(executable)).isFile() || !(await stat(asar)).size) {
    throw new Error('Desktop application is incomplete.');
  }
  if (sourceFingerprint() !== fingerprint) {
    throw new Error('Source changed during packaging; rebuild the desktop package.');
  }

  await mkdir(assertBuildOutput(REPO_ROOT, 'artifacts/desktop'), { recursive: true });
  if (process.platform === 'win32') {
    // The stable launcher reads the pointer, so publishing changes only one authoritative JSON file.
    const launcher = [
      '@echo off',
      'setlocal',
      'set "ELECTRON_RUN_AS_NODE="',
      'set "LEYLINE_DESKTOP_HOME=%~dp0"',
      'powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "'
        + '$homePath=$env:LEYLINE_DESKTOP_HOME; '
        + "$repoRoot=[IO.Path]::GetFullPath((Join-Path $homePath '..\\..')); "
        + "$release=Get-Content -LiteralPath (Join-Path $homePath 'latest.json') -Raw | ConvertFrom-Json; "
        + 'Start-Process -FilePath (Join-Path $repoRoot $release.executable)"',
      '',
    ].join('\r\n');
    writeOutputAtomic(REPO_ROOT, 'artifacts/desktop/Start-LeyLine.cmd', launcher);
  }

  const published = await publishRelease(
    REPO_ROOT,
    'desktop',
    outputDirectory,
    directory => ({
      formatVersion: 1,
      version,
      sourceFingerprint: fingerprint,
      directory: relative(REPO_ROOT, resolve(directory, appPath)),
      executable: relative(REPO_ROOT, resolve(directory, relative(outputDirectory, executable))),
    }),
  );

  if (existsSync(repoPath('src/web/dist-desktop'))) {
    removeBuildOutput(REPO_ROOT, 'src/web/dist-desktop');
  }
  const durationSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);
  console.log(`桌面端 v${version} 打包完成，耗时 ${durationSeconds}s，输出目录：${resolve(published.directory, appPath)}`);
});
