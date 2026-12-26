import type { Page } from '@playwright/test';
import { storageKeyFor } from '@leyline/schema/version';
import type { LocalAccount } from '@leyline/schema';
import type { FullAccountRecord, AccountSummaryCounts } from '../../src/web/src/entities/account/model/account-bundle';
import type { AccountVaultProfileIndex } from '../../src/web/src/entities/account/model/vault-records';

const VAULT_DB_NAME = storageKeyFor('account-vault');
const VAULT_DB_VERSION = 2;

export interface SeedVaultOptions {
  /** Navigate to this URL first when the page is currently on about:blank. */
  url?: string;
  /** Reload the page after seeding so the app hydrates cleanly from IndexedDB (default true). */
  reload?: boolean;
  /** Keep existing vault profiles and merge/activate this record instead of replacing the vault. */
  merge?: boolean;
}

function estimateJsonBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return value.length + 2;
  if (typeof value !== 'object') return 0;
  let total = 2;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      total += estimateJsonBytes(value[i]) + (i > 0 ? 1 : 0);
    }
  } else {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item !== undefined) total += key.length + 4 + estimateJsonBytes(item);
    }
  }
  return total;
}

function summarizeRecord(record: FullAccountRecord): AccountSummaryCounts {
  const { account, extras } = record;
  const visibleCharacters = account.characters.filter(entry =>
    Boolean(entry.build || entry.showcase || Object.keys(entry.equipment).length > 0)
    || extras.loadouts.some(item =>
      item.accountId === account.id && item.characterId === entry.id && Boolean(item.snapshot.characters[0]?.build)));
  let readyCharacters = 0;
  let showcaseCharacters = 0;
  let lastShowcaseSyncAt: string | undefined;
  let lastSyncMs = -Infinity;

  for (const character of visibleCharacters) {
    if (character.build?.weapon) readyCharacters += 1;
    if (character.showcase) {
      showcaseCharacters += 1;
      const parsed = Date.parse(character.showcase.fetchedAt);
      if (Number.isFinite(parsed) && parsed > lastSyncMs) {
        lastSyncMs = parsed;
        lastShowcaseSyncAt = character.showcase.fetchedAt;
      }
    }
  }

  let configurations = 0;
  for (const character of account.characters) {
    if (character.build || Object.keys(character.equipment).length > 0) configurations += 1;
    configurations += extras.loadouts.filter(
      item => item.accountId === account.id && item.characterId === character.id,
    ).length;
  }

  let artifacts = 0;
  let pendingMonaSets = 0;
  for (const item of account.artifacts) {
    if (item.inventoryId !== null) artifacts += 1;
    if (item.mona?.setIdentityPending) pendingMonaSets += 1;
  }

  const artifactIndex = new Map(account.artifacts.map(item => [item.id, item]));
  let detachedReferences = 0;
  for (const character of account.characters) {
    for (const itemId of Object.values(character.equipment)) {
      if (itemId && artifactIndex.get(itemId)?.inventoryId === null) detachedReferences += 1;
    }
  }
  for (const loadout of extras.loadouts) {
    for (const item of loadout.snapshot.artifacts) {
      if (item.inventoryId === null) detachedReferences += 1;
    }
  }
  for (const combo of extras.combinations) {
    for (const item of combo.items) {
      if (item.inventoryId === null) detachedReferences += 1;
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

function buildDehydratedEntry(record: FullAccountRecord) {
  const defs = {
    characters: {} as Record<string, unknown>,
    weapons: {} as Record<string, unknown>,
    sets: {} as Record<string, unknown>,
    mainStats: {} as Record<string, unknown>,
    reactionRules: undefined as unknown,
  };

  const refOrRaw = (
    item: { namespace?: string; id: string },
    map: Record<string, unknown>,
    tag: string,
    key: string,
  ) => {
    if (item.namespace !== 'builtin') return item;
    if (!Object.hasOwn(map, key)) map[key] = item;
    return { $ref: tag, k: key };
  };

  const dehydrateBuild = (rawBuild: Record<string, unknown>) => {
    const { character, weapon, sets, artifactMain, ...rest } = rawBuild;
    const version = String(rest.dataVersion ?? '');
    const ch = character as { namespace?: string; id: string };
    const wp = weapon as { namespace?: string; id: string } | null;
    const setList = (sets as { namespace?: string; id: string }[]) ?? [];
    if (!Object.hasOwn(defs.mainStats, version)) defs.mainStats[version] = artifactMain;
    return {
      ...rest,
      character: refOrRaw(ch, defs.characters, 'c', `${ch.id}@${version}`),
      weapon: wp ? refOrRaw(wp, defs.weapons, 'w', `${wp.id}@${version}`) : null,
      sets: setList.map(entry => refOrRaw(entry, defs.sets, 's', `${entry.id}@${version}`)),
      artifactMain: { $ref: 'm', k: version },
    };
  };

  const dehydrateAccount = (rawAccount: Record<string, unknown>) => {
    const { characters, ...accountRest } = rawAccount;
    const list = (characters as Record<string, unknown>[]) ?? [];
    return {
      ...accountRest,
      characters: list.map(entry => {
        const { build, showcase, ...chRest } = entry;
        const sc = showcase as Record<string, unknown> | undefined;
        return {
          ...chRest,
          ...(build ? { build: dehydrateBuild(build as Record<string, unknown>) } : {}),
          ...(sc
            ? {
              showcase: {
                ...sc,
                build: dehydrateBuild(sc.build as Record<string, unknown>),
              },
            }
            : {}),
        };
      }),
    };
  };

  const dehydrateProject = (rawProject: Record<string, unknown>) => {
    const { candidate, reactionRules, ...rest } = rawProject;
    const side = candidate as { actors: Record<string, unknown>[] };
    let reactionSlot: unknown;
    if (reactionRules !== undefined) {
      if (defs.reactionRules === undefined) {
        defs.reactionRules = reactionRules;
        reactionSlot = { $ref: 'r' };
      } else {
        reactionSlot = reactionRules;
      }
    }
    return {
      ...rest,
      candidate: {
        ...side,
        actors: side.actors.map(actor => {
          const { build, ...actorRest } = actor;
          return {
            ...actorRest,
            ...(build ? { build: dehydrateBuild(build as Record<string, unknown>) } : {}),
          };
        }),
      },
      ...(reactionSlot !== undefined ? { reactionRules: reactionSlot } : {}),
    };
  };

  const plain = structuredClone(record) as unknown as {
    meta: FullAccountRecord['meta'];
    account: Record<string, unknown>;
    extras: {
      loadouts: (Record<string, unknown> & { snapshot: Record<string, unknown> })[];
      combinations: unknown[];
      teams: (Record<string, unknown> & { project: Record<string, unknown> })[];
      characterFavorites: Record<string, number>;
      artifactFavorites: Record<string, number>;
      effectiveStats: Record<string, string[]>;
    };
  };
  const dehydrated = {
    meta: plain.meta,
    account: dehydrateAccount(plain.account),
    extras: {
      loadouts: plain.extras.loadouts.map(item => ({
        ...item,
        snapshot: dehydrateAccount(item.snapshot),
      })),
      combinations: plain.extras.combinations,
      teams: plain.extras.teams.map(team => ({
        ...team,
        project: dehydrateProject(team.project),
      })),
      characterFavorites: plain.extras.characterFavorites,
      artifactFavorites: plain.extras.artifactFavorites,
      effectiveStats: plain.extras.effectiveStats,
    },
  };
  const entry = {
    kind: 'vault-record' as const,
    record: dehydrated,
    defs: {
      characters: defs.characters,
      weapons: defs.weapons,
      sets: defs.sets,
      mainStats: defs.mainStats,
      ...(defs.reactionRules !== undefined ? { reactionRules: defs.reactionRules } : {}),
    },
  };
  const byteSize = estimateJsonBytes(dehydrated) + estimateJsonBytes(entry.defs);
  const profile: AccountVaultProfileIndex = {
    meta: plain.meta,
    byteSize,
    summary: summarizeRecord(record),
  };
  return { entry, profile };
}

async function ensureOrigin(page: Page, url = '/'): Promise<void> {
  const current = page.url();
  if (!current || current === 'about:blank' || !/^https?:\/\//.test(current)) {
    await page.goto(url);
  }
}

/** Read and rehydrate the currently active FullAccountRecord from IndexedDB account-vault v2. */
export async function readActiveVaultRecord(page: Page): Promise<FullAccountRecord> {
  return page.evaluate(
    ({ dbName, dbVersion }) =>
      new Promise<FullAccountRecord>((resolve, reject) => {
        const resolveRef = (slot: unknown, map: Record<string, unknown>) => {
          if (slot && typeof slot === 'object' && '$ref' in slot && 'k' in slot) {
            const key = String((slot as { k: unknown }).k);
            if (!Object.hasOwn(map, key)) {
              throw new Error(`Missing vault definition reference: ${key}`);
            }
            return map[key];
          }
          return slot;
        };
        const rehydrateBuild = (raw: Record<string, unknown>, defs: Record<string, Record<string, unknown>>) => ({
          ...raw,
          character: resolveRef(raw.character, defs.characters ?? {}),
          weapon: raw.weapon === null ? null : resolveRef(raw.weapon, defs.weapons ?? {}),
          sets: ((raw.sets as unknown[]) ?? []).map(item => resolveRef(item, defs.sets ?? {})),
          artifactMain: resolveRef(raw.artifactMain, defs.mainStats ?? {}),
        });
        const rehydrateAccount = (raw: Record<string, unknown>, defs: Record<string, Record<string, unknown>>) => ({
          ...raw,
          characters: ((raw.characters as Record<string, unknown>[]) ?? []).map(ch => ({
            ...ch,
            ...(ch.build ? { build: rehydrateBuild(ch.build as Record<string, unknown>, defs) } : {}),
            ...(ch.showcase
              ? {
                showcase: {
                  ...(ch.showcase as Record<string, unknown>),
                  build: rehydrateBuild((ch.showcase as { build: Record<string, unknown> }).build, defs),
                },
              }
              : {}),
          })),
        });
        const rehydrateProject = (raw: Record<string, unknown>, defs: Record<string, unknown>) => {
          const candidate = raw.candidate as { actors: Record<string, unknown>[] };
          const defMaps = defs as Record<string, Record<string, unknown>>;
          const rr = raw.reactionRules;
          const reactionRules = rr && typeof rr === 'object' && '$ref' in rr ? defs.reactionRules : rr;
          return {
            ...raw,
            candidate: {
              ...candidate,
              actors: candidate.actors.map(actor => ({
                ...actor,
                ...(actor.build ? { build: rehydrateBuild(actor.build as Record<string, unknown>, defMaps) } : {}),
              })),
            },
            ...(reactionRules !== undefined ? { reactionRules } : {}),
          };
        };

        const open = indexedDB.open(dbName, dbVersion);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          try {
            const tx = db.transaction(['meta', 'records'], 'readonly');
            const regReq = tx.objectStore('meta').get('registry');
            regReq.onerror = () => {
              db.close();
              reject(regReq.error);
            };
            regReq.onsuccess = () => {
              const reg = regReq.result as { activeAccountId?: string } | undefined;
              if (!reg?.activeAccountId) {
                db.close();
                reject(new Error('missing vault registry'));
                return;
              }
              const recReq = tx.objectStore('records').get(reg.activeAccountId);
              recReq.onerror = () => {
                db.close();
                reject(recReq.error);
              };
              recReq.onsuccess = () => {
                db.close();
                try {
                  const rawEntry = recReq.result as { kind?: string; record?: Record<string, unknown>; defs?: Record<string, unknown> } | undefined;
                  if (!rawEntry) {
                    reject(new Error(`missing vault record for ${reg.activeAccountId}`));
                    return;
                  }
                  if (rawEntry.kind !== 'vault-record') {
                    resolve(rawEntry as unknown as FullAccountRecord);
                    return;
                  }
                  const src = rawEntry.record as {
                    meta: FullAccountRecord['meta'];
                    account: Record<string, unknown>;
                    extras: {
                      loadouts: (Record<string, unknown> & { snapshot: Record<string, unknown> })[];
                      combinations: FullAccountRecord['extras']['combinations'];
                      teams: (Record<string, unknown> & { project: Record<string, unknown> })[];
                      characterFavorites: Record<string, number>;
                      artifactFavorites: Record<string, number>;
                      effectiveStats: FullAccountRecord['extras']['effectiveStats'];
                    };
                  };
                  const defs = (rawEntry.defs ?? {}) as Record<string, Record<string, unknown>>;
                  resolve({
                    meta: src.meta,
                    account: rehydrateAccount(src.account, defs) as LocalAccount,
                    extras: {
                      loadouts: src.extras.loadouts.map(item => ({
                        ...item,
                        snapshot: rehydrateAccount(item.snapshot, defs),
                      })) as FullAccountRecord['extras']['loadouts'],
                      combinations: src.extras.combinations,
                      teams: src.extras.teams.map(team => ({
                        ...team,
                        project: rehydrateProject(team.project, rawEntry.defs ?? {}),
                      })) as FullAccountRecord['extras']['teams'],
                      characterFavorites: src.extras.characterFavorites,
                      artifactFavorites: src.extras.artifactFavorites,
                      effectiveStats: src.extras.effectiveStats,
                    },
                  });
                } catch (err) {
                  reject(err);
                }
              };
            };
          } catch (err) {
            db.close();
            reject(err);
          }
        };
      }),
    { dbName: VAULT_DB_NAME, dbVersion: VAULT_DB_VERSION },
  );
}

/** Read the currently active LocalAccount from IndexedDB account-vault v2. */
export async function readActiveAccount(page: Page): Promise<LocalAccount> {
  return (await readActiveVaultRecord(page)).account;
}

/** Write a complete FullAccountRecord directly into IndexedDB account-vault v2 and optionally reload. */
export async function seedVaultAccount(
  page: Page,
  record: FullAccountRecord,
  options: SeedVaultOptions = {},
): Promise<void> {
  await ensureOrigin(page, options.url ?? '/');
  const { entry, profile } = buildDehydratedEntry(record);
  await page.evaluate(
    ({ dbName, dbVersion, accountId, entry: vaultEntry, profile: nextProfile, merge }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(dbName, dbVersion);
        open.onupgradeneeded = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
          if (!db.objectStoreNames.contains('records')) db.createObjectStore('records');
          if (!db.objectStoreNames.contains('axes')) db.createObjectStore('axes');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const finish = (err?: unknown) => {
            db.close();
            if (err) reject(err);
            else resolve();
          };
          const write = (profiles: AccountVaultProfileIndex[]) => {
            const tx = db.transaction(['meta', 'records'], 'readwrite');
            tx.oncomplete = () => finish();
            tx.onerror = () => finish(tx.error);
            tx.onabort = () => finish(tx.error);
            if (!merge) tx.objectStore('records').clear();
            tx.objectStore('records').put(vaultEntry, accountId);
            tx.objectStore('meta').put({ activeAccountId: accountId, profiles }, 'registry');
          };
          if (!merge) {
            write([nextProfile]);
            return;
          }
          const readTx = db.transaction(['meta'], 'readonly');
          const req = readTx.objectStore('meta').get('registry');
          req.onerror = () => finish(req.error);
          req.onsuccess = () => {
            const existing = (req.result as { profiles?: AccountVaultProfileIndex[] } | undefined)?.profiles ?? [];
            const idx = existing.findIndex(item => item.meta.id === accountId);
            const nextProfiles = idx >= 0
              ? existing.map((item, pos) => (pos === idx ? nextProfile : item))
              : [...existing, nextProfile];
            write(nextProfiles);
          };
        };
      }),
    {
      dbName: VAULT_DB_NAME,
      dbVersion: VAULT_DB_VERSION,
      accountId: record.meta.id,
      entry,
      profile,
      merge: options.merge === true,
    },
  );
  if (options.reload !== false) {
    await page.reload();
  }
}

/** Clear IndexedDB account-vault stores and localStorage for a clean browser test state. */
export async function clearBrowserState(page: Page, options: { url?: string } = {}): Promise<void> {
  await ensureOrigin(page, options.url ?? '/');
  await page.evaluate(
    ({ dbName, dbVersion }) =>
      new Promise<void>((resolve, reject) => {
        localStorage.clear();
        const open = indexedDB.open(dbName, dbVersion);
        open.onupgradeneeded = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
          if (!db.objectStoreNames.contains('records')) db.createObjectStore('records');
          if (!db.objectStoreNames.contains('axes')) db.createObjectStore('axes');
        };
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const stores = ['meta', 'records', 'axes'].filter(name => db.objectStoreNames.contains(name));
          if (!stores.length) {
            db.close();
            resolve();
            return;
          }
          const tx = db.transaction(stores, 'readwrite');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
          for (const store of stores) tx.objectStore(store).clear();
        };
      }),
    { dbName: VAULT_DB_NAME, dbVersion: VAULT_DB_VERSION },
  );
}
