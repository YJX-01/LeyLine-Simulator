import { readFileSync, readdirSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { analyzeFileFormatting } from './format-code.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const portable = path => relative(root, path).replaceAll('\\', '/');
const read = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const allowed = {
  '@leyline/schema': [],
  '@leyline/game-data': ['@leyline/schema'],
  '@leyline/engine': ['@leyline/schema'],
  '@leyline/web': ['@leyline/schema', '@leyline/game-data', '@leyline/engine'],
};
// Match pnpm-workspace.yaml's src/* discovery. New workspaces
// must declare a dependency policy here before their source can pass CI.
const workspaces = ['src'].flatMap(parent => readdirSync(resolve(root, parent), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(resolve(root, parent, entry.name, 'package.json')))
  .map(entry => ({ directory: `${parent}/${entry.name}`, ...read(`${parent}/${entry.name}/package.json`) })));
const owner = path => workspaces.find(workspace => path.startsWith(`${workspace.directory}/`));
const exportsOf = workspace => typeof workspace.exports === 'string' ? { '.': workspace.exports } : workspace.exports ?? {};
const errors = [];
const cliArgs = process.argv.slice(2);
const showReport = cliArgs.includes('--report');
const showMetrics = cliArgs.includes('--metrics');
const metricsOutArg = cliArgs.find(arg => arg.startsWith('--metrics-out='));
const metricsOutPath = metricsOutArg ? metricsOutArg.slice('--metrics-out='.length) : undefined;
const collectMetrics = showReport || showMetrics || Boolean(metricsOutPath);
const isProductionSource = path => /^src\/(?:schema|game-data|engine|web)\/src\/.*\.(?:ts|vue)$/.test(path);
const MAX_SOURCE_LINES = 1200;
const FROZEN_OPTIMIZER_BAG_EXEMPT = new Set([
  'src/web/src/domain/analysis/optimization.ts:RunArtifactOptimizationParams',
  'src/web/src/domain/analysis/types.ts:ArtifactOptimizationOptions',
]);
const FROZEN_OPTIMIZER_DEAD_EXPORT_PREFIX = 'src/engine/src/analysis/optimizer/';
const MAX_FAT_INTERFACES_OVER_15 = 7;
const MAX_OVER_300_LINE_FUNCTIONS = 3;
// Zero-regression anti-packing baseline by area (calibrated against untouched legacy code).
// Minified single-line CSS is strictly banned (0 everywhere). Legacy TS areas cannot regress.
const LEGACY_MULTI_STMT_CEILING = {
  'src/schema/src': 26,
  'src/engine/src': 293,
  'src/web/src/components': 175,
  'src/web/src/composables': 82,
  'src/web/src/domain': 37,
  'src/web/src/pages': 13,
  'src/web/src/platform': 2,
  'src/web/src/stores': 58,
  'src/web/src/styles': 1,
};
const LEGACY_LONG_LINE_CEILING = {
  'src/schema/src': 34,
  'src/engine/src': 59,
  'src/web/src/components': 48,
  'src/web/src/composables': 2,
  'src/web/src/domain': 23,
  'src/web/src/pages': 4,
};
const formattingAreaOf = path => path.startsWith('src/engine/src/analysis/optimizer/')
  ? 'src/engine/src/analysis/optimizer'
  : path.startsWith('src/web/src/')
    ? path.split('/').slice(0, 4).join('/')
    : path.split('/').slice(0, 3).join('/');
const countTypeLiteralFields = typeNode => {
  if (!typeNode) return 0;
  if (ts.isTypeLiteralNode(typeNode)) {
    return typeNode.members.filter(member => ts.isPropertySignature(member) || ts.isMethodSignature(member)).length;
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.reduce((sum, part) => sum + countTypeLiteralFields(part), 0);
  }
  return 0;
};
const isPureBarrelIndex = (path, content) => {
  if (!path.endsWith('/index.ts')) return false;
  const ast = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  return ast.statements.every(st => ts.isExportDeclaration(st));
};
const graph = new Map();
const allImportGraph = new Map();
const sourceStats = [];
const bagInterfaces = [];
const fatInterfaces = [];
const interfaceLocations = new Map();
const functionLengths = [];
const fileContents = new Map();
const declaredExports = [];
const helperFiles = [];
let interfaceCount = 0;
let exportedInterfaceCount = 0;
let typeAliasCount = 0;
let exportedTypeAliasCount = 0;
let jsonDeepCloneCount = 0;
const jsonDeepCloneByDir = {};
let localStorageDomainCount = 0;
const localStorageDomainByFile = {};
let hygieneViolations = 0;
let minifiedCssLines = 0;
let packedMultiStmtLines = 0;
let linesOver160 = 0;
let linesOver200 = 0;
let linesOver220 = 0;
const minifiedCssByArea = {};
const multiStmtByArea = {};
const longLineByArea = {};
const cssFiles = [];
function collectCssFiles(dir) {
  if (!existsSync(resolve(root, dir))) return;
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) collectCssFiles(p);
    else if (p.endsWith('.css')) cssFiles.push(p);
  }
}
collectCssFiles('src/web/src');
let cssTotalLines = 0;
const recordFormatting = (path, content) => {
  const result = analyzeFileFormatting(path, content);
  const area = formattingAreaOf(path);
  hygieneViolations += result.metrics.hygieneViolations;
  minifiedCssLines += result.metrics.minifiedCssLines;
  packedMultiStmtLines += result.metrics.packedMultiStmtLines;
  linesOver160 += result.metrics.linesOver160;
  linesOver200 += result.metrics.linesOver200;
  linesOver220 += result.metrics.linesOver220;
  if (result.metrics.minifiedCssLines > 0) {
    minifiedCssByArea[area] = (minifiedCssByArea[area] ?? 0) + result.metrics.minifiedCssLines;
    for (const issue of result.minifiedCssIssues) {
      fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}; run pnpm format to expand`);
    }
  }
  if (result.metrics.packedMultiStmtLines > 0) {
    multiStmtByArea[area] = (multiStmtByArea[area] ?? 0) + result.metrics.packedMultiStmtLines;
  }
  if (result.longLineIssues.length > 0) {
    longLineByArea[area] = (longLineByArea[area] ?? 0) + result.longLineIssues.length;
  }
  for (const issue of result.hygieneIssues) {
    fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}`);
  }
};
const fail = (path, message) => errors.push(`${path}: ${message}`);
function checkDocuments(directory = 'docs') {
  for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) checkDocuments(path);
    else if (!path.endsWith('.md')) fail(path, 'docs contains documentation only; move metadata, sources and raw evidence to their owning data/assets directory or authorized .references source');
  }
}
function checkDomainSourceExtensions(directory) {
  if (!existsSync(resolve(root, directory))) return;
  for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) checkDomainSourceExtensions(path);
    else if (/\.(mjs|cjs|d\.mts)$/.test(path)) fail(path, 'domain source packages must use .ts/.vue only (no .mjs/.cjs/.d.mts)');
  }
}
for (const directory of ['src/schema/src', 'src/game-data/src', 'src/engine/src', 'src/web/src']) checkDomainSourceExtensions(directory);
function checkToolsLibExtensions(directory) {
  if (!existsSync(resolve(root, directory))) return;
  for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== '__pycache__') checkToolsLibExtensions(path);
    } else if (/\.ts$/.test(path) && !path.endsWith('.d.ts')) {
      fail(path, 'tools/lib must stay .mjs/.py without mixed .ts files');
    }
  }
}
checkToolsLibExtensions('tools/lib');
const allowedMixedEntries = new Set([
  'index.ts',
  'App.vue',
  'main.ts',
  'WorkspaceShell.vue',
  'vite.config.ts',
  'playwright-runtime.json',
]);
function checkMixedDirectory(directory) {
  if (!existsSync(resolve(root, directory))) return;
  const entries = readdirSync(resolve(root, directory), { withFileTypes: true });
  const subdirs = entries.filter(entry => entry.isDirectory() && !['node_modules', 'dist', 'data', '__pycache__'].includes(entry.name));
  if (subdirs.length > 0) {
    for (const entry of entries) {
      if (entry.isFile() && /\.(ts|vue|mjs|cjs|js|py|json)$/.test(entry.name) && !entry.name.endsWith('.d.ts') && !allowedMixedEntries.has(entry.name)) {
        fail(`${directory}/${entry.name}`, 'do not mix flat business files with subdirectories; move into a matching subdirectory');
      }
    }
  }
  for (const subdir of subdirs) checkMixedDirectory(`${directory}/${subdir.name}`);
}
for (const directory of ['src/schema/src', 'src/game-data/src', 'src/engine/src', 'src/web/src', 'tools/lib', 'tests/engine', 'tests/workflows', 'tests/e2e', 'tests/content']) {
  checkMixedDirectory(directory);
}
checkDocuments();
for (const path of ['apps', 'packages', 'scripts', 'patches', 'fixtures', 'tests/fixtures', 'tools/desktop', 'src/web/public', '.patch-work', '.pnpm-store']) {
  if (existsSync(resolve(root, path))) fail(path, 'retired root directory; use src/, tools/, or .cache/ instead');
}
for (const workspace of workspaces) {
  if (workspace.version !== read('package.json').version) fail(workspace.directory, 'workspace version must match the application release');
  if (!Object.hasOwn(allowed, workspace.name)) fail(workspace.directory, `define an architecture dependency policy for ${workspace.name}`);
}

