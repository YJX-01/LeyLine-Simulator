import { clonePlain } from '@leyline/engine';
import type { DamageCalculatorDocument, Project, StatKey, TimelineSnippet } from '@leyline/schema';
import { createAccount, parseAccount, type LocalAccount } from './account';
import { hasCharacterInformation, hasLocalConfiguration } from './loadouts';
import type { ArtifactCombination } from './artifact-combinations';
import { detachAccountArtifact, detachArtifact } from './artifacts';
import type { SavedTeam } from './team-members';

export interface StoredTimelineEntry {
  id: string;
  name: string;
  team?: string;
  savedAt: number;
  durationMs?: number;
  totalDamage?: number;
  project: Project;
}

export interface StoredDamageEntry {
  id: string;
  name: string;
  team?: string;
  savedAt: number;
  value?: number;
  criticalValue?: number;
  expectedValue?: number;
  document: DamageCalculatorDocument;
}

export interface AccountWorkDrafts {
  timeline?: {
    project: Project;
    savedTimelineId?: string;
    saved?: boolean;
  };
  calculator?: {
    document: DamageCalculatorDocument;
    savedDamageId?: string;
    saved?: boolean;
  };
}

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
  savedTimelines?: StoredTimelineEntry[];
  savedTimelineSnippets?: TimelineSnippet[];
  savedDamages?: StoredDamageEntry[];
  drafts?: AccountWorkDrafts;
}

export interface FullAccountRecord {
  meta: AccountProfileMeta;
  account: LocalAccount;
  extras: AccountExtras;
}

export interface AccountSummaryCounts {
  characters: number;
  showcaseCharacters: number;
  configurations: number;
  artifacts: number;
  combinations: number;
  teams: number;
  timelines?: number;
  snippets?: number;
  damages?: number;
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
  timelines?: boolean;
  damages?: boolean;
}

