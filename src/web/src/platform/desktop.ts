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

export function getDesktopBridge(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.leylineDesktop;
}
