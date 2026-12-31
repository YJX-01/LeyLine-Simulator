import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { computed, reactive, ref, watch, type Ref } from 'vue';
import {
  purgeStalePreferences,
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
  writeStorageString,
} from '../../../shared/platform/local-storage';

export const configurationSortDefaults = { key: 'rolls', direction: 'desc' } as const;
export const teamSortDefaults = { key: 'saved', direction: 'desc' } as const;

interface LibrarySortState {
  sort: string;
  direction: 'asc' | 'desc';
}

interface CharacterLibraryViewState {
  selectedId: string;
  query: string;
  elements: string[];
  weapons: string[];
  rarities: string[];
  favorites: string[];
  order: LibrarySortState;
  page: number;
}

interface InventoryFacetState {
  slots: string[];
  stats: string[];
  owners: string[];
  favorites: string[];
  sets: string[];
  substats: string[];
  subMatch: string;
  levels: string[];
}

interface InventoryLibraryViewState {
  query: string;
  facets: InventoryFacetState;
  order: LibrarySortState;
  page: number;
  pageSize: number;
}

interface ConfigurationLibraryViewState {
  roles: string[];
  query: string;
  filter: string;
  favorites: string[];
  order: LibrarySortState;
  density: 'relaxed' | 'compact';
  page: number;
}

interface CombinationLibraryViewState {
  query: string;
  referenceNames: string[];
  page: number;
}

export interface TeamLibraryViewState {
  query: string;
  members: string[];
  favorites: string[];
  order: LibrarySortState;
  page: number;
}

interface AccountLibraryViewState {
  characters: CharacterLibraryViewState;
  inventory: InventoryLibraryViewState;
  configurations: ConfigurationLibraryViewState;
  combinations: CombinationLibraryViewState;
  teams: TeamLibraryViewState;
  scroll: Record<string, number>;
}

const libraryPageRowDefaults = {
  characters: 5,
  configurationRelaxed: 5,
  configurationCompact: 5,
  artifactRelaxed: 5,
  artifactCompact: 8,
  combinations: 5,
  teams: 5,
} as const;

type InventoryDensity = 'relaxed' | 'compact';
const inventoryDensityKey = storageKeyFor('inventory-density');
const libraryPageRowsKey = storageKeyFor('library-page-rows');

function readInventoryDensity(): InventoryDensity {
  const saved = readStorageString(inventoryDensityKey);
  if (saved === 'relaxed') return 'relaxed';
  if (saved !== null && saved !== 'compact') removeStorageKey(inventoryDensityKey);
  return 'compact';
}

export type LibraryPageRows = { -readonly [Key in keyof typeof libraryPageRowDefaults]: number };
export const maximumLibraryPageRows = 50;

function createCharacterLibraryState(): CharacterLibraryViewState {
  return {
    selectedId: '',
    query: '',
    elements: [],
    weapons: [],
    rarities: [],
    favorites: [],
    order: { sort: 'release', direction: 'desc' },
    page: 1,
  };
}

function createInventoryLibraryState(): InventoryLibraryViewState {
  return {
    query: '',
    facets: {
      slots: [],
      stats: [],
      owners: [],
      favorites: [],
      sets: [],
      substats: [],
      subMatch: 'all',
      levels: [],
    },
    order: { sort: 'release', direction: 'desc' },
    page: 1,
    pageSize: 30,
  };
}

function createAccountLibraryViewState(): AccountLibraryViewState {
  return {
    characters: createCharacterLibraryState(),
    inventory: createInventoryLibraryState(),
    configurations: {
      roles: [],
      query: '',
      filter: 'all',
      favorites: [],
      order: { sort: configurationSortDefaults.key, direction: configurationSortDefaults.direction },
      density: 'compact',
      page: 1,
    },
    combinations: {
      query: '',
      referenceNames: [],
      page: 1,
    },
    teams: {
      query: '',
      members: [],
      favorites: [],
      order: { sort: teamSortDefaults.key, direction: teamSortDefaults.direction },
      page: 1,
    },
    scroll: {},
  };
}

export function bindLibraryFilter<T extends object, K extends keyof T>(
  view: { readonly value: T },
  key: K,
  detached: boolean,
  initial: T[K],
): Ref<T[K]> {
  if (detached) return ref(initial) as Ref<T[K]>;
  return computed<T[K]>({
    get: () => view.value[key],
    set: value => {
      view.value[key] = value;
    },
  });
}

function readRows(): LibraryPageRows {
  const rows: LibraryPageRows = { ...libraryPageRowDefaults };
  const stored = readStorageJson(libraryPageRowsKey);
  if (!stored.exists || !stored.valid) return rows;
  if (!stored.value || typeof stored.value !== 'object' || Array.isArray(stored.value)) {
    removeStorageKey(libraryPageRowsKey);
    return rows;
  }
  for (const key of Object.keys(rows) as (keyof LibraryPageRows)[]) {
    const value = (stored.value as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximumLibraryPageRows) {
      rows[key] = value;
    }
  }
  return rows;
}

export const useLibraryPreferencesStore = defineStore('library-preferences', () => {
  purgeStalePreferences();
  const accounts = reactive<Record<string, AccountLibraryViewState>>({});
  const rows = ref<LibraryPageRows>(readRows());
  const inventoryDensity = ref<InventoryDensity>(readInventoryDensity());

  watch(rows, value => writeStorageJson(libraryPageRowsKey, value), { deep: true, flush: 'sync' });
  watch(inventoryDensity, value => writeStorageString(inventoryDensityKey, value));

  function resetRows() {
    rows.value = { ...libraryPageRowDefaults };
  }
  function forAccount(id: string): AccountLibraryViewState {
    accounts[id] ??= createAccountLibraryViewState();
    return accounts[id];
  }
  function resetFiltersForAccount(id: string) {
    const view = forAccount(id);
    view.characters = createCharacterLibraryState();
    view.inventory = createInventoryLibraryState();
  }

  return {
    rows,
    resetRows,
    inventoryDensity,
    forAccount,
    resetFiltersForAccount,
  };
});
