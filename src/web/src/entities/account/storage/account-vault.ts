import { canonicalJson } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { toRaw } from 'vue';
import type { Build, CalculationBundle, Project } from '@leyline/schema';
import type { AccountCharacter, LocalAccount } from '../model/account';
import type { FullAccountRecord } from '../model/account-bundle';
import type { AccountVaultProfileIndex } from '../model/vault-records';
import { unpackDocument } from '../../../shared/lib/content-document';

export type VaultProfileIndex = AccountVaultProfileIndex;

interface VaultRegistry {
  activeAccountId: string;
  profiles: VaultProfileIndex[];
}

type StoreName = 'meta' | 'records' | 'axes';
type VaultDefs = {
  characters: Record<string, Build['character']>;
  weapons: Record<string, NonNullable<Build['weapon']>>;
  sets: Record<string, Build['sets'][number]>;
  mainStats: Record<string, Build['artifactMain']>;
  reactionRules?: CalculationBundle;
};

const registryKey = 'registry';
const dbVersion = 2;
const calcDraftPrefix = 'calc:';

let memoryRegistry: VaultRegistry | undefined;
const memoryRecords = new Map<string, { kind: 'vault-record'; record: unknown; defs: VaultDefs }>();
const memoryAxes = new Map<string, string>();
const writtenAxesKeys = new Set<string>();
let axisHydrated = false;
let axisHydratePromise: Promise<void> | undefined;
let axisEpoch = 0;
let axisWriteQueue: Promise<void> = Promise.resolve();

export function resetMemoryVaultForTests(): void {
  memoryRegistry = undefined;
  memoryRecords.clear();
  memoryAxes.clear();
  writtenAxesKeys.clear();
  axisHydrated = false;
  axisHydratePromise = undefined;
  axisEpoch++;
  axisWriteQueue = Promise.resolve();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function enqueueAxisWrite(task: () => Promise<void>): void {
  const run = axisWriteQueue.then(task, task);
  axisWriteQueue = run.then(() => undefined, () => undefined);
}

function deepFreezeValue<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeValue(child);
  return value;
}

function stripReactive<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  const raw = toRaw(value);
  if (Array.isArray(raw)) {
    let changed = raw !== value;
    const out = raw.map(item => {
      const next = stripReactive(item);
      if (next !== item) changed = true;
      return next;
    });
    return (changed ? out : raw) as T;
  }
  let changed = raw !== value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const next = stripReactive(v);
    if (next !== v) changed = true;
    out[k] = next;
  }
  return (changed ? out : raw) as T;
}

function cloneRegistry(registry: VaultRegistry): VaultRegistry {
  return structuredClone({
    activeAccountId: registry.activeAccountId,
    profiles: registry.profiles.map(p => ({
      meta: { ...toRaw(p.meta) },
      byteSize: p.byteSize,
      summary: { ...toRaw(p.summary) },
    })),
  });
}

function sameReactionBundle(a: CalculationBundle, b: CalculationBundle): boolean {
  if (a === b) return true;
  if (
    a.sources.length !== b.sources.length
    || a.tables.length !== b.tables.length
    || a.formulas.length !== b.formulas.length
    || a.attributes.length !== b.attributes.length
    || a.effects.length !== b.effects.length
    || a.stateMachines.length !== b.stateMachines.length
    || a.aggregates.length !== b.aggregates.length
    || (a.damageFamilies?.length ?? 0) !== (b.damageFamilies?.length ?? 0)
  ) {
    return false;
  }
  return canonicalJson(a) === canonicalJson(b);
}

function dehydrateBuild(rawBuild: Build, defs: VaultDefs): unknown {
  const raw = toRaw(rawBuild);
  const refOrRaw = <T extends { namespace?: string; id: string }>(
    item: T,
    map: Record<string, T>,
    tag: string,
    key: string,
  ) => {
    const value = toRaw(item);
    if (value.namespace !== 'builtin') return stripReactive(value);
    map[key] ??= stripReactive(value);
    return { $ref: tag, k: key };
  };
  defs.mainStats[raw.dataVersion] ??= stripReactive(toRaw(raw.artifactMain));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'character') out[k] = refOrRaw(raw.character, defs.characters, 'c', `${raw.character.id}@${raw.dataVersion}`);
    else if (k === 'weapon') out[k] = raw.weapon ? refOrRaw(raw.weapon, defs.weapons, 'w', `${raw.weapon.id}@${raw.dataVersion}`) : null;
    else if (k === 'sets') out[k] = raw.sets.map(entry => refOrRaw(entry, defs.sets, 's', `${entry.id}@${raw.dataVersion}`));
    else if (k === 'artifactMain') out[k] = { $ref: 'm', k: raw.dataVersion };
    else out[k] = stripReactive(v);
  }
  return out;
}

