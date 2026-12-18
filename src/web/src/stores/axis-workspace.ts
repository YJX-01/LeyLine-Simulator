import { storageKeyFor } from '@leyline/schema/version';
import { DocumentReadError, packDocument, readWorkbenchDocument } from '../domain/shared/content-document';
import { formatJson, projectSchema, safeParseProjectEdit, type EvaluationResult, type Project } from '@leyline/schema';
import { defineStore } from 'pinia';
import { computed, markRaw, ref, shallowRef, toRaw, watch, onScopeDispose } from 'vue';
import { evaluateTimeline, spawnActionChildren, spawnBuffsForRecords } from '@leyline/engine';
import { validateProject, createEmptyProject, importProject } from '../domain/workbench/workbench-project';
import { downloadJson } from '../domain/shared/download';
import { getDesktopBridge } from '../platform/desktop';
import { removeInvalidStorageKey } from '../platform/local-cache-cleanup';
import { matchesAxisTask, pendingAxisResult, type AxisRequest, type AxisResponse } from '../domain/workbench/axis-task';
import { hydrateProjectActionStates, syncProjectBuiltinDefinitions } from '../domain/workbench/action-states-hydration';
import { fileSignature } from '../domain/shared/file-signature';
import { assertTimelineLayersUnlocked } from '../domain/timeline';
import { removeTimelineBuffsForActor } from '../domain/timeline';
import { useAccountStore } from './account';
import { useAxisEditorStore, type AxisEditorSessionSnapshot } from './axis-editor';
import { useCalculatorSessionStore } from './calculator-session';
import { useLibraryPreferencesStore } from './library-preferences';

const maxProjectBytes = 8 * 1024 * 1024;
const recoveryKey = storageKeyFor('axis-recovery');
const recoveryWriteError = '本地恢复副本写入失败，请保存项目文件以保留修改。';

const heavyCanonicalCache = new WeakMap<object, { guard: string; json: string }>();

function heavyObjectGuard(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const record = obj as Record<string, unknown>;
  if (record.kind === 'calculation-build') {
    const talents = record.talents as { normal?: unknown; skill?: unknown; burst?: unknown } | undefined;
    return `b|${record.level}|${record.ascension}|${record.constellation}|${record.refinement}|${record.weaponLevel}|${record.weaponAscension}|${talents?.normal}|${talents?.skill}|${talents?.burst}|${Array.isArray(record.artifacts) ? record.artifacts.length : -1}`;
  }
  return 's';
}

function cachedHeavyCanonical(obj: object): string {
  const raw = toRaw(obj);
  const guard = heavyObjectGuard(raw);
  const cached = heavyCanonicalCache.get(raw);
  if (cached && cached.guard === guard) return cached.json;
  const json = fileSignature(raw);
  heavyCanonicalCache.set(raw, { guard, json });
  return json;
}

/**
 * Exact byte-for-byte `canonicalJson(project)` using a WeakMap cache for immutable heavy subtrees
 * (`actor.build`, `actionStates[].actions`, `reactionRules`).
 */
function fastProjectSignature(input: Project): string {
  const raw = toRaw(input);
  const replacements: [string, string][] = [];
  const stash = (obj: object): string => {
    const token = `__LEYLINE_HEAVY_${replacements.length}__`;
    replacements.push([JSON.stringify(token), cachedHeavyCanonical(obj)]);
    return token;
  };
  const light = {
    ...raw,
    candidate: {
      ...toRaw(raw.candidate),
      actors: raw.candidate.actors.map(actor => {
        const a = toRaw(actor);
        return a.build ? { ...a, build: stash(a.build) } : a;
      }),
    },
    ...(raw.actionStates ? {
      actionStates: raw.actionStates.map(state => {
        const s = toRaw(state);
        return { ...s, actions: stash(s.actions) };
      }),
    } : {}),
    ...(raw.reactionRules ? { reactionRules: stash(raw.reactionRules) } : {}),
  };
  let output = fileSignature(light);
  for (const [needle, value] of replacements) {
    output = output.replace(needle, () => value);
  }
  return output;
}

