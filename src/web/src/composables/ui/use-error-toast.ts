import { onScopeDispose, watch, type WatchSource } from 'vue';
import { useToastStore, type ToastTone } from '../../stores/workspace/toast';

let sourceSeq = 0;
const sharedKeyOwners = new Map<string, number>();

export interface ErrorToastOptions {
  key?: string;
  tone?: ToastTone;
  durationMs?: number;
  format?: (message: string) => string;
  action?: () => { label: string; run: () => void } | undefined;
  onDismiss?: () => void;
}

export function useErrorToast(
  source: WatchSource<string | undefined | null>,
  options: ErrorToastOptions = {},
): void {
  const toast = useToastStore();
  const shared = Boolean(options.key);
  const key = options.key ?? `error-toast-${++sourceSeq}`;
  if (shared) sharedKeyOwners.set(key, (sharedKeyOwners.get(key) ?? 0) + 1);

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
        onDismiss: options.onDismiss,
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
