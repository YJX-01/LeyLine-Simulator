import type {
  AnalysisTargetSpec,
  ArtifactPoolEntry,
  ArtifactPoolFilter,
} from '@leyline/engine';
import type {
  AccountArtifact,
  DamageCalculatorDocument,
} from '@leyline/schema';

/** Structural inventory filter accepted from feature layers without importing feature types. */
interface PoolFilterInput {
  minLevel?: number;
  fiveStarOnly?: boolean;
  excludeEquippedByOthers?: boolean;
  favoritesOnly?: boolean;
  mainStats?: ArtifactPoolFilter['mainStats'];
}

/** Convert an account artifact into an engine pool entry, skipping pending Mona or incomplete records. */
export function toArtifactPoolEntry(item: AccountArtifact): ArtifactPoolEntry | null {
  if (item.mona?.setIdentityPending || !item.real) return null;
  return { id: item.id, artifact: item.real };
}

/** Deduplicate eligible account artifacts into engine pool entries alongside an ID lookup map. */
export function toEligibleArtifactPool(inventory: readonly AccountArtifact[]): {
  entries: ArtifactPoolEntry[];
  itemById: Map<string, AccountArtifact>;
} {
  const entries: ArtifactPoolEntry[] = [];
  const itemById = new Map<string, AccountArtifact>();
  for (const item of inventory) {
    if (itemById.has(item.id)) continue;
    const entry = toArtifactPoolEntry(item);
    if (!entry) continue;
    itemById.set(item.id, item);
    entries.push(entry);
  }
  return { entries, itemById };
}

/** Map feature inventory filter flags and ID lists to the engine `ArtifactPoolFilter` contract. */
export function toArtifactPoolFilter(
  filter: PoolFilterInput | undefined,
  equippedByOthersIds?: readonly string[],
  favoriteIds?: readonly string[],
): ArtifactPoolFilter | undefined {
  if (!filter) return undefined;
  return {
    ...(filter.minLevel !== undefined ? { minLevel: filter.minLevel } : {}),
    ...(filter.fiveStarOnly !== undefined ? { fiveStarOnly: filter.fiveStarOnly } : {}),
    ...(filter.excludeEquippedByOthers ? { excludeIds: new Set(equippedByOthersIds ?? []) } : {}),
    ...(filter.favoritesOnly ? { includeIds: new Set(favoriteIds ?? []) } : {}),
    ...(filter.mainStats ? { mainStats: filter.mainStats } : {}),
  };
}

/** Resolve a calculator document, analysis target spec, and optional actor override into a normalized `AnalysisTargetSpec`. */
export function resolveAnalysisTargetSpec(input: {
  document?: DamageCalculatorDocument;
  target?: AnalysisTargetSpec;
  actorId?: string;
}): AnalysisTargetSpec | null {
  if (input.target?.source === 'timeline') {
    if (!input.target.project || !input.target.recordIds.length) return null;
    const actorId = input.actorId ?? input.target.actorId;
    return {
      source: 'timeline',
      project: input.target.project,
      recordIds: input.target.recordIds,
      ...(actorId ? { actorId } : {}),
      ...(input.target.baseline ? { baseline: input.target.baseline } : {}),
    };
  }
  const project = input.document?.project ?? input.target?.project;
  const recordId = input.document?.recordId || input.target?.recordIds[0];
  if (!project || !recordId) return null;
  const actorId = input.actorId ?? input.document?.actorId ?? input.target?.actorId;
  const baseline = input.document?.baseline ?? input.target?.baseline;
  return {
    source: 'calculator',
    project,
    recordIds: [recordId],
    ...(actorId ? { actorId } : {}),
    ...(baseline ? { baseline } : {}),
  };
}
