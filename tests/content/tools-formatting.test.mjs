import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import ts from 'typescript';
import {
  checkEngineAnalysisDependency,
  collectDeclaredExportsFromAst,
  findUnusedProductionExports,
  isPureBarrelSource,
  stripModuleReexportsAndCollectAliases,
} from '../../tools/lib/checks/architecture-rules.mjs';
import {
  analyzeFileFormatting,
  formatFileContent,
  isFormattingTarget,
  MAX_CODE_LINE_LENGTH,
} from '../../tools/lib/checks/formatting.mjs';
import {
  checkWebCalculatorEngineReexport,
  checkWebCssFile,
  checkWebLayerDirection,
  createWebStyleState,
} from '../../tools/lib/checks/web-gates.mjs';
import { REPO_ROOT, repoPath } from '../../tools/lib/shared/repo.mjs';

test('isFormattingTarget matches src, tools/{scripts,lib} .mjs, and tests/{ts,mjs} while excluding declarations and data', () => {
  assert.equal(isFormattingTarget('src/schema/src/version.ts'), true);
  assert.equal(isFormattingTarget('src/game-data/src/index.ts'), true);
  assert.equal(isFormattingTarget('src/engine/src/index.ts'), true);
  assert.equal(isFormattingTarget('src/web/src/app/App.vue'), true);
  assert.equal(isFormattingTarget('src/web/src/shared/styles/base.css'), true);
  assert.equal(isFormattingTarget('tools/scripts/checks/format-code.mjs'), true);
  assert.equal(isFormattingTarget('tools/lib/checks/formatting.mjs'), true);
  assert.equal(isFormattingTarget('tests/engine/damage-pipeline.test.ts'), true);
  assert.equal(isFormattingTarget('tests/content/tools-formatting.test.mjs'), true);

  assert.equal(isFormattingTarget('src/web/src/env.d.ts'), false);
  assert.equal(isFormattingTarget('tests/e2e/env.d.ts'), false);
  assert.equal(isFormattingTarget('tests/e2e/playwright-runtime.json'), false);
  assert.equal(isFormattingTarget('tools/lib/types.d.mts'), false);
  assert.equal(isFormattingTarget('tools/scripts/types.d.mts'), false);
  assert.equal(isFormattingTarget('tools/data/references.json'), false);
  assert.equal(isFormattingTarget('tools/data/sources/sample.mjs'), false);
  assert.equal(isFormattingTarget('tools/lib/assets/helper.py'), false);
  assert.equal(isFormattingTarget('tools/lib/assets/helper.ts'), false);
});

test('analyzeFileFormatting flags packed statements, long lines, BOM, CRLF, and trailing whitespace in .mjs', () => {
  const cleanMjs = 'export function add(left, right) {\n  return left + right;\n}\n';
  const cleanResult = analyzeFileFormatting('tools/lib/sample.mjs', cleanMjs);
  assert.deepEqual(cleanResult.hygieneIssues, []);
  assert.deepEqual(cleanResult.minifiedCssIssues, []);
  assert.deepEqual(cleanResult.multiStmtIssues, []);
  assert.deepEqual(cleanResult.longLineIssues, []);

  const longSegments = Array.from({ length: 30 }, (_, idx) => `value${idx}`);
  const longCodeLine = `export const sum = ${longSegments.join(' + ')};`;
  assert.ok(longCodeLine.length > MAX_CODE_LINE_LENGTH);

  const dirtyMjs = `\uFEFFconst a = 1; const b = 2;   \r\n${longCodeLine}\r\n`;
  const dirtyResult = analyzeFileFormatting('tools/scripts/dirty.mjs', dirtyMjs);

  assert.ok(dirtyResult.hygieneIssues.some(issue => issue.rule === 'utf8-bom'));
  assert.ok(dirtyResult.hygieneIssues.some(issue => issue.rule === 'crlf'));
  assert.ok(dirtyResult.hygieneIssues.some(issue => issue.rule === 'trailing-whitespace'));
  assert.equal(dirtyResult.multiStmtIssues.length, 1);
  assert.equal(dirtyResult.multiStmtIssues[0].line, 1);
  assert.equal(dirtyResult.longLineIssues.length, 1);
  assert.equal(dirtyResult.longLineIssues[0].line, 2);

  const cssLikeString = 'export const css = ".card {color:red;margin:0;padding:0;display:block}";';
  const formatted = formatFileContent(
    'tools/scripts/sample.mjs',
    `\uFEFF${cssLikeString}  \r\n\r\n`,
  );
  assert.equal(formatted, `${cssLikeString}\n`);
});

