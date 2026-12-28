/**
 * Shared behavior for native `<details>` dropdown pickers.
 *
 * Centralizes disabled guarding, `Escape` interception (stops propagation so an
 * enclosing `<dialog>` stays open while the menu closes), outside `pointerdown`
 * dismissal, focus restoration to `<summary>`, and scrolling the opened menu
 * and currently selected item into view.
 */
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
  isOpen: Readonly<Ref<boolean>>;
  closeDropdown: (options?: DetailsDropdownCloseOptions) => void;
  onToggle: () => Promise<void>;
  onSummaryClick: (event: MouseEvent) => void;
  onEscape: (event: KeyboardEvent) => void;
}

/**
 * Enhances a `<details>` element into an accessible dropdown menu.
 * Returns template refs and event handlers wired onto `<details>` and `<summary>`.
 */
export function useDetailsDropdown(options: UseDetailsDropdownOptions = {}): UseDetailsDropdownReturn {
  const menuRef = ref<HTMLDetailsElement>();
  const openState = ref(false);
  const menuSelector = options.menuSelector ?? '.picker-menu';
  const selectedSelector = options.selectedSelector === undefined ? '[aria-pressed="true"]' : options.selectedSelector;

  function isDisabled(): boolean {
    return Boolean(toValue(options.disabled));
  }

  function closeDropdown(closeOptions: DetailsDropdownCloseOptions = {}): void {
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
      closeDropdown({ restoreFocus: false });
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
    // Wait until the browser lays out the newly opened menu before scrolling.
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

  // Stop Escape before parent dialogs or overlays close underneath the dropdown.
  function onEscape(event: KeyboardEvent): void {
    if (!menuRef.value?.open) return;
    event.preventDefault();
    event.stopPropagation();
    closeDropdown({ restoreFocus: true });
  }

  // Leave focus where the user clicked when dismissing via outside pointer input.
  function handleOutsidePointerDown(event: PointerEvent): void {
    const el = menuRef.value;
    if (!el?.open) return;
    if (event.target instanceof Node && !el.contains(event.target)) {
      closeDropdown({ restoreFocus: false });
    }
  }

  if (options.disabled !== undefined) {
    watch(
      () => isDisabled(),
      disabled => {
        if (disabled) {
          closeDropdown({ restoreFocus: false });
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
    isOpen: readonly(openState),
    closeDropdown,
    onToggle,
    onSummaryClick,
    onEscape,
  };
}
