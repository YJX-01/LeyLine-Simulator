<script setup lang="ts">
/**
 * Modal `<dialog>` shell supporting nested dialogs, guarded close, and focus restoration.
 * - Registers `{ isDirty, close }` in `overlayDialogClose` so outer navigation shares `beforeClose`.
 * - Dismisses on backdrop click only when both pointerdown and click land outside the dialog box.
 * - Stops `Escape` and native `cancel` from bubbling to parent dialogs or bypassing `beforeClose`.
 * - Recovers focus via `MutationObserver` only when this dialog is the topmost open modal.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import UiCloseButton from '../ui/UiCloseButton.vue';
import { overlayDialogClose, type BeforeDialogClose } from './use-unsaved-changes';

const props = defineProps<{
  title: string;
  compact?: boolean;
  editor?: boolean;
  size?: 'filter';
  stickyFooter?: boolean;
  centerTitle?: boolean;
  dirty?: boolean;
  beforeClose?: BeforeDialogClose;
}>();

const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();

function requestClose(closed?: () => void, canceled?: () => void) {
  const finish = () => {
    emit('close');
    closed?.();
  };
  if (props.beforeClose) props.beforeClose(finish, canceled);
  else finish();
}

let pressedBackdrop = false;

function outside(event: MouseEvent) {
  const bounds = dialog.value?.getBoundingClientRect();
  return !!bounds && (
    event.clientX < bounds.left
    || event.clientX > bounds.right
    || event.clientY < bounds.top
    || event.clientY > bounds.bottom
  );
}

function backdropClick(event: MouseEvent) {
  if (event.target === dialog.value && pressedBackdrop && outside(event)) requestClose();
  pressedBackdrop = false;
}

function cancel(event: Event) {
  // Ignore cancel events bubbling from nested controls or inner dialogs.
  if (event.target !== dialog.value) return;
  event.preventDefault();
  event.stopPropagation();
  requestClose();
}

let previous: HTMLElement | null = null;
let sourceLibrary: Element | null = null;
let fromEmptyList = false;
let focusObserver: MutationObserver | undefined;

function recoverFocus() {
  const current = dialog.value;
  const active = document.activeElement;
  if (!current?.open || Array.from(document.querySelectorAll('dialog[open]')).at(-1) !== current) return;
  if (
    current.contains(active)
    && active instanceof HTMLElement
    && !active.matches(':disabled')
    && active.getClientRects().length
  ) {
    return;
  }
  current.querySelector<HTMLElement>('[autofocus]')?.focus({ preventScroll: true });
}

onMounted(() => {
  previous = document.activeElement as HTMLElement;
  fromEmptyList = !!previous?.closest('.library-empty');
  if (fromEmptyList || (previous?.closest('[data-card-action]') && !previous.closest('dialog'))) {
    sourceLibrary = previous?.closest('.library-page') ?? null;
  }
  dialog.value?.showModal();
  focusObserver = new MutationObserver(() => queueMicrotask(recoverFocus));
  if (dialog.value) {
    overlayDialogClose.set(dialog.value, { isDirty: () => !!props.dirty, close: requestClose });
    focusObserver.observe(dialog.value, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'style', 'open'],
    });
  }
});

onBeforeUnmount(() => {
  focusObserver?.disconnect();
  if (dialog.value) {
    overlayDialogClose.delete(dialog.value);
    dialog.value.close();
  }
  queueMicrotask(() => {
    if (previous?.isConnected) {
      previous.focus({ preventScroll: true });
    } else if (sourceLibrary?.isConnected) {
      // Fall back to the library toolbar when deleting/changing a card detached the original trigger.
      const toolbar = sourceLibrary.querySelector('.library-toolbar');
      const create = fromEmptyList ? toolbar?.querySelector<HTMLElement>('.library-primary-action') : undefined;
      const target = create ?? toolbar?.querySelector<HTMLInputElement>('input');
      target?.focus({ preventScroll: true });
    }
  });
});
</script>

<template>
  <dialog
    ref="dialog"
    class="workbench-dialog"
    :class="{
      'compact-dialog': compact,
      'editor-dialog': editor,
      'filter-dialog': size === 'filter',
      'sticky-footer-dialog': stickyFooter,
      'center-title-dialog': centerTitle,
    }"
    :aria-label="title"
    @keydown.esc.prevent.stop="requestClose()"
    @cancel="cancel"
    @pointerdown="pressedBackdrop = $event.target === dialog && outside($event)"
    @click="backdropClick"
  >
    <header :class="{ 'has-secondary': !!$slots['header-secondary'] }">
      <div v-if="$slots['header-leading']" class="dialog-leading">
        <slot name="header-leading" />
      </div>
      <slot name="title">
        <h2>{{ title }}</h2>
      </slot>
      <div class="dialog-trailing">
        <div v-if="$slots['header-trailing']" class="dialog-extra">
          <slot name="header-trailing" />
        </div>
        <div v-if="$slots['header-secondary']" class="dialog-secondary">
          <slot name="header-secondary" />
        </div>
        <UiCloseButton autofocus :label="`关闭${title}`" @click="requestClose()" />
      </div>
    </header>
    <div class="dialog-content">
      <slot />
    </div>
    <footer v-if="$slots.footer">
      <slot name="footer" />
    </footer>
  </dialog>
</template>
