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

function countNewlinesInRange(text, start, endInclusive) {
  let count = 0;
  for (let i = start; i <= endInclusive; i++) {
    if (text[i] === '\n') count++;
  }
  return count;
}

function createCssLexState() {
  return {
    inComment: false,
    inSingle: false,
    inDouble: false,
  };
}

/**
 * Advance comment or quoted-string state at `index` when applicable.
 * Returns null for regular code characters outside comments and strings.
 */
function advanceCssLexical(text, index, state, options = undefined) {
  const ch = text[index];
  const next = text[index + 1];
  const allowDouble = options?.allowDouble ?? true;

  if (state.inComment) {
    if (ch === '*' && next === '/') {
      state.inComment = false;
      return { nextIndex: index + 1, kind: 'comment', opened: false, closed: true };
    }
    return { nextIndex: index, kind: 'comment', opened: false, closed: false };
  }
  if (state.inSingle) {
    if (ch === '\\' && next !== undefined) {
      return { nextIndex: index + 1, kind: 'single', opened: false, closed: false };
    }
    if (ch === '\'') {
      state.inSingle = false;
      return { nextIndex: index, kind: 'single', opened: false, closed: true };
    }
    return { nextIndex: index, kind: 'single', opened: false, closed: false };
  }
  if (allowDouble && state.inDouble) {
    if (ch === '\\' && next !== undefined) {
      return { nextIndex: index + 1, kind: 'double', opened: false, closed: false };
    }
    if (ch === '"') {
      state.inDouble = false;
      return { nextIndex: index, kind: 'double', opened: false, closed: true };
    }
    return { nextIndex: index, kind: 'double', opened: false, closed: false };
  }
  if (ch === '/' && next === '*') {
    state.inComment = true;
    return { nextIndex: index + 1, kind: 'comment', opened: true, closed: false };
  }
  if (ch === '\'') {
    state.inSingle = true;
    return { nextIndex: index, kind: 'single', opened: true, closed: false };
  }
  if (allowDouble && ch === '"') {
    state.inDouble = true;
    return { nextIndex: index, kind: 'double', opened: true, closed: false };
  }
  return null;
}

function stripCssCommentsAndStrings(line) {
  let out = '';
  const lexState = createCssLexState();
  for (let i = 0; i < line.length; i++) {
    const lex = advanceCssLexical(line, i, lexState);
    if (lex) {
      if (lex.closed && lex.kind === 'single') out += '\'\'';
      else if (lex.closed && lex.kind === 'double') out += '""';
      i = lex.nextIndex;
      continue;
    }
    out += line[i];
  }
  return out;
}

function splitCssTopLevel(text, delimiter) {
  const parts = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const lexState = createCssLexState();
  for (let i = 0; i < text.length; i++) {
    const lex = advanceCssLexical(text, i, lexState);
    if (lex) {
      i = lex.nextIndex;
      continue;
    }
    const ch = text[i];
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
  const lexState = createCssLexState();
  let colonIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const lex = advanceCssLexical(trimmed, i, lexState);
    if (lex) {
      i = lex.nextIndex;
      continue;
    }
    const ch = trimmed[i];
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
  const lexState = createCssLexState();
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
    const lex = advanceCssLexical(trimmed, i, lexState);
    if (lex) {
      buffer += trimmed.slice(i, lex.nextIndex + 1);
      i = lex.nextIndex;
      continue;
    }
    const ch = trimmed[i];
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

function isCssIdentChar(ch) {
  return ch !== undefined && /[a-zA-Z0-9_-]/.test(ch);
}

function isCssZeroLengthPrevBoundary(ch) {
  return ch === undefined || !/[0-9a-zA-Z_.-]/.test(ch);
}

function isCssZeroLengthNextBoundary(ch) {
  return ch === undefined || !/[a-zA-Z0-9_-]/.test(ch);
}

function scanDoubleQuotedCssString(text, startIdx) {
  let inner = '';
  let hasUnescapedSingle = false;
  for (let i = startIdx + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) {
        return null;
      }
      // Unescape \" when converting to single quotes; keep all other escapes intact.
      inner += next === '"' ? '"' : `\\${next}`;
      i++;
      continue;
    }
    if (ch === '\'') {
      hasUnescapedSingle = true;
      inner += ch;
      continue;
    }
    if (ch === '"') {
      return {
        endIdx: i,
        raw: text.slice(startIdx, i + 1),
        convertible: !hasUnescapedSingle,
        converted: `'${inner}'`,
      };
    }
    inner += ch;
  }
  return null;
}

const CSS_MATH_EXEMPT_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp']);