function markHeavySubtreesRaw<T extends Project>(input: T): T {
  for (const actor of input.candidate.actors) {
    if (actor.build && typeof actor.build === 'object') markRaw(toRaw(actor.build));
  }
  if (input.actionStates) {
    for (const state of input.actionStates) {
      if (state.actions && typeof state.actions === 'object') markRaw(toRaw(state.actions));
    }
  }
  if (input.reactionRules && typeof input.reactionRules === 'object') markRaw(toRaw(input.reactionRules));
  if (input.combatBaseline && typeof input.combatBaseline === 'object') markRaw(toRaw(input.combatBaseline));
  return input;
}

function clonePlainLight<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Clones all lightweight mutable fields of a Project while sharing immutable heavy subtree
 * references (`actor.build`, `actionStates[].actions`, `reactionRules`, `combatBaseline`).
 */
function cloneProjectShallowHeavy(source: Project): Project {
  const raw = toRaw(source);
  const rawCandidate = toRaw(raw.candidate);
  const actors = rawCandidate.actors.map(actor => {
    const a = toRaw(actor);
    const { build, accountSnapshot, ...rest } = a;
    const cloned = clonePlainLight(rest) as Project['candidate']['actors'][number];
    if (accountSnapshot !== undefined) cloned.accountSnapshot = clonePlainLight(toRaw(accountSnapshot));
    if (build !== undefined) cloned.build = markRaw(toRaw(build));
    return cloned;
  });
  const next: Project = {
    ...(raw.seed !== undefined ? { seed: raw.seed } : {}),
    ...(raw.calculationProfile !== undefined ? { calculationProfile: raw.calculationProfile } : {}),
    id: raw.id,
    ...(raw.name !== undefined ? { name: raw.name } : {}),
    candidate: { id: rawCandidate.id, actors },
    ...(raw.effectRevisions !== undefined ? { effectRevisions: clonePlainLight(toRaw(raw.effectRevisions)) } : {}),
    conditions: clonePlainLight(toRaw(raw.conditions)),
    ...(raw.sceneEffects !== undefined ? { sceneEffects: clonePlainLight(toRaw(raw.sceneEffects)) } : {}),
    ...(raw.combatBaseline !== undefined ? { combatBaseline: markRaw(toRaw(raw.combatBaseline)) } : {}),
    ...(raw.stateOverrides !== undefined ? { stateOverrides: clonePlainLight(toRaw(raw.stateOverrides)) } : {}),
    ...(raw.buffs !== undefined ? { buffs: clonePlainLight(toRaw(raw.buffs)) } : {}),
    ...(raw.reactionRules !== undefined ? { reactionRules: markRaw(toRaw(raw.reactionRules)) } : {}),
    ...(raw.actionStates !== undefined ? {
      actionStates: raw.actionStates.map(state => {
        const s = toRaw(state);
        return {
          actorId: s.actorId,
          startMs: s.startMs,
          initial: clonePlainLight(toRaw(s.initial)),
          actions: markRaw(toRaw(s.actions)),
        };
      }),
    } : {}),
    ...(raw.timing !== undefined ? { timing: clonePlainLight(toRaw(raw.timing)) } : {}),
    ...(raw.enemy !== undefined ? { enemy: clonePlainLight(toRaw(raw.enemy)) } : {}),
    ...(raw.enemySegments !== undefined ? { enemySegments: clonePlainLight(toRaw(raw.enemySegments)) } : {}),
    timeline: clonePlainLight(toRaw(raw.timeline)),
    objective: clonePlainLight(toRaw(raw.objective)),
  };
  return next;
}

interface AccountAxisSession {
  project: Project;
  savedSnapshot: string | null;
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
  editor: AxisEditorSessionSnapshot;
}

const recoveryKeyFor = (accountId: string) => `${recoveryKey}:${accountId}`;

