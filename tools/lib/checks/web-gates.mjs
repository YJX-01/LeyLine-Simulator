import ts from 'typescript';

const WEB_SRC_PREFIX = 'src/web/src/';
const WEB_APP_PREFIX = 'src/web/src/app/';
const WEB_WORKERS_PREFIX = 'src/web/src/workers/';
const WEB_SHARED_PREFIX = 'src/web/src/shared/';
const WEB_SHARED_LIB_PREFIX = 'src/web/src/shared/lib/';
const WEB_SHARED_PLATFORM_PREFIX = 'src/web/src/shared/platform/';
const WEB_SHARED_LIB_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/shared\/(?:ui|charts|platform)\//;
const WEB_SHARED_PLATFORM_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/shared\/(?:ui|charts)\//;
const WEB_ENTITIES_COMBAT_PREFIX = 'src/web/src/entities/combat/';
const WEB_ENTITIES_ACCOUNT_PREFIX = 'src/web/src/entities/account/';
const WEB_ENTITIES_PROJECT_PREFIX = 'src/web/src/entities/project/';
const WEB_SHARED_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/(?:entities|features|app|workers)\//;
const WEB_COMBAT_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/(?:entities\/(?:account|project)|features|app)\//;
const WEB_ACCOUNT_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/(?:entities\/project|features|app|workers)\//;
const WEB_PROJECT_FORBIDDEN_TARGET_PATTERN = /^src\/web\/src\/(?:features|app)\//;
const WEB_FEATURE_NAME_PATTERN = /^src\/web\/src\/features\/([^/]+)\//;
export const PURE_TS_ALLOW_VUE_PATH = 'src/web/src/shared/lib/clone-reactive.ts';
const PURE_TS_MODULE_PATTERN = new RegExp(
  '^src/web/src/(?:shared/lib/'
  + '|shared/platform/'
  + '|entities/combat/(?:(?:buffs|factors|hits|panel|presentation|project)/|index\\.ts$)'
  + '|entities/account/model/'
  + '|entities/project/timeline/'
  + '|entities/project/analysis/(?!use-)[^/]+\\.ts$'
  + '|features/timeline/domain/'
  + '|features/account/import/(?:enka|mona)-import\\.ts$'
  + '|features/analysis/(?:visualization|optimization|types)\\.ts$'
  + '|features/analysis/charts/(?:chart-composition|chart-series|stat-gain-chart)\\.ts$'
  + '|features/projection/(?:runner|types)\\.ts$'
  + '|features/reverse/(?:reverse-damage|types)\\.ts$)',
);
export const isPureTsModule = path => PURE_TS_MODULE_PATTERN.test(path);
const ARTIFACT_CARD_OWNER_PREFIX = 'src/web/src/entities/account/artifacts/';
const WEB_STYLES_PREFIX = 'src/web/src/shared/styles/';
const PANELS_CSS_PATH = 'src/web/src/shared/styles/panels.css';
const DESIGN_LANGUAGE_CSS_PATH = 'src/web/src/shared/styles/design-language.css';
const DOMAIN_CSS_PATTERN = /^src\/web\/src\/shared\/styles\/domain-[^/]+\.css$/;
const CSS_HEX_COLOR_PATTERN = /(?<!url\()#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;
const CSS_IMPORTANT_PATTERN = /!\s*important\b/gi;
const PANEL_UI_CLASS_PATTERN = /\.(ui-[a-z0-9-]+)/g;
const MAX_UNIQUE_COLOR_MIX_RECIPES = 25;

const internalStateMap = new WeakMap();

function getInternalState(webStyleState) {
  let state = internalStateMap.get(webStyleState);
  if (!state) {
    state = {
      panelPrimitives: new Set(),
      colorMixRecipes: new Set(),
    };
    internalStateMap.set(webStyleState, state);
  }
  return state;
}

function extractColorMixRecipes(strippedCss) {
  const recipes = [];
  const lower = strippedCss.toLowerCase();
  const prefix = 'color-mix(';
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const start = lower.indexOf(prefix, searchFrom);
    if (start === -1) break;
    const prevChar = start > 0 ? lower[start - 1] : '';
    if (/[a-z0-9_-]/.test(prevChar)) {
      searchFrom = start + prefix.length;
      continue;
    }
    let depth = 0;
    let end = -1;
    for (let i = start + 'color-mix'.length; i < strippedCss.length; i += 1) {
      const ch = strippedCss[i];
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) break;
    recipes.push(
      strippedCss
        .slice(start, end)
        .toLowerCase()
        .replace(/\s*,\s*/g, ', ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    searchFrom = end;
  }
  return recipes;
}

function stripSourceComments(content) {
  return content
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(?<!:)\/\/.*$/gm, '');
}

export function createWebStyleState() {
  return {
    vueStyleBlocks: 0,
    vueStyleLines: 0,
    cssHexColors: 0,
    unlayeredCssFiles: 0,
    handcraftedArtifactCards: 0,
    clonePlainDuplicateCount: 0,
    domainImportantCount: 0,
    styleImportantCount: 0,
    unusedPanelPrimitives: [],
    totalColorMixCount: 0,
    uniqueColorMixCount: 0,
  };
}

export function checkWebLayerDirection(from, target, fail) {
  if (!from.startsWith(WEB_SRC_PREFIX) || /\.(test|spec)\.ts$/.test(from)) return;
  if (!from.startsWith(WEB_APP_PREFIX) && target.startsWith(WEB_APP_PREFIX)) {
    fail(from, `cannot back-import into app/: ${target}`);
    return;
  }
  const fromFeature = WEB_FEATURE_NAME_PATTERN.exec(from)?.[1];
  const targetFeature = WEB_FEATURE_NAME_PATTERN.exec(target)?.[1];
  if (fromFeature && targetFeature && fromFeature !== targetFeature) {
    fail(from, `features/${fromFeature} cannot import from features/${targetFeature}: ${target}`);
    return;
  }
  if (fromFeature && target.startsWith(WEB_WORKERS_PREFIX)) {
    fail(from, `features/${fromFeature} cannot import from workers/: ${target}`);
    return;
  }
  if (from.startsWith(WEB_SHARED_PREFIX) && WEB_SHARED_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `shared/ cannot import from higher layers or workers/: ${target}`);
    return;
  }
  if (from.startsWith(WEB_SHARED_PLATFORM_PREFIX) && WEB_SHARED_PLATFORM_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `shared/platform/ cannot import from shared/ui/ or shared/charts/: ${target}`);
    return;
  }
  if (from.startsWith(WEB_SHARED_LIB_PREFIX) && WEB_SHARED_LIB_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `shared/lib/ cannot import from shared/ui/, shared/charts/, or shared/platform/: ${target}`);
    return;
  }
  const forbiddenPlatform = !from.startsWith(WEB_SHARED_PLATFORM_PREFIX)
    && target.startsWith(WEB_SHARED_PLATFORM_PREFIX);
  const forbiddenReactive = from !== PURE_TS_ALLOW_VUE_PATH && target === PURE_TS_ALLOW_VUE_PATH;
  if (isPureTsModule(from) && (forbiddenPlatform || forbiddenReactive)) {
    fail(from, `pure modules cannot depend on platform or reactive adapters: ${target}`);
    return;
  }
  if (from.startsWith(WEB_ENTITIES_COMBAT_PREFIX) && WEB_COMBAT_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `entities/combat/ cannot import from account, project, features, or app: ${target}`);
    return;
  }
  if (from.startsWith(WEB_ENTITIES_ACCOUNT_PREFIX) && WEB_ACCOUNT_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `entities/account/ cannot import from project, features, app, or workers: ${target}`);
    return;
  }
  if (from.startsWith(WEB_ENTITIES_PROJECT_PREFIX) && WEB_PROJECT_FORBIDDEN_TARGET_PATTERN.test(target)) {
    fail(from, `entities/project/ cannot import from features or app: ${target}`);
  }
}