function processCssTokens(cssText, issues = null) {
  let out = '';
  let line = 1;
  const lexState = createCssLexState();
  let urlParenDepth = 0;
  let identBuffer = '';
  let pendingFnName = '';
  let stmtBuffer = '';
  let inCustomProp = false;
  let customPropBlockDepth = -1;
  const blockStack = [];
  let exemptBlockDepth = 0;
  const parenExemptStack = [];
  let mathParenDepth = 0;
  let bracketDepth = 0;

  const recordIssue = (issueLine, rule, message) => {
    if (issues) {
      issues.push({ line: issueLine, rule, message });
    }
  };

  for (let i = 0; i < cssText.length; i++) {
    const ch = cssText[i];
    const next = cssText[i + 1];

    const lex = advanceCssLexical(cssText, i, lexState, { allowDouble: false });
    if (lex) {
      out += cssText.slice(i, lex.nextIndex + 1);
      line += countNewlinesInRange(cssText, i, lex.nextIndex);
      if (lex.opened) {
        if (lex.kind === 'comment') {
          // Preserve the preceding ident across comments/whitespace so `calc /* c */ (0px)` stays exempted.
          if (identBuffer) {
            pendingFnName = identBuffer;
            identBuffer = '';
          }
          if (stmtBuffer && !stmtBuffer.endsWith(' ')) stmtBuffer += ' ';
        } else if (lex.kind === 'single') {
          identBuffer = '';
          pendingFnName = '';
          stmtBuffer += '\'\'';
        }
      }
      i = lex.nextIndex;
      continue;
    }

    if (ch === '"') {
      const str = scanDoubleQuotedCssString(cssText, i);
      if (!str) {
        out += ch;
        identBuffer = '';
        pendingFnName = '';
        continue;
      }
      if (urlParenDepth === 0 && str.convertible) {
        out += str.converted;
        recordIssue(line, 'css-double-quote', 'use single quotes for CSS strings and attribute values');
      } else {
        out += str.raw;
      }
      line += countNewlinesInRange(cssText, i, str.endIdx);
      i = str.endIdx;
      identBuffer = '';
      pendingFnName = '';
      stmtBuffer += '\'\'';
      continue;
    }

    if (urlParenDepth > 0) {
      out += ch;
      if (ch === '\n') line++;
      if (ch === '\\' && next !== undefined) {
        out += next;
        if (next === '\n') line++;
        i++;
      } else if (ch === '(') {
        urlParenDepth++;
      } else if (ch === ')') {
        urlParenDepth--;
      }
      continue;
    }

    if (ch === '(') {
      const rawIdent = identBuffer.toLowerCase();
      const fnName = rawIdent || pendingFnName.toLowerCase();
      identBuffer = '';
      pendingFnName = '';
      if (rawIdent === 'url') {
        urlParenDepth = 1;
      } else {
        const isExempt = CSS_MATH_EXEMPT_FUNCTIONS.has(fnName);
        parenExemptStack.push(isExempt);
        if (isExempt) mathParenDepth++;
      }
      out += ch;
      stmtBuffer += ch;
      continue;
    }

    if (ch === ')') {
      identBuffer = '';
      pendingFnName = '';
      if (parenExemptStack.length > 0 && parenExemptStack.pop()) {
        mathParenDepth--;
      }
      out += ch;
      stmtBuffer += ch;
      continue;
    }

    if (ch === '[') {
      bracketDepth++;
      identBuffer = '';
      pendingFnName = '';
      out += ch;
      stmtBuffer += ch;
      continue;
    }

    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth--;
      identBuffer = '';
      pendingFnName = '';
      out += ch;
      stmtBuffer += ch;
      continue;
    }

    if (ch === '{') {
      const header = stmtBuffer.trim();
      const isZeroPxExemptBlock = /^@(?:(?:-[a-z]+-)?keyframes|property)(?:\s|$)/i.test(header);
      blockStack.push(isZeroPxExemptBlock ? 'exempt' : 'other');
      if (isZeroPxExemptBlock) exemptBlockDepth++;
      stmtBuffer = '';
      identBuffer = '';
      pendingFnName = '';
      out += ch;
      continue;
    }

    if (ch === '}') {
      if (blockStack.length > 0) {
        const popped = blockStack.pop();
        if (popped === 'exempt') exemptBlockDepth--;
      }
      if (inCustomProp && parenExemptStack.length === 0 && blockStack.length < customPropBlockDepth) {
        inCustomProp = false;
        customPropBlockDepth = -1;
      }
      stmtBuffer = '';
      identBuffer = '';
      pendingFnName = '';
      out += ch;
      continue;
    }

    if (ch === ';') {
      if (inCustomProp && parenExemptStack.length === 0 && blockStack.length === customPropBlockDepth) {
        inCustomProp = false;
        customPropBlockDepth = -1;
      }
      stmtBuffer = '';
      identBuffer = '';
      pendingFnName = '';
      out += ch;
      continue;
    }

    if (ch === ':' && !inCustomProp && parenExemptStack.length === 0 && bracketDepth === 0 && blockStack.length > 0) {
      const propCandidate = stmtBuffer.trim();
      if (/^--[a-zA-Z0-9_-]+$/.test(propCandidate)) {
        inCustomProp = true;
        customPropBlockDepth = blockStack.length;
      }
    }

    // Check bare 0px length token (case-insensitive) outside exempted contexts.
    if (
      ch === '0'
      && (next === 'p' || next === 'P')
      && (cssText[i + 2] === 'x' || cssText[i + 2] === 'X')
      && isCssZeroLengthPrevBoundary(cssText[i - 1])
      && isCssZeroLengthNextBoundary(cssText[i + 3])
      && mathParenDepth === 0
      && exemptBlockDepth === 0
      && bracketDepth === 0
      && !inCustomProp
    ) {
      out += '0';
      recordIssue(line, 'css-zero-px', 'write bare 0px length token as 0');
      i += 2;
      identBuffer = '';
      pendingFnName = '';
      stmtBuffer += '0';
      continue;
    }

    out += ch;
    if (ch === '\n') line++;
    if (isCssIdentChar(ch)) {
      identBuffer += ch;
      pendingFnName = '';
    } else if (/\s/.test(ch)) {
      if (identBuffer) {
        pendingFnName = identBuffer;
        identBuffer = '';
      }
    } else {
      identBuffer = '';
      pendingFnName = '';
    }
    stmtBuffer += ch;
  }

  return out;
}

