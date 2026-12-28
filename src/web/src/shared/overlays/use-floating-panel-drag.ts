/**
 * Pointer-drag positioning composable for floating panels on viewports wider than 700px.
 * Tracks drags via window pointer listeners (ignoring interactive controls and <2px jitter) and
 * clamps panel coordinates inside the viewport with an 8px margin.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/** Persisted top-left viewport coordinates for a dragged floating panel. */
export interface FloatingPanelPosition {
  x: number;
  y: number;
}

interface UseFloatingPanelDragOptions {
  initialPosition?: () => FloatingPanelPosition | null | undefined;
  onPositionChange?: (pos: FloatingPanelPosition) => void;
}

/**
 * Enable drag-to-reposition behavior on `panelRef` while `enabled()` is true.
 * Clamps the vertical upper bound against `min(height, 80)` so the drag handle stays reachable.
 */
export function useFloatingPanelDrag(
  panelRef: Ref<HTMLElement | undefined>,
  enabled: () => boolean,
  options?: UseFloatingPanelDragOptions,
) {
  const initial = options?.initialPosition?.();
  const offset = ref<FloatingPanelPosition | null>(initial ? { x: Math.round(initial.x), y: Math.round(initial.y) } : null);
  const dragging = ref(false);
  const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280);
  let cleanup: (() => void) | null = null;

  function clampToViewport() {
    if (typeof window === 'undefined') return;
    viewportWidth.value = window.innerWidth;
    if (!enabled() || !offset.value || viewportWidth.value <= 700) return;
    const panel = panelRef.value;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const width = rect.width || 360;
    const height = rect.height || 80;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - Math.min(height, 80) - 8);
    const clampedX = Math.max(8, Math.min(maxLeft, Math.round(offset.value.x)));
    const clampedY = Math.max(8, Math.min(maxTop, Math.round(offset.value.y)));
    if (clampedX !== offset.value.x || clampedY !== offset.value.y) {
      offset.value = { x: clampedX, y: clampedY };
    }
  }

  onMounted(() => {
    void nextTick(clampToViewport);
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', clampToViewport);
    }
  });

  onBeforeUnmount(() => {
    cleanup?.();
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', clampToViewport);
    }
  });

  function startDrag(event: PointerEvent) {
    if (!enabled() || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('button, input, select, a')) return;
    if (window.innerWidth <= 700) return;
    const panel = panelRef.value;
    if (!panel) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const originLeft = rect.left;
    const originTop = rect.top;
    let moved = false;
    dragging.value = true;

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      // Keep at least an 80px top band inside the viewport on tall panels so dragging stays recoverable.
      const maxTop = Math.max(8, window.innerHeight - Math.min(rect.height, 80) - 8);
      const nextLeft = Math.max(8, Math.min(maxLeft, originLeft + dx));
      const nextTop = Math.max(8, Math.min(maxTop, originTop + dy));
      offset.value = { x: Math.round(nextLeft), y: Math.round(nextTop) };
    };

    const end = () => {
      dragging.value = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      cleanup = null;
      if (moved && offset.value) {
        options?.onPositionChange?.({ ...offset.value });
      }
    };

    cleanup = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  }

  const floatingStyle = computed(() => {
    if (!enabled() || !offset.value || viewportWidth.value <= 700) return undefined;
    return {
      left: `${offset.value.x}px`,
      top: `${offset.value.y}px`,
      right: 'auto',
      bottom: 'auto',
    };
  });

  return {
    dragging,
    floatingStyle,
    startDrag,
  };
}
