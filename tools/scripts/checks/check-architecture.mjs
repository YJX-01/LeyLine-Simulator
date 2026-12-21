import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
const showReport = process.argv.slice(2).includes('--report');
const isProductionSource = path => /^src\/(?:schema|game-data|engine|web)\/src\/.*\.(?:ts|vue)$/.test(path);
const graph = new Map();
const allImportGraph = new Map();
const sourceStats = [];
const bagInterfaces = [];
const helperFiles = [];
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
const allowedMixedEntries = new Set(['index.ts', 'App.vue', 'main.ts', 'WorkspaceShell.vue', 'vite.config.ts']);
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
for (const directory of ['src/schema/src', 'src/game-data/src', 'src/engine/src', 'src/web/src', 'tools/lib', 'tests/unit', 'tests/integration']) {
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
    if (!test && (from.startsWith('src/web/src/domain/timeline/') || from.startsWith('src/web/src/domain/analysis/')) && target.startsWith('src/web/src/domain/calculator/') && !['src/web/src/domain/calculator/index.ts', 'src/web/src/domain/calculator/worker/index.ts'].includes(target)) {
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
for (const path of files) {
  const content = readFileSync(resolve(root, path), 'utf8');
  if (isProductionSource(path)) {
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > 1200) fail(path, `source file exceeds 1200-line maintainability cap (${lineCount} lines)`);
    if (showReport) {
      sourceStats.push({ path, lines: lineCount });
      if (/-helpers\.ts$/.test(path)) helperFiles.push(path);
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
  function visit(node) {
    if (showReport && isProductionSource(path) && ts.isInterfaceDeclaration(node) && /(?:Options|Context|Deps)$/.test(node.name.text)) {
      const fields = node.members.filter(member => ts.isPropertySignature(member) || ts.isMethodSignature(member)).length;
      bagInterfaces.push({ path, name: node.name.text, fields });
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
      else if (['tests/performance/timeline.mjs', 'tools/lib/catalog/load-content-schema.mjs'].includes(path) && argument?.getText(ast) === "pathToFileURL(require.resolve('vite')).href") {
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
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  const allEdges = [...allImportGraph.values()].reduce((sum, targets) => sum + targets.size, 0);
  console.log(`Architecture checks passed (${files.length} files, ${workspaces.length} workspaces, ${allImportGraph.size} src modules / ${allEdges} all-import edges / 0 cycles).`);
}
if (showReport) {
  const topFiles = [...sourceStats].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, 5);
  const topBags = [...bagInterfaces].sort((a, b) => b.fields - a.fields || a.name.localeCompare(b.name)).slice(0, 5);
  console.log('\nArchitecture Health Report (--report, non-blocking):');
  console.log('Top 5 largest source files:');
  for (const entry of topFiles) console.log(`  - ${entry.path}: ${entry.lines} lines`);
  console.log('Top 5 largest Options/Context/Deps interfaces:');
  for (const entry of topBags) {
    const marker = entry.fields > 8 ? ' [WARN > 8]' : '';
    console.log(`  - ${entry.name} (${entry.path}): ${entry.fields} fields${marker}`);
  }
  console.log(`*-helpers.ts count under src/: ${helperFiles.length}`);
}
