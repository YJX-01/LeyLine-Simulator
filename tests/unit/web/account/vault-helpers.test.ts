import { describe, expect, it } from 'vitest';
import { createAccount } from '../../../../src/web/src/domain/account/account';
import { emptyAccountExtras, type AccountImportPreview, type FullAccountRecord } from '../../../../src/web/src/domain/account/account-bundle';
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
  upsertProfileIndex,
} from '../../../../src/web/src/domain/account/vault-helpers';

function makeRecord(id: string, name: string, order: number, pinned?: boolean): FullAccountRecord {
  const account = createAccount(name);
  account.id = id;
  const now = `2026-12-0${order + 1}T00:00:00.000Z`;
  return {
    meta: {
      id,
      name,
      ...(pinned ? { pinned: true } : {}),
      order,
      createdAt: now,
      updatedAt: now,
    },
    account,
    extras: emptyAccountExtras(),
  };
}

describe('account vault pure helpers', () => {
  it('matches slash and tuple keys by account ID', () => {
    expect(isSameAccountKey('acc-1/char-a', 'acc-1')).toBe(true);
    expect(isSameAccountKey('acc-2/char-a', 'acc-1')).toBe(false);
    expect(isSameAccountKey(JSON.stringify(['acc-1', 'char-a', '']), 'acc-1')).toBe(true);
    expect(isSameAccountKey(JSON.stringify(['acc-2', 'char-a', '']), 'acc-1')).toBe(false);
    expect(isSameAccountKey('[malformed', 'acc-1')).toBe(false);
  });

  it('deduplicates requested and default new account names', () => {
    expect(uniqueNewAccountName(['主号'])).toBe('新账号');
    expect(uniqueNewAccountName(['新账号', '新账号 2'])).toBe('新账号 3');
    expect(uniqueNewAccountName(['主号', '主号 2'], '  主号  ')).toBe('主号 3');
  });

  it('overlays profile meta onto account and loadout snapshots', () => {
    const record = makeRecord('acc-1', '旧名', 0);
    record.extras.loadouts = [{
      id: 'preset-1',
      name: '备选',
      accountId: 'acc-1',
      characterId: 'char-1',
      snapshot: { ...record.account },
    }];
    const updated = overlayProfileMeta(record, { ...record.meta, name: '新名', uid: '618285856' });
    expect(updated.account.name).toBe('新名');
    expect(updated.account.uid).toBe('618285856');
    expect(updated.extras.loadouts[0].snapshot.name).toBe('新名');
    expect(updated.extras.loadouts[0].snapshot.uid).toBe('618285856');

    const clearedUid = overlayProfileMeta(updated, { ...record.meta, name: '无UID' });
    expect(clearedUid.account.uid).toBeUndefined();
    expect(clearedUid.extras.loadouts[0].snapshot.uid).toBeUndefined();
  });

  it('filters leaf snapshots to the active account when assembling records', () => {
    const account = createAccount('主号');
    account.id = 'acc-1';
    const record = assembleAccountRecord({
      account,
      loadouts: [],
      combinations: [],
      teams: [],
      characterFavorites: {
        'acc-1/char-1': 2,
        'acc-2/char-1': 3,
        [JSON.stringify(['acc-1', 'char-1', 'p1'])]: 1,
      },
      artifactFavorites: { 'acc-1/art-1': 3, 'acc-2/art-2': 1 },
      effectiveStats: { 'acc-1/char-1': ['critRate'], 'acc-2/char-2': ['attackPercent'] },
      fallbackOrder: 2,
      now: '2026-12-05T00:00:00.000Z',
    });
    expect(record.meta.order).toBe(2);
    expect(Object.keys(record.extras.characterFavorites)).toHaveLength(2);
    expect(record.extras.artifactFavorites).toEqual({ 'acc-1/art-1': 3 });
    expect(record.extras.effectiveStats).toEqual({ 'acc-1/char-1': ['critRate'] });
  });

  it('validates creation and metadata patches and supports sorting, reordering, upsert, and export marking', () => {
    const p1 = buildProfileIndex(makeRecord('a1', '一', 0, false));
    const p2 = buildProfileIndex(makeRecord('a2', '二', 1, true));
    const p3 = buildProfileIndex(makeRecord('a3', '三', 2, false));

    expect(sortVaultProfiles([p1, p2, p3]).map(p => p.meta.id)).toEqual(['a2', 'a1', 'a3']);
    const moved = reorderVaultProfiles([p1, p2, p3], 'a3', 'up');
    expect(moved).not.toBeNull();
    expect(sortVaultProfiles(moved!).map(p => p.meta.id)).toEqual(['a2', 'a3', 'a1']);
    expect(reorderVaultProfiles([p1, p2, p3], 'a2', 'up')).toBeNull();

    expect(() => createNewAccountRecord([p1], { uid: '123' })).toThrow('请输入 9 至 10 位数字 UID。');
    const created = createNewAccountRecord([p1, p2, p3], { name: '新号', uid: '618285856', note: '测试' });
    expect(created.meta.order).toBe(3);
    expect(created.account.uid).toBe('618285856');

    expect(() => applyProfileMetaPatch(p1.meta, { name: '   ' })).toThrow('请输入 1 至 160 字的账号名称。');
    expect(() => applyProfileMetaPatch(p1.meta, { uid: 'abc' })).toThrow('请输入 9 至 10 位数字 UID。');
    const patched = applyProfileMetaPatch(p1.meta, { name: '改名', uid: '800000001', note: '备注', pinned: true });
    expect(patched).toMatchObject({ name: '改名', uid: '800000001', note: '备注', pinned: true });

    const upserted = upsertProfileIndex([p1], buildProfileIndex(created));
    expect(upserted).toHaveLength(2);
    const marked = markProfilesExported(upserted, ['a1'], '2026-12-09T00:00:00.000Z');
    expect(marked.find(p => p.meta.id === 'a1')?.meta.lastExportedAt).toBe('2026-12-09T00:00:00.000Z');
  });

  it('plans replace-all and merge imports for overwrite and copy conflict modes', () => {
    const existing = [buildProfileIndex(makeRecord('a1', '主号', 0)), buildProfileIndex(makeRecord('a2', '小号', 1))];
    const incomingA1 = makeRecord('a1', '主号导入', 0);
    const incomingA3 = makeRecord('a3', '三号', 1);
    const preview: AccountImportPreview = {
      sourceKind: 'account-bundle',
      scope: 'all',
      activeAccountId: 'a3',
      entries: [
        { record: incomingA1, summary: buildProfileIndex(incomingA1).summary, conflictWith: { id: 'a1', name: '主号' } },
        { record: incomingA3, summary: buildProfileIndex(incomingA3).summary },
      ],
    };

    const replaced = planImportReplaceAll(preview, existing);
    expect(replaced.targetRecord.meta.id).toBe('a3');
    expect(replaced.deleteIds).toEqual(['a2']);
    expect(replaced.added).toBe(2);

    const overwritten = planImportMerge(preview, existing, 'a1', 'overwrite');
    expect(overwritten.added).toBe(1);
    expect(overwritten.updated).toBe(1);
    expect(overwritten.targetRecordToActivate?.meta.id).toBe('a1');

    const copied = planImportMerge(preview, existing, 'a2', 'copy');
    expect(copied.added).toBe(2);
    expect(copied.updated).toBe(0);
    expect(copied.nextProfiles).toHaveLength(4);
    expect(copied.targetRecordToActivate).toBeUndefined();
  });
});
