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
    ['src/web/src/app/WorkspaceSidebar.vue', 'src/web/src/shared/ui/GameIcon.vue'],
    ['src/web/src/workers/analysis.worker.ts', 'src/web/src/features/analysis/visualization.ts'],
    ['src/web/src/features/account/AccountLibrary.vue', 'src/web/src/features/account/import/MonaImport.vue'],
    ['src/web/src/features/analysis/DamageAnalysis.vue', 'src/web/src/entities/project/analysis/types.ts'],
    ['src/web/src/entities/project/timeline/hit-diagnosis.ts', 'src/web/src/entities/combat/index.ts'],
    ['src/web/src/entities/project/teams/TeamCard.vue', 'src/web/src/entities/account/model/team-members.ts'],
    ['src/web/src/entities/account/model/calculator-snapshot.ts', 'src/web/src/entities/combat/project/hydration.ts'],
    ['src/web/src/entities/combat/ui/CalculatorDamageCard.vue', 'src/web/src/shared/ui/GameIcon.vue'],
    ['src/web/src/shared/ui/GameIcon.vue', 'src/web/src/shared/lib/character-info.ts'],
    ['src/web/src/shared/ui/ToastViewport.vue', 'src/web/src/shared/platform/local-storage.ts'],
    ['src/web/src/shared/charts/EChartCanvas.vue', 'src/web/src/shared/platform/local-storage.ts'],
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/shared/lib/storage-key.ts'],
  ];
  assert.deepEqual(collectRuleIssues(checkWebLayerDirection, allowed), []);

  const rejectedApp = [
    ['src/web/src/features/reverse/DamageReverse.vue', 'src/web/src/app/WorkspaceShell.vue'],
    ['src/web/src/entities/project/teams/TeamCard.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/entities/account/artifacts/ArtifactSummary.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/entities/combat/ui/CalculatorDamageCard.vue', 'src/web/src/app/routes.ts'],
    ['src/web/src/shared/ui/GameIcon.vue', 'src/web/src/app/WorkspaceSidebar.vue'],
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
    ['src/web/src/shared/ui/Card.vue', 'src/web/src/entities/combat/index.ts'],
    ['src/web/src/shared/lib/helper.ts', 'src/web/src/entities/account/model/account.ts'],
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/entities/project/stores/timeline-storage.ts'],
    ['src/web/src/shared/charts/EChartCanvas.vue', 'src/web/src/features/analysis/chart.ts'],
  ];
  const fromSharedIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromShared);
  assert.equal(fromSharedIssues.length, rejectedFromShared.length);
  assert.ok(fromSharedIssues.every(issue => issue.message.includes('shared/ cannot import from higher layers')));

  const rejectedFromPlatform = [
    ['src/web/src/shared/platform/local-storage.ts', 'src/web/src/shared/ui/GameIcon.vue'],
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
    ['src/web/src/shared/lib/character-info.ts', 'src/web/src/shared/ui/GameIcon.vue'],
    ['src/web/src/shared/lib/formula-tree.ts', 'src/web/src/shared/charts/EChartCanvas.vue'],
    ['src/web/src/shared/lib/workbench-labels.ts', 'src/web/src/shared/platform/local-storage.ts'],
  ];
  const fromLibIssues = collectRuleIssues(checkWebLayerDirection, rejectedFromLib);
  assert.equal(fromLibIssues.length, rejectedFromLib.length);
  assert.ok(fromLibIssues.every(issue => issue.message.includes('shared/lib/ cannot import')));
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
