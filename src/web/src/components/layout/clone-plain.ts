import { toRaw } from 'vue';

/** Deep-clone plain JSON-compatible data while unwrapping nested Vue reactive proxies. */
export function clonePlain<T>(value: T): T {
  const raw = toRaw(value);
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => clonePlain(item)) as unknown as T;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (entry !== undefined) result[key] = clonePlain(entry);
  }
  return result as T;
}
