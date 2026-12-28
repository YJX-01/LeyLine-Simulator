/**
 * Reactive bridge syncing an error/status text source into `useToastStore`.
 * Keyed sources are reference-counted so unmounting one view preserves shared toasts and
 * remembers user dismissals until the message changes or clears.
 */
import { isReadonly, isRef, onScopeDispose, watch, type Ref, type WatchSource } from 'vue';
import { useToastStore, type ToastTone } from './toast-store';

let sourceSeq = 0;
const sharedKeyOwners = new Map<string, number>();

interface ErrorToastOptions {
  key?: string;
  tone?: ToastTone;
  durationMs?: number;
  autoClear?: boolean;
  format?: (message: string) => string;
  action?: () => { label: string; run: () => void } | undefined;
  onDismiss?: () => void;
}

function isWritableRef(source: WatchSource<string | undefined | null>): source is Ref<string | undefined | null> {
  // Exclude computed refs, which also satisfy `isRef` but expose an internal `effect`.
  return isRef(source) && !isReadonly(source) && !('effect' in source);
}

/**
 * Bind an error text source to the shared toast viewport.
 * Writable `Ref<string>` sources clear automatically on dismiss unless `onDismiss` or `autoClear: false` is supplied.
 */
export function useErrorToast(
  source: WatchSource<string | undefined | null>,
  options: ErrorToastOptions = {},
): void {
  const toast = useToastStore();
  const shared = Boolean(options.key);
  const key = options.key ?? `error-toast-${++sourceSeq}`;
  if (shared) sharedKeyOwners.set(key, (sharedKeyOwners.get(key) ?? 0) + 1);

  const writableSource: { value: string | undefined | null } | undefined =
    (options.autoClear === true || (!shared && options.autoClear !== false)) && isWritableRef(source)
      ? (source as { value: string | undefined | null })
      : undefined;
  const dismissHandler = options.onDismiss
    ?? (writableSource
      ? () => {
          writableSource.value = '';
        }
      : undefined);

  watch(
    source,
    raw => {
      const text = raw?.trim() ?? '';
      if (!text) {
        toast.dismissByKey(key, { clearRemembered: true });
        return;
      }
      const message = (options.format ? options.format(text) : text).trim();
      if (!message) {
        toast.dismissByKey(key, { clearRemembered: true });
        return;
      }
      const action = options.action?.();
      toast.show(message, {
        key,
        tone: options.tone ?? 'error',
        durationMs: options.durationMs,
        actionLabel: action?.label,
        onAction: action?.run,
        rememberDismissed: shared,
        onDismiss: dismissHandler,
      });
    },
    { immediate: true, flush: 'sync' },
  );

  onScopeDispose(() => {
    if (shared) {
      const remaining = (sharedKeyOwners.get(key) ?? 1) - 1;
      if (remaining > 0) {
        sharedKeyOwners.set(key, remaining);
        return;
      }
      sharedKeyOwners.delete(key);
      toast.dismissByKey(key);
      return;
    }
    toast.dismissByKey(key, { clearRemembered: true });
  });
}
