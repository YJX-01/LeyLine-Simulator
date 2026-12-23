import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  readonly,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue';

interface UseDetailsDropdownOptions {
  /** Reactive disabled flag; when true the dropdown is prevented from opening and auto-closes. */
  disabled?: MaybeRefOrGetter<boolean | undefined>;
  /** Selector for the popup menu container scrolled into view on open. Defaults to '.picker-menu'. */
  menuSelector?: string;
  /** Selector for the currently selected item scrolled into view on open. Set null to skip. */
  selectedSelector?: string | null;
  /** Optional callback invoked after the dropdown opens (post-nextTick). */
  onOpen?: () => void;
  /** Optional callback invoked when the dropdown transitions from open to closed. */
  onClose?: () => void;
}

interface DetailsDropdownCloseOptions {
  /** Return keyboard focus to the nested <summary> element after closing. Defaults to true. */
  restoreFocus?: boolean;
}

interface UseDetailsDropdownReturn {
  menuRef: Ref<HTMLDetailsElement | undefined>;
  open: Readonly<Ref<boolean>>;
  close: (options?: DetailsDropdownCloseOptions) => void;
  onToggle: () => Promise<void>;
  onSummaryClick: (event: MouseEvent) => void;
  onEscape: (event: KeyboardEvent) => void;
  onKeydown: (event: KeyboardEvent) => void;
}

export function useDetailsDropdown(options: UseDetailsDropdownOptions = {}): UseDetailsDropdownReturn {
  const menuRef = ref<HTMLDetailsElement>();
  const openState = ref(false);
  const menuSelector = options.menuSelector ?? '.picker-menu';
  const selectedSelector = options.selectedSelector === undefined ? '[aria-pressed="true"]' : options.selectedSelector;

  function isDisabled(): boolean {
    return Boolean(toValue(options.disabled));
  }

  function close(closeOptions: DetailsDropdownCloseOptions = {}): void {
    const restoreFocus = closeOptions.restoreFocus ?? true;
    const el = menuRef.value;
    const wasOpen = openState.value || Boolean(el?.open);
    if (el) {
      el.open = false;
      if (restoreFocus) {
        el.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
      }
    }
    openState.value = false;
    if (wasOpen) {
      options.onClose?.();
    }
  }

  function onSummaryClick(event: MouseEvent): void {
    if (isDisabled()) {
      event.preventDefault();
    }
  }

  async function onToggle(): Promise<void> {
    const el = menuRef.value;
    const isNowOpen = Boolean(el?.open);
    if (isNowOpen && isDisabled()) {
      close({ restoreFocus: false });
      return;
    }
    const wasOpen = openState.value;
    openState.value = isNowOpen;
    if (!isNowOpen) {
      if (wasOpen) {
        options.onClose?.();
      }
      return;
    }
    await nextTick();
    if (!menuRef.value?.open) return;
    const menuEl = menuSelector ? menuRef.value.querySelector<HTMLElement>(menuSelector) : null;
    menuEl?.scrollIntoView({ block: 'nearest' });
    if (selectedSelector) {
      const selectedEl = (menuEl ?? menuRef.value).querySelector<HTMLElement>(selectedSelector);
      selectedEl?.scrollIntoView({ block: 'nearest' });
    }
    options.onOpen?.();
  }

  function onEscape(event: KeyboardEvent): void {
    if (!menuRef.value?.open) return;
    event.preventDefault();
    event.stopPropagation();
    close({ restoreFocus: true });
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      onEscape(event);
    }
  }

  function handleOutsidePointerDown(event: PointerEvent): void {
    const el = menuRef.value;
    if (!el?.open) return;
    if (event.target instanceof Node && !el.contains(event.target)) {
      close({ restoreFocus: false });
    }
  }

  if (options.disabled !== undefined) {
    watch(
      () => isDisabled(),
      disabled => {
        if (disabled) {
          close({ restoreFocus: false });
        }
      },
    );
  }

  onMounted(() => {
    document.addEventListener('pointerdown', handleOutsidePointerDown);
  });

  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', handleOutsidePointerDown);
  });

  return {
    menuRef,
    open: readonly(openState),
    close,
    onToggle,
    onSummaryClick,
    onEscape,
    onKeydown,
  };
}
