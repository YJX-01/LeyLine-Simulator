import { DocumentReadError, packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { existsSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { evaluateTimeline } from '@leyline/engine';
import { DEFAULT_PROJECT_TIMING, type Project } from '@leyline/schema';
import { recordedProject } from '../../../helpers/recorded-project';
import type { DesktopBridge } from '../../../../src/web/src/platform/desktop';
import {
  getAxisRecovery,
  resetMemoryVaultForTests,
  setAxisRecovery,
} from '../../../../src/web/src/platform/account-vault';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis/axis-workspace';
import { useLibraryPreferencesStore } from '../../../../src/web/src/stores/library/library-preferences';
import { createEmptyProject, importProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import type { AxisRequest, AxisResponse } from '../../../../src/web/src/domain/workbench/axis-task';

const adapters = vi.hoisted(() => ({
  bridge: undefined as DesktopBridge | undefined,
  download: vi.fn(),
  failAxisWrite: false,
  axisWriteCount: 0,
}));
vi.mock('../../../../src/web/src/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../../../src/web/src/domain/shared/download', () => ({ downloadJson: adapters.download }));
vi.mock('../../../../src/web/src/platform/account-vault', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../src/web/src/platform/account-vault')>();
  return {
    ...actual,
    setAxisRecovery: (accountId: string, content: string) => {
      adapters.axisWriteCount++;
      if (adapters.failAxisWrite) throw new Error('QuotaExceededError');
      actual.setAxisRecovery(accountId, content);
    },
  };
});
let pinia: ReturnType<typeof createPinia>;
let recorded: Project;
let hydratedRecorded: Project;
const snapshot = (): Project => JSON.parse(JSON.stringify(recorded));
function nativeBridge(overrides: Partial<DesktopBridge> = {}): DesktopBridge {
  return { openProject: vi.fn(async () => null), saveProject: vi.fn(async () => true), ...overrides };
}
function workspace() {
  const store = useAxisWorkspaceStore();
  store.replaceProject(snapshot());
  return store;
}

it('preserves the serialized source of unreadable axis and calculator documents', async () => {
  const { parseDamageCalculator } = await import('../../../../src/web/src/domain/calculator');
  const project = createEmptyProject('custom-project');
  expect(importProject(JSON.stringify(packDocument('axis', project)))).toEqual(project);
  const snapshot = { ...project, definitions: [{ namespace: 'custom', id: 'custom-rule', nodes: [{ op: 'unsupported' }] }],
    timeline: [{ id: 'event-1', actionVariant: 'custom.variant' }] };
  const calculator = { kind: 'damage-calculator', project: snapshot, actorId: 'owner' };
  for (const [packed, parse] of [
    [packDocument('axis', snapshot), importProject],
    [packDocument('damage-calculator', calculator), parseDamageCalculator],
  ] as const) {
    const original = JSON.stringify(packed, null, 2) + '\n';
    let diagnostic: unknown;
    try { parse(original); } catch (error) { diagnostic = error; }
    expect(diagnostic).toBeInstanceOf(DocumentReadError);
    expect((diagnostic as DocumentReadError).original).toBe(original);
    expect((diagnostic as DocumentReadError).message).toBeTruthy();
  }
});

describe('axis-workspace autosave draft protection', () => {
  beforeEach(() => {
    resetMemoryVaultForTests();
    pinia = createPinia();
    setActivePinia(pinia);
    adapters.bridge = undefined;
    adapters.download.mockReset();
    adapters.failAxisWrite = false;
    adapters.axisWriteCount = 0;
  });
  afterEach(() => {
    disposePinia(pinia);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('respects autosave interval, protects untouched old drafts, retries failed/invalid saves, and stops when disabled', () => {
    vi.useFakeTimers();
    const accountStore = useAccountStore();
    const accountId = accountStore.account.id;
    const oldDraft = createEmptyProject('old-draft');
    oldDraft.name = '旧草稿';
    setAxisRecovery(accountId, JSON.stringify(packDocument('axis-recovery', { accountId, project: oldDraft, savedProject: null })));
    adapters.axisWriteCount = 0;

    const prefs = useLibraryPreferencesStore();
    const store = useAxisWorkspaceStore();
    expect(store.recoveryAvailable).toBe(true);
    expect(adapters.axisWriteCount).toBe(0);

    // 1. Untouched empty axis must not overwrite old draft after a full interval
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(0);
    expect(store.recover()).toBe(true);
    expect(store.project.id).toBe('old-draft');
    expect(store.project.name).toBe('旧草稿');

    // 2. Multiple edits + undo/redo inside one interval do NOT write immediately; writes ONCE on expiry
    store.command(draft => { draft.name = '10'; });
    store.command(draft => { draft.name = '11'; });
    store.undo();
    store.redo();
    expect(adapters.axisWriteCount).toBe(0);

    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(1);
    const written1 = JSON.parse(getAxisRecovery(accountId)!).document.project as Project;
    expect(written1.name).toBe('11');

    // 3. Subsequent interval with no edits does not repeat writes
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(1);
    expect(store.runAutosave()).toBe(false);

    // 4. Write failure preserves previous recovery and retries successfully on next tick
    store.command(draft => { draft.name = '12'; });
    adapters.failAxisWrite = true;
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(2);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('11');

    adapters.failAxisWrite = false;
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(3);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('12');

    // 5. Invalid draft preserves last valid recovery and retries once valid again
    store.project.id = '';
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(3);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('12');

    store.project.id = 'old-draft';
    store.project.name = '恢复有效';
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(4);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('恢复有效');

    // 6. Disabling autosave writes nothing on timer or manual runAutosave
    prefs.axisAutosave.enabled = false;
    store.command(draft => { draft.name = '13'; });
    vi.advanceTimersByTime(600_000);
    expect(adapters.axisWriteCount).toBe(4);
    expect(store.runAutosave()).toBe(false);
  });
});

describe.skipIf(!existsSync('.references/enka/official-example.json'))('current workspace files and editing', () => {
  beforeAll(async () => {
    recorded = await recordedProject();
    hydratedRecorded = await hydrateProjectActionStates(structuredClone(recorded));
  });
  beforeEach(() => {
    resetMemoryVaultForTests();
    pinia = createPinia();
    setActivePinia(pinia);
    adapters.bridge = undefined;
    adapters.download.mockReset();
    adapters.failAxisWrite = false;
    adapters.axisWriteCount = 0;
  });
  afterEach(() => {
    disposePinia(pinia);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('recovers saved snapshots despite object ordering and auto-purges broken recovery', async () => {
    const accountId = useAccountStore().account.id;
    const store = workspace();
    const { name, ...other } = store.project.candidate.actors[0];
    store.project.candidate.actors[0] = { ...other, name };
    adapters.bridge = nativeBridge();
    expect(await store.saveProject()).toBe(true);
    expect(store.dirty).toBe(false);
    store.replaceProject(createEmptyProject());
    expect(store.recover()).toBe(true);
    expect(store.project.candidate.actors[0].build).toEqual(recorded.candidate.actors[0].build);
    expect(store.project.timeline).toEqual([]);
    expect(store.dirty).toBe(false);
    setAxisRecovery(accountId, '{');
    expect(store.recover()).toBe(false);
    expect(getAxisRecovery(accountId)).toBeNull();
    expect(store.recoveryAvailable).toBe(false);
    expect(store.project.id).toBe(recorded.id);
  });

  it('groups undo/redo and discards abandoned edit branches', () => {
    const store = workspace();
    store.command(project => { project.name = '2'; project.candidate.id = 'renamed-candidate'; });
    store.undo();
    expect(store.project).toEqual(recorded);
    expect(store.canUndo).toBe(false);
    store.redo();
    expect(store.project.name).toBe('2');
    expect(store.project.candidate.id).toBe('renamed-candidate');
    store.project.name = '3';
    store.undo();
    expect(store.project.name).toBe('2');
    store.project.name = '4';
    expect(store.canRedo).toBe(false);
    store.createProject();
    expect(store.canUndo).toBe(false);
  });

  it('preserves edits after cancelled or failed native saves', async () => {
    const store = workspace();
    store.project.name = '2';
    adapters.bridge = nativeBridge({ saveProject: vi.fn(async () => false) });
    expect(await store.saveProject()).toBe(false);
    expect(store.dirty).toBe(true);
    adapters.bridge = nativeBridge({ saveProject: vi.fn(async () => { throw new Error('Disk unavailable'); }) });
    expect(await store.saveProject()).toBe(false);
    expect(store.error).toBe('Disk unavailable');
    expect(store.project.name).toBe('2');
    expect(store.busy).toBe(false);
  });

  it('marks only the snapshot saved and never a different project installed during saving', async () => {
    const store = workspace();
    let finish!: (saved: boolean) => void;
    const save = vi.fn((_content: string) => new Promise<boolean>(resolve => { finish = resolve; }));
    adapters.bridge = nativeBridge({ saveProject: save });
    store.project.name = '2';
    const pending = store.saveProject();
    store.project.name = '3';
    expect(await store.saveProject()).toBe(false);
    finish(true);
    expect(await pending).toBe(true);
    expect(JSON.parse(save.mock.calls[0][0]).document.name).toBe('2');
    expect(store.dirty).toBe(true);
    const previous = store.saveProject();
    store.createProject('next-axis');
    finish(true);
    expect(await previous).toBe(true);
    expect(store.project.id).toBe('next-axis');
    expect(store.dirty).toBe(true);
  });

  it('rejects invalid imports/writes and downloads a validated current snapshot', async () => {
    const store = workspace();
    const before = JSON.stringify(store.project);
    expect(() => store.importContent('{')).toThrow('当前项目保持不变');
    const invalid = snapshot();
    invalid.timeline.push({ id: 'invalid-actor-ref', actor: 'missing', kind: 'action', timeMs: 0, order: 0 });
    expect(() => store.replaceProject(invalid)).toThrow('当前项目保持不变');
    expect(JSON.stringify(store.project)).toBe(before);
    store.project.candidate.actors[0].build!.level = Infinity;
    expect(await store.saveProject()).toBe(false);
    expect(adapters.download).not.toHaveBeenCalled();
    expect(store.error).toContain('非法');
    store.replaceProject(snapshot());
    expect(await store.saveProject()).toBe(true);
    expect(adapters.download.mock.calls[0]).toEqual([packDocument('axis', store.project), `${store.project.id}.json`]);
    expect(store.dirty).toBe(false);
  });

  it('preserves edits on cancelled/invalid native open and accepts current files', async () => {
    const store = workspace();
    expect(await store.openNativeProject()).toBe(false);
    store.project.name = '2';
    adapters.bridge = nativeBridge();
    expect(await store.openNativeProject()).toBe(true);
    expect(store.project.name).toBe('2');
    adapters.bridge = nativeBridge({ openProject: vi.fn(async () => '{broken') });
    await store.openNativeProject();
    expect(store.error).toContain('当前项目保持不变');
    expect(store.project.name).toBe('2');
    adapters.bridge = nativeBridge({ openProject: vi.fn(async () => JSON.stringify(packDocument('axis', recorded))) });
    await store.openNativeProject();
    expect(store.project).toEqual(hydratedRecorded);
    expect(store.dirty).toBe(false);
    expect(store.busy).toBe(false);
  });

  it('validates browser files and rejects oversized files before reading', async () => {
    const store = workspace();
    await store.inputFile(new File([JSON.stringify(packDocument('axis', recorded))], 'axis.json'));
    const oversized = new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'large.json');
    const text = vi.spyOn(oversized, 'text');
    await store.inputFile(oversized);
    expect(text).not.toHaveBeenCalled();
    expect(store.error).toContain('8 MiB');
    await store.inputFile(new File(['{'], 'bad.json'));
    expect(store.error).toContain('当前项目保持不变');
    expect(store.project).toEqual(hydratedRecorded);
  });

  it('repairs selection and saves/reopens the current empty document', async () => {
    const store = workspace();
    store.actorId = 'missing';
    store.selectedId = 'missing';
    store.replaceProject(snapshot());
    expect(store.actorId).toBe(recorded.candidate.actors[0].id);
    expect(store.selectedId).toBe('');
    store.createProject('empty-axis');
    expect(store.actor).toBeUndefined();
    expect(store.actorId).toBe('');
    expect(store.dirty).toBe(true);
    expect(await store.saveProject()).toBe(true);
    const saved = JSON.stringify(adapters.download.mock.calls[0][0]);
    store.replaceProject(snapshot());
    store.importContent(saved);
    expect(store.project).toEqual(createEmptyProject('empty-axis', { ...DEFAULT_PROJECT_TIMING, autoExpand: true }));
    expect(store.dirty).toBe(false);
  });

  it('ignores late worker replies after edits, project switches and cancellation', () => {
    class TestWorker {
      static instances: TestWorker[] = [];
      onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
      onerror: (() => void) | null = null;
      request!: AxisRequest;
      terminated = false;
      constructor() { TestWorker.instances.push(this); }
      postMessage(request: AxisRequest) { this.request = request; }
      terminate() { this.terminated = true; }
      reply() {
        const { taskId, session, revision, project } = this.request;
        this.onmessage?.({ data: { taskId, session, revision, result: evaluateTimeline(project) } } as MessageEvent<AxisResponse>);
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', TestWorker);
    const store = workspace();
    const timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal' as const, enableHitlag: true, autoExpand: false };
    store.command(draft => { draft.timing = timing; });
    vi.runOnlyPendingTimers();
    const first = TestWorker.instances.at(-1)!;
    expect(first.request.project.timing).toEqual(timing);
    expect(first.request.project.enemy).toEqual(store.project.enemy);
    store.project.name = '2';
    expect(first.terminated).toBe(true);
    first.reply();
    expect(store.runState).toBe('计算中');
    expect(store.result.totalValue).toBeNull();
    vi.runOnlyPendingTimers();
    TestWorker.instances.at(-1)!.reply();
    expect(store.runState).toBe('计算完成');
    const evaluatedTotal = store.result.totalValue;
    store.run();
    expect(store.runState).toBe('计算中');
    expect(store.result.totalValue).toBeNull();
    expect(store.projectionResult.totalValue).toBe(evaluatedTotal);
    vi.runOnlyPendingTimers();
    const previous = TestWorker.instances.at(-1)!;
    store.createProject();
    previous.reply();
    expect(store.runState).toBe('计算中');
    vi.runOnlyPendingTimers();
    const cancelled = TestWorker.instances.at(-1)!;
    store.cancelRun();
    cancelled.reply();
    expect(store.runState).toBe('已取消');
    expect(store.result.totalValue).toBeNull();
  });

  it('reuses an idle worker across completed runs while terminating active runs on edit or cancel', () => {
    class TestWorker {
      static instances: TestWorker[] = [];
      onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
      onerror: (() => void) | null = null;
      requests: AxisRequest[] = [];
      terminated = false;
      constructor() { TestWorker.instances.push(this); }
      postMessage(request: AxisRequest) { this.requests.push(request); }
      terminate() { this.terminated = true; }
      reply() {
        const { taskId, session, revision, project } = this.requests.at(-1)!;
        this.onmessage?.({ data: { taskId, session, revision, result: evaluateTimeline(project) } } as MessageEvent<AxisResponse>);
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', TestWorker);
    const store = workspace();
    vi.runOnlyPendingTimers();
    expect(TestWorker.instances).toHaveLength(1);
    const worker = TestWorker.instances[0];
    worker.reply();
    expect(store.runState).toBe('计算完成');
    expect(worker.terminated).toBe(false);

    store.run();
    vi.runOnlyPendingTimers();
    expect(TestWorker.instances).toHaveLength(1);
    expect(worker.requests).toHaveLength(2);
    worker.reply();
    expect(store.runState).toBe('计算完成');

    store.run();
    vi.runOnlyPendingTimers();
    store.project.name = '2';
    expect(worker.terminated).toBe(true);
    vi.runOnlyPendingTimers();
    expect(TestWorker.instances).toHaveLength(2);
    const nextWorker = TestWorker.instances[1];
    store.cancelRun();
    expect(nextWorker.terminated).toBe(true);
  });

  it('keeps projectionResult effectInstances stable during worker recompute while keeping result pending', () => {
    class TestWorker {
      static instances: TestWorker[] = [];
      onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
      onerror: (() => void) | null = null;
      requests: AxisRequest[] = [];
      terminated = false;
      constructor() { TestWorker.instances.push(this); }
      postMessage(request: AxisRequest) { this.requests.push(request); }
      terminate() { this.terminated = true; }
      reply() {
        const { taskId, session, revision, project } = this.requests.at(-1)!;
        this.onmessage?.({ data: { taskId, session, revision, result: evaluateTimeline(project) } } as MessageEvent<AxisResponse>);
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', TestWorker);
    const store = workspace();
    vi.runOnlyPendingTimers();
    TestWorker.instances[0].reply();
    expect(store.runState).toBe('计算完成');
    const initialInstances = store.result.effectInstances ?? [];
    expect(initialInstances.length).toBeGreaterThan(0);

    // Trigger a routine edit while worker recomputes: result turns pending, projectionResult retains effectInstances to avoid buff flicker.
    store.command(draft => { draft.name = 'edited-buff'; });
    expect(store.runState).toBe('计算中');
    expect(store.result.totalValue).toBeNull();
    expect(store.result.effectInstances).toBeUndefined();
    expect(store.projectionResult.effectInstances).toEqual(initialInstances);

    // Explicit cancel or switching to a new blank project clears carried-over projection instances.
    store.cancelRun();
    expect(store.projectionResult.effectInstances).toBeUndefined();
  });
});