function isCssStructureBalanced(cssText) {
  let blockDepth = 0;
  let parenDepth = 0;
  const lexState = createCssLexState();
  for (let i = 0; i < cssText.length; i++) {
    const lex = advanceCssLexical(cssText, i, lexState);
    if (lex) {
      i = lex.nextIndex;
      continue;
    }
    const ch = cssText[i];
    if (ch === '{') {
      blockDepth++;
    } else if (ch === '}') {
      blockDepth--;
      if (blockDepth < 0) return false;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth--;
      if (parenDepth < 0) return false;
    }
  }
  return !lexState.inComment && !lexState.inSingle && !lexState.inDouble && blockDepth === 0 && parenDepth === 0;
}

function isContinuedCssDeclaration(trimmed, rawLines, startIdx, state) {
  if (/^(?:--)?[a-zA-Z*-][a-zA-Z0-9_-]*\s*:(?:\s|$)/.test(trimmed)) {
    return true;
  }
  if (!/^(?:--)?[a-zA-Z*-][a-zA-Z0-9_-]*\s*:(?!:)/.test(trimmed)) {
    return false;
  }
  // Distinguish multi-line `prop:fn(...)` declarations from nested selectors like `span:not(...) {` or `span:hover,`.
  const probe = {
    inComment: state.inComment,
    inSingle: state.inSingle,
    inDouble: state.inDouble,
  };
  let parenDepth = state.parenDepth;
  for (let idx = startIdx; idx < rawLines.length; idx++) {
    const line = idx === startIdx ? trimmed : rawLines[idx];
    for (let i = 0; i < line.length; i++) {
      const lex = advanceCssLexical(line, i, probe);
      if (lex) {
        i = lex.nextIndex;
        continue;
      }
      const ch = line[i];
      if (ch === '(') parenDepth++;
      else if (ch === ')' && parenDepth > 0) parenDepth--;
      else if (parenDepth === 0) {
        if (ch === ';') return true;
        if (ch === '{' || ch === '}') return false;
      }
    }
  }
  return false;
}

