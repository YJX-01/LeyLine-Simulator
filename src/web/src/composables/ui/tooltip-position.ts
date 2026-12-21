export interface TooltipRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface TooltipSize {
  width: number;
  height: number;
}

export interface TooltipPoint {
  x: number;
  y: number;
}

export type TooltipPlacement = 'top' | 'bottom';

export interface TooltipPosition {
  left: number;
  top: number;
  placement: TooltipPlacement;
  arrowX: number;
}

export interface TooltipPositionOptions {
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
