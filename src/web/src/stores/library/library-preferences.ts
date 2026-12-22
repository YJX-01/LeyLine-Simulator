import { storageKeyFor } from '@leyline/schema/version';
import {
  defaultAnalysisPanelOrder,
  normalizeAnalysisPanelOrder,
  type AnalysisPanelId,
} from '../../domain/analysis/panel-order';
import { newAxisTiming } from '../../domain/timeline/actions/project-timing';
import { parseAxisEditorPrefs, type AxisEditorPrefs } from '../../domain/timeline/editing/editor-state';
import {
  defaultTimelineShortcutBindings,
  defaultTimelineShortcutSettings,
  formatShortcutKeycap,
  normalizeShortcutCombo,
  TIMELINE_SHORTCUT_DEF_MAP,
  TIMELINE_SHORTCUT_DEFS,
  type TimelineShortcutActionId,
  type TimelineShortcutSettings,
} from '../../domain/timeline/actions/timeline-shortcuts';
import { projectTimingSchema, type ProjectTimingSettings } from '@leyline/schema';
import { defineStore } from 'pinia';
import { computed, reactive, ref, watch, type Ref } from 'vue';
import { purgeStaleLocalStorage, removeInvalidStorageKey } from '../../platform/local-cache-cleanup';

function browserStorage(): Storage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage;
}

function dropInvalidPreferenceKey(key: string): void {
  removeInvalidStorageKey(key, browserStorage());
}

const axisEditorPrefsKey = storageKeyFor('axis-editor-prefs');

export function readAxisEditorPrefs(): AxisEditorPrefs {
  try {
    const storage = browserStorage();
    if (!storage) return {};
    const raw = storage.getItem(axisEditorPrefsKey);
    if (!raw) return {};
    const parsed = parseAxisEditorPrefs(raw);
    if (!parsed.valid) dropInvalidPreferenceKey(axisEditorPrefsKey);
    return parsed.prefs;
  } catch {
    dropInvalidPreferenceKey(axisEditorPrefsKey);
    return {};
  }
}

export function writeAxisEditorPrefs(prefs: AxisEditorPrefs): void {
  try {
    browserStorage()?.setItem(axisEditorPrefsKey, JSON.stringify(prefs));
  } catch {
    /* Ignore quota errors for UI preferences. */
  }
}

export const configurationSortDefaults = { key: 'rolls', direction: 'desc' } as const;
export const teamSortDefaults = { key: 'saved', direction: 'asc' } as const;

export interface LibraryFilterAccountState {
  selectedCharacterId: string;
  characterQuery: string;
  characterElement: string[];
  characterWeapon: string[];
  characterRarity: string[];
  characterFavoriteFilter: string[];
  characterSort: string;
  characterSortDirection: 'asc' | 'desc';
  inventoryQuery: string;
  inventorySlot: string[];
  inventoryStat: string[];
  inventoryOwner: string[];
  inventoryFavoriteFilter: string[];
  inventoryPage: number;
  inventoryPageSize: number;
  inventorySet: string[];
  inventorySubstat: string[];
  inventorySubMatch: string;
  inventoryLevel: string[];
  inventorySort: string;
  inventorySortDirection: 'asc' | 'desc';
}

export interface LibraryViewAccountState extends LibraryFilterAccountState {
  characterId: string;
  characterOffset: number;
  query: string;
  combinationOffset: number;
  configurationQuery: string;
  configurationOffset: number;
  configurationFilter: string;
  configurationSort: string;
  configurationDirection: 'asc' | 'desc';
  configurationDensity: 'relaxed' | 'compact';
  configurationFavorites: string[];
  teamQuery: string;
  teamOffset: number;
  teamMember: string;
  teamFavorites: string[];
  teamSort: string;
  teamDirection: 'asc' | 'desc';
  expandedConfigurations: string[];
  expandedCombinations: string[];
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

function readInventoryDensity(): InventoryDensity {
  try {
    const saved = browserStorage()?.getItem(inventoryDensityKey) ?? null;
    if (saved === 'relaxed') return 'relaxed';
    if (saved !== null && saved !== 'compact') dropInvalidPreferenceKey(inventoryDensityKey);
  } catch {
    dropInvalidPreferenceKey(inventoryDensityKey);
  }
  return 'compact';
}

export type LibraryPageRows = { -readonly [Key in keyof typeof libraryPageRowDefaults]: number };
export const maximumLibraryPageRows = 50;

export interface AxisAutosaveSettings {
  enabled: boolean;
  intervalSeconds: number;
}

const axisAutosaveDefaults: Readonly<AxisAutosaveSettings> = {
  enabled: true,
  intervalSeconds: 300,
};
export const minAxisAutosaveSeconds = 60;
export const maxAxisAutosaveSeconds = 3600;

function createLibraryFilterState(): LibraryFilterAccountState {
  return {
    selectedCharacterId: '',
    characterQuery: '',
    characterElement: [],
    characterWeapon: [],
    characterRarity: [],
    characterFavoriteFilter: [],
    characterSort: 'release',
    characterSortDirection: 'desc',
    inventoryQuery: '',
    inventorySlot: [],
    inventoryStat: [],
    inventoryOwner: [],
    inventoryFavoriteFilter: [],
    inventoryPage: 1,
    inventoryPageSize: 30,
    inventorySet: [],
    inventorySubstat: [],
    inventorySubMatch: 'all',
    inventoryLevel: [],
    inventorySort: 'release',
    inventorySortDirection: 'desc',
  };
}

export function bindLibraryFilter<K extends keyof LibraryFilterAccountState>(
  view: { readonly value: LibraryFilterAccountState },
  key: K,
  pick: boolean,
  initial: LibraryFilterAccountState[K],
): Ref<LibraryFilterAccountState[K]> {
  if (pick) return ref(initial) as Ref<LibraryFilterAccountState[K]>;
  return computed<LibraryFilterAccountState[K]>({
    get: () => view.value[key],
    set: value => { view.value[key] = value; },
  });
}

function readRows(): LibraryPageRows {
  const rows: LibraryPageRows = { ...libraryPageRowDefaults };
  const rowsKey = storageKeyFor('library-page-rows');
  try {
    const raw = browserStorage()?.getItem(rowsKey) ?? null;
    if (raw === null) return rows;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      dropInvalidPreferenceKey(rowsKey);
      return rows;
    }
    for (const key of Object.keys(rows) as (keyof LibraryPageRows)[]) {
      const value = (saved as Record<string, unknown>)[key];
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximumLibraryPageRows) rows[key] = value;
    }
  } catch {
    dropInvalidPreferenceKey(rowsKey);
  }
  return rows;
}

