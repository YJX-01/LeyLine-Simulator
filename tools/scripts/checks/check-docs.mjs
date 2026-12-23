import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readJson, REPO_ROOT, repoPath, walkFiles } from '../../lib/shared/repo.mjs';

const README_ONLY_DIRS = ['src/schema', 'src/web', 'tools', 'tools/data'];
const ROOT_DOCS = [
  'README.md',
  'AGENTS.md',
  'assets/README.md',
  'tests/README.md',
  'tests/performance/README.md',
];
const PACKAGES = ['schema', 'game-data', 'engine', 'web'];
const DATA_ENTITY_DIRS = ['characters', 'weapons', 'artifact-sets'];
const DISALLOWED_WORDING = [
  '不代表',
  '不等于',
  '不意味着',
  '不能据此',
  '不声称',
  '不宣称',
  '不得',
  '禁止',
  '不允许',
  '不自动',
  '不擅自',
  '本轮',
  '免责',
];
const DATED_RECORD_PATTERN = /(?:\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b|20\d{2}年\d{1,2}月|\b20\d{6}\b)/;
const IDENTITY_FINGERPRINT_PATTERN = /\b(?:[a-f\d]{40}|[a-f\d]{64}|\d{9,16})\b/i;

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

function checkDirectoryReadmes(errors) {
  for (const directory of README_ONLY_DIRS) {
    const entries = readdirSync(repoPath(directory), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'README.md') {
        errors.push(`${directory}/${entry.name}: consolidate maintained notes into the directory README`);
      }
    }
  }
}

function collectMaintainedFiles() {
  const documents = walkFiles(repoPath('docs'), { relativeTo: REPO_ROOT });
  const skillDocs = existsSync(repoPath('.agents/skills'))
    ? walkFiles(repoPath('.agents/skills'), {
        relativeTo: REPO_ROOT,
        filter: file => file.endsWith('.md'),
      })
    : [];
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
  const files = [...new Set([...ROOT_DOCS, ...documents, ...skillDocs, ...toolDocs, ...packageDocs])];
  return { documents, files };
}

function collectConcreteNames() {
  const names = new Set();
  for (const directory of DATA_ENTITY_DIRS) {
    const dirRel = `src/game-data/data/${directory}`;
    const entries = readdirSync(repoPath(dirRel)).filter(file => file.endsWith('.json'));
    for (const file of entries) {
      const entity = readJson(repoPath(dirRel, file));
      const name = entity.identity?.name ?? entity.name;
      if (typeof name === 'string' && name.length > 1) {
        names.add(name);
      }
    }
  }
  return names;
}

function checkTopicDocumentRules(file, content, concreteNames, errors) {
  if (file.slice(5).includes('/')) {
    errors.push(`${file}: keep topic documents directly in docs`);
  }
  const hasInvalidEncoding = content.startsWith('\uFEFF')
    || content.includes('\r')
    || !content.endsWith('\n')
    || content.endsWith('\n\n');
  if (hasInvalidEncoding) {
    errors.push(`${file}: use UTF-8 without BOM, LF and one final newline`);
  }
  if (DATED_RECORD_PATTERN.test(content)) {
    errors.push(`${file}: move dated records to source or audit notes`);
  }
  if (IDENTITY_FINGERPRINT_PATTERN.test(content)) {
    errors.push(`${file}: move concrete identities and fingerprints to their owning records`);
  }
  for (const phrase of DISALLOWED_WORDING) {
    if (content.includes(phrase)) {
      errors.push(`${file}: state the rule directly instead of "${phrase}"`);
    }
  }
  for (const name of concreteNames) {
    if (content.includes(name)) {
      errors.push(`${file}: move entity-specific material "${name}" to content notes`);
    }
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
  checkDirectoryReadmes(errors);
  const { documents, files } = collectMaintainedFiles();
  const concreteNames = collectConcreteNames();

  for (const file of files) {
    if (!file.endsWith('.md')) {
      errors.push(`${file}: docs accepts Markdown only`);
      continue;
    }
    const content = readFileSync(repoPath(file), 'utf8');
    if (file.startsWith('docs/')) {
      checkTopicDocumentRules(file, content, concreteNames, errors);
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
