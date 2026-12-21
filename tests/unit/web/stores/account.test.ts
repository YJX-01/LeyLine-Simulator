import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { DesktopBridge } from '../../../../src/web/src/platform/desktop';
import { resetMemoryVaultForTests } from '../../../../src/web/src/platform/account-vault';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { createAccount } from '../../../../src/web/src/domain/account/account';

const adapters = vi.hoisted(() => ({ bridge: undefined as DesktopBridge | undefined, download: vi.fn() }));
vi.mock('../../../../src/web/src/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../../../src/web/src/domain/shared/download', () => ({ downloadJson: adapters.download }));

let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  resetMemoryVaultForTests();
  pinia = createPinia();
  setActivePinia(pinia);
  adapters.bridge = undefined;
  adapters.download.mockReset();
});
afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('account repository', () => {
  it('never writes domain account state to localStorage and rejects unsupported old document bytes', () => {
    const old = JSON.stringify({ ...createAccount(), schemaVersion: 2 });
    const memory = new Map([['leyline-account-v2', old]]);
    const setItem = vi.fn((key: string, value: string) => memory.set(key, value));
    const getItem = vi.fn((key: string) => memory.get(key) ?? null);
    vi.stubGlobal('localStorage', { getItem, setItem });
    const store = useAccountStore();
    expect(store.account.kind).toBe('account');
    expect(getItem).not.toHaveBeenCalled();
    expect(() => store.importContent(old)).toThrow();
    store.create('当前账号');
    expect(setItem).not.toHaveBeenCalled();
    expect(memory.get('leyline-account-v2')).toBe(old);
  });

  it('tracks revision once per commitEdit and increments on direct mutations without JSON serialization', () => {
    const store = useAccountStore();
    const initialRevision = store.revision;
    store.commitEdit({ ...store.account, name: '已提交的账号' });
    expect(store.revision).toBe(initialRevision + 1);
    store.account.name = '继续编辑';
    expect(store.revision).toBe(initialRevision + 2);
    expect(store.account.name).toBe('继续编辑');
  });

  it('tracks dirty state by revision without serializing on repeated reads', async () => {
    const store = useAccountStore();
    store.account.name = '已保存的账号';
    await expect(store.save()).resolves.toBe(true);
    expect(store.dirty).toBe(false);

    const stringify = vi.spyOn(JSON, 'stringify');
    store.account.name = '保存后的新编辑';
    const writesAfterEdit = stringify.mock.calls.length;
    expect(store.dirty).toBe(true);
    expect(store.dirty).toBe(true);
    expect(stringify).toHaveBeenCalledTimes(writesAfterEdit);

    await expect(store.save()).resolves.toBe(true);
    expect(store.dirty).toBe(false);
    store.updateMetadata({ name: '元数据编辑' });
    expect(store.dirty).toBe(true);
  });

  it('roundtrips an independent file and preserves existing account on invalid import', async () => {
    const store = useAccountStore();
    store.account.name = '测试账号';
    expect(await store.save()).toBe(true);
    const content = JSON.stringify(adapters.download.mock.calls[0][0]);
    store.create('其他账号');
    store.importContent(content);
    expect(store.account.name).toBe('测试账号');
    expect(store.dirty).toBe(false);
    expect(() => store.importContent('{')).toThrow();
    expect(store.account.name).toBe('测试账号');
    expect(() => store.importContent('{"schemaVersion":1,"kind":"axis"}')).toThrow();
  });

  it('preserves dirty edits on save cancellation, failure and edits during a save', async () => {
    const store = useAccountStore();
    adapters.bridge = { openProject: async () => null, saveProject: async () => false };
    expect(await store.save()).toBe(false);
    expect(store.dirty).toBe(true);
    adapters.bridge.saveProject = async () => { throw new Error('disk'); };
    expect(await store.save()).toBe(false);
    expect(store.error).toContain('保存失败');
    let finish!: (value: boolean) => void;
    adapters.bridge.saveProject = () => new Promise(resolve => { finish = resolve; });
    const pending = store.save();
    store.account.name = '保存期间编辑';
    finish(true);
    expect(await pending).toBe(true);
    expect(store.dirty).toBe(true);
    expect(store.account.name).toBe('保存期间编辑');
  });

  it('persists and restores account drafts across store reloads via the unified vault', async () => {
    const first = useAccountStore();
    await first.hydrate();
    first.account.name = '草稿账号';
    await first.flushActive();

    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);
    const restored = useAccountStore();
    await restored.hydrate();
    expect(restored.account.name).toBe('草稿账号');
    expect(restored.dirty).toBe(true);
  });
});
