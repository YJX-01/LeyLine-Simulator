import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProxy, reactive, ref } from 'vue';
import type { Project } from '@leyline/schema';
import { evaluateTimeline } from '@leyline/engine';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { fileSignature } from '../../../../src/web/src/domain/shared/file-signature';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import type { AxisRequest, AxisResponse } from '../../../../src/web/src/domain/workbench/axis-task';
import {
  cloneProjectShallowHeavy,
  fastProjectSignature,
  markHeavySubtreesRaw,
} from '../../../../src/web/src/stores/axis-workspace-signature';
import {
  clearRecoveryFor,
  inspectRecoveryEnvelope,
  maxProjectBytes,
  parseRecoveryDocument,
  readRecoveryRaw,
  recoveryKey,
  recoveryKeyFor,
} from '../../../../src/web/src/stores/axis-workspace-storage';
import { createAxisHistoryController, maxHistoryDepth } from '../../../../src/web/src/stores/axis-workspace-history';
import { createAxisWorkerController } from '../../../../src/web/src/stores/axis-workspace-worker';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    api: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
      removeItem: (key: string) => { map.delete(key); },
    },
  };
}

describe('axis-workspace-signature', () => {
  it('matches fileSignature byte-for-byte across cached heavy subtrees and respects build guards', () => {
    const project = createEmptyProject('sig-test');
    const build = { kind: 'calculation-build', level: 80, ascension: 5, constellation: 0, refinement: 1, weaponLevel: 80, weaponAscension: 5, talents: { normal: 6, skill: 6, burst: 6 }, artifacts: [] };
    project.candidate.actors.push({
      id: 'actor-1',
      name: '测试角色',
      inputs: {},
      build: build as unknown as Project['candidate']['actors'][number]['build'],
    });
    project.reactionRules = { version: '1', entries: [] } as unknown as Project['reactionRules'];
    expect(fastProjectSignature(project)).toBe(fileSignature(project));

    // Mutating a guarded scalar field invalidates the cached signature.
    build.level = 90;
    expect(fastProjectSignature(project)).toBe(fileSignature(project));
  });

  it('marks heavy subtrees raw and clones only lightweight mutable fields', () => {
    const project = createEmptyProject('clone-test');
    const build = { kind: 'calculation-build', level: 90, ascension: 6, constellation: 0, refinement: 1, weaponLevel: 90, weaponAscension: 6, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [] };
    project.candidate.actors.push({
      id: 'actor-1',
      name: '原名',
      inputs: {},
      build: build as unknown as Project['candidate']['actors'][number]['build'],
    });
    markHeavySubtreesRaw(project);
    const wrapped = reactive({ b: project.candidate.actors[0].build });
    expect(isProxy(wrapped.b)).toBe(false);

    const cloned = cloneProjectShallowHeavy(project);
    expect(cloned.candidate.actors[0].build).toBe(project.candidate.actors[0].build);
    cloned.name = '已修改';
    cloned.candidate.actors[0].name = '新名';
    expect(project.name).toBeUndefined();
    expect(project.candidate.actors[0].name).toBe('原名');
  });
});

