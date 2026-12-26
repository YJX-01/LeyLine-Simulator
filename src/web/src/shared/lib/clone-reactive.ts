import { toRaw } from 'vue';

/** Deep-clone plain JSON-compatible data while recursively unwrapping Vue reactive proxies. */
export function unwrapReactivePlain<T>(value: T): T {
  const raw = toRaw(value);
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => unwrapReactivePlain(item)) as unknown as T;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (entry !== undefined) result[key] = unwrapReactivePlain(entry);
  }
  return result as T;
}
