import { projectTimingSchema, type ProjectTimingSettings } from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import {
  defaultTimelineShortcutBindings,
  defaultTimelineShortcutSettings,
  formatShortcutKeycap,
  newTimelineTiming,
  normalizeShortcutCombo,
  parseTimelineEditorPrefs,
  TIMELINE_SHORTCUT_DEF_MAP,
  TIMELINE_SHORTCUT_DEFS,
  type TimelineEditorPrefs,
  type TimelineShortcutActionId,
  type TimelineShortcutSettings,
} from '../timeline';
import {
  purgeStalePreferences,
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
} from '../../../shared/platform/local-storage';

// Legacy storage key strings ('axis-editor-prefs', 'axis-autosave') are preserved for existing browser storage compatibility.
const timelineEditorPrefsKey = storageKeyFor('axis-editor-prefs');
const timelineAutosaveKey = storageKeyFor('axis-autosave');
const timelineTimingKey = storageKeyFor('timeline-timing');
const timelineShortcutsKey = storageKeyFor('timeline-shortcuts');

export function readTimelineEditorPrefs(): TimelineEditorPrefs {
  const raw = readStorageString(timelineEditorPrefsKey);
  if (!raw) return {};
  try {
    const parsed = parseTimelineEditorPrefs(raw);
    if (!parsed.valid) removeStorageKey(timelineEditorPrefsKey);
    return parsed.prefs;
  } catch {
    removeStorageKey(timelineEditorPrefsKey);
    return {};
  }
}

export function writeTimelineEditorPrefs(prefs: TimelineEditorPrefs): void {
  writeStorageJson(timelineEditorPrefsKey, prefs);
}

export interface TimelineAutosaveSettings {
  enabled: boolean;
  intervalSeconds: number;
}

const timelineAutosaveDefaults: Readonly<TimelineAutosaveSettings> = {
  enabled: true,
  intervalSeconds: 300,
};
export const minTimelineAutosaveSeconds = 60;
export const maxTimelineAutosaveSeconds = 3600;

function readTimelineAutosave(): TimelineAutosaveSettings {
  const settings: TimelineAutosaveSettings = { ...timelineAutosaveDefaults };
  const stored = readStorageJson(timelineAutosaveKey);
  if (!stored.exists || !stored.valid) return settings;
  if (!stored.value || typeof stored.value !== 'object' || Array.isArray(stored.value)) {
    removeStorageKey(timelineAutosaveKey);
    return settings;
  }
  const record = stored.value as Record<string, unknown>;
  if (typeof record.enabled === 'boolean') settings.enabled = record.enabled;
  if (
    typeof record.intervalSeconds === 'number'
    && Number.isInteger(record.intervalSeconds)
    && record.intervalSeconds >= minTimelineAutosaveSeconds
    && record.intervalSeconds <= maxTimelineAutosaveSeconds
  ) {
    settings.intervalSeconds = record.intervalSeconds;
  }
  return settings;
}

function readTimelineTiming(): { settings: ProjectTimingSettings; hasSaved: boolean } {
  const stored = readStorageJson(timelineTimingKey);
  if (!stored.exists || !stored.valid) return { settings: newTimelineTiming(), hasSaved: false };
  const parsed = projectTimingSchema.safeParse(stored.value);
  if (parsed.success) return { settings: newTimelineTiming(parsed.data), hasSaved: true };
  removeStorageKey(timelineTimingKey);
  return { settings: newTimelineTiming(), hasSaved: false };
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
    // Migrate legacy default splitAtCursor ('S') to '\' when trimLeftAtCursor/trimRightAtCursor were introduced on '[' / ']'.
    if (
      savedBindings.trimLeftAtCursor === undefined
      && savedBindings.trimRightAtCursor === undefined
      && defaults.bindings.splitAtCursor === 'S'
    ) {
      defaults.bindings.splitAtCursor = '\\';
    }
    // Migrate legacy default togglePermanentBuffs ('B') to 'F8' when permanent buffs moved beside layer chips,
    // avoiding a silent conflict if the user already bound 'F8' to another action.
    if (
      savedBindings.openSnippets === undefined
      && defaults.bindings.togglePermanentBuffs === 'B'
      && !Object.values(defaults.bindings).includes('F8')
    ) {
      defaults.bindings.togglePermanentBuffs = 'F8';
    }
    // Avoid introducing a silent conflict if the user already bound 'I' before openSnippets was added.
    if (
      savedBindings.openSnippets === undefined
      && Object.entries(defaults.bindings).some(([id, key]) => id !== 'openSnippets' && key === 'I')
    ) {
      defaults.bindings.openSnippets = '';
    }
  }
  return defaults;
}

export const useTimelinePreferencesStore = defineStore('timeline-preferences', () => {
  purgeStalePreferences();
  const timelineAutosave = ref<TimelineAutosaveSettings>(readTimelineAutosave());
  const initialTiming = readTimelineTiming();
  const timelineTiming = ref<ProjectTimingSettings>(initialTiming.settings);
  const hasSavedTimelineTiming = ref<boolean>(initialTiming.hasSaved);
  const timelineShortcuts = ref<TimelineShortcutSettings>(readTimelineShortcuts());

  watch(timelineAutosave, value => writeStorageJson(timelineAutosaveKey, value), { deep: true, flush: 'sync' });
  watch(timelineShortcuts, value => writeStorageJson(timelineShortcutsKey, value), { deep: true, flush: 'sync' });

  function resetTimelineAutosave() {
    timelineAutosave.value = { ...timelineAutosaveDefaults };
  }
  function setTimelineTiming(next: ProjectTimingSettings) {
    const parsed = projectTimingSchema.parse(next);
    timelineTiming.value = newTimelineTiming(parsed);
    hasSavedTimelineTiming.value = true;
    writeStorageJson(timelineTimingKey, timelineTiming.value);
  }
  function resetTimelineTiming() {
    timelineTiming.value = newTimelineTiming();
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
  function enabledShortcutKeycap(actionId: TimelineShortcutActionId): string {
    return timelineShortcuts.value.enabled ? shortcutKeycap(actionId) : '';
  }
  function enabledShortcutLabel(actionId: TimelineShortcutActionId): string {
    if (!timelineShortcuts.value.enabled) return '';
    return formatShortcutKeycap(timelineShortcuts.value.bindings[actionId] ?? '');
  }
  function shortcutTitleSuffix(actionId: TimelineShortcutActionId): string {
    const label = enabledShortcutLabel(actionId);
    return label ? ` (${label})` : '';
  }

  return {
    timelineAutosave,
    resetTimelineAutosave,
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
    enabledShortcutKeycap,
    enabledShortcutLabel,
    shortcutTitleSuffix,
  };
});
