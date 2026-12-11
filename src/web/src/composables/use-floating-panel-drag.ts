import { computed, onBeforeUnmount, ref, type Ref } from 'vue';

export function useFloatingPanelDrag(
  panelRef: Ref<HTMLElement | undefined>,
  enabled: () => boolean,
) {
  const offset = ref<{ x: number; y: number } | null>(null);
  const dragging = ref(false);
  let cleanup: (() => void) | null = null;

  onBeforeUnmount(() => {
    cleanup?.();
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
    dragging.value = true;

    const move = (ev: PointerEvent) => {
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
      const maxTop = Math.max(8, window.innerHeight - Math.min(rect.height, 80) - 8);
      const nextLeft = Math.max(8, Math.min(maxLeft, originLeft + (ev.clientX - startX)));
      const nextTop = Math.max(8, Math.min(maxTop, originTop + (ev.clientY - startY)));
      offset.value = { x: Math.round(nextLeft), y: Math.round(nextTop) };
    };

    const end = () => {
      dragging.value = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      cleanup = null;
    };

    cleanup = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  }

  const floatingStyle = computed(() => {
    if (!enabled() || !offset.value) return undefined;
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