test('format-code.mjs --check --metadata exits cleanly with code 0', () => {
  const result = spawnSync(
    process.execPath,
    [repoPath('tools/scripts/checks/format-code.mjs'), '--check', '--metadata'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Metadata format check passed/);
});

function parseTs(path, content) {
  return ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function collectRuleIssues(checker, pairs) {
  const issues = [];
  const fail = (path, message) => issues.push({ path, message });
  for (const [from, target] of pairs) {
    checker(from, target, fail);
  }
  return issues;
}

test('isPureBarrelSource and collectDeclaredExportsFromAst distinguish pure barrels from mixed and logic index files', () => {
  const emptyAst = parseTs('src/engine/src/empty/index.ts', '');
  assert.equal(isPureBarrelSource(emptyAst), false);

  const pureBarrelPath = 'src/engine/src/domain/index.ts';
  const pureBarrelAst = parseTs(
    pureBarrelPath,
    "export * from './alpha';\nexport { beta } from './beta';\n",
  );
  assert.equal(isPureBarrelSource(pureBarrelAst), true);
  assert.deepEqual(collectDeclaredExportsFromAst(pureBarrelPath, pureBarrelAst), []);

  const logicIndexPath = 'src/engine/src/analysis/index.ts';
  const logicIndexAst = parseTs(
    logicIndexPath,
    [
      'export function runIndexFn() { return 1; }',
      'export const INDEX_FLAG = true;',
      'export type IndexMode = "a" | "b";',
      'export interface IndexSummary { ok: boolean; }',
      'export class IndexRunner {}',
    ].join('\n'),
  );
  assert.equal(isPureBarrelSource(logicIndexAst), false);
  assert.deepEqual(
    collectDeclaredExportsFromAst(logicIndexPath, logicIndexAst).map(entry => entry.name),
    ['runIndexFn', 'INDEX_FLAG', 'IndexMode', 'IndexSummary', 'IndexRunner'],
  );

  const mixedIndexPath = 'src/schema/src/mixed/index.ts';
  const mixedIndexAst = parseTs(
    mixedIndexPath,
    "export * from './x';\nexport function localFn() { return 2; }\n",
  );
  assert.equal(isPureBarrelSource(mixedIndexAst), false);
  assert.deepEqual(
    collectDeclaredExportsFromAst(mixedIndexPath, mixedIndexAst).map(entry => entry.name),
    ['localFn'],
  );
});

test('stripModuleReexportsAndCollectAliases blanks re-exports and captures aliases', () => {
  const source = [
    "export * from './all';",
    "export { origSchema as aliasSchema, plainFn } from './foo';",
    'export function keepMe() { return 1; }',
  ].join('\n');
  const ast = parseTs('src/schema/src/index.ts', source);
  const { effectiveText, aliases } = stripModuleReexportsAndCollectAliases(source, ast);

  assert.equal(effectiveText.includes('origSchema'), false);
  assert.equal(effectiveText.includes('aliasSchema'), false);
  assert.equal(effectiveText.includes('plainFn'), false);
  assert.equal(effectiveText.includes('keepMe'), true);
  assert.deepEqual(aliases, [{ original: 'origSchema', alias: 'aliasSchema' }]);
});

test('findUnusedProductionExports catches dead index/re-exported exports, resolves aliases, and separates test-only exports', () => {
  const files = new Map([
    ['src/engine/src/mod/index.ts', [
      "export { deadFn } from './foo';",
      "export { origSchema as aliasSchema } from './foo';",
      "export { origChain as midChain } from './foo';",
      'export function deadIndexFn() { return 0; }',
      'export function testOnlyIndexFn() { return 1; }',
    ].join('\n')],
    ['src/engine/src/mod/relay.ts', "export { midChain as leafChain } from './index';\n"],
    ['src/engine/src/mod/foo.ts', [
      'export function deadFn() { return 1; }',
      'export const origSchema = { v: 1 };',
      'export const origChain = { v: 2 };',
    ].join('\n')],
    ['src/web/src/consumer.ts', [
      "import { aliasSchema } from '@leyline/engine';",
      "import { leafChain } from './relay';",
      'export const used = [aliasSchema, leafChain];',
    ].join('\n')],
  ]);

  const declaredExports = [];
  for (const [path, text] of files.entries()) {
    if (path.endsWith('.ts')) {
      declaredExports.push(...collectDeclaredExportsFromAst(path, parseTs(path, text)));
    }
  }

  const result = findUnusedProductionExports({
    declaredExports,
    fileContents: files,
    testTokenSet: new Set(['testOnlyIndexFn']),
  });

  assert.deepEqual(
    result.blockingDeadExports.map(entry => `${entry.path}:${entry.name}`).sort(),
    [
      'src/engine/src/mod/foo.ts:deadFn',
      'src/engine/src/mod/index.ts:deadIndexFn',
      'src/web/src/consumer.ts:used',
    ],
  );
  assert.equal(result.testOnlyExportCount, 1);
});

test('checkEngineAnalysisDependency enforces foundation and peer-domain boundaries with the narrow optimizer exception', () => {
  const allowed = [
    ['src/engine/src/analysis/optimizer/index.ts', 'src/engine/src/analysis/fast-evaluator/index.ts'],
    ['src/engine/src/analysis/projection/probability.ts', 'src/engine/src/analysis/artifact-rolls/roll-steps.ts'],
    ['src/engine/src/analysis/optimizer/index.ts', 'src/engine/src/analysis/damage/multiplier-diff.ts'],
    ['src/engine/src/analysis/fast-evaluator/index.ts', 'src/engine/src/analysis/artifact-rolls/index.ts'],
    ['src/engine/src/analysis/damage/a.ts', 'src/engine/src/analysis/damage/b.ts'],
  ];
  assert.deepEqual(collectRuleIssues(checkEngineAnalysisDependency, allowed), []);

  const rejected = [
    ['src/engine/src/analysis/optimizer/pruning.ts', 'src/engine/src/analysis/damage/substat-marginal.ts'],
    ['src/engine/src/analysis/projection/types.ts', 'src/engine/src/analysis/damage/index.ts'],
    ['src/engine/src/analysis/projection/probability.ts', 'src/engine/src/analysis/optimizer/types.ts'],
    ['src/engine/src/analysis/fast-evaluator/index.ts', 'src/engine/src/analysis/damage/multiplier-diff.ts'],
  ];
  const issues = collectRuleIssues(checkEngineAnalysisDependency, rejected);
  assert.equal(issues.length, rejected.length);
  assert.ok(issues.every(issue => /analysis (?:foundation|peer domain)/.test(issue.message)));
});

test('pure web models cannot read platform preferences or pull in Vue through clone-reactive', () => {
  const platform = 'src/web/src/shared/platform/local-storage.ts';
  const reactive = 'src/web/src/shared/lib/clone-reactive.ts';
  const pureModels = [
    'src/web/src/entities/account/model/account.ts',
    'src/web/src/entities/combat/index.ts',
    'src/web/src/entities/project/timeline/editor-state.ts',
    'src/web/src/entities/project/analysis/engine-adapters.ts',
    'src/web/src/features/timeline/domain/editing/record-edit.ts',
    'src/web/src/features/analysis/optimization.ts',
  ];
  for (const model of pureModels) {
    const issues = collectRuleIssues(checkWebLayerDirection, [[model, platform], [model, reactive]]);
    assert.equal(issues.length, 2, model);
    assert.ok(issues.every(issue => issue.message.includes('platform or reactive adapters')));
  }
  const reactiveAdapterIssues = collectRuleIssues(checkWebLayerDirection, [
    [platform, reactive],
    ['src/web/src/shared/lib/download.ts', reactive],
  ]);
  assert.equal(reactiveAdapterIssues.length, 2);
  assert.ok(reactiveAdapterIssues.every(issue => issue.message.includes('platform or reactive adapters')));
  assert.deepEqual(collectRuleIssues(checkWebLayerDirection, [
    ['src/web/src/entities/project/stores/timeline-preferences.ts', platform],
    ['src/web/src/features/projection/use-artifact-projection.ts', reactive],
    [platform, 'src/web/src/shared/platform/local-cache-cleanup.ts'],
    [pureModels[0], 'src/web/src/shared/lib/character-info.ts'],
  ]), []);
});

test('checkWebLayerDirection enforces the permanent 5-layer DAG across app, features, entities, shared, and workers', () => {
  const allowed = [
    ['src/web/src/app/App.vue', 'src/web/src/app/WorkspaceShell.vue'],
    ['src/web/src/app/WorkspaceShell.vue', 'src/web/src/features/analysis/DamageAnalysis.vue'],
    ['src/web/src/app/WorkspaceShell.vue', 'src/web/src/entities/account/characters/CharacterDetailDialog.vue'],
    ['src/web/src/app/WorkspaceSidebar.vue', 'src/web/src/shared/game/GameIcon.vue'],
    ['src/web/src/workers/analysis.worker.ts', 'src/web/src/features/analysis/visualization.ts'],
    ['src/web/src/features/account/AccountLibrary.vue', 'src/web/src/features/account/import/MonaImport.vue'],
    ['src/web/src/features/analysis/DamageAnalysis.vue', 'src/web/src/entities/project/analysis/types.ts'],
    ['src/web/src/entities/project/timeline/hit-diagnosis.ts', 'src/web/src/entities/combat/index.ts'],
    ['src/web/src/entities/project/teams/TeamCard.vue', 'src/web/src/entities/account/model/team-members.ts'],
    ['src/web/src/entities/account/model/calculator-snapshot.ts', 'src/web/src/entities/combat/project/hydration.ts'],
    ['src/web/src/entities/combat/ui/CalculatorDamageCard.vue', 'src/web/src/shared/game/GameIcon.vue'],
    ['src/web/src/shared/game/GameIcon.vue', 'src/web/src/shared/lib/character-info.ts'],
    ['src/web/src/shared/overlays/ToastViewport.vue', 'src/web/src/shared/platform/local-storage.ts'],
    ['src/web/src/shared/charts/EChartCanvas.vue', 'src/web/src/shared/platform/local-storage.ts'],
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/shared/lib/storage-key.ts'],
  ];
  assert.deepEqual(collectRuleIssues(checkWebLayerDirection, allowed), []);

  const rejectedApp = [
    ['src/web/src/features/reverse/DamageReverse.vue', 'src/web/src/app/WorkspaceShell.vue'],
    ['src/web/src/entities/project/teams/TeamCard.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/entities/account/artifacts/ArtifactSummary.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/entities/combat/ui/CalculatorDamageCard.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/shared/game/GameIcon.vue', 'src/web/src/app/WorkspaceSidebar.vue'],
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/app/routes.ts'],
    ['src/web/src/shared/lib/character-info.ts', 'src/web/src/app/routes.ts'],
    ['src/web/src/workers/analysis.worker.ts', 'src/web/src/app/routes.ts'],
  ];
  const appIssues = collectRuleIssues(checkWebLayerDirection, rejectedApp);
  assert.equal(appIssues.length, rejectedApp.length);
  assert.ok(appIssues.every(issue => issue.message.includes('cannot back-import into app/')));

  const rejectedCrossFeature = [
    ['src/web/src/features/analysis/DamageAnalysis.vue', 'src/web/src/features/projection/types.ts'],
    ['src/web/src/features/reverse/DamageReverse.vue', 'src/web/src/features/calculator/DamageCalculator.vue'],
  ];
  const crossFeatureIssues = collectRuleIssues(checkWebLayerDirection, rejectedCrossFeature);
  assert.equal(crossFeatureIssues.length, rejectedCrossFeature.length);
  assert.ok(crossFeatureIssues.every(issue => /features\/[^/]+ cannot import from features\//.test(issue.message)));

  const rejectedFromProject = [
    ['src/web/src/entities/project/timeline/index.ts', 'src/web/src/features/analysis/types.ts'],
    ['src/web/src/entities/project/analysis/types.ts', 'src/web/src/features/projection/types.ts'],
  ];
  const fromProjectIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromProject);
  assert.equal(fromProjectIssues.length, rejectedFromProject.length);
  assert.ok(fromProjectIssues.every(issue => issue.message.includes('entities/project/ cannot import')));

  const rejectedFromAccount = [
    ['src/web/src/entities/account/model/account.ts', 'src/web/src/entities/project/timeline/index.ts'],
    ['src/web/src/entities/account/artifacts/ArtifactSummary.vue', 'src/web/src/features/analysis/types.ts'],
  ];
  const fromAccountIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromAccount);
  assert.equal(fromAccountIssues.length, rejectedFromAccount.length);
  assert.ok(fromAccountIssues.every(issue => issue.message.includes('entities/account/ cannot import')));

  const rejectedFromCombat = [
    ['src/web/src/entities/combat/hits/index.ts', 'src/web/src/entities/account/model/account.ts'],
    ['src/web/src/entities/combat/ui/CalculatorBuffCard.vue', 'src/web/src/entities/project/timeline/index.ts'],
    ['src/web/src/entities/combat/factors/index.ts', 'src/web/src/features/analysis/types.ts'],
  ];
  const fromCombatIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromCombat);
  assert.equal(fromCombatIssues.length, rejectedFromCombat.length);
  assert.ok(fromCombatIssues.every(issue => issue.message.includes('entities/combat/ cannot import')));

  const rejectedFromShared = [
    ['src/web/src/shared/ui/UiCard.vue', 'src/web/src/entities/combat/index.ts'],
    ['src/web/src/shared/lib/helper.ts', 'src/web/src/entities/account/model/account.ts'],
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/entities/project/stores/timeline-storage.ts'],
    ['src/web/src/shared/charts/EChartCanvas.vue', 'src/web/src/features/analysis/chart.ts'],
  ];
  const fromSharedIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromShared);
  assert.equal(fromSharedIssues.length, rejectedFromShared.length);
  assert.ok(fromSharedIssues.every(issue => issue.message.includes('shared/ cannot import from higher layers')));

  const rejectedFromPlatform = [
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/shared/game/GameIcon.vue'],
    ['src/web/src/shared/platform/desktop.ts', 'src/web/src/shared/charts/EChartCanvas.vue'],
  ];
  const fromPlatformIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromPlatform);
  assert.equal(fromPlatformIssues.length, rejectedFromPlatform.length);
  assert.ok(fromPlatformIssues.every(issue => issue.message.includes('shared/platform/ cannot import')));

  const rejectedWorkers = [
    ['src/web/src/shared/lib/helper.ts', 'src/web/src/workers/analysis.worker.ts'],
    ['src/web/src/entities/account/model/account.ts', 'src/web/src/workers/timeline.worker.ts'],
    ['src/web/src/features/analysis/DamageAnalysis.vue', 'src/web/src/workers/analysis.worker.ts'],
  ];
  const workerIssues = collectRuleIssues(checkWebLayerDirection, rejectedWorkers);
  assert.equal(workerIssues.length, rejectedWorkers.length);
  assert.ok(workerIssues.every(issue => issue.message.includes('workers')));

  const rejectedFromLib = [
    ['src/web/src/shared/lib/character-info.ts', 'src/web/src/shared/game/GameIcon.vue'],
    ['src/web/src/shared/lib/formula-tree.ts', 'src/web/src/shared/charts/EChartCanvas.vue'],
    ['src/web/src/shared/lib/workbench-labels.ts', 'src/web/src/shared/platform/local-storage.ts'],
  ];
  const fromLibIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromLib);
  assert.equal(fromLibIssues.length, rejectedFromLib.length);
  assert.ok(fromLibIssues.every(issue => issue.message.includes('shared/lib/ cannot import')));
});

