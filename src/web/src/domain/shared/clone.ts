/**
 * Fast deep clone for JSON-plain domain objects (Project, TimelineBuff, TimelineClipboard, etc.)
 * that also safely unwraps Vue reactive proxies without JSON serialization.
 * Contract: inputs must be plain JSON-compatible values (primitives, plain objects, arrays);
 * special runtime objects (Date, Map, Set, RegExp) are not supported.
 */
export function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => clonePlain(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = clonePlain(entry);
  }
  return out as T;
}
