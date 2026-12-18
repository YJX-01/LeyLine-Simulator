import { storageKeyFor } from '@leyline/schema/version';
import {
  defaultAnalysisPanelOrder,
  normalizeAnalysisPanelOrder,
  type AnalysisPanelId,
} from '../domain/analysis/panel-order';
import { newAxisTiming } from '../domain/timeline/actions/project-timing';
import {
  defaultTimelineShortcutBindings,
  defaultTimelineShortcutSettings,
  formatShortcutKeycap,
  normalizeShortcutCombo,
  TIMELINE_SHORTCUT_DEF_MAP,
  TIMELINE_SHORTCUT_DEFS,
  type TimelineShortcutActionId,
  type TimelineShortcutSettings,
} from '../domain/timeline/actions/timeline-shortcuts';
import { projectTimingSchema, type ProjectTimingSettings } from '@leyline/schema';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { removeInvalidStorageKey } from '../platform/local-cache-cleanup';

const libraryPageRowDefaults = {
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

const axisAutosaveDefaults: Readonly<AxisAutosaveSettings> = {
  enabled: true,
  intervalSeconds: 300,
};
export const minAxisAutosaveSeconds = 60;
export const maxAxisAutosaveSeconds = 3600;

function readRows(): LibraryPageRows {
  const rows: LibraryPageRows = { ...libraryPageRowDefaults };
  const rowsKey = storageKeyFor('library-page-rows');
  try {
    const raw = localStorage.getItem(rowsKey);
    if (raw === null) return rows;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      removeInvalidStorageKey(rowsKey);
      return rows;
    }
    for (const key of Object.keys(rows) as (keyof LibraryPageRows)[]) {
      const value = (saved as Record<string, unknown>)[key];
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximumLibraryPageRows) rows[key] = value;
    }
  } catch {
    removeInvalidStorageKey(rowsKey);
  }
  return rows;
}

function readAxisAutosave(): AxisAutosaveSettings {
  const settings: AxisAutosaveSettings = { ...axisAutosaveDefaults };
  const autosaveKey = storageKeyFor('axis-autosave');
  try {
    const raw = localStorage.getItem(autosaveKey);
    if (raw === null) return settings;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      removeInvalidStorageKey(autosaveKey);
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
    removeInvalidStorageKey(autosaveKey);
  }
  return settings;
}

function readTimelineTiming(): { settings: ProjectTimingSettings; hasSaved: boolean } {
  const timingKey = storageKeyFor('timeline-timing');
  try {
    const raw = localStorage.getItem(timingKey);
    if (!raw) return { settings: newAxisTiming(), hasSaved: false };
    const parsed = projectTimingSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { settings: newAxisTiming(parsed.data), hasSaved: true };
    removeInvalidStorageKey(timingKey);
  } catch {
    removeInvalidStorageKey(timingKey);
  }
  return { settings: newAxisTiming(), hasSaved: false };
}

function readTimelineShortcuts(): TimelineShortcutSettings {
  const defaults = defaultTimelineShortcutSettings();
  const shortcutsKey = storageKeyFor('timeline-shortcuts');
  try {
    const raw = localStorage.getItem(shortcutsKey);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as unknown;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      removeInvalidStorageKey(shortcutsKey);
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
    removeInvalidStorageKey(shortcutsKey);
  }
  return defaults;
}

function readAnalysisPanelOrder(): AnalysisPanelId[] {
  const key = storageKeyFor('analysis-panel-order');
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return defaultAnalysisPanelOrder();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      removeInvalidStorageKey(key);
      return defaultAnalysisPanelOrder();
    }
    return normalizeAnalysisPanelOrder(parsed);
  } catch {
    removeInvalidStorageKey(key);
    return defaultAnalysisPanelOrder();
  }
}

export const useLibraryPreferencesStore = defineStore('library-preferences', () => {
  const rows = ref<LibraryPageRows>(readRows());
  const axisAutosave = ref<AxisAutosaveSettings>(readAxisAutosave());
  const initialTiming = readTimelineTiming();
  const timelineTiming = ref<ProjectTimingSettings>(initialTiming.settings);
  const hasSavedTimelineTiming = ref<boolean>(initialTiming.hasSaved);
  const timelineShortcuts = ref<TimelineShortcutSettings>(readTimelineShortcuts());
  const analysisPanelOrder = ref<AnalysisPanelId[]>(readAnalysisPanelOrder());

  watch(rows, value => {
    try { localStorage.setItem(storageKeyFor('library-page-rows'), JSON.stringify(value)); } catch { /* Keep the in-memory preference. */ }
  }, { deep: true, flush: 'sync' });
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

  return {
    rows,
    resetRows,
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
  };
});