function rehydrateBuild(raw: Record<string, unknown>, defs: VaultDefs): Build {
  const resolve = <T>(slot: unknown, map: Record<string, T>): T => {
    if (slot && typeof slot === 'object' && '$ref' in slot && 'k' in slot && typeof slot.k === 'string') {
      if (!Object.hasOwn(map, slot.k)) throw new Error(`Missing vault definition reference: ${slot.k}`);
      return map[slot.k];
    }
    return slot as T;
  };
  return {
    ...raw,
    character: resolve(raw.character, defs.characters),
    weapon: raw.weapon === null ? null : resolve(raw.weapon, defs.weapons),
    sets: (raw.sets as unknown[]).map(slot => resolve(slot, defs.sets)),
    artifactMain: resolve(raw.artifactMain, defs.mainStats),
  } as Build;
}

function dehydrateAccount(rawAccount: LocalAccount, defs: VaultDefs): unknown {
  const { characters, ...accountRest } = toRaw(rawAccount);
  return {
    ...stripReactive(accountRest),
    characters: characters.map(entry => {
      const { build, showcase, ...chRest } = toRaw(entry);
      const rawShowcase = showcase ? toRaw(showcase) : undefined;
      return {
        ...stripReactive(chRest),
        ...(build ? { build: dehydrateBuild(build, defs) } : {}),
        ...(rawShowcase
          ? {
            showcase: {
              ...stripReactive({ ...rawShowcase, build: undefined }),
              build: dehydrateBuild(rawShowcase.build, defs),
            },
          }
          : {}),
      };
    }),
  };
}

function rehydrateAccount(raw: Record<string, unknown>, defs: VaultDefs): LocalAccount {
  const characters = (raw.characters as Record<string, unknown>[]).map(ch => ({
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
  })) as AccountCharacter[];
  return { ...raw, characters } as LocalAccount;
}

function dehydrateProject(rawProject: Project, defs: VaultDefs): unknown {
  const { candidate, reactionRules, ...rest } = toRaw(rawProject);
  const { actors, ...sideRest } = toRaw(candidate);
  const dehydratedCandidate = {
    ...stripReactive(sideRest),
    actors: actors.map(actor => {
      const { build, ...actorRest } = toRaw(actor);
      return {
        ...stripReactive(actorRest),
        ...(build ? { build: dehydrateBuild(build, defs) } : {}),
      };
    }),
  };
  let reactionSlot: unknown;
  if (reactionRules) {
    const rawRules = toRaw(reactionRules);
    if (!defs.reactionRules || sameReactionBundle(defs.reactionRules, rawRules)) {
      defs.reactionRules ??= stripReactive(rawRules);
      reactionSlot = { $ref: 'r' };
    } else {
      reactionSlot = stripReactive(rawRules);
    }
  }
  return {
    ...stripReactive(rest),
    candidate: dehydratedCandidate,
    ...(reactionSlot !== undefined ? { reactionRules: reactionSlot } : {}),
  };
}

function rehydrateProject(raw: Record<string, unknown>, defs: VaultDefs): Project {
  const candidate = raw.candidate as { actors: Record<string, unknown>[] };
  const actors = candidate.actors.map(actor => ({
    ...actor,
    ...(actor.build ? { build: rehydrateBuild(actor.build as Record<string, unknown>, defs) } : {}),
  }));
  const rr = raw.reactionRules;
  let reactionRules = rr;
  if (rr && typeof rr === 'object' && '$ref' in rr) {
    if (!defs.reactionRules) throw new Error('Missing vault reactionRules reference');
    reactionRules = defs.reactionRules;
  }
  return {
    ...raw,
    candidate: { ...candidate, actors },
    ...(reactionRules !== undefined ? { reactionRules } : {}),
  } as Project;
}

const frozenByteSizeCache = new WeakMap<object, number>();
function estimateJsonBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (typeof value === 'number') return 8;
  if (typeof value === 'string') return value.length + 2;
  if (typeof value !== 'object') return 0;
  const cached = frozenByteSizeCache.get(value);
  if (cached !== undefined) return cached;
  let total = 2;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) total += estimateJsonBytes(value[i]) + (i > 0 ? 1 : 0);
  } else {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) total += k.length + 4 + estimateJsonBytes(v);
    }
  }
  if (Object.isFrozen(value)) frozenByteSizeCache.set(value, total);
  return total;
}

