/** Reorder top-level and structured metadata keys into a deterministic canonical order. */
export function formatMetadata<T extends Record<string, unknown>>(group: 'characters' | 'weapons' | 'sets', raw: T): T;
