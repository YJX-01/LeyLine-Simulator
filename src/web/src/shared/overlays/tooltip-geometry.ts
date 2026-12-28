/**
 * Pure geometry and visibility gating helpers for `CelticTooltip`.
 * Computes top-layer coordinates clamped to the viewport and suppresses redundant tooltips
 * whose visible text already matches the `title` attribute without truncation.
 */
interface TooltipRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface TooltipSize {
  width: number;
  height: number;
}

/** Viewport coordinate pair used for pointer-anchored tooltip positioning. */
export interface TooltipPoint {
  x: number;
  y: number;
}

type TooltipPlacement = 'top' | 'bottom';

/** Computed tooltip box coordinates, flip placement, and horizontal arrow offset. */
export interface TooltipPosition {
  left: number;
  top: number;
  placement: TooltipPlacement;
  arrowX: number;
}

interface TooltipPositionOptions {
  anchor: TooltipRect;
  tooltip: TooltipSize;
  viewport: TooltipSize;
  pointer?: TooltipPoint;
  gap?: number;
  margin?: number;
  cornerSafeInset?: number;
}

/** Compute viewport-clamped tooltip coordinates and arrow offset, flipping below near the top edge. */
export function computeTooltipPosition(options: TooltipPositionOptions): TooltipPosition {
  const {
    anchor,
    tooltip,
    viewport,
    pointer,
    gap = 10,
    margin = 8,
    cornerSafeInset = 18,
  } = options;

  // Anchor wide targets (>240px) near the pointer so tooltips track where the user is reading.
  const targetX = anchor.width > 240 && pointer
    ? Math.min(anchor.right - 24, Math.max(anchor.left + 24, pointer.x))
    : anchor.left + anchor.width / 2;

  const topCandidate = anchor.top - gap - tooltip.height;
  const bottomCandidate = anchor.bottom + gap;
  const spaceAbove = anchor.top - margin;
  const spaceBelow = viewport.height - anchor.bottom - margin;

  let placement: TooltipPlacement = 'top';
  let rawTop = topCandidate;
  if (topCandidate < margin && (spaceBelow - gap >= tooltip.height || spaceBelow > spaceAbove)) {
    placement = 'bottom';
    rawTop = bottomCandidate;
  }

  const maxTop = Math.max(margin, viewport.height - tooltip.height - margin);
  const top = Math.min(maxTop, Math.max(margin, rawTop));

  const maxLeft = Math.max(margin, viewport.width - tooltip.width - margin);
  const left = Math.min(maxLeft, Math.max(margin, targetX - tooltip.width / 2));

  const minArrow = Math.min(cornerSafeInset, tooltip.width / 2);
  const maxArrow = Math.max(minArrow, tooltip.width - minArrow);
  const arrowX = Math.min(maxArrow, Math.max(minArrow, targetX - left));

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
    arrowX: Math.round(arrowX),
  };
}

function normalizeTooltipText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isNodeVisuallyHidden(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) {
    return true;
  }
  if (style.display === 'contents') return false;
  const rect = el.getBoundingClientRect();
  return rect.width < 1 || rect.height < 1;
}

function collectVisibleText(root: Element): string {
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

function isElementTruncated(root: Element): boolean {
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
