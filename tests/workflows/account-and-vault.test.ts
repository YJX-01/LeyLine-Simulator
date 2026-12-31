import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { storageKeyFor, APP_VERSION } from '@leyline/schema/version';
import type { Build, TimelineSnippet } from '@leyline/schema';
import type { DesktopBridge } from '../../src/web/src/shared/platform/desktop';
import { resetMemoryVaultForTests } from '../../src/web/src/entities/account/storage/account-vault';
import {
  deleteTimelineSnippet,
  listTimelineSnippets,
  loadTimelineSnippet,
  renameTimelineSnippet,
  resetMemoryTimelineSnippetsForTests,
  saveTimelineSnippet,
} from '../../src/web/src/entities/account/storage/saved-timeline-snippets';
import {
  isCurrentVersionStorageKey,
  purgeStaleIndexedDatabases,
  purgeStaleLocalStorage,
} from '../../src/web/src/shared/platform/local-cache-cleanup';
import { createAccount, equipArtifact } from '../../src/web/src/entities/account/model/account';
import {
  clearAccountRecord,
  cloneAccountRecord,
  packAccountBundle,
  previewAccountBundleImport,
  summarizeAccountRecord,
  type FullAccountRecord,
} from '../../src/web/src/entities/account/model/account-bundle';
import {
  applyProfileMetaPatch,
  assembleAccountRecord,
  buildProfileIndex,
  createNewAccountRecord,
  isSameAccountKey,
  markProfilesExported,
  overlayProfileMeta,
  planImportMerge,
  planImportReplaceAll,
  reorderVaultProfiles,
  sortVaultProfiles,
  uniqueNewAccountName,
} from '../../src/web/src/entities/account/model/vault-records';
import { packDocument } from '../../src/web/src/shared/lib/content-document';
import { compareReleaseWithFavorite } from '../../src/web/src/shared/lib/catalog-release';
import { addActorFromBuild, createEmptyProject } from '../../src/web/src/entities/combat/project/mutations';
import { useAccountStore } from '../../src/web/src/entities/account/stores/account';
import { useAccountLifecycleStore, useAccountSessionGuard } from '../../src/web/src/entities/account/stores/account-lifecycle';
import { useSavedTeamsStore } from '../../src/web/src/entities/account/stores/saved-teams';
import { useLibraryPreferencesStore } from '../../src/web/src/entities/account/stores/library-preferences';
import { useTimelineProjectStore } from '../../src/web/src/entities/project/stores/timeline-project';
import { useTimelineEditorStore } from '../../src/web/src/entities/project/stores/timeline-editor';
import { useCalculatorSessionStore } from '../../src/web/src/entities/project/stores/calculator-session';
import { createLegalArtifact, createMemoryStorage, createSampleAccount, loadTestBuild } from '../helpers/test-fixtures';

const adapters = vi.hoisted(() => ({
  bridge: undefined as DesktopBridge | undefined,
  download: vi.fn(),
}));

vi.mock('../../src/web/src/shared/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../src/web/src/shared/lib/download', () => ({ downloadJson: adapters.download }));

let baseSample: FullAccountRecord;
let amberBuild: Build;
let pinia: ReturnType<typeof createPinia>;

beforeAll(async () => {
  [baseSample, amberBuild] = await Promise.all([
    createSampleAccount({ id: 'acc-sample', name: '主号', uid: '618285856', artifactCount: 15 }),
    loadTestBuild('amber', 'favoniuswarbow', { constellation: 2 }),
  ]);
});