test('checkWebLayerDirection enforces the 8-directory DAG across src/web/src/shared/', () => {
  const sampleFile = {
    workbench: 'src/web/src/shared/workbench/WorkspacePageLayout.vue',
    overlays: 'src/web/src/shared/overlays/ToastViewport.vue',
    game: 'src/web/src/shared/game/GameIcon.vue',
    ui: 'src/web/src/shared/ui/UiCard.vue',
    charts: 'src/web/src/shared/charts/EChartCanvas.vue',
    platform: 'src/web/src/shared/platform/local-storage.ts',
    lib: 'src/web/src/shared/lib/character-info.ts',
    styles: 'src/web/src/shared/styles/tokens.css',
  };
  const forbiddenByDir = {
    workbench: ['charts'],
    overlays: ['workbench', 'game', 'charts'],
    game: ['workbench', 'overlays', 'charts'],
    ui: ['workbench', 'overlays', 'game', 'charts'],
    charts: ['workbench', 'overlays', 'game', 'ui'],
    platform: ['workbench', 'overlays', 'game', 'ui', 'charts'],
    lib: ['workbench', 'overlays', 'game', 'ui', 'charts', 'platform', 'styles'],
    styles: ['workbench', 'overlays', 'game', 'ui', 'charts', 'platform', 'lib'],
  };
  const dirs = Object.keys(sampleFile);
  const allowed = [];
  const rejected = [];
  for (const fromDir of dirs) {
    const forbidden = new Set(forbiddenByDir[fromDir]);
    for (const targetDir of dirs) {
      const pair = [sampleFile[fromDir], sampleFile[targetDir]];
      if (forbidden.has(targetDir)) {
        rejected.push({ fromDir, targetDir, pair });
      } else {
        allowed.push(pair);
      }
    }
  }
  assert.deepEqual(collectRuleIssues(checkWebLayerDirection, allowed), []);
  for (const { fromDir, targetDir, pair } of rejected) {
    const issues = collectRuleIssues(checkWebLayerDirection, [pair]);
    assert.equal(issues.length, 1, `${fromDir} -> ${targetDir}`);
    assert.match(issues[0].message, new RegExp(`^shared/${fromDir}/ cannot import from shared/${targetDir}/:`));
  }
});

