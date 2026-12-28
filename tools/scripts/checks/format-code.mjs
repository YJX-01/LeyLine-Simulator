import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatMetadata } from '../../lib/catalog/metadata-order.mjs';
import {
  analyzeFileFormatting,
  collectFormattingTargets,
  formatFileContent,
  isFormattingTarget,
  isSupportedExplicitFile,
  MAX_CODE_LINE_LENGTH,
  SOURCE_DIRS,
} from '../../lib/checks/formatting.mjs';
import { isMainModule, parseCliArgs } from '../../lib/shared/cli.mjs';
import { portablePath, REPO_ROOT, repoPath, writeJsonAtomic } from '../../lib/shared/repo.mjs';

const METADATA_GROUPS = [
  ['characters', 'src/game-data/data/characters'],
  ['weapons', 'src/game-data/data/weapons'],
  ['sets', 'src/game-data/data/artifact-sets'],
];

function getChangedFiles() {
  const output = execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const files = new Set();
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    if (rawLine.slice(0, 2).includes('D')) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) filePart = filePart.split(' -> ').pop().trim();
    if (filePart.startsWith('"') && filePart.endsWith('"')) filePart = filePart.slice(1, -1);
    const rel = filePart.replaceAll('\\', '/');
    if (isFormattingTarget(rel) && existsSync(repoPath(rel))) files.add(rel);
  }
  return [...files].sort();
}

function resolveTargetFiles(positionals, changed) {
  if (positionals.length === 0) {
    return changed ? getChangedFiles() : collectFormattingTargets(SOURCE_DIRS);
  }
  const resolved = [];
  for (const item of positionals) {
    const abs = resolve(process.cwd(), item);
    if (!existsSync(abs)) {
      console.error(`${item}: file not found`);
      process.exitCode = 1;
      continue;
    }
    const rel = portablePath(abs);
    if (isSupportedExplicitFile(rel)) resolved.push(rel);
  }
  return [...new Set(resolved)].sort();
}

function runMetadataMode(writeMode) {
  let totalFiles = 0;
  let changedFiles = 0;
  for (const [group, directory] of METADATA_GROUPS) {
    const folder = repoPath(directory);
    const names = readdirSync(folder).filter(entry => entry.endsWith('.json')).sort();
    for (const name of names) {
      const relPath = `${directory}/${name}`;
      const absPath = resolve(folder, name);
      const before = readFileSync(absPath, 'utf8');
      const formatted = formatMetadata(group, JSON.parse(before));
      totalFiles++;
      if (before === `${JSON.stringify(formatted, null, 2)}\n`) continue;
      changedFiles++;
      if (writeMode) {
        writeJsonAtomic(absPath, formatted);
        console.log(`formatted ${relPath}`);
      } else {
        console.error(`${relPath}: metadata field order differs from canonical format`);
      }
    }
  }
  if (writeMode) {
    console.log(`Formatted ${changedFiles}/${totalFiles} metadata files.`);
  } else if (changedFiles > 0) {
    console.error(`Metadata format check failed (${changedFiles}/${totalFiles} files out of order).`);
    process.exitCode = 1;
  } else {
    console.log(`Metadata format check passed (${totalFiles} files).`);
  }
}

function runCodeMode(writeMode, targetFiles) {
  if (writeMode) {
    let changedCount = 0;
    for (const relPath of targetFiles) {
      const absPath = repoPath(relPath);
      const before = readFileSync(absPath, 'utf8');
      const after = formatFileContent(relPath, before);
      if (after === before) continue;
      writeFileSync(absPath, after, 'utf8');
      changedCount++;
      console.log(`formatted ${relPath}`);
    }
    console.log(`Format --write finished (${changedCount}/${targetFiles.length} files updated).`);
    return;
  }
  let issueCount = 0;
  const totals = {
    hygiene: 0,
    minifiedCss: 0,
    cssFormatting: 0,
    multiStmt: 0,
    longLines: 0,
    over160: 0,
    over200: 0,
  };
  for (const relPath of targetFiles) {
    const result = analyzeFileFormatting(relPath, readFileSync(repoPath(relPath), 'utf8'));
    totals.hygiene += result.metrics.hygieneViolations;
    totals.minifiedCss += result.metrics.minifiedCssLines;
    totals.cssFormatting += result.metrics.cssFormattingViolations;
    totals.multiStmt += result.metrics.packedMultiStmtLines;
    totals.longLines += result.longLineIssues.length;
    totals.over160 += result.metrics.linesOver160;
    totals.over200 += result.metrics.linesOver200;
    const allIssues = [
      ...result.hygieneIssues,
      ...result.minifiedCssIssues,
      ...result.cssFormattingIssues,
      ...result.multiStmtIssues,
      ...result.longLineIssues,
    ].sort((a, b) => a.line - b.line);
    for (const issue of allIssues) {
      console.error(`${relPath}:${issue.line}: [${issue.rule}] ${issue.message}`);
      issueCount++;
    }
  }
  if (issueCount > 0) {
    console.error(
      `Format check failed (${issueCount} issues across ${targetFiles.length} files: `
      + `hygiene=${totals.hygiene}, minifiedCss=${totals.minifiedCss}, cssFormatting=${totals.cssFormatting}, `
      + `multiStmt=${totals.multiStmt}, longLines>${MAX_CODE_LINE_LENGTH}=${totals.longLines}, `
      + `over160=${totals.over160}, over200=${totals.over200}).`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`Format check passed (${targetFiles.length} files, over160=${totals.over160}, over200=${totals.over200}).`);
}

function runCli() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    flags: ['write', 'check', 'changed', 'metadata'],
    allowPositionals: true,
    usage: 'node tools/scripts/checks/format-code.mjs [--write|--check] [--changed] [--metadata] [files...]',
  });
  const writeMode = flags.write && !flags.check;
  if (flags.metadata) {
    if (flags.changed || positionals.length > 0) {
      throw new Error('--metadata cannot be combined with --changed or explicit file arguments');
    }
    runMetadataMode(writeMode);
    return;
  }
  runCodeMode(writeMode, resolveTargetFiles(positionals, flags.changed));
}

if (isMainModule(import.meta.url)) runCli();
