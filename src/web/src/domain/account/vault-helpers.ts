import type { StatKey } from '@leyline/schema';
import { createAccount, parseAccount, type LocalAccount } from './account';
import {
  accountNoteLimit,
  cloneAccountRecord,
  emptyAccountExtras,
  summarizeAccountRecord,
  type AccountImportConflictMode,
  type AccountImportPreview,
  type AccountProfileMeta,
  type AccountSummaryCounts,
  type FullAccountRecord,
  type StoredCharacterLoadout,
} from './account-record';
import type { ArtifactCombination } from './artifact-combinations';
import type { SavedTeam } from './team-members';

export interface AccountVaultProfileIndex {
  meta: AccountProfileMeta;
  byteSize: number;
  summary: AccountSummaryCounts;
}

export interface ProfileMetaPatch {
  name?: string;
  uid?: string;
  note?: string;
  pinned?: boolean;
}

export interface SnapshotCaptureInput {
  account: LocalAccount;
  loadouts: readonly StoredCharacterLoadout[];
  combinations: readonly ArtifactCombination[];
  teams: readonly SavedTeam[];
  characterFavorites: Readonly<Record<string, number>>;
  artifactFavorites: Readonly<Record<string, number>>;
  effectiveStats: Readonly<Record<string, readonly StatKey[]>>;
  baseMeta?: AccountProfileMeta;
  fallbackOrder: number;
  now?: string;
}

export interface PlannedReplaceAllImport {
  records: FullAccountRecord[];
  targetRecord: FullAccountRecord;
  deleteIds: string[];
  nextProfiles: AccountVaultProfileIndex[];
  added: number;
  updated: number;
}

export interface PlannedMergeImport {
  nextProfiles: AccountVaultProfileIndex[];
  upserts: FullAccountRecord[];
  targetRecordToActivate?: FullAccountRecord;
  added: number;
  updated: number;
}

export function isSameAccountKey(key: string, accountId: string): boolean {
  if (key.startsWith(`${accountId}/`)) return true;
  if (!key.startsWith('[')) return false;
  try {
    const parsed = JSON.parse(key) as unknown;
    return Array.isArray(parsed) && parsed[0] === accountId;
  } catch {
    return false;
  }
}

export function uniqueNewAccountName(existingNames: readonly string[], requested?: string): string {
  const names = new Set(existingNames);
  const trimmed = requested?.trim().slice(0, 160);
  if (trimmed) {
    if (!names.has(trimmed)) return trimmed;
    let index = 2;
    while (names.has(`${trimmed.slice(0, 150)} ${index}`)) index++;
    return `${trimmed.slice(0, 150)} ${index}`;
  }
  const base = '新账号';
  if (!names.has(base)) return base;
  let index = 2;
  while (names.has(`${base} ${index}`)) index++;
  return `${base} ${index}`;
}

export function overlayProfileMeta(record: FullAccountRecord, meta?: AccountProfileMeta): FullAccountRecord {
  if (!meta) return record;
  const nextAccount = { ...record.account, name: meta.name };
  if (meta.uid) nextAccount.uid = meta.uid;
  else delete nextAccount.uid;
  const loadouts = record.extras.loadouts.map(entry => {
    const snapshot = { ...entry.snapshot, name: meta.name };
    if (meta.uid) snapshot.uid = meta.uid;
    else delete snapshot.uid;
    return { ...entry, snapshot };
  });
  return {
    meta: { ...meta },
    account: nextAccount,
    extras: { ...record.extras, loadouts },
  };
}

export function buildProfileIndex(record: FullAccountRecord, byteSize = 0): AccountVaultProfileIndex {
  return {
    meta: record.meta,
    byteSize,
    summary: summarizeAccountRecord(record),
  };
}

export function nextProfileOrder(profiles: readonly AccountVaultProfileIndex[]): number {
  return profiles.reduce((max, entry) => Math.max(max, entry.meta.order), -1) + 1;
}

