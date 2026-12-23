import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const portable = path => relative(root, path).replaceAll('\\', '/');

export const SOURCE_DIRS = [
  'src/schema/src',
  'src/game-data/src',
  'src/engine/src',
  'src/web/src',
  'tests',
];

export const MAX_CODE_LINE_LENGTH = 220;

export function isFormattingTarget(relPath) {
  if (relPath.endsWith('.d.ts')) return false;
  return /^src\/(?:schema|game-data|engine|web)\/src\/.*\.(?:ts|vue|css)$/.test(relPath)
    || /^tests\/.*\.(?:ts|mjs)$/.test(relPath);
}

function isSupportedExplicitFile(relPath) {
  return /\.(?:ts|mjs|vue|css)$/.test(relPath) && !relPath.endsWith('.d.ts');
}

function walkFiles(relDir) {
  const absDir = resolve(root, relDir);
  if (!existsSync(absDir)) return [];
  return readdirSync(absDir, { withFileTypes: true }).flatMap(entry => {
    const childRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) return walkFiles(childRel);
    return isFormattingTarget(childRel) ? [childRel] : [];
  });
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
  if (!trimmed) return '';
  if (trimmed.startsWith('/*')) return trimmed;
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
  if (countCssDeclarationsOnLine(line) < 3) return [line];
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
    const decls = splitCssTopLevel(rawBody, ';');
    for (const part of decls) {
      const normalized = normalizeCssDeclaration(part);
      if (!normalized) continue;
      if (normalized.startsWith('/*')) {
        out.push(`${indentOf(depth)}${normalized}`);
      } else {
        out.push(`${indentOf(depth)}${normalized.endsWith(';') ? normalized : `${normalized};`}`);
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
      if (body) flushDeclarations(body);
      if (depth > 0) depth--;
      out.push(`${indentOf(depth)}}`);
      continue;
    }
    buffer += ch;
  }

  const tail = buffer.trim();
  if (tail) out.push(`${indentOf(depth)}${tail}`);
  // Bail out if braces were unbalanced so we never corrupt CSS syntax.
  if (depth !== 0) return [line];
  return out;
}

