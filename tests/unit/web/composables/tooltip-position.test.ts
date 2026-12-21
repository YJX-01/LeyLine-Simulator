import { describe, expect, it } from 'vitest';
import { computeTooltipPosition } from '../../../../src/web/src/composables/ui/tooltip-position';

describe('computeTooltipPosition', () => {
  it('centers tooltip above the anchor by default', () => {
    const pos = computeTooltipPosition({
      anchor: { left: 400, top: 300, width: 100, height: 40, right: 500, bottom: 340 },
      tooltip: { width: 120, height: 38 },
      viewport: { width: 1280, height: 720 },
    });
    expect(pos).toEqual({
      left: 390,
      top: 252,
      placement: 'top',
      arrowX: 60,
    });
  });

  it('flips below the anchor when near the top edge of the viewport', () => {
    const pos = computeTooltipPosition({
      anchor: { left: 400, top: 16, width: 100, height: 32, right: 500, bottom: 48 },
      tooltip: { width: 120, height: 38 },
      viewport: { width: 1280, height: 720 },
    });
    expect(pos).toEqual({
      left: 390,
      top: 58,
      placement: 'bottom',
      arrowX: 60,
    });
  });

  it('clamps to left and right viewport edges while keeping arrowX clear of corner knots', () => {
    const nearLeft = computeTooltipPosition({
      anchor: { left: 4, top: 200, width: 32, height: 32, right: 36, bottom: 232 },
      tooltip: { width: 160, height: 38 },
      viewport: { width: 1280, height: 720 },
    });
    expect(nearLeft.left).toBe(8);
    expect(nearLeft.arrowX).toBe(18);

    const nearRight = computeTooltipPosition({
      anchor: { left: 1244, top: 200, width: 32, height: 32, right: 1276, bottom: 232 },
      tooltip: { width: 160, height: 38 },
      viewport: { width: 1280, height: 720 },
    });
    expect(nearRight.left).toBe(1280 - 160 - 8);
    expect(nearRight.arrowX).toBe(160 - 18);
  });

  it('tracks pointer.x clamped within wide anchors (>240px)', () => {
    const leftEdge = computeTooltipPosition({
      anchor: { left: 100, top: 300, width: 360, height: 120, right: 460, bottom: 420 },
      tooltip: { width: 140, height: 38 },
      viewport: { width: 1280, height: 720 },
      pointer: { x: 105, y: 350 },
    });
    expect(leftEdge.left).toBe(124 - 70);
    expect(leftEdge.arrowX).toBe(70);

    const rightEdge = computeTooltipPosition({
      anchor: { left: 100, top: 300, width: 360, height: 120, right: 460, bottom: 420 },
      tooltip: { width: 140, height: 38 },
      viewport: { width: 1280, height: 720 },
      pointer: { x: 455, y: 350 },
    });
    expect(rightEdge.left).toBe(436 - 70);
    expect(rightEdge.arrowX).toBe(70);
  });

  it('clamps cleanly in narrow mobile viewports', () => {
    const pos = computeTooltipPosition({
      anchor: { left: 310, top: 640, width: 64, height: 40, right: 374, bottom: 680 },
      tooltip: { width: 300, height: 48 },
      viewport: { width: 390, height: 844 },
    });
    expect(pos.left).toBe(390 - 300 - 8);
    expect(pos.top).toBe(640 - 10 - 48);
    expect(pos.placement).toBe('top');
    expect(pos.arrowX).toBe(342 - (390 - 300 - 8));
  });
});
