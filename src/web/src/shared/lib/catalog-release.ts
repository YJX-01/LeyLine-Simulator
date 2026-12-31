/**
 * Cached game-data loader and release-order helpers backed by catalog release metadata.
 *
 * Supplies account views with a shared catalog/artifact-main/sources bundle and stable
 * sorting rules that group multi-element identities below regular characters.
 */
import { getArtifactMain, getBuildSources, loadCatalog } from '@leyline/game-data';
import type { Build } from '@leyline/schema';
import metadata from 'virtual:leyline-display/catalog-release-metadata';

type AccountGameData = { catalog: Awaited<ReturnType<typeof loadCatalog>>; main: Build['artifactMain'] } & Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
let gameData: Promise<AccountGameData> | undefined;
/** Load and cache catalog, artifact main-stat table, and build sources; resets on rejection so retries work. */
export function loadAccountGameData(): Promise<AccountGameData> {
  gameData ??= Promise.all([loadCatalog(), getArtifactMain(), getBuildSources()])
    .then(([catalog, main, sources]) => ({ catalog, main, ...sources }))
    .catch(error => {
      gameData = undefined;
      throw error;
    });
  return gameData;
}

/**
 * Return the sort-group rank for a character ID (0 regular, 1 Traveler, 2 Manekin/Manekina).
 * Multi-element identities stay at the bottom regardless of sort direction.
 */
export function characterListGroup(id: string | undefined): number {
  const baseId = elementalForm(id)?.baseId ?? id;
  return baseId === 'manekin' || baseId === 'manekina' ? 2 : baseId === 'aether' || baseId === 'lumine' ? 1 : 0;
}
function elementalForm(id: string | undefined) {
  const match = id?.match(/^(aether|lumine|manekin|manekina)-(anemo|geo|electro|dendro|hydro|pyro|cryo)$/);
  return match ? { baseId: match[1] } : undefined;
}

type ReleaseMetadata = { name: string; version: string; gameId: number; rarity?: number };
/** Look up release metadata by exact ID, elemental-form base ID, or fallback display name. */
export function releaseMetadata(group: 'characters' | 'weapons' | 'artifacts', id?: string, name?: string): ReleaseMetadata | undefined {
  const entries = metadata[group] as Record<string, ReleaseMetadata>;
  return (id ? entries[id] ?? entries[elementalForm(id)?.baseId ?? ''] : undefined) ?? (name ? Object.values(entries).find(entry => entry.name === name) : undefined);
}
function compareReleaseVersionNewest(a?: Pick<ReleaseMetadata, 'version'>, b?: Pick<ReleaseMetadata, 'version'>): number {
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  const left = a.version.split('.').map(Number), right = b.version.split('.').map(Number);
  return right[0] - left[0] || right[1] - left[1];
}
/** Comparator ordering entries newest-first by major/minor version then `gameId`, placing missing entries last. */
export function compareReleaseNewest(a?: ReleaseMetadata, b?: ReleaseMetadata): number {
  return compareReleaseVersionNewest(a, b) || (a && b ? b.gameId - a.gameId : 0);
}
/** Order release entries in `direction`, breaking same-version ties by higher favorite before `gameId`. */
export function compareReleaseWithFavorite(
  a: Pick<ReleaseMetadata, 'version' | 'gameId'> | undefined,
  b: Pick<ReleaseMetadata, 'version' | 'gameId'> | undefined,
  direction: 'asc' | 'desc',
  favoriteA = 0,
  favoriteB = 0,
): number {
  const sign = direction === 'desc' ? 1 : -1;
  return sign * compareReleaseVersionNewest(a, b)
    || favoriteB - favoriteA
    || sign * (a && b ? b.gameId - a.gameId : 0);
}
