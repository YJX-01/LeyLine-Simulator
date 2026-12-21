import { evaluateTimeline } from '@leyline/engine';
import { formatJson, projectSchema, type Project } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { ref, type Ref } from 'vue';
import { packDocument, readWorkbenchDocument } from '../../domain/shared/content-document';
import { downloadJson } from '../../domain/shared/download';
import { fileSignature } from '../../domain/shared/file-signature';
import { hydrateProjectActionStates, syncProjectBuiltinDefinitions } from '../../domain/workbench/action-states-hydration';
import { importProject, validateProject } from '../../domain/workbench/workbench-project';
import { getDesktopBridge } from '../../platform/desktop';
import { removeInvalidStorageKey } from '../../platform/local-cache-cleanup';

export const maxProjectBytes = 8 * 1024 * 1024;
export const recoveryKey = storageKeyFor('axis-recovery');
export const recoveryWriteError = '本地恢复副本写入失败，请保存项目文件以保留修改。';

export const recoveryKeyFor = (accountId: string) => `${recoveryKey}:${accountId}`;

export function inspectRecoveryEnvelope(raw: string): { valid: boolean; accountId?: string } {
  try {
    const parsed = JSON.parse(raw) as { kind?: unknown; document?: { accountId?: unknown } };
    if (!parsed || typeof parsed !== 'object' || parsed.kind !== 'axis-recovery') return { valid: false };
    return {
      valid: true,
      accountId: typeof parsed.document?.accountId === 'string' ? parsed.document.accountId : undefined,
    };
  } catch {
    return { valid: false };
  }
}

export function readRecoveryRaw(accountId: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const primary = localStorage.getItem(recoveryKey);
    if (primary !== null) {
      const info = inspectRecoveryEnvelope(primary);
      if (!info.valid) {
        removeInvalidStorageKey(recoveryKey);
      } else if (info.accountId === undefined || info.accountId === accountId) {
        return primary;
      }
    }
    const scopedKey = recoveryKeyFor(accountId);
    const scoped = localStorage.getItem(scopedKey);
    if (scoped !== null) {
      if (!inspectRecoveryEnvelope(scoped).valid) {
        removeInvalidStorageKey(scopedKey);
        return null;
      }
      return scoped;
    }
    return null;
  } catch {
    return null;
  }
}

export function hasRecoveryFor(accountId: string): boolean {
  return readRecoveryRaw(accountId) !== null;
}

export function clearRecoveryFor(accountId: string): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.removeItem !== 'function') return;
  try {
    localStorage.removeItem(recoveryKeyFor(accountId));
    const primary = localStorage.getItem(recoveryKey);
    if (primary !== null) {
      const info = inspectRecoveryEnvelope(primary);
      if (!info.valid || info.accountId === undefined || info.accountId === accountId) {
        localStorage.removeItem(recoveryKey);
      }
    }
  } catch { /* Ignore storage cleanup errors. */ }
}

export function clearPrimaryRecoveryKey(): void {
  if (typeof localStorage === 'undefined' || typeof localStorage.removeItem !== 'function') return;
  try { localStorage.removeItem(recoveryKey); } catch { /* ignore */ }
}

export function parseRecoveryDocument(content: string): { next: Project; previousSaved: string | null } {
  if (new TextEncoder().encode(content).byteLength > maxProjectBytes) throw new Error('恢复副本超过大小限制。');
  return readWorkbenchDocument('axis-recovery', JSON.parse(content), data => {
    const input = data as { project: unknown; savedProject: unknown };
    return {
      next: validateProject(input.project),
      previousSaved: input.savedProject ? fileSignature(projectSchema.parse(input.savedProject)) : null,
    };
  }, content);
}

export function validateProjectReplacement(input: unknown): Project {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`项目格式无效：${parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('；')}。当前项目保持不变。`);
  }
  const evaluated = evaluateTimeline(parsed.data);
  if (evaluated.status === 'invalid') {
    throw new Error(`项目引用或计算规则无效：${evaluated.diagnostics.slice(0, 3).map(issue => `${issue.path}: ${issue.message}`).join('；')}。当前项目保持不变。`);
  }
  return parsed.data;
}

export async function importAndSyncProjectContent(content: string): Promise<Project> {
  const imported = importProject(content);
  const { project: synced } = await syncProjectBuiltinDefinitions(imported);
  return hydrateProjectActionStates(synced);
}

export async function syncRecoveredProject(next: Project): Promise<Project | null> {
  const { project: synced, updated } = await syncProjectBuiltinDefinitions(next);
  const beforeActionsSig = JSON.stringify(synced.actionStates?.map(s => [s.actorId, s.actions.actions]) ?? []);
  const hydrated = await hydrateProjectActionStates(synced);
  const actionsUpdated = JSON.stringify(hydrated.actionStates?.map(s => [s.actorId, s.actions.actions]) ?? []) !== beforeActionsSig;
  return (updated || actionsUpdated) ? hydrated : null;
}

