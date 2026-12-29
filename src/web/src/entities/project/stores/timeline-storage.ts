import { evaluateTimeline } from '@leyline/engine';
import { canonicalJson as fileSignature, formatJson, projectSchema, type Project } from '@leyline/schema';
import { ref, type Ref } from 'vue';
import { packDocument } from '../../../shared/lib/content-document';
import { downloadJson } from '../../../shared/lib/download';
import { hydrateProjectActorActions, syncProjectBuiltinDefinitions } from '../../combat/project/hydration';
import { importProject } from '../../combat/project/mutations';
import {
  deleteAxisRecovery,
  getAxisRecovery,
  hydrateAxisRecoveries,
  setAxisRecovery,
} from '../../account/storage/account-vault';
import { packAxisRecoveryContent } from '../../account/storage/saved-timeline';
import { getDesktopBridge } from '../../../shared/platform/desktop';

export const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const recoveryWriteError = '本地暂存副本写入失败，请导出轴文件以保留修改。';
const STAGE_DEBOUNCE_MS = 800;

function isValidRecoveryEnvelope(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as { kind?: unknown };
    return Boolean(parsed && typeof parsed === 'object' && parsed.kind === 'axis-recovery');
  } catch {
    return false;
  }
}

export function readRecoveryRaw(accountId: string): string | null {
  const raw = getAxisRecovery(accountId);
  if (raw === null) return null;
  if (!isValidRecoveryEnvelope(raw)) {
    deleteAxisRecovery(accountId);
    return null;
  }
  return raw;
}

export async function importAndSyncProjectContent(content: string): Promise<Project> {
  const imported = importProject(content);
  const { project: synced } = await syncProjectBuiltinDefinitions(imported);
  return hydrateProjectActorActions(synced);
}

export async function syncRecoveredProject(next: Project): Promise<Project | null> {
  const { project: synced, updated } = await syncProjectBuiltinDefinitions(next);
  const beforeActionsSig = JSON.stringify(synced.actorActions?.map(entry => [entry.actorId, entry.actions.actions]) ?? []);
  const hydrated = await hydrateProjectActorActions(synced);
  const actionsUpdated = JSON.stringify(hydrated.actorActions?.map(entry => [entry.actorId, entry.actions.actions]) ?? []) !== beforeActionsSig;
  return (updated || actionsUpdated) ? hydrated : null;
}

export async function writeProjectFile(project: Project): Promise<
  | { status: 'saved'; snapshot: string; notice: string }
  | { status: 'cancelled'; notice: string }
  | { status: 'invalid'; error: string }
  | { status: 'oversized'; error: string }
> {
  const parsed = projectSchema.safeParse(project);
  if (!parsed.success || evaluateTimeline(parsed.data).status === 'invalid') {
    return { status: 'invalid', error: '请先修正非法数值、引用或计算规则再保存；未知条件可以保留。' };
  }
  const snapshot = fileSignature(parsed.data);
  const portable = packDocument('axis', parsed.data);
  const content = formatJson(portable);
  if (new TextEncoder().encode(content).byteLength > MAX_PROJECT_BYTES) {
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

export function createTimelineRecoveryController(deps: {
  getAccountId: () => string;
  project: Ref<Project>;
  savedSnapshot: Ref<string | null>;
  savedTimelineId: Ref<string | null>;
  autosavedSnapshot: Ref<string | null>;
  lastAutosaveAt: Ref<number | null>;
  error: Ref<string>;
  getAutosaveConfig: () => { enabled: boolean; intervalSeconds: number };
  isPersisted: () => boolean;
  markPersisted: () => void;
  hasContent: () => boolean;
  onHydrated?: () => void;
}) {
  const recoveryAvailable = ref(readRecoveryRaw(deps.getAccountId()) !== null);
  let autosaveTimer: ReturnType<typeof setInterval> | undefined;
  let stageDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function clearDebounce(): void {
    if (stageDebounceTimer !== undefined) {
      clearTimeout(stageDebounceTimer);
      stageDebounceTimer = undefined;
    }
  }

  function refreshAvailability(accountId: string = deps.getAccountId()): void {
    recoveryAvailable.value = readRecoveryRaw(accountId) !== null;
  }

  void hydrateAxisRecoveries().then(() => {
    if (disposed) return;
    refreshAvailability();
    deps.onHydrated?.();
  });

  function writeRecovery(markAutosaved: boolean): boolean {
    clearDebounce();
    const parsed = projectSchema.safeParse(deps.project.value);
    if (!parsed.success) return false;
    try {
      const accountId = deps.getAccountId();
      const content = packAxisRecoveryContent({
        accountId,
        project: parsed.data,
        savedProject: deps.savedSnapshot.value ? JSON.parse(deps.savedSnapshot.value) : null,
        savedTimelineId: deps.savedTimelineId.value,
      });
      if (new TextEncoder().encode(content).byteLength > MAX_PROJECT_BYTES) return false;
      setAxisRecovery(accountId, content);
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

  function scheduleDebouncedStage(): void {
    clearDebounce();
    if (!deps.getAutosaveConfig().enabled) return;
    if (deps.isPersisted() || !deps.hasContent()) return;
    stageDebounceTimer = setTimeout(() => {
      stageDebounceTimer = undefined;
      if (!deps.isPersisted() && deps.hasContent()) writeRecovery(true);
    }, STAGE_DEBOUNCE_MS);
  }

  function flushStageIfDirty(): void {
    clearDebounce();
    if (deps.isPersisted() || !deps.hasContent()) return;
    writeRecovery(true);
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

  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') flushStageIfDirty();
  };
  const handlePageUnload = () => {
    flushStageIfDirty();
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', handlePageUnload);
    window.addEventListener('beforeunload', handlePageUnload);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function dispose(): void {
    disposed = true;
    clearDebounce();
    if (autosaveTimer !== undefined) {
      clearInterval(autosaveTimer);
      autosaveTimer = undefined;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', handlePageUnload);
      window.removeEventListener('beforeunload', handlePageUnload);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  }

  return {
    recoveryAvailable,
    refreshAvailability,
    writeRecovery,
    runAutosave,
    scheduleDebouncedStage,
    flushStageIfDirty,
    clearDebounce,
    restartAutosaveTimer,
    dispose,
  };
}
