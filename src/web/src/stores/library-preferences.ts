import { storageKeyFor } from '@leyline/schema/version';
import { DEFAULT_PROJECT_TIMING, projectTimingSchema, type ProjectTimingSettings } from '@leyline/schema';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';

export const libraryPageRowDefaults = {
  characters: 5,
  configurationRelaxed: 5,
  configurationCompact: 5,
  artifactRelaxed: 5,
  artifactCompact: 8,
  combinations: 5,
  teams: 5,
} as const;

export type LibraryPageRows = { -readonly [Key in keyof typeof libraryPageRowDefaults]: number };
export const maximumLibraryPageRows = 50;

export interface AxisAutosaveSettings {
  enabled: boolean;
  intervalSeconds: number;
}

export const axisAutosaveDefaults: Readonly<AxisAutosaveSettings> = {
  enabled: true,
  intervalSeconds: 300,
};
export const minAxisAutosaveSeconds = 60;
export const maxAxisAutosaveSeconds = 3600;

function readRows(): LibraryPageRows {
  const rows: LibraryPageRows = { ...libraryPageRowDefaults };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKeyFor('library-page-rows')) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return rows;
    for (const key of Object.keys(rows) as (keyof LibraryPageRows)[]) {
      const value = (saved as Record<string, unknown>)[key];
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximumLibraryPageRows) rows[key] = value;
    }
  } catch {
    // Unavailable or invalid display preferences do not affect account data.
  }
  return rows;
}

function readAxisAutosave(): AxisAutosaveSettings {
  const settings: AxisAutosaveSettings = { ...axisAutosaveDefaults };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKeyFor('axis-autosave')) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return settings;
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
    // Unavailable or invalid display preferences do not affect account data.
  }
  return settings;
}

function cloneDefaultTiming(): ProjectTimingSettings {
  return {
    ...DEFAULT_PROJECT_TIMING,
    delaysMs: { ...DEFAULT_PROJECT_TIMING.delaysMs },
  };
}

function readTimelineTiming(): { settings: ProjectTimingSettings; hasSaved: boolean } {
  try {
    const raw = localStorage.getItem(storageKeyFor('timeline-timing'));
    if (!raw) return { settings: cloneDefaultTiming(), hasSaved: false };
    const parsed = projectTimingSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { settings: parsed.data, hasSaved: true };
  } catch {
    // Unavailable or invalid local timing preferences fall back to defaults.
  }
  return { settings: cloneDefaultTiming(), hasSaved: false };
}

export const useLibraryPreferencesStore = defineStore('library-preferences', () => {
  const rows = ref<LibraryPageRows>(readRows());
  const axisAutosave = ref<AxisAutosaveSettings>(readAxisAutosave());
  const initialTiming = readTimelineTiming();
  const timelineTiming = ref<ProjectTimingSettings>(initialTiming.settings);
  const hasSavedTimelineTiming = ref<boolean>(initialTiming.hasSaved);
  watch(rows, value => {
    try { localStorage.setItem(storageKeyFor('library-page-rows'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  watch(axisAutosave, value => {
    try { localStorage.setItem(storageKeyFor('axis-autosave'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  function setTimelineTiming(next: ProjectTimingSettings) {
    const parsed = projectTimingSchema.parse(next);
    timelineTiming.value = { ...parsed, delaysMs: { ...parsed.delaysMs } };
    hasSavedTimelineTiming.value = true;
    try { localStorage.setItem(storageKeyFor('timeline-timing'), JSON.stringify(timelineTiming.value)); } catch { /* Keep the in-memory preference. */ }
  }
  function resetTimelineTiming() {
    timelineTiming.value = cloneDefaultTiming();
    hasSavedTimelineTiming.value = false;
    try { localStorage.removeItem(storageKeyFor('timeline-timing')); } catch { /* Ignore storage errors. */ }
  }
  function resetRows() { rows.value = { ...libraryPageRowDefaults }; }
  function resetAxisAutosave() { axisAutosave.value = { ...axisAutosaveDefaults }; }
  return {
    rows,
    resetRows,
    axisAutosave,
    resetAxisAutosave,
    timelineTiming,
    hasSavedTimelineTiming,
    setTimelineTiming,
    resetTimelineTiming,
  };
});
