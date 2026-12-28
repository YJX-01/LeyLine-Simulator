/**
 * Pinia store managing transient notifications, deduplication, eviction, and pause/resume timers.
 * Caps visible items at `MAX_TOASTS` (5), evicting the oldest with `reason: 'source'` so eviction
 * does not invoke user-dismiss callbacks or populate `dismissedByKey`.
 */
import { defineStore } from 'pinia';
import { ref } from 'vue';

/** Severity level mapped to semantic `UiTone` values by `ToastViewport`. */
export type ToastTone = 'error' | 'warning' | 'info';

/** Public toast entry rendered by `ToastViewport`. */
export interface ToastItem {
  id: string;
  key?: string;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}

interface ShowToastOptions {
  key?: string;
  tone?: ToastTone;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
  rememberDismissed?: boolean;
  onDismiss?: () => void;
}

interface InternalToastMeta {
  rememberDismissed: boolean;
  onDismiss?: () => void;
  durationMs: number;
  remainingMs: number;
  startedAt: number;
}

const DEFAULT_DURATION_MS = 5500;
const ACTION_DURATION_MS = 7500;
const MAX_TOASTS = 5;

/** Create or access the global toast queue store. */
export const useToastStore = defineStore('toast', () => {
  const items = ref<ToastItem[]>([]);
  const paused = ref(false);

  let seq = 0;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const metas = new Map<string, InternalToastMeta>();
  const dismissedByKey = new Map<string, string>();

  function clearTimer(id: string) {
    const timer = timers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(id);
    }
  }

  function scheduleTimer(id: string, delayMs: number) {
    clearTimer(id);
    if (delayMs <= 0 || paused.value) return;
    const meta = metas.get(id);
    if (meta) {
      meta.remainingMs = delayMs;
      meta.startedAt = Date.now();
    }
    timers.set(id, setTimeout(() => {
      dismiss(id, 'timer');
    }, delayMs));
  }

  function dismiss(id: string, reason: 'user' | 'timer' | 'source' = 'user') {
    const index = items.value.findIndex(item => item.id === id);
    clearTimer(id);
    const meta = metas.get(id);
    metas.delete(id);
    if (index < 0) return;
    const [removed] = items.value.splice(index, 1);
    if (reason !== 'source') {
      if (removed.key && meta?.rememberDismissed) {
        dismissedByKey.set(removed.key, removed.message);
      }
      meta?.onDismiss?.();
    }
  }

  function dismissByKey(key: string, options?: { clearRemembered?: boolean }) {
    if (options?.clearRemembered) dismissedByKey.delete(key);
    const existing = items.value.find(item => item.key === key);
    if (existing) dismiss(existing.id, 'source');
  }

  function show(message: string, options: ShowToastOptions = {}): string {
    const text = message.trim();
    if (!text) return '';

    const tone: ToastTone = options.tone ?? 'error';
    const key = options.key;
    const rememberDismissed = Boolean(options.rememberDismissed);

    if (key && rememberDismissed && dismissedByKey.get(key) === text) {
      return '';
    }
    if (key && dismissedByKey.get(key) !== text) {
      dismissedByKey.delete(key);
    }

    const durationMs = options.durationMs ?? (options.actionLabel ? ACTION_DURATION_MS : DEFAULT_DURATION_MS);

    const existingIndex = key
      ? items.value.findIndex(item => item.key === key)
      : items.value.findIndex(item => !item.key && item.tone === tone && item.message === text);

    if (existingIndex >= 0) {
      const existing = items.value[existingIndex];
      const updated: ToastItem = {
        ...existing,
        message: text,
        tone,
        actionLabel: options.actionLabel,
        onAction: options.onAction,
      };
      items.value.splice(existingIndex, 1);
      items.value.push(updated);
      metas.set(updated.id, {
        rememberDismissed,
        onDismiss: options.onDismiss,
        durationMs,
        remainingMs: durationMs,
        startedAt: Date.now(),
      });
      scheduleTimer(updated.id, durationMs);
      return updated.id;
    }

    while (items.value.length >= MAX_TOASTS) {
      const oldest = items.value[0];
      if (!oldest) break;
      dismiss(oldest.id, 'source');
    }

    const id = `toast-${++seq}`;
    items.value.push({
      id,
      key,
      message: text,
      tone,
      actionLabel: options.actionLabel,
      onAction: options.onAction,
    });
    metas.set(id, {
      rememberDismissed,
      onDismiss: options.onDismiss,
      durationMs,
      remainingMs: durationMs,
      startedAt: Date.now(),
    });
    scheduleTimer(id, durationMs);
    return id;
  }

  function pause() {
    if (paused.value) return;
    paused.value = true;
    const now = Date.now();
    for (const item of items.value) {
      const meta = metas.get(item.id);
      if (meta && timers.has(item.id)) {
        const elapsed = now - meta.startedAt;
        // Keep at least 400ms on resume so paused toasts do not vanish immediately on pointerleave.
        meta.remainingMs = Math.max(400, meta.remainingMs - elapsed);
      }
      clearTimer(item.id);
    }
  }

  function resume() {
    if (!paused.value) return;
    paused.value = false;
    for (const item of items.value) {
      const meta = metas.get(item.id);
      if (meta && meta.durationMs > 0) {
        scheduleTimer(item.id, meta.remainingMs);
      }
    }
  }

  function clearAllToasts() {
    for (const id of Array.from(timers.keys())) clearTimer(id);
    metas.clear();
    dismissedByKey.clear();
    items.value = [];
    paused.value = false;
  }

  return {
    items,
    paused,
    show,
    dismiss,
    dismissByKey,
    pause,
    resume,
    clearAllToasts,
  };
});
