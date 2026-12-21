<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useToastStore, type ToastItem } from '../../stores/workspace/toast';

const toast = useToastStore();
const viewportEl = ref<HTMLElement>();
const portalTarget = ref<HTMLElement>(document.body);

let observer: MutationObserver | undefined;
let syncVersion = 0;

function resolveTopPortalTarget(): HTMLElement {
  const openDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
  return openDialogs.item(openDialogs.length - 1) ?? document.body;
}

function showPopoverElement(el: HTMLElement | undefined) {
  if (!el || !el.isConnected) return;
  const popoverEl = el as HTMLElement & { showPopover?: () => void };
  if (typeof popoverEl.showPopover !== 'function') return;
  try {
    if (!el.matches(':popover-open')) popoverEl.showPopover();
  } catch {
    // Fallback to fixed positioning when Popover API is unavailable or blocked.
  }
}

function hidePopoverElement(el: HTMLElement | undefined) {
  if (!el) return;
  const popoverEl = el as HTMLElement & { hidePopover?: () => void };
  if (typeof popoverEl.hidePopover !== 'function') return;
  try {
    if (el.matches(':popover-open')) popoverEl.hidePopover();
  } catch {
    // Ignore when already closed or detached.
  }
}

async function syncTopLayer(forceReopen = false) {
  const version = ++syncVersion;
  const nextTarget = resolveTopPortalTarget();
  const targetChanged = portalTarget.value !== nextTarget;

  if (targetChanged || forceReopen) {
    hidePopoverElement(viewportEl.value);
    portalTarget.value = nextTarget;
  }

  await nextTick();
  if (version !== syncVersion) return;

  if (toast.items.length > 0) {
    showPopoverElement(viewportEl.value);
  } else {
    hidePopoverElement(viewportEl.value);
  }
}

watch(
  () => toast.items.length,
  (count, previousCount) => {
    void syncTopLayer(count > 0 && previousCount === 0);
  },
  { immediate: true, flush: 'post' },
);

function handleAction(item: ToastItem) {
  item.onAction?.();
  toast.dismiss(item.id, 'user');
}

function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (next && viewportEl.value?.contains(next)) return;
  toast.resume();
}

onMounted(() => {
  portalTarget.value = resolveTopPortalTarget();
  if (toast.items.length > 0) void syncTopLayer(true);

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      const nextTarget = resolveTopPortalTarget();
      if (nextTarget !== portalTarget.value) {
        void syncTopLayer(toast.items.length > 0);
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
  }
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = undefined;
  hidePopoverElement(viewportEl.value);
});
</script>

<template>
  <Teleport :to="portalTarget">
    <div
      v-if="toast.items.length"
      ref="viewportEl"
      class="toast-viewport"
      popover="manual"
      aria-label="系统提示"
      @pointerenter="toast.pause()"
      @pointerleave="toast.resume()"
      @focusin="toast.pause()"
      @focusout="onFocusOut"
    >
      <div
        v-for="item in toast.items"
        :key="item.id"
        class="toast-card"
        :data-tone="item.tone"
        :role="item.tone === 'error' ? 'alert' : 'status'"
        :aria-live="item.tone === 'error' ? 'assertive' : 'polite'"
      >
        <p class="toast-message">{{ item.message }}</p>
        <button
          v-if="item.actionLabel && item.onAction"
          type="button"
          class="toast-action"
          @click="handleAction(item)"
        >{{ item.actionLabel }}</button>
        <button
          type="button"
          class="toast-close"
          aria-label="关闭提示"
          @click="toast.dismiss(item.id, 'user')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6 18 18M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-viewport {
  position: fixed;
  inset: 16px 16px auto 16px;
  z-index: 1300;
  display: grid;
  justify-items: center;
  gap: 8px;
  width: auto;
  max-width: calc(100vw - 32px);
  height: auto;
  margin: 0 auto;
  padding: 0;
  border: 0;
  background: transparent;
  overflow: visible;
  pointer-events: none;
  font-family: var(--font-ui);
}

.toast-card {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(560px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border-radius: var(--control-radius, 7px);
  border: 1px solid var(--toast-border);
  background: var(--toast-bg);
  color: var(--toast-ink);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--neutral-ink) 14%, transparent);
  pointer-events: auto;
  font-size: var(--font-body, 14px);
  line-height: 1.5;
  animation: toast-enter 0.16s ease-out;
}

.toast-card[data-tone='error'] {
  --toast-bg: var(--element-pyro-light);
  --toast-border: var(--element-pyro-primary);
  --toast-ink: var(--element-pyro-deep);
}

.toast-card[data-tone='warning'] {
  --toast-bg: var(--element-geo-light);
  --toast-border: var(--element-geo-primary);
  --toast-ink: var(--element-geo-deep);
}

.toast-card[data-tone='info'] {
  --toast-bg: var(--element-anemo-light);
  --toast-border: var(--element-anemo-primary);
  --toast-ink: var(--element-anemo-deep);
}

.toast-message {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.toast-action {
  flex: none;
  height: 24px;
  min-height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius, 7px);
  border: 1px solid var(--toast-border);
  background: var(--neutral-raised);
  color: var(--toast-ink);
  font: inherit;
  font-size: var(--font-body, 14px);
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.toast-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--control-radius, 7px);
  background: transparent;
  color: var(--toast-ink);
  cursor: pointer;
}

.toast-close:hover {
  border-color: var(--toast-border);
  background: color-mix(in srgb, var(--neutral-raised) 60%, transparent);
}

.toast-close:focus-visible,
.toast-action:focus-visible {
  outline: 2px solid var(--focus, var(--element-hydro-deep));
  outline-offset: 2px;
}

.toast-close svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

@keyframes toast-enter {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .toast-card {
    animation: none;
  }
}
</style>
