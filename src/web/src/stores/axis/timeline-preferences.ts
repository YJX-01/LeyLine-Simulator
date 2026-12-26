import { projectTimingSchema, type ProjectTimingSettings } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { newAxisTiming } from '../../domain/timeline/actions/timeline-actions';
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
import {
  purgeStalePreferences,
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
} from '../../platform/local-storage';

const axisEditorPrefsKey = storageKeyFor('axis-editor-prefs');
const axisAutosaveKey = storageKeyFor('axis-autosave');
const timelineTimingKey = storageKeyFor('timeline-timing');
const timelineShortcutsKey = storageKeyFor('timeline-shortcuts');

export function readAxisEditorPrefs(): AxisEditorPrefs {
  const raw = readStorageString(axisEditorPrefsKey);
  if (!raw) return {};
  try {
    const parsed = parseAxisEditorPrefs(raw);
    if (!parsed.valid) removeStorageKey(axisEditorPrefsKey);
    return parsed.prefs;
  } catch {
    removeStorageKey(axisEditorPrefsKey);
    return {};
  }
}

export function writeAxisEditorPrefs(prefs: AxisEditorPrefs): void {
  writeStorageJson(axisEditorPrefsKey, prefs);
}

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

function readAxisAutosave(): AxisAutosaveSettings {
  const settings: AxisAutosaveSettings = { ...axisAutosaveDefaults };
  const stored = readStorageJson(axisAutosaveKey);
  if (!stored.exists || !stored.valid) return settings;
  if (!stored.value || typeof stored.value !== 'object' || Array.isArray(stored.value)) {
    removeStorageKey(axisAutosaveKey);
    return settings;
  }
  const record = stored.value as Record<string, unknown>;
  if (typeof record.enabled === 'boolean') settings.enabled = record.enabled;
  if (
    typeof record.intervalSeconds === 'number'
    && Number.isInteger(record.intervalSeconds)
    && record.intervalSeconds >= minAxisAutosaveSeconds
    && record.intervalSeconds <= maxAxisAutosaveSeconds
  ) {
    settings.intervalSeconds = record.intervalSeconds;
  }
  return settings;
}

function readTimelineTiming(): { settings: ProjectTimingSettings; hasSaved: boolean } {
  const stored = readStorageJson(timelineTimingKey);
  if (!stored.exists || !stored.valid) return { settings: newAxisTiming(), hasSaved: false };
  const parsed = projectTimingSchema.safeParse(stored.value);
  if (parsed.success) return { settings: newAxisTiming(parsed.data), hasSaved: true };
  removeStorageKey(timelineTimingKey);
  return { settings: newAxisTiming(), hasSaved: false };
}

function readTimelineShortcuts(): TimelineShortcutSettings {
  const defaults = defaultTimelineShortcutSettings();
  const stored = readStorageJson(timelineShortcutsKey);
  if (!stored.exists || !stored.valid) return defaults;
  if (!stored.value || typeof stored.value !== 'object' || Array.isArray(stored.value)) {
    removeStorageKey(timelineShortcutsKey);
    return defaults;
  }
  const record = stored.value as Record<string, unknown>;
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
  return defaults;
}

export const useTimelinePreferencesStore = defineStore('timeline-preferences', () => {
  purgeStalePreferences();
  const axisAutosave = ref<AxisAutosaveSettings>(readAxisAutosave());
  const initialTiming = readTimelineTiming();
  const timelineTiming = ref<ProjectTimingSettings>(initialTiming.settings);
  const hasSavedTimelineTiming = ref<boolean>(initialTiming.hasSaved);
  const timelineShortcuts = ref<TimelineShortcutSettings>(readTimelineShortcuts());

  watch(axisAutosave, value => writeStorageJson(axisAutosaveKey, value), { deep: true, flush: 'sync' });
  watch(timelineShortcuts, value => writeStorageJson(timelineShortcutsKey, value), { deep: true, flush: 'sync' });

  function resetAxisAutosave() {
    axisAutosave.value = { ...axisAutosaveDefaults };
  }
  function setTimelineTiming(next: ProjectTimingSettings) {
    const parsed = projectTimingSchema.parse(next);
    timelineTiming.value = newAxisTiming(parsed);
    hasSavedTimelineTiming.value = true;
    writeStorageJson(timelineTimingKey, timelineTiming.value);
  }
  function resetTimelineTiming() {
    timelineTiming.value = newAxisTiming();
    hasSavedTimelineTiming.value = false;
    removeStorageKey(timelineTimingKey);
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

  return {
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
  };
});