export function checkWebVueGates(path, content, webStyleState, fail) {
  if (!path.startsWith('src/web/src/') || !path.endsWith('.vue')) return;
  const styleBlocks = content.match(/<style\b[^>]*>[\s\S]*?<\/style>|<style\b[^>]*\/>/gi);
  if (styleBlocks?.length) {
    webStyleState.vueStyleBlocks += styleBlocks.length;
    webStyleState.vueStyleLines += styleBlocks.reduce((sum, block) => sum + block.split(/\r?\n/).length, 0);
    fail(path, `Vue SFC must not contain <style> blocks (${styleBlocks.length}); move styles to ${WEB_STYLES_PREFIX}`);
  } else if (/<style\b/i.test(content)) {
    webStyleState.vueStyleBlocks += 1;
    fail(path, `Vue SFC must not contain <style> blocks; move styles to ${WEB_STYLES_PREFIX}`);
  }
  const template = content.match(/<template\b[\s\S]*<\/template>/i)?.[0] ?? '';
  if (!path.startsWith(ARTIFACT_CARD_OWNER_PREFIX)
    && /(?:\bkind=["']artifacts["']|:kind=["']'artifacts'["'])/.test(template)
    && /\bsubstats\b/.test(template)) {
    webStyleState.handcraftedArtifactCards += 1;
    fail(path, 'reuse ArtifactSummary/EquipmentStrip instead of hand-writing artifact cards with kind="artifacts" + substats');
  }
}

export function checkWebAstNode(path, node, webStyleState, fail) {
  if (!path.startsWith('src/web/src/')) return;
  if ((ts.isFunctionDeclaration(node) && node.name?.text === 'clonePlain')
    || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'clonePlain')) {
    webStyleState.clonePlainDuplicateCount += 1;
    fail(path, 'duplicate clonePlain declaration; import clonePlain from @leyline/engine');
  }
}

function isEngineSpecifier(spec) {
  return spec === '@leyline/engine' || spec.startsWith('@leyline/engine/');
}

function unwrapExpression(expr) {
  let current = expr;
  while (current) {
    if (ts.isParenthesizedExpression(current)
      || ts.isAsExpression(current)
      || ts.isTypeAssertionExpression(current)
      || ts.isSatisfiesExpression(current)
      || ts.isNonNullExpression(current)) {
      current = current.expression;
    } else {
      break;
    }
  }
  return current;
}

function getEngineBindingRoot(expr, engineValueImports) {
  let current = unwrapExpression(expr);
  while (current && ts.isPropertyAccessExpression(current)) {
    current = unwrapExpression(current.expression);
  }
  if (current && ts.isIdentifier(current) && engineValueImports.has(current.text)) {
    return current.text;
  }
  return undefined;
}

function hasExportModifier(stmt) {
  return Boolean(stmt.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

export function checkWebCalculatorEngineReexport(path, ast, fail) {
  if (!path.startsWith(WEB_ENTITIES_COMBAT_PREFIX)) return;
  const engineValueImports = new Set();
  for (const stmt of ast.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)
      && isEngineSpecifier(stmt.moduleSpecifier.text) && stmt.importClause && !stmt.importClause.isTypeOnly) {
      if (stmt.importClause.name) engineValueImports.add(stmt.importClause.name.text);
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) engineValueImports.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) if (!el.isTypeOnly) engineValueImports.add(el.name.text);
      }
    }
  }
  for (const stmt of ast.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && isEngineSpecifier(stmt.moduleSpecifier.text)) {
        if (!stmt.exportClause || ts.isNamespaceExport(stmt.exportClause)) {
          fail(path, `entities/combat must not re-export runtime values from ${stmt.moduleSpecifier.text}; import directly from @leyline/engine`);
        } else if (ts.isNamedExports(stmt.exportClause)) {
          const valueNames = stmt.exportClause.elements.filter(el => !el.isTypeOnly).map(el => el.name.text);
          if (valueNames.length) {
            fail(path, `entities/combat must not re-export @leyline/engine runtime values (${valueNames.join(', ')}); callers should import @leyline/engine directly`);
          }
        }
      } else if (!stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        const valueNames = stmt.exportClause.elements
          .filter(el => !el.isTypeOnly && engineValueImports.has((el.propertyName ?? el.name).text))
          .map(el => el.name.text);
        if (valueNames.length) {
          fail(path, `entities/combat must not re-export @leyline/engine runtime values (${valueNames.join(', ')}); callers should import @leyline/engine directly`);
        }
      }
      continue;
    }
    if (ts.isVariableStatement(stmt) && hasExportModifier(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue;
        const root = getEngineBindingRoot(decl.initializer, engineValueImports);
        if (root) {
          fail(path, `entities/combat must not re-export @leyline/engine runtime values (${decl.name.getText(ast)}); callers should import @leyline/engine directly`);
        }
      }
      continue;
    }
    if (ts.isExportAssignment(stmt)) {
      const root = getEngineBindingRoot(stmt.expression, engineValueImports);
      if (root) {
        fail(path, `entities/combat must not re-export @leyline/engine runtime values (${root}); callers should import @leyline/engine directly`);
      }
    }
  }
}