function dehydrateRecord(record: FullAccountRecord) {
  const defs: VaultDefs = { characters: {}, weapons: {}, sets: {}, mainStats: {} };
  const raw = toRaw(record);
  const extras = toRaw(raw.extras);
  const dehydrated = {
    meta: stripReactive(raw.meta),
    account: dehydrateAccount(raw.account, defs),
    extras: {
      loadouts: extras.loadouts.map(item => {
        const { snapshot, ...rest } = toRaw(item);
        return { ...stripReactive(rest), snapshot: dehydrateAccount(snapshot, defs) };
      }),
      combinations: stripReactive(extras.combinations),
      teams: extras.teams.map(team => {
        const { project, ...rest } = toRaw(team);
        return { ...stripReactive(rest), project: dehydrateProject(project, defs) };
      }),
      characterFavorites: stripReactive(extras.characterFavorites),
      artifactFavorites: stripReactive(extras.artifactFavorites),
      effectiveStats: stripReactive(extras.effectiveStats),
    },
  };
  return {
    entry: { kind: 'vault-record' as const, record: dehydrated, defs },
    byteSize: estimateJsonBytes(dehydrated) + estimateJsonBytes(defs),
  };
}

function rehydrateRecord(entry: unknown, cloneMutable: boolean): FullAccountRecord | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  if ((entry as { kind?: unknown }).kind !== 'vault-record') {
    try {
      const unpacked = unpackDocument('account-bundle', entry) as FullAccountRecord;
      return cloneMutable ? structuredClone(unpacked) : unpacked;
    } catch {
      return undefined;
    }
  }
  try {
    const { defs: rawDefs, record } = entry as { record: unknown; defs: VaultDefs };
    const defs = deepFreezeValue(cloneMutable ? structuredClone(rawDefs) : rawDefs);
    const src = (cloneMutable ? structuredClone(record) : record) as {
      meta: FullAccountRecord['meta'];
      account: Record<string, unknown>;
      extras: {
        loadouts: (Record<string, unknown> & { snapshot: Record<string, unknown> })[];
        combinations: FullAccountRecord['extras']['combinations'];
        teams: (Record<string, unknown> & { project: Record<string, unknown> })[];
        characterFavorites: FullAccountRecord['extras']['characterFavorites'];
        artifactFavorites: FullAccountRecord['extras']['artifactFavorites'];
        effectiveStats: FullAccountRecord['extras']['effectiveStats'];
      };
    };
    return {
      meta: src.meta,
      account: rehydrateAccount(src.account, defs),
      extras: {
        loadouts: src.extras.loadouts.map(item => ({
          ...item,
          snapshot: rehydrateAccount(item.snapshot, defs),
        })) as FullAccountRecord['extras']['loadouts'],
        combinations: src.extras.combinations,
        teams: src.extras.teams.map(team => ({
          ...team,
          project: rehydrateProject(team.project, defs),
        })) as FullAccountRecord['extras']['teams'],
        characterFavorites: src.extras.characterFavorites,
        artifactFavorites: src.extras.artifactFavorites,
        effectiveStats: src.extras.effectiveStats,
      },
    };
  } catch {
    return undefined;
  }
}

async function withDatabase<T>(action: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storageKeyFor('account-vault'), dbVersion);
    open.onupgradeneeded = () => {
      const result = open.result;
      if (!result.objectStoreNames.contains('meta')) result.createObjectStore('meta');
      if (!result.objectStoreNames.contains('records')) result.createObjectStore('records');
      if (!result.objectStoreNames.contains('axes')) result.createObjectStore('axes');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await action(db);
  } finally {
    db.close();
  }
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function writeTransaction(
  db: IDBDatabase,
  stores: StoreName[],
  update: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('账号仓库未能保存。'));
    tx.onerror = () => reject(tx.error ?? new Error('账号仓库写入失败。'));
    try {
      update(tx);
    } catch (cause) {
      tx.abort();
      reject(cause);
    }
  });
}

function isValidRegistryShape(raw: unknown): raw is VaultRegistry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Record<string, unknown>;
  return typeof candidate.activeAccountId === 'string' && Array.isArray(candidate.profiles);
}

export async function loadVaultRegistry(): Promise<VaultRegistry | undefined> {
  if (!hasIndexedDb()) return isValidRegistryShape(memoryRegistry) ? cloneRegistry(memoryRegistry) : undefined;
  try {
    const raw = await withDatabase(db => readRequest<unknown>(db.transaction('meta').objectStore('meta').get(registryKey)));
    if (raw === undefined) return undefined;
    if (!isValidRegistryShape(raw)) {
      await clearVault().catch(() => {});
      return undefined;
    }
    return cloneRegistry(raw);
  } catch {
    return undefined;
  }
}

