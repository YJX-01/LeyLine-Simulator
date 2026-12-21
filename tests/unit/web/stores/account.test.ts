import { storageKeyFor } from '@leyline/schema/version';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { DesktopBridge } from '../../../../src/web/src/platform/desktop';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { createAccount } from '../../../../src/web/src/domain/account/account';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';

const adapters = vi.hoisted(() => ({ bridge: undefined as DesktopBridge | undefined, download: vi.fn() }));
vi.mock('../../../../src/web/src/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../../../src/web/src/domain/shared/download', () => ({ downloadJson: adapters.download }));
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => { pinia = createPinia(); setActivePinia(pinia); adapters.bridge = undefined; adapters.download.mockReset(); });
afterEach(() => { disposePinia(pinia); vi.unstubAllGlobals(); });
describe('account repository', () => {
  it('uses only the current namespace and preserves unsupported old document bytes', () => {
    const old = JSON.stringify({ ...createAccount(), schemaVersion: 2 });
    const memory = new Map([['leyline-account-v2', old]]);
    const getItem = vi.fn((key: string) => memory.get(key) ?? null);
    vi.stubGlobal('localStorage', { getItem, setItem: (key: string, value: string) => memory.set(key, value) });
    const store = useAccountStore();
    expect(store.account.kind).toBe('account');
    expect(getItem.mock.calls.some(([key]) => key === 'leyline-account-v2')).toBe(false);
    expect(() => store.importContent(old)).toThrow();
    store.create('当前账号');
    expect(memory.get('leyline-account-v2')).toBe(old);
    expect(JSON.parse(memory.get(storageKeyFor('account'))!).kind).toBe('account');
  });
  it('auto-purges unreadable local account cache and corrupt previous backup without blocking edits', () => {
    const accountKey = storageKeyFor('account');
    const previousKey = `${accountKey}-previous`;
    const raw = JSON.stringify({ ...createAccount(), schemaVersion: 1 });
    const memory = new Map([
      [accountKey, raw],
      [previousKey, '{broken'],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    });
    const store = useAccountStore();
    expect(store.error).toBe('');
    expect(store.notice).toContain('已自动清理');
    expect(memory.has(accountKey)).toBe(false);
    expect(memory.has(previousKey)).toBe(false);
    expect(store.account.kind).toBe('account');
    store.account.name = '继续编辑';
    expect(JSON.parse(memory.get(accountKey)!).document.name).toBe('继续编辑');
    store.commitEdit({ ...store.account, name: '提交修改' });
    expect(JSON.parse(memory.get(accountKey)!).document.name).toBe('提交修改');
  });
  it('writes a committed replacement once and still autosaves later edits', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const store = useAccountStore();
    store.commitEdit({ ...store.account, name: '已提交的账号' });
    expect(setItem).toHaveBeenCalledTimes(1);
    store.account.name = '继续编辑';
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(JSON.parse(setItem.mock.lastCall![1]).document.name).toBe('继续编辑');
  });
  it('tracks dirty state by revision without serializing on repeated reads', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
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
  it('keeps mirror write errors visible during account replacement', () => {
    const accountKey = storageKeyFor('account');
    const memory = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === accountKey) throw new Error('storage failure');
        memory.set(key, value);
      },
      removeItem: (key: string) => memory.delete(key),
    });
    const store = useAccountStore();
    store.create('镜像失败账号');
    expect(store.error).toContain('自动保存');

    store.importContent(JSON.stringify(packDocument('account', createAccount('导入失败账号'))));
    expect(store.error).toContain('自动保存');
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
  it('restores local account draft independently across store instances', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) });
    const first = useAccountStore();
    first.account.name = '草稿账号';
    disposePinia(pinia); pinia = createPinia(); setActivePinia(pinia);
    const restored = useAccountStore();
    expect(restored.account.name).toBe('草稿账号');
    expect(restored.dirty).toBe(true);
  });
});