export function hasDesktopBridge(): boolean {
  return Boolean(getDesktopBridge());
}

export async function readNativeProjectContent(): Promise<{ available: boolean; content: string | null }> {
  const bridge = getDesktopBridge();
  if (!bridge) return { available: false, content: null };
  const content = await bridge.openProject();
  if (content !== null && new TextEncoder().encode(content).byteLength > maxProjectBytes) {
    throw new Error('项目超过 8 MiB，当前项目保持不变。');
  }
  return { available: true, content };
}

export async function readBrowserProjectContent(file: File): Promise<string> {
  if (file.size > maxProjectBytes) throw new Error('项目文件超过 8 MiB，当前项目保持不变。');
  return file.text();
}

export type SaveProjectFileResult =
  | { status: 'saved'; snapshot: string; notice: string }
  | { status: 'cancelled'; notice: string }
  | { status: 'invalid'; error: string }
  | { status: 'oversized'; error: string };

export async function writeProjectFile(project: Project): Promise<SaveProjectFileResult> {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success || evaluateTimeline(parsed.data).status === 'invalid') {
    return { status: 'invalid', error: '请先修正非法数值、引用或计算规则再保存；未知条件可以保留。' };
  }
  const snapshot = fileSignature(parsed.data);
  const portable = packDocument('axis', parsed.data);
  const content = formatJson(portable);
  if (new TextEncoder().encode(content).byteLength > maxProjectBytes) {
    return { status: 'oversized', error: '项目超过 8 MiB，未写入文件。' };
  }
  const bridge = getDesktopBridge();
  if (bridge) {
    const saved = await bridge.saveProject(content);
    if (!saved) {
      return { status: 'cancelled', notice: '已取消轴项目保存，当前编辑保留。' };
    }
    return { status: 'saved', snapshot, notice: '项目已保存，包含完整轴、定义、候选配装及未知条件。' };
  }
  downloadJson(portable, `${parsed.data.id}.json`);
  return { status: 'saved', snapshot, notice: '已导出项目文件。再次打开该文件即可重新求值。' };
}

export function createAxisRecoveryController(deps: {
  getAccountId: () => string;
  project: Ref<Project>;
  savedSnapshot: Ref<string | null>;
  autosavedSnapshot: Ref<string | null>;
  lastAutosaveAt: Ref<number | null>;
  error: Ref<string>;
  getAutosaveConfig: () => { enabled: boolean; intervalSeconds: number };
  isPersisted: () => boolean;
  markPersisted: () => void;
}) {
  const recoveryAvailable = ref(hasRecoveryFor(deps.getAccountId()));
  let autosaveTimer: ReturnType<typeof setInterval> | undefined;

  function refreshAvailability(accountId: string = deps.getAccountId()): void {
    recoveryAvailable.value = hasRecoveryFor(accountId);
  }

  function writeRecovery(markAutosaved: boolean): boolean {
    // Invalid editor drafts stay in memory; never overwrite the last recoverable input.
    const parsed = projectSchema.safeParse(deps.project.value);
    if (!parsed.success) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const accountId = deps.getAccountId();
      const content = JSON.stringify(packDocument('axis-recovery', {
        accountId,
        project: parsed.data,
        savedProject: deps.savedSnapshot.value ? JSON.parse(deps.savedSnapshot.value) : null,
      }));
      if (new TextEncoder().encode(content).byteLength > maxProjectBytes) return false;
      localStorage.setItem(recoveryKey, content);
      try { localStorage.setItem(recoveryKeyFor(accountId), content); } catch { /* Secondary per-account copy is best-effort. */ }
      recoveryAvailable.value = true;
      deps.markPersisted();
      if (deps.error.value === recoveryWriteError) deps.error.value = '';
      if (markAutosaved) {
        const sig = fileSignature(parsed.data);
        if (deps.savedSnapshot.value !== sig) {
          deps.autosavedSnapshot.value = sig;
          deps.lastAutosaveAt.value = Date.now();
        }
      }
      return true;
    } catch {
      deps.error.value = recoveryWriteError;
      return false;
    }
  }

  function runAutosave(): boolean {
    if (!deps.getAutosaveConfig().enabled) return false;
    if (deps.isPersisted()) return false;
    return writeRecovery(true);
  }

  function restartAutosaveTimer(): void {
    if (autosaveTimer !== undefined) {
      clearInterval(autosaveTimer);
      autosaveTimer = undefined;
    }
    const { enabled, intervalSeconds } = deps.getAutosaveConfig();
    if (!enabled || intervalSeconds < 5) return;
    autosaveTimer = setInterval(() => {
      runAutosave();
    }, intervalSeconds * 1000);
  }

  function dispose(): void {
    if (autosaveTimer !== undefined) {
      clearInterval(autosaveTimer);
      autosaveTimer = undefined;
    }
  }

  return {
    recoveryAvailable,
    refreshAvailability,
    writeRecovery,
    runAutosave,
    restartAutosaveTimer,
    dispose,
  };
}
