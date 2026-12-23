import ts from 'typescript';
import { REPO_ROOT, repoPath, walkFiles } from '../shared/repo.mjs';

export const SOURCE_DIRS = [
  'src/schema/src',
  'src/game-data/src',
  'src/engine/src',
  'src/web/src',
  'tools/scripts',
  'tools/lib',
  'tests',
];

export const MAX_CODE_LINE_LENGTH = 220;

export function isFormattingTarget(relPath) {
  const normalized = relPath.replaceAll('\\', '/');
  if (normalized.endsWith('.d.ts') || normalized.endsWith('.d.mts')) return false;
  return /^src\/(?:schema|game-data|engine|web)\/src\/.*\.(?:ts|vue|css)$/.test(normalized)
    || /^tools\/(?:scripts|lib)\/.*\.mjs$/.test(normalized)
    || /^tests\/.*\.(?:ts|mjs)$/.test(normalized);
}

export function isSupportedExplicitFile(relPath) {
  const normalized = relPath.replaceAll('\\', '/');
  if (normalized.endsWith('.d.ts') || normalized.endsWith('.d.mts')) return false;
  return /\.(?:ts|vue|css|mjs)$/.test(normalized);
}

export function collectFormattingTargets(dirs = SOURCE_DIRS) {
  const files = dirs.flatMap(dir => walkFiles(repoPath(dir), {
    relativeTo: REPO_ROOT,
    filter: relPath => isFormattingTarget(relPath),
  }));
  return [...new Set(files)].sort();
}

function countNewlinesBefore(text, index) {
  let count = 0;
  for (let i = 0; i < index; i++) {
    if (text[i] === '\n') count++;
  }
  return count;
}

function stripCssCommentsAndStrings(line) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') {
        i++;
      } else if (ch === '\'') {
        inSingle = false;
        out += '\'\'';
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i++;
      } else if (ch === '"') {
        inDouble = false;
        out += '""';
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '\'') {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    out += ch;
  }
  return out;
}

function splitCssTopLevel(text, delimiter) {
  const parts = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') i++;
      else if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '\'') {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    else if (ch === delimiter && parenDepth === 0 && bracketDepth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function countCssDeclarationsOnLine(line) {
  const sanitized = stripCssCommentsAndStrings(line);
  let maxDecls = 0;
  let inBlockStart = -1;
  let depth = 0;
  for (let i = 0; i < sanitized.length; i++) {
    const ch = sanitized[i];
    if (ch === '{') {
      depth++;
      inBlockStart = i + 1;
    } else if (ch === '}') {
      if (depth > 0 && inBlockStart !== -1) {
        const body = sanitized.slice(inBlockStart, i);
        const decls = splitCssTopLevel(body, ';')
          .map(part => part.trim())
          .filter(part => part.includes(':'));
        if (decls.length > maxDecls) maxDecls = decls.length;
      }
      if (depth > 0) depth--;
      inBlockStart = -1;
    }
  }
  return maxDecls;
}

function normalizeCssDeclaration(rawDecl) {
  const trimmed = rawDecl.trim();
  if (!trimmed || trimmed.startsWith('/*')) return trimmed;
  let parenDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let colonIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inSingle) {
      if (ch === '\\') i++;
      else if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '\'') {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === ':' && parenDepth === 0) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return trimmed;
  const prop = trimmed.slice(0, colonIdx).trim();
  const value = trimmed.slice(colonIdx + 1).trim();
  if (!/^(?:--)?[a-zA-Z*-][a-zA-Z0-9_-]*$/.test(prop) || !value) return trimmed;
  return `${prop}: ${value}`;
}

function expandMinifiedCssLine(line) {
  if (countCssDeclarationsOnLine(line) < 3) {
    return [line];
  }
  const leadingIndent = line.match(/^[ \t]*/)?.[0] ?? '';
  const trimmed = line.trim();
  const out = [];
  const indentUnit = '  ';
  let depth = 0;
  let buffer = '';
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  let parenDepth = 0;

  const indentOf = level => `${leadingIndent}${indentUnit.repeat(level)}`;
  const flushDeclarations = rawBody => {
    for (const part of splitCssTopLevel(rawBody, ';')) {
      const normalized = normalizeCssDeclaration(part);
      if (!normalized) {
        continue;
      }
      if (normalized.startsWith('/*')) {
        out.push(`${indentOf(depth)}${normalized}`);
      } else {
        const decl = normalized.endsWith(';') ? normalized : `${normalized};`;
        out.push(`${indentOf(depth)}${decl}`);
      }
    }
  };

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const next = trimmed[i + 1];
    if (inComment) {
      buffer += ch;
      if (ch === '*' && next === '/') {
        buffer += next;
        i++;
        inComment = false;
      }
      continue;
    }
    if (inSingle) {
      buffer += ch;
      if (ch === '\\' && next !== undefined) {
        buffer += next;
        i++;
      } else if (ch === '\'') {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      buffer += ch;
      if (ch === '\\' && next !== undefined) {
        buffer += next;
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      buffer += '/*';
      i++;
      inComment = true;
      continue;
    }
    if (ch === '\'') {
      buffer += ch;
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      buffer += ch;
      inDouble = true;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      buffer += ch;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--;
      buffer += ch;
      continue;
    }
    if (ch === '{' && parenDepth === 0) {
      const selector = buffer.trim().replace(/\s*,\s*/g, ', ');
      buffer = '';
      out.push(`${indentOf(depth)}${selector} {`);
      depth++;
      continue;
    }
    if (ch === '}' && parenDepth === 0) {
      const body = buffer.trim();
      buffer = '';
      if (body) {
        flushDeclarations(body);
      }
      if (depth > 0) {
        depth--;
      }
      out.push(`${indentOf(depth)}}`);
      continue;
    }
    buffer += ch;
  }

  const tail = buffer.trim();
  if (tail) {
    out.push(`${indentOf(depth)}${tail}`);
  }
  // Bail out if braces were unbalanced so we never corrupt CSS syntax.
  if (depth !== 0) {
    return [line];
  }
  return out;
}

function expandMinifiedCssBlock(cssText) {
  const lines = cssText.split('\n');
  const expanded = [];
  let changed = false;
  for (const line of lines) {
    const replacement = expandMinifiedCssLine(line);
    if (replacement.length !== 1 || replacement[0] !== line) {
      changed = true;
    }
    expanded.push(...replacement);
  }
  return changed ? expanded.join('\n') : cssText;
}

function stripJsStringLiterals(line) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inSingle) {
      if (ch === '\\') i++;
      else if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') i++;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '\'') {
      inSingle = true;
      out += '\'\'';
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += '""';
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      out += '``';
      continue;
    }
    out += ch;
  }
  return out;
}

function isExemptLongLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('*/')) {
    return true;
  }
  if (/^(?:import|export\s+(?:type\s+)?\{)/.test(trimmed)) return true;
  if (/^export\s+[\w\s*,]+\s+from\s+['"]/.test(trimmed)) return true;
  // Exempt lines whose length comes primarily from string/template literals (e.g. SVG paths, URLs, copy).
  return stripJsStringLiterals(line).length <= 160;
}

function analyzeCssSegment(cssText, baseLine, minifiedCssIssues) {
  const lines = cssText.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const declCount = countCssDeclarationsOnLine(lines[idx]);
    if (declCount >= 3) {
      minifiedCssIssues.push({
        line: baseLine + idx + 1,
        rule: 'minified-css',
        message: `single-line CSS rule block has ${declCount} declarations; expand to multi-line 2-space style`,
      });
    }
  }
}

function analyzeScriptSegment(
  filePath,
  scriptText,
  baseLine,
  multiStmtIssues,
  longLineIssues,
  lineMetrics,
  scriptKind = ts.ScriptKind.TS,
) {
  const ast = ts.createSourceFile(filePath, scriptText, ts.ScriptTarget.Latest, true, scriptKind);

  function checkStatementList(statements) {
    const byLine = new Map();
    for (const stmt of statements) {
      if (ts.isEmptyStatement(stmt)) {
        continue;
      }
      const lineIdx = ast.getLineAndCharacterOfPosition(stmt.getStart(ast)).line;
      byLine.set(lineIdx, (byLine.get(lineIdx) ?? 0) + 1);
    }
    for (const [lineIdx, count] of byLine.entries()) {
      if (count >= 2) {
        multiStmtIssues.push({
          line: baseLine + lineIdx + 1,
          rule: 'packed-multi-stmt',
          message: `${count} statements packed onto one line; place each statement on its own line`,
        });
      }
    }
  }

  function visit(node) {
    if (
      ts.isSourceFile(node)
      || ts.isBlock(node)
      || ts.isCaseClause(node)
      || ts.isDefaultClause(node)
      || ts.isModuleBlock(node)
    ) {
      checkStatementList(node.statements);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);

  const lines = scriptText.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    if (line.length > 160) lineMetrics.linesOver160++;
    if (line.length > 200) lineMetrics.linesOver200++;
    if (line.length > 220) lineMetrics.linesOver220++;
    if (line.length > MAX_CODE_LINE_LENGTH && !isExemptLongLine(line)) {
      longLineIssues.push({
        line: baseLine + idx + 1,
        rule: 'packed-long-line',
        message: `code line exceeds ${MAX_CODE_LINE_LENGTH} chars (${line.length}); avoid single-line object/expression packing`,
      });
    }
  }
}

function collectHygieneIssues(rawContent) {
  const hygieneIssues = [];
  if (rawContent.startsWith('\uFEFF')) {
    hygieneIssues.push({ line: 1, rule: 'utf8-bom', message: 'remove UTF-8 BOM' });
  }
  const normalized = rawContent.startsWith('\uFEFF') ? rawContent.slice(1) : rawContent;
  const rawLines = normalized.split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    if (rawLines[i].includes('\r')) {
      hygieneIssues.push({ line: i + 1, rule: 'crlf', message: 'use LF line endings instead of CRLF' });
      break;
    }
  }
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].replace(/\r$/, '');
    if (/[ \t]+$/.test(line)) {
      hygieneIssues.push({ line: i + 1, rule: 'trailing-whitespace', message: 'remove trailing whitespace' });
    }
  }
  if (normalized.length > 0) {
    if (!normalized.endsWith('\n')) {
      hygieneIssues.push({ line: rawLines.length, rule: 'final-newline', message: 'add a single trailing newline' });
    } else if (normalized.endsWith('\n\n') || normalized.endsWith('\r\n\r\n')) {
      hygieneIssues.push({
        line: rawLines.length,
        rule: 'extra-final-newline',
        message: 'keep exactly one trailing newline',
      });
    }
  }
  return { normalized, hygieneIssues };
}