test('checkWebCssFile rejects stray CSS files outside src/web/src/shared/styles/', () => {
  const issues = [];
  const state = createWebStyleState();
  checkWebCssFile('src/web/src/features/analysis/stray.css', '@layer components { .x {} }', state, (path, message) => {
    issues.push({ path, message });
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /CSS files must live under src\/web\/src\/shared\/styles\//);
});

test('checkWebCalculatorEngineReexport rejects exported value bindings and export default pass-throughs', () => {
  const path = 'src/web/src/entities/combat/hits/index.ts';
  const source = [
    "import { clonePlain, evaluateTimeline } from '@leyline/engine';",
    "import * as engineNs from '@leyline/engine';",
    'export const copy = clonePlain;',
    'export const evalAlias = engineNs.evaluateTimeline as typeof evaluateTimeline;',
    'export default evaluateTimeline;',
  ].join('\n');
  const issues = [];
  checkWebCalculatorEngineReexport(path, parseTs(path, source), (file, message) => {
    issues.push({ file, message });
  });
  assert.equal(issues.length, 3);
  assert.ok(issues.every(issue => issue.message.includes('must not re-export @leyline/engine runtime values')));
});

test('CSS formatting enforces 2-space indentation, multi-line comment alignment, and continuation indents without breaking malformed braces', () => {
  const input = [
    '@layer primitives {',
    '.card {',
    '/* Block header',
    '* continuation line',
    '*/',
    'background:',
    'url("a.svg") top,',
    'var(--surface);',
    'background-image: linear-gradient(',
    '180deg,',
    'var(--tone-light) 0%,',
    'var(--tone-deep) 100%',
    ');',
    'content: "{ not a block }";',
    '/* { ignored brace } */',
    '}',
    '}',
    '',
  ].join('\n');

  const expected = [
    '@layer primitives {',
    '  .card {',
    '    /* Block header',
    '     * continuation line',
    '     */',
    '    background:',
    '      url("a.svg") top,',
    '      var(--surface);',
    '    background-image: linear-gradient(',
    '      180deg,',
    '      var(--tone-light) 0%,',
    '      var(--tone-deep) 100%',
    '    );',
    '    content: \'{ not a block }\';',
    '    /* { ignored brace } */',
    '  }',
    '}',
    '',
  ].join('\n');

  const analysis = analyzeFileFormatting('src/web/src/shared/styles/sample.css', input);
  assert.ok(analysis.cssFormattingIssues.some(issue => issue.rule === 'css-indent'));
  assert.ok(analysis.cssFormattingIssues.some(issue => issue.rule === 'css-double-quote'));

  const formatted = formatFileContent('src/web/src/shared/styles/sample.css', input);
  assert.equal(formatted, expected);
  assert.equal(formatFileContent('src/web/src/shared/styles/sample.css', formatted), formatted);

  const afterAnalysis = analyzeFileFormatting('src/web/src/shared/styles/sample.css', formatted);
  assert.deepEqual(afterAnalysis.cssFormattingIssues, []);
  assert.deepEqual(afterAnalysis.hygieneIssues, []);

  // Multi-line selector parentheses and manual style conventions (multi-selector wrapping / nesting depth) stay warning-free.
  const nestedWithMultiSelector = [
    '@layer components {',
    '  .a, .b {',
    '    &:hover {',
    '      & > span {',
    '        &[data-state=\'on\'] {',
    '          color: var(--ink);',
    '        }',
    '      }',
    '    }',
    '  }',
    '',
    '  [data-density=\'compact\']:not(',
    '    .alpha,',
    '    .beta',
    '  ) {',
    '    gap: 0;',
    '  }',
    '}',
    '',
  ].join('\n');
  assert.deepEqual(
    analyzeFileFormatting('src/web/src/shared/styles/sample.css', nestedWithMultiSelector).cssFormattingIssues,
    [],
  );

  // Unbalanced braces must not be corrupted.
  const malformed = '.broken {\n    color: red;\n';
  assert.equal(formatFileContent('src/web/src/shared/styles/broken.css', malformed), malformed);
  assert.equal(formatFileContent('src/web/src/shared/styles/broken.css', formatFileContent('src/web/src/shared/styles/broken.css', malformed)), malformed);
});

test('CSS formatting enforces blank-line discipline across siblings, at-rules, comments, and block edges', () => {
  const input = [
    '@layer components {',
    '',
    '  .first {',
    '',
    '    color: var(--ink);',
    '',
    '  }',
    '  .second { color: var(--muted); }',
    '  /* Next rule */',
    '  .third {',
    '    color: var(--ink);',
    '  }',
    '  @media (min-width: 600px) {',
    '    .third {',
    '      color: var(--muted);',
    '    }',
    '',
    '  }',
    '',
    '',
    '  .fourth {',
    '    gap: 0;',
    '  }',
    '',
    '}',
    '',
  ].join('\n');

  const expected = [
    '@layer components {',
    '  .first {',
    '    color: var(--ink);',
    '  }',
    '',
    '  .second { color: var(--muted); }',
    '',
    '  /* Next rule */',
    '  .third {',
    '    color: var(--ink);',
    '  }',
    '',
    '  @media (min-width: 600px) {',
    '    .third {',
    '      color: var(--muted);',
    '    }',
    '  }',
    '',
    '  .fourth {',
    '    gap: 0;',
    '  }',
    '}',
    '',
  ].join('\n');

  const analysis = analyzeFileFormatting('src/web/src/shared/styles/blanks.css', input);
  const blankIssues = analysis.cssFormattingIssues.filter(issue => issue.rule === 'css-blank-line');
  assert.ok(blankIssues.length >= 6, `expected blank-line issues, got ${blankIssues.length}`);

  const formatted = formatFileContent('src/web/src/shared/styles/blanks.css', input);
  assert.equal(formatted, expected);
  assert.equal(formatFileContent('src/web/src/shared/styles/blanks.css', formatted), formatted);
  assert.deepEqual(analyzeFileFormatting('src/web/src/shared/styles/blanks.css', formatted).cssFormattingIssues, []);
});

test('CSS formatting normalizes double quotes to single quotes safely with escapes, url(), and comments', () => {
  const input = [
    '/* Keep "comment" quotes untouched. */',
    '.item[data-tone="primary"] {',
    '  content: "hello";',
    '  font-family: "Microsoft YaHei", sans-serif;',
    '  background-image: url("icon.svg");',
    '  --quote-escaped-double: "say \\"hi\\"";',
    '  --quote-escaped-single: "it\\\'s";',
    '  --quote-raw-single: "don\'t";',
    '  --url-data: url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>");',
    '}',
    '',
  ].join('\n');

  const expected = [
    '/* Keep "comment" quotes untouched. */',
    '.item[data-tone=\'primary\'] {',
    '  content: \'hello\';',
    '  font-family: \'Microsoft YaHei\', sans-serif;',
    '  background-image: url("icon.svg");',
    '  --quote-escaped-double: \'say "hi"\';',
    '  --quote-escaped-single: \'it\\\'s\';',
    '  --quote-raw-single: "don\'t";',
    '  --url-data: url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'/>");',
    '}',
    '',
  ].join('\n');

  const analysis = analyzeFileFormatting('src/web/src/shared/styles/quotes.css', input);
  const quoteIssues = analysis.cssFormattingIssues.filter(issue => issue.rule === 'css-double-quote');
  assert.equal(quoteIssues.length, 5);

  const formatted = formatFileContent('src/web/src/shared/styles/quotes.css', input);
  assert.equal(formatted, expected);
  assert.equal(formatFileContent('src/web/src/shared/styles/quotes.css', formatted), formatted);
  assert.deepEqual(analyzeFileFormatting('src/web/src/shared/styles/quotes.css', formatted).cssFormattingIssues, []);
});

test('CSS formatting normalizes bare 0px to 0 while exempting calc, min, max, clamp, @keyframes, and custom properties', () => {
  const input = [
    '@layer components {',
    '  .box {',
    '    --offset: 0px;',
    '    --multiline-offset:',
    '      0px 4px;',
    '    margin: 0px 4px;',
    '    border: 0px solid var(--line);',
    '    padding: 0.5px 10px 0px;',
    '    left: -0px;',
    '    width: calc(100% - 0px);',
    '    height: min(100px, 0px);',
    '    min-width: max(0px, var(--offset));',
    '    max-height: clamp(0px, var(--offset), 20px);',
    '    top: calc(var(--a, 0px) + min(0px, 8px));',
    '    content: \'0px\';',
    '    /* 0px in comment stays */',
    '    background: url(icon-0px.svg) 0px 0px no-repeat;',
    '    background-image: linear-gradient(180deg, transparent 0px, currentColor 10px);',
    '  }',
    '',
    '  @keyframes slide-in {',
    '    from {',
    '      transform: translateY(0px);',
    '      top: 0px;',
    '    }',
    '',
    '    to {',
    '      transform: translateY(12px);',
    '    }',
    '  }',
    '',
    '  @-webkit-keyframes fade-in {',
    '    0% {',
    '      margin-top: 0px;',
    '    }',
    '  }',
    '',
    '  .after-keyframes {',
    '    padding-top: 0px;',
    '  }',
    '}',
    '',
  ].join('\n');

  const expected = [
    '@layer components {',
    '  .box {',
    '    --offset: 0px;',
    '    --multiline-offset:',
    '      0px 4px;',
    '    margin: 0 4px;',
    '    border: 0 solid var(--line);',
    '    padding: 0.5px 10px 0;',
    '    left: -0px;',
    '    width: calc(100% - 0px);',
    '    height: min(100px, 0px);',
    '    min-width: max(0px, var(--offset));',
    '    max-height: clamp(0px, var(--offset), 20px);',
    '    top: calc(var(--a, 0px) + min(0px, 8px));',
    '    content: \'0px\';',
    '    /* 0px in comment stays */',
    '    background: url(icon-0px.svg) 0 0 no-repeat;',
    '    background-image: linear-gradient(180deg, transparent 0, currentColor 10px);',
    '  }',
    '',
    '  @keyframes slide-in {',
    '    from {',
    '      transform: translateY(0px);',
    '      top: 0px;',
    '    }',
    '',
    '    to {',
    '      transform: translateY(12px);',
    '    }',
    '  }',
    '',
    '  @-webkit-keyframes fade-in {',
    '    0% {',
    '      margin-top: 0px;',
    '    }',
    '  }',
    '',
    '  .after-keyframes {',
    '    padding-top: 0;',
    '  }',
    '}',
    '',
  ].join('\n');

  const analysis = analyzeFileFormatting('src/web/src/shared/styles/zero-px.css', input);
  const zeroPxIssues = analysis.cssFormattingIssues.filter(issue => issue.rule === 'css-zero-px');
  assert.equal(zeroPxIssues.length, 7);

  const formatted = formatFileContent('src/web/src/shared/styles/zero-px.css', input);
  assert.equal(formatted, expected);
  assert.equal(formatFileContent('src/web/src/shared/styles/zero-px.css', formatted), formatted);
  assert.deepEqual(analyzeFileFormatting('src/web/src/shared/styles/zero-px.css', formatted).cssFormattingIssues, []);
});

test('CSS formatting expands minified rules and remains idempotent across combined rules', () => {
  const dirty = '\uFEFF.a{margin:0px;content:"x";padding:0px;}.b{color:var(--ink);gap:0px;display:grid}\r\n';
  const once = formatFileContent('src/web/src/shared/styles/minified.css', dirty);
  const twice = formatFileContent('src/web/src/shared/styles/minified.css', once);

  assert.equal(once, [
    '.a {',
    '  margin: 0;',
    '  content: \'x\';',
    '  padding: 0;',
    '}',
    '',
    '.b {',
    '  color: var(--ink);',
    '  gap: 0;',
    '  display: grid;',
    '}',
    '',
  ].join('\n'));
  assert.equal(twice, once);

  const after = analyzeFileFormatting('src/web/src/shared/styles/minified.css', once);
  assert.deepEqual(after.hygieneIssues, []);
  assert.deepEqual(after.minifiedCssIssues, []);
  assert.deepEqual(after.cssFormattingIssues, []);
});

test('CSS formatting preserves 0px in @property, unquoted attribute selectors, and comment-separated calc()', () => {
  const input = [
    '@property --gap {',
    '  syntax: \'<length>\';',
    '  inherits: false;',
    '  initial-value: 0px;',
    '}',
    '',
    '.x[data-w=0px] { color: red; }',
    '',
    '.calc-comments {',
    '  width: calc /* c */ (0px);',
    '  height: calc/* c */(100% - 0px);',
    '  min-width: min /* c */ (0px, 12px);',
    '  padding: 0px;',
    '}',
    '',
    '.after-property {',
    '  margin-top: 0px;',
    '  grid-template-columns: [start-0px] 0px [end];',
    '}',
    '',
  ].join('\n');

  const expected = [
    '@property --gap {',
    '  syntax: \'<length>\';',
    '  inherits: false;',
    '  initial-value: 0px;',
    '}',
    '',
    '.x[data-w=0px] { color: red; }',
    '',
    '.calc-comments {',
    '  width: calc /* c */ (0px);',
    '  height: calc/* c */(100% - 0px);',
    '  min-width: min /* c */ (0px, 12px);',
    '  padding: 0;',
    '}',
    '',
    '.after-property {',
    '  margin-top: 0;',
    '  grid-template-columns: [start-0px] 0 [end];',
    '}',
    '',
  ].join('\n');

  const analysis = analyzeFileFormatting('src/web/src/shared/styles/zero-px-edges.css', input);
  const zeroPxIssues = analysis.cssFormattingIssues.filter(issue => issue.rule === 'css-zero-px');
  assert.equal(zeroPxIssues.length, 3);

  const once = formatFileContent('src/web/src/shared/styles/zero-px-edges.css', input);
  const twice = formatFileContent('src/web/src/shared/styles/zero-px-edges.css', once);
  assert.equal(once, expected);
  assert.equal(twice, once);
  assert.deepEqual(analyzeFileFormatting('src/web/src/shared/styles/zero-px-edges.css', once).cssFormattingIssues, []);
});

test('CSS formatting handles colon-tight multi-line declarations and comma continuations after closing parens', () => {
  const input = [
    '.card {',
    'color:rgb(',
    '1, 2, 3',
    ');',
    'background:linear-gradient(',
    '180deg,',
    'red,',
    'blue',
    '),',
    'radial-gradient(',
    'white,',
    'black',
    ');',
    'border-image: linear-gradient(',
    '90deg,',
    'var(--a),',
    'var(--b)',
    '),',
    'var(--surface);',
    'span:hover,',
    'a:hover {',
    'opacity: 1;',
    '}',
    'span:not(',
    '.alpha,',
    '.beta',
    ') {',
    'opacity: 0.5;',
    '}',
    '}',
    '',
  ].join('\n');

  const expected = [
    '.card {',
    '  color:rgb(',
    '    1, 2, 3',
    '  );',
    '  background:linear-gradient(',
    '    180deg,',
    '    red,',
    '    blue',
    '  ),',
    '    radial-gradient(',
    '      white,',
    '      black',
    '    );',
    '  border-image: linear-gradient(',
    '    90deg,',
    '    var(--a),',
    '    var(--b)',
    '  ),',
    '    var(--surface);',
    '  span:hover,',
    '  a:hover {',
    '    opacity: 1;',
    '  }',
    '',
    '  span:not(',
    '    .alpha,',
    '    .beta',
    '  ) {',
    '    opacity: 0.5;',
    '  }',
    '}',
    '',
  ].join('\n');

  const once = formatFileContent('src/web/src/shared/styles/multiline-decl.css', input);
  const twice = formatFileContent('src/web/src/shared/styles/multiline-decl.css', once);
  assert.equal(once, expected);
  assert.equal(twice, once);
  assert.deepEqual(analyzeFileFormatting('src/web/src/shared/styles/multiline-decl.css', once).cssFormattingIssues, []);
});
