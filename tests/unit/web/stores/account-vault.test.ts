import { storageKeyFor } from '@leyline/schema/version';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { DesktopBridge } from '../../../../src/web/src/platform/desktop';
import { resetMemoryVaultForTests } from '../../../../src/web/src/platform/account-vault';
import { createAccount, type AccountArtifact } from '../../../../src/web/src/domain/account/account';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { addActorFromBuild } from '../../../../src/web/src/domain/workbench/real-project';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { useAccountStore } from '../../../../src/web/src/stores/account/account';
import { useSavedTeamsStore } from '../../../../src/web/src/stores/library/saved-teams';

const adapters = vi.hoisted(() => ({
  bridge: undefined as DesktopBridge | undefined,
  download: vi.fn(),
}));

vi.mock('../../../../src/web/src/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../../../src/web/src/domain/shared/download', () => ({ downloadJson: adapters.download }));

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

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  resetMemoryVaultForTests();
  adapters.bridge = undefined;
  adapters.download.mockReset();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('multi-account account store', () => {
  it('migrates localStorage data, assigns legacy team accountIds, and isolates teams per account', async () => {
    const [character, weapon, artifactMain, sources] = await Promise.all([
      getCharacter('amber'),
      getWeapon('skywardharp'),
      getArtifactMain(),
      getBuildSources(),
    ]);
    const initialAccount = createAccount('大号');
    const build = {
      kind: 'calculation-build' as const,
      ...sources,
      dataVersion: '0.6.0',
      character,
      weapon,
      sets: [],
      artifacts: [],
      artifactMain,
      level: 90,
      ascension: 6,
      constellation: 0,
      weaponLevel: 90,
      weaponAscension: 6,
      refinement: 1,
      talents: { normal: 6, skill: 6, burst: 6 },
    };
    const project = createEmptyProject();
    addActorFromBuild(project, build, '安柏');
    const legacyTeams = [{ id: 'legacy-team', name: '旧队伍', project }];
    const storage = createMemoryStorage();
    storage.map.set(storageKeyFor('account'), JSON.stringify(packDocument('account', initialAccount)));
    storage.map.set(storageKeyFor('saved-teams'), JSON.stringify(packDocument('saved-teams', legacyTeams)));
    vi.stubGlobal('localStorage', storage.api);

    const store = useAccountStore();
    const savedTeams = useSavedTeamsStore();

    // Before store hydration assigns legacy ownership, unowned teams remain visible
    // to any account so existing local data is not hidden during migration.
    expect(savedTeams.teamsForAccount(initialAccount.id)).toHaveLength(1);
    expect(savedTeams.teamsForAccount('unmigrated-account')).toHaveLength(1);

    await store.hydrate();
    expect(store.profiles).toHaveLength(1);
    expect(store.currentSummary).toEqual(store.profiles[0].summary);
    expect(savedTeams.teamsForAccount(initialAccount.id)).toHaveLength(1);
    expect(savedTeams.teams[0].accountId).toBe(initialAccount.id);

    const secondId = await store.createProfile({ name: '小号', uid: '800000001' });
    expect(store.account.id).toBe(secondId);
    expect(store.activeAccountId).toBe(store.account.id);
    expect(savedTeams.teamsForAccount(secondId)).toHaveLength(0);

    savedTeams.save('小号队', project);
    expect(savedTeams.teamsForAccount(secondId)).toHaveLength(1);

    await store.switchAccount(initialAccount.id);
    expect(store.account.name).toBe('大号');
    expect(store.activeAccountId).toBe(store.account.id);
    expect(savedTeams.teamsForAccount(initialAccount.id).map(t => t.name)).toEqual(['旧队伍']);

    await store.switchAccount(secondId);
    expect(store.account.name).toBe('小号');
    expect(store.activeAccountId).toBe(store.account.id);
    expect(savedTeams.teamsForAccount(secondId).map(t => t.name)).toEqual(['小号队']);
  });

  it('supports pinning, reordering, cloning, partial clearing, deleting, and full reset without touching unrelated storage', async () => {
    const storage = createMemoryStorage();
    storage.map.set(storageKeyFor('library-page-rows'), JSON.stringify({ characters: 8 }));
    vi.stubGlobal('localStorage', storage.api);

    const store = useAccountStore();
    await store.hydrate();
    const firstId = store.account.id;
    await store.updateProfileMeta(firstId, { name: '账号一', note: '主号', pinned: false });
    expect(store.activeProfile?.meta.name).toBe('账号一');

    const secondId = await store.createProfile({ name: '账号二', uid: '618285856' });
    await store.updateProfileMeta(secondId, { name: '账号二改', note: '新备注', pinned: true });
    expect(store.account.name).toBe('账号二改');
    expect(JSON.parse(storage.map.get(storageKeyFor('account'))!).document.name).toBe('账号二改');

    const artifact: AccountArtifact = {
      id: 'item-1',
      name: '绝缘之花',
      slot: 'flower',
      attack: 0,
      real: {
        id: 'item-1',
        setId: 'emblemofseveredfate',
        slot: 'flower',
        rarity: 5,
        level: 20,
        mainStat: 'hp',
        substats: [{ stat: 'critRate', value: 0.07 }],
      },
    };
    store.commitEdit({ ...store.account, artifacts: [artifact] });
    await store.flushActive();

    await store.updateProfileMeta(secondId, { pinned: true });
    expect(store.sortedProfiles.map(p => p.meta.id)).toEqual([secondId, firstId]);

    const clonedId = await store.cloneProfile(secondId);
    expect(store.account.id).toBe(clonedId);
    expect(store.activeAccountId).toBe(store.account.id);
    expect(store.account.uid).toBeUndefined();
    expect(store.account.artifacts).toHaveLength(1);

    await store.clearCurrentAccount({ artifacts: true, characters: false, showcase: false, combinations: false, teams: false });
    expect(store.account.artifacts).toEqual([]);

    await store.deleteProfile(clonedId);
    expect(store.profiles.some(p => p.meta.id === clonedId)).toBe(false);
    expect(store.activeAccountId).toBe(store.account.id);

    await expect(store.deleteProfile(secondId)).resolves.toBeUndefined();
    expect(store.activeAccountId).toBe(store.account.id);
    await expect(store.deleteProfile(firstId)).rejects.toThrow('至少保留一个账号');

    await store.clearAllAccounts();
    expect(store.profiles).toHaveLength(1);
    expect(storage.map.get(storageKeyFor('library-page-rows'))).toBe(JSON.stringify({ characters: 8 }));
  });

  it('exports and imports single and full-store bundles, exports Mona JSON, and reconciles external localStorage edits', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const store = useAccountStore();
    await store.hydrate();
    const firstId = store.account.id;
    store.commitEdit({
      ...store.account,
      name: '导出号',
      artifacts: [
        {
          id: 'item-mona',
          name: '绝缘之花',
          slot: 'flower',
          attack: 0,
          real: {
            id: 'item-mona',
            setId: 'emblemofseveredfate',
            slot: 'flower',
            rarity: 5,
            level: 20,
            mainStat: 'hp',
            substats: [{ stat: 'critRate', value: 0.105 }],
          },
        },
      ],
    });
    await store.flushActive();

    const copyResult = await store.exportCurrentMona('copy');
    expect(copyResult.exportedCount).toBe(1);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeText.mock.calls[0][0]).flower).toHaveLength(1);

    const downloadResult = await store.exportCurrentMona('download');
    expect(downloadResult.canceled).toBe(false);
    expect(adapters.download).toHaveBeenCalledTimes(1);

    await store.createProfile({ name: '第二号' });
    expect(await store.exportAllAccounts()).toBe(true);
    const fullBundleText = JSON.stringify(adapters.download.mock.calls[1][0]);

    await store.clearAllAccounts();
    expect(store.profiles).toHaveLength(1);

    const preview = await store.previewImport(fullBundleText);
    expect(preview.entries).toHaveLength(2);
    await store.applyImport(preview, { conflictMode: 'overwrite', replaceAll: true });
    expect(store.profiles).toHaveLength(2);
    expect(store.profiles.some(p => p.meta.id === firstId)).toBe(true);

    // Simulate an external localStorage mutation before reload.
    const rawMirror = JSON.parse(storage.map.get(storageKeyFor('account'))!);
    rawMirror.document.name = '外部修改名';
    storage.map.set(storageKeyFor('account'), JSON.stringify(rawMirror));

    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);

    const reloadedVault = useAccountStore();
    const reloadedAccount = useAccountStore();
    await reloadedVault.hydrate();
    expect(reloadedAccount.account.name).toBe('外部修改名');
    expect(reloadedVault.activeProfile?.meta.name).toBe('外部修改名');
  });

  it('uses synchronous user activation, desktop clipboard IPC, and execCommand fallback when Clipboard API denies permission', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    const store = useAccountStore();
    await Promise.all([store.hydrate(), store.preloadMonaExportData()]);
    store.commitEdit({
      ...store.account,
      artifacts: [
        {
          id: 'item-mona-fallback',
          name: '绝缘之花',
          slot: 'flower',
          attack: 0,
          real: {
            id: 'item-mona-fallback',
            setId: 'emblemofseveredfate',
            slot: 'flower',
            rarity: 5,
            level: 20,
            mainStat: 'hp',
            substats: [{ stat: 'critRate', value: 0.105 }],
          },
        },
      ],
    });

    const writeText = vi.fn().mockRejectedValue(new Error("Failed to execute 'writeText' on 'Clipboard': Write permission denied."));
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const appended: unknown[] = [];
    let removed = false;
    let execResult = true;
    const focus = vi.fn();
    const select = vi.fn();
    const setSelectionRange = vi.fn();
    const textarea = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus,
      select,
      setSelectionRange,
      remove: () => { removed = true; },
    };
    const body = {
      appendChild: (node: unknown) => { appended.push(node); return node; },
    };
    const execCommand = vi.fn(() => execResult);
    vi.stubGlobal('document', {
      activeElement: null,
      body,
      createElement: () => textarea,
      execCommand,
    });

    const syncCopyPromise = store.exportCurrentMona('copy');
    // Cached catalog/main-table ensures Clipboard API is invoked synchronously within the click tick.
    expect(writeText).toHaveBeenCalledTimes(1);
    const result = await syncCopyPromise;
    expect(result.exportedCount).toBe(1);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(appended).toHaveLength(1);
    expect(select).toHaveBeenCalledTimes(1);
    expect(removed).toBe(true);
    expect(JSON.parse(textarea.value).flower).toHaveLength(1);

    execResult = false;
    await expect(store.exportCurrentMona('copy')).rejects.toThrow('导出圣遗物');

    const writeClipboard = vi.fn().mockResolvedValue(undefined);
    adapters.bridge = {
      openProject: vi.fn(),
      saveProject: vi.fn(),
      writeClipboard,
    };
    await store.exportCurrentMona('copy');
    expect(writeClipboard).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeClipboard.mock.calls[0][0]).flower).toHaveLength(1);
  });

  it('keeps account state isolated between independent Pinia instances', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage.api);

    const first = useAccountStore();
    const firstId = first.account.id;
    const otherPinia = createPinia();
    setActivePinia(otherPinia);
    const second = useAccountStore();
    try {
      expect(second).not.toBe(first);
      expect(second.account.id).not.toBe(firstId);
      second.commitEdit({ ...second.account, name: '第二实例' });
      expect(first.account.name).not.toBe('第二实例');
    } finally {
      disposePinia(otherPinia);
      setActivePinia(pinia);
    }
  });
});