export async function saveVaultRegistry(registry: VaultRegistry): Promise<void> {
  const plain = cloneRegistry(registry);
  if (!hasIndexedDb()) {
    memoryRegistry = plain;
    return;
  }
  await withDatabase(db => writeTransaction(db, ['meta'], tx => {
    tx.objectStore('meta').put(plain, registryKey);
  }));
}

export async function loadVaultRecord(accountId: string): Promise<FullAccountRecord | undefined> {
  if (!hasIndexedDb()) {
    const raw = memoryRecords.get(accountId);
    if (raw === undefined) return undefined;
    const restored = rehydrateRecord(raw, true);
    if (!restored) memoryRecords.delete(accountId);
    return restored;
  }
  try {
    const raw = await withDatabase(db => readRequest<unknown>(db.transaction('records').objectStore('records').get(accountId)));
    if (raw === undefined) return undefined;
    const restored = rehydrateRecord(raw, false);
    if (!restored) {
      await withDatabase(db => writeTransaction(db, ['records'], tx => {
        tx.objectStore('records').delete(accountId);
      })).catch(() => {});
    }
    return restored;
  } catch {
    return undefined;
  }
}

export async function loadAllVaultRecords(accountIds: readonly string[]): Promise<FullAccountRecord[]> {
  const loaded = await Promise.all(accountIds.map(id => loadVaultRecord(id)));
  return loaded.filter((entry): entry is FullAccountRecord => entry !== undefined);
}

export async function saveVaultBatch(
  registry: VaultRegistry,
  upserts: readonly FullAccountRecord[],
  deleteIds: readonly string[] = [],
): Promise<Map<string, number>> {
  const prepared = upserts.map(record => ({ id: record.meta.id, ...dehydrateRecord(record) }));
  const byteSizes = new Map(prepared.map(entry => [entry.id, entry.byteSize]));
  const nextRegistry = cloneRegistry(registry);
  for (const profile of nextRegistry.profiles) {
    const nextSize = byteSizes.get(profile.meta.id);
    if (nextSize !== undefined) profile.byteSize = nextSize;
  }

  if (!hasIndexedDb()) {
    for (const id of deleteIds) memoryRecords.delete(id);
    for (const item of prepared) {
      memoryRecords.set(item.id, {
        kind: 'vault-record',
        record: structuredClone(item.entry.record),
        defs: deepFreezeValue(structuredClone(item.entry.defs)),
      });
    }
    memoryRegistry = nextRegistry;
    return byteSizes;
  }

  await withDatabase(db => writeTransaction(db, ['meta', 'records'], tx => {
    const meta = tx.objectStore('meta');
    const records = tx.objectStore('records');
    for (const id of deleteIds) records.delete(id);
    for (const item of prepared) records.put(item.entry, item.id);
    meta.put(nextRegistry, registryKey);
  }));
  return byteSizes;
}

/** Atomically seed a fresh vault only when no registry exists yet, avoiding concurrent-tab overwrites. */
export async function seedVaultIfEmpty(
  registry: VaultRegistry,
  record: FullAccountRecord,
): Promise<{ seeded: boolean; byteSize: number }> {
  const prepared = dehydrateRecord(record);
  const nextRegistry = cloneRegistry(registry);
  for (const profile of nextRegistry.profiles) {
    if (profile.meta.id === record.meta.id) profile.byteSize = prepared.byteSize;
  }
  if (!hasIndexedDb()) {
    if (isValidRegistryShape(memoryRegistry) && memoryRegistry.profiles.length > 0) {
      return { seeded: false, byteSize: prepared.byteSize };
    }
    memoryRecords.set(record.meta.id, {
      kind: 'vault-record',
      record: structuredClone(prepared.entry.record),
      defs: deepFreezeValue(structuredClone(prepared.entry.defs)),
    });
    memoryRegistry = nextRegistry;
    return { seeded: true, byteSize: prepared.byteSize };
  }
  const seeded = await withDatabase(db => new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(['meta', 'records'], 'readwrite');
    let didSeed = false;
    tx.oncomplete = () => resolve(didSeed);
    tx.onabort = () => reject(tx.error ?? new Error('账号仓库未能保存。'));
    tx.onerror = () => reject(tx.error ?? new Error('账号仓库写入失败。'));
    const meta = tx.objectStore('meta');
    const check = meta.get(registryKey);
    check.onsuccess = () => {
      if (isValidRegistryShape(check.result) && check.result.profiles.length > 0) {
        didSeed = false;
        return;
      }
      didSeed = true;
      tx.objectStore('records').put(prepared.entry, record.meta.id);
      meta.put(nextRegistry, registryKey);
    };
  }));
  return { seeded, byteSize: prepared.byteSize };
}

