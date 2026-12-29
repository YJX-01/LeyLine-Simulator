import { evaluateTimeline, spawnActionChildren, spawnStatesForRecords } from '@leyline/engine';
import { projectSchema, safeParseProjectEdit, type EvaluationResult, type Project } from '@leyline/schema';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { DocumentReadError } from '../../../shared/lib/content-document';
import { canonicalJson as fileSignature } from '@leyline/schema';
import { assertTimelineLayersUnlocked, removeTimelineBuffsForActor, type TimelineEditorSessionSnapshot } from '../timeline';
import { matchesTimelineTask, pendingTimelineResult, type AxisRequest, type AxisResponse } from '../timeline/timeline-task';
import { createEmptyProject, importProject, validateProject } from '../../combat/project/mutations';
import { useAccountStore } from '../../account/stores/account';
import { useTimelinePreferencesStore } from './timeline-preferences';
import { useCalculatorSessionStore } from './calculator-session';
import { useTimelineEditorStore } from './timeline-editor';
import { cloneProjectShallowHeavy, fastProjectSignature, markHeavySubtreesRaw } from './timeline-signature';
import { deleteAxisRecovery } from '../../account/storage/account-vault';
import {
  hasTimelineContent,
  loadSavedTimeline,
  parseAxisRecoveryContent,
  saveTimelineSnapshot,
} from '../../account/storage/saved-timeline';
import { getDesktopBridge } from '../../../shared/platform/desktop';
import {
  createTimelineRecoveryController,
  importAndSyncProjectContent,
  MAX_PROJECT_BYTES,
  readRecoveryRaw,
  syncRecoveredProject,
  writeProjectFile,
} from './timeline-storage';

const MAX_HISTORY_DEPTH = 100;

interface AccountTimelineSession {
  project: Project;
  savedSnapshot: string | null;
  savedTimelineId: string | null;
  autosavedSnapshot: string | null;
  lastAutosaveAt: number | null;
  actorId: string;
  selectedId: string;
  notice: string;
  error: string;
  unreadDocument: string;
  history: Project[];
  future: Project[];
  editVersion: number;
  persistedVersion: number;
  editor: TimelineEditorSessionSnapshot;
}

function createTimelineHistoryController() {
  const history = shallowRef<Project[]>([]);
  const future = shallowRef<Project[]>([]);
  const canUndo = computed(() => history.value.length > 0);
  const canRedo = computed(() => future.value.length > 0);

  function recordSnapshot(snapshot: Project): void {
    history.value = history.value.length >= MAX_HISTORY_DEPTH
      ? [...history.value.slice(1), snapshot]
      : [...history.value, snapshot];
    future.value = [];
  }

  function popUndo(currentSnapshot: Project): Project | null {
    if (!history.value.length) return null;
    const previous = history.value[history.value.length - 1];
    history.value = history.value.slice(0, -1);
    future.value = [...future.value, currentSnapshot];
    return previous;
  }

  function popRedo(currentSnapshot: Project): Project | null {
    if (!future.value.length) return null;
    const target = future.value[future.value.length - 1];
    future.value = future.value.slice(0, -1);
    history.value = [...history.value, currentSnapshot];
    return target;
  }

  function clearHistory(): void {
    history.value = [];
    future.value = [];
  }

  function capture(): { history: Project[]; future: Project[] } {
    return {
      history: [...history.value],
      future: [...future.value],
    };
  }

  function restore(entries: { history: Project[]; future: Project[] }): void {
    history.value = [...entries.history];
    future.value = [...entries.future];
  }

  return { history, future, canUndo, canRedo, recordSnapshot, popUndo, popRedo, clearHistory, capture, restore };
}

