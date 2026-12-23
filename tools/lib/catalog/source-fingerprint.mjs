import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { REPO_ROOT, repoPath, walkFiles } from '../shared/repo.mjs';

const FINGERPRINT_DIRS = [
  'src/web/src',
  'src/web/server',
  'src/web/desktop',
  'assets',
  'src/engine/src',
  'src/schema/src',
  'src/game-data/src',
  'src/game-data/data',
  'tests',
  'tools/scripts',
  'tools/lib',
  'tools/data',
  'tools/patches',
  'licenses',
];

const FINGERPRINT_FILES = [
  'THIRD_PARTY_NOTICES.md',
  'CREDITS.md',
  'package.json',
  'src/web/package.json',
  'src/web/README.md',
  'src/web/vite.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'playwright.config.ts',
  'playwright.production.config.ts',
  'tsconfig.json',
  'vitest.config.ts',
];

export function sourceFingerprint() {
  const hash = createHash('sha256');
  function feedFile(relPath) {
    hash.update(relPath);
    hash.update('\0');
    hash.update(readFileSync(repoPath(relPath)));
    hash.update('\0');
  }
  for (const dir of FINGERPRINT_DIRS) {
    const files = walkFiles(repoPath(dir), { relativeTo: REPO_ROOT, skipDirs: [] });
    for (const relPath of files) {
      feedFile(relPath);
    }
  }
  for (const relPath of FINGERPRINT_FILES) {
    feedFile(relPath);
  }
  return hash.digest('hex');
}
