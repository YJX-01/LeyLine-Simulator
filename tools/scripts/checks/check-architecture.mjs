import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import {
  checkEngineAnalysisDependency,
  collectDeclaredExportsFromAst,
  findUnusedProductionExports,
} from '../../lib/checks/architecture-rules.mjs';
import { analyzeFileFormatting } from '../../lib/checks/formatting.mjs';
import {
  checkEngineTestImport,
  checkPlaywrightConfigGates,
  checkTestAstNode,
  checkTestFileGates,
} from '../../lib/checks/test-gates.mjs';
import {
  checkWebAstNode,
  checkWebCalculatorEngineReexport,
  checkWebCssFile,
  checkWebLayerDirection,
  checkWebVueGates,
  createWebStyleState,
  finalizeWebStyleGates,
  isPureTsModule,
  PURE_TS_ALLOW_VUE_PATH,
} from '../../lib/checks/web-gates.mjs';
import { portablePath, readJson, REPO_ROOT, repoPath, walkFiles } from '../../lib/shared/repo.mjs';

const ALLOWED_WORKSPACE_DEPS = {
  '@leyline/schema': [],
  '@leyline/game-data': ['@leyline/schema'],
  '@leyline/engine': ['@leyline/schema'],
  '@leyline/web': ['@leyline/schema', '@leyline/game-data', '@leyline/engine'],
};
const COMPUTED_IMPORT_ALLOWLIST = new Set(['tools/lib/shared/module-loader.mjs']);
const RETIRED_ROOT_DIRS = ['apps', 'packages', 'scripts', 'patches', 'fixtures', 'tests/fixtures', 'tools/desktop', 'src/web/public', '.patch-work', '.pnpm-store'];
const RETIRED_TOOLS_DIRS = ['tools/scripts/assets', 'tools/scripts/bench', 'tools/scripts/data', 'tools/scripts/licenses', 'tools/scripts/release', 'tools/lib/python', 'tools/lib/audit/benchmark'];
const ALLOWED_MIXED_ENTRIES = new Set([
  'index.ts', 'vite.config.ts', 'playwright-runtime.json',
]);
const ALLOWED_WEB_SRC_DIRS = new Set(['app', 'features', 'entities', 'shared', 'workers']);
const ALLOWED_WEB_SHARED_DIRS = new Set(['styles', 'ui', 'overlays', 'workbench', 'game', 'charts', 'platform', 'lib']);
const ALLOWED_APP_FILES = new Set([
  'src/web/src/app/main.ts',
  'src/web/src/app/App.vue',
  'src/web/src/app/WorkspaceShell.vue',
  'src/web/src/app/WorkspaceSidebar.vue',
  'src/web/src/app/routes.ts',
]);
const LEGACY_MULTI_STMT_CEILING = {
  'src/schema/src': 0, 'src/engine/src': 148,
};
const LEGACY_LONG_LINE_CEILING = {
  'src/schema/src': 0, 'src/engine/src': 15,
};
const RETIRED_API_PATTERN = /\b(?:evaluateP3|P3Read|P3EffectInstance|simulateTeam|simulateCombat|workbench-p3|workbench-v1)\b/;
const INTERNAL_SOURCE_REF_PATTERN = /(?:(?<![.])\.references(?:[/\\'"`]|$)|tools[\\/]data[\\/]sources)/;
const LOCAL_STORAGE_OWNER_PATH = 'src/web/src/shared/platform/local-storage.ts';
const UI_STATE_LAYER_PATTERN = new RegExp(
  '^src/web/src/(?:app/'
  + '|shared/(?:ui|overlays|workbench|game|charts)/'
  + '|entities/combat/ui/'
  + '|entities/account/(?:artifacts|characters|library|storage|stores)/'
  + '|entities/project/(?:stores|teams|ui)/'
  + '|entities/project/analysis/use-'
  + '|features/[^/]+/(?:canvas|editor|inspector|toolbar|candidate-team|composables|settings)/'
  + '|features/[^/]+/use-[^/]+\\.ts$'
  + '|features/analysis/(?:panel-order|damage-analysis-types)\\.ts$'
  + '|features/analysis/charts/.*-options\\.ts$)',
);
const CROSS_COMBAT_CONSUMER_PATTERN = /^src\/web\/src\/(?!entities\/combat\/)/;
const COMBAT_PURE_SUBPATH_PATTERN = /^src\/web\/src\/entities\/combat\/(?:buffs|factors|hits|panel|presentation|project)\//;
const COMBAT_ALLOWED_PROJECT_DIRECT_TARGETS = new Set([
  'src/web/src/entities/combat/project/mutations.ts',
  'src/web/src/entities/combat/project/hydration.ts',
]);
const CROSS_TIMELINE_ENTITY_CONSUMER_PATTERN = /^src\/web\/src\/(?!entities\/project\/timeline\/)/;
const TIMELINE_ENTITY_SUBPATH_PATTERN = /^src\/web\/src\/entities\/project\/timeline\/(?!index\.ts$)/;
const TIMELINE_TASK_PATH = 'src/web/src/entities/project/timeline/timeline-task.ts';
const TIMELINE_TASK_ALLOWED_CONSUMERS = new Set([
  'src/web/src/workers/timeline.worker.ts',
  'src/web/src/entities/project/stores/timeline-project.ts',
]);
const isUiOrStateModule = path => UI_STATE_LAYER_PATTERN.test(path);

const cliArgs = process.argv.slice(2);
const showReport = cliArgs.includes('--report');
const showMetrics = cliArgs.includes('--metrics');
const metricsOutArg = cliArgs.find(arg => arg.startsWith('--metrics-out='));
const metricsOutPath = metricsOutArg ? metricsOutArg.slice('--metrics-out='.length) : undefined;
const rootPkg = readJson(repoPath('package.json'));
const workspaces = readdirSync(repoPath('src'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(repoPath('src', entry.name, 'package.json')))
  .map(entry => ({ directory: `src/${entry.name}`, ...readJson(repoPath('src', entry.name, 'package.json')) }));

const errors = [];
const graph = new Map();
const allImportGraph = new Map();
const externalImports = new Map();
const toolsDirGraph = new Map();
const tsImportedTargets = new Set();
const sourceStats = [];
const bagInterfaces = [];
const fatInterfaces = [];
const interfaceLocations = new Map();
const functionLengths = [];
const fileContents = new Map();
const declaredExports = [];
const helperFiles = [];
const formatting = { hygieneViolations: 0, minifiedCssLines: 0, packedMultiStmtLines: 0, linesOver160: 0, linesOver200: 0, linesOver220: 0, multiStmtByArea: {}, longLineByArea: {} };
const typeStats = { interfaceCount: 0, exportedInterfaceCount: 0, typeAliasCount: 0, exportedTypeAliasCount: 0 };
const hotspots = { jsonDeepCloneCount: 0, jsonDeepCloneByDir: {}, localStorageDomainCount: 0, localStorageDomainByFile: {} };
const toolsState = { packedMultiStmtLines: 0, linesOver220: 0, maxFileLines: 0, maxFunctionLines: 0, scriptsToScriptsImports: 0, externalScriptsImports: 0, dirCycles: 0, orphanDmts: 0 };
const webStyleState = createWebStyleState();

const fail = (path, message) => errors.push(`${path}: ${message}`);
const isProductionSource = path => /^src\/(?:schema|game-data|engine|web)\/src\/.*\.(?:ts|vue)$/.test(path);
const isToolsMjs = path => /^tools\/(?:scripts|lib)\/.*\.mjs$/.test(path);
const ownerOf = path => workspaces.find(workspace => path.startsWith(`${workspace.directory}/`));
const exportsOf = workspace => (typeof workspace.exports === 'string' ? { '.': workspace.exports } : workspace.exports ?? {});
const isExternalScriptConsumer = (path, configFiles) => path.startsWith('src/') || path.startsWith('tests/') || configFiles.has(path);

function toolsLibGroup(relPath) {
  const auditMatch = /^tools\/lib\/audit\/([^/]+)\//.exec(relPath);
  if (auditMatch) return `tools/lib/audit/${auditMatch[1]}`;
  const domainMatch = /^tools\/lib\/([^/]+)\//.exec(relPath);
  return domainMatch ? `tools/lib/${domainMatch[1]}` : null;
}

function formattingAreaOf(path) {
  if (path.startsWith('src/engine/src/analysis/optimizer/')) return 'src/engine/src/analysis/optimizer';
  return path.startsWith('src/web/src/') ? path.split('/').slice(0, 4).join('/') : path.split('/').slice(0, 3).join('/');
}

function walkCodeFiles(directory) {
  return walkFiles(repoPath(directory), {
    relativeTo: REPO_ROOT,
    filter: rel => /\.(ts|vue|mjs|cjs)$/.test(rel) && !rel.endsWith('.d.ts'),
  });
}

function collectRootTsFiles() {
  return readdirSync(REPO_ROOT, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'))
    .map(entry => entry.name)
    .sort();
}

function collectToolsInventory() {
  const candidates = [
    ...walkFiles(repoPath('tools/scripts'), { relativeTo: REPO_ROOT }),
    ...walkFiles(repoPath('tools/lib'), { relativeTo: REPO_ROOT }),
  ];
  const mjsFiles = candidates.filter(path => path.endsWith('.mjs'));
  const pyFiles = candidates.filter(path => path.endsWith('.py'));
  const dMtsFiles = walkFiles(repoPath('tools'), { relativeTo: REPO_ROOT, filter: path => path.endsWith('.d.mts') });
  const scriptDirs = readdirSync(repoPath('tools/scripts'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== '__pycache__')
    .map(entry => entry.name)
    .sort();
  const uniqueCodeFiles = [...new Set([...mjsFiles, ...dMtsFiles, ...pyFiles])].sort();
  let totalLoc = 0;
  let totalBytes = 0;
  for (const path of uniqueCodeFiles) {
    const raw = readFileSync(repoPath(path));
    totalBytes += raw.byteLength;
    totalLoc += raw.toString('utf8').split(/\r?\n/).length;
  }
  const scriptCount = uniqueCodeFiles.filter(path => path.startsWith('tools/scripts/') && !path.endsWith('.d.mts')).length;
  return { uniqueCodeFiles, mjsFiles, dMtsFiles, pyFiles, scriptCount, scriptDirs, totalLoc, totalBytes };
}

function checkDirectoryFiles(directory, checkFile, skipDir = () => false) {
  if (!existsSync(repoPath(directory))) return;
  for (const entry of readdirSync(repoPath(directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!skipDir(entry.name)) checkDirectoryFiles(path, checkFile, skipDir);
    } else checkFile(path);
  }
}

function checkMixedDirectory(directory) {
  if (!existsSync(repoPath(directory))) return;
  const entries = readdirSync(repoPath(directory), { withFileTypes: true });
  const skip = new Set(['node_modules', 'dist', 'data', '__pycache__']);
  const subdirs = entries.filter(entry => entry.isDirectory() && !skip.has(entry.name));
  const isFeatureRoot = /^src\/web\/src\/features\/[^/]+$/.test(directory);
  if (subdirs.length > 0 && !isFeatureRoot) {
    for (const entry of entries) {
      const isFlatCode = entry.isFile()
        && /\.(ts|vue|mjs|cjs|js|py|json)$/.test(entry.name)
        && !entry.name.endsWith('.d.ts')
        && !ALLOWED_MIXED_ENTRIES.has(entry.name);
      if (isFlatCode) fail(`${directory}/${entry.name}`, 'do not mix flat business files with subdirectories');
    }
  }
  for (const subdir of subdirs) checkMixedDirectory(`${directory}/${subdir.name}`);
}

function runDirectoryChecks() {
  const domainDirs = ['src/schema/src', 'src/game-data/src', 'src/engine/src', 'src/web/src'];
  for (const directory of domainDirs) {
    checkDirectoryFiles(directory, path => {
      if (/\.(mjs|cjs|d\.mts)$/.test(path)) fail(path, 'domain source packages must use .ts/.vue only');
    });
  }
  for (const entry of readdirSync(repoPath('src/web/src'), { withFileTypes: true })) {
    const path = `src/web/src/${entry.name}`;
    if (entry.isDirectory()) {
      if (!ALLOWED_WEB_SRC_DIRS.has(entry.name)) {
        fail(path, `unexpected top-level directory under src/web/src/; allowed: ${[...ALLOWED_WEB_SRC_DIRS].join(', ')}`);
      }
    } else if (!entry.name.endsWith('.d.ts')) {
      fail(path, 'only .d.ts declarations may sit directly at src/web/src/ root');
    }
  }
  if (existsSync(repoPath('src/web/src/shared'))) {
    for (const entry of readdirSync(repoPath('src/web/src/shared'), { withFileTypes: true })) {
      const path = `src/web/src/shared/${entry.name}`;
      if (entry.isDirectory()) {
        if (!ALLOWED_WEB_SHARED_DIRS.has(entry.name)) {
          fail(path, `unexpected directory under src/web/src/shared/; allowed: ${[...ALLOWED_WEB_SHARED_DIRS].join(', ')}`);
        }
      } else if (!entry.name.endsWith('.d.ts')) {
        fail(path, 'only .d.ts declarations may sit directly at src/web/src/shared/ root');
      }
    }
  }
  checkDirectoryFiles('tools/lib', path => {
    if (/\.ts$/.test(path) && !path.endsWith('.d.ts')) fail(path, 'tools/lib must stay .mjs/.py without mixed .ts files');
  }, name => name === '__pycache__');
  const mixedRoots = [
    ...domainDirs, 'tools/lib', 'tools/scripts',
    'tests/engine', 'tests/workflows', 'tests/e2e', 'tests/content',
  ];
  for (const directory of mixedRoots) checkMixedDirectory(directory);
  checkDirectoryFiles('docs', path => {
    if (!path.endsWith('.md')) fail(path, 'docs contains documentation only; move non-markdown files to their owning dir');
  });
  for (const path of RETIRED_ROOT_DIRS) {
    if (existsSync(repoPath(path))) fail(path, 'retired root directory; use src/, tools/, or .cache/ instead');
  }
  for (const path of RETIRED_TOOLS_DIRS) {
    if (existsSync(repoPath(path))) fail(path, 'retired tools directory must not reappear');
  }
  for (const workspace of workspaces) {
    if (workspace.version !== rootPkg.version) fail(workspace.directory, 'workspace version must match the application release');
    if (!Object.hasOwn(ALLOWED_WORKSPACE_DEPS, workspace.name)) {
      fail(workspace.directory, `define an architecture dependency policy for ${workspace.name}`);
    }
  }
}

function localTarget(from, specifier) {
  const base = resolve(REPO_ROOT, dirname(from), specifier);
  const candidates = [base, `${base}.ts`, `${base}.vue`, `${base}.mjs`, `${base}.json`, resolve(base, 'index.ts')];
  const hit = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile());
  return hit ? portablePath(hit) : undefined;
}

function checkRelativeImport(from, specifier, target, source, test, configFiles) {
  if (!target) return fail(from, `unresolved local module ${specifier}`);
  if (target.startsWith('archive/')) fail(from, `active code cannot import archived implementation: ${specifier}`);
  const destination = ownerOf(target);
  if (source && destination && source !== destination) {
    fail(from, `use ${destination.name}'s public exports instead of a relative cross-workspace import`);
  }
  const canonicalGameData = source?.name === '@leyline/game-data'
    && target.startsWith(`${source.directory}/data/`) && target.endsWith('.json');
  const releaseVersion = from === 'src/schema/src/version.ts' && target === 'package.json';
  const crossesPackage = !releaseVersion && source && source.name !== '@leyline/web'
    && !test && !target.startsWith(`${source.directory}/src/`) && !canonicalGameData;
  if (crossesPackage) fail(from, `shared production code cannot import repository adapters or fixtures: ${specifier}`);
  const fromFeature = /^src\/web\/src\/features\/([^/]+)\//.exec(from)?.[1];
  const targetFeature = /^src\/web\/src\/features\/([^/]+)\//.exec(target)?.[1];
  const isCrossFeature = Boolean(fromFeature && targetFeature && fromFeature !== targetFeature);
  const targetInSameFeature = Boolean(fromFeature && targetFeature && fromFeature === targetFeature);
  const violatesDomain = !test && isPureTsModule(from)
    && target.startsWith('src/web/src/')
    && !isCrossFeature
    && (target.endsWith('.vue')
      || (target.startsWith('src/web/src/features/') && !targetInSameFeature)
      || isUiOrStateModule(target));
  if (violatesDomain) fail(from, `pure domain/model modules cannot depend on UI, store, or composable modules: ${specifier}`);
  const crossesDomainCalc = !test
    && CROSS_COMBAT_CONSUMER_PATTERN.test(from)
    && COMBAT_PURE_SUBPATH_PATTERN.test(target)
    && !COMBAT_ALLOWED_PROJECT_DIRECT_TARGETS.has(target);
  if (crossesDomainCalc) fail(from, `cross-domain import must use entities/combat barrel: ${specifier}`);
  if (!test && target === TIMELINE_TASK_PATH) {
    if (from === 'src/web/src/entities/project/timeline/index.ts') {
      fail(from, 'entities/project/timeline barrel must not export timeline-task.ts (keep worker protocol isolated)');
    } else if (!TIMELINE_TASK_ALLOWED_CONSUMERS.has(from)) {
      fail(from, 'timeline-task.ts is restricted to workers/timeline.worker.ts and entities/project/stores/timeline-project.ts');
    }
  } else {
    const crossesTimelineEntity = !test
      && CROSS_TIMELINE_ENTITY_CONSUMER_PATTERN.test(from)
      && TIMELINE_ENTITY_SUBPATH_PATTERN.test(target);
    if (crossesTimelineEntity) fail(from, `cross-domain import must use entities/project/timeline barrel: ${specifier}`);
  }
  if (!test
    && from === 'src/web/src/workers/timeline.worker.ts'
    && target === 'src/web/src/entities/project/timeline/index.ts') {
    fail(from, 'timeline worker must import timeline-task.ts directly instead of entities/project/timeline barrel');
  }
  if (!test) {
    checkEngineAnalysisDependency(from, target, fail);
    checkWebLayerDirection(from, target, fail);
  }
  if (from.startsWith('tools/scripts/') && target.startsWith('tools/scripts/')) {
    toolsState.scriptsToScriptsImports++;
    fail(from, `tools/scripts must not import another script (${target}); extract shared logic to tools/lib`);
  }
  if (from.startsWith('tools/lib/') && target.startsWith('tools/scripts/')) {
    toolsState.externalScriptsImports++;
    fail(from, `tools/lib must not import CLI scripts (${target}); keep dependencies strictly scripts -> lib`);
  }
  if (isExternalScriptConsumer(from, configFiles) && target.startsWith('tools/scripts/')) {
    toolsState.externalScriptsImports++;
    fail(from, `external code must not import tools/scripts (${target}); import tools/lib instead`);
  }
  if (from.startsWith('tools/lib/') && target.startsWith('tools/lib/')) {
    const fromGroup = toolsLibGroup(from);
    const toGroup = toolsLibGroup(target);
    if (fromGroup && toGroup && fromGroup !== toGroup) {
      const deps = toolsDirGraph.get(fromGroup) ?? new Set();
      deps.add(toGroup);
      toolsDirGraph.set(fromGroup, deps);
    }
  }
  if (from.endsWith('.ts') && !from.endsWith('.d.ts')) tsImportedTargets.add(target);
}

function checkImport(from, specifier, runtime, configFiles) {
  const source = ownerOf(from);
  if (source?.name === '@leyline/web' && specifier.startsWith('virtual:leyline-display/')) return;
  if (source?.name === '@leyline/game-data'
    && ['virtual:leyline-catalog/loaders', 'virtual:leyline-catalog/list'].includes(specifier)) return;
  const test = /\.(test|spec)\.ts$/.test(from);
  let target;
  if (specifier.startsWith('.')) {
    target = localTarget(from, specifier);
    checkRelativeImport(from, specifier, target, source, test, configFiles);
  } else {
    if (!test) {
      const deps = externalImports.get(from) ?? new Set();
      deps.add(specifier);
      externalImports.set(from, deps);
    }
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
    const destination = workspaces.find(workspace => workspace.name === name);
    if (destination) {
      const entry = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
      const exported = exportsOf(destination)[entry];
      if (typeof exported !== 'string') fail(from, `private workspace path ${specifier}; use a declared package export`);
      else target = portablePath(resolve(REPO_ROOT, destination.directory, exported));
      if (source && source !== destination && !ALLOWED_WORKSPACE_DEPS[source.name]?.includes(name)) {
        fail(from, `${source.name} cannot depend on ${name}`);
      }
    }
    if (source && name !== source.name) {
      const allowDevDeps = test || from.startsWith('src/web/desktop/') || from === 'src/web/vite.config.ts';
      const declared = { ...source.dependencies, ...source.peerDependencies, ...(allowDevDeps ? source.devDependencies : {}) };
      if (!isBuiltin(specifier) && !(test && name === 'vitest') && !declared[name]) {
        fail(from, `undeclared dependency ${name} in ${source.directory}/package.json`);
      }
    }
    if (!test && source && source.name !== '@leyline/web' && (isBuiltin(specifier) || ['vue', 'pinia', 'echarts'].includes(name))) {
      fail(from, `shared packages cannot depend on platform or UI adapters: ${specifier}`);
    }
    const isPureForbiddenPkg = ['vue', 'pinia', 'echarts'].includes(name)
      || specifier.startsWith('vue/')
      || specifier.startsWith('pinia/')
      || specifier.startsWith('echarts/');
    const allowVueUnwrapper = from === PURE_TS_ALLOW_VUE_PATH && (name === 'vue' || specifier.startsWith('vue/'));
    if (!test && isPureTsModule(from) && isPureForbiddenPkg && !allowVueUnwrapper) {
      fail(from, `pure domain/model modules cannot import ${specifier}`);
    }
  }
  checkEngineTestImport(from, specifier, target, runtime, fail);
  if (target && !test && !/\.(test|spec)\.ts$/.test(target)) {
    if (runtime) graph.get(from)?.add(target);
    if (isProductionSource(from) && isProductionSource(target)) allImportGraph.get(from)?.add(target);
  }
}

function recordFormatting(path, content) {
  const result = analyzeFileFormatting(path, content);
  const area = formattingAreaOf(path);
  formatting.hygieneViolations += result.metrics.hygieneViolations;
  formatting.minifiedCssLines += result.metrics.minifiedCssLines;
  formatting.packedMultiStmtLines += result.metrics.packedMultiStmtLines;
  formatting.linesOver160 += result.metrics.linesOver160;
  formatting.linesOver200 += result.metrics.linesOver200;
  formatting.linesOver220 += result.metrics.linesOver220;
  if (result.metrics.packedMultiStmtLines > 0) {
    formatting.multiStmtByArea[area] = (formatting.multiStmtByArea[area] ?? 0) + result.metrics.packedMultiStmtLines;
  }
  if (result.longLineIssues.length > 0) {
    formatting.longLineByArea[area] = (formatting.longLineByArea[area] ?? 0) + result.longLineIssues.length;
  }
  for (const issue of [...result.minifiedCssIssues, ...result.cssFormattingIssues, ...result.hygieneIssues]) {
    fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}`);
  }
}
function recordToolsFormatting(path, content) {
  const result = analyzeFileFormatting(path, content);
  toolsState.packedMultiStmtLines += result.metrics.packedMultiStmtLines;
  toolsState.linesOver220 += result.metrics.linesOver220;
  for (const issue of [...result.hygieneIssues, ...result.multiStmtIssues, ...result.longLineIssues]) {
    fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}`);
  }
}

function countTypeLiteralFields(typeNode) {
  if (!typeNode) return 0;
  if (ts.isTypeLiteralNode(typeNode)) {
    return typeNode.members.filter(member => ts.isPropertySignature(member) || ts.isMethodSignature(member)).length;
  }
  if (ts.isIntersectionTypeNode(typeNode)) {
    return typeNode.types.reduce((sum, part) => sum + countTypeLiteralFields(part), 0);
  }
  return 0;
}

function isJsonDeepCloneCall(node) {
  if (!ts.isCallExpression(node) || node.arguments.length < 1 || !ts.isPropertyAccessExpression(node.expression)) return false;
  if (!ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== 'JSON'
    || node.expression.name.text !== 'parse') return false;
  const arg = node.arguments[0];
  return ts.isCallExpression(arg) && ts.isPropertyAccessExpression(arg.expression)
    && ts.isIdentifier(arg.expression.expression) && arg.expression.expression.text === 'JSON'
    && arg.expression.name.text === 'stringify';
}

function recordTypeDeclaration(path, node, isInterface) {
  const isExp = Boolean(node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
  if (isInterface) {
    typeStats.interfaceCount++;
    if (isExp) typeStats.exportedInterfaceCount++;
    const locs = interfaceLocations.get(node.name.text) ?? new Set();
    locs.add(path);
    interfaceLocations.set(node.name.text, locs);
  } else {
    typeStats.typeAliasCount++;
    if (isExp) typeStats.exportedTypeAliasCount++;
  }
  const name = node.name.text;
  const fields = isInterface
    ? node.members.filter(member => ts.isPropertySignature(member) || ts.isMethodSignature(member)).length
    : countTypeLiteralFields(node.type);
  if (fields > 0 && /(?:Options|Context|Deps|Params)$/.test(name)) {
    bagInterfaces.push({ path, name, fields });
  }
  if (fields > 15) fatInterfaces.push({ path, name, fields });
}

function recordProductionChecks(path, content) {
  fileContents.set(path, content);
  const cloneMatches = content.match(/JSON\.parse\(JSON\.stringify/g);
  if (cloneMatches) {
    hotspots.jsonDeepCloneCount += cloneMatches.length;
    const bucket = path.split('/').slice(0, 4).join('/');
    hotspots.jsonDeepCloneByDir[bucket] = (hotspots.jsonDeepCloneByDir[bucket] ?? 0) + cloneMatches.length;
    fail(path, `production code must not use JSON.parse(JSON.stringify) (${cloneMatches.length}); use clonePlain or structuredClone`);
  }
  if (path.startsWith('src/web/src/') && path !== LOCAL_STORAGE_OWNER_PATH) {
    const lsMatches = content.match(/\blocalStorage\b/g);
    if (lsMatches) {
      hotspots.localStorageDomainCount += lsMatches.length;
      hotspots.localStorageDomainByFile[path] = lsMatches.length;
      fail(path, `localStorage access is restricted to shared/platform/local-storage.ts (${lsMatches.length})`);
    }
  }
  checkWebVueGates(path, content, webStyleState, fail);
  const lineCount = content.split(/\r?\n/).length;
  sourceStats.push({ path, lines: lineCount });
  recordFormatting(path, content);
  if (/-helpers\.ts$/.test(path)) {
    helperFiles.push(path);
    fail(path, '*-helpers.ts files are banned; place logic in a domain-named module');
  }
}

function scanSourceFile(path, configFiles) {
  const content = readFileSync(repoPath(path), 'utf8');
  const isProd = isProductionSource(path);
  const isTool = isToolsMjs(path);
  if (isProd) recordProductionChecks(path, content);
  checkTestFileGates(path, content, fail);
  if (isTool) {
    const lineCount = content.split(/\r?\n/).length;
    toolsState.maxFileLines = Math.max(toolsState.maxFileLines, lineCount);
    if (/-helpers\.mjs$/.test(path)) fail(path, '*-helpers.mjs files are banned; place logic in a domain-named module');
    recordToolsFormatting(path, content);
  }
  if (path.startsWith('src/') && /\.(test|spec)\./.test(path)) fail(path, 'all tests belong under tests/');
  if (path.startsWith('src/') && RETIRED_API_PATTERN.test(content)) fail(path, 'retired API or phase name in active source');
  const runtimeBoundary = (path.startsWith('src/') && !/\.(test|spec)\./.test(path)
    && path !== 'src/schema/src/metadata-fields.ts')
    || path === 'tools/lib/assets/display-data.mjs'
    || path.startsWith('tools/lib/build/') || path.startsWith('tools/scripts/build/');
  if (runtimeBoundary && INTERNAL_SOURCE_REF_PATTERN.test(content)) {
    fail(path, 'production and build code must not reference .references or tools/data/sources');
  }
  const source = path.endsWith('.vue')
    ? [...content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n')
    : content;
  const ast = ts.createSourceFile(
    path, source, ts.ScriptTarget.Latest, true,
    path.endsWith('.mjs') || path.endsWith('.cjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );
  declaredExports.push(...collectDeclaredExportsFromAst(path, ast));
  const recordFnLen = (node, name) => {
    const lines = ast.getLineAndCharacterOfPosition(node.getEnd()).line
      - ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
    if (isProd && lines > 250) functionLengths.push({ path, name, lines });
    if (isTool) toolsState.maxFunctionLines = Math.max(toolsState.maxFunctionLines, lines);
  };
  function visit(node) {
    if (isProd && ts.isInterfaceDeclaration(node)) recordTypeDeclaration(path, node, true);
    else if (isProd && ts.isTypeAliasDeclaration(node)) recordTypeDeclaration(path, node, false);
    checkWebAstNode(path, node, webStyleState, fail);
    if (isTool && isJsonDeepCloneCall(node)) fail(path, 'tools code must not use JSON.parse(JSON.stringify)');
    if (isProd || isTool) {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) recordFnLen(node, node.name.text);
      else if (ts.isMethodDeclaration(node) && node.body) recordFnLen(node, node.name.getText(ast));
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
        && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
        recordFnLen(node.initializer, node.name.text);
      }
    }
    checkTestAstNode(path, node, ast, fail, localTarget);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      let runtime = !node.isTypeOnly && !node.importClause?.isTypeOnly;
      const bindings = node.importClause?.namedBindings ?? node.exportClause;
      if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        && bindings.elements.length && bindings.elements.every(el => el.isTypeOnly) && !node.importClause?.name) runtime = false;
      checkImport(path, node.moduleSpecifier.text, runtime, configFiles);
    }
    if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) {
        checkImport(path, argument.text, true, configFiles);
      } else if (COMPUTED_IMPORT_ALLOWLIST.has(path) && argument?.getText(ast) === "pathToFileURL(require.resolve('vite')).href") {
        checkImport(path, 'vite', true, configFiles);
      } else fail(path, 'computed module imports require an explicit architecture-check rule');
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      const spec = node.argument.literal.text;
      const target = spec.startsWith('.') ? localTarget(path, spec) : undefined;
      if (path.endsWith('.ts') && target) tsImportedTargets.add(target);
      checkEngineTestImport(path, spec, target, false, fail);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' && node.arguments?.length === 2) {
      const [argument, base] = node.arguments;
      if (ts.isStringLiteralLike(argument) && base.getText(ast) === 'import.meta.url' && /\.(ts|vue|mjs)$/.test(argument.text)) {
        checkImport(path, argument.text, true, configFiles);
      }
    }
    ts.forEachChild(node, visit);
  }
  checkWebCalculatorEngineReexport(path, ast, fail);
  checkPlaywrightConfigGates(path, ast, fail);
  visit(ast);
}

function findCycles(targetGraph, label, reported = new Set()) {
  const visited = new Set();
  const active = new Set();
  const stack = [];
  let found = 0;
  function visitGraph(node) {
    if (active.has(node)) {
      const cycle = stack.slice(stack.indexOf(node));
      const key = [...cycle].sort().join('|');
      if (!reported.has(key)) {
        reported.add(key);
        found++;
        fail(node, `${label}: ${[...cycle, node].join(' -> ')}`);
      }
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    active.add(node);
    stack.push(node);
    for (const target of targetGraph.get(node) ?? []) visitGraph(target);
    stack.pop();
    active.delete(node);
  }
  for (const node of targetGraph.keys()) visitGraph(node);
  return found;
}

function checkOrphanDmts(dMtsFiles) {
  for (const dMtsPath of dMtsFiles) {
    const siblingMjs = dMtsPath.replace(/\.d\.mts$/, '.mjs');
    if (!existsSync(repoPath(siblingMjs))) {
      toolsState.orphanDmts++;
      fail(dMtsPath, `orphan declaration without matching ${siblingMjs}`);
    } else if (!tsImportedTargets.has(siblingMjs) && !tsImportedTargets.has(dMtsPath)) {
      toolsState.orphanDmts++;
      fail(dMtsPath, `declaration is not imported by any .ts file in src/, tests/, or root configs (${siblingMjs})`);
    }
  }
}

function checkCssAndCeilings() {
  const cssFiles = walkFiles(repoPath('src/web/src'), { relativeTo: REPO_ROOT, filter: rel => rel.endsWith('.css') });
  let cssTotalLines = 0;
  let cssTotalBytes = 0;
  for (const cssPath of cssFiles) {
    const cssBuffer = readFileSync(repoPath(cssPath));
    const cssContent = cssBuffer.toString('utf8');
    cssTotalBytes += cssBuffer.byteLength;
    cssTotalLines += cssContent.split(/\r?\n/).length;
    recordFormatting(cssPath, cssContent);
    checkWebCssFile(cssPath, cssContent, webStyleState, fail);
  }
  finalizeWebStyleGates(fileContents, webStyleState, fail);
  for (const [area, count] of Object.entries(formatting.multiStmtByArea)) {
    const ceiling = LEGACY_MULTI_STMT_CEILING[area] ?? 0;
    if (count > ceiling) fail(area, `packed multi-statement TS lines increased to ${count} (ceiling ${ceiling})`);
  }
  for (const [area, count] of Object.entries(formatting.longLineByArea)) {
    const ceiling = LEGACY_LONG_LINE_CEILING[area] ?? 0;
    if (count > ceiling) fail(area, `packed >220-char code lines increased to ${count} (ceiling ${ceiling})`);
  }
  return { cssFiles, cssTotalLines, cssTotalBytes };
}

function checkAppPurity() {
  const indexHtmlPath = 'src/web/index.html';
  const indexHtml = existsSync(repoPath(indexHtmlPath)) ? readFileSync(repoPath(indexHtmlPath), 'utf8') : '';
  if (!indexHtml.includes('src="/src/app/main.ts"')) {
    fail(indexHtmlPath, 'src/web/index.html must load src="/src/app/main.ts"');
  }
  const appFilesAll = [];
  for (const entry of readdirSync(repoPath('src/web/src/app'), { withFileTypes: true })) {
    const path = `src/web/src/app/${entry.name}`;
    appFilesAll.push(path);
    if (entry.isDirectory()) {
      fail(path, 'app/ must not contain subdirectories');
    } else if (!ALLOWED_APP_FILES.has(path)) {
      fail(path, `app/ may contain only: ${[...ALLOWED_APP_FILES].map(p => p.slice('src/web/src/app/'.length)).join(', ')}`);
    }
  }
  const shellContentAll = fileContents.get('src/web/src/app/WorkspaceShell.vue') ?? '';
  const shellVueTargetsAll = new Set(
    [...shellContentAll.matchAll(/import\(\s*['"](\.\.\/features\/[^'"]+\.vue)['"]\s*\)/g)]
      .map(m => portablePath(resolve(REPO_ROOT, 'src/web/src/app', m[1]))),
  );
  for (const p of shellVueTargetsAll) {
    const template = (fileContents.get(p) ?? '').match(/<template\b[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? '';
    if (!/<WorkspacePageLayout\b/.test(template)) {
      fail(p, 'top-level route pages under features/ must render <WorkspacePageLayout in <template> for unified layout');
    }
  }
  return { appFilesAll: appFilesAll.sort(), shellVueTargetsAll };
}

function checkWorkerPurity() {
  const visited = new Set();
  const stack = [...graph.keys()].filter(p => p.startsWith('src/web/src/workers/'));
  while (stack.length > 0) {
    const current = stack.pop();
    if (visited.has(current)) continue;
    visited.add(current);
    if (current.endsWith('.vue') || isUiOrStateModule(current)) {
      fail(current, 'worker runtime graph must not reach UI, composable, or store modules');
    }
    for (const specifier of externalImports.get(current) ?? []) {
      if (/^(?:vue|pinia|echarts)(?:\/|$)/.test(specifier)) {
        fail(current, `worker runtime graph must not import ${specifier}`);
      }
    }
    for (const target of graph.get(current) ?? []) {
      if (!visited.has(target)) stack.push(target);
    }
  }
}

function checkInterfacesAndExports(files) {
  for (const [name, locs] of interfaceLocations.entries()) {
    if (locs.size > 1) {
      const sorted = [...locs].sort();
      fail(sorted[0], `duplicate cross-file interface name ${name} declared in: ${sorted.join(', ')}`);
    }
  }
  const testTokenSet = new Set();
  for (const p of files) {
    if (!p.startsWith('tests/')) continue;
    for (const tok of readFileSync(repoPath(p), 'utf8').match(/\b[A-Za-z_$][A-Za-z0-9_$]*\b/g) ?? []) testTokenSet.add(tok);
  }
  const result = findUnusedProductionExports({ declaredExports, fileContents, testTokenSet });
  for (const ex of result.blockingDeadExports) {
    fail(ex.path, `unused production export ${ex.name} (${ex.kind})`);
  }
  return result;
}

function collectSingleImporterFragments() {
  const importersByFile = new Map();
  for (const [src, targets] of allImportGraph.entries()) {
    for (const target of targets) {
      const set = importersByFile.get(target) ?? new Set();
      set.add(src);
      importersByFile.set(target, set);
    }
  }
  const linesByFile = new Map(sourceStats.map(s => [s.path, s.lines]));
  const tsFragments = [];
  const vueMicroComponents = [];
  for (const [p, targets] of allImportGraph.entries()) {
    const importers = [...(importersByFile.get(p) ?? [])];
    if (importers.length !== 1) continue;
    const sole = importers[0];
    const lines = linesByFile.get(p) ?? 0;
    if (p.endsWith('.vue')) {
      if (/^src\/web\/src\/(?:shared\/(?:ui|overlays|workbench|game)|entities)\//.test(p) && lines < 60) {
        vueMicroComponents.push({ path: p, importer: sole, lines, importsOut: targets.size });
      }
      continue;
    }
    if (p.endsWith('/index.ts') || p.endsWith('.worker.ts')
      || p.endsWith('/types.ts')
      || /^src\/web\/src\/(?:shared\/platform|entities\/account\/storage)\//.test(p)) continue;
    if (sole.endsWith('/index.ts') && p.startsWith(`${dirname(sole)}/`)) continue;
    if (lines < 150 || targets.size >= 7) {
      tsFragments.push({ path: p, importer: sole, lines, importsOut: targets.size });
    }
  }
  const bySize = (a, b) => a.lines - b.lines || a.path.localeCompare(b.path);
  return {
    tsFragments: tsFragments.sort(bySize),
    vueMicroComponents: vueMicroComponents.sort(bySize),
  };
}

function computeToolsHealth(inv) {
  return {
    totalCodeFiles: inv.uniqueCodeFiles.length, mjsFiles: inv.mjsFiles.length,
    dMtsFiles: inv.dMtsFiles.length, pyFiles: inv.pyFiles.length,
    scriptCount: inv.scriptCount, scriptDirs: inv.scriptDirs,
    totalLoc: inv.totalLoc, totalBytes: inv.totalBytes,
    avgBytesPerLine: inv.totalLoc > 0 ? Number((inv.totalBytes / inv.totalLoc).toFixed(2)) : 0,
    ...toolsState,
  };
}

function computeMetrics({ cssFiles, cssTotalLines, cssTotalBytes, appInfo, exportInfo, toolsInventory }) {
  const byAreaLoc = {
    schema: 0, 'game-data': 0, engine: 0,
    'web/app': 0, 'web/features': 0, 'web/entities': 0,
    'web/shared': 0, 'web/workers': 0,
  };
  const byAreaFiles = {
    schema: 0, 'game-data': 0, engine: 0,
    'web/app': 0, 'web/features': 0, 'web/entities': 0,
    'web/shared': 0, 'web/workers': 0,
  };
  const areaOf = p => (p.startsWith('src/schema/') ? 'schema'
    : p.startsWith('src/game-data/') ? 'game-data'
      : p.startsWith('src/engine/') ? 'engine'
        : p.startsWith('src/web/src/app/') ? 'web/app'
          : p.startsWith('src/web/src/features/') ? 'web/features'
            : p.startsWith('src/web/src/entities/') ? 'web/entities'
              : p.startsWith('src/web/src/shared/') ? 'web/shared'
                : 'web/workers');
  for (const { path: p, lines } of sourceStats) {
    byAreaLoc[areaOf(p)] += lines;
    byAreaFiles[areaOf(p)] += 1;
  }
  byAreaLoc['web/shared'] += cssTotalLines;
  byAreaFiles['web/shared'] += cssFiles.length;
  const appTsFiles = appInfo.appFilesAll.filter(p => p.endsWith('.ts'));
  const unexpectedAppFiles = appInfo.appFilesAll.filter(p => !ALLOWED_APP_FILES.has(p));
  const { tsFragments, vueMicroComponents } = collectSingleImporterFragments();
  const allEdges = [...allImportGraph.values()].reduce((sum, targets) => sum + targets.size, 0);
  const sortedFunctions = [...functionLengths].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  const duplicateInterfaceNames = [...interfaceLocations.entries()]
    .filter(([, locs]) => locs.size > 1)
    .map(([name, locs]) => ({ name, files: [...locs].sort() }))
    .sort((a, b) => b.files.length - a.files.length || a.name.localeCompare(b.name));
  return {
    graph: { srcModules: allImportGraph.size, allImportEdges: allEdges, cycles: errors.filter(e => e.includes('cycle')).length },
    productLoc: { total: Object.values(byAreaLoc).reduce((s, n) => s + n, 0), byArea: byAreaLoc },
    fileCounts: {
      total: Object.values(byAreaFiles).reduce((s, n) => s + n, 0), byArea: byAreaFiles,
      over800Lines: sourceStats.filter(s => s.lines > 800).sort((a, b) => b.lines - a.lines),
    },
    typeInventory: {
      ...typeStats, combinedTypeCount: typeStats.interfaceCount + typeStats.typeAliasCount,
      bagInterfacesOver8: bagInterfaces.filter(b => b.fields > 8).sort((a, b) => b.fields - a.fields),
      fatInterfacesOver15: fatInterfaces.sort((a, b) => b.fields - a.fields), duplicateInterfaceNames,
    },
    functionHealth: {
      over250LinesCount: sortedFunctions.length, over300LinesCount: sortedFunctions.filter(f => f.lines > 300).length,
      over400LinesCount: sortedFunctions.filter(f => f.lines > 400).length, topFunctions: sortedFunctions.slice(0, 15),
    },
    hotspots: { ...hotspots, helperFilesCount: helperFiles.length },
    appPurity: {
      totalFiles: appInfo.appFilesAll.length,
      vueFiles: appInfo.appFilesAll.filter(p => p.endsWith('.vue')).length,
      tsFiles: appTsFiles.length,
      unexpectedFileCount: unexpectedAppFiles.length,
      unexpectedFiles: unexpectedAppFiles.sort(),
      routePageCount: appInfo.shellVueTargetsAll.size,
    },
    singleImporterFragments: { count: tsFragments.length, items: tsFragments },
    singleImporterVueMicroComponents: { count: vueMicroComponents.length, items: vueMicroComponents },
    unusedProductionExports: {
      totalChecked: declaredExports.length, deadCount: exportInfo.blockingDeadExports.length,
      testOnlyCount: exportInfo.testOnlyExportCount, deadSample: exportInfo.blockingDeadExports.slice(0, 40),
    },
    formatting: {
      hygieneViolations: formatting.hygieneViolations, minifiedCssLines: formatting.minifiedCssLines,
      packedMultiStmtLines: formatting.packedMultiStmtLines, linesOver160: formatting.linesOver160,
      linesOver200: formatting.linesOver200, linesOver220: formatting.linesOver220,
    },
    webStyles: {
      cssFiles: cssFiles.length,
      cssTotalLines,
      cssTotalBytes,
      ...webStyleState,
    },
    toolsHealth: computeToolsHealth(toolsInventory),
  };
}

function main() {
  runDirectoryChecks();
  const configFileList = [...collectRootTsFiles(), ...(existsSync(repoPath('src/web/vite.config.ts')) ? ['src/web/vite.config.ts'] : [])];
  const configFiles = new Set(configFileList);
  const files = [...new Set([
    ...workspaces.flatMap(workspace => walkCodeFiles(`${workspace.directory}/src`)),
    ...walkCodeFiles('tools/scripts'), ...walkCodeFiles('tools/lib'),
    ...walkCodeFiles('src/web/desktop'), ...walkCodeFiles('src/web/server'),
    ...walkCodeFiles('tests'), ...configFileList,
  ])];
  for (const path of files) {
    graph.set(path, new Set());
    if (isProductionSource(path)) allImportGraph.set(path, new Set());
  }
  const toolsInventory = collectToolsInventory();
  for (const path of files) scanSourceFile(path, configFiles);

  const fileReportedCycles = new Set();
  findCycles(graph, 'runtime import cycle', fileReportedCycles);
  findCycles(allImportGraph, 'all-import cycle (including type)', fileReportedCycles);
  toolsState.dirCycles = findCycles(toolsDirGraph, 'tools/lib directory import cycle');
  checkOrphanDmts(toolsInventory.dMtsFiles);

  const { cssFiles, cssTotalLines, cssTotalBytes } = checkCssAndCeilings();
  const appInfo = checkAppPurity();
  checkWorkerPurity();
  const exportInfo = checkInterfacesAndExports(files);

  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else if (!showMetrics) {
    const allEdges = [...allImportGraph.values()].reduce((sum, targets) => sum + targets.size, 0);
    console.log(
      `Architecture checks passed (${files.length} files, ${workspaces.length} workspaces, `
      + `${allImportGraph.size} src modules / ${allEdges} all-import edges / 0 cycles, `
      + `${toolsInventory.uniqueCodeFiles.length} tools files / 0 dir cycles / 0 orphan .d.mts).`,
    );
  }
  if (showMetrics || metricsOutPath || showReport) {
    const metrics = computeMetrics({ cssFiles, cssTotalLines, cssTotalBytes, appInfo, exportInfo, toolsInventory });
    if (showMetrics || metricsOutPath) {
      const serialized = `${JSON.stringify(metrics, null, 2)}\n`;
      if (metricsOutPath) {
        const abs = repoPath(metricsOutPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, serialized);
      }
      if (showMetrics) console.log(serialized.trimEnd());
    }
    if (showReport) {
      const topFiles = [...sourceStats].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path)).slice(0, 5);
      const topBags = [...bagInterfaces].sort((a, b) => b.fields - a.fields || a.name.localeCompare(b.name)).slice(0, 5);
      console.log('\nArchitecture Health Report (--report, non-blocking):');
      console.log('Top 5 largest source files:');
      for (const entry of topFiles) console.log(`  - ${entry.path}: ${entry.lines} lines`);
      console.log('Top 5 largest Options/Context/Deps/Params interfaces:');
      for (const entry of topBags) {
        console.log(`  - ${entry.name} (${entry.path}): ${entry.fields} fields${entry.fields > 8 ? ' [WARN > 8]' : ''}`);
      }
      console.log(`*-helpers.ts count under src/: ${helperFiles.length}`);
      console.log(`Single-importer .ts fragment candidates (<150L or >=7 out, non-blocking): ${metrics.singleImporterFragments.count}`);
      for (const item of metrics.singleImporterFragments.items.slice(0, 12)) {
        console.log(`  - ${item.path} (${item.lines}L, ${item.importsOut} out) <- ${item.importer}`);
      }
      console.log(`Single-importer .vue micro-components (<60L under src/web/src/{shared/{ui,overlays,workbench,game},entities}/, non-blocking): ${metrics.singleImporterVueMicroComponents.count}`);
      for (const item of metrics.singleImporterVueMicroComponents.items.slice(0, 12)) {
        console.log(`  - ${item.path} (${item.lines}L, ${item.importsOut} out) <- ${item.importer}`);
      }
    }
  }
}

main();
