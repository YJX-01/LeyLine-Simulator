import { existsSync } from 'node:fs';
import { sep } from 'node:path';
import { sourceFingerprint } from '../catalog/source-fingerprint.mjs';
import { readJson, repoPath } from '../shared/repo.mjs';

export async function desktopExecutable(requireCurrent = false) {
  const latest = repoPath('artifacts/desktop/latest.json');
  if (!existsSync(latest)) {
    throw new Error('Desktop build missing. Run pnpm desktop:build first.');
  }
  const manifest = readJson(latest);
  if (manifest.formatVersion !== 1 || typeof manifest.executable !== 'string') {
    throw new Error('Invalid desktop release manifest');
  }
  if (requireCurrent && manifest.sourceFingerprint !== sourceFingerprint()) {
    throw new Error('Desktop package is stale; run pnpm desktop:build before acceptance.');
  }
  const executable = repoPath(manifest.executable);
  const releaseRoot = repoPath('artifacts/desktop/releases') + sep;
  if (!executable.startsWith(releaseRoot) || !existsSync(executable)) {
    throw new Error('Desktop release is missing or outside the release directory');
  }
  return executable;
}