export interface AccountBundlePayload {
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

export function summarizeAccountRecord(record: {
  account: LocalAccount;
  extras: {
    loadouts: readonly StoredCharacterLoadout[];
    combinations: readonly ArtifactCombination[];
    teams: readonly SavedTeam[];
    characterFavorites: Readonly<Record<string, number>>;
    artifactFavorites: Readonly<Record<string, number>>;
    effectiveStats: Readonly<Record<string, readonly StatKey[]>>;
    savedTimelines?: readonly StoredTimelineEntry[];
    savedTimelineSnippets?: readonly TimelineSnippet[];
    savedDamages?: readonly StoredDamageEntry[];
  };
}): AccountSummaryCounts {
  const { account, extras } = record;
  const visibleCharacters = account.characters.filter(entry =>
    hasCharacterInformation(entry) || extras.loadouts.some(item =>
      item.accountId === account.id && item.characterId === entry.id && hasLocalConfiguration(item.snapshot.characters[0])));
  let showcaseCharacters = 0;
  let lastShowcaseSyncAt: string | undefined;
  let lastSyncMs = -Infinity;

  for (const character of visibleCharacters) {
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
    showcaseCharacters,
    configurations,
    artifacts,
    combinations: extras.combinations.length,
    teams: extras.teams.length,
    ...(extras.savedTimelines ? { timelines: extras.savedTimelines.length } : {}),
    ...(extras.savedTimelineSnippets ? { snippets: extras.savedTimelineSnippets.length } : {}),
    ...(extras.savedDamages ? { damages: extras.savedDamages.length } : {}),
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

function remapProjectAccountIds(project: Project, oldId: string, newId: string): Project {
  const cloned = clonePlain(project);
  for (const actor of cloned.candidate.actors) {
    if (actor.accountSnapshot?.accountId === oldId) actor.accountSnapshot.accountId = newId;
    for (const piece of actor.build?.artifacts ?? []) {
      if (piece.inventory?.accountId === oldId) piece.inventory.accountId = newId;
    }
  }
  return cloned;
}

function remapDamageDocumentAccountIds(
  document: DamageCalculatorDocument,
  oldId: string,
  newId: string,
  teamIdMap?: ReadonlyMap<string, string>,
): DamageCalculatorDocument {
  const cloned = clonePlain(document);
  cloned.project = remapProjectAccountIds(cloned.project, oldId, newId);
  if (cloned.baseline) cloned.baseline = remapProjectAccountIds(cloned.baseline, oldId, newId);
  if (cloned.team?.id && teamIdMap?.has(cloned.team.id)) {
    cloned.team.id = teamIdMap.get(cloned.team.id)!;
  }
  return cloned;
}

function remapAccountRecordId(
  source: FullAccountRecord,
  options?: { name?: string; order?: number; clearUid?: boolean; clearPinned?: boolean; clearExportedAt?: boolean },
): FullAccountRecord {
  const oldId = source.account.id;
  const newId = crypto.randomUUID();
  const now = new Date().toISOString();
  const nextName = (options?.name ?? source.account.name).trim() || source.account.name;

  const account = clonePlain(source.account);
  account.id = newId;
  account.name = nextName;
  if (options?.clearUid) delete account.uid;

  const loadoutIdMap = new Map<string, string>();
  const loadouts: StoredCharacterLoadout[] = source.extras.loadouts.map(entry => {
    const nextLoadoutId = crypto.randomUUID();
    loadoutIdMap.set(entry.id, nextLoadoutId);
    const snapshot = clonePlain(entry.snapshot);
    snapshot.id = newId;
    snapshot.name = nextName;
    if (options?.clearUid) delete snapshot.uid;
    return { ...entry, id: nextLoadoutId, accountId: newId, snapshot };
  });

  const combinations: ArtifactCombination[] = source.extras.combinations.map(entry => ({
    ...clonePlain(entry),
    id: crypto.randomUUID(),
    accountId: newId,
  }));

  const teamIdMap = new Map<string, string>();
  const teams: SavedTeam[] = source.extras.teams.map(entry => {
    const team = clonePlain(entry);
    team.id = crypto.randomUUID();
    teamIdMap.set(entry.id, team.id);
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
    team.project = remapProjectAccountIds(team.project, oldId, newId);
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

  const timelineIdMap = new Map<string, string>();
  const savedTimelines = source.extras.savedTimelines?.map(entry => {
    const nextTimelineId = crypto.randomUUID();
    timelineIdMap.set(entry.id, nextTimelineId);
    return {
      ...entry,
      id: nextTimelineId,
      project: remapProjectAccountIds(entry.project, oldId, newId),
    };
  });

  const savedTimelineSnippets = source.extras.savedTimelineSnippets?.map(entry => ({
    ...clonePlain(entry),
    id: crypto.randomUUID(),
    accountId: newId,
  }));

  const damageIdMap = new Map<string, string>();
  const savedDamages = source.extras.savedDamages?.map(entry => {
    const nextDamageId = crypto.randomUUID();
    damageIdMap.set(entry.id, nextDamageId);
    return {
      ...entry,
      id: nextDamageId,
      document: remapDamageDocumentAccountIds(entry.document, oldId, newId, teamIdMap),
    };
  });

  let drafts: AccountWorkDrafts | undefined;
  if (source.extras.drafts) {
    const nextDrafts: AccountWorkDrafts = {};
    if (source.extras.drafts.timeline) {
      const mappedId = source.extras.drafts.timeline.savedTimelineId
        ? timelineIdMap.get(source.extras.drafts.timeline.savedTimelineId)
        : undefined;
      nextDrafts.timeline = {
        project: remapProjectAccountIds(source.extras.drafts.timeline.project, oldId, newId),
        ...(mappedId ? { savedTimelineId: mappedId } : {}),
        ...(source.extras.drafts.timeline.saved !== undefined ? { saved: source.extras.drafts.timeline.saved } : {}),
      };
    }
    if (source.extras.drafts.calculator) {
      const mappedId = source.extras.drafts.calculator.savedDamageId
        ? damageIdMap.get(source.extras.drafts.calculator.savedDamageId)
        : undefined;
      nextDrafts.calculator = {
        document: remapDamageDocumentAccountIds(source.extras.drafts.calculator.document, oldId, newId, teamIdMap),
        ...(mappedId ? { savedDamageId: mappedId } : {}),
        ...(source.extras.drafts.calculator.saved !== undefined ? { saved: source.extras.drafts.calculator.saved } : {}),
      };
    }
    if (nextDrafts.timeline || nextDrafts.calculator) drafts = nextDrafts;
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
    extras: {
      loadouts,
      combinations,
      teams,
      characterFavorites,
      artifactFavorites,
      effectiveStats,
      ...(savedTimelines ? { savedTimelines } : {}),
      ...(savedTimelineSnippets ? { savedTimelineSnippets } : {}),
      ...(savedDamages ? { savedDamages } : {}),
      ...(drafts ? { drafts } : {}),
    },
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
      extras: {
        ...emptyAccountExtras(),
        ...(record.extras.savedTimelineSnippets && !scope.timelines
          ? { savedTimelineSnippets: clonePlain(record.extras.savedTimelineSnippets) }
          : {}),
      },
    };
  }

  const account = clonePlain(record.account);
  const extras: AccountExtras = {
    loadouts: clonePlain(record.extras.loadouts),
    combinations: clonePlain(record.extras.combinations),
    teams: clonePlain(record.extras.teams),
    characterFavorites: { ...record.extras.characterFavorites },
    artifactFavorites: { ...record.extras.artifactFavorites },
    effectiveStats: Object.fromEntries(Object.entries(record.extras.effectiveStats).map(([k, v]) => [k, [...v]])),
    ...(record.extras.savedTimelineSnippets && !scope.timelines
      ? { savedTimelineSnippets: clonePlain(record.extras.savedTimelineSnippets) }
      : {}),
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
