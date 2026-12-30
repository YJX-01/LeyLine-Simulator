import ts from 'typescript';
import { analyzeFileFormatting } from './formatting.mjs';

const ALLOWED_E2E_LOCAL_STORAGE_KEYS = /(?:library-preferences|inventory-density)/;
const TEST_CODENAME_PATTERN = /(?:^|[-_.])(?:p[1-5]|r[1-3]|batch\d+|refactor)(?:[-_.]|$)/i;
const TEST_TIMEOUT_CALL_NAMES = new Set(['it', 'test', 'describe']);
const TEST_TIMEOUT_MODIFIERS = new Set(['only', 'skip', 'concurrent', 'fails', 'sequential']);
const TEST_TIMEOUT_MIN_MS = 10000;
const PLAYWRIGHT_CONFIG_PATH = 'playwright.config.ts';
const PLAYWRIGHT_CONFIG_LIMITS = [
  { key: 'globalTimeout', max: 600000 },
  { key: 'timeout', max: 180000 },
];
const PLAYWRIGHT_USE_LIMITS = [
  { key: 'actionTimeout', max: 30000 },
  { key: 'navigationTimeout', max: 60000 },
];

function readStaticNumericLiteral(node) {
  if (!node) return null;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  return null;
}

function getObjectPropertyInitializer(objectLiteral, name) {
  for (const prop of objectLiteral.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const propName = ts.isIdentifier(prop.name)
      ? prop.name.text
      : ts.isStringLiteralLike(prop.name) ? prop.name.text : null;
    if (propName === name) return prop.initializer;
  }
  return undefined;
}

function checkPlaywrightTimeoutField(path, ast, objectLiteral, key, max, label, fail) {
  const initializer = getObjectPropertyInitializer(objectLiteral, key);
  if (!initializer) {
    fail(path, `playwright.config.ts must explicitly declare ${label} as a finite positive numeric literal <= ${max}ms`);
    return;
  }
  const line = ast.getLineAndCharacterOfPosition(initializer.getStart(ast)).line + 1;
  const ms = readStaticNumericLiteral(initializer);
  if (ms === null || !Number.isFinite(ms) || ms <= 0 || ms > max) {
    fail(`${path}:${line}`, `playwright.config.ts ${label} must be a finite positive numeric literal <= ${max}ms`);
  }
}

