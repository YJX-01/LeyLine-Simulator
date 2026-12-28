/**
 * Reactive-proxy unwrapper for crossing structured-clone / domain boundaries.
 *
 * Sole `shared/lib/` module permitted to import `vue` (`toRaw`), enforced by
 * `PURE_TS_ALLOW_VUE_PATH` in `tools/lib/checks/web-gates.mjs` and `check-architecture.mjs`.
 * Strips Vue `Proxy` wrappers before handing plain objects to Web Workers or `@leyline/engine`.
 */
import { toRaw } from 'vue';

/** Deep-clone plain JSON-compatible data while recursively unwrapping Vue reactive proxies; omits `undefined` keys. */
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
