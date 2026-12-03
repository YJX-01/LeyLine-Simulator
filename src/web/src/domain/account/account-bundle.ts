import { APP_VERSION } from '@leyline/schema/version';
import type { StatKey } from '@leyline/schema';
import { createAccount, parseAccount, type LocalAccount } from './account';
import { hasCharacterInformation, hasLocalConfiguration, localConfigurationComplete } from './account-configurations';
import { normalizeEffectiveStats, type ArtifactCombination } from './artifact-combinations';
import { detachAccountArtifact, detachArtifact } from './artifact-references';
import { effectiveStatOptions } from './character-loadout-name';
import { readRollBasis } from './effective-roll-basis';
import { parseSavedTeam, type SavedTeam } from './team-members';
import { packDocument, unpackDocument } from '../shared/content-document';

export interface AccountProfileMeta {
  id: string;
  name: string;
  uid?: string;
  note?: string;
  pinned?: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
  lastExportedAt?: string;
}

export interface StoredCharacterLoadout {
  id: string;
  name: string;
  accountId: string;
  characterId: string;
  snapshot: LocalAccount;
}

export interface AccountExtras {
  loadouts: StoredCharacterLoadout[];
  combinations: ArtifactCombination[];
  teams: SavedTeam[];
  characterFavorites: Record<string, number>;
  artifactFavorites: Record<string, number>;
  effectiveStats: Record<string, StatKey[]>;
}

export interface FullAccountRecord {
  meta: AccountProfileMeta;
  account: LocalAccount;
  extras: AccountExtras;
}

export interface AccountSummaryCounts {
  characters: number;
  readyCharacters: number;
  showcaseCharacters: number;
  configurations: number;
  artifacts: number;
  combinations: number;
  teams: number;
  pendingMonaSets: number;
  detachedReferences: number;
  lastShowcaseSyncAt?: string;
}

export interface ClearAccountScope {
  artifacts: boolean;
  characters: boolean;
  showcase: boolean;
  combinations: boolean;
  teams: boolean;
}

export interface AccountBundlePayload {
  schemaVersion: string;
  kind: 'account-bundle';
  scope: 'single' | 'all';
  exportedAt: string;
  activeAccountId?: string;
  accounts: FullAccountRecord[];
}

export interface AccountImportEntry {
  record: FullAccountRecord;
  summary: AccountSummaryCounts;
  conflictWith?: { id: string; name: string };
}

export interface AccountImportPreview {
  sourceKind: 'account' | 'account-bundle';
  scope: 'single' | 'all';
  activeAccountId?: string;
  entries: AccountImportEntry[];
}

export type AccountImportConflictMode = 'overwrite' | 'copy';

export const maxAccountBundleBytes = 32 * 1024 * 1024;
export const accountNoteLimit = 40;

