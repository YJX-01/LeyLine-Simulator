import { APP_VERSION } from '@leyline/schema/version';

const LEYLINE_PREFIX = 'leyline-';

/**
 * 判断一个 localStorage 键或 IndexedDB 库名是否属于当前版本（或非 LeyLine 管理的键）。
 * 匹配规则：
 * - `leyline-<domain>-<version>`
 * - `leyline-<domain>-<version>-previous`
 * - `leyline-<domain>-<version>:<accountId>`
 */
export function isCurrentVersionStorageKey(key: string, version = APP_VERSION): boolean {
  if (!key.startsWith(LEYLINE_PREFIX)) return true;
  const suffix = `-${version}`;
  if (key.endsWith(suffix)) return true;
  if (key.endsWith(`${suffix}-previous`)) return true;
  if (key.includes(`${suffix}:`)) return true;
  return false;
}

/** 清理 localStorage 中属于旧版本（非当前 APP_VERSION）的 `leyline-*` 缓存键。 */
export function purgeStaleLocalStorage(
  storage: Pick<Storage, 'length' | 'key' | 'removeItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage,
  version = APP_VERSION,
): string[] {
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function' || typeof storage.removeItem !== 'function') {
    return [];
  }
  const staleKeys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && key.startsWith(LEYLINE_PREFIX) && !isCurrentVersionStorageKey(key, version)) {
        staleKeys.push(key);
      }
    }
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const key of staleKeys) {
    try {
      storage.removeItem(key);
      removed.push(key);
    } catch {
      /* 忽略单个键清理失败，避免阻塞应用启动。 */
    }
  }
  return removed;
}

/** 清理浏览器 IndexedDB 中属于旧版本的 `leyline-*` 数据库。 */
export async function purgeStaleIndexedDatabases(version = APP_VERSION): Promise<string[]> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function' || typeof indexedDB.deleteDatabase !== 'function') {
    return [];
  }
  let databases: IDBDatabaseInfo[];
  try {
    databases = await indexedDB.databases();
  } catch {
    return [];
  }
  const staleNames = databases
    .map(entry => entry.name)
    .filter((name): name is string => typeof name === 'string' && name.startsWith(LEYLINE_PREFIX) && !isCurrentVersionStorageKey(name, version));
  const removed: string[] = [];
  await Promise.all(staleNames.map(name => new Promise<void>(resolve => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => { removed.push(name); resolve(); };
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  })));
  return removed;
}

/** 安全删除单个失效的 localStorage 缓存键。 */
export function removeInvalidStorageKey(
  storageKey: string,
  storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage,
): void {
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(storageKey);
  } catch {
    /* 忽略清理异常，确保默认状态始终可用。 */
  }
}

/** 启动时执行：同步清理旧版本 localStorage 键，并异步清理旧版本 IndexedDB 库。 */
export function purgeStaleLocalCaches(version = APP_VERSION): {
  localStorageKeys: string[];
  indexedDbCleanup: Promise<string[]>;
} {
  const localStorageKeys = purgeStaleLocalStorage(undefined, version);
  const indexedDbCleanup = purgeStaleIndexedDatabases(version).catch(() => []);
  return { localStorageKeys, indexedDbCleanup };
}
