import { formatJson } from '@leyline/schema';
import type { LocalAccount } from '../domain/account/account';
import { packAccountBundle, type FullAccountRecord } from '../domain/account/account-bundle';
import { exportMonaArtifacts, type MonaExportResult } from '../domain/imports/mona-export';
import { downloadJson } from '../domain/shared/download';
import { writeClipboardText } from './clipboard';
import { getDesktopBridge } from './desktop';

export interface MonaDownloadResult extends MonaExportResult {
  canceled: boolean;
}

interface MonaExportData {
  main: Parameters<typeof exportMonaArtifacts>[1];
  sets: Parameters<typeof exportMonaArtifacts>[2];
}

let cachedMonaExportData: MonaExportData | null = null;
let monaExportDataPromise: Promise<MonaExportData> | null = null;

export async function loadMonaExportData(): Promise<MonaExportData> {
  if (cachedMonaExportData) return cachedMonaExportData;
  if (!monaExportDataPromise) {
    monaExportDataPromise = (async () => {
      const { getArtifactMain, loadCatalog } = await import('@leyline/game-data');
      const [catalog, main] = await Promise.all([loadCatalog(), getArtifactMain()]);
      const loaded: MonaExportData = { main, sets: catalog.sets };
      cachedMonaExportData = loaded;
      return loaded;
    })().catch(cause => {
      monaExportDataPromise = null;
      throw cause;
    });
  }
  return monaExportDataPromise;
}

export async function saveJsonExportFile(
  value: unknown,
  filename: string,
  formattedText?: string,
): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (bridge) {
    return bridge.saveProject(formattedText ?? formatJson(value), filename);
  }
  downloadJson(value, filename);
  return true;
}

export async function saveAccountBundleFile(
  records: readonly FullAccountRecord[],
  scope: 'single' | 'all',
  activeAccountId: string,
  filename: string,
): Promise<boolean> {
  return saveJsonExportFile(packAccountBundle(records, scope, activeAccountId), filename);
}

export function formatMonaExportNotice(result: MonaExportResult, mode: 'download' | 'copy'): string {
  const unmappedNote = result.unmappedCount > 0
    ? `（含 ${result.unmappedCount} 件莫娜未收录套装，已按原名或英文标识导出：${result.unmappedSetNames.join('、')}）`
    : '';
  return mode === 'copy'
    ? `已复制 ${result.exportedCount} 件莫娜圣遗物 JSON${unmappedNote}。`
    : `已导出 ${result.exportedCount} 件莫娜圣遗物 JSON${unmappedNote}。`;
}

/**
 * Export physical artifacts in Mona v1 JSON via clipboard or file save.
 * When export data is already cached, clipboard writes start synchronously within the caller's activation tick.
 */
export async function exportMonaAccountJson(
  account: LocalAccount,
  mode: 'download' | 'copy',
): Promise<MonaDownloadResult> {
  const exportData = cachedMonaExportData ?? await loadMonaExportData();
  const result = exportMonaArtifacts(account, exportData.main, exportData.sets);
  if (result.exportedCount === 0) throw new Error('当前账号没有可导出的圣遗物库存。');
  const text = formatJson(result.document);
  if (mode === 'copy') {
    await writeClipboardText(text);
    return { ...result, canceled: false };
  }
  const filename = `${account.name || '账号'}-mona.json`;
  const saved = await saveJsonExportFile(result.document, filename, text);
  return { ...result, canceled: !saved };
}
