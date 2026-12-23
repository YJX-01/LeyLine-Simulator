import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  analyzeFileFormatting,
  formatFileContent,
  isFormattingTarget,
  MAX_CODE_LINE_LENGTH,
} from '../../tools/lib/checks/formatting.mjs';
import { REPO_ROOT, repoPath } from '../../tools/lib/shared/repo.mjs';

test('isFormattingTarget matches src, tools/{scripts,lib} .mjs, and tests/{ts,mjs} while excluding declarations and data', () => {
  assert.equal(isFormattingTarget('src/schema/src/common/version.ts'), true);
  assert.equal(isFormattingTarget('src/game-data/src/index.ts'), true);
  assert.equal(isFormattingTarget('src/engine/src/index.ts'), true);
  assert.equal(isFormattingTarget('src/web/src/App.vue'), true);
  assert.equal(isFormattingTarget('src/web/src/styles/main.css'), true);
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
