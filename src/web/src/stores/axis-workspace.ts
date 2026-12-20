import { DocumentReadError } from '../domain/shared/content-document';
import { safeParseProjectEdit, type Project } from '@leyline/schema';
import { defineStore } from 'pinia';
import { computed, ref, watch, onScopeDispose } from 'vue';
import { spawnActionChildren } from '@leyline/engine';
import { createEmptyProject, importProject } from '../domain/workbench/workbench-project';
import { fileSignature } from '../domain/shared/file-signature';
import { assertTimelineLayersUnlocked, removeTimelineBuffsForActor } from '../domain/timeline';
import { useAccountStore } from './account';
import { useAxisEditorStore } from './axis-editor';
import { useCalculatorSessionStore } from './calculator-session';
import { useLibraryPreferencesStore } from './library-preferences';
import { createAxisHistoryController, type AccountAxisSession } from './axis-workspace-history';
import { cloneProjectShallowHeavy, fastProjectSignature, markHeavySubtreesRaw } from './axis-workspace-signature';
import {
  clearPrimaryRecoveryKey,
  clearRecoveryFor,
  createAxisRecoveryController,
  hasDesktopBridge,
  importAndSyncProjectContent,
  parseRecoveryDocument,
  readBrowserProjectContent,
  readNativeProjectContent,
  readRecoveryRaw,
  syncRecoveredProject,
  validateProjectReplacement,
  writeProjectFile,
} from './axis-workspace-storage';
import { createAxisWorkerController } from './axis-workspace-worker';

function hasSelectionTarget(target: Project, id: string): boolean {
  return target.timeline.some(record => record.id === id)
    || Boolean(target.buffs?.some(buff => buff.id === id));
}

function resolveFallbackSelection(target: Project, actorId: string, selectedId: string): { actorId: string; selectedId: string; clearedSelected: boolean } {
  const nextActorId = target.candidate.actors.some(entry => entry.id === actorId) ? actorId : (target.candidate.actors[0]?.id ?? '');
  const clearedSelected = !hasSelectionTarget(target, selectedId);
  const nextSelectedId = clearedSelected ? (target.timeline.find(record => record.kind === 'damage')?.id ?? target.timeline[0]?.id ?? '') : selectedId;
  return { actorId: nextActorId, selectedId: nextSelectedId, clearedSelected };
}

function hasEditableProjectSession(project: Project, savedSnapshot: string | null, editVersion: number, historyLen: number, futureLen: number): boolean {
  return editVersion > 0 || historyLen > 0 || futureLen > 0 || savedSnapshot !== null
    || project.timeline.length > 0 || project.candidate.actors.length > 0 || Boolean(project.name);
}

function cleanupOrphanedBuffs(prev: Project, draft: Project): void {
  if (draft.buffs === undefined) return;
  const nextActorIds = new Set(draft.candidate.actors.map(entry => entry.id));
  for (const prevActor of prev.candidate.actors) {
    if (!nextActorIds.has(prevActor.id)) removeTimelineBuffsForActor(draft, prevActor.id);
  }
  const nextTimelineIds = new Set(draft.timeline.map(entry => entry.id));
  draft.buffs = draft.buffs.filter(buff => !buff.parentId || nextTimelineIds.has(buff.parentId));
}

function expandAddedActions(
  prev: Project,
  draft: Project,
  lockedLayers: Parameters<typeof assertTimelineLayersUnlocked>[2],
  options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; alreadyExpanded?: boolean },
): void {
  const skipSpawn = Boolean(options?.skipSpawn || options?.alreadyExpanded);
  assertTimelineLayersUnlocked(prev, draft, lockedLayers, skipSpawn ? 'expanded' : 'edit');
  if (skipSpawn) return;
  const beforeIds = new Set(prev.timeline.map(record => record.id));
  const addedRecords = draft.timeline.filter(record => !beforeIds.has(record.id));
  const existingDerivedParentIds = new Set(
    draft.timeline
      .map(record => record.derivedFrom?.actionRecordId)
      .filter((id): id is string => Boolean(id)),
  );
  const addedActionIds = addedRecords
    .filter(record => record.kind === 'action' && !existingDerivedParentIds.has(record.id))
    .map(record => record.id);
  if (addedActionIds.length > 0) {
    spawnActionChildren(draft, addedActionIds, { spawnBuffs: !options?.skipBuffSpawn });
    assertTimelineLayersUnlocked(prev, draft, lockedLayers, 'expanded');
  }
}