describe('axis-workspace-storage', () => {
  it('inspects, falls back, auto-cleans corrupt recovery keys, and protects other accounts', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    expect(inspectRecoveryEnvelope('{')).toEqual({ valid: false });
    expect(inspectRecoveryEnvelope(JSON.stringify(packDocument('axis', createEmptyProject('a'))))).toEqual({ valid: false });

    const docA = JSON.stringify(packDocument('axis-recovery', { accountId: 'acc-a', project: createEmptyProject('a'), savedProject: null }));
    const docB = JSON.stringify(packDocument('axis-recovery', { accountId: 'acc-b', project: createEmptyProject('b'), savedProject: null }));
    storage.map.set(recoveryKey, docA);
    storage.map.set(recoveryKeyFor('acc-b'), docB);

    expect(readRecoveryRaw('acc-a')).toBe(docA);
    expect(readRecoveryRaw('acc-b')).toBe(docB);

    clearRecoveryFor('acc-b');
    expect(storage.map.has(recoveryKeyFor('acc-b'))).toBe(false);
    expect(storage.map.get(recoveryKey)).toBe(docA);

    storage.map.set(recoveryKey, '{invalid');
    expect(readRecoveryRaw('acc-a')).toBeNull();
    expect(storage.map.has(recoveryKey)).toBe(false);

    storage.map.set(recoveryKeyFor('acc-c'), '{invalid');
    expect(readRecoveryRaw('acc-c')).toBeNull();
    expect(storage.map.has(recoveryKeyFor('acc-c'))).toBe(false);
  });

  it('parses valid recovery documents and rejects oversized payloads', () => {
    const proj = createEmptyProject('recover-1');
    const serialized = JSON.stringify(packDocument('axis-recovery', { accountId: 'acc-1', project: proj, savedProject: proj }));
    const parsed = parseRecoveryDocument(serialized);
    expect(parsed.next.id).toBe('recover-1');
    expect(parsed.previousSaved).toBe(fileSignature(proj));

    expect(() => parseRecoveryDocument('x'.repeat(maxProjectBytes + 1))).toThrow('恢复副本超过大小限制');
  });
});

describe('axis-workspace-history', () => {
  it('caps history depth, clears future on push, supports undo/redo, and isolates captured arrays', () => {
    const ctrl = createAxisHistoryController();
    for (let i = 0; i < maxHistoryDepth + 5; i++) {
      ctrl.push(createEmptyProject(`p-${i}`));
    }
    expect(ctrl.history.value).toHaveLength(maxHistoryDepth);
    expect(ctrl.history.value[0].id).toBe('p-5');
    expect(ctrl.canUndo.value).toBe(true);
    expect(ctrl.canRedo.value).toBe(false);

    const undone = ctrl.popUndo(createEmptyProject('current'));
    expect(undone?.id).toBe(`p-${maxHistoryDepth + 4}`);
    expect(ctrl.canRedo.value).toBe(true);

    const captured = ctrl.capture();
    ctrl.push(createEmptyProject('branch'));
    expect(ctrl.canRedo.value).toBe(false);
    expect(captured.future).toHaveLength(1);

    ctrl.restore(captured);
    expect(ctrl.canRedo.value).toBe(true);
    expect(ctrl.popRedo(createEmptyProject('after-restore'))?.id).toBe('current');
  });
});

describe('axis-workspace-worker', () => {
  it('ignores stale responses, handles worker error, and terminates on cancel/dispose', () => {
    class FakeWorker {
      static instances: FakeWorker[] = [];
      onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
      onerror: (() => void) | null = null;
      requests: AxisRequest[] = [];
      terminated = false;
      constructor() { FakeWorker.instances.push(this); }
      postMessage(request: AxisRequest) { this.requests.push(request); }
      terminate() { this.terminated = true; }
      reply() {
        const req = this.requests.at(-1)!;
        this.onmessage?.({ data: { taskId: req.taskId, session: req.session, revision: req.revision, result: evaluateTimeline(req.project) } } as MessageEvent<AxisResponse>);
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);

    const project = ref(createEmptyProject('worker-test'));
    const error = ref('');
    let session = 1;
    let revision = 1;
    const ctrl = createAxisWorkerController({ project, error, getSession: () => session, getRevision: () => revision });

    ctrl.run();
    vi.runOnlyPendingTimers();
    const first = FakeWorker.instances[0];
    revision = 2;
    ctrl.run();
    expect(first.terminated).toBe(true);
    first.reply();
    expect(ctrl.runState.value).toBe('计算中');

    vi.runOnlyPendingTimers();
    const second = FakeWorker.instances[1];
    second.reply();
    expect(ctrl.runState.value).toBe('计算完成');

    ctrl.run();
    vi.runOnlyPendingTimers();
    second.onerror?.();
    expect(ctrl.runState.value).toBe('计算失败');
    expect(error.value).toContain('计算进程未能完成');

    ctrl.run();
    vi.runOnlyPendingTimers();
    const third = FakeWorker.instances[2];
    ctrl.dispose();
    expect(third.terminated).toBe(true);
  });
});
