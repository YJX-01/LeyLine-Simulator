/** Semantic JSON identity: object key order is not an edit; array order is. */
export function canonicalJson(value: unknown): string;

/** Compute a deterministic synchronous content hash prefix from canonical JSON. */
export function contentHash(value: unknown): string;

/** Build a stable content table key from namespace, id, and canonical content hash. */
export function contentEntryKey(reference: { namespace: string; id: string }, value: unknown): string;