function expandMinifiedCssBlock(cssText) {
  const lines = cssText.split('\n');
  const expanded = [];
  let changed = false;
  for (const line of lines) {
    const replacement = expandMinifiedCssLine(line);
    if (replacement.length !== 1 || replacement[0] !== line) changed = true;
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
  const codeOnly = stripJsStringLiterals(line);
  if (codeOnly.length <= 160) return true;
  return false;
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

function analyzeScriptSegment(filePath, scriptText, baseLine, multiStmtIssues, longLineIssues, lineMetrics) {
  const scriptKind = filePath.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const ast = ts.createSourceFile(filePath, scriptText, ts.ScriptTarget.Latest, true, scriptKind);

  function checkStatementList(statements) {
    const byLine = new Map();
    for (const stmt of statements) {
      if (ts.isEmptyStatement(stmt)) continue;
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

export function analyzeFileFormatting(relPath, rawContent) {
  const hygieneIssues = [];
  const minifiedCssIssues = [];
  const multiStmtIssues = [];
  const longLineIssues = [];
  const lineMetrics = { linesOver160: 0, linesOver200: 0, linesOver220: 0 };

  if (rawContent.startsWith('\uFEFF')) {
    hygieneIssues.push({ line: 1, rule: 'utf8-bom', message: 'remove UTF-8 BOM' });
  }
  const normalized = rawContent.startsWith('\uFEFF') ? rawContent.slice(1) : rawContent;
  const rawLines = normalized.split('\n');
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (line.includes('\r')) {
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
      hygieneIssues.push({ line: rawLines.length, rule: 'extra-final-newline', message: 'keep exactly one trailing newline' });
    }
  }

  if (relPath.endsWith('.css')) {
    analyzeCssSegment(normalized, 0, minifiedCssIssues);
  } else if (relPath.endsWith('.ts') || relPath.endsWith('.mjs')) {
    analyzeScriptSegment(relPath, normalized, 0, multiStmtIssues, longLineIssues, lineMetrics);
  } else if (relPath.endsWith('.vue')) {
    for (const match of normalized.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesBefore(normalized, openEnd);
      analyzeCssSegment(match[1], baseLine, minifiedCssIssues);
    }
    for (const match of normalized.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesBefore(normalized, openEnd);
      analyzeScriptSegment(relPath, match[1], baseLine, multiStmtIssues, longLineIssues, lineMetrics);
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
  if (content.startsWith('\uFEFF')) content = content.slice(1);
  // 2. Normalize CRLF/CR -> LF.
  content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // 3. Expand minified CSS rule blocks safely.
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

function getChangedFiles() {
  const output = execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
  });
  const files = new Set();
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const status = rawLine.slice(0, 2);
    if (status.includes('D')) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop().trim();
    }
    if (filePart.startsWith('"') && filePart.endsWith('"')) {
      filePart = filePart.slice(1, -1);
    }
    const rel = filePart.replaceAll('\\', '/');
    if (isFormattingTarget(rel) && existsSync(resolve(root, rel))) {
      files.add(rel);
    }
  }
  return [...files].sort();
}

function resolveTargetFiles(args) {
  const positional = [];
  let afterSeparator = false;
  for (const arg of args) {
    if (arg === '--') {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && arg.startsWith('--')) continue;
    positional.push(arg);
  }
  if (positional.length > 0) {
    const resolved = [];
    for (const item of positional) {
      const abs = resolve(process.cwd(), item);
      if (!existsSync(abs)) {
        console.error(`${item}: file not found`);
        process.exitCode = 1;
        continue;
      }
      const rel = portable(abs);
      if (isSupportedExplicitFile(rel)) resolved.push(rel);
    }
    return [...new Set(resolved)].sort();
  }
  if (args.includes('--changed')) return getChangedFiles();
  return SOURCE_DIRS.flatMap(dir => walkFiles(dir)).sort();
}

function runCli() {
  const args = process.argv.slice(2);
  const writeMode = args.includes('--write') && !args.includes('--check');
  const targetFiles = resolveTargetFiles(args);

  if (writeMode) {
    let changedCount = 0;
    for (const relPath of targetFiles) {
      const absPath = resolve(root, relPath);
      const before = readFileSync(absPath, 'utf8');
      const after = formatFileContent(relPath, before);
      if (after !== before) {
        writeFileSync(absPath, after, 'utf8');
        changedCount++;
        console.log(`formatted ${relPath}`);
      }
    }
    console.log(`Format --write finished (${changedCount}/${targetFiles.length} files updated).`);
    return;
  }

  let issueCount = 0;
  const totals = {
    hygieneViolations: 0,
    minifiedCssLines: 0,
    packedMultiStmtLines: 0,
    packedLongLines: 0,
    linesOver160: 0,
    linesOver200: 0,
    linesOver220: 0,
  };
  for (const relPath of targetFiles) {
    const content = readFileSync(resolve(root, relPath), 'utf8');
    const result = analyzeFileFormatting(relPath, content);
    totals.hygieneViolations += result.metrics.hygieneViolations;
    totals.minifiedCssLines += result.metrics.minifiedCssLines;
    totals.packedMultiStmtLines += result.metrics.packedMultiStmtLines;
    totals.packedLongLines += result.longLineIssues.length;
    totals.linesOver160 += result.metrics.linesOver160;
    totals.linesOver200 += result.metrics.linesOver200;
    totals.linesOver220 += result.metrics.linesOver220;

    const allIssues = [
      ...result.hygieneIssues,
      ...result.minifiedCssIssues,
      ...result.multiStmtIssues,
      ...result.longLineIssues,
    ].sort((a, b) => a.line - b.line);

    for (const issue of allIssues) {
      console.error(`${relPath}:${issue.line}: [${issue.rule}] ${issue.message}`);
      issueCount++;
    }
  }

  if (issueCount > 0) {
    console.error(
      `Format check failed (${issueCount} issues across ${targetFiles.length} files: `
      + `hygiene=${totals.hygieneViolations}, minifiedCss=${totals.minifiedCssLines}, `
      + `multiStmt=${totals.packedMultiStmtLines}, longLines>${MAX_CODE_LINE_LENGTH}=${totals.packedLongLines}, `
      + `over160=${totals.linesOver160}, over200=${totals.linesOver200}).`,
    );
    process.exitCode = 1;
  } else {
    console.log(`Format check passed (${targetFiles.length} files, over160=${totals.linesOver160}, over200=${totals.linesOver200}).`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runCli();
