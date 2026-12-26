import ts from 'typescript';

const PROD_TS_EXPORT_PATTERN = /^src\/(?:schema|game-data|engine|web)\/src\/.*\.ts$/;
const IDENTIFIER_TOKEN_PATTERN = /\b[A-Za-z_$][A-Za-z0-9_$]*\b/g;

const ENGINE_ANALYSIS_PREFIX = 'src/engine/src/analysis/';
const ENGINE_ANALYSIS_FOUNDATIONS = new Set(['fast-evaluator', 'artifact-rolls']);
const ENGINE_ANALYSIS_PEERS = new Set(['damage', 'optimizer', 'projection', 'reverse']);
const ENGINE_OPTIMIZER_PREFIX = 'src/engine/src/analysis/optimizer/';
const ENGINE_OPTIMIZER_ALLOWED_DAMAGE_TARGET = 'src/engine/src/analysis/damage/multiplier-diff.ts';

function analysisSubdir(path) {
  if (!path.startsWith(ENGINE_ANALYSIS_PREFIX)) return null;
  const rest = path.slice(ENGINE_ANALYSIS_PREFIX.length);
  const slashIndex = rest.indexOf('/');
  return slashIndex === -1 ? null : rest.slice(0, slashIndex);
}

function collectReachableAliases(name, aliasMap) {
  const visited = new Set([name]);
  const stack = [name];
  while (stack.length > 0) {
    const current = stack.pop();
    const nextAliases = aliasMap.get(current);
    if (!nextAliases) continue;
    for (const alias of nextAliases) {
      if (visited.has(alias)) continue;
      visited.add(alias);
      stack.push(alias);
    }
  }
  visited.delete(name);
  return visited;
}

export function isPureBarrelSource(ast) {
  return ast.statements.length > 0 && ast.statements.every(st => ts.isExportDeclaration(st));
}

export function collectDeclaredExportsFromAst(path, ast) {
  if (!PROD_TS_EXPORT_PATTERN.test(path)) return [];
  if (path.endsWith('/index.ts') && isPureBarrelSource(ast)) return [];
  const collected = [];
  for (const st of ast.statements) {
    if (!st.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if ((ts.isFunctionDeclaration(st) || ts.isInterfaceDeclaration(st)
      || ts.isTypeAliasDeclaration(st) || ts.isClassDeclaration(st)) && st.name) {
      collected.push({ path, name: st.name.text, kind: ts.SyntaxKind[st.kind] });
    } else if (ts.isVariableStatement(st)) {
      for (const decl of st.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          collected.push({ path, name: decl.name.text, kind: 'Const' });
        }
      }
    }
  }
  return collected;
}

export function stripModuleReexportsAndCollectAliases(text, ast) {
  const aliases = [];
  const ranges = [];
  for (const st of ast.statements) {
    if (!ts.isExportDeclaration(st) || !st.moduleSpecifier) continue;
    if (st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) {
        if (el.propertyName) {
          aliases.push({ original: el.propertyName.text, alias: el.name.text });
        }
      }
    }
    ranges.push({ start: st.getStart(ast), end: st.getEnd() });
  }
  if (ranges.length === 0) {
    return { effectiveText: text, aliases };
  }
  const parts = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      parts.push(text.slice(cursor, range.start));
    }
    parts.push(' '.repeat(range.end - range.start));
    cursor = range.end;
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return { effectiveText: parts.join(''), aliases };
}

export function findUnusedProductionExports({ declaredExports, fileContents, testTokenSet = new Set() }) {
  const prodTokenCount = new Map();
  const prodTokenFirstFile = new Map();
  const aliasMap = new Map();

  for (const [path, text] of fileContents.entries()) {
    let effectiveText = text;
    if (path.endsWith('.ts')) {
      const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const stripped = stripModuleReexportsAndCollectAliases(text, ast);
      effectiveText = stripped.effectiveText;
      for (const { original, alias } of stripped.aliases) {
        const set = aliasMap.get(original) ?? new Set();
        set.add(alias);
        aliasMap.set(original, set);
      }
    }
    for (const tok of new Set(effectiveText.match(IDENTIFIER_TOKEN_PATTERN) ?? [])) {
      prodTokenCount.set(tok, (prodTokenCount.get(tok) ?? 0) + 1);
      if (!prodTokenFirstFile.has(tok)) prodTokenFirstFile.set(tok, path);
    }
  }

  const blockingDeadExports = [];
  let testOnlyExportCount = 0;
  for (const ex of declaredExports) {
    const cnt = prodTokenCount.get(ex.name) ?? 0;
    if (cnt > 1 || (cnt === 1 && prodTokenFirstFile.get(ex.name) !== ex.path)) continue;
    const reachableAliases = collectReachableAliases(ex.name, aliasMap);
    if ([...reachableAliases].some(alias => (prodTokenCount.get(alias) ?? 0) > 0)) continue;
    if (testTokenSet.has(ex.name) || [...reachableAliases].some(alias => testTokenSet.has(alias))) {
      testOnlyExportCount += 1;
    } else {
      blockingDeadExports.push(ex);
    }
  }
  return { blockingDeadExports, testOnlyExportCount };
}

export function checkEngineAnalysisDependency(from, target, fail) {
  if (!from.startsWith(ENGINE_ANALYSIS_PREFIX) || /\.(test|spec)\.ts$/.test(from)) return;
  const fromSubdir = analysisSubdir(from);
  const targetSubdir = analysisSubdir(target);
  if (!fromSubdir || !targetSubdir) return;
  if (ENGINE_ANALYSIS_FOUNDATIONS.has(fromSubdir) && ENGINE_ANALYSIS_PEERS.has(targetSubdir)) {
    fail(from, `analysis foundation ${fromSubdir} cannot import peer domain ${targetSubdir} (${target})`);
    return;
  }
  if (ENGINE_ANALYSIS_PEERS.has(fromSubdir) && ENGINE_ANALYSIS_PEERS.has(targetSubdir) && fromSubdir !== targetSubdir) {
    const isAllowedException = from.startsWith(ENGINE_OPTIMIZER_PREFIX)
      && target === ENGINE_OPTIMIZER_ALLOWED_DAMAGE_TARGET;
    if (!isAllowedException) {
      fail(from, `analysis peer domain ${fromSubdir} cannot import peer domain ${targetSubdir} (${target})`);
    }
  }
}