beforeEach(() => {
  resetMemoryVaultForTests();
  resetMemoryTimelineSnippetsForTests();
  adapters.bridge = undefined;
  adapters.download.mockReset();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

function makePopulatedRecord(): FullAccountRecord {
  const record = structuredClone(baseSample);
  const firstChar = record.account.characters[0];
  const flowerId = firstChar.equipment.flower!;
  const flower = record.account.artifacts.find(item => item.id === flowerId)!;
  firstChar.showcase = {
    uid: '618285856',
    avatarId: 10000021,
    fetchedAt: '2026-12-01T10:00:00.000Z',
    rawHash: 'a'.repeat(64),
    build: structuredClone(amberBuild) as Build & { weapon: NonNullable<Build['weapon']> },
  };
  record.account.characters.push({
    id: 'char-showcase-only',
    name: '仅展柜角色',
    attack: 0,
    weapon: '',
    equipment: {},
    showcase: {
      uid: '618285856',
      avatarId: 10000022,
      fetchedAt: '2026-12-02T12:00:00.000Z',
      rawHash: 'b'.repeat(64),
      build: structuredClone(amberBuild) as Build & { weapon: NonNullable<Build['weapon']> },
    },
  });
  equipArtifact(record.account, firstChar.id, flowerId);
  const presetSnapshot = {
    ...record.account,
    characters: [{ ...firstChar, showcase: undefined }],
    artifacts: record.account.artifacts.filter(item => Object.values(firstChar.equipment).includes(item.id)).map(item => structuredClone(item)),
  };
  record.extras.loadouts = [
    {
      id: 'preset-1',
      name: '备选方案',
      accountId: record.meta.id,
      characterId: firstChar.id,
      snapshot: presetSnapshot,
    },
  ];
  record.extras.teams = record.extras.teams.slice(0, 1);
  if (record.extras.teams[0]?.slots?.[0]?.configuration) {
    record.extras.teams[0].slots[0].configuration = {
      accountId: record.meta.id,
      characterId: firstChar.id,
      presetId: 'preset-1',
    };
  }
  record.extras.artifactFavorites = { [`${record.meta.id}/${flowerId}`]: 3 };
  record.extras.characterFavorites = {
    [JSON.stringify([record.meta.id, firstChar.id, ''])]: 3,
    [JSON.stringify([record.meta.id, firstChar.id, 'preset-1'])]: 2,
    [JSON.stringify([record.meta.id, 'char-showcase-only', ''])]: 1,
  };
  record.extras.effectiveStats = {
    [`${record.meta.id}/${firstChar.id}`]: ['critRate', 'critDamage'],
    [`${record.meta.id}/char-showcase-only`]: ['energyRecharge'],
  };
  record.meta.note = '官服大号';
  record.meta.pinned = true;
  return record;
}

describe('multi-account vault lifecycle', () => {
  it('never writes domain account state to localStorage and tracks dirty state across saves and failures', async () => {
    const legacyBytes = JSON.stringify({ ...createAccount(), schemaVersion: 2 });
    const storage = createMemoryStorage();
    storage.setItem('leyline-account-v2', legacyBytes);
    const setSpy = vi.spyOn(storage, 'setItem');
    const getSpy = vi.spyOn(storage, 'getItem');
    vi.stubGlobal('localStorage', storage);

    const store = useAccountStore();
    expect(store.account.kind).toBe('account');
    expect(getSpy).not.toHaveBeenCalled();
    expect(() => store.importContent(legacyBytes)).toThrow();
    store.createAccountDraft('当前账号');
    expect(setSpy).not.toHaveBeenCalled();
    expect(storage.getItem('leyline-account-v2')).toBe(legacyBytes);

    const rev0 = store.revision;
    store.commitEdit({ ...store.account, name: '已保存号' });
    expect(store.revision).toBe(rev0 + 1);
    expect(await store.saveAccountFile()).toBe(true);
    expect(store.dirty).toBe(false);

    const exported = JSON.stringify(adapters.download.mock.calls[0][0]);
    store.createAccountDraft('临时号');
    store.importContent(exported);
    expect(store.account.name).toBe('已保存号');
    expect(store.dirty).toBe(false);
    expect(() => store.importContent('{')).toThrow();
    expect(store.account.name).toBe('已保存号');

    store.account.name = '待保存修改';
    adapters.bridge = { openProject: async () => null, saveProject: async () => false };
    expect(await store.saveAccountFile()).toBe(false);
    expect(store.dirty).toBe(true);
    adapters.bridge.saveProject = async () => {
      throw new Error('disk');
    };
    expect(await store.saveAccountFile()).toBe(false);
    expect(store.error).toContain('保存失败');

    let finishSave!: (value: boolean) => void;
    adapters.bridge.saveProject = () => new Promise(resolve => {
      finishSave = resolve;
    });
    const pending = store.saveAccountFile();
    store.account.name = '保存期间编辑';
    finishSave(true);
    expect(await pending).toBe(true);
    expect(store.dirty).toBe(true);
    expect(store.account.name).toBe('保存期间编辑');
  });

  it('hydrates accounts, assigns unowned teams, supports metadata/clone/clear/delete, and persists reloads', async () => {
    const storage = createMemoryStorage();
    const rowsKey = storageKeyFor('library-page-rows');
    storage.setItem(rowsKey, JSON.stringify({ characters: 8 }));
    vi.stubGlobal('localStorage', storage);

    const project = createEmptyProject('team-proj');
    addActorFromBuild(project, structuredClone(amberBuild), '安柏');

    const store = useAccountStore();
    const savedTeams = useSavedTeamsStore();
    const firstId = store.account.id;
    store.updateMetadata({ name: '大号' });
    savedTeams.loadSnapshot([{ id: 'legacy-team', name: '旧队伍', project }]);

    await store.hydrate();
    expect(store.profiles).toHaveLength(1);
    expect(savedTeams.teams[0].accountId).toBe(firstId);

    const secondId = await store.createProfile({ name: '小号', uid: '800000001' });
    expect(store.activeAccountId).toBe(secondId);
    expect(savedTeams.teamsForAccount(secondId)).toHaveLength(0);
    savedTeams.saveTeam('小号队', project);
    await store.updateProfileMeta(secondId, { name: '小号改', note: '新备注', pinned: true });
    expect(store.sortedProfiles.map(p => p.meta.id)).toEqual([secondId, firstId]);

    const piece = createLegalArtifact({ id: 'vault-art-1', setId: 'emblemofseveredfate', slot: 'flower', seed: 101 });
    store.commitEdit({
      ...store.account,
      artifacts: [{ id: piece.id, name: '绝缘之花', slot: 'flower', attack: 0, real: piece }],
    });
    await store.flushActive();

    const clonedId = await store.cloneProfile(secondId);
    expect(store.activeAccountId).toBe(clonedId);
    expect(store.account.uid).toBeUndefined();
    expect(store.account.artifacts).toHaveLength(1);

    await store.clearCurrentAccount({
      artifacts: true,
      characters: false,
      showcase: false,
      combinations: false,
      teams: false,
    });
    expect(store.account.artifacts).toEqual([]);

    await store.deleteProfile(clonedId);
    await store.switchAccount(firstId);
    expect(savedTeams.teamsForAccount(firstId).map(t => t.name)).toEqual(['旧队伍']);

    await store.deleteProfile(secondId);
    await expect(store.deleteProfile(firstId)).rejects.toThrow('至少保留一个账号');

    store.account.name = '草稿保留号';
    await store.flushActive();
    disposePinia(pinia);
    pinia = createPinia();
    setActivePinia(pinia);

    const reloaded = useAccountStore();
    await reloaded.hydrate();
    expect(reloaded.account.name).toBe('草稿保留号');

    await reloaded.clearAllAccounts();
    expect(reloaded.profiles).toHaveLength(1);
    expect(storage.getItem(rowsKey)).toBe(JSON.stringify({ characters: 8 }));
  });

  it('packs, clones, clears, exports, and merges account bundles across conflict modes', async () => {
    const source = makePopulatedRecord();
    const bundle = packAccountBundle([source], 'all', source.meta.id);
    const preview = previewAccountBundleImport(JSON.stringify(bundle), [{ id: source.meta.id, name: source.meta.name }]);
    expect(preview.sourceKind).toBe('account-bundle');
    expect(preview.entries[0].conflictWith).toEqual({ id: source.meta.id, name: source.meta.name });
    expect(preview.entries[0].summary.artifacts).toBe(source.account.artifacts.length);

    const legacyPreview = previewAccountBundleImport(JSON.stringify(packDocument('account', source.account)), []);
    expect(legacyPreview.sourceKind).toBe('account');
    expect(legacyPreview.entries[0].record.extras.teams).toEqual([]);

    const cloned = cloneAccountRecord(source, [source.meta.name], 1);
    expect(cloned.meta.id).not.toBe(source.meta.id);
    expect(cloned.meta.name).toBe('主号 副本');
    expect(cloned.meta.uid).toBeUndefined();
    expect(cloned.meta.pinned).toBeUndefined();
    expect(cloned.extras.loadouts[0].accountId).toBe(cloned.meta.id);
    expect(cloned.extras.loadouts[0].id).not.toBe('preset-1');
    expect(cloned.extras.teams[0].accountId).toBe(cloned.meta.id);

    const artifactsCleared = clearAccountRecord(source, {
      artifacts: true,
      characters: false,
      showcase: false,
      combinations: false,
      teams: false,
    });
    expect(summarizeAccountRecord(artifactsCleared).artifacts).toBe(0);
    expect(summarizeAccountRecord(artifactsCleared).detachedReferences).toBeGreaterThan(0);

    const showcaseCleared = clearAccountRecord(source, {
      artifacts: false,
      characters: false,
      showcase: true,
      combinations: false,
      teams: false,
    });
    expect(showcaseCleared.account.characters.some(c => c.id === 'char-showcase-only')).toBe(false);
    expect(showcaseCleared.extras.effectiveStats[`${source.meta.id}/char-showcase-only`]).toBeUndefined();

    // Vault roundtrip for full bundle export -> clearAll -> import replace-all.
    const store = useAccountStore();
    await store.hydrate();
    const accA = buildProfileIndex(source);
    const accB = buildProfileIndex({ ...structuredClone(source), meta: { ...source.meta, id: 'acc-b', name: '二号', order: 1 } });
    const replaced = planImportReplaceAll(preview, [accA, accB]);
    expect(replaced.deleteIds).toEqual(['acc-b']);
    const overwritten = planImportMerge(preview, [accA, accB], 'acc-sample', 'overwrite');
    expect(overwritten.updated).toBe(1);
    const copied = planImportMerge(preview, [accA, accB], 'acc-b', 'copy');
    expect(copied.added).toBe(1);
    expect(copied.nextProfiles).toHaveLength(3);

    const piece = createLegalArtifact({ id: 'exp-1', setId: 'emblemofseveredfate', slot: 'flower', seed: 202 });
    store.commitEdit({
      ...store.account,
      name: '导出号',
      artifacts: [{ id: piece.id, name: '绝缘之花', slot: 'flower', attack: 0, real: piece }],
    });
    await store.createProfile({ name: '第二号' });
    expect(await store.exportAllAccounts()).toBe(true);
    const fullBundleText = JSON.stringify(adapters.download.mock.calls[0][0]);
    await store.clearAllAccounts();
    const rePreview = await store.previewImport(fullBundleText);
    expect(rePreview.entries).toHaveLength(2);
    await store.applyImport(rePreview, { conflictMode: 'overwrite', replaceAll: true });
    expect(store.profiles).toHaveLength(2);
  });

  it('exports Mona JSON through clipboard API, execCommand fallback, and desktop IPC', async () => {
    const store = useAccountStore();
    await Promise.all([store.hydrate(), store.preloadMonaExportData()]);
    const piece = createLegalArtifact({ id: 'mona-exp', setId: 'emblemofseveredfate', slot: 'flower', seed: 303 });
    store.commitEdit({
      ...store.account,
      artifacts: [{ id: piece.id, name: '绝缘之花', slot: 'flower', attack: 0, real: piece }],
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const okCopy = await store.exportCurrentMona('copy');
    expect(okCopy.exportedCount).toBe(1);
    expect(JSON.parse(writeText.mock.calls[0][0]).flower).toHaveLength(1);

    writeText.mockRejectedValueOnce(new Error('permission denied'));
    const execCommand = vi.fn(() => true);
    const textarea = {
      value: '',
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      remove: vi.fn(),
    };
    vi.stubGlobal('document', {
      activeElement: null,
      body: { appendChild: (node: unknown) => node },
      createElement: () => textarea,
      execCommand,
    });
    const fallback = await store.exportCurrentMona('copy');
    expect(fallback.exportedCount).toBe(1);
    expect(execCommand).toHaveBeenCalledWith('copy');

    const writeClipboard = vi.fn().mockResolvedValue(undefined);
    adapters.bridge = { openProject: vi.fn(), saveProject: vi.fn(), writeClipboard };
    await store.exportCurrentMona('copy');
    expect(writeClipboard).toHaveBeenCalledTimes(1);
  });
});

describe('vault helpers, project isolation, and stale cache cleanup', () => {
  it('validates account metadata patches, sorting, reordering, and key matching', () => {
    expect(isSameAccountKey('acc-1/char-a', 'acc-1')).toBe(true);
    expect(isSameAccountKey(JSON.stringify(['acc-2', 'char-a', '']), 'acc-1')).toBe(false);
    expect(uniqueNewAccountName(['主号', '主号 2'], ' 主号 ')).toBe('主号 3');

    const p1 = buildProfileIndex({ ...structuredClone(baseSample), meta: { ...baseSample.meta, id: 'a1', name: '一', order: 0 } });
    const p2 = buildProfileIndex({ ...structuredClone(baseSample), meta: { ...baseSample.meta, id: 'a2', name: '二', order: 1, pinned: true } });
    const p3 = buildProfileIndex({ ...structuredClone(baseSample), meta: { ...baseSample.meta, id: 'a3', name: '三', order: 2 } });
    expect(sortVaultProfiles([p1, p2, p3]).map(p => p.meta.id)).toEqual(['a2', 'a1', 'a3']);
    const moved = reorderVaultProfiles([p1, p2, p3], 'a3', 'up');
    expect(sortVaultProfiles(moved!).map(p => p.meta.id)).toEqual(['a2', 'a3', 'a1']);

    expect(() => createNewAccountRecord([p1], { uid: '123' })).toThrow('9 至 10 位');
    expect(() => applyProfileMetaPatch(p1.meta, { name: '  ' })).toThrow('1 至 160');
    const marked = markProfilesExported([p1], ['a1'], '2026-12-09T00:00:00.000Z');
    expect(marked[0].meta.lastExportedAt).toBe('2026-12-09T00:00:00.000Z');

    const overlaid = overlayProfileMeta(baseSample, { ...baseSample.meta, name: '改名', uid: undefined });
    expect(overlaid.account.uid).toBeUndefined();
    const assembled = assembleAccountRecord({
      account: baseSample.account,
      loadouts: [],
      combinations: [],
      teams: [],
      characterFavorites: { [`${baseSample.meta.id}/c1`]: 2, 'other/c1': 3 },
      artifactFavorites: { [`${baseSample.meta.id}/a1`]: 1, 'other/a2': 2 },
      effectiveStats: { [`${baseSample.meta.id}/c1`]: ['critRate'], 'other/c2': ['hpPercent'] },
      fallbackOrder: 0,
    });
    expect(Object.keys(assembled.extras.characterFavorites)).toEqual([`${baseSample.meta.id}/c1`]);
  });

  it('isolates timeline drafts, undo stacks, cursors, and calculator sessions per account', () => {
    const accountStore = useAccountStore();
    const accountA = createAccount('账号甲');
    const accountB = createAccount('账号乙');
    accountStore.loadAccountSnapshot(accountA);

    const axis = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const session = useCalculatorSessionStore();

    axis.command(draft => {
      draft.name = '账号甲专属轴';
    });
    editor.setCursor(3500);
    expect(axis.runAutosave()).toBe(true);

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

    accountStore.loadAccountSnapshot(accountA);
    expect(axis.project.name).toBe('账号甲专属轴');
    expect(editor.cursorMs).toBe(3500);

    session.publish({
      accountId: 'acc-a',
      document: { kind: 'damage-calculator', actorId: 'actor-a', project: createEmptyProject('calc-a') },
      selectedLabel: '命中 A',
      buffs: [],
      working: false,
      effectiveStats: [],
    });
    const lifecycle = useAccountLifecycleStore();
    lifecycle.notifyAccountEvicted('acc-a');
    expect(session.snapshotFor('acc-a')).toBeUndefined();
    expect(session.epochFor('acc-a')).toBe(1);
  });

  it('preserves cached sessions across account switches and invalidates them on removal and restore', () => {
    const lifecycle = useAccountLifecycleStore();
    const session = useCalculatorSessionStore();
    lifecycle.setActiveAccountId('a');
    const firstA = useAccountSessionGuard('a');
    lifecycle.setActiveAccountId('b');
    const firstB = useAccountSessionGuard('b');
    lifecycle.setActiveAccountId('a');
    expect(firstA()).toBe(true);

    session.requestApplyBuild('a', amberBuild);
    lifecycle.notifyAccountEvicted('a');
    expect(session.pendingBuild).toBeUndefined();
    expect(firstA()).toBe(false);
    expect(firstB()).toBe(true);

    const secondA = useAccountSessionGuard('a');
    session.requestApplyBuild('a', amberBuild);
    lifecycle.notifyAllEvicted();
    expect(session.pendingBuild).toBeUndefined();
    expect(firstA()).toBe(false);
    expect(secondA()).toBe(false);
    expect(firstB()).toBe(false);
    expect(useAccountSessionGuard('a')()).toBe(true);
  });

  it('purges stale storage keys, old IndexedDB databases, and corrupt preference entries', async () => {
    expect(isCurrentVersionStorageKey(`leyline-library-page-rows-${APP_VERSION}`)).toBe(true);
    expect(isCurrentVersionStorageKey('leyline-account-0.5.0')).toBe(false);
    expect(isCurrentVersionStorageKey(`leyline-axis-recovery-${APP_VERSION}:acc-1`)).toBe(false);
    expect(isCurrentVersionStorageKey('external-key')).toBe(true);

    const currentRowsKey = storageKeyFor('library-page-rows');
    const storage = createMemoryStorage();
    storage.setItem('leyline-account-0.5.0', '{}');
    storage.setItem('leyline-saved-teams-0.5.0', '[]');
    storage.setItem(currentRowsKey, '{corrupt');
    storage.setItem('external-key', 'keep');
    const removed = purgeStaleLocalStorage(storage);
    expect(removed.sort()).toEqual(['leyline-account-0.5.0', 'leyline-saved-teams-0.5.0']);
    expect(storage.getItem('external-key')).toBe('keep');

    const deletedDbs: string[] = [];
    vi.stubGlobal('indexedDB', {
      databases: vi.fn(async () => [
        { name: 'leyline-account-vault-0.5.0', version: 1 },
        { name: storageKeyFor('account-vault'), version: 2 },
        { name: 'other-db', version: 1 },
      ]),
      deleteDatabase: vi.fn((name: string) => {
        deletedDbs.push(name);
        const req: { onsuccess?: () => void } = {};
        queueMicrotask(() => req.onsuccess?.());
        return req;
      }),
    });
    expect(await purgeStaleIndexedDatabases()).toEqual(['leyline-account-vault-0.5.0']);
    expect(deletedDbs).toEqual(['leyline-account-vault-0.5.0']);

    vi.stubGlobal('localStorage', storage);
    const prefs = useLibraryPreferencesStore();
    expect(prefs.rows.characters).toBe(5);
    expect(storage.getItem(currentRowsKey)).toBeNull();
  });
});

describe('timeline snippet storage and account backup round-trip', () => {
  it('persists snippets through CRUD, backup round-trip, clear scope, profile delete, and legacy imports', async () => {
    const makeSnippet = (id: string, accountId: string, name: string, createdAt: number): TimelineSnippet => ({
      id, accountId, name, createdAt, durationMs: 2000,
      actors: [{ actorId: 'kaeya', characterId: 'kaeya', name: '凯亚' }],
      records: [{ id: 'rec-1', actor: 'kaeya', kind: 'action', skillId: 'kaeya.skill', timeMs: 0, order: 0 }],
      objectiveSelectedIds: [],
    });
    const store = useAccountStore();
    await store.hydrate();
    const firstId = store.activeAccountId;
    const secondId = await store.createProfile({ name: '二号' });
    const oldFirst = makeSnippet('snip-old', firstId, '旧片段', 1000);
    const newFirst = makeSnippet('snip-new', firstId, '新片段', 2000);
    const second = makeSnippet('snip-second', secondId, '二号片段', 3000);
    await Promise.all([saveTimelineSnippet(oldFirst), saveTimelineSnippet(newFirst), saveTimelineSnippet(second)]);

    const listed = await listTimelineSnippets(firstId);
    expect(listed.map(entry => entry.id)).toEqual(['snip-new', 'snip-old']);
    expect(listed[0]).toMatchObject({ name: '新片段', actorCount: 1, characterIds: ['kaeya'], recordCount: 1 });
    expect(await loadTimelineSnippet('snip-new')).toEqual(newFirst);
    await renameTimelineSnippet('snip-new', '重命名片段');
    expect((await loadTimelineSnippet('snip-new')).name).toBe('重命名片段');
    await deleteTimelineSnippet('snip-old');
    await expect(loadTimelineSnippet('snip-old')).rejects.toThrow('已');

    expect(await store.exportAllAccounts()).toBe(true);
    const exportedJson = JSON.stringify(adapters.download.mock.calls[0][0]);
    const bundle = JSON.parse(exportedJson) as {
      document: { accounts: { meta: { id: string }; extras: Record<string, unknown> }[] };
    };
    expect((bundle.document.accounts.find(a => a.meta.id === firstId)!.extras.savedTimelineSnippets as TimelineSnippet[]).map(s => s.id)).toEqual(['snip-new']);

    await store.clearCurrentAccount({ artifacts: false, characters: false, showcase: false, combinations: false, teams: false, timelines: false });
    expect((await listTimelineSnippets(secondId)).map(entry => entry.id)).toEqual(['snip-second']);
    await store.clearCurrentAccount({ artifacts: false, characters: false, showcase: false, combinations: false, teams: false, timelines: true });
    expect(await listTimelineSnippets(secondId)).toEqual([]);
    await saveTimelineSnippet(second);
    await store.deleteProfile(secondId);
    expect(await listTimelineSnippets(secondId)).toEqual([]);
    expect((await listTimelineSnippets(firstId)).map(entry => entry.id)).toEqual(['snip-new']);

    await store.clearAllAccounts();
    await store.applyImport(await store.previewImport(exportedJson), { conflictMode: 'overwrite', replaceAll: true });
    expect((await listTimelineSnippets(firstId)).map(entry => entry.id)).toEqual(['snip-new']);
    expect((await listTimelineSnippets(secondId)).map(entry => entry.id)).toEqual(['snip-second']);
    for (const acc of bundle.document.accounts) delete acc.extras.savedTimelineSnippets;
    const legacyPreview = await store.previewImport(JSON.stringify(bundle));
    expect(legacyPreview.entries).toHaveLength(2);
    await store.applyImport(legacyPreview, { conflictMode: 'overwrite', replaceAll: true });
    expect(await listTimelineSnippets(firstId)).toEqual([]);
    expect(await listTimelineSnippets(secondId)).toEqual([]);
  });

  it('orders same-version release entries by higher favorite level before gameId in both directions', () => {
    const rows = [
      { id: 'v73-low', release: { version: '7.3', gameId: 10000130 }, favorite: 0 },
      { id: 'v73-fav', release: { version: '7.3', gameId: 10000129 }, favorite: 2 },
      { id: 'v72-fav3', release: { version: '7.2', gameId: 10000128 }, favorite: 3 },
      { id: 'v73-mid', release: { version: '7.3', gameId: 10000131 }, favorite: 0 },
      { id: 'unknown-fav', release: undefined, favorite: 1 },
      { id: 'unknown-none', release: undefined, favorite: 0 },
    ];
    const desc = [...rows].sort((a, b) => compareReleaseWithFavorite(a.release, b.release, 'desc', a.favorite, b.favorite));
    expect(desc.map(row => row.id)).toEqual(['v73-fav', 'v73-mid', 'v73-low', 'v72-fav3', 'unknown-fav', 'unknown-none']);

    const asc = [...rows].sort((a, b) => compareReleaseWithFavorite(a.release, b.release, 'asc', a.favorite, b.favorite));
    expect(asc.map(row => row.id)).toEqual(['unknown-fav', 'unknown-none', 'v72-fav3', 'v73-fav', 'v73-low', 'v73-mid']);
  });
});
