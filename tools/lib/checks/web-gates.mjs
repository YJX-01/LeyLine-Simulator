import ts from 'typescript';

const CLONE_PLAIN_OWNER_PATH = 'src/web/src/domain/shared/clone.ts';
const ARTIFACT_CARD_OWNER_PREFIX = 'src/web/src/components/account/artifacts/';
const CSS_HEX_COLOR_PATTERN = /(?<!url\()#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;

export function createWebStyleState() {
  return {
    vueStyleBlocks: 0,
    vueStyleLines: 0,
    cssHexColors: 0,
    unlayeredCssFiles: 0,
    handcraftedArtifactCards: 0,
    clonePlainDuplicateCount: 0,
  };
}

export function checkWebVueGates(path, content, webStyleState, fail) {
  if (!path.startsWith('src/web/src/') || !path.endsWith('.vue')) return;
  const styleBlocks = content.match(/<style\b[^>]*>[\s\S]*?<\/style>|<style\b[^>]*\/>/gi);
  if (styleBlocks?.length) {
    webStyleState.vueStyleBlocks += styleBlocks.length;
    webStyleState.vueStyleLines += styleBlocks.reduce((sum, block) => sum + block.split(/\r?\n/).length, 0);
    fail(path, `Vue SFC must not contain <style> blocks (${styleBlocks.length}); move styles to src/web/src/styles/`);
  } else if (/<style\b/i.test(content)) {
    webStyleState.vueStyleBlocks += 1;
    fail(path, 'Vue SFC must not contain <style> blocks; move styles to src/web/src/styles/');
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
  if (!path.startsWith('src/web/src/') || path === CLONE_PLAIN_OWNER_PATH) return;
  if ((ts.isFunctionDeclaration(node) && node.name?.text === 'clonePlain')
    || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'clonePlain')) {
    webStyleState.clonePlainDuplicateCount += 1;
    fail(path, `duplicate clonePlain declaration; import clonePlain from ${CLONE_PLAIN_OWNER_PATH}`);
  }
}

export function checkWebCssFile(cssPath, cssContent, webStyleState, fail) {
  if (!cssPath.startsWith('src/web/src/styles/')) return;
  const strippedCss = cssContent.replace(/\/\*[\s\S]*?\*\//g, '');
  const hexMatches = strippedCss.match(CSS_HEX_COLOR_PATTERN);
  if (hexMatches?.length) {
    webStyleState.cssHexColors += hexMatches.length;
    fail(cssPath, `CSS must not hardcode hex colors (${hexMatches.length}: ${[...new Set(hexMatches)].join(', ')}); use palette.ts tokens`);
  }
  if (!/@layer\b/.test(strippedCss)) {
    webStyleState.unlayeredCssFiles += 1;
    fail(cssPath, 'CSS under src/web/src/styles/ must declare @layer');
  }
}
