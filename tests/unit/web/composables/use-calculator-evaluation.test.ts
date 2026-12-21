import { describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import type { AxisResponse, DamageCalculatorDocument, Project, RequiredInput } from '@leyline/schema';
import { APP_VERSION } from '@leyline/schema/version';
import type { AxisRequest } from '../../../../src/web/src/domain/workbench/axis-task';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useCalculatorEvaluation } from '../../../../src/web/src/composables/calculator/use-calculator-evaluation';

function sampleDocument(): DamageCalculatorDocument {
  const project: Project = createEmptyProject('calc-eval-test');
  project.candidate.actors.push({
    id: 'actor-1',
    name: 'Tester',
    character: 'def-char',
    weapon: 'def-wpn',
    element: 'pyro',
    inputs: {},
  });
  project.timeline.push({
    id: 'hit-1',
    actor: 'actor-1',
    timeMs: 0,
    order: 0,
    kind: 'damage',
    definition: 'def-dmg',
    damage: {
      hit: {
        definition: { group: 'characters', namespace: 'builtin', id: 'test-char' },
        hitId: 'test-hit',
      },
      crit: 'critical',
      reaction: 'none',
    },
  });
  return {
    kind: 'damage-calculator',
    project,
    actorId: 'actor-1',
    recordId: 'hit-1',
  };
}

function makeAxisResult(value: number | null, requiredInputs: RequiredInput[] = []): AxisResponse['result'] {
  return {
    status: value == null ? 'partial' : 'complete',
    totalValue: value,
    diagnostics: [],
    points: [
      {
        id: 'hit-1',
        timeMs: 0,
        value,
        issues: [],
        diagnostics: [],
        real: {
          status: value == null ? 'partial' : 'complete',
          value,
          issues: [],
          scaling: [],
          panel: { element: 'pyro', stats: {}, modifiers: [] },
          diagnostics: [],
          structured: {
            outputs: [],
            trace: [],
            requiredInputs,
          },
        },
      },
    ],
  } as unknown as AxisResponse['result'];
}

class FakeWorker {
  onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: (() => void) | null = null;
  requests: AxisRequest[] = [];
  terminated = false;
  private delivered = 0;

  postMessage(request: AxisRequest) {
    this.requests.push(request);
  }

  terminate() {
    this.terminated = true;
  }

  flushBatch(values: [number | null, number | null], requiredInputs: RequiredInput[] = []) {
    const batch = this.requests.slice(this.delivered);
    this.delivered = this.requests.length;
    batch.forEach((request, index) => {
      const value = values[index] ?? values[0];
      this.onmessage?.({
        data: {
          taskId: request.taskId,
          session: request.session,
          revision: request.revision,
          result: makeAxisResult(value, requiredInputs),
        },
      } as MessageEvent<AxisResponse>);
    });
  }

  failCurrent(error: string) {
    const request = this.requests.at(-1)!;
    this.onmessage?.({
      data: {
        taskId: request.taskId,
        session: request.session,
        revision: request.revision,
        error,
        result: makeAxisResult(null),
      },
    } as MessageEvent<AxisResponse>);
  }
}

describe('useCalculatorEvaluation', () => {
  it('reuses the idle worker across completed runs', async () => {
    const workers: FakeWorker[] = [];
    const scope = effectScope();
    const state = scope.run(() => useCalculatorEvaluation({
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;
    const doc = sampleDocument();
    const hooks = {
      onMissingPresets: () => undefined,
      onError: vi.fn(),
      onException: vi.fn(),
    };

    const firstRun = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(1);
    expect(state.working.value).toBe(true);
    workers[0].flushBatch([1200, 900]);
    await firstRun;

    expect(state.working.value).toBe(false);
    expect(workers[0].terminated).toBe(false);
    expect(state.criticalResult.value?.totalValue).toBe(1200);
    expect(state.expectedResult.value?.totalValue).toBe(900);

    const secondRun = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(1);
    expect(workers[0].requests).toHaveLength(4);
    workers[0].flushBatch([1500, 1100]);
    await secondRun;

    expect(workers[0].terminated).toBe(false);
    expect(state.criticalResult.value?.totalValue).toBe(1500);
    expect(state.expectedResult.value?.totalValue).toBe(1100);
    expect(hooks.onError).not.toHaveBeenCalled();
    expect(hooks.onException).not.toHaveBeenCalled();

    scope.stop();
    expect(workers[0].terminated).toBe(true);
  });

  it('terminates in-flight workers on invalidation or preemption and handles errors cleanly', async () => {
    const workers: FakeWorker[] = [];
    const scope = effectScope();
    const state = scope.run(() => useCalculatorEvaluation({
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;
    const doc = sampleDocument();
    const onError = vi.fn();
    const hooks = {
      onMissingPresets: () => undefined,
      onError,
      onException: vi.fn(),
    };

    const abortedRun = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(1);
    state.invalidate();
    expect(workers[0].terminated).toBe(true);
    await abortedRun;
    expect(state.working.value).toBe(false);

    const preemptedRun = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(2);
    const winningRun = state.evaluate(doc, hooks);
    expect(workers[1].terminated).toBe(true);
    expect(workers).toHaveLength(3);

    workers[2].flushBatch([2000, 1600]);
    await Promise.all([preemptedRun, winningRun]);
    expect(state.criticalResult.value?.totalValue).toBe(2000);
    expect(state.expectedResult.value?.totalValue).toBe(1600);

    const erroredRun = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(3);
    workers[2].failCurrent('worker failed');
    await erroredRun;
    expect(onError).toHaveBeenCalledWith('worker failed');
    expect(workers[2].terminated).toBe(true);
    expect(state.working.value).toBe(false);

    scope.stop();
  });

  it('keeps the warm worker when missing-preset recovery synchronously invalidates and retries', async () => {
    const workers: FakeWorker[] = [];
    const scope = effectScope();
    const state = scope.run(() => useCalculatorEvaluation({
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;
    const doc = sampleDocument();
    let retried = false;
    const hooks = {
      onMissingPresets: (): Promise<void> | undefined => {
        if (retried) return undefined;
        retried = true;
        state.invalidate();
        const retryPromise = state.evaluate(doc, hooks);
        workers[0].flushBatch([3200, 2400]);
        return retryPromise;
      },
      onError: vi.fn(),
      onException: vi.fn(),
    };

    const run = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(1);
    workers[0].flushBatch([null, null], [{
      key: 'hpRatio',
      type: { kind: 'quantity', unit: 'scalar' },
      scope: 'owner',
      requiredBy: ['hit'],
      sourceRefs: [],
    }]);
    await run;

    expect(retried).toBe(true);
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
    expect(state.criticalResult.value?.totalValue).toBe(3200);
    expect(state.expectedResult.value?.totalValue).toBe(2400);

    // Soft invalidation preserves previous results so UI updates in place without collapsing
    state.invalidate({ preserveResults: true });
    expect(state.criticalResult.value?.totalValue).toBe(3200);
    expect(state.expectedResult.value?.totalValue).toBe(2400);

    scope.stop();
  });
});