function createTimelineWorkerController(deps: {
  project: Ref<Project>;
  error: Ref<string>;
  getSession: () => number;
  getRevision: () => number;
}) {
  const workerEnabled = typeof Worker !== 'undefined';
  const workerResult = shallowRef(pendingTimelineResult());
  const lastEvaluatedResult = shallowRef<EvaluationResult | null>(null);
  const runState = ref('尚未计算');
  let lastEvaluatedProjectId = '';
  let taskId = 0;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let currentRequest: AxisRequest | undefined;

  const result = computed(() => (workerEnabled ? workerResult.value : evaluateTimeline(deps.project.value)));
  const projectionResult = computed<EvaluationResult>(() => {
    if (!workerEnabled) return result.value;
    if (runState.value === '计算中' && lastEvaluatedResult.value && lastEvaluatedProjectId === deps.project.value.id) {
      return lastEvaluatedResult.value;
    }
    return workerResult.value;
  });

  function terminate(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    currentRequest = undefined;
    worker?.terminate();
    worker = undefined;
  }

  function resetEvaluationCache(): void {
    lastEvaluatedResult.value = null;
    lastEvaluatedProjectId = '';
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    const active = new Worker(new URL('../../../workers/timeline.worker.ts', import.meta.url), { type: 'module' });
    active.onmessage = (event: MessageEvent<AxisResponse>) => {
      if (worker !== active || !currentRequest || !matchesTimelineTask(event.data, currentRequest)) return;
      workerResult.value = event.data.result;
      lastEvaluatedResult.value = event.data.result;
      lastEvaluatedProjectId = deps.project.value.id;
      runState.value = '计算完成';
      currentRequest = undefined;
    };
    active.onerror = () => {
      if (worker !== active) return;
      terminate();
      runState.value = '计算失败';
      deps.error.value = '计算进程未能完成，请重新计算。当前编辑内容已保留。';
    };
    worker = active;
    return active;
  }

  function runEvaluation(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (currentRequest !== undefined) terminate();
    if (!workerEnabled) {
      runState.value = '计算完成';
      return;
    }
    workerResult.value = pendingTimelineResult();
    runState.value = '计算中';
    timer = setTimeout(() => {
      timer = undefined;
      const request: AxisRequest = {
        taskId: ++taskId,
        session: deps.getSession(),
        revision: deps.getRevision(),
        project: cloneProjectShallowHeavy(deps.project.value),
      };
      currentRequest = request;
      try {
        const active = ensureWorker();
        active.postMessage(request);
      } catch {
        terminate();
        runState.value = '计算失败';
        deps.error.value = '无法启动计算进程，请重新计算。当前编辑内容已保留。';
      }
    }, 0);
  }

  function cancelRun(): void {
    terminate();
    workerResult.value = pendingTimelineResult();
    resetEvaluationCache();
    runState.value = '已取消';
  }

  return {
    result,
    projectionResult,
    runState,
    runEvaluation,
    cancelRun,
    terminate,
    resetEvaluationCache,
    dispose: terminate,
  };
}

function hasSelectionTarget(target: Project, id: string): boolean {
  return target.timeline.some(record => record.id === id)
    || Boolean(target.buffs?.some(buff => buff.id === id))
    || Boolean(target.stateOverrides?.some(entry => entry.id === id));
}

function resolveFallbackSelection(
  target: Project,
  actorId: string,
  selectedId: string,
): { actorId: string; selectedId: string; clearedSelected: boolean } {
  const nextActorId = target.candidate.actors.some(entry => entry.id === actorId)
    ? actorId
    : (target.candidate.actors[0]?.id ?? '');
  const clearedSelected = !hasSelectionTarget(target, selectedId);
  const nextSelectedId = clearedSelected
    ? (target.timeline.find(record => record.kind === 'damage')?.id ?? target.timeline[0]?.id ?? '')
    : selectedId;
  return { actorId: nextActorId, selectedId: nextSelectedId, clearedSelected };
}

