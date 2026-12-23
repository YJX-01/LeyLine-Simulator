import type { TimelineOrientation } from '../../domain/timeline';

export function clearNativeTextSelection(): void {
  if (typeof window === 'undefined') return;
  const sel = window.getSelection?.();
  if (sel && sel.rangeCount > 0) sel.removeAllRanges();
}

function attachAltKeyListener(onToggle: (altKey: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handle = (event: KeyboardEvent) => {
    if (event.key === 'Alt') onToggle(event.altKey);
  };
  window.addEventListener('keydown', handle);
  window.addEventListener('keyup', handle);
  return () => {
    window.removeEventListener('keydown', handle);
    window.removeEventListener('keyup', handle);
  };
}

export type PointerActivation =
  | 'immediate'
  | number
  | ((deltaAxis: number, deltaCross: number, ev: PointerEvent) => boolean);

export interface PointerSessionConfig {
  listenTarget: EventTarget;
  captureTarget?: HTMLElement;
  focusEl?: HTMLElement;
  orientation?: TimelineOrientation;
  activation?: PointerActivation;
  stopPropagation?: boolean;
  listenAlt?: boolean;
}

export interface PointerSessionHandlers {
  onFrame: (clientX: number, clientY: number, altKey: boolean) => void;
  onReset: () => void;
  onFinish?: (didMove: boolean, ev: PointerEvent) => void;
  trackCleanup?: (cleanup: () => void) => () => void;
}

/**
 * Shared pointer-drag lifecycle handling focus, capture, activation gating,
 * Alt-key snap bypass updates, and guaranteed idempotent cleanup.
 */
export function runPointerSession(
  event: PointerEvent,
  config: PointerSessionConfig,
  handlers: PointerSessionHandlers,
): () => void {
  const {
    listenTarget,
    captureTarget,
    focusEl,
    orientation = 'horizontal',
    activation = 4,
    stopPropagation = false,
    listenAlt = true,
  } = config;
  const { onFrame, onReset, onFinish, trackCleanup } = handlers;

  event.preventDefault();
  if (stopPropagation) event.stopPropagation();
  clearNativeTextSelection();
  focusEl?.focus({ preventScroll: true });

  let captured = false;
  if (captureTarget) {
    try {
      captureTarget.setPointerCapture(event.pointerId);
      captured = true;
    } catch {
      // Synthetic PointerEvent in tests may lack an active pointerId.
    }
  }

  const startX = event.clientX;
  const startY = event.clientY;
  const startAxis = orientation === 'horizontal' ? startX : startY;
  const startCross = orientation === 'horizontal' ? startY : startX;
  const immediate = activation === 'immediate';
  let moved = immediate;
  let lastX = startX;
  let lastY = startY;
  let cleaned = false;

  const move = (ev: PointerEvent) => {
    const curAxis = orientation === 'horizontal' ? ev.clientX : ev.clientY;
    const curCross = orientation === 'horizontal' ? ev.clientY : ev.clientX;
    const passed = typeof activation === 'function'
      ? activation(curAxis - startAxis, curCross - startCross, ev)
      : typeof activation === 'number'
        ? Math.abs(curAxis - startAxis) >= activation
        : true;
    if (!moved && !passed) return;
    moved = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    ev.preventDefault();
    clearNativeTextSelection();
    onFrame(ev.clientX, ev.clientY, ev.altKey);
  };

  const detachAlt = listenAlt
    ? attachAltKeyListener(altKey => {
        if (moved) onFrame(lastX, lastY, altKey);
      })
    : () => {};

  let untrack = () => {};

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    listenTarget.removeEventListener('pointermove', move as EventListener);
    listenTarget.removeEventListener('pointerup', end as EventListener);
    listenTarget.removeEventListener('pointercancel', cancel as EventListener);
    detachAlt();
    if (captured && captureTarget) {
      try {
        if (captureTarget.hasPointerCapture?.(event.pointerId)) {
          captureTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors after target unmount.
      }
    }
    untrack();
    onReset();
  };

  const end = (ev: PointerEvent) => {
    const didMove = moved;
    cleanup();
    onFinish?.(didMove, ev);
  };

  const cancel = () => {
    cleanup();
  };

  untrack = trackCleanup ? trackCleanup(cleanup) : () => {};
  if (immediate) onFrame(startX, startY, event.altKey);
  listenTarget.addEventListener('pointermove', move as EventListener);
  listenTarget.addEventListener('pointerup', end as EventListener, { once: true });
  listenTarget.addEventListener('pointercancel', cancel as EventListener, { once: true });
  return cleanup;
}
