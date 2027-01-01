import ts from 'typescript';

const WEB_SRC_PREFIX = 'src/web/src/';
const WEB_APP_PREFIX = 'src/web/src/app/';
const WEB_WORKERS_PREFIX = 'src/web/src/workers/';
const WEB_SHARED_PREFIX = 'src/web/src/shared/';
const WEB_SHARED_PLATFORM_PREFIX = 'src/web/src/shared/platform/';
const WEB_SHARED_DIR_PATTERN = /^src\/web\/src\/shared\/([^/]+)\//;
const WEB_SHARED_FORBIDDEN_DIRS = new Map([
  ['workbench', new Set(['charts'])],
  ['overlays', new Set(['workbench', 'game', 'charts'])],
  ['game', new Set(['workbench', 'overlays', 'charts'])],
  ['ui', new Set(['workbench', 'overlays', 'game', 'charts'])],
  ['charts', new Set(['workbench', 'overlays', 'game', 'ui'])],
  ['platform', new Set(['workbench', 'overlays', 'game', 'ui', 'charts'])],
  ['lib', new Set(['workbench', 'overlays', 'game', 'ui', 'charts', 'platform', 'styles'])],
  ['styles', new Set(['workbench', 'overlays', 'game', 'ui', 'charts', 'platform', 'lib'])],
]);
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
  + '|features/reverse/(?:reverse-damage|types)\\.ts$'
  + '|features/compendium/compendium-model\\.ts$)',
);
export const isPureTsModule = path => PURE_TS_MODULE_PATTERN.test(path);
const ARTIFACT_CARD_OWNER_PREFIX = 'src/web/src/entities/account/artifacts/';
const MAIN_TS_PATH = 'src/web/src/app/main.ts';
const WEB_STYLES_PREFIX = 'src/web/src/shared/styles/';
const TOKENS_CSS_PATH = 'src/web/src/shared/styles/tokens.css';
const BASE_CSS_PATH = 'src/web/src/shared/styles/base.css';
const PRIMITIVES_CSS_PATH = 'src/web/src/shared/styles/primitives.css';
const ALLOWED_GLOBAL_CSS_FILES = new Set([
  TOKENS_CSS_PATH,
  BASE_CSS_PATH,
  PRIMITIVES_CSS_PATH,
  'src/web/src/shared/styles/controls.css',
  'src/web/src/shared/styles/widgets.css',
  'src/web/src/shared/styles/timeline-canvas.css',
]);
const DOMAIN_CSS_PATTERN = /^src\/web\/src\/shared\/styles\/domain-[^/]+\.css$/;
const CSS_HEX_COLOR_PATTERN = /(?<!url\()#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;
const CSS_IMPORTANT_PATTERN = /!\s*important\b/gi;
const PANEL_UI_CLASS_PATTERN = /\.(ui-[a-z0-9-]+)/g;
const CSS_IMPORT_PATTERN = /(?:^\s*import\s+(?:[^;\r\n]*?\s+from\s+)?['"]([^'"]+\.css)['"]|\bimport\s*\(\s*['"]([^'"]+\.css)['"]\s*\))/gm;
const DOMAIN_CSS_SPEC_PATTERN = /(?:^|\/)domain-[^/]+\.css$/;
const LEGACY_DATA_ACCENT_PATTERN = /(?<![a-zA-Z0-9_-])data-accent(?![a-zA-Z0-9_-])/g;
const LEGACY_TONE_CLASS_PATTERN = /(?<![a-zA-Z0-9_-])tone-(?:anemo|geo|electro|dendro|hydro|pyro|cryo|neutral)(?![a-zA-Z0-9_-])|\btone-\$\{/g;
const LEGACY_ELEMENT_DATA_TONE_PATTERN = /data-tone\s*=\s*['"](?:anemo|geo|electro|dendro|hydro|pyro|cryo)['"]/g;
const RAW_NEUTRAL_VAR_PATTERN = /var\(\s*--neutral-/g;
const RAW_ELEMENT_VAR_PATTERN = /var\(\s*--element-/g;
const DAMAGE_ELEMENT_SELECTOR_PATTERN = /\[data-damage-(?:element|reaction-glow)\b/;
const MAX_UNIQUE_COLOR_MIX_RECIPES = 25;
// Permanent final CSS governance gates (locked at 0 in M5)
const MAX_DOMAIN_CSS_FILES = 0;
const MAX_SHARED_DOMAIN_CSS_IMPORTS = 0;
const MAX_COMPONENT_CSS_IMPORTS = 0;
const MAX_LEGACY_DATA_ACCENT = 0;
const MAX_LEGACY_TONE_CLASSES = 0;
const MAX_LEGACY_ELEMENT_DATA_TONE = 0;
const MAX_RAW_NEUTRAL_IN_NON_TOKENS_CSS = 0;
const MAX_RAW_ELEMENT_IN_NON_TOKENS_CSS = 0;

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

function stripDamageElementBlocks(strippedCss) {
  let out = '';
  let selectorBuf = '';
  let skipDepth = 0;
  for (let i = 0; i < strippedCss.length; i += 1) {
    const ch = strippedCss[i];
    if (skipDepth > 0) {
      if (ch === '{') {
        skipDepth += 1;
      } else if (ch === '}') {
        skipDepth -= 1;
      }
      continue;
    }
    if (ch === '{') {
      if (DAMAGE_ELEMENT_SELECTOR_PATTERN.test(selectorBuf)) {
        skipDepth = 1;
      } else {
        out += `${selectorBuf}{`;
      }
      selectorBuf = '';
      continue;
    }
    if (ch === '}' || ch === ';') {
      out += `${selectorBuf}${ch}`;
      selectorBuf = '';
      continue;
    }
    selectorBuf += ch;
  }
  return out + selectorBuf;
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
    domainCssFiles: 0,
    sharedDomainCssImports: 0,
    componentCssImports: 0,
    legacyDataAccentCount: 0,
    legacyToneClassCount: 0,
    legacyElementDataToneCount: 0,
    rawNeutralInNonTokensCss: 0,
    rawElementInNonTokensCss: 0,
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
  const fromSharedDir = WEB_SHARED_DIR_PATTERN.exec(from)?.[1];
  const targetSharedDir = WEB_SHARED_DIR_PATTERN.exec(target)?.[1];
  if (fromSharedDir && targetSharedDir && WEB_SHARED_FORBIDDEN_DIRS.get(fromSharedDir)?.has(targetSharedDir)) {
    fail(from, `shared/${fromSharedDir}/ cannot import from shared/${targetSharedDir}/: ${target}`);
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
  const isDomainCss = DOMAIN_CSS_PATTERN.test(cssPath);
  if (isDomainCss) {
    webStyleState.domainCssFiles += 1;
  } else if (!ALLOWED_GLOBAL_CSS_FILES.has(cssPath)) {
    fail(
      cssPath,
      `unexpected global stylesheet under ${WEB_STYLES_PREFIX}; allowed: ${[...ALLOWED_GLOBAL_CSS_FILES].map(p => p.slice(WEB_STYLES_PREFIX.length)).join(', ')}`,
    );
  }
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
  if (cssPath !== BASE_CSS_PATH) {
    const importantMatches = strippedCss.match(CSS_IMPORTANT_PATTERN);
    if (importantMatches?.length) {
      webStyleState.styleImportantCount += importantMatches.length;
      if (isDomainCss) {
        webStyleState.domainImportantCount += importantMatches.length;
      }
      fail(
        cssPath,
        `CSS under ${WEB_STYLES_PREFIX} (except ${BASE_CSS_PATH}) must not use !important (${importantMatches.length})`,
      );
    }
  }
  if (cssPath === PRIMITIVES_CSS_PATH) {
    for (const match of strippedCss.matchAll(PANEL_UI_CLASS_PATTERN)) {
      internal.panelPrimitives.add(match[1]);
    }
  }
  webStyleState.legacyDataAccentCount += strippedCss.match(LEGACY_DATA_ACCENT_PATTERN)?.length ?? 0;
  webStyleState.legacyToneClassCount += strippedCss.match(LEGACY_TONE_CLASS_PATTERN)?.length ?? 0;
  webStyleState.legacyElementDataToneCount += strippedCss.match(LEGACY_ELEMENT_DATA_TONE_PATTERN)?.length ?? 0;
  if (cssPath !== TOKENS_CSS_PATH) {
    const tokenScanCss = cssPath === PRIMITIVES_CSS_PATH
      ? stripDamageElementBlocks(strippedCss)
      : strippedCss;
    webStyleState.rawNeutralInNonTokensCss += tokenScanCss.match(RAW_NEUTRAL_VAR_PATTERN)?.length ?? 0;
    webStyleState.rawElementInNonTokensCss += tokenScanCss.match(RAW_ELEMENT_VAR_PATTERN)?.length ?? 0;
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
    if (!path.startsWith(WEB_SRC_PREFIX) || (!path.endsWith('.vue') && !path.endsWith('.ts'))) {
      continue;
    }
    const stripped = stripSourceComments(content);
    webSourceTexts.push(stripped);
    webStyleState.legacyDataAccentCount += stripped.match(LEGACY_DATA_ACCENT_PATTERN)?.length ?? 0;
    webStyleState.legacyToneClassCount += stripped.match(LEGACY_TONE_CLASS_PATTERN)?.length ?? 0;
    webStyleState.legacyElementDataToneCount += stripped.match(LEGACY_ELEMENT_DATA_TONE_PATTERN)?.length ?? 0;
    const cssSpecs = [...stripped.matchAll(CSS_IMPORT_PATTERN)].map(match => match[1] ?? match[2]);
    if (cssSpecs.length > 0 && path !== MAIN_TS_PATH) {
      webStyleState.componentCssImports += 1;
    }
    if (path.startsWith(WEB_SHARED_PREFIX) && cssSpecs.some(spec => DOMAIN_CSS_SPEC_PATTERN.test(spec))) {
      webStyleState.sharedDomainCssImports += 1;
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
    fail(PRIMITIVES_CSS_PATH, `unused .ui-* primitives (${unused.length}: ${unused.join(', ')}); consume or remove them`);
  }
  webStyleState.uniqueColorMixCount = internal.colorMixRecipes.size;
  if (webStyleState.uniqueColorMixCount > MAX_UNIQUE_COLOR_MIX_RECIPES) {
    fail(
      WEB_STYLES_PREFIX,
      `unique color-mix() recipes increased to ${webStyleState.uniqueColorMixCount} `
      + `(ceiling ${MAX_UNIQUE_COLOR_MIX_RECIPES}); reuse semantic tokens from tokens.css`,
    );
  }
  if (webStyleState.domainCssFiles > MAX_DOMAIN_CSS_FILES) {
    fail(
      WEB_STYLES_PREFIX,
      `domain-*.css files increased to ${webStyleState.domainCssFiles} (ceiling ${MAX_DOMAIN_CSS_FILES})`,
    );
  }
  if (webStyleState.sharedDomainCssImports > MAX_SHARED_DOMAIN_CSS_IMPORTS) {
    fail(
      WEB_SHARED_PREFIX,
      `shared/ files importing domain-*.css increased to ${webStyleState.sharedDomainCssImports} `
      + `(ceiling ${MAX_SHARED_DOMAIN_CSS_IMPORTS})`,
    );
  }
  if (webStyleState.componentCssImports > MAX_COMPONENT_CSS_IMPORTS) {
    fail(
      WEB_SRC_PREFIX,
      `files outside ${MAIN_TS_PATH} importing .css increased to ${webStyleState.componentCssImports} `
      + `(ceiling ${MAX_COMPONENT_CSS_IMPORTS})`,
    );
  }
  if (webStyleState.legacyDataAccentCount > MAX_LEGACY_DATA_ACCENT) {
    fail(
      WEB_SRC_PREFIX,
      `legacy data-accent occurrences increased to ${webStyleState.legacyDataAccentCount} `
      + `(ceiling ${MAX_LEGACY_DATA_ACCENT}); use semantic data-tone`,
    );
  }
  if (webStyleState.legacyToneClassCount > MAX_LEGACY_TONE_CLASSES) {
    fail(
      WEB_SRC_PREFIX,
      `legacy .tone-* class occurrences increased to ${webStyleState.legacyToneClassCount} `
      + `(ceiling ${MAX_LEGACY_TONE_CLASSES}); use semantic data-tone`,
    );
  }
  if (webStyleState.legacyElementDataToneCount > MAX_LEGACY_ELEMENT_DATA_TONE) {
    fail(
      WEB_SRC_PREFIX,
      `element-named data-tone occurrences increased to ${webStyleState.legacyElementDataToneCount} `
      + `(ceiling ${MAX_LEGACY_ELEMENT_DATA_TONE}); use semantic data-tone, data-element, or data-category`,
    );
  }
  if (webStyleState.rawNeutralInNonTokensCss > MAX_RAW_NEUTRAL_IN_NON_TOKENS_CSS) {
    fail(
      WEB_STYLES_PREFIX,
      `raw var(--neutral-*) in non-tokens CSS increased to ${webStyleState.rawNeutralInNonTokensCss} `
      + `(ceiling ${MAX_RAW_NEUTRAL_IN_NON_TOKENS_CSS}); use semantic surface/border/ink tokens`,
    );
  }
  if (webStyleState.rawElementInNonTokensCss > MAX_RAW_ELEMENT_IN_NON_TOKENS_CSS) {
    fail(
      WEB_STYLES_PREFIX,
      `raw var(--element-*) in non-tokens CSS increased to ${webStyleState.rawElementInNonTokensCss} `
      + `(ceiling ${MAX_RAW_ELEMENT_IN_NON_TOKENS_CSS}); use semantic --tone-* tokens`,
    );
  }
}
