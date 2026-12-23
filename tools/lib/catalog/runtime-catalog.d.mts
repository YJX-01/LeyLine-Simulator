import type {
  ArtifactSetDefinition,
  CalculationBundle,
  CharacterActionsDefinition,
  CharacterDefinition,
  WeaponDefinition,
} from '@leyline/schema';
import type { CatalogInventory } from './catalog-data.mjs';

interface Entities {
  characters: CharacterDefinition;
  weapons: WeaponDefinition;
  sets: ArtifactSetDefinition;
  actions: CharacterActionsDefinition;
}

export interface RuntimeCatalogLoader {
  load(modulePath?: string): Promise<unknown>;
  loadMany(modulePaths: readonly string[]): Promise<unknown[]>;
}

export interface RuntimeCatalogOptions {
  loader?: RuntimeCatalogLoader;
}

export function createRuntimeCatalog(
  selection?: Omit<CatalogInventory, 'dataVersion'>,
  options?: RuntimeCatalogOptions,
): Promise<{
  inventory: CatalogInventory;
  library: CalculationBundle;
  get<G extends keyof Entities>(group: G, id: string): Promise<Entities[G]>;
  own<G extends keyof Entities>(group: G, id: string): Entities[G] | undefined;
  schemas: typeof import('@leyline/schema');
  engine: typeof import('@leyline/engine');
}>;