export function checkPlaywrightConfigGates(path, ast, fail) {
  if (path !== PLAYWRIGHT_CONFIG_PATH) return;
  const configObjects = [];
  function visit(node) {
    if (ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'defineConfig'
      && node.arguments[0]
      && ts.isObjectLiteralExpression(node.arguments[0])) {
      configObjects.push(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (configObjects.length === 0) {
    fail(path, 'playwright.config.ts must pass an object literal to defineConfig(...)');
    return;
  }
  for (const configObject of configObjects) {
    for (const { key, max } of PLAYWRIGHT_CONFIG_LIMITS) {
      checkPlaywrightTimeoutField(path, ast, configObject, key, max, key, fail);
    }
    const useNode = getObjectPropertyInitializer(configObject, 'use');
    if (!useNode || !ts.isObjectLiteralExpression(useNode)) {
      fail(path, 'playwright.config.ts must declare use as an object literal with actionTimeout and navigationTimeout');
      continue;
    }
    for (const { key, max } of PLAYWRIGHT_USE_LIMITS) {
      checkPlaywrightTimeoutField(path, ast, useNode, key, max, `use.${key}`, fail);
    }
  }
}

function checkE2ETestTimeoutCall(path, callNode, ast, fail) {
  const expr = callNode.expression;
  if (!ts.isPropertyAccessExpression(expr)
    || !ts.isIdentifier(expr.expression)
    || expr.expression.text !== 'test') {
    return;
  }
  const line = ast.getLineAndCharacterOfPosition(callNode.getStart(ast)).line + 1;
  if (expr.name.text === 'setTimeout') {
    const ms = readStaticNumericLiteral(callNode.arguments[0]);
    if (ms === 0) {
      fail(`${path}:${line}`, 'test.setTimeout(0) (unbounded timeout) is banned in tests/e2e');
    }
  } else if (expr.name.text === 'slow') {
    fail(`${path}:${line}`, 'test.slow() (silent 3x timeout multiplier) is banned in tests/e2e');
  }
}

function checkTestCallTimeout(path, callNode, ast, fail) {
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

export function checkTestFileGates(path, content, fail) {
  if (!path.startsWith('tests/')) return;
  const baseName = path.split('/').pop() ?? path;
  if (/-helpers\.(?:ts|mjs)$/.test(path)) {
    fail(path, '*-helpers.{ts,mjs} files are banned under tests/; place logic in a domain-named helper module');
  }
  if (TEST_CODENAME_PATTERN.test(baseName)) {
    fail(path, 'test filename must not contain phase/batch/refactor codenames (p1..p5, r1..r3, batchN, refactor)');
  }
  if (!/\.(?:ts|mjs)$/.test(path)) return;
  if (/(?<![.\w])\.references(?:[/\\'"`]|$)/.test(content)) {
    fail(path, 'tests must not depend on private .references/ files; generate legal data from @leyline/game-data');
  }
  if (/JSON\.parse\(JSON\.stringify/.test(content)) {
    fail(path, 'tests must not use JSON.parse(JSON.stringify); use structuredClone or clonePlain');
  }
  const result = analyzeFileFormatting(path, content);
  for (const issue of [...result.hygieneIssues, ...result.multiStmtIssues, ...result.longLineIssues]) {
    fail(`${path}:${issue.line}`, `[${issue.rule}] ${issue.message}`);
  }
  if (path.startsWith('tests/e2e/') && /\bpage\.screenshot\s*\(/.test(content)) {
    fail(path, 'tests/e2e must not contain debug page.screenshot() calls');
  }
}

const ENGINE_SHARED_TEST_HELPERS = new Set([
  'tests/helpers/test-fixtures.ts',
  'tests/helpers/timeline-fixtures.ts',
]);
const VITEST_IMPORT_METHODS = new Set(['mock', 'doMock', 'importActual', 'importMock']);

export function checkEngineTestImport(from, specifier, target, runtime, fail) {
  const isWebTarget = target?.startsWith('src/web/') || specifier === '@leyline/web' || specifier.startsWith('@leyline/web/');
  if (!isWebTarget) return;
  if (from.startsWith('tests/engine/')) {
    fail(from, `engine tests cannot import web code (${target ?? specifier}); test @leyline/engine directly`);
  } else if (runtime && ENGINE_SHARED_TEST_HELPERS.has(from)) {
    fail(from, `engine-shared test helper cannot have runtime import from web code (${target ?? specifier}); use import type only`);
  }
}

export function checkTestAstNode(path, node, ast, fail, resolveLocalTarget) {
  if (path.startsWith('tests/e2e/') && ts.isIdentifier(node) && node.text === 'localStorage' && !isAllowedE2ELocalStorageAccess(node)) {
    const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
    fail(`${path}:${line}`, 'domain localStorage access is banned in tests/e2e; only library-preferences, inventory-density, and localStorage.clear() are allowed');
  }
  if (path.startsWith('tests/e2e/') && ts.isCallExpression(node)) {
    checkE2ETestTimeoutCall(path, node, ast, fail);
  }
  const isUnitOrWorkflow = path.startsWith('tests/engine/') || path.startsWith('tests/workflows/');
  if (isUnitOrWorkflow && ts.isCallExpression(node)) {
    checkTestCallTimeout(path, node, ast, fail);
  }
  if ((path.startsWith('tests/engine/') || ENGINE_SHARED_TEST_HELPERS.has(path))
    && ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression)
    && node.expression.expression.text === 'vi'
    && VITEST_IMPORT_METHODS.has(node.expression.name.text)) {
    const arg = node.arguments[0];
    if (arg && ts.isStringLiteralLike(arg)) {
      const target = arg.text.startsWith('.') && resolveLocalTarget ? resolveLocalTarget(path, arg.text) : undefined;
      checkEngineTestImport(path, arg.text, target, true, fail);
    }
  }
}