function inspectRecoveryEnvelope(raw: string): { valid: boolean; accountId?: string } {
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
  const workerResult = shallowRef(pendingAxisResult());
  const lastEvaluatedResult = shallowRef<EvaluationResult | null>(null);
  let lastEvaluatedProjectId = '';
  const workerEnabled = typeof Worker !== 'undefined';
  const result = computed(() => workerEnabled ? workerResult.value : evaluateTimeline(project.value));
  const runState = ref('尚未计算');
  const projectionResult = computed<EvaluationResult>(() => {
    if (!workerEnabled) return result.value;
    if (runState.value === '计算中' && lastEvaluatedResult.value && lastEvaluatedProjectId === project.value.id) {
      return lastEvaluatedResult.value;
    }
    return workerResult.value;
  });
  const recoveryAvailable = ref(false);
  const history = shallowRef<Project[]>([]);
  const future = shallowRef<Project[]>([]);
  const canUndo = computed(() => history.value.length > 0);
  const canRedo = computed(() => future.value.length > 0);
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
  let taskId = 0;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let autosaveTimer: ReturnType<typeof setInterval> | undefined;
  let currentRequest: AxisRequest | undefined;
  function readRecoveryRaw(accountId: string): string | null {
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

  function hasRecoveryFor(accountId: string): boolean {
    return readRecoveryRaw(accountId) !== null;
  }

  function clearRecoveryFor(accountId: string) {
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

  recoveryAvailable.value = hasRecoveryFor(currentAccountId);

  function terminateWorker() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    currentRequest = undefined;
    worker?.terminate();
    worker = undefined;
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    const active = new Worker(new URL('../workers/axis.worker.ts', import.meta.url), { type: 'module' });
    active.onmessage = (event: MessageEvent<AxisResponse>) => {
      if (worker !== active || !currentRequest || !matchesAxisTask(event.data, currentRequest)) return;
      workerResult.value = event.data.result;
      lastEvaluatedResult.value = event.data.result;
      lastEvaluatedProjectId = project.value.id;
      runState.value = '计算完成';
      currentRequest = undefined;
    };
    active.onerror = () => {
      if (worker !== active) return;
      terminateWorker();
      runState.value = '计算失败';
      error.value = '计算进程未能完成，请重新计算。当前编辑内容已保留。';
    };
    worker = active;
    return active;
  }

  function run() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (currentRequest !== undefined) terminateWorker();
    if (!workerEnabled) { runState.value = '计算完成'; return; }
    workerResult.value = pendingAxisResult();
    runState.value = '计算中';
    timer = setTimeout(() => {
      timer = undefined;
      const request: AxisRequest = { taskId: ++taskId, session, revision, project: cloneProjectShallowHeavy(project.value) };
      currentRequest = request;
      try {
        const active = ensureWorker();
        active.postMessage(request);
      } catch {
        terminateWorker();
        runState.value = '计算失败';
        error.value = '无法启动计算进程，请重新计算。当前编辑内容已保留。';
      }
    }, 0);
  }

  function cancelRun() {
    terminateWorker();
    workerResult.value = pendingAxisResult();
    lastEvaluatedResult.value = null;
    lastEvaluatedProjectId = '';
    runState.value = '已取消';
  }

  function writeRecovery(markAutosaved: boolean): boolean {
    // Invalid editor drafts stay in memory; never overwrite the last recoverable input.
    const parsed = projectSchema.safeParse(project.value);
    if (!parsed.success) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const content = JSON.stringify(packDocument('axis-recovery', {
        accountId: currentAccountId,
        project: parsed.data,
        savedProject: savedSnapshot.value ? JSON.parse(savedSnapshot.value) : null,
      }));
      if (new TextEncoder().encode(content).byteLength > maxProjectBytes) return false;
      localStorage.setItem(recoveryKey, content);
      try { localStorage.setItem(recoveryKeyFor(currentAccountId), content); } catch { /* Secondary per-account copy is best-effort. */ }
      recoveryAvailable.value = true;
      persistedVersion = editVersion;
      if (error.value === recoveryWriteError) error.value = '';
      if (markAutosaved) {
        const sig = fileSignature(parsed.data);
        if (savedSnapshot.value !== sig) {
          autosavedSnapshot.value = sig;
          lastAutosaveAt.value = Date.now();
        }
      }
      return true;
    } catch { error.value = recoveryWriteError; return false; }
  }

  function runAutosave(): boolean {
    if (!preferences.axisAutosave.enabled) return false;
    if (editVersion === persistedVersion) return false;
    return writeRecovery(true);
  }

  function restartAutosaveTimer() {
    if (autosaveTimer !== undefined) {
      clearInterval(autosaveTimer);
      autosaveTimer = undefined;
    }
    const { enabled, intervalSeconds } = preferences.axisAutosave;
    if (!enabled || intervalSeconds < 5) return;
    autosaveTimer = setInterval(() => {
      runAutosave();
    }, intervalSeconds * 1000);
  }

  function hasSelectionTarget(target: Project, id: string): boolean {
    return target.timeline.some(record => record.id === id)
      || Boolean(target.buffs?.some(buff => buff.id === id));
  }

  function repairSelection() {
    if (!project.value.candidate.actors.some(entry => entry.id === actorId.value)) actorId.value = project.value.candidate.actors[0]?.id ?? '';
    if (!hasSelectionTarget(project.value, selectedId.value)) {
      selectedId.value = project.value.timeline.find(record => record.kind === 'damage')?.id ?? project.value.timeline[0]?.id ?? '';
      editor.clearBuffBarSelection();
    }
  }

  function commitDirectMutation() {
    const nextSig = fastProjectSignature(project.value);
    if (nextSig === observedSig) return;
    if (!suppressHistory) {
      const nextHistory = history.value.length >= 100
        ? [...history.value.slice(1), observedSnapshot]
        : [...history.value, observedSnapshot];
      history.value = nextHistory;
      future.value = [];
      editVersion++;
    }
    observedSnapshot = cloneProjectShallowHeavy(project.value);
    observedSig = nextSig;
    signatureRevision.value++;
    revision++;
    run();
  }

  watch(project, () => {
    if (suppressWatch) return;
    commitDirectMutation();
  }, { deep: true, flush: 'sync' });
  run();
  function hasEditableSessionState(): boolean {
    return editVersion > 0
      || history.value.length > 0
      || future.value.length > 0
      || savedSnapshot.value !== null
      || project.value.timeline.length > 0
      || project.value.candidate.actors.length > 0
      || Boolean(project.value.name);
  }

  function resetToBlankSession() {
    terminateWorker();
    lastEvaluatedResult.value = null;
    lastEvaluatedProjectId = '';
    const blank = markHeavySubtreesRaw(createEmptyProject(undefined, preferences.timelineTiming));
    session++;
    suppressHistory = true;
    suppressWatch = true;
    try { project.value = blank; } finally { suppressWatch = false; suppressHistory = false; }
    observedSnapshot = cloneProjectShallowHeavy(blank);
    observedSig = fastProjectSignature(observedSnapshot);
    signatureRevision.value++;
    savedSnapshot.value = null;
    autosavedSnapshot.value = null;
    lastAutosaveAt.value = null;
    actorId.value = '';
    selectedId.value = '';
    notice.value = '当前为空轴，请先准备队伍并记录动作。';
    error.value = '';
    unreadDocument.value = '';
    lastCommandError = '';
    history.value = [];
    future.value = [];
    editVersion = 0;
    persistedVersion = 0;
    editor.restoreSessionState(undefined, blank.id);
    recoveryAvailable.value = hasRecoveryFor(currentAccountId);
    run();
  }

  function switchAccountSession(nextAccountId: string, prevAccountId: string) {
    if (!nextAccountId || nextAccountId === prevAccountId) return;
    if (prevAccountId && hasEditableSessionState()) {
      accountSessions.set(prevAccountId, {
        project: cloneProjectShallowHeavy(project.value),
        savedSnapshot: savedSnapshot.value,
        autosavedSnapshot: autosavedSnapshot.value,
        lastAutosaveAt: lastAutosaveAt.value,
        actorId: actorId.value,
        selectedId: selectedId.value,
        notice: notice.value,
        error: error.value,
        unreadDocument: unreadDocument.value,
        history: [...history.value],
        future: [...future.value],
        editVersion,
        persistedVersion,
        editor: editor.captureSessionState(),
      });
    }
    currentAccountId = nextAccountId;
    const restored = accountSessions.get(nextAccountId);
    if (!restored) {
      resetToBlankSession();
      return;
    }
    terminateWorker();
    lastEvaluatedResult.value = null;
    lastEvaluatedProjectId = '';
    session++;
    const restoredProject = markHeavySubtreesRaw(cloneProjectShallowHeavy(restored.project));
    suppressHistory = true;
    suppressWatch = true;
    try { project.value = restoredProject; } finally { suppressWatch = false; suppressHistory = false; }
    observedSnapshot = cloneProjectShallowHeavy(restoredProject);
    observedSig = fastProjectSignature(observedSnapshot);
    signatureRevision.value++;
    savedSnapshot.value = restored.savedSnapshot;
    autosavedSnapshot.value = restored.autosavedSnapshot;
    lastAutosaveAt.value = restored.lastAutosaveAt;
    actorId.value = restored.actorId;
    selectedId.value = restored.selectedId;
    notice.value = restored.notice;
    error.value = restored.error;
    unreadDocument.value = restored.unreadDocument;
    lastCommandError = '';
    history.value = [...restored.history];
    future.value = [...restored.future];
    editVersion = restored.editVersion;
    persistedVersion = restored.persistedVersion;
    editor.restoreSessionState(restored.editor, project.value.id);
    recoveryAvailable.value = hasRecoveryFor(nextAccountId);
    run();
  }

  watch(() => accountStore.account.id, (nextId, prevId) => {
    switchAccountSession(nextId, prevId ?? currentAccountId);
  }, { flush: 'sync' });

  watch(() => calculatorSession.evictedAccount, evicted => {
    if (!evicted) return;
    accountSessions.delete(evicted.id);
    clearRecoveryFor(evicted.id);
    if (evicted.id === currentAccountId) resetToBlankSession();
    else recoveryAvailable.value = hasRecoveryFor(currentAccountId);
  }, { flush: 'sync' });

  watch(() => calculatorSession.clearedAllSeq, () => {
    for (const id of accountSessions.keys()) clearRecoveryFor(id);
    clearRecoveryFor(currentAccountId);
    accountSessions.clear();
    if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      try { localStorage.removeItem(recoveryKey); } catch { /* ignore */ }
    }
    resetToBlankSession();
  }, { flush: 'sync' });

  watch(() => [preferences.axisAutosave.enabled, preferences.axisAutosave.intervalSeconds] as const, restartAutosaveTimer, { immediate: true });
  onScopeDispose(() => {
    terminateWorker();
    if (autosaveTimer !== undefined) clearInterval(autosaveTimer);
  });

  /** Publish only the validated final snapshot, giving history and the Worker one revision per edit. */
  function command(
    edit: (draft: Project) => void,
    options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; alreadyExpanded?: boolean },
  ) {
    const prev = observedSnapshot;
    const beforeSig = observedSig;
    const beforeIds = new Set(prev.timeline.map(record => record.id));
    const draft: Project = cloneProjectShallowHeavy(prev);
    const previousSelection = selectedId.value;
    try {
      edit(draft);
      if (draft.buffs !== undefined) {
        const nextActorIds = new Set(draft.candidate.actors.map(entry => entry.id));
        for (const prevActor of prev.candidate.actors) {
          if (!nextActorIds.has(prevActor.id)) removeTimelineBuffsForActor(draft, prevActor.id);
        }
        const nextTimelineIds = new Set(draft.timeline.map(entry => entry.id));
        draft.buffs = draft.buffs.filter(buff => !buff.parentId || nextTimelineIds.has(buff.parentId));
      }
      if (fastProjectSignature(draft) === beforeSig) return;
      const skipSpawn = Boolean(options?.skipSpawn || options?.alreadyExpanded);
      assertTimelineLayersUnlocked(prev, draft, editor.lockedLayers, skipSpawn ? 'expanded' : 'edit');
      if (!skipSpawn) {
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
          spawnActionChildren(draft, addedActionIds, {
            spawnBuffs: !options?.skipBuffSpawn,
          });
          assertTimelineLayersUnlocked(prev, draft, editor.lockedLayers, 'expanded');
        }
      }
      const parsed = safeParseProjectEdit(prev, draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const next = markHeavySubtreesRaw(parsed.data);
      const nextSig = fastProjectSignature(next);
      if (!suppressHistory) {
        history.value = history.value.length >= 100
          ? [...history.value.slice(1), prev]
          : [...history.value, prev];
        future.value = [];
        editVersion++;
      }
      observedSnapshot = cloneProjectShallowHeavy(next);
      observedSig = nextSig;
      suppressWatch = true;
      try { project.value = next; } finally { suppressWatch = false; }
      signatureRevision.value++;
      revision++;
      run();
      if (error.value === lastCommandError) error.value = '';
      lastCommandError = '';
    } catch (cause) {
      selectedId.value = previousSelection;
      lastCommandError = cause instanceof Error ? cause.message : '记录修改失败。';
      error.value = lastCommandError;
      throw cause;
    }
  }

  function undo() {
    if (!history.value.length) return;
    const previous = history.value[history.value.length - 1];
    history.value = history.value.slice(0, -1);
    future.value = [...future.value, observedSnapshot];
    const next = markHeavySubtreesRaw(cloneProjectShallowHeavy(previous));
    observedSnapshot = cloneProjectShallowHeavy(next);
    observedSig = fastProjectSignature(observedSnapshot);
    suppressHistory = true;
    suppressWatch = true;
    try { project.value = next; } finally { suppressWatch = false; suppressHistory = false; }
    signatureRevision.value++;
    repairSelection();
    editVersion++;
    revision++;
    run();
    notice.value = '已撤销上一步编辑。';
  }

  function redo() {
    if (!future.value.length) return;
    const target = future.value[future.value.length - 1];
    future.value = future.value.slice(0, -1);
    history.value = [...history.value, observedSnapshot];
    const next = markHeavySubtreesRaw(cloneProjectShallowHeavy(target));
    observedSnapshot = cloneProjectShallowHeavy(next);
    observedSig = fastProjectSignature(observedSnapshot);
    suppressHistory = true;
    suppressWatch = true;
    try { project.value = next; } finally { suppressWatch = false; suppressHistory = false; }
    signatureRevision.value++;
    repairSelection();
    editVersion++;
    revision++;
    run();
    notice.value = '已重做编辑。';
  }

  function recover(): boolean {
    try {
      const content = readRecoveryRaw(currentAccountId);
      if (!content) {
        recoveryAvailable.value = false;
        return false;
      }
      if (new TextEncoder().encode(content).byteLength > maxProjectBytes) throw new Error('恢复副本超过大小限制。');
      const {next, previousSaved} = readWorkbenchDocument('axis-recovery', JSON.parse(content), data => {
        const input = data as { project: unknown; savedProject: unknown };
        return { next: validateProject(input.project), previousSaved: input.savedProject ? fileSignature(projectSchema.parse(input.savedProject)) : null };
      }, content);
      installProject(next);savedSnapshot.value=previousSaved;
      notice.value='已恢复本地编辑副本，并重新计算；请保存项目文件。';
      const recoveredSession = session;
      void syncProjectBuiltinDefinitions(next).then(async ({ project: synced, updated }) => {
        const beforeActionsSig = JSON.stringify(synced.actionStates?.map(s => [s.actorId, s.actions.actions]) ?? []);
        const hydrated = await hydrateProjectActionStates(synced);
        const actionsUpdated = JSON.stringify(hydrated.actionStates?.map(s => [s.actorId, s.actions.actions]) ?? []) !== beforeActionsSig;
        if ((!updated && !actionsUpdated) || session !== recoveredSession) return;
        const rawSynced = markHeavySubtreesRaw(hydrated);
        observedSnapshot = cloneProjectShallowHeavy(rawSynced);
        observedSig = fastProjectSignature(observedSnapshot);
        suppressHistory = true;
        suppressWatch = true;
        try { project.value = rawSynced; } finally { suppressWatch = false; suppressHistory = false; }
        signatureRevision.value++;
        revision++;
        run();
      }, () => {});
      return true;
    } catch {
      clearRecoveryFor(currentAccountId);
      recoveryAvailable.value = false;
      unreadDocument.value = '';
      notice.value = '检测到失效的本地恢复缓存，已自动清理；当前项目保持不变。';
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

  function installProject(input: Project) {
    const next = markHeavySubtreesRaw(input);
    const sameProjectId = next.id === project.value.id;
    if (!sameProjectId) {
      lastEvaluatedResult.value = null;
      lastEvaluatedProjectId = '';
    }
    unreadDocument.value = '';
    session++;
    observedSnapshot = cloneProjectShallowHeavy(next);
    observedSig = fastProjectSignature(observedSnapshot);
    suppressHistory = true;
    suppressWatch = true;
    try { project.value = next; } finally { suppressWatch = false; suppressHistory = false; }
    signatureRevision.value++;
    history.value = [];
    future.value = [];
    // Equal-content project installs still invalidate any preceding task.
    revision++;
    run();
    if (!next.candidate.actors.some(entry => entry.id === actorId.value)) actorId.value = next.candidate.actors[0]?.id ?? '';
    if (!hasSelectionTarget(next, selectedId.value)) selectedId.value = next.timeline.find(record => record.kind === 'damage')?.id ?? next.timeline[0]?.id ?? '';
    editor.resetProjectScopedState({ projectId: next.id, resetCursor: true });
    savedSnapshot.value = observedSig;
    autosavedSnapshot.value = null;
    lastAutosaveAt.value = null;
    persistedVersion = editVersion;
    error.value = '';
  }

  function replaceProject(input: unknown): void {
    const parsed = projectSchema.safeParse(input);
    if (!parsed.success) throw new Error(`项目格式无效：${parsed.error.issues.slice(0, 3).map(issue => `${issue.path.join('.')}: ${issue.message}`).join('；')}。当前项目保持不变。`);
    const evaluated = evaluateTimeline(parsed.data);
    if (evaluated.status === 'invalid') throw new Error(`项目引用或计算规则无效：${evaluated.diagnostics.slice(0, 3).map(issue => `${issue.path}: ${issue.message}`).join('；')}。当前项目保持不变。`);
    installProject(parsed.data);
    notice.value = '项目已打开，并已按保存的定义和规则版本重新计算。';
  }

  async function importContentSynced(content: string): Promise<void> {
    let imported: Project;
    try { imported = importProject(content); }
    catch (cause) {
      unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
      throw cause;
    }
    const { project: synced } = await syncProjectBuiltinDefinitions(imported);
    const hydrated = await hydrateProjectActionStates(synced);
    installProject(hydrated);
    notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
  }

  function createProject(id: string = crypto.randomUUID(), preserveRecovery = false): void {
    const next = createEmptyProject(id, preferences.timelineTiming);
    installProject(next);
    savedSnapshot.value = null;
    notice.value = '已新建空轴，尚未保存。请先从账号选择队伍，再记录动作与伤害。';
    if (!preserveRecovery) writeRecovery(false);
  }

  async function saveProject(): Promise<boolean> {
    if (busy.value) return false;
    error.value = '';
    const parsed = projectSchema.safeParse(project.value);
    if (!parsed.success || evaluateTimeline(parsed.data).status === 'invalid') {
      error.value = '请先修正非法数值、引用或计算规则再保存；未知条件可以保留。';
      return false;
    }
    const snapshot = fileSignature(parsed.data);
    const savingSession = session;
    busy.value = true;
    try {
      const portable = packDocument('axis', parsed.data);
      const content = formatJson(portable);
      if (new TextEncoder().encode(content).byteLength > maxProjectBytes) {
        error.value = '项目超过 8 MiB，未写入文件。';
        return false;
      }
      const bridge = getDesktopBridge();
      if (bridge) {
        const saved = await bridge.saveProject(content);
        if (!saved) { notice.value = '已取消轴项目保存，当前编辑保留。'; return false; }
        notice.value = '项目已保存，包含完整轴、定义、候选配装及未知条件。';
      } else {
        downloadJson(portable, `${parsed.data.id}.json`);
        notice.value = '已导出项目文件。再次打开该文件即可重新求值。';
      }
      // Inputs may change while the native dialog is open. Only the written snapshot is saved.
      if (savingSession === session) {
        savedSnapshot.value = snapshot;
        autosavedSnapshot.value = null;
        lastAutosaveAt.value = null;
        if (preferences.axisAutosave.enabled) writeRecovery(false);
        else if (fileSignature(project.value) === snapshot) persistedVersion = editVersion;
      }
      return true;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '保存失败，当前项目保持不变。';
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function openNativeProject(): Promise<boolean> {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    if (busy.value) return true;
    error.value = '';
    unreadDocument.value = '';
    busy.value = true;
    try {
      const content = await bridge.openProject();
      if (content !== null) {
        if (new TextEncoder().encode(content).byteLength > maxProjectBytes) throw new Error('项目超过 8 MiB，当前项目保持不变。');
        await importContentSynced(content);
      }
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '打开失败，当前项目保持不变。';
    } finally {
      busy.value = false;
    }
    return true;
  }

  async function inputFile(file: File): Promise<void> {
    if (busy.value) return;
    error.value = '';
    unreadDocument.value = '';
    busy.value = true;
    try {
      if (file.size > maxProjectBytes) throw new Error('项目文件超过 8 MiB，当前项目保持不变。');
      await importContentSynced(await file.text());
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '文件读取失败，当前项目保持不变。';
    } finally {
      busy.value = false;
    }
  }

  function importContent(content: string): void {
    try { installProject(importProject(content)); }
    catch (cause) {
      unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
      throw cause;
    }
    notice.value = '项目已打开，并已按当前官方内容定义重新计算。';
  }

  return { project, result, projectionResult, currentSignature, dirty, saveState, lastAutosaveAt, runAutosave, actorId, actor, selectedId, notice, error, unreadDocument, busy,
    replaceProject, importContent, createProject, saveProject, openNativeProject, inputFile,
    undo, redo, canUndo, canRedo, recover, recoveryAvailable, cancelRun, runState, run, command };
});