function summarizeTimelineTeam(project: Project): string | undefined {
  const names = project.candidate.actors
    .map(entry => entry.name ?? entry.build?.character.identity.name)
    .filter((name): name is string => Boolean(name));
  return names.length ? names.join(' / ') : undefined;
}

function timelineDisplayName(project: Project, teamLabel = summarizeTimelineTeam(project)): string {
  return project.name?.trim() || teamLabel || '未命名轴项目';
}

function summarizeTimelineDurationMs(project: Project): number {
  let maxMs = 0;
  for (const record of project.timeline) {
    const end = record.timeMs + (record.holdDurationMs ?? 0);
    if (end > maxMs) maxMs = end;
  }
  for (const buff of project.buffs ?? []) {
    if (buff.endMs > maxMs) maxMs = buff.endMs;
  }
  for (const entry of project.stateOverrides ?? []) {
    const end = entry.endMs ?? entry.startMs;
    if (end > maxMs) maxMs = end;
  }
  return maxMs;
}

function hasEditableProjectSession(
  project: Project,
  savedSnapshot: string | null,
  editVersion: number,
  historyLen: number,
  futureLen: number,
): boolean {
  return editVersion > 0
    || historyLen > 0
    || futureLen > 0
    || savedSnapshot !== null
    || hasTimelineContent(project);
}

function cleanupOrphanedChildren(prev: Project, draft: Project): void {
  const nextActorIds = new Set(draft.candidate.actors.map(entry => entry.id));
  const nextTimelineIds = new Set(draft.timeline.map(entry => entry.id));
  if (draft.buffs !== undefined) {
    for (const prevActor of prev.candidate.actors) {
      if (!nextActorIds.has(prevActor.id)) removeTimelineBuffsForActor(draft, prevActor.id);
    }
    draft.buffs = draft.buffs.filter(buff => !buff.parentId || nextTimelineIds.has(buff.parentId));
  }
  if (draft.stateOverrides !== undefined) {
    const nextStates = draft.stateOverrides.filter(
      entry => nextActorIds.has(entry.actor) && (entry.parentId === undefined || nextTimelineIds.has(entry.parentId)),
    );
    if (nextStates.length !== draft.stateOverrides.length) {
      draft.stateOverrides = nextStates.length ? nextStates : undefined;
    }
  }
}

function expandAddedActions(
  prev: Project,
  draft: Project,
  lockedLayers: Parameters<typeof assertTimelineLayersUnlocked>[2],
  options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; skipStateSpawn?: boolean; alreadyExpanded?: boolean },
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
  const addedFieldSwitchIds = !options?.skipStateSpawn
    ? addedRecords
      .filter(record => Boolean(record.fieldSwitch))
      .map(record => record.id)
    : [];
  if (addedActionIds.length > 0) {
    spawnActionChildren(draft, addedActionIds, {
      spawnBuffs: !options?.skipBuffSpawn,
      spawnStates: !options?.skipStateSpawn && addedFieldSwitchIds.length === 0,
    });
  }
  if (addedFieldSwitchIds.length > 0) {
    spawnStatesForRecords(draft, [...addedActionIds, ...addedFieldSwitchIds]);
  }
  if (addedActionIds.length > 0 || addedFieldSwitchIds.length > 0) {
    assertTimelineLayersUnlocked(prev, draft, lockedLayers, 'expanded');
  }
}