export async function clearVault(): Promise<void> {
  memoryRegistry = undefined;
  memoryRecords.clear();
  memoryAxes.clear();
  writtenAxesKeys.clear();
  axisEpoch++;
  if (!hasIndexedDb()) return;
  await axisWriteQueue;
  await withDatabase(db => writeTransaction(db, ['meta', 'records', 'axes'], tx => {
    tx.objectStore('meta').clear();
    tx.objectStore('records').clear();
    tx.objectStore('axes').clear();
  }));
}

export function hydrateAxisRecoveries(): Promise<void> {
  if (axisHydrated) return Promise.resolve();
  if (!hasIndexedDb()) {
    axisHydrated = true;
    return Promise.resolve();
  }
  if (!axisHydratePromise) {
    const epochAtStart = axisEpoch;
    axisHydratePromise = withDatabase(async db => {
      const store = db.transaction('axes').objectStore('axes');
      const [keys, values] = await Promise.all([
        readRequest<IDBValidKey[]>(store.getAllKeys()),
        readRequest<unknown[]>(store.getAll()),
      ]);
      if (epochAtStart !== axisEpoch) return;
      keys.forEach((key, index) => {
        if (typeof key === 'string' && typeof values[index] === 'string' && !writtenAxesKeys.has(key)) {
          memoryAxes.set(key, values[index] as string);
        }
      });
    }).catch(() => {}).finally(() => {
      if (epochAtStart === axisEpoch) axisHydrated = true;
      axisHydratePromise = undefined;
    });
  }
  return axisHydratePromise;
}

function draftStoreKey(kind: 'axis' | 'calc', accountId: string): string {
  return kind === 'calc' ? `${calcDraftPrefix}${accountId}` : accountId;
}

function writeDraftKey(key: string, content: string): void {
  writtenAxesKeys.add(key);
  memoryAxes.set(key, content);
  if (!hasIndexedDb()) return;
  enqueueAxisWrite(() => withDatabase(db => writeTransaction(db, ['axes'], tx => {
    tx.objectStore('axes').put(content, key);
  })).catch(() => {}));
}

function removeDraftKey(key: string): void {
  writtenAxesKeys.add(key);
  memoryAxes.delete(key);
  if (!hasIndexedDb()) return;
  enqueueAxisWrite(() => withDatabase(db => writeTransaction(db, ['axes'], tx => {
    tx.objectStore('axes').delete(key);
  })).catch(() => {}));
}

function clearDraftKind(kind: 'axis' | 'calc'): void {
  const match = (key: string) => (kind === 'calc' ? key.startsWith(calcDraftPrefix) : !key.startsWith(calcDraftPrefix));
  for (const key of [...memoryAxes.keys()]) {
    if (!match(key)) continue;
    memoryAxes.delete(key);
    writtenAxesKeys.add(key);
  }
  if (!hasIndexedDb()) return;
  enqueueAxisWrite(() => withDatabase(async db => {
    const storeKeys = await readRequest<IDBValidKey[]>(db.transaction('axes').objectStore('axes').getAllKeys());
    const targets = storeKeys.filter((k): k is string => typeof k === 'string' && match(k));
    if (!targets.length) return;
    await writeTransaction(db, ['axes'], tx => {
      const store = tx.objectStore('axes');
      for (const key of targets) store.delete(key);
    });
  }).catch(() => {}));
}

export const getAxisRecovery = (accountId: string): string | null => memoryAxes.get(draftStoreKey('axis', accountId)) ?? null;
export const setAxisRecovery = (accountId: string, content: string): void => writeDraftKey(draftStoreKey('axis', accountId), content);
export const deleteAxisRecovery = (accountId: string): void => removeDraftKey(draftStoreKey('axis', accountId));
export const clearAxisRecoveries = (): void => clearDraftKind('axis');

export const getCalculatorDraft = (accountId: string): string | null => memoryAxes.get(draftStoreKey('calc', accountId)) ?? null;
export const setCalculatorDraft = (accountId: string, content: string): void => writeDraftKey(draftStoreKey('calc', accountId), content);
export const deleteCalculatorDraft = (accountId: string): void => removeDraftKey(draftStoreKey('calc', accountId));
export const clearCalculatorDrafts = (): void => clearDraftKind('calc');
