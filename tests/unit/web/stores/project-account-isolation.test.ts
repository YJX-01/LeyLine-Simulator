import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createAccount } from '../../../../src/web/src/domain/account/account';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useAccountStore } from '../../../../src/web/src/stores/account';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis-workspace';
import { useCalculatorSessionStore } from '../../../../src/web/src/stores/calculator-session';

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('per-account project session isolation', () => {
  it('isolates timeline axis projects, undo stacks, editor state, and recovery across account switches', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });

    const accountStore = useAccountStore();
    const accountA = createAccount('账号甲');
    const accountB = createAccount('账号乙');
    accountStore.loadAccountSnapshot(accountA);

    const axis = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    const calculatorSession = useCalculatorSessionStore();

    axis.command(draft => {
      draft.name = '账号甲专属轴';
      draft.revision = '2';
    });
    editor.setCursor(3500);
    expect(axis.runAutosave()).toBe(true);
    expect(axis.recoveryAvailable).toBe(true);
    expect(axis.canUndo).toBe(true);

    // Switch to account B: timeline resets to a blank project and must not expose account A's recovery draft.
    accountStore.loadAccountSnapshot(accountB);
    expect(axis.project.name).toBeUndefined();
    expect(axis.canUndo).toBe(false);
    expect(axis.recoveryAvailable).toBe(false);
    expect(editor.cursorMs).toBe(0);

    axis.command(draft => {
      draft.name = '账号乙专属轴';
    });
    editor.setCursor(7000);
    expect(axis.runAutosave()).toBe(true);
    expect(axis.recoveryAvailable).toBe(true);

    // Switch back to account A: restores account A's draft, undo stack, and cursor position.
    accountStore.loadAccountSnapshot(accountA);
    expect(axis.project.name).toBe('账号甲专属轴');
    expect(axis.canUndo).toBe(true);
    expect(axis.recoveryAvailable).toBe(true);
    expect(editor.cursorMs).toBe(3500);

    // Evicting account B wipes account B's cached session and recovery.
    calculatorSession.evictAccount(accountB.id);
    accountStore.loadAccountSnapshot(accountB);
    expect(axis.project.name).toBeUndefined();
    expect(axis.recoveryAvailable).toBe(false);
  });

  it('isolates calculator session snapshots per account and clears evicted accounts', () => {
    const session = useCalculatorSessionStore();
    const docA = { schemaVersion: '0.5.0' as const, kind: 'damage-calculator' as const, actorId: 'actor-a', project: createEmptyProject('calc-a') };
    const docB = { schemaVersion: '0.5.0' as const, kind: 'damage-calculator' as const, actorId: 'actor-b', project: createEmptyProject('calc-b') };

    session.publish({
      accountId: 'acc-a',
      document: docA,
      selectedLabel: '命中 A',
      buffs: [],
      working: false,
      effectiveStats: [],
    });
    session.publish({
      accountId: 'acc-b',
      document: docB,
      selectedLabel: '命中 B',
      buffs: [],
      working: false,
      effectiveStats: [],
    });

    expect(session.snapshotFor('acc-a')?.selectedLabel).toBe('命中 A');
    expect(session.snapshotFor('acc-b')?.selectedLabel).toBe('命中 B');

    session.evictAccount('acc-a');
    expect(session.snapshotFor('acc-a')).toBeUndefined();
    expect(session.epochFor('acc-a')).toBe(1);
    expect(session.snapshotFor('acc-b')?.selectedLabel).toBe('命中 B');
  });
});
