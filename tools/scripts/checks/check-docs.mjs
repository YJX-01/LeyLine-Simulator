import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readJson, REPO_ROOT, repoPath, walkFiles } from '../../lib/shared/repo.mjs';

const ROOT_DOCS = [
  'README.md',
  'AGENTS.md',
  'assets/README.md',
  'tests/README.md',
  'tests/performance/README.md',
];
const PACKAGES = ['schema', 'game-data', 'engine', 'web'];

function slug(value) {
  return value
    .toLowerCase()
    .replace(/[`*_]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function extractHeadings(content) {
  return [...content.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => slug(match[1]));
}

function collectMaintainedFiles() {
  const documents = walkFiles(repoPath('docs'), { relativeTo: REPO_ROOT });
  const toolDocs = walkFiles(repoPath('tools'), {
    relativeTo: REPO_ROOT,
    filter: file => file.endsWith('.md') && !file.startsWith('tools/data/sources/'),
  });
  const packageDocs = PACKAGES.flatMap(name => {
    const entries = readdirSync(repoPath('src', name), { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => `src/${name}/${entry.name}`);
  });
  const files = [...new Set([...ROOT_DOCS, ...documents, ...toolDocs, ...packageDocs])];
  return { documents, files };
}

function checkDocsEncoding(file, content, errors) {
  const hasInvalidEncoding = content.startsWith('\uFEFF')
    || content.includes('\r')
    || !content.endsWith('\n')
    || content.endsWith('\n\n');
  if (hasInvalidEncoding) {
    errors.push(`${file}: use UTF-8 without BOM, LF and one final newline`);
  }
}

function checkMarkdownLinks(file, content, errors) {
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = match[1];
    if (/^[a-z]+:/i.test(rawTarget)) {
      continue;
    }
    const [linkPath, anchor] = rawTarget.split('#');
    const target = linkPath
      ? resolve(REPO_ROOT, dirname(file), decodeURI(linkPath))
      : repoPath(file);
    if (!existsSync(target)) {
      errors.push(`${file}: missing link ${rawTarget}`);
      continue;
    }
    if (anchor && statSync(target).isFile() && target.endsWith('.md')) {
      const targetContent = readFileSync(target, 'utf8');
      if (!extractHeadings(targetContent).includes(decodeURI(anchor))) {
        errors.push(`${file}: missing heading ${rawTarget}`);
      }
    }
  }
}

function checkReferences(errors) {
  const references = readJson(repoPath('tools/data/references.json'));
  for (const reference of references.repositories) {
    if (reference.research && !existsSync(repoPath(reference.research))) {
      errors.push(`${reference.id}: missing research ${reference.research}`);
    }
  }
}

function checkPackageScripts(errors) {
  const scripts = readJson(repoPath('package.json')).scripts;
  for (const [name, command] of Object.entries(scripts)) {
    for (const match of command.matchAll(/\b(?:node|python)\s+(?:--[\w-]+\s+)*([^\s&]+)/g)) {
      const scriptPath = match[1];
      const absTarget = repoPath(scriptPath);
      if (!scriptPath.includes('*') && (!existsSync(absTarget) || !statSync(absTarget).isFile())) {
        errors.push(`${name}: missing command ${scriptPath}`);
      }
      if (scriptPath.startsWith('archive/')) {
        errors.push(`${name}: default command reads archive`);
      }
    }
  }
  return scripts;
}

function runCheckDocs() {
  const errors = [];
  const { documents, files } = collectMaintainedFiles();

  for (const file of files) {
    if (!file.endsWith('.md')) {
      errors.push(`${file}: docs accepts Markdown only`);
      continue;
    }
    const content = readFileSync(repoPath(file), 'utf8');
    if (file.startsWith('docs/')) {
      checkDocsEncoding(file, content, errors);
    }
    checkMarkdownLinks(file, content, errors);
  }

  checkReferences(errors);
  const scripts = checkPackageScripts(errors);

  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(
    `Validated ${documents.length} topic documents, ${files.length} maintained Markdown files and `
    + `${Object.keys(scripts).length} commands.`,
  );
}

runCheckDocs();