export const useAxisWorkspaceStore = defineStore('axis-workspace', () => {
  const accountStore = useAccountStore();
  const calculatorSession = useCalculatorSessionStore();
  const preferences = useLibraryPreferencesStore();
  const editor = useAxisEditorStore();
  let currentAccountId = accountStore.account.id;
  const accountSessions = new Map<string, AccountAxisSession>();
  const project = ref(markHeavySubtreesRaw(createEmptyProject(undefined, preferences.timelineTiming)));
  const savedSnapshot = ref<string | null>(null);
  const autosavedSnapshot = ref<string | null>(null);
  const lastAutosaveAt = ref<number | null>(null);
  const actorId = ref(project.value.candidate.actors[0]?.id ?? '');
  const selectedId = ref(project.value.timeline.find(record => record.kind === 'damage')?.id ?? '');
  const notice = ref('当前为空轴，请先准备队伍并记录动作。');
  const error = ref('');
  const unreadDocument = ref('');
  const busy = ref(false);
  const historyCtrl = createAxisHistoryController();
  const { canUndo, canRedo } = historyCtrl;
  let observedSnapshot: Project = cloneProjectShallowHeavy(project.value);
  let observedSig = fastProjectSignature(observedSnapshot);
  const signatureRevision = ref(0);
  let lastCommandError = '';
  let suppressHistory = false;
  let suppressWatch = false;
  let session = 0;
  let revision = 0;
  let editVersion = 0;
  let persistedVersion = 0;

  const workerCtrl = createAxisWorkerController({
    project, error, getSession: () => session, getRevision: () => revision,
  });
  const { result, projectionResult, runState, run, cancelRun } = workerCtrl;
  const recoveryCtrl = createAxisRecoveryController({
    getAccountId: () => currentAccountId, project, savedSnapshot, autosavedSnapshot, lastAutosaveAt, error,
    getAutosaveConfig: () => preferences.axisAutosave,
    isPersisted: () => editVersion === persistedVersion,
    markPersisted: () => { persistedVersion = editVersion; },
  });
  const { recoveryAvailable, runAutosave } = recoveryCtrl;

  function applyProjectValue(next: Project, suppressHist: boolean): void {
    if (suppressHist) suppressHistory = true;
    suppressWatch = true;
    try { project.value = next; } finally { suppressWatch = false; if (suppressHist) suppressHistory = false; }
    observedSnapshot = cloneProjectShallowHeavy(next);
    observedSig = fastProjectSignature(observedSnapshot);
    signatureRevision.value++;
  }

  function repairSelection(clearBuffBar = true): void {
    const next = resolveFallbackSelection(project.value, actorId.value, selectedId.value);
    actorId.value = next.actorId;
    selectedId.value = next.selectedId;
    if (clearBuffBar && next.clearedSelected) editor.clearBuffBarSelection();
  }

  watch(project, () => {
    if (suppressWatch) return;
    const nextSig = fastProjectSignature(project.value);
    if (nextSig === observedSig) return;
    if (!suppressHistory) { historyCtrl.push(observedSnapshot); editVersion++; }
    observedSnapshot = cloneProjectShallowHeavy(project.value);
    observedSig = nextSig; signatureRevision.value++; revision++; run();
  }, { deep: true, flush: 'sync' });
  run();

  function switchAccountSession(nextAccountId: string, prevAccountId: string): void {
    if (!nextAccountId || nextAccountId === prevAccountId) return;
    if (prevAccountId && hasEditableProjectSession(project.value, savedSnapshot.value, editVersion, historyCtrl.history.value.length, historyCtrl.future.value.length)) {
      accountSessions.set(prevAccountId, {
        project: cloneProjectShallowHeavy(project.value),
        savedSnapshot: savedSnapshot.value, autosavedSnapshot: autosavedSnapshot.value, lastAutosaveAt: lastAutosaveAt.value,
        actorId: actorId.value, selectedId: selectedId.value, notice: notice.value, error: error.value,
        unreadDocument: unreadDocument.value, ...historyCtrl.capture(),
        editVersion, persistedVersion, editor: editor.captureSessionState(),
      });
    }
    currentAccountId = nextAccountId;
    const restored = accountSessions.get(nextAccountId);
    if (!restored) { resetToBlankSession(); return; }
    workerCtrl.terminate(); workerCtrl.resetEvaluationCache(); session++;
    applyProjectValue(markHeavySubtreesRaw(cloneProjectShallowHeavy(restored.project)), true);
    savedSnapshot.value = restored.savedSnapshot; autosavedSnapshot.value = restored.autosavedSnapshot; lastAutosaveAt.value = restored.lastAutosaveAt;
    actorId.value = restored.actorId; selectedId.value = restored.selectedId;
    notice.value = restored.notice; error.value = restored.error; unreadDocument.value = restored.unreadDocument; lastCommandError = '';
    historyCtrl.restore(restored); editVersion = restored.editVersion; persistedVersion = restored.persistedVersion;
    editor.restoreSessionState(restored.editor, project.value.id); recoveryCtrl.refreshAvailability(nextAccountId); run();
  }

  watch(() => accountStore.account.id, (nextId, prevId) => switchAccountSession(nextId, prevId ?? currentAccountId), { flush: 'sync' });
  watch(() => calculatorSession.evictedAccount, evicted => {
    if (!evicted) return;
    accountSessions.delete(evicted.id); clearRecoveryFor(evicted.id);
    if (evicted.id === currentAccountId) resetToBlankSession();
    else recoveryCtrl.refreshAvailability(currentAccountId);
  }, { flush: 'sync' });
  watch(() => calculatorSession.clearedAllSeq, () => {
    for (const id of accountSessions.keys()) clearRecoveryFor(id);
    clearRecoveryFor(currentAccountId); accountSessions.clear(); clearPrimaryRecoveryKey(); resetToBlankSession();
  }, { flush: 'sync' });
  watch(() => [preferences.axisAutosave.enabled, preferences.axisAutosave.intervalSeconds] as const, recoveryCtrl.restartAutosaveTimer, { immediate: true });
  onScopeDispose(() => { workerCtrl.dispose(); recoveryCtrl.dispose(); });

  /** Publish only the validated final snapshot, giving history and the Worker one revision per edit. */
  function command(edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; alreadyExpanded?: boolean }): void {
    const prev = observedSnapshot;
    const beforeSig = observedSig;
    const draft = cloneProjectShallowHeavy(prev);
    const previousSelection = selectedId.value;
    try {
      edit(draft);
      cleanupOrphanedBuffs(prev, draft);
      if (fastProjectSignature(draft) === beforeSig) return;
      expandAddedActions(prev, draft, editor.lockedLayers, options);
      const parsed = safeParseProjectEdit(prev, draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      if (!suppressHistory) { historyCtrl.push(prev); editVersion++; }
      applyProjectValue(markHeavySubtreesRaw(parsed.data), false);
      revision++; run();
      if (error.value === lastCommandError) error.value = '';
      lastCommandError = '';
    } catch (cause) {
      selectedId.value = previousSelection;
      lastCommandError = cause instanceof Error ? cause.message : '记录修改失败。';
      error.value = lastCommandError; throw cause;
    }
  }

  function applyHistoryTarget(target: Project | null, message: string): void {
    if (!target) return;
    applyProjectValue(markHeavySubtreesRaw(cloneProjectShallowHeavy(target)), true);
    repairSelection(); editVersion++; revision++; run(); notice.value = message;
  }

  const undo = () => applyHistoryTarget(historyCtrl.popUndo(observedSnapshot), '已撤销上一步编辑。');
  const redo = () => applyHistoryTarget(historyCtrl.popRedo(observedSnapshot), '已重做编辑。');

  function recover(): boolean {
    try {
      const content = readRecoveryRaw(currentAccountId);
      if (!content) { recoveryAvailable.value = false; return false; }
      const { next, previousSaved } = parseRecoveryDocument(content);
      installProject(next); savedSnapshot.value = previousSaved;
      notice.value = '已恢复本地编辑副本，并重新计算；请保存项目文件。';
      const recoveredSession = session;
      void syncRecoveredProject(next).then(hydrated => {
        if (!hydrated || session !== recoveredSession) return;
        applyProjectValue(markHeavySubtreesRaw(hydrated), true); revision++; run();
      }, () => {});
      return true;
    } catch {
      clearRecoveryFor(currentAccountId); recoveryAvailable.value = false; unreadDocument.value = '';
      notice.value = '检测到失效的本地恢复缓存，已自动清理；当前项目保持不变。'; return false;
    }
  }

  const currentSignature = computed(() => { void signatureRevision.value; return observedSig; });
  const dirty = computed(() => savedSnapshot.value === null || currentSignature.value !== savedSnapshot.value);
  const saveState = computed<'saved' | 'autosaved' | 'dirty'>(() => {
    const sig = currentSignature.value;
    if (savedSnapshot.value !== null && sig === savedSnapshot.value) return 'saved';
    if (autosavedSnapshot.value !== null && sig === autosavedSnapshot.value) return 'autosaved';
    return 'dirty';
  });
  const actor = computed(() => project.value.candidate.actors.find(entry => entry.id === actorId.value));

  function resetToBlankSession(): void {
    workerCtrl.terminate(); workerCtrl.resetEvaluationCache();
    const blank = markHeavySubtreesRaw(createEmptyProject(undefined, preferences.timelineTiming));
    session++; applyProjectValue(blank, true);
    savedSnapshot.value = null; autosavedSnapshot.value = null; lastAutosaveAt.value = null;
    actorId.value = ''; selectedId.value = ''; notice.value = '当前为空轴，请先准备队伍并记录动作。';
    error.value = ''; unreadDocument.value = ''; lastCommandError = '';
    historyCtrl.clear(); editVersion = 0; persistedVersion = 0;
    editor.restoreSessionState(undefined, blank.id); recoveryCtrl.refreshAvailability(currentAccountId); run();
  }

  function installProject(input: Project): void {
    const next = markHeavySubtreesRaw(input);
    if (next.id !== project.value.id) workerCtrl.resetEvaluationCache();
    unreadDocument.value = ''; session++; applyProjectValue(next, true);
    historyCtrl.clear(); revision++; run(); repairSelection(false);
    editor.resetProjectScopedState({ projectId: next.id, resetCursor: true });
    savedSnapshot.value = observedSig; autosavedSnapshot.value = null; lastAutosaveAt.value = null;
    persistedVersion = editVersion; error.value = '';
  }

  function replaceProject(input: unknown): void {
    installProject(validateProjectReplacement(input));
    notice.value = '项目已打开，并已按保存的定义和规则版本重新计算。';
  }

  async function importWithSync(read: () => Promise<string | null>, fallbackError: string): Promise<boolean> {
    if (busy.value) return true;
    error.value = ''; unreadDocument.value = ''; busy.value = true;
    try {
      const content = await read();
      if (content !== null) {
        installProject(await importAndSyncProjectContent(content));
        notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
      }
      return true;
    } catch (cause) {
      if (cause instanceof DocumentReadError) unreadDocument.value = cause.original;
      error.value = cause instanceof Error ? cause.message : fallbackError;
      return true;
    } finally { busy.value = false; }
  }

  function createProject(id: string = crypto.randomUUID(), preserveRecovery = false): void {
    installProject(createEmptyProject(id, preferences.timelineTiming));
    savedSnapshot.value = null; notice.value = '已新建空轴，尚未保存。请先从账号选择队伍，再记录动作与伤害。';
    if (!preserveRecovery) recoveryCtrl.writeRecovery(false);
  }

  async function saveProject(): Promise<boolean> {
    if (busy.value) return false;
    error.value = ''; const savingSession = session; busy.value = true;
    try {
      const outcome = await writeProjectFile(project.value);
      if (outcome.status === 'invalid' || outcome.status === 'oversized') { error.value = outcome.error; return false; }
      if (outcome.status === 'cancelled') { notice.value = outcome.notice; return false; }
      notice.value = outcome.notice;
      if (savingSession === session) {
        savedSnapshot.value = outcome.snapshot; autosavedSnapshot.value = null; lastAutosaveAt.value = null;
        if (preferences.axisAutosave.enabled) recoveryCtrl.writeRecovery(false);
        else if (fileSignature(project.value) === outcome.snapshot) persistedVersion = editVersion;
      }
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '保存失败，当前项目保持不变。'; return false;
    } finally { busy.value = false; }
  }

  async function openNativeProject(): Promise<boolean> {
    if (!hasDesktopBridge()) return false;
    await importWithSync(async () => (await readNativeProjectContent()).content, '打开失败，当前项目保持不变。');
    return true;
  }

  const inputFile = async (file: File): Promise<void> => {
    await importWithSync(() => readBrowserProjectContent(file), '文件读取失败，当前项目保持不变。');
  };

  function importContent(content: string): void {
    try { installProject(importProject(content)); }
    catch (cause) { unreadDocument.value = cause instanceof DocumentReadError ? cause.original : ''; throw cause; }
    notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
  }

  return { project, result, projectionResult, currentSignature, dirty, saveState, lastAutosaveAt, runAutosave, actorId, actor, selectedId, notice, error, unreadDocument, busy,
    replaceProject, importContent, createProject, saveProject, openNativeProject, inputFile,
    undo, redo, canUndo, canRedo, recover, recoveryAvailable, cancelRun, runState, run, command };
});
