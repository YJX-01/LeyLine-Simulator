import { nextTick, ref, shallowRef, watch, type MaybeRefOrGetter, type Ref, type ShallowRef } from 'vue';

export interface ContextMenuState<T> {
  target: T;
  x: number;
  y: number;
}

export interface UseContextMenuOptions {
  accountId?: MaybeRefOrGetter<string>;
  restoreFocus?: boolean;
  keyboardOffset?: number;
}

export interface UseContextMenuReturn<T> {
  menu: ShallowRef<ContextMenuState<T> | undefined>;
  isOpen: Ref<boolean>;
  openAtEvent: (event: MouseEvent, target: T) => void;
  openAtKeyboard: (event: KeyboardEvent, target: T) => boolean;
  close: (options?: { restoreFocus?: boolean }) => void;
  consume: () => T | undefined;
}

/** Manage pointer/keyboard context menu positioning, close cleanup, and optional focus restoration. */
export function useContextMenu<T>(options: UseContextMenuOptions = {}): UseContextMenuReturn<T> {
  const menu = shallowRef<ContextMenuState<T> | undefined>();
  const isOpen = ref(false);
  let lastTrigger: HTMLElement | null = null;
  const offset = options.keyboardOffset ?? 12;

  function setMenu(next: ContextMenuState<T> | undefined) {
    menu.value = next;
    isOpen.value = Boolean(next);
  }

  function openAtEvent(event: MouseEvent, target: T) {
    event.preventDefault();
    const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (trigger) {
      lastTrigger = trigger;
      trigger.focus({ preventScroll: true });
    }
    setMenu({ target, x: event.clientX, y: event.clientY });
  }

  function openAtKeyboard(event: KeyboardEvent, target: T): boolean {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return false;
    event.preventDefault();
    const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (trigger) lastTrigger = trigger;
    const rect = trigger?.getBoundingClientRect();
    setMenu({
      target,
      x: (rect?.left ?? 0) + offset,
      y: (rect?.top ?? 0) + offset,
    });
    return true;
  }

  function close(closeOptions?: { restoreFocus?: boolean }) {
    const shouldRestore = closeOptions?.restoreFocus ?? options.restoreFocus ?? true;
    const trigger = lastTrigger;
    setMenu(undefined);
    if (shouldRestore && trigger?.isConnected) {
      void nextTick(() => {
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      });
    }
  }

  function consume(): T | undefined {
    const target = menu.value?.target;
    lastTrigger = null;
    setMenu(undefined);
    return target;
  }

  if (options.accountId !== undefined) {
    watch(
      () => (typeof options.accountId === 'function' ? options.accountId() : options.accountId),
      () => {
        lastTrigger = null;
        setMenu(undefined);
      },
    );
  }

  return {
    menu,
    isOpen,
    openAtEvent,
    openAtKeyboard,
    close,
    consume,
  };
}