function walk(directory) {
  return readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? walk(path) : /\.(ts|vue|mjs|cjs)$/.test(path) && !path.endsWith('.d.ts') ? [path] : [];
  });
}

function localTarget(from, specifier) {
  const base = resolve(root, dirname(from), specifier);
  const path = [base, `${base}.ts`, `${base}.vue`, `${base}.mjs`, `${base}.json`, resolve(base, 'index.ts')]
    .find(candidate => existsSync(candidate) && statSync(candidate).isFile());
  return path && portable(path);
}

function checkImport(from, specifier, runtime) {
  const source = owner(from);
  if (source?.name === '@leyline/web' && specifier.startsWith('virtual:leyline-display/')) return;
  if (source?.name === '@leyline/game-data' && ['virtual:leyline-catalog/loaders', 'virtual:leyline-catalog/list'].includes(specifier)) return;
  const test = /\.(test|spec)\.ts$/.test(from);
  let target;
  if (specifier.startsWith('.')) {
    target = localTarget(from, specifier);
    if (!target) return fail(from, `unresolved local module ${specifier}`);
    if (target.startsWith('archive/')) fail(from, `active code cannot import archived implementation: ${specifier}`);
    const destination = owner(target);
    if (source && destination && source !== destination) fail(from, `use ${destination.name}'s public exports instead of a relative cross-workspace import`);
    const canonicalGameData = source?.name === '@leyline/game-data' && target.startsWith(`${source.directory}/data/`)
      && target.endsWith('.json');
    const releaseVersion = from === 'src/schema/src/common/version.ts' && target === 'package.json';
    if (!releaseVersion && source && source.name !== '@leyline/web' && !test && !target.startsWith(`${source.directory}/src/`) && !canonicalGameData) {
      fail(from, `shared production code cannot import repository adapters or fixtures: ${specifier}`);
    }
    if (!test && from.startsWith('src/web/src/domain/') && target.startsWith('src/web/src/') && !target.startsWith('src/web/src/domain/')) {
      fail(from, `domain modules cannot depend on UI, state, or lifecycle modules: ${specifier}`);
    }
    if (!test && (from.startsWith('src/web/src/domain/timeline/') || from.startsWith('src/web/src/domain/analysis/')) && target.startsWith('src/web/src/domain/calculator/') && target !== 'src/web/src/domain/calculator/index.ts') {
      fail(from, `cross-subdomain import must use domain/calculator barrel instead of private path: ${specifier}`);
    }
  } else {
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
    const destination = workspaces.find(workspace => workspace.name === name);
    if (destination) {
      const entry = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
      const exported = exportsOf(destination)[entry];
      if (typeof exported !== 'string') fail(from, `private workspace path ${specifier}; use a declared package export`);
      else target = portable(resolve(root, destination.directory, exported));
      if (source && source !== destination && !allowed[source.name]?.includes(name)) fail(from, `${source.name} cannot depend on ${name}`);
    }
    if (source && name !== source.name) {
      const declared = { ...source.dependencies, ...source.peerDependencies, ...(test || from.startsWith('src/web/desktop/') ? source.devDependencies : {}) };
      // Vitest is intentionally owned by the root workspace.
      if (!isBuiltin(specifier) && !(test && name === 'vitest') && !declared[name]) fail(from, `undeclared dependency ${name} in ${source.directory}/package.json`);
    }
    if (!test && source && source.name !== '@leyline/web' && (isBuiltin(specifier) || ['vue', 'pinia', 'echarts'].includes(name))) {
      fail(from, `shared packages cannot depend on platform or UI adapters: ${specifier}`);
    }
    if (!test && from.startsWith('src/web/src/domain/') && (['vue', 'pinia'].includes(name) || specifier.startsWith('vue/') || specifier.startsWith('pinia/'))) {
      fail(from, `domain modules cannot import ${specifier}`);
    }
  }
  if (target && !test && !/\.(test|spec)\.ts$/.test(target)) {
    if (runtime) graph.get(from)?.add(target);
    if (isProductionSource(from) && isProductionSource(target)) allImportGraph.get(from)?.add(target);
  }
}