export function overlayAllProfileMeta(
  records: readonly FullAccountRecord[],
  profiles: readonly AccountVaultProfileIndex[],
): FullAccountRecord[] {
  const metaById = new Map(profiles.map(profile => [profile.meta.id, profile.meta]));
  return records.map(entry => overlayProfileMeta(entry, metaById.get(entry.meta.id)));
}

export function orderHydrationCandidates<T extends AccountVaultProfileIndex>(
  profiles: readonly T[],
  preferredId: string,
): T[] {
  const preferred = profiles.find(profile => profile.meta.id === preferredId);
  return preferred
    ? [preferred, ...profiles.filter(profile => profile.meta.id !== preferredId)]
    : [...profiles];
}

export function resolveFlushBaseMeta(
  profiles: readonly AccountVaultProfileIndex[],
  activeAccountId: string,
  currentId: string,
): AccountProfileMeta | undefined {
  const targetId = currentId === activeAccountId ? activeAccountId : currentId;
  return profiles.find(profile => profile.meta.id === targetId)?.meta;
}

export function summarizeSnapshotInput(
  input: Omit<SnapshotCaptureInput, 'baseMeta' | 'fallbackOrder' | 'now'>,
): AccountSummaryCounts {
  const id = input.account.id;
  return summarizeAccountRecord({
    account: input.account,
    extras: {
      loadouts: input.loadouts.filter(item => item.accountId === id),
      combinations: input.combinations.filter(item => item.accountId === id),
      teams: [...input.teams],
      characterFavorites: { ...input.characterFavorites },
      artifactFavorites: { ...input.artifactFavorites },
      effectiveStats: Object.fromEntries(
        Object.entries(input.effectiveStats).map(([key, stats]) => [key, [...stats]]),
      ),
    },
  });
}

export function sortVaultProfiles<T extends AccountVaultProfileIndex>(profiles: readonly T[]): T[] {
  return [...profiles].sort((a, b) => {
    const pinnedDiff = Number(Boolean(b.meta.pinned)) - Number(Boolean(a.meta.pinned));
    if (pinnedDiff !== 0) return pinnedDiff;
    return a.meta.order - b.meta.order || a.meta.createdAt.localeCompare(b.meta.createdAt);
  });
}

export function upsertProfileIndex(
  profiles: readonly AccountVaultProfileIndex[],
  nextIndex: AccountVaultProfileIndex,
): AccountVaultProfileIndex[] {
  const matchIndex = profiles.findIndex(profile => profile.meta.id === nextIndex.meta.id);
  return matchIndex >= 0
    ? profiles.map((profile, idx) => idx === matchIndex ? nextIndex : profile)
    : [...profiles, nextIndex];
}

export function assembleAccountRecord(input: SnapshotCaptureInput): FullAccountRecord {
  const account = parseAccount(input.account);
  const id = account.id;
  const now = input.now ?? new Date().toISOString();

  const characterFavorites: Record<string, number> = {};
  for (const [key, level] of Object.entries(input.characterFavorites)) {
    if (isSameAccountKey(key, id)) characterFavorites[key] = level;
  }
  const artifactFavorites: Record<string, number> = {};
  for (const [key, level] of Object.entries(input.artifactFavorites)) {
    if (key.startsWith(`${id}/`)) artifactFavorites[key] = level;
  }
  const effectiveStats: Record<string, StatKey[]> = {};
  for (const [key, stats] of Object.entries(input.effectiveStats)) {
    if (key.startsWith(`${id}/`)) effectiveStats[key] = [...stats];
  }

  const meta: AccountProfileMeta = {
    id,
    name: account.name,
    ...(account.uid ? { uid: account.uid } : {}),
    ...(input.baseMeta?.note ? { note: input.baseMeta.note } : {}),
    ...(input.baseMeta?.pinned ? { pinned: true } : {}),
    order: input.baseMeta?.order ?? input.fallbackOrder,
    createdAt: input.baseMeta?.createdAt ?? now,
    updatedAt: now,
    ...(input.baseMeta?.lastExportedAt ? { lastExportedAt: input.baseMeta.lastExportedAt } : {}),
  };

  return {
    meta,
    account,
    extras: {
      loadouts: input.loadouts.filter(item => item.accountId === id),
      combinations: input.combinations.filter(item => item.accountId === id),
      teams: input.teams.map(team => ({ ...team, accountId: id })),
      characterFavorites,
      artifactFavorites,
      effectiveStats,
    },
  };
}