function scanCssLineStructure(trimmed, state, rawLines, startIdx) {
  let lastCodeChar = '';
  let lineHadSemicolonAtTop = false;
  let lineHadOpenBrace = false;
  let lineHadCloseBrace = false;
  const wasInComment = state.inComment;
  const wasInDecl = state.inDecl;
  const startsInParen = state.parenDepth;
  const lineStartedDecl = !wasInComment
    && !state.inSingle
    && !state.inDouble
    && !wasInDecl
    && startsInParen === 0
    && state.blockDepth > 0
    && isContinuedCssDeclaration(trimmed, rawLines, startIdx, state);

  let openedMultilineComment = false;
  for (let i = 0; i < trimmed.length; i++) {
    const lex = advanceCssLexical(trimmed, i, state);
    if (lex) {
      if (lex.opened && lex.kind === 'comment') {
        openedMultilineComment = true;
      } else if (lex.opened && (lex.kind === 'single' || lex.kind === 'double')) {
        lastCodeChar = trimmed[i];
      }
      i = lex.nextIndex;
      continue;
    }
    const ch = trimmed[i];
    if (ch === '(') {
      state.parenDepth++;
    } else if (ch === ')' && state.parenDepth > 0) {
      state.parenDepth--;
    } else if (ch === '{') {
      state.blockDepth++;
      lineHadOpenBrace = true;
    } else if (ch === '}' && state.blockDepth > 0) {
      state.blockDepth--;
      lineHadCloseBrace = true;
    } else if (ch === ';' && state.parenDepth === 0) {
      lineHadSemicolonAtTop = true;
    }
    if (!/\s/.test(ch)) {
      lastCodeChar = ch;
    }
  }

  if (lineHadCloseBrace || lineHadOpenBrace) {
    state.inDecl = false;
    state.declContExtra = 0;
  } else if (lineStartedDecl) {
    if (lineHadSemicolonAtTop && state.parenDepth === 0) {
      state.inDecl = false;
      state.declContExtra = 0;
    } else {
      state.inDecl = true;
      state.declContExtra = state.parenDepth > 0 ? 0 : 2;
    }
  } else if (wasInDecl) {
    if (lineHadSemicolonAtTop && state.parenDepth === 0) {
      state.inDecl = false;
      state.declContExtra = 0;
    } else if (state.parenDepth === 0) {
      state.declContExtra = 2;
    }
  }

  return { lastCodeChar, openedMultilineComment: openedMultilineComment && state.inComment };
}

function processCssLayout(cssText, issues = null) {
  if (!isCssStructureBalanced(cssText)) {
    return cssText;
  }
  const hasTrailingNewline = cssText.endsWith('\n');
  const rawLines = hasTrailingNewline ? cssText.slice(0, -1).split('\n') : cssText.split('\n');
  const out = [];
  const state = {
    blockDepth: 0,
    parenDepth: 0,
    inComment: false,
    inSingle: false,
    inDouble: false,
    inDecl: false,
    declContExtra: 0,
  };
  let commentBaseIndent = 0;
  let prevNonBlankKind = 'none';
  let pendingBlankLines = 0;

  const recordIssue = (issueLine, rule, message) => {
    if (issues) {
      issues.push({ line: issueLine, rule, message });
    }
  };

  for (let idx = 0; idx < rawLines.length; idx++) {
    const rawLine = rawLines[idx];
    const lineNum = idx + 1;
    const trimmed = rawLine.trim();

    if (trimmed === '') {
      if (state.inComment || state.inSingle || state.inDouble) {
        out.push(state.inComment ? '' : rawLine);
      } else {
        pendingBlankLines++;
      }
      continue;
    }

    if (!state.inComment && !state.inSingle && !state.inDouble) {
      let desiredBlanks = Math.min(pendingBlankLines, 1);
      if (prevNonBlankKind === 'none') {
        desiredBlanks = Math.min(pendingBlankLines, 1);
      } else if (trimmed.startsWith('}')) {
        desiredBlanks = 0;
      } else if (prevNonBlankKind === 'open') {
        desiredBlanks = 0;
      } else if (prevNonBlankKind === 'close') {
        desiredBlanks = 1;
      }

      if (desiredBlanks !== pendingBlankLines) {
        if (pendingBlankLines >= 2) {
          recordIssue(lineNum, 'css-blank-line', 'collapse consecutive blank lines to at most one');
        } else if (trimmed.startsWith('}') && pendingBlankLines > 0) {
          recordIssue(lineNum, 'css-blank-line', 'remove trailing blank line before }');
        } else if (prevNonBlankKind === 'open' && pendingBlankLines > 0) {
          recordIssue(lineNum, 'css-blank-line', 'remove leading blank line after {');
        } else if (prevNonBlankKind === 'close' && desiredBlanks === 1 && pendingBlankLines === 0) {
          recordIssue(lineNum, 'css-blank-line', 'add a blank line after } before the next rule, at-rule, or comment');
        }
      }
      for (let b = 0; b < desiredBlanks; b++) {
        out.push('');
      }
      pendingBlankLines = 0;
    }

    let formattedLine = rawLine;
    let currentLineIndent = rawLine.match(/^[ \t]*/)?.[0].length ?? 0;

    if (state.inComment) {
      if (trimmed.startsWith('*')) {
        const expectedIndent = commentBaseIndent + 1;
        const expectedPrefix = ' '.repeat(expectedIndent);
        const actualPrefix = rawLine.match(/^[ \t]*/)?.[0] ?? '';
        formattedLine = `${expectedPrefix}${trimmed}`;
        currentLineIndent = expectedIndent;
        if (actualPrefix !== expectedPrefix) {
          recordIssue(
            lineNum,
            'css-indent',
            `align multi-line comment continuation to ${expectedIndent} spaces (got ${actualPrefix.length})`,
          );
        }
      }
    } else if (!state.inSingle && !state.inDouble) {
      const effectiveBlockDepth = trimmed.startsWith('}') ? Math.max(0, state.blockDepth - 1) : state.blockDepth;
      const effectiveParenDepth = trimmed.startsWith(')') ? Math.max(0, state.parenDepth - 1) : state.parenDepth;
      const extraIndent = trimmed.startsWith('}')
        ? 0
        : (state.inDecl ? state.declContExtra : 0) + effectiveParenDepth * 2;
      const expectedIndent = effectiveBlockDepth * 2 + extraIndent;
      const expectedPrefix = ' '.repeat(expectedIndent);
      const actualPrefix = rawLine.match(/^[ \t]*/)?.[0] ?? '';
      formattedLine = `${expectedPrefix}${trimmed}`;
      currentLineIndent = expectedIndent;
      if (actualPrefix !== expectedPrefix) {
        recordIssue(
          lineNum,
          'css-indent',
          `expected ${expectedIndent} spaces of indentation (got ${actualPrefix.length})`,
        );
      }
    }

    out.push(formattedLine);
    const { lastCodeChar, openedMultilineComment } = scanCssLineStructure(trimmed, state, rawLines, idx);
    if (openedMultilineComment) {
      commentBaseIndent = currentLineIndent;
    }
    if (!state.inComment && !state.inSingle && !state.inDouble) {
      if (lastCodeChar === '{') prevNonBlankKind = 'open';
      else if (lastCodeChar === '}') prevNonBlankKind = 'close';
      else prevNonBlankKind = 'other';
    }
  }

  return hasTrailingNewline ? `${out.join('\n')}\n` : out.join('\n');
}