const files = [...workspaces.flatMap(workspace => walk(`${workspace.directory}/src`)), ...walk('tools/scripts'), ...walk('tools/lib'), ...walk('src/web/desktop'), ...walk('src/web/server'), ...walk('tests')];
for (const path of files) {
  graph.set(path, new Set());
  if (isProductionSource(path)) allImportGraph.set(path, new Set());
}
const ALLOWED_E2E_LOCAL_STORAGE_KEYS = /(?:library-preferences|inventory-density)/;
const TEST_CODENAME_PATTERN = /(?:^|[-_.])(?:p[1-5]|r[1-3]|batch\d+|refactor)(?:[-_.]|$)/i;
const TEST_TIMEOUT_CALL_NAMES = new Set(['it', 'test', 'describe']);
const TEST_TIMEOUT_MODIFIERS = new Set(['only', 'skip', 'concurrent', 'fails', 'sequential']);
const TEST_TIMEOUT_MIN_MS = 10000;

function readStaticNumericLiteral(node) {
  if (!node) return null;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  return null;
}

function checkTestCallTimeout(path, callNode, ast) {
  const expr = callNode.expression;
  const line = ast.getLineAndCharacterOfPosition(callNode.getStart(ast)).line + 1;
  const isSetTimeoutCall = ts.isPropertyAccessExpression(expr)
    && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'test'
    && expr.name.text === 'setTimeout';
  if (isSetTimeoutCall) {
    const ms = readStaticNumericLiteral(callNode.arguments[0]);
    if (ms !== null && ms >= TEST_TIMEOUT_MIN_MS) {
      fail(`${path}:${line}`, `explicit test timeout >= ${TEST_TIMEOUT_MIN_MS}ms (${ms}ms) is banned in unit/workflow tests`);
    }
    return;
  }
  const isViSetConfig = ts.isPropertyAccessExpression(expr)
    && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'vi'
    && expr.name.text === 'setConfig';
  if (isViSetConfig && callNode.arguments[0] && ts.isObjectLiteralExpression(callNode.arguments[0])) {
    for (const prop of callNode.arguments[0].properties) {
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ['testTimeout', 'hookTimeout'].includes(prop.name.text)) {
        const ms = readStaticNumericLiteral(prop.initializer);
        if (ms !== null && ms >= TEST_TIMEOUT_MIN_MS) {
          fail(`${path}:${line}`, `explicit vi.setConfig ${prop.name.text} >= ${TEST_TIMEOUT_MIN_MS}ms (${ms}ms) is banned in unit/workflow tests`);
        }
      }
    }
    return;
  }
  const isTestFn = (ts.isIdentifier(expr) && TEST_TIMEOUT_CALL_NAMES.has(expr.text))
    || (ts.isPropertyAccessExpression(expr)
      && ts.isIdentifier(expr.expression)
      && TEST_TIMEOUT_CALL_NAMES.has(expr.expression.text)
      && TEST_TIMEOUT_MODIFIERS.has(expr.name.text));
  if (!isTestFn || callNode.arguments.length < 3) return;
  const timeoutArg = callNode.arguments[2];
  const numericTimeout = readStaticNumericLiteral(timeoutArg);
  if (numericTimeout !== null && numericTimeout >= TEST_TIMEOUT_MIN_MS) {
    fail(`${path}:${line}`, `explicit test timeout >= ${TEST_TIMEOUT_MIN_MS}ms (${numericTimeout}ms) is banned in unit/workflow tests`);
  } else if (ts.isObjectLiteralExpression(timeoutArg)) {
    for (const prop of timeoutArg.properties) {
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'timeout') {
        const ms = readStaticNumericLiteral(prop.initializer);
        if (ms !== null && ms >= TEST_TIMEOUT_MIN_MS) {
          fail(`${path}:${line}`, `explicit test timeout >= ${TEST_TIMEOUT_MIN_MS}ms (${ms}ms) is banned in unit/workflow tests`);
        }
      }
    }
  }
}

