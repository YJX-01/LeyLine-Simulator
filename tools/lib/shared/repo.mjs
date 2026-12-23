import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

const DEFAULT_SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git']);

export function repoPath(...segments) {
  return resolve(REPO_ROOT, ...segments);
}

export function portablePath(targetPath, base = REPO_ROOT) {
  return relative(base, targetPath).replaceAll('\\', '/');
}

/**
 * Recursively collect files under `dirPath`.
 * Returns absolute paths by default, or POSIX paths relative to `options.relativeTo` when provided.
 */
export function walkFiles(dirPath, options = {}) {
  const {
    filter,
    skipDirs = DEFAULT_SKIP_DIRS,
    sort = true,
    rejectSymlinks = false,
    relativeTo,
  } = options;
  const absRoot = resolve(dirPath);
  if (!existsSync(absRoot)) return [];
  const skipSet = skipDirs instanceof Set ? skipDirs : new Set(skipDirs);
  const results = [];

  function visit(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = resolve(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        if (rejectSymlinks) {
          throw new Error(`Symlink is not allowed: ${fullPath}`);
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (!skipSet.has(entry.name)) {
          visit(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const outputPath = relativeTo ? portablePath(fullPath, relativeTo) : fullPath;
      if (!filter || filter(outputPath, entry)) {
        results.push(outputPath);
      }
    }
  }

  visit(absRoot);
  if (sort) {
    results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return results;
}

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function sha256File(filePath) {
  return sha256(readFileSync(filePath));
}

export function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function writeJsonAtomic(filePath, value) {
  const absPath = resolve(filePath);
  const dir = dirname(absPath);
  mkdirSync(dir, { recursive: true });
  const tempPath = resolve(dir, `.${basename(absPath)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  const content = `${JSON.stringify(value, null, 2)}\n`;
  let renamed = false;
  let fd;
  try {
    fd = openSync(tempPath, 'wx');
    try {
      writeFileSync(fd, content, 'utf8');
    } finally {
      closeSync(fd);
      fd = undefined;
    }
    renameSync(tempPath, absPath);
    renamed = true;
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
    if (!renamed) {
      rmSync(tempPath, { force: true });
    }
  }
}