export function createNewAccountRecord(
  existingProfiles: readonly AccountVaultProfileIndex[],
  input?: { name?: string; uid?: string; note?: string },
  now = new Date().toISOString(),
): FullAccountRecord {
  const name = uniqueNewAccountName(existingProfiles.map(profile => profile.meta.name), input?.name);
  const nextUid = input?.uid?.trim();
  if (nextUid && !/^\d{9,10}$/.test(nextUid)) throw new Error('请输入 9 至 10 位数字 UID。');
  const nextNote = input?.note?.trim().slice(0, accountNoteLimit);
  const maxOrder = existingProfiles.reduce((max, entry) => Math.max(max, entry.meta.order), -1);
  const account = createAccount(name);
  if (nextUid) account.uid = nextUid;
  return {
    meta: {
      id: account.id,
      name,
      ...(nextUid ? { uid: nextUid } : {}),
      ...(nextNote ? { note: nextNote } : {}),
      order: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    },
    account,
    extras: emptyAccountExtras(),
  };
}

export function createFreshDefaultAccountRecord(now = new Date().toISOString()): FullAccountRecord {
  const fresh = createAccount();
  return {
    meta: { id: fresh.id, name: fresh.name, order: 0, createdAt: now, updatedAt: now },
    account: fresh,
    extras: emptyAccountExtras(),
  };
}

export function applyProfileMetaPatch(
  currentMeta: AccountProfileMeta,
  patch: ProfileMetaPatch,
  now = new Date().toISOString(),
): AccountProfileMeta {
  const nextMeta: AccountProfileMeta = { ...currentMeta, updatedAt: now };

  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed || trimmed.length > 160) throw new Error('请输入 1 至 160 字的账号名称。');
    nextMeta.name = trimmed;
  }
  if (patch.uid !== undefined) {
    const trimmed = patch.uid.trim();
    if (trimmed && !/^\d{9,10}$/.test(trimmed)) throw new Error('请输入 9 至 10 位数字 UID。');
    if (trimmed) nextMeta.uid = trimmed;
    else delete nextMeta.uid;
  }
  if (patch.note !== undefined) {
    const trimmed = patch.note.trim().slice(0, accountNoteLimit);
    if (trimmed) nextMeta.note = trimmed;
    else delete nextMeta.note;
  }
  if (patch.pinned !== undefined) {
    if (patch.pinned) nextMeta.pinned = true;
    else delete nextMeta.pinned;
  }

  return nextMeta;
}

export function reorderVaultProfiles(
  profiles: readonly AccountVaultProfileIndex[],
  accountId: string,
  direction: 'up' | 'down',
): AccountVaultProfileIndex[] | null {
  const sorted = sortVaultProfiles(profiles);
  const target = sorted.find(entry => entry.meta.id === accountId);
  if (!target) return null;
  const group = sorted.filter(entry => Boolean(entry.meta.pinned) === Boolean(target.meta.pinned));
  const pos = group.findIndex(entry => entry.meta.id === accountId);
  const swapPos = direction === 'up' ? pos - 1 : pos + 1;
  if (pos < 0 || swapPos < 0 || swapPos >= group.length) return null;

  const reordered = [...group];
  [reordered[pos], reordered[swapPos]] = [reordered[swapPos], reordered[pos]];
  const baseOrders = reordered.map(entry => entry.meta.order).sort((a, b) => a - b);
  const orderMap = new Map<string, number>();
  reordered.forEach((entry, idx) => orderMap.set(entry.meta.id, baseOrders[idx] ?? idx));

  return profiles.map(entry => {
    const nextOrder = orderMap.get(entry.meta.id);
    return nextOrder === undefined || nextOrder === entry.meta.order
      ? entry
      : { ...entry, meta: { ...entry.meta, order: nextOrder } };
  });
}

