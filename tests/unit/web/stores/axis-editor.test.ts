import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { storageKeyFor } from '@leyline/schema/version';
import { DEFAULT_CYCLE_INPUT_MODES, INPUT_MODE_ORDER, useAxisEditorStore } from '../../../../src/web/src/stores/axis/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis/axis-workspace';
import { useCalculatorSessionStore } from '../../../../src/web/src/stores/workspace/calculator-session';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

function createMemoryStorage(initial: Iterable<[string, string]> = []) {
  const map = new Map<string, string>(initial);
  return {
    map,
    api: {
      get length() { return map.size; },
      key: (index: number) => [...map.keys()][index] ?? null,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
      removeItem: (key: string) => { map.delete(key); },
    },
  };
}

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('axis-editor cycleInputModes preference', () => {
  it('defaults to the first three modes and cycles only through checked modes in canonical order', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    const store = useAxisEditorStore();
    expect(INPUT_MODE_ORDER).toEqual(['action', 'damage', 'buffs', 'energy', 'monster', 'state']);
    expect(store.cycleInputModes).toEqual([...DEFAULT_CYCLE_INPUT_MODES]);
    expect(store.focusLayer).toBe('action');

    expect(store.cycleFocusLayer()).toBe('damage');
    expect(store.cycleFocusLayer()).toBe('buffs');
    expect(store.cycleFocusLayer()).toBe('action');

    // Toggle off buffs, toggle on state and energy -> canonical order is action, damage, energy, state
    store.toggleCycleInputMode('buffs');
    store.toggleCycleInputMode('state');
    store.toggleCycleInputMode('energy');
    expect(store.cycleInputModes).toEqual(['action', 'damage', 'energy', 'state']);

    // When current focusLayer is unchecked (monster), cycling jumps to first checked mode
    store.setFocusLayer('monster');
    expect(store.cycleFocusLayer()).toBe('action');
    expect(store.cycleFocusLayer()).toBe('damage');
    expect(store.cycleFocusLayer()).toBe('energy');
    expect(store.cycleFocusLayer()).toBe('state');
    expect(store.cycleFocusLayer()).toBe('action');
  });

  it('persists checked modes globally across project resets, session restores, and fresh reloads', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    const store = useAxisEditorStore();
    store.setCycleInputModes(['state', 'damage']);
    expect(store.cycleInputModes).toEqual(['damage', 'state']);

    store.resetProjectScopedState({ projectId: 'project-b', resetCursor: true });
    store.syncProject('project-c', { resetCursor: true });
    store.restoreSessionState(undefined, 'project-d');
    expect(store.cycleInputModes).toEqual(['damage', 'state']);

    // Simulate reload with a fresh Pinia instance reading the same localStorage
    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);

    const reloaded = useAxisEditorStore();
    expect(reloaded.cycleInputModes).toEqual(['damage', 'state']);
    expect(reloaded.cycleFocusLayer()).toBe('damage');
    expect(reloaded.cycleFocusLayer()).toBe('state');
  });

  it('handles empty selection safely and falls back when persisted list contains only invalid values', () => {
    const prefsKey = storageKeyFor('axis-editor-prefs');
    const storage = createMemoryStorage([
      [prefsKey, JSON.stringify({ cycleInputModes: ['not-a-layer'] })],
    ]);
    vi.stubGlobal('localStorage', storage.api);

    const store = useAxisEditorStore();
    expect(store.cycleInputModes).toEqual([...DEFAULT_CYCLE_INPUT_MODES]);

    store.setCycleInputModes([]);
    expect(store.cycleInputModes).toEqual([]);
    expect(store.cycleFocusLayer()).toBeNull();
    expect(store.focusLayer).toBe('action');

    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);
    expect(useAxisEditorStore().cycleInputModes).toEqual([]);
  });
});

describe('axis-editor timeRange and timeline analysis handoff', () => {
  it('normalizes, captures, restores, and resets timeRange cleanly', () => {
    const store = useAxisEditorStore();
    expect(store.timeRange).toBeNull();

    // Swapped bounds normalize to [startMs, endMs]; zero-width clears.
    store.setTimeRange({ startMs: 8000, endMs: 2500 });
    expect(store.timeRange).toEqual({ startMs: 2500, endMs: 8000 });

    const snap = store.captureSessionState();
    expect(snap.timeRange).toEqual({ startMs: 2500, endMs: 8000 });

    store.setTimeRange({ startMs: 3000, endMs: 3000 });
    expect(store.timeRange).toBeNull();

    store.restoreSessionState(snap, 'proj-1');
    expect(store.timeRange).toEqual({ startMs: 2500, endMs: 8000 });

    store.resetProjectScopedState({ projectId: 'proj-2' });
    expect(store.timeRange).toBeNull();
  });

  it('clears timeRange when startMs or endMs is NaN or non-finite instead of coercing to 0', () => {
    const store = useAxisEditorStore();
    store.setTimeRange({ startMs: 1000, endMs: 5000 });
    expect(store.timeRange).toEqual({ startMs: 1000, endMs: 5000 });

    store.setTimeRange({ startMs: Number.NaN, endMs: 4000 });
    expect(store.timeRange).toBeNull();

    store.setTimeRange({ startMs: 1000, endMs: 5000 });
    store.setTimeRange({ startMs: 1000, endMs: Number.POSITIVE_INFINITY });
    expect(store.timeRange).toBeNull();

    store.setTimeRange({ startMs: 1000, endMs: 5000 });
    store.setTimeRange({ startMs: Number.NEGATIVE_INFINITY, endMs: 3000 });
    expect(store.timeRange).toBeNull();
  });

  it('preserves timeRange across command/undo/redo while resetting it on project replacement even with the same project id', () => {
    vi.stubGlobal('Worker', undefined);
    const axis = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    const proj = createEmptyProject('same-proj-id');
    axis.replaceProject(proj);

    editor.setTimeRange({ startMs: 1500, endMs: 6500 });
    axis.command(draft => { draft.name = 'edited'; });
    expect(editor.timeRange).toEqual({ startMs: 1500, endMs: 6500 });
    axis.undo();
    expect(editor.timeRange).toEqual({ startMs: 1500, endMs: 6500 });
    axis.redo();
    expect(editor.timeRange).toEqual({ startMs: 1500, endMs: 6500 });

    // Reopening/replacing a project with the identical id must clear stale project-scoped editor state.
    axis.replaceProject(createEmptyProject('same-proj-id'));
    expect(editor.timeRange).toBeNull();
  });

  it('queues and consumes account-scoped timeline analysis intents cleanly', () => {
    const session = useCalculatorSessionStore();
    session.requestTimelineAnalysis('acc-1', {
      scope: 'time-range',
      recordIds: ['d1', 'd2', 'd1'],
      timeRange: { startMs: 1000, endMs: 6000 },
    });

    // Wrong account cannot consume the intent.
    expect(session.consumePendingTimelineAnalysis('acc-2')).toBeUndefined();

    const consumed = session.consumePendingTimelineAnalysis('acc-1');
    expect(consumed?.scope).toBe('time-range');
    expect(consumed?.recordIds).toEqual(['d1', 'd2']);
    expect(consumed?.timeRange).toEqual({ startMs: 1000, endMs: 6000 });
    expect(session.consumePendingTimelineAnalysis('acc-1')).toBeUndefined();
  });
});