function formatCssContent(cssText) {
  const expanded = expandMinifiedCssBlock(cssText);
  const tokenized = processCssTokens(expanded);
  return processCssLayout(tokenized);
}

function analyzeCssFormatting(cssText, cssFormattingIssues) {
  // Normalize CRLF -> LF for consistent parsing without shifting line numbers.
  const lfText = cssText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  processCssTokens(lfText, cssFormattingIssues);
  processCssLayout(lfText, cssFormattingIssues);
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
  const cssFormattingIssues = [];
  const multiStmtIssues = [];
  const longLineIssues = [];
  const lineMetrics = { linesOver160: 0, linesOver200: 0, linesOver220: 0 };
  const { normalized, hygieneIssues } = collectHygieneIssues(rawContent);

  if (relPath.endsWith('.css')) {
    analyzeCssSegment(normalized, 0, minifiedCssIssues);
    analyzeCssFormatting(normalized, cssFormattingIssues);
  } else if (relPath.endsWith('.ts')) {
    analyzeScriptSegment(relPath, normalized, 0, multiStmtIssues, longLineIssues, lineMetrics, ts.ScriptKind.TS);
  } else if (relPath.endsWith('.mjs')) {
    analyzeScriptSegment(relPath, normalized, 0, multiStmtIssues, longLineIssues, lineMetrics, ts.ScriptKind.JS);
  } else if (relPath.endsWith('.vue')) {
    for (const match of normalized.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesInRange(normalized, 0, openEnd - 1);
      // Full CSS token/layout checks apply exclusively to standalone .css files under src/web/src/shared/styles/.
      analyzeCssSegment(match[1], baseLine, minifiedCssIssues);
    }
    for (const match of normalized.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      const openEnd = match.index + match[0].indexOf('>') + 1;
      const baseLine = countNewlinesInRange(normalized, 0, openEnd - 1);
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
    cssFormattingIssues,
    multiStmtIssues,
    longLineIssues,
    metrics: {
      hygieneViolations: hygieneIssues.length,
      minifiedCssLines: minifiedCssIssues.length,
      cssFormattingViolations: cssFormattingIssues.length,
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
  // 3. Expand minified CSS rule blocks and format .css files deterministically.
  if (relPath.endsWith('.css')) {
    content = formatCssContent(content);
  } else if (relPath.endsWith('.vue')) {
    // Keep Vue <style> handling aligned with analyzeFileFormatting: expand minified blocks only;
    // full CSS token/layout formatting targets standalone .css files under src/web/src/shared/styles/.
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