export function markProfilesExported(
  profiles: readonly AccountVaultProfileIndex[],
  ids: readonly string[],
  exportedAt = new Date().toISOString(),
): AccountVaultProfileIndex[] {
  const idSet = new Set(ids);
  return profiles.map(profile =>
    idSet.has(profile.meta.id)
      ? { ...profile, meta: { ...profile.meta, lastExportedAt: exportedAt } }
      : profile);
}

export function planProfileDeletion<T extends AccountVaultProfileIndex>(
  profiles: readonly T[],
  targetId: string,
): { target: T; remaining: T[]; fallback: T } {
  if (profiles.length <= 1) throw new Error('至少保留一个账号，如需重置请使用清空功能。');
  const target = profiles.find(profile => profile.meta.id === targetId);
  if (!target) throw new Error('目标账号已不存在。');
  const remaining = profiles.filter(profile => profile.meta.id !== targetId);
  const fallback = sortVaultProfiles(profiles).find(profile => profile.meta.id !== targetId)!;
  return { target, remaining, fallback };
}

export function planImportReplaceAll(
  preview: AccountImportPreview,
  existingProfiles: readonly AccountVaultProfileIndex[],
): PlannedReplaceAllImport {
  const records = preview.entries.map((entry, index) => ({
    ...entry.record,
    meta: { ...entry.record.meta, order: index },
  }));
  const targetId = preview.activeAccountId ?? records[0].meta.id;
  const targetRecord = records.find(entry => entry.meta.id === targetId) ?? records[0];
  const deleteIds = existingProfiles
    .map(profile => profile.meta.id)
    .filter(id => !records.some(entry => entry.meta.id === id));
  const nextProfiles = records.map(record => buildProfileIndex(record));
  return { records, targetRecord, deleteIds, nextProfiles, added: records.length, updated: 0 };
}

export function planImportMerge(
  preview: AccountImportPreview,
  existingProfiles: readonly AccountVaultProfileIndex[],
  activeAccountId: string,
  conflictMode: AccountImportConflictMode,
): PlannedMergeImport {
  const nextProfiles = [...existingProfiles];
  const upserts: FullAccountRecord[] = [];
  let nextOrder = nextProfiles.reduce((max, entry) => Math.max(max, entry.meta.order), -1) + 1;
  let added = 0;
  let updated = 0;
  let lastImportedId = '';

  for (const entry of preview.entries) {
    if (!entry.conflictWith) {
      const record: FullAccountRecord = {
        ...entry.record,
        meta: { ...entry.record.meta, order: nextOrder++ },
      };
      upserts.push(record);
      nextProfiles.push(buildProfileIndex(record));
      added++;
      lastImportedId = record.meta.id;
      continue;
    }
    if (conflictMode === 'overwrite') {
      const idx = nextProfiles.findIndex(profile => profile.meta.id === entry.conflictWith!.id);
      const existingOrder = idx >= 0 ? nextProfiles[idx].meta.order : nextOrder++;
      const record: FullAccountRecord = {
        ...entry.record,
        meta: { ...entry.record.meta, order: existingOrder },
      };
      upserts.push(record);
      const indexEntry = buildProfileIndex(record);
      if (idx >= 0) nextProfiles[idx] = indexEntry;
      else nextProfiles.push(indexEntry);
      updated++;
      lastImportedId = record.meta.id;
    } else {
      const copy = cloneAccountRecord(entry.record, nextProfiles.map(profile => profile.meta.name), nextOrder++);
      upserts.push(copy);
      nextProfiles.push(buildProfileIndex(copy));
      added++;
      lastImportedId = copy.meta.id;
    }
  }

  const shouldActivate = preview.entries.length === 1 && !!lastImportedId
    ? lastImportedId
    : upserts.some(record => record.meta.id === activeAccountId)
      ? activeAccountId
      : '';
  const targetRecordToActivate = shouldActivate
    ? upserts.find(record => record.meta.id === shouldActivate)
    : undefined;

  return { nextProfiles, upserts, targetRecordToActivate, added, updated };
}