function readAxisAutosave(): AxisAutosaveSettings {
  const settings: AxisAutosaveSettings = { ...axisAutosaveDefaults };
  const autosaveKey = storageKeyFor('axis-autosave');
  try {
    const raw = browserStorage()?.getItem(autosaveKey) ?? null;
    if (raw === null) return settings;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      dropInvalidPreferenceKey(autosaveKey);
      return settings;
    }
    const record = saved as Record<string, unknown>;
    if (typeof record.enabled === 'boolean') settings.enabled = record.enabled;
    if (
      typeof record.intervalSeconds === 'number'
      && Number.isInteger(record.intervalSeconds)
      && record.intervalSeconds >= minAxisAutosaveSeconds
      && record.intervalSeconds <= maxAxisAutosaveSeconds
    ) {
      settings.intervalSeconds = record.intervalSeconds;
    }
  } catch {
    dropInvalidPreferenceKey(autosaveKey);
  }
  return settings;
}

function readTimelineTiming(): { settings: ProjectTimingSettings; hasSaved: boolean } {
  const timingKey = storageKeyFor('timeline-timing');
  try {
    const raw = browserStorage()?.getItem(timingKey);
    if (!raw) return { settings: newAxisTiming(), hasSaved: false };
    const parsed = projectTimingSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { settings: newAxisTiming(parsed.data), hasSaved: true };
    dropInvalidPreferenceKey(timingKey);
  } catch {
    dropInvalidPreferenceKey(timingKey);
  }
  return { settings: newAxisTiming(), hasSaved: false };
}

function readTimelineShortcuts(): TimelineShortcutSettings {
  const defaults = defaultTimelineShortcutSettings();
  const shortcutsKey = storageKeyFor('timeline-shortcuts');
  try {
    const raw = browserStorage()?.getItem(shortcutsKey);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as unknown;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      dropInvalidPreferenceKey(shortcutsKey);
      return defaults;
    }
    const record = saved as Record<string, unknown>;
    if (typeof record.enabled === 'boolean') defaults.enabled = record.enabled;
    if (typeof record.showBadges === 'boolean') defaults.showBadges = record.showBadges;
    if (record.bindings && typeof record.bindings === 'object' && !Array.isArray(record.bindings)) {
      const savedBindings = record.bindings as Record<string, unknown>;
      for (const def of TIMELINE_SHORTCUT_DEFS) {
        const value = savedBindings[def.id];
        if (typeof value === 'string') {
          defaults.bindings[def.id] = value === '' ? '' : (normalizeShortcutCombo(value) || def.defaultKey);
        }
      }
      // Migrate legacy default fitScale ('F') to 'L' when toggleInspectorCollapse was introduced on 'F'.
      if (savedBindings.toggleInspectorCollapse === undefined && defaults.bindings.fitScale === 'F') {
        defaults.bindings.fitScale = 'L';
      }
    }
  } catch {
    dropInvalidPreferenceKey(shortcutsKey);
  }
  return defaults;
}

function readAnalysisPanelOrder(): AnalysisPanelId[] {
  const key = storageKeyFor('analysis-panel-order');
  try {
    const raw = browserStorage()?.getItem(key) ?? null;
    if (raw === null) return defaultAnalysisPanelOrder();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      dropInvalidPreferenceKey(key);
      return defaultAnalysisPanelOrder();
    }
    return normalizeAnalysisPanelOrder(parsed);
  } catch {
    dropInvalidPreferenceKey(key);
    return defaultAnalysisPanelOrder();
  }
}