export const useTimelineProjectStore = defineStore('timeline-project', () => {
  const accountStore = useAccountStore();
  const calculatorSession = useCalculatorSessionStore();
  const preferences = useTimelinePreferencesStore();
  const editor = useTimelineEditorStore();
  let currentAccountId = accountStore.account.id;
  const accountSessions = new Map<string, AccountTimelineSession>();
  const project = ref(markHeavySubtreesRaw(createEmptyProject(undefined, preferences.timelineTiming)));
  const savedSnapshot = ref<string | null>(null);
  const savedTimelineId = ref<string | null>(null);
  const autosavedSnapshot = ref<string | null>(null);
  const lastAutosaveAt = ref<number | null>(null);
  const actorId = ref(project.value.candidate.actors[0]?.id ?? '');
  const selectedId = ref(project.value.timeline.find(record => record.kind === 'damage')?.id ?? '');
  const notice = ref('当前为空轴，请先准备队伍并记录动作。');
  const error = ref('');
  const unreadDocument = ref('');
  const busy = ref(false);
  const historyCtrl = createTimelineHistoryController();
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

  const workerCtrl = createTimelineWorkerController({
    project,
    error,
    getSession: () => session,
    getRevision: () => revision,
  });
  const { result, projectionResult, runState, runEvaluation, cancelRun } = workerCtrl;
  const recoveryCtrl = createTimelineRecoveryController({
    getAccountId: () => currentAccountId,
    project,
    savedSnapshot,
    savedTimelineId,
    autosavedSnapshot,
    lastAutosaveAt,
    error,
    getAutosaveConfig: () => preferences.timelineAutosave,
    isPersisted: () => editVersion === persistedVersion,
    markPersisted: () => {
      persistedVersion = editVersion;
    },
    hasContent: () => hasTimelineContent(project.value),
    onHydrated: () => {
      if (!hasEditableProjectSession(
        project.value,
        savedSnapshot.value,
        editVersion,
        historyCtrl.history.value.length,
        historyCtrl.future.value.length,
      )) {
        recover({ silent: true });
      }
    },
  });
  const { recoveryAvailable, runAutosave, flushStageIfDirty } = recoveryCtrl;

  function applyProjectValue(next: Project, suppressHist: boolean): void {
    if (suppressHist) suppressHistory = true;
    suppressWatch = true;
    try {
      project.value = next;
    } finally {
      suppressWatch = false;
      if (suppressHist) suppressHistory = false;
    }
    observedSnapshot = cloneProjectShallowHeavy(next);
    observedSig = fastProjectSignature(observedSnapshot);
    signatureRevision.value++;
  }

  function repairSelection(clearBuffBar = true): void {
    const next = resolveFallbackSelection(project.value, actorId.value, selectedId.value);
    actorId.value = next.actorId;
    selectedId.value = next.selectedId;
    if (clearBuffBar && next.clearedSelected) {
      editor.clearBuffBarSelection();
      editor.clearStateItemSelection();
    }
  }

  watch(project, () => {
    if (suppressWatch) return;
    const nextSig = fastProjectSignature(project.value);
    if (nextSig === observedSig) return;
    if (!suppressHistory) {
      historyCtrl.recordSnapshot(observedSnapshot);
      editVersion++;
    }
    observedSnapshot = cloneProjectShallowHeavy(project.value);
    observedSig = nextSig;
    signatureRevision.value++;
    revision++;
    runEvaluation();
    recoveryCtrl.scheduleDebouncedStage();
  }, { deep: true, flush: 'sync' });
  runEvaluation();

  function switchAccountSession(nextAccountId: string, prevAccountId: string): void {
    if (!nextAccountId || nextAccountId === prevAccountId) return;
    recoveryCtrl.flushStageIfDirty();
    const hasSession = hasEditableProjectSession(
      project.value,
      savedSnapshot.value,
      editVersion,
      historyCtrl.history.value.length,
      historyCtrl.future.value.length,
    );
    if (prevAccountId && hasSession) {
      accountSessions.set(prevAccountId, {
        project: cloneProjectShallowHeavy(project.value),
        savedSnapshot: savedSnapshot.value,
        savedTimelineId: savedTimelineId.value,
        autosavedSnapshot: autosavedSnapshot.value,
        lastAutosaveAt: lastAutosaveAt.value,
        actorId: actorId.value,
        selectedId: selectedId.value,
        notice: notice.value,
        error: error.value,
        unreadDocument: unreadDocument.value,
        ...historyCtrl.capture(),
        editVersion,
        persistedVersion,
        editor: editor.captureSessionState(),
      });
    }
    currentAccountId = nextAccountId;
    const restored = accountSessions.get(nextAccountId);
    if (!restored) {
      resetToBlankSession();
      recover({ silent: true });
      return;
    }
    workerCtrl.terminate();
    workerCtrl.resetEvaluationCache();
    session++;
    applyProjectValue(markHeavySubtreesRaw(cloneProjectShallowHeavy(restored.project)), true);
    savedSnapshot.value = restored.savedSnapshot;
    savedTimelineId.value = restored.savedTimelineId;
    autosavedSnapshot.value = restored.autosavedSnapshot;
    lastAutosaveAt.value = restored.lastAutosaveAt;
    actorId.value = restored.actorId;
    selectedId.value = restored.selectedId;
    notice.value = restored.notice;
    error.value = restored.error;
    unreadDocument.value = restored.unreadDocument;
    lastCommandError = '';
    historyCtrl.restore(restored);
    editVersion = restored.editVersion;
    persistedVersion = restored.persistedVersion;
    editor.restoreSessionState(restored.editor, project.value.id);
    recoveryCtrl.refreshAvailability(nextAccountId);
    runEvaluation();
  }

  watch(
    () => accountStore.account.id,
    (nextId, prevId) => switchAccountSession(nextId, prevId ?? currentAccountId),
    { flush: 'sync' },
  );
  watch(() => calculatorSession.evictedAccount, evicted => {
    if (!evicted || evicted.scope === 'calculator') return;
    accountSessions.delete(evicted.id);
    if (evicted.id === currentAccountId) {
      resetToBlankSession();
      recover({ silent: true });
    } else {
      recoveryCtrl.refreshAvailability(currentAccountId);
    }
  }, { flush: 'sync' });
  watch(() => calculatorSession.clearedAllSeq, () => {
    accountSessions.clear();
    resetToBlankSession();
    recover({ silent: true });
  }, { flush: 'sync' });
  watch(
    () => [preferences.timelineAutosave.enabled, preferences.timelineAutosave.intervalSeconds] as const,
    recoveryCtrl.restartAutosaveTimer,
    { immediate: true },
  );
  onScopeDispose(() => {
    workerCtrl.dispose();
    recoveryCtrl.dispose();
  });

  /** Publish only the validated final snapshot, giving history and the Worker one revision per edit. */
  function command(
    edit: (draft: Project) => void,
    options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; skipStateSpawn?: boolean; alreadyExpanded?: boolean },
  ): void {
    const prev = observedSnapshot;
    const beforeSig = observedSig;
    const draft = cloneProjectShallowHeavy(prev);
    const previousSelection = selectedId.value;
    try {
      edit(draft);
      cleanupOrphanedChildren(prev, draft);
      if (fastProjectSignature(draft) === beforeSig) return;
      expandAddedActions(prev, draft, editor.lockedLayers, options);
      const parsed = safeParseProjectEdit(prev, draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      if (!suppressHistory) {
        historyCtrl.recordSnapshot(prev);
        editVersion++;
      }
      applyProjectValue(markHeavySubtreesRaw(parsed.data), false);
      revision++;
      runEvaluation();
      recoveryCtrl.scheduleDebouncedStage();
      if (error.value === lastCommandError) error.value = '';
      lastCommandError = '';
    } catch (cause) {
      selectedId.value = previousSelection;
      lastCommandError = cause instanceof Error ? cause.message : '记录修改失败。';
      error.value = lastCommandError;
      throw cause;
    }
  }

  function applyHistoryTarget(target: Project | null, message: string): void {
    if (!target) return;
    applyProjectValue(markHeavySubtreesRaw(cloneProjectShallowHeavy(target)), true);
    repairSelection();
    editVersion++;
    revision++;
    runEvaluation();
    recoveryCtrl.scheduleDebouncedStage();
    notice.value = message;
  }

  const undo = () => applyHistoryTarget(historyCtrl.popUndo(observedSnapshot), '已撤销上一步编辑。');
  const redo = () => applyHistoryTarget(historyCtrl.popRedo(observedSnapshot), '已重做编辑。');

  function recover(options?: { silent?: boolean }): boolean {
    try {
      const content = readRecoveryRaw(currentAccountId);
      if (!content) {
        recoveryAvailable.value = false;
        return false;
      }
      const { project: next, previousSaved, savedTimelineId: restoredId } = parseAxisRecoveryContent(content);
      if (options?.silent && !hasTimelineContent(next)) {
        return false;
      }
      installProject(next);
      savedSnapshot.value = previousSaved;
      savedTimelineId.value = restoredId;
      const wasSaved = previousSaved !== null && previousSaved === observedSig;
      if (!wasSaved) {
        autosavedSnapshot.value = observedSig;
        lastAutosaveAt.value = Date.now();
      }
      if (!options?.silent) notice.value = '已恢复本地暂存副本，并重新计算。';
      const recoveredSession = session;
      const recoveredEditVersion = editVersion;
      void syncRecoveredProject(next).then(hydrated => {
        if (!hydrated || session !== recoveredSession || editVersion !== recoveredEditVersion) return;
        applyProjectValue(markHeavySubtreesRaw(hydrated), true);
        if (wasSaved) {
          savedSnapshot.value = observedSig;
        } else {
          autosavedSnapshot.value = observedSig;
        }
        recoveryCtrl.writeRecovery(!wasSaved);
        revision++;
        runEvaluation();
      }, () => {});
      return true;
    } catch {
      deleteAxisRecovery(currentAccountId);
      recoveryAvailable.value = false;
      unreadDocument.value = '';
      if (!options?.silent) notice.value = '检测到失效的本地暂存缓存，已自动清理；当前项目保持不变。';
      return false;
    }
  }

  const currentSignature = computed(() => {
    void signatureRevision.value;
    return observedSig;
  });
  const dirty = computed(() => savedSnapshot.value === null || currentSignature.value !== savedSnapshot.value);
  const saveState = computed<'saved' | 'autosaved' | 'dirty'>(() => {
    const sig = currentSignature.value;
    if (savedSnapshot.value !== null && sig === savedSnapshot.value) return 'saved';
    if (autosavedSnapshot.value !== null && sig === autosavedSnapshot.value) return 'autosaved';
    return 'dirty';
  });
  const actor = computed(() => project.value.candidate.actors.find(entry => entry.id === actorId.value));

  function resetToBlankSession(): void {
    recoveryCtrl.clearDebounce();
    workerCtrl.terminate();
    workerCtrl.resetEvaluationCache();
    const blank = markHeavySubtreesRaw(createEmptyProject(undefined, preferences.timelineTiming));
    session++;
    applyProjectValue(blank, true);
    savedSnapshot.value = null;
    savedTimelineId.value = null;
    autosavedSnapshot.value = null;
    lastAutosaveAt.value = null;
    actorId.value = '';
    selectedId.value = '';
    notice.value = '当前为空轴，请先准备队伍并记录动作。';
    error.value = '';
    unreadDocument.value = '';
    lastCommandError = '';
    historyCtrl.clearHistory();
    editVersion = 0;
    persistedVersion = 0;
    editor.restoreSessionState(undefined, blank.id);
    recoveryCtrl.refreshAvailability(currentAccountId);
    runEvaluation();
  }

  function installProject(input: Project): void {
    recoveryCtrl.clearDebounce();
    const next = markHeavySubtreesRaw(input);
    if (next.id !== project.value.id) workerCtrl.resetEvaluationCache();
    unreadDocument.value = '';
    session++;
    applyProjectValue(next, true);
    historyCtrl.clearHistory();
    revision++;
    runEvaluation();
    repairSelection(false);
    editor.resetProjectScopedState({ projectId: next.id, resetCursor: true });
    savedSnapshot.value = observedSig;
    savedTimelineId.value = null;
    autosavedSnapshot.value = null;
    lastAutosaveAt.value = null;
    persistedVersion = editVersion;
    error.value = '';
  }

  function replaceProject(input: unknown): void {
    installProject(validateProject(input));
    recoveryCtrl.writeRecovery(false);
    notice.value = '项目已打开，并已按保存的定义和规则版本重新计算。';
  }

  async function importWithSync(read: () => Promise<string | null>, fallbackError: string): Promise<boolean> {
    if (busy.value) return true;
    const openingSession = session;
    const ownerAccountId = currentAccountId;
    error.value = '';
    unreadDocument.value = '';
    busy.value = true;
    try {
      const content = await read();
      if (content !== null) {
        const imported = await importAndSyncProjectContent(content);
        if (session !== openingSession || currentAccountId !== ownerAccountId) return true;
        installProject(imported);
        recoveryCtrl.writeRecovery(false);
        notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
      }
      return true;
    } catch (cause) {
      if (session === openingSession && currentAccountId === ownerAccountId) {
        if (cause instanceof DocumentReadError) unreadDocument.value = cause.original;
        error.value = cause instanceof Error ? cause.message : fallbackError;
      }
      return true;
    } finally {
      busy.value = false;
    }
  }

  function createProject(id: string = crypto.randomUUID(), preserveRecovery = false): void {
    installProject(createEmptyProject(id, preferences.timelineTiming));
    savedSnapshot.value = null;
    savedTimelineId.value = null;
    notice.value = '已新建空轴，尚未保存。请先从账号选择队伍，再记录动作与伤害。';
    if (!preserveRecovery) {
      deleteAxisRecovery(currentAccountId);
      recoveryAvailable.value = false;
    }
  }

  async function saveToLibrary(options?: { asNew?: boolean }): Promise<boolean> {
    if (busy.value) return false;
    error.value = '';
    const parsed = projectSchema.safeParse(project.value);
    const evaluated = parsed.success ? evaluateTimeline(parsed.data) : null;
    if (!parsed.success || !evaluated || evaluated.status === 'invalid') {
      error.value = '请先修正非法数值、引用或计算规则再保存；未知条件可以保留。';
      return false;
    }
    const savingSession = session;
    const ownerAccountId = currentAccountId;
    busy.value = true;
    try {
      const teamLabel = summarizeTimelineTeam(parsed.data);
      const defaultName = timelineDisplayName(parsed.data, teamLabel);
      const durationMs = summarizeTimelineDurationMs(parsed.data);
      const totalDamage = evaluated.totalValue ?? undefined;
      const saved = await saveTimelineSnapshot({
        id: options?.asNew ? undefined : savedTimelineId.value ?? undefined,
        accountId: ownerAccountId,
        name: defaultName,
        ...(teamLabel ? { team: teamLabel } : {}),
        ...(durationMs > 0 ? { durationMs } : {}),
        ...(totalDamage !== undefined && Number.isFinite(totalDamage) ? { totalDamage } : {}),
      }, parsed.data);
      if (savingSession === session && currentAccountId === ownerAccountId) {
        savedTimelineId.value = saved.id;
        savedSnapshot.value = fileSignature(parsed.data);
        autosavedSnapshot.value = null;
        lastAutosaveAt.value = null;
        recoveryCtrl.writeRecovery(false);
        notice.value = options?.asNew ? `已另存时间轴「${saved.name}」到轴列表。` : `已保存时间轴「${saved.name}」到轴列表。`;
      }
      return true;
    } catch (cause) {
      if (savingSession === session && currentAccountId === ownerAccountId) {
        error.value = cause instanceof Error ? cause.message : '保存到轴列表失败，当前项目保持不变。';
      }
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function openSavedTimeline(id: string): Promise<boolean> {
    if (busy.value) return false;
    const openingSession = session;
    const ownerAccountId = currentAccountId;
    error.value = '';
    unreadDocument.value = '';
    busy.value = true;
    try {
      const loaded = await loadSavedTimeline(id);
      if (session !== openingSession || currentAccountId !== ownerAccountId) return false;
      installProject(loaded);
      savedTimelineId.value = id;
      recoveryCtrl.writeRecovery(false);
      notice.value = `已打开时间轴「${timelineDisplayName(loaded)}」。`;
      return true;
    } catch (cause) {
      if (session === openingSession && currentAccountId === ownerAccountId) {
        error.value = cause instanceof Error ? cause.message : '打开已保存时间轴失败。';
      }
      return false;
    } finally {
      busy.value = false;
    }
  }

  function clearSavedTimelineLink(id: string): void {
    if (savedTimelineId.value !== id) return;
    savedTimelineId.value = null;
    savedSnapshot.value = null;
    editVersion++;
    if (hasTimelineContent(project.value)) recoveryCtrl.writeRecovery(true);
  }

  async function saveProject(): Promise<boolean> {
    if (busy.value) return false;
    error.value = '';
    const savingSession = session;
    const ownerAccountId = currentAccountId;
    busy.value = true;
    try {
      const outcome = await writeProjectFile(project.value);
      if (savingSession !== session || currentAccountId !== ownerAccountId) return outcome.status === 'saved';
      if (outcome.status === 'invalid' || outcome.status === 'oversized') {
        error.value = outcome.error;
        return false;
      }
      if (outcome.status === 'cancelled') {
        notice.value = outcome.notice;
        return false;
      }
      notice.value = outcome.notice;
      savedSnapshot.value = outcome.snapshot;
      autosavedSnapshot.value = null;
      lastAutosaveAt.value = null;
      if (preferences.timelineAutosave.enabled) {
        recoveryCtrl.writeRecovery(false);
      } else if (fileSignature(project.value) === outcome.snapshot) {
        persistedVersion = editVersion;
      }
      return true;
    } catch (cause) {
      if (savingSession === session && currentAccountId === ownerAccountId) {
        error.value = cause instanceof Error ? cause.message : '保存失败，当前项目保持不变。';
      }
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function openNativeProject(): Promise<boolean> {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    await importWithSync(async () => {
      const content = await bridge.openProject();
      if (content !== null && new TextEncoder().encode(content).byteLength > MAX_PROJECT_BYTES) {
        throw new Error('项目超过 8 MiB，当前项目保持不变。');
      }
      return content;
    }, '打开失败，当前项目保持不变。');
    return true;
  }

  const inputFile = async (file: File): Promise<void> => {
    await importWithSync(async () => {
      if (file.size > MAX_PROJECT_BYTES) throw new Error('项目文件超过 8 MiB，当前项目保持不变。');
      return file.text();
    }, '文件读取失败，当前项目保持不变。');
  };

  function importContent(content: string): void {
    try {
      installProject(importProject(content));
    } catch (cause) {
      unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
      throw cause;
    }
    notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
  }

  return {
    project,
    result,
    projectionResult,
    currentSignature,
    dirty,
    saveState,
    savedTimelineId,
    lastAutosaveAt,
    runAutosave,
    flushStageIfDirty,
    actorId,
    actor,
    selectedId,
    notice,
    error,
    unreadDocument,
    busy,
    replaceProject,
    importContent,
    createProject,
    saveToLibrary,
    openSavedTimeline,
    clearSavedTimelineLink,
    saveProject,
    openNativeProject,
    inputFile,
    undo,
    redo,
    canUndo,
    canRedo,
    recover,
    recoveryAvailable,
    cancelRun,
    runState,
    runEvaluation,
    command,
  };
});
