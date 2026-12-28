/**
 * Typed accessor for the optional Electron preload IPC bridge (`window.leylineDesktop`).
 *
 * Returns `undefined` in standard browser or non-DOM contexts so callers fall back cleanly
 * to web APIs without coupling renderer code to Electron internals.
 */

/** Native desktop capabilities optionally exposed by the Electron preload script. */
export interface DesktopBridge {
  lookupEnka?(uid: string): Promise<string>;
  openProject(): Promise<string | null>;
  saveProject(content: string, filename?: string): Promise<boolean>;
  writeClipboard?(text: string): Promise<void>;
}

declare global {
  interface Window {
    leylineDesktop?: DesktopBridge;
  }
}

/** Return the active Electron preload bridge, or `undefined` when running outside desktop mode. */
export function getDesktopBridge(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.leylineDesktop;
}