export const useLibraryPreferencesStore = defineStore('library-preferences', () => {
  purgeStaleLocalStorage(browserStorage());
  const accounts = reactive<Record<string, LibraryViewAccountState>>({});
  const rows = ref<LibraryPageRows>(readRows());
  const inventoryDensity = ref<InventoryDensity>(readInventoryDensity());
  const axisAutosave = ref<AxisAutosaveSettings>(readAxisAutosave());
  const initialTiming = readTimelineTiming();
  const timelineTiming = ref<ProjectTimingSettings>(initialTiming.settings);
  const hasSavedTimelineTiming = ref<boolean>(initialTiming.hasSaved);
  const timelineShortcuts = ref<TimelineShortcutSettings>(readTimelineShortcuts());
  const analysisPanelOrder = ref<AnalysisPanelId[]>(readAnalysisPanelOrder());

  watch(rows, value => {
    try { localStorage.setItem(storageKeyFor('library-page-rows'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  watch(inventoryDensity, value => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(inventoryDensityKey, value);
    } catch { /* Display preferences never block editing. */ }
  });
  watch(axisAutosave, value => {
    try { localStorage.setItem(storageKeyFor('axis-autosave'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  watch(timelineShortcuts, value => {
    try { localStorage.setItem(storageKeyFor('timeline-shortcuts'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  watch(analysisPanelOrder, value => {
    try { localStorage.setItem(storageKeyFor('analysis-panel-order'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { flush: 'sync' });

  function setTimelineTiming(next: ProjectTimingSettings) {
    const parsed = projectTimingSchema.parse(next);
    timelineTiming.value = newAxisTiming(parsed);
    hasSavedTimelineTiming.value = true;
    try { localStorage.setItem(storageKeyFor('timeline-timing'), JSON.stringify(timelineTiming.value)); } catch { /* Keep the in-memory preference. */ }
  }
  function resetTimelineTiming() {
    timelineTiming.value = newAxisTiming();
    hasSavedTimelineTiming.value = false;
    try { localStorage.removeItem(storageKeyFor('timeline-timing')); } catch { /* Ignore storage errors. */ }
  }
  function setTimelineShortcut(actionId: TimelineShortcutActionId, combo: string) {
    timelineShortcuts.value.bindings[actionId] = combo === '' ? '' : normalizeShortcutCombo(combo);
  }
  function resetTimelineShortcut(actionId: TimelineShortcutActionId) {
    timelineShortcuts.value.bindings[actionId] = TIMELINE_SHORTCUT_DEF_MAP[actionId].defaultKey;
  }
  function resetTimelineShortcuts() {
    timelineShortcuts.value = defaultTimelineShortcutSettings();
  }
  function resetTimelineShortcutBindings() {
    timelineShortcuts.value.bindings = defaultTimelineShortcutBindings();
  }
  function shortcutKeycap(actionId: TimelineShortcutActionId): string {
    if (!timelineShortcuts.value.showBadges) return '';
    return formatShortcutKeycap(timelineShortcuts.value.bindings[actionId] ?? '');
  }
  function resetRows() { rows.value = { ...libraryPageRowDefaults }; }
  function resetAxisAutosave() { axisAutosave.value = { ...axisAutosaveDefaults }; }
  function setAnalysisPanelOrder(next: readonly AnalysisPanelId[]) {
    analysisPanelOrder.value = normalizeAnalysisPanelOrder(next);
  }
  function resetAnalysisPanelOrder() {
    analysisPanelOrder.value = defaultAnalysisPanelOrder();
  }
  function forAccount(id: string) {
    accounts[id] ??= {
      ...createLibraryFilterState(),
      characterId: '', characterOffset: 0, query: '', combinationOffset: 0,
      configurationQuery: '', configurationOffset: 0, configurationFilter: 'all', configurationFavorites: [],
      configurationSort: configurationSortDefaults.key, configurationDirection: configurationSortDefaults.direction, configurationDensity: 'compact',
      teamQuery: '', teamOffset: 0, teamMember: '', teamFavorites: [], teamSort: teamSortDefaults.key, teamDirection: teamSortDefaults.direction,
      expandedConfigurations: [], expandedCombinations: [], scroll: {},
    };
    return accounts[id];
  }
  function resetFiltersForAccount(id: string) {
    Object.assign(forAccount(id), createLibraryFilterState());
  }

  return {
    rows,
    resetRows,
    inventoryDensity,
    axisAutosave,
    resetAxisAutosave,
    timelineTiming,
    hasSavedTimelineTiming,
    setTimelineTiming,
    resetTimelineTiming,
    timelineShortcuts,
    setTimelineShortcut,
    resetTimelineShortcut,
    resetTimelineShortcuts,
    resetTimelineShortcutBindings,
    shortcutKeycap,
    analysisPanelOrder,
    setAnalysisPanelOrder,
    resetAnalysisPanelOrder,
    forAccount,
    resetFiltersForAccount,
  };
});