export function analyzeFileFormatting(relPath, rawContent) {
  const minifiedCssIssues = [];
  const multiStmtIssues = [];
  const longLineIssues = [];
  const lineMetrics = { linesOver160: 0, linesOver200: 0, linesOver220: 0 };
  const { normalized, hygieneIssues } = collectHygieneIssues(rawContent);

  if (relPath.endsWith('.css')) {
    analyzeCssSegment(normalized, 0, minifiedCssIssues);
  } else if (relPath.endsWith('.ts')) {
    analyzeScriptSegment(relPath, normalized, 0, multiStmtIssues, longLineIssues, lineMetrics, ts.ScriptKind.TS);
  } else if (relPath.endsWith('.mjs')) {
    analyzeScriptSegment(relPath, normalized, 0, multiStmtIssues, longLineIssues, lineMetrics, ts.ScriptKind.JS);
  } else if (relPath.endsWith('.vue')) {
    for (const match of normalized.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesBefore(normalized, openEnd);
      analyzeCssSegment(match[1], baseLine, minifiedCssIssues);
    }
    for (const match of normalized.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesBefore(normalized, openEnd);
      analyzeScriptSegment(
        relPath,
        match[1],
        baseLine,
        multiStmtIssues,
        longLineIssues,
        lineMetrics,
        ts.ScriptKind.TS,
      );
    }
  }

  return {
    hygieneIssues,
    minifiedCssIssues,
    multiStmtIssues,
    longLineIssues,
    metrics: {
      hygieneViolations: hygieneIssues.length,
      minifiedCssLines: minifiedCssIssues.length,
      packedMultiStmtLines: multiStmtIssues.length,
      linesOver160: lineMetrics.linesOver160,
      linesOver200: lineMetrics.linesOver200,
      linesOver220: lineMetrics.linesOver220,
    },
  };
}

export function formatFileContent(relPath, rawContent) {
  let content = rawContent;
  // 1. Strip UTF-8 BOM.
  if (content.startsWith('\uFEFF')) {
    content = content.slice(1);
  }
  // 2. Normalize CRLF/CR -> LF.
  content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // 3. Expand minified CSS rule blocks safely (CSS and Vue style blocks only).
  if (relPath.endsWith('.css')) {
    content = expandMinifiedCssBlock(content);
  } else if (relPath.endsWith('.vue')) {
    content = content.replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/g,
      (_, open, body, close) => `${open}${expandMinifiedCssBlock(body)}${close}`,
    );
  }
  // 4. Strip trailing spaces/tabs on every line.
  content = content.split('\n').map(line => line.replace(/[ \t]+$/, '')).join('\n');
  // 5. Enforce exactly one final newline for non-empty files.
  if (content.length > 0) {
    content = `${content.replace(/\n+$/, '')}\n`;
  }
  return content;
}
