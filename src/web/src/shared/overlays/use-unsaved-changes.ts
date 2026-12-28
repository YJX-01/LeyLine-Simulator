/**
 * Unsaved-changes guard shared by `OverlayDialog` and local editors.
 * Coordinates dialog close interception, async save continuation, and `beforeunload` warnings.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

/** Interceptor invoked before closing a dialog; call `close` to proceed or `cancel` to abort. */
export type BeforeDialogClose = (close: () => void, cancel?: () => void) => void;

/** Registry allowing shell navigation to query dirty state and request guarded dialog closes. */
export const overlayDialogClose = new WeakMap<HTMLDialogElement, {
  isDirty: () => boolean;
  close: (closed: () => void, canceled: () => void) => void;
}>();

/**
 * Protect a local editor draft. Its owner decides how and where to save.
 * Blocks re-entrant leave requests while a save is pending; return `'pending'` from `save`
 * when completion will be signaled later via `finishSave()`.
 */
export function useUnsavedChanges(dirty: Readonly<Ref<boolean>>) {
  const discardOpen = ref(false);
  const saving = ref(false);
  let leaveAction: (() => void) | undefined;
  let cancelAction: (() => void) | undefined;
  let waitingForSave = false;

  const requestLeave: BeforeDialogClose = (action, cancel) => {
    if (saving.value || waitingForSave) {
      cancel?.();
      return;
    }
    if (dirty.value) {
      leaveAction = action;
      cancelAction = cancel;
      discardOpen.value = true;
    } else {
      action();
    }
  };

  function reset() {
    discardOpen.value = false;
    leaveAction = undefined;
    cancelAction = undefined;
    waitingForSave = false;
  }

  function cancelDiscard() {
    const action = cancelAction;
    reset();
    action?.();
  }

  function discardChanges() {
    const action = leaveAction;
    reset();
    action?.();
  }

  function finishSave() {
    // Completes a deferred leave initiated when `saveAndLeave`'s callback returned `'pending'`.
    if (!waitingForSave) return;
    discardChanges();
  }

  async function saveAndLeave(save: () => boolean | 'pending' | Promise<boolean | 'pending'>) {
    if (saving.value) return;
    const action = leaveAction;
    discardOpen.value = false;
    saving.value = true;
    waitingForSave = true;
    try {
      const result = await save();
      if (result === true) {
        reset();
        action?.();
      } else if (result !== 'pending') {
        cancelDiscard();
      }
    } catch {
      cancelDiscard();
    } finally {
      saving.value = false;
    }
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    if (dirty.value) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  onMounted(() => window.addEventListener('beforeunload', beforeUnload));
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));

  return {
    discardOpen,
    saving,
    requestLeave,
    cancelDiscard,
    discardChanges,
    saveAndLeave,
    finishSave,
  };
}