function isAllowedE2ELocalStorageAccess(identifierNode) {
  const parent = identifierNode.parent;
  if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== identifierNode) return false;
  const method = parent.name.text;
  const call = parent.parent;
  if (!call || !ts.isCallExpression(call) || call.expression !== parent) return false;
  if (method === 'clear') return true;
  if (!['getItem', 'setItem', 'removeItem'].includes(method)) return false;
  const keyArg = call.arguments[0];
  if (!keyArg) return false;
  if (ts.isStringLiteralLike(keyArg)) return ALLOWED_E2E_LOCAL_STORAGE_KEYS.test(keyArg.text);
  if (ts.isTemplateExpression(keyArg)) {
    const rawText = [keyArg.head.text, ...keyArg.templateSpans.map(span => span.literal.text)].join('');
    return ALLOWED_E2E_LOCAL_STORAGE_KEYS.test(rawText);
  }
  return false;
}

for (const path of files) {
  const content = readFileSync(resolve(root, path), 'utf8');
  const isTestScript = path.startsWith('tests/') && /\.(?:ts|mjs)$/.test(path);
  const isUnitOrWorkflowTest = path.startsWith('tests/engine/') || path.startsWith('tests/workflows/');
  const isE2ETest = path.startsWith('tests/e2e/');
  if (path.startsWith('tests/')) {
    const baseName = path.split('/').pop() ?? path;
    if (/-helpers\.(?:ts|mjs)$/.test(path)) {
      fail(path, '*-helpers.{ts,mjs} files are banned under tests/; place logic in a domain-named helper module');
    }
    if (TEST_CODENAME_PATTERN.test(baseName)) {
      fail(path, 'test filename must not contain phase/batch/refactor codenames (p1..p5, r1..r3, batchN, refactor)');
    }
  }
  if (isTestScript) {
    if (/(?<![.\w])\.references(?:[/\\'"`]|$)/.test(content)) {
      fail(path, 'tests must not depend on private .references/ files; generate legal data from @leyline/game-data');
    }
    if (/JSON\.parse\(JSON\.stringify/.test(content)) {
      fail(path, 'tests must not use JSON.parse(JSON.stringify); use structuredClone or clonePlain');
    }
    const testFormatting = analyzeFileFormatting(path, content);
    for (const issue of [...testFormatting.hygieneIssues, ...testFormatting.multiStmtIssues, ...testFormatting.longLineIssues]) {
      fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}`);
    }
  }
  if (isE2ETest && /\bpage\.screenshot\s*\(/.test(content)) {
    fail(path, 'tests/e2e must not contain debug page.screenshot() calls');
  }
  if (isProductionSource(path)) {
    fileContents.set(path, content);
    const cloneMatches = content.match(/JSON\.parse\(JSON\.stringify/g);
    if (cloneMatches) {
      jsonDeepCloneCount += cloneMatches.length;
      const bucket = path.split('/').slice(0, 4).join('/');
      jsonDeepCloneByDir[bucket] = (jsonDeepCloneByDir[bucket] ?? 0) + cloneMatches.length;
      fail(path, `production code must not use JSON.parse(JSON.stringify) (${cloneMatches.length} occurrences); use clonePlain or structuredClone`);
    }
    const isWebStorageRestricted = path.startsWith('src/web/src/') && path !== 'src/web/src/stores/library/library-preferences.ts';
    if (isWebStorageRestricted) {
      const lsMatches = content.match(/\blocalStorage\b/g);
      if (lsMatches) {
        localStorageDomainCount += lsMatches.length;
        localStorageDomainByFile[path] = lsMatches.length;
        fail(path, `localStorage access is restricted to stores/library/library-preferences.ts (${lsMatches.length} occurrences)`);
      }
    }
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > MAX_SOURCE_LINES) fail(path, `source file exceeds ${MAX_SOURCE_LINES}-line maintainability cap (${lineCount} lines)`);
    sourceStats.push({ path, lines: lineCount });
    recordFormatting(path, content);
    if (/-helpers\.ts$/.test(path)) {
      helperFiles.push(path);
      fail(path, '*-helpers.ts files are banned; place logic in a domain-named module');
    }
  }
  if(path.startsWith('src/') && /\.(test|spec)\./.test(path))fail(path,'all tests belong under tests/');
  if(path.startsWith('src/') && /\b(?:evaluateP3|P3Read|P3EffectInstance|simulateTeam|simulateCombat|workbench-p3|workbench-v1)\b/.test(content))fail(path,'retired API or phase name in active source');
  const runtimeBoundary = (path.startsWith('src/') && !/\.(test|spec)\./.test(path) && path !== 'src/schema/src/content/metadata-fields.ts')
    || path === 'tools/lib/assets/display-data.mjs'
    || path.startsWith('tools/scripts/build/');
  if (runtimeBoundary && /(?:(?<![.])\.references(?:[/\\'"`]|$)|tools[\\/]data[\\/]sources)/.test(content)) {
    fail(path, 'production and build code must not reference .references or tools/data/sources');
  }
  const source = path.endsWith('.vue')
    ? [...content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n')
    : content;
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if (/^src\/(?:schema|game-data|engine)\/src\/.*\.ts$/.test(path) && !path.endsWith('/index.ts')) {
    for (const st of ast.statements) {
      const isExp = Boolean(st.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
      if (!isExp) continue;
      if ((ts.isFunctionDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
        declaredExports.push({ path, name: st.name.text, kind: ts.SyntaxKind[st.kind] });
      } else if (ts.isVariableStatement(st)) {
        for (const decl of st.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) declaredExports.push({ path, name: decl.name.text, kind: 'Const' });
        }
      }
    }
  }
  function recordFunctionLength(node, name) {
    const startLine = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line;
    const endLine = ast.getLineAndCharacterOfPosition(node.getEnd()).line;
    const lines = endLine - startLine + 1;
    if (lines > 250) functionLengths.push({ path, name, lines });
  }
  function visit(node) {
    if (isProductionSource(path)) {
      if (ts.isInterfaceDeclaration(node)) {
        interfaceCount++;
        const isExp = Boolean(node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
        if (isExp) exportedInterfaceCount++;
        const name = node.name.text;
        const locs = interfaceLocations.get(name) ?? new Set();
        locs.add(path);
        interfaceLocations.set(name, locs);
        const fields = node.members.filter(member => ts.isPropertySignature(member) || ts.isMethodSignature(member)).length;
        if (/(?:Options|Context|Deps|Params)$/.test(name)) {
          bagInterfaces.push({ path, name, fields });
          if (fields > 8 && !FROZEN_OPTIMIZER_BAG_EXEMPT.has(`${path}:${name}`)) {
            fail(path, `parameter-bag interface ${name} exceeds 8 fields (${fields})`);
          }
        }
        if (fields > 15) {
          fatInterfaces.push({ path, name, fields });
        }
      } else if (ts.isTypeAliasDeclaration(node)) {
        typeAliasCount++;
        if (node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exportedTypeAliasCount++;
        const name = node.name.text;
        const fields = countTypeLiteralFields(node.type);
        if (fields > 0 && /(?:Options|Context|Deps|Params)$/.test(name)) {
          bagInterfaces.push({ path, name, fields });
          if (fields > 8 && !FROZEN_OPTIMIZER_BAG_EXEMPT.has(`${path}:${name}`)) {
            fail(path, `parameter-bag type ${name} exceeds 8 fields (${fields})`);
          }
        }
        if (fields > 15) {
          fatInterfaces.push({ path, name, fields });
        }
      } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        recordFunctionLength(node, node.name.text);
      } else if (ts.isMethodDeclaration(node) && node.body) {
        recordFunctionLength(node, node.name.getText(ast));
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
        recordFunctionLength(node.initializer, node.name.text);
      }
    }
    if (isE2ETest && ts.isIdentifier(node) && node.text === 'localStorage' && !isAllowedE2ELocalStorageAccess(node)) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      fail(`${path}:${line}`, 'domain localStorage access is banned in tests/e2e; only library-preferences, inventory-density, and localStorage.clear() are allowed');
    }
    if (isUnitOrWorkflowTest && ts.isCallExpression(node)) {
      checkTestCallTimeout(path, node, ast);
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      let runtime = !node.isTypeOnly && !node.importClause?.isTypeOnly;
      const bindings = node.importClause?.namedBindings ?? node.exportClause;
      if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
        if (bindings.elements.length && bindings.elements.every(element => element.isTypeOnly) && !node.importClause?.name) runtime = false;
      }
      checkImport(path, node.moduleSpecifier.text, runtime);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) checkImport(path, argument.text, true);
      // Tooling resolves Vite from its owning workspace without hoisting it to the root.
      else if (['tests/performance/timeline.mjs', 'tools/lib/catalog/load-content-schema.mjs', 'tools/scripts/bench/refactor-bench.mjs'].includes(path) && argument?.getText(ast) === "pathToFileURL(require.resolve('vite')).href") {
        checkImport(path, 'vite', true);
      } else fail(path, 'computed module imports require an explicit architecture-check rule');
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' && node.arguments?.length === 2) {
      const [argument, base] = node.arguments;
      if (ts.isStringLiteralLike(argument) && base.getText(ast) === 'import.meta.url' && /\.(ts|vue|mjs)$/.test(argument.text)) checkImport(path, argument.text, true);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

const reportedCycles = new Set();
function findCycles(targetGraph, label) {
  const visited = new Set(), active = new Set(), stack = [];
  function visitGraph(path) {
    if (active.has(path)) {
      const cycle = stack.slice(stack.indexOf(path));
      const key = [...cycle].sort().join('|');
      if (!reportedCycles.has(key)) {
        reportedCycles.add(key);
        fail(path, `${label}: ${[...cycle, path].join(' -> ')}`);
      }
      return;
    }
    if (visited.has(path)) return;
    visited.add(path); active.add(path); stack.push(path);
    for (const target of targetGraph.get(path) ?? []) visitGraph(target);
    stack.pop(); active.delete(path);
  }
  for (const path of targetGraph.keys()) visitGraph(path);
}
findCycles(graph, 'runtime import cycle');
findCycles(allImportGraph, 'all-import cycle (including type)');

for (const cssPath of cssFiles) {
  const cssContent = readFileSync(resolve(root, cssPath), 'utf8');
  cssTotalLines += cssContent.split(/\r?\n/).length;
  recordFormatting(cssPath, cssContent);
}
for (const [area, count] of Object.entries(multiStmtByArea)) {
  const ceiling = LEGACY_MULTI_STMT_CEILING[area] ?? 0;
  if (count > ceiling) {
    fail(area, `packed multi-statement TS lines increased to ${count} (ceiling ${ceiling}); run pnpm format -- --check for exact lines`);
  }
}
for (const [area, count] of Object.entries(longLineByArea)) {
  const ceiling = LEGACY_LONG_LINE_CEILING[area] ?? 0;
  if (count > ceiling) {
    fail(area, `packed >220-char code lines increased to ${count} (ceiling ${ceiling}); run pnpm format -- --check for exact lines`);
  }
}
if (fatInterfaces.length > MAX_FAT_INTERFACES_OVER_15) {
  fail('src/', `giant >15-field interfaces/types increased to ${fatInterfaces.length} (ceiling ${MAX_FAT_INTERFACES_OVER_15}): ${fatInterfaces.map(f => `${f.path}:${f.name}(${f.fields})`).join(', ')}`);
}
const over300Functions = functionLengths.filter(fn => fn.lines > 300);
if (over300Functions.length > MAX_OVER_300_LINE_FUNCTIONS) {
  fail('src/', `functions >300 lines increased to ${over300Functions.length} (ceiling ${MAX_OVER_300_LINE_FUNCTIONS}): ${over300Functions.map(fn => `${fn.path}:${fn.name}(${fn.lines}L)`).join(', ')}`);
}

// Default blocking architecture gates upgraded in R4 Track 5.
const pagesFilesAll = sourceStats.map(s => s.path).filter(p => p.startsWith('src/web/src/pages/'));
const shellContentAll = fileContents.get('src/web/src/pages/WorkspaceShell.vue') ?? '';
const shellVueTargetsAll = new Set(
  [...shellContentAll.matchAll(/import\(\s*['"](\.\/[^'"]+\.vue)['"]\s*\)/g)].map(m => portable(resolve(root, 'src/web/src/pages', m[1]))),
);
const allowedPageEntriesAll = new Set(['src/web/src/pages/WorkspaceShell.vue', 'src/web/src/pages/workspace/workspace-pages.ts', ...shellVueTargetsAll]);
for (const p of pagesFilesAll) {
  if (p.endsWith('.ts') && p !== 'src/web/src/pages/workspace/workspace-pages.ts') {
    fail(p, 'pages/ must not contain business logic .ts files; move to domain/ or composables/');
  }
  if (p.endsWith('.vue') && !allowedPageEntriesAll.has(p)) {
    fail(p, 'pages/ must contain only WorkspaceShell.vue and top-level route pages; move subviews/dialogs to components/');
  }
  if (shellVueTargetsAll.has(p)) {
    const pageContent = fileContents.get(p) ?? '';
    if (!/\bWorkspacePageLayout\b/.test(pageContent)) {
      fail(p, 'top-level route pages under pages/ must use WorkspacePageLayout for unified layout');
    }
  }
}
for (const [name, locs] of interfaceLocations.entries()) {
  if (locs.size > 1) {
    fail([...locs].sort()[0], `duplicate cross-file interface name ${name} declared in: ${[...locs].sort().join(', ')}`);
  }
}
const prodTokenCount = new Map();
const prodTokenFirstFile = new Map();
for (const [p, text] of fileContents.entries()) {
  if (isPureBarrelIndex(p, text)) continue;
  const seen = new Set(text.match(/\b[A-Za-z_$][A-Za-z0-9_$]*\b/g) ?? []);
  for (const tok of seen) {
    prodTokenCount.set(tok, (prodTokenCount.get(tok) ?? 0) + 1);
    if (!prodTokenFirstFile.has(tok)) prodTokenFirstFile.set(tok, p);
  }
}
const testTokenSet = new Set();
for (const p of files) {
  if (!p.startsWith('tests/')) continue;
  const text = readFileSync(resolve(root, p), 'utf8');
  for (const tok of text.match(/\b[A-Za-z_$][A-Za-z0-9_$]*\b/g) ?? []) testTokenSet.add(tok);
}
const blockingDeadExports = [];
let globalTestOnlyExportCount = 0;
for (const ex of declaredExports) {
  const cnt = prodTokenCount.get(ex.name) ?? 0;
  const usedOutsideDeclFile = cnt > 1 || (cnt === 1 && prodTokenFirstFile.get(ex.name) !== ex.path);
  if (!usedOutsideDeclFile) {
    if (testTokenSet.has(ex.name)) globalTestOnlyExportCount++;
    else {
      blockingDeadExports.push(ex);
      if (!ex.path.startsWith(FROZEN_OPTIMIZER_DEAD_EXPORT_PREFIX)) {
        fail(ex.path, `unused production export ${ex.name} (${ex.kind})`);
      }
    }
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else if (!showMetrics) {
  const allEdges = [...allImportGraph.values()].reduce((sum, targets) => sum + targets.size, 0);
  console.log(`Architecture checks passed (${files.length} files, ${workspaces.length} workspaces, ${allImportGraph.size} src modules / ${allEdges} all-import edges / 0 cycles).`);
}
function computeMetrics() {
  const byAreaLoc = { schema: 0, 'game-data': 0, engine: 0, 'web/domain': 0, 'web/ui': 0, 'web/other': 0 };
  const byAreaFiles = { schema: 0, 'game-data': 0, engine: 0, 'web/domain': 0, 'web/ui': 0, 'web/other': 0 };
  const areaOf = p => p.startsWith('src/schema/') ? 'schema'
    : p.startsWith('src/game-data/') ? 'game-data'
    : p.startsWith('src/engine/') ? 'engine'
    : p.startsWith('src/web/src/domain/') ? 'web/domain'
    : /^src\/web\/src\/(?:pages|components|composables|stores|styles)\//.test(p) ? 'web/ui'
    : 'web/other';
  for (const { path: p, lines } of sourceStats) {
    const a = areaOf(p);
    byAreaLoc[a] += lines;
    byAreaFiles[a] += 1;
  }
  byAreaLoc['web/ui'] += cssTotalLines;
  byAreaFiles['web/ui'] += cssFiles.length;
  const totalProductLoc = Object.values(byAreaLoc).reduce((s, n) => s + n, 0);
  const totalProductFiles = Object.values(byAreaFiles).reduce((s, n) => s + n, 0);

  const importersByFile = new Map();
  for (const [src, targets] of allImportGraph.entries()) {
    for (const target of targets) {
      const set = importersByFile.get(target) ?? new Set();
      set.add(src);
      importersByFile.set(target, set);
    }
  }
  const linesByFile = new Map(sourceStats.map(s => [s.path, s.lines]));
  const singleImporterFragments = [];
  for (const [p, targets] of allImportGraph.entries()) {
    if (p.endsWith('/index.ts') || p.endsWith('.vue') || p.endsWith('.worker.ts') || p.endsWith('/types.ts') || p.startsWith('src/web/src/platform/')) continue;
    const importers = [...(importersByFile.get(p) ?? [])];
    if (importers.length !== 1) continue;
    const sole = importers[0];
    if (sole.endsWith('/index.ts') && p.startsWith(`${dirname(sole)}/`)) continue;
    const lines = linesByFile.get(p) ?? 0;
    const importsOut = targets.size;
    if (lines < 150 || importsOut >= 7) {
      singleImporterFragments.push({ path: p, importer: sole, lines, importsOut });
    }
  }
  singleImporterFragments.sort((a, b) => a.lines - b.lines || a.path.localeCompare(b.path));

  const pagesFiles = pagesFilesAll;
  const pagesTsFiles = pagesFiles.filter(p => p.endsWith('.ts') && p !== 'src/web/src/pages/workspace/workspace-pages.ts');
  const nonTopLevelVue = pagesFiles.filter(p => p.endsWith('.vue') && !allowedPageEntriesAll.has(p));
  const deadExports = blockingDeadExports;
  const testOnlyExportCount = globalTestOnlyExportCount;

  const allEdges = [...allImportGraph.values()].reduce((sum, targets) => sum + targets.size, 0);
  const sortedFunctions = [...functionLengths].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  const duplicateInterfaceNames = [...interfaceLocations.entries()]
    .filter(([, locs]) => locs.size > 1)
    .map(([name, locs]) => ({ name, files: [...locs].sort() }))
    .sort((a, b) => b.files.length - a.files.length || a.name.localeCompare(b.name));

  return {
    graph: { srcModules: allImportGraph.size, allImportEdges: allEdges, cycles: errors.filter(e => e.includes('cycle')).length },
    productLoc: { total: totalProductLoc, byArea: byAreaLoc },
    fileCounts: {
      total: totalProductFiles,
      byArea: byAreaFiles,
      over800Lines: sourceStats.filter(s => s.lines > 800).sort((a, b) => b.lines - a.lines),
    },
    typeInventory: {
      interfaceCount,
      exportedInterfaceCount,
      typeAliasCount,
      exportedTypeAliasCount,
      combinedTypeCount: interfaceCount + typeAliasCount,
      bagInterfacesOver8: bagInterfaces.filter(b => b.fields > 8).sort((a, b) => b.fields - a.fields),
      fatInterfacesOver15: fatInterfaces.sort((a, b) => b.fields - a.fields),
      duplicateInterfaceNames,
    },
    functionHealth: {
      over250LinesCount: sortedFunctions.length,
      over300LinesCount: sortedFunctions.filter(f => f.lines > 300).length,
      over400LinesCount: sortedFunctions.filter(f => f.lines > 400).length,
      topFunctions: sortedFunctions.slice(0, 15),
    },
    hotspots: {
      jsonDeepCloneCount,
      jsonDeepCloneByDir,
      localStorageDomainCount,
      localStorageDomainByFile,
      helperFilesCount: helperFiles.length,
    },
    pagesPurity: {
      totalFiles: pagesFiles.length,
      vueFiles: pagesFiles.filter(p => p.endsWith('.vue')).length,
      tsFiles: pagesTsFiles.length,
      nonTopLevelVueCount: nonTopLevelVue.length,
      nonTopLevelVue: nonTopLevelVue.sort(),
      strayTsFiles: pagesTsFiles.sort(),
    },
    singleImporterFragments: {
      count: singleImporterFragments.length,
      items: singleImporterFragments,
    },
    unusedProductionExports: {
      totalChecked: declaredExports.length,
      deadCount: deadExports.length,
      testOnlyCount: testOnlyExportCount,
      deadSample: deadExports.slice(0, 40),
    },
    formatting: {
      hygieneViolations,
      minifiedCssLines,
      packedMultiStmtLines,
      linesOver160,
      linesOver200,
      linesOver220,
    },
  };
}
if (showMetrics || metricsOutPath) {
  const metrics = computeMetrics();
  const serialized = `${JSON.stringify(metrics, null, 2)}\n`;
  if (metricsOutPath) {
    const abs = resolve(root, metricsOutPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, serialized);
  }
  if (showMetrics) console.log(serialized.trimEnd());
}
if (showReport) {
  const metrics = computeMetrics();
  const topFiles = [...sourceStats].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, 5);
  const topBags = [...bagInterfaces].sort((a, b) => b.fields - a.fields || a.name.localeCompare(b.name)).slice(0, 5);
  console.log('\nArchitecture Health Report (--report, non-blocking):');
  console.log('Top 5 largest source files:');
  for (const entry of topFiles) console.log(`  - ${entry.path}: ${entry.lines} lines`);
  console.log('Top 5 largest Options/Context/Deps/Params interfaces:');
  for (const entry of topBags) {
    const marker = entry.fields > 8 ? ' [WARN > 8]' : '';
    console.log(`  - ${entry.name} (${entry.path}): ${entry.fields} fields${marker}`);
  }
  console.log(`*-helpers.ts count under src/: ${helperFiles.length}`);
  console.log(`Single-importer fragment candidates (non-blocking): ${metrics.singleImporterFragments.count}`);
  for (const item of metrics.singleImporterFragments.items.slice(0, 12)) {
    console.log(`  - ${item.path} (${item.lines}L, ${item.importsOut} out) <- ${item.importer}`);
  }
}
