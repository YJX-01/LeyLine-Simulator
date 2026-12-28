/**
 * Cross-platform plain-text clipboard writer with Electron IPC and browser fallbacks.
 *
 * Preference order: desktop preload IPC (`bridge.writeClipboard`), async Web Clipboard API,
 * and a temporary read-only `<textarea>` with `document.execCommand('copy')`.
 */
import { getDesktopBridge } from './desktop';

function copyWithExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
    return false;
  }
  const activeElement = typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  // Mount inside an open <dialog> so modal focus-trapping does not block selection/copy.
  const container = activeElement?.closest('dialog') ?? document.body;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  container.appendChild(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } finally {
    textarea.remove();
    activeElement?.focus({ preventScroll: true });
  }
  return copied;
}

/** Write plain text to the system clipboard using desktop IPC, Clipboard API, or execCommand fallback. */
export async function writeClipboardText(text: string): Promise<void> {
  const bridge = getDesktopBridge();
  if (bridge?.writeClipboard) {
    await bridge.writeClipboard(text);
    return;
  }
  let clipboardError: unknown;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (error) {
      clipboardError = error;
    }
  }
  if (copyWithExecCommand(text)) return;
  if (clipboardError instanceof Error && clipboardError.message) {
    throw new Error(`当前环境拒绝写入剪贴板（${clipboardError.message}），请改用“导出圣遗物”。`);
  }
  throw new Error('当前环境不支持直接写入剪贴板，请改用“导出圣遗物”。');
}