export function checkWebCssFile(cssPath, cssContent, webStyleState, fail) {
  if (!cssPath.startsWith(WEB_STYLES_PREFIX)) {
    if (cssPath.startsWith(WEB_SRC_PREFIX)) {
      fail(cssPath, `CSS files must live under ${WEB_STYLES_PREFIX}`);
    }
    return;
  }
  const internal = getInternalState(webStyleState);
  const strippedCss = cssContent.replace(/\/\*[\s\S]*?\*\//g, '');
  const hexMatches = strippedCss.match(CSS_HEX_COLOR_PATTERN);
  if (hexMatches?.length) {
    webStyleState.cssHexColors += hexMatches.length;
    fail(cssPath, `CSS must not hardcode hex colors (${hexMatches.length}: ${[...new Set(hexMatches)].join(', ')}); use palette.ts tokens`);
  }
  if (!/@layer\b/.test(strippedCss)) {
    webStyleState.unlayeredCssFiles += 1;
    fail(cssPath, `CSS under ${WEB_STYLES_PREFIX} must declare @layer`);
  }
  if (cssPath !== DESIGN_LANGUAGE_CSS_PATH) {
    const importantMatches = strippedCss.match(CSS_IMPORTANT_PATTERN);
    if (importantMatches?.length) {
      webStyleState.styleImportantCount += importantMatches.length;
      if (DOMAIN_CSS_PATTERN.test(cssPath)) {
        webStyleState.domainImportantCount += importantMatches.length;
      }
      fail(
        cssPath,
        `CSS under ${WEB_STYLES_PREFIX} (except ${DESIGN_LANGUAGE_CSS_PATH}) must not use !important (${importantMatches.length})`,
      );
    }
  }
  if (cssPath === PANELS_CSS_PATH) {
    for (const match of strippedCss.matchAll(PANEL_UI_CLASS_PATTERN)) {
      internal.panelPrimitives.add(match[1]);
    }
  }
  const colorMixes = extractColorMixRecipes(strippedCss);
  webStyleState.totalColorMixCount += colorMixes.length;
  for (const recipe of colorMixes) {
    internal.colorMixRecipes.add(recipe);
  }
}

export function finalizeWebStyleGates(fileContents, webStyleState, fail) {
  const internal = getInternalState(webStyleState);
  const webSourceTexts = [];
  for (const [path, content] of fileContents.entries()) {
    if (path.startsWith('src/web/src/') && (path.endsWith('.vue') || path.endsWith('.ts'))) {
      webSourceTexts.push(stripSourceComments(content));
    }
  }
  const unused = [];
  for (const primitive of [...internal.panelPrimitives].sort()) {
    const tokenPattern = new RegExp(`(?<![a-zA-Z0-9_-])${primitive}(?![a-zA-Z0-9_-])`);
    if (!webSourceTexts.some(text => tokenPattern.test(text))) {
      unused.push(primitive);
    }
  }
  webStyleState.unusedPanelPrimitives = unused;
  if (unused.length > 0) {
    fail(PANELS_CSS_PATH, `unused .ui-* primitives (${unused.length}: ${unused.join(', ')}); consume or remove them`);
  }
  webStyleState.uniqueColorMixCount = internal.colorMixRecipes.size;
  if (webStyleState.uniqueColorMixCount > MAX_UNIQUE_COLOR_MIX_RECIPES) {
    fail(
      WEB_STYLES_PREFIX,
      `unique color-mix() recipes increased to ${webStyleState.uniqueColorMixCount} `
      + `(ceiling ${MAX_UNIQUE_COLOR_MIX_RECIPES}); reuse semantic tokens from design-language.css`,
    );
  }
}
