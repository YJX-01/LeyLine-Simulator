import { storageKeyFor } from '@leyline/schema/version';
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

export const useLibraryPreferencesStore = defineStore('library-preferences', () => {
  const rows = ref<LibraryPageRows>(readRows());
  const axisAutosave = ref<AxisAutosaveSettings>(readAxisAutosave());
  watch(rows, value => {
    try { localStorage.setItem(storageKeyFor('library-page-rows'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  watch(axisAutosave, value => {
    try { localStorage.setItem(storageKeyFor('axis-autosave'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
  function resetRows() { rows.value = { ...libraryPageRowDefaults }; }
  function resetAxisAutosave() { axisAutosave.value = { ...axisAutosaveDefaults }; }
  return { rows, resetRows, axisAutosave, resetAxisAutosave };
});
