export function normalizeTooltipText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isNodeVisuallyHidden(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) {
    return true;
  }
  if (style.display === 'contents') return false;
  const rect = el.getBoundingClientRect();
  return rect.width < 1 || rect.height < 1;
}

export function collectVisibleText(root: Element): string {
  if (isNodeVisuallyHidden(root)) return '';
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let output = '';
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('title, script, style')) {
      let current: Element | null = parent;
      let hidden = false;
      while (current && current !== root) {
        if (isNodeVisuallyHidden(current)) {
          hidden = true;
          break;
        }
        current = current.parentElement;
      }
      if (!hidden) output += node.textContent ?? '';
    }
    node = walker.nextNode();
  }
  return output;
}

export function isElementTruncated(root: Element): boolean {
  const candidates = [root, ...root.querySelectorAll('*')];
  for (const el of candidates) {
    if (!(el.textContent?.trim())) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) {
      continue;
    }
    const clipsX = style.overflowX === 'hidden' || style.overflowX === 'clip' || style.textOverflow === 'ellipsis';
    if (clipsX && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
      return true;
    }
    const lineClamp = style.getPropertyValue('-webkit-line-clamp');
    const clipsY = style.overflowY === 'hidden' || style.overflowY === 'clip' || (!!lineClamp && lineClamp !== 'none');
    if (clipsY && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) {
      return true;
    }
  }
  return false;
}

/**
 * Determine whether showing a hover tooltip adds value:
 * only when the element has no visible text (icon-only / collapsed),
 * carries extra information beyond its visible label, or visually truncates text.
 */
export function shouldShowTooltip(owner: Element, titleText: string): boolean {
  const normalizedTitle = normalizeTooltipText(titleText);
  if (!normalizedTitle) return false;

  if (owner.classList.contains('configuration-open')) {
    const nameEl = owner.closest('.configuration-row')?.querySelector('.configuration-name');
    if (nameEl && normalizeTooltipText(collectVisibleText(nameEl)) === normalizedTitle) {
      return isElementTruncated(nameEl);
    }
  }

  if (owner.classList.contains('team-row')) {
    const strongEl = owner.querySelector(':scope > strong');
    if (strongEl && normalizeTooltipText(collectVisibleText(strongEl)) === normalizedTitle) {
      return isElementTruncated(strongEl);
    }
  }

  const visible = normalizeTooltipText(collectVisibleText(owner));
  if (!visible) return true;
  if (visible === normalizedTitle) return isElementTruncated(owner);
  return true;
}