export function emptyAccountExtras(): AccountExtras {
  return {
    loadouts: [],
    combinations: [],
    teams: [],
    characterFavorites: {},
    artifactFavorites: {},
    effectiveStats: {},
  };
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2).replace(/\.?0+$/, '')} MB`;
}

export function summarizeAccountRecord(record: Pick<FullAccountRecord, 'account' | 'extras'>): AccountSummaryCounts {
  const { account, extras } = record;
  const visibleCharacters = account.characters.filter(entry =>
    hasCharacterInformation(entry) || extras.loadouts.some(item =>
      item.accountId === account.id && item.characterId === entry.id && hasLocalConfiguration(item.snapshot.characters[0])));
  let readyCharacters = 0;
  let showcaseCharacters = 0;
  let lastShowcaseSyncAt: string | undefined;
  let lastSyncMs = -Infinity;

  for (const character of visibleCharacters) {
    if (localConfigurationComplete(account, character)) readyCharacters++;
    if (character.showcase) {
      showcaseCharacters++;
      const parsed = Date.parse(character.showcase.fetchedAt);
      if (Number.isFinite(parsed) && parsed > lastSyncMs) {
        lastSyncMs = parsed;
        lastShowcaseSyncAt = character.showcase.fetchedAt;
      }
    }
  }

  let configurations = 0;
  for (const character of account.characters) {
    if (hasLocalConfiguration(character)) configurations++;
    configurations += extras.loadouts.filter(item => item.accountId === account.id && item.characterId === character.id).length;
  }

  let artifacts = 0;
  let pendingMonaSets = 0;
  for (const item of account.artifacts) {
    if (item.inventoryId !== null) artifacts++;
    if (item.mona?.setIdentityPending) pendingMonaSets++;
  }

  const artifactIndex = new Map(account.artifacts.map(item => [item.id, item]));
  let detachedReferences = 0;
  for (const character of account.characters) {
    for (const itemId of Object.values(character.equipment)) {
      if (itemId && artifactIndex.get(itemId)?.inventoryId === null) detachedReferences++;
    }
  }
  for (const loadout of extras.loadouts) {
    for (const item of loadout.snapshot.artifacts) {
      if (item.inventoryId === null) detachedReferences++;
    }
  }
  for (const combo of extras.combinations) {
    for (const item of combo.items) {
      if (item.inventoryId === null) detachedReferences++;
    }
  }

  return {
    characters: visibleCharacters.length,
    readyCharacters,
    showcaseCharacters,
    configurations,
    artifacts,
    combinations: extras.combinations.length,
    teams: extras.teams.length,
    pendingMonaSets,
    detachedReferences,
    ...(lastShowcaseSyncAt ? { lastShowcaseSyncAt } : {}),
  };
}

function uniqueCopyName(baseName: string, existingNames: readonly string[]): string {
  const existing = new Set(existingNames);
  const trimmed = baseName.trim() || '账号';
  const base = `${trimmed.slice(0, 148)} 副本`;
  if (!existing.has(base)) return base;
  let index = 2;
  while (index < 1000) {
    const candidate = `${trimmed.slice(0, 142)} 副本 ${index}`;
    if (!existing.has(candidate)) return candidate;
    index++;
  }
  return `${trimmed.slice(0, 140)} ${crypto.randomUUID().slice(0, 6)}`;
}

export function remapAccountRecordId(
  source: FullAccountRecord,
  options?: { name?: string; order?: number; clearUid?: boolean; clearPinned?: boolean; clearExportedAt?: boolean },
): FullAccountRecord {
  const oldId = source.account.id;
  const newId = crypto.randomUUID();
  const now = new Date().toISOString();
  const nextName = (options?.name ?? source.account.name).trim() || source.account.name;

  const account = JSON.parse(JSON.stringify(source.account)) as LocalAccount;
  account.id = newId;
  account.name = nextName;
  if (options?.clearUid) delete account.uid;

  const loadoutIdMap = new Map<string, string>();
  const loadouts: StoredCharacterLoadout[] = source.extras.loadouts.map(entry => {
    const nextLoadoutId = crypto.randomUUID();
    loadoutIdMap.set(entry.id, nextLoadoutId);
    const snapshot = JSON.parse(JSON.stringify(entry.snapshot)) as LocalAccount;
    snapshot.id = newId;
    snapshot.name = nextName;
    if (options?.clearUid) delete snapshot.uid;
    return { ...entry, id: nextLoadoutId, accountId: newId, snapshot };
  });

  const combinations: ArtifactCombination[] = source.extras.combinations.map(entry => ({
    ...JSON.parse(JSON.stringify(entry)) as ArtifactCombination,
    id: crypto.randomUUID(),
    accountId: newId,
  }));

  const teams: SavedTeam[] = source.extras.teams.map(entry => {
    const team = JSON.parse(JSON.stringify(entry)) as SavedTeam;
    team.id = crypto.randomUUID();
    team.accountId = newId;
    if (team.slots) {
      team.slots = team.slots.map(slot => {
        if (!slot?.configuration || slot.configuration.accountId !== oldId) return slot;
        return {
          ...slot,
          configuration: {
            ...slot.configuration,
            accountId: newId,
            presetId: loadoutIdMap.get(slot.configuration.presetId) ?? slot.configuration.presetId,
          },
        };
      });
    }
    for (const actor of team.project.candidate.actors) {
      if (actor.accountSnapshot?.accountId === oldId) actor.accountSnapshot.accountId = newId;
      for (const piece of actor.build?.artifacts ?? []) {
        if (piece.inventory?.accountId === oldId) piece.inventory.accountId = newId;
      }
    }
    return team;
  });

  const characterFavorites: Record<string, number> = {};
  for (const [key, level] of Object.entries(source.extras.characterFavorites)) {
    if (key.startsWith('[')) {
      try {
        const parsed = JSON.parse(key) as unknown;
        if (Array.isArray(parsed) && parsed.length === 3 && parsed[0] === oldId) {
          const preset = typeof parsed[2] === 'string' ? (loadoutIdMap.get(parsed[2]) ?? parsed[2]) : '';
          characterFavorites[JSON.stringify([newId, parsed[1], preset])] = level;
          continue;
        }
      } catch { /* Preserve unexpected key only if well-formed. */ }
    } else if (key.startsWith(`${oldId}/`)) {
      characterFavorites[`${newId}/${key.slice(oldId.length + 1)}`] = level;
      continue;
    }
    characterFavorites[key] = level;
  }

  const artifactFavorites: Record<string, number> = {};
  for (const [key, level] of Object.entries(source.extras.artifactFavorites)) {
    artifactFavorites[key.startsWith(`${oldId}/`) ? `${newId}/${key.slice(oldId.length + 1)}` : key] = level;
  }

  const effectiveStats: Record<string, StatKey[]> = {};
  for (const [key, stats] of Object.entries(source.extras.effectiveStats)) {
    effectiveStats[key.startsWith(`${oldId}/`) ? `${newId}/${key.slice(oldId.length + 1)}` : key] = [...stats];
  }

  const meta: AccountProfileMeta = {
    id: newId,
    name: nextName,
    ...(account.uid ? { uid: account.uid } : {}),
    ...(source.meta.note ? { note: source.meta.note } : {}),
    ...(options?.clearPinned ? {} : source.meta.pinned ? { pinned: true } : {}),
    order: options?.order ?? source.meta.order,
    createdAt: now,
    updatedAt: now,
    ...(!options?.clearExportedAt && source.meta.lastExportedAt ? { lastExportedAt: source.meta.lastExportedAt } : {}),
  };

  return {
    meta,
    account: parseAccount(account),
    extras: { loadouts, combinations, teams, characterFavorites, artifactFavorites, effectiveStats },
  };
}

export function cloneAccountRecord(
  source: FullAccountRecord,
  existingNames: readonly string[],
  order: number,
): FullAccountRecord {
  return remapAccountRecordId(source, {
    name: uniqueCopyName(source.meta.name, existingNames),
    order,
    clearUid: true,
    clearPinned: true,
    clearExportedAt: true,
  });
}

function stripCharacterExtras(extras: AccountExtras, accountId: string, characterId: string) {
  const prefKey = `${accountId}/${characterId}`;
  delete extras.effectiveStats[prefKey];
  delete extras.characterFavorites[prefKey];
  for (const key of Object.keys(extras.characterFavorites)) {
    if (!key.startsWith('[')) continue;
    try {
      const tuple = JSON.parse(key) as unknown;
      if (Array.isArray(tuple) && tuple[0] === accountId && tuple[1] === characterId) {
        delete extras.characterFavorites[key];
      }
    } catch { /* Ignore non-tuple keys. */ }
  }
}

export function clearAccountRecord(record: FullAccountRecord, scope: ClearAccountScope): FullAccountRecord {
  const now = new Date().toISOString();
  if (scope.artifacts && scope.characters && scope.showcase && scope.combinations && scope.teams) {
    const empty = createAccount(record.meta.name);
    empty.id = record.meta.id;
    if (record.meta.uid) empty.uid = record.meta.uid;
    return {
      meta: { ...record.meta, updatedAt: now },
      account: empty,
      extras: emptyAccountExtras(),
    };
  }

  let account = JSON.parse(JSON.stringify(record.account)) as LocalAccount;
  const extras: AccountExtras = {
    loadouts: JSON.parse(JSON.stringify(record.extras.loadouts)) as StoredCharacterLoadout[],
    combinations: JSON.parse(JSON.stringify(record.extras.combinations)) as ArtifactCombination[],
    teams: JSON.parse(JSON.stringify(record.extras.teams)) as SavedTeam[],
    characterFavorites: { ...record.extras.characterFavorites },
    artifactFavorites: { ...record.extras.artifactFavorites },
    effectiveStats: Object.fromEntries(Object.entries(record.extras.effectiveStats).map(([k, v]) => [k, [...v]])),
  };

  if (scope.combinations) extras.combinations = [];
  if (scope.teams) extras.teams = [];

  if (scope.characters) {
    account.characters = [];
    extras.loadouts = [];
    extras.characterFavorites = {};
    extras.effectiveStats = {};
    account.artifacts = account.artifacts.filter(item => item.inventoryId !== null);
  } else if (scope.showcase) {
    const remaining = [];
    for (const character of account.characters) {
      delete character.showcase;
      const hasLoadouts = extras.loadouts.some(item =>
        item.accountId === account.id && item.characterId === character.id && hasLocalConfiguration(item.snapshot.characters[0]));
      if (hasCharacterInformation(character) || hasLoadouts) {
        remaining.push(character);
      } else {
        extras.loadouts = extras.loadouts.filter(item => item.characterId !== character.id);
        stripCharacterExtras(extras, account.id, character.id);
      }
    }
    account.characters = remaining;
  }

  if (scope.artifacts) {
    const wornIds = new Set<string>();
    for (const character of account.characters) {
      for (const id of Object.values(character.equipment)) {
        if (id) wornIds.add(id);
      }
    }
    const replacementById = new Map<string, string>();
    account.artifacts = account.artifacts.flatMap(item => {
      if (item.inventoryId === null) return [item];
      if (!wornIds.has(item.id)) return [];
      const snapshot = detachArtifact(item);
      replacementById.set(item.id, snapshot.id);
      return [snapshot];
    });
    for (const character of account.characters) {
      for (const slot of Object.keys(character.equipment) as (keyof typeof character.equipment)[]) {
        const id = character.equipment[slot];
        if (id && replacementById.has(id)) character.equipment[slot] = replacementById.get(id)!;
      }
    }
    extras.loadouts = extras.loadouts.map(loadout => {
      let snapshot = loadout.snapshot;
      for (const item of snapshot.artifacts) {
        if (item.inventoryId !== null) snapshot = detachAccountArtifact(snapshot, item.id);
      }
      return { ...loadout, snapshot };
    });
    extras.combinations = extras.combinations.map(combo => ({
      ...combo,
      items: combo.items.map(piece => piece.inventoryId === null ? piece : detachArtifact(piece)),
    }));
    extras.artifactFavorites = {};
  }

  return {
    meta: { ...record.meta, updatedAt: now },
    account: parseAccount(account),
    extras,
  };
}

export function packAccountBundle(
  records: readonly FullAccountRecord[],
  scope: 'single' | 'all',
  activeAccountId?: string,
) {
  const payload: AccountBundlePayload = {
    schemaVersion: APP_VERSION,
    kind: 'account-bundle',
    scope,
    exportedAt: new Date().toISOString(),
    ...(activeAccountId ? { activeAccountId } : {}),
    accounts: records.map(record => ({
      meta: { ...record.meta },
      account: parseAccount(record.account),
      extras: record.extras,
    })),
  };
  return packDocument('account-bundle', payload);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseImportedMeta(rawMeta: unknown, account: LocalAccount, index: number): AccountProfileMeta {
  const now = new Date().toISOString();
  if (!isPlainObject(rawMeta)) {
    return {
      id: account.id,
      name: account.name,
      ...(account.uid ? { uid: account.uid } : {}),
      order: index,
      createdAt: now,
      updatedAt: now,
    };
  }
  if (rawMeta.id !== undefined && rawMeta.id !== account.id) throw new Error('账号索引标识与账号主体不一致。');
  const note = typeof rawMeta.note === 'string' && rawMeta.note.trim()
    ? rawMeta.note.trim().slice(0, accountNoteLimit) : undefined;
  const order = typeof rawMeta.order === 'number' && Number.isInteger(rawMeta.order) && rawMeta.order >= 0
    ? rawMeta.order : index;
  const createdAt = typeof rawMeta.createdAt === 'string' && Number.isFinite(Date.parse(rawMeta.createdAt))
    ? rawMeta.createdAt : now;
  const updatedAt = typeof rawMeta.updatedAt === 'string' && Number.isFinite(Date.parse(rawMeta.updatedAt))
    ? rawMeta.updatedAt : now;
  const lastExportedAt = typeof rawMeta.lastExportedAt === 'string' && Number.isFinite(Date.parse(rawMeta.lastExportedAt))
    ? rawMeta.lastExportedAt : undefined;
  return {
    id: account.id,
    name: account.name,
    ...(account.uid ? { uid: account.uid } : {}),
    ...(note ? { note } : {}),
    ...(rawMeta.pinned === true ? { pinned: true } : {}),
    order,
    createdAt,
    updatedAt,
    ...(lastExportedAt ? { lastExportedAt } : {}),
  };
}

function parseImportedExtras(rawExtras: unknown, accountId: string): AccountExtras {
  if (!isPlainObject(rawExtras)) return emptyAccountExtras();

  const loadouts: StoredCharacterLoadout[] = [];
  if (rawExtras.loadouts !== undefined) {
    if (!Array.isArray(rawExtras.loadouts) || rawExtras.loadouts.length > 500) throw new Error('备选配置列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.loadouts) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim() || seen.has(entry.id)
        || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160
        || typeof entry.characterId !== 'string') throw new Error('备选配置条目无效。');
      seen.add(entry.id);
      const snapshot = parseAccount(entry.snapshot);
      if (snapshot.characters.length !== 1 || snapshot.id !== accountId || snapshot.characters[0].id !== entry.characterId) {
        throw new Error('备选配置快照与账号不匹配。');
      }
      loadouts.push({ id: entry.id, name: entry.name.trim(), accountId, characterId: entry.characterId, snapshot });
    }
  }

  const combinations: ArtifactCombination[] = [];
  if (rawExtras.combinations !== undefined) {
    if (!Array.isArray(rawExtras.combinations) || rawExtras.combinations.length > 1000) throw new Error('圣遗物组合列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.combinations) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || seen.has(entry.id)
        || typeof entry.referenceName !== 'string' || entry.referenceName.length > 200
        || !Array.isArray(entry.items) || !entry.items.length || entry.items.length > 5
        || !Array.isArray(entry.stats) || !entry.stats.length
        || !entry.stats.every((stat): stat is StatKey => effectiveStatOptions.includes(stat as StatKey))) {
        throw new Error('圣遗物组合条目无效。');
      }
      if (entry.nameMode !== undefined && entry.nameMode !== 'auto' && entry.nameMode !== 'custom') throw new Error('圣遗物组合名称模式无效。');
      if (entry.favorite !== undefined && (typeof entry.favorite !== 'number' || !Number.isInteger(entry.favorite) || entry.favorite < 0 || entry.favorite > 3)) {
        throw new Error('圣遗物组合收藏无效。');
      }
      if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160)) {
        throw new Error('圣遗物组合名称无效。');
      }
      seen.add(entry.id);
      const parsed = parseAccount({ schemaVersion: APP_VERSION, kind: 'account', id: accountId, name: '组合', characters: [], artifacts: entry.items });
      if (new Set(parsed.artifacts.map(item => item.slot)).size !== parsed.artifacts.length) throw new Error('组合部位重复。');
      combinations.push({
        id: entry.id,
        accountId,
        items: parsed.artifacts,
        stats: normalizeEffectiveStats(entry.stats as StatKey[]),
        referenceName: entry.referenceName,
        ...(entry.nameMode !== undefined ? { nameMode: entry.nameMode } : {}),
        basis: readRollBasis(entry.basis),
        ...(entry.name !== undefined ? { name: entry.name.trim() } : {}),
        ...(entry.favorite !== undefined ? { favorite: entry.favorite } : {}),
      });
    }
  }

  const teams: SavedTeam[] = [];
  if (rawExtras.teams !== undefined) {
    if (!Array.isArray(rawExtras.teams) || rawExtras.teams.length > 500) throw new Error('队伍列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.teams) {
      const team = parseSavedTeam(entry);
      if (seen.has(team.id)) throw new Error('队伍标识重复。');
      seen.add(team.id);
      teams.push({ ...team, accountId });
    }
  }

  const characterFavorites: Record<string, number> = {};
  if (isPlainObject(rawExtras.characterFavorites)) {
    for (const [key, level] of Object.entries(rawExtras.characterFavorites)) {
      if (typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= 3) {
        characterFavorites[key] = level;
      }
    }
  }

  const artifactFavorites: Record<string, number> = {};
  if (isPlainObject(rawExtras.artifactFavorites)) {
    for (const [key, level] of Object.entries(rawExtras.artifactFavorites)) {
      if (typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= 3) {
        artifactFavorites[key] = level;
      }
    }
  }

  const effectiveStats: Record<string, StatKey[]> = {};
  if (isPlainObject(rawExtras.effectiveStats)) {
    for (const [key, stats] of Object.entries(rawExtras.effectiveStats)) {
      if (Array.isArray(stats) && stats.every((stat): stat is StatKey => effectiveStatOptions.includes(stat as StatKey))) {
        effectiveStats[key] = [...new Set(stats)];
      }
    }
  }

  return { loadouts, combinations, teams, characterFavorites, artifactFavorites, effectiveStats };
}

export function previewAccountBundleImport(
  rawText: string,
  existingProfiles: readonly Pick<AccountProfileMeta, 'id' | 'name'>[],
): AccountImportPreview {
  if (new TextEncoder().encode(rawText).byteLength > maxAccountBundleBytes) {
    throw new Error('导入文件超过 32 MiB 上限，现有账号保持不变。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('文件不是有效的 JSON，现有账号保持不变。');
  }
  if (!isPlainObject(parsed)) throw new Error('账号文件格式无效，现有账号保持不变。');

  const existingById = new Map(existingProfiles.map(profile => [profile.id, profile.name]));

  if (parsed.kind === 'account') {
    const account = parseAccount(unpackDocument('account', parsed));
    const now = new Date().toISOString();
    const record: FullAccountRecord = {
      meta: {
        id: account.id,
        name: account.name,
        ...(account.uid ? { uid: account.uid } : {}),
        order: 0,
        createdAt: now,
        updatedAt: now,
      },
      account,
      extras: emptyAccountExtras(),
    };
    const conflictName = existingById.get(account.id);
    return {
      sourceKind: 'account',
      scope: 'single',
      entries: [{
        record,
        summary: summarizeAccountRecord(record),
        ...(conflictName !== undefined ? { conflictWith: { id: account.id, name: conflictName } } : {}),
      }],
    };
  }

  if (parsed.kind !== 'account-bundle') {
    throw new Error('不支持的文件类型，请选择账号文件或全账号备份文件。');
  }

  const unpacked = unpackDocument('account-bundle', parsed);
  if (!isPlainObject(unpacked) || unpacked.schemaVersion !== APP_VERSION || unpacked.kind !== 'account-bundle'
    || (unpacked.scope !== 'single' && unpacked.scope !== 'all')
    || !Array.isArray(unpacked.accounts) || unpacked.accounts.length === 0 || unpacked.accounts.length > 200) {
    throw new Error('全账号备份文件格式或版本不受支持，现有账号保持不变。');
  }

  const seenAccountIds = new Set<string>();
  const entries: AccountImportEntry[] = unpacked.accounts.map((item, index) => {
    if (!isPlainObject(item)) throw new Error('备份中的账号记录格式无效。');
    const account = parseAccount(item.account);
    if (seenAccountIds.has(account.id)) throw new Error('备份文件中包含重复的账号标识。');
    seenAccountIds.add(account.id);
    const record: FullAccountRecord = {
      meta: parseImportedMeta(item.meta, account, index),
      account,
      extras: parseImportedExtras(item.extras, account.id),
    };
    const conflictName = existingById.get(account.id);
    return {
      record,
      summary: summarizeAccountRecord(record),
      ...(conflictName !== undefined ? { conflictWith: { id: account.id, name: conflictName } } : {}),
    };
  });

  const activeAccountId = typeof unpacked.activeAccountId === 'string' && seenAccountIds.has(unpacked.activeAccountId)
    ? unpacked.activeAccountId : undefined;

  return {
    sourceKind: 'account-bundle',
    scope: unpacked.scope,
    ...(activeAccountId ? { activeAccountId } : {}),
    entries,
  };
}
