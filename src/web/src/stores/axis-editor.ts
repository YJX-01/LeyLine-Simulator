import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type {
  EditableLayerId,
  FocusLayerId,
  TimelineClipboard,
  TimelineLayerId,
} from '../domain/workbench/timeline-nle';
import {
  clampFps,
  clampScale,
  clampTimeMs,
  DEFAULT_FPS,
  DEFAULT_SCALE_PX,
  type TimelineOrientation,
  type TimeUnit,
} from '../domain/workbench/timeline-scale';

export interface TimelineMarker {
  id: string;
  timeMs: number;
  label: string;
}

const prefsKey = storageKeyFor('axis-editor-prefs');

function readPrefs(): Partial<{
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  snapEnabled: boolean;
}> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(prefsKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      orientation: parsed.orientation === 'vertical' ? 'vertical' : 'horizontal',
      timeUnit: parsed.timeUnit === 'ms' || parsed.timeUnit === 'frame' ? parsed.timeUnit : 's',
      fps: typeof parsed.fps === 'number' ? clampFps(parsed.fps) : DEFAULT_FPS,
      snapEnabled: typeof parsed.snapEnabled === 'boolean' ? parsed.snapEnabled : true,
    };
  } catch {
    return {};
  }
}

export const useAxisEditorStore = defineStore('axis-editor', () => {
  const saved = readPrefs();

  const cursorMs = ref(0);
  const scale = ref(DEFAULT_SCALE_PX);
  const orientation = ref<TimelineOrientation>(saved.orientation ?? 'horizontal');
  const snapEnabled = ref<boolean>(saved.snapEnabled ?? true);
  const timeUnit = ref<TimeUnit>(saved.timeUnit ?? 's');
  const fps = ref<number>(saved.fps ?? DEFAULT_FPS);

  const focusLayer = ref<FocusLayerId>('action');
  const visibleLayers = ref<Record<TimelineLayerId, boolean>>({
    action: true,
    damage: true,
    buffs: false,
    energy: false,
    auras: false,
    monster: false,
    state: false,
  });
  const lockedLayers = ref<Record<EditableLayerId, boolean>>({
    action: false,
    damage: false,
    energy: false,
    state: false,
  });
  const collapsedActors = ref<Record<string, boolean>>({});

  const selectedIds = ref<string[]>([]);
  const selectedBuffBarId = ref('');
  const customDurations = ref<Record<string, number>>({});
  const markers = ref<TimelineMarker[]>([]);
  const clipboard = ref<TimelineClipboard | null>(null);

  const comboStep = ref(1);
  const pendingSmartSwitch = ref(false);
  const linkedTeamId = ref<string | undefined>();
  const statusHint = ref('');
  let syncedProjectId = '';
  const observationDrawerOpen = ref(false);
  const observationTab = ref<'combat' | 'aura' | 'heal' | 'reaction' | 'scene' | 'interval' | 'advanced'>('combat');
  const shortcutsOpen = ref(false);
  const teamPickerOpen = ref(false);
  const damagePickerOpen = ref(false);
  const buffPickerOpen = ref(false);
  const monsterEditorOpen = ref(false);
  const timingDialogOpen = ref(false);
  const dockCollapsed = ref(false);

  function savePrefs() {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(prefsKey, JSON.stringify({
        orientation: orientation.value,
        timeUnit: timeUnit.value,
        fps: fps.value,
        snapEnabled: snapEnabled.value,
      }));
    } catch { /* Ignore quota errors for UI preferences. */ }
  }

  function setCursor(ms: number) {
    cursorMs.value = clampTimeMs(ms);
  }

  function setFps(next: number) {
    fps.value = clampFps(next);
    savePrefs();
  }

  function setScale(next: number) {
    scale.value = clampScale(next);
  }

  function setTimeUnit(next: TimeUnit) {
    timeUnit.value = next;
    savePrefs();
  }

  function setOrientation(next: TimelineOrientation) {
    orientation.value = next;
    savePrefs();
  }

  function setSnapEnabled(next: boolean) {
    snapEnabled.value = next;
    savePrefs();
  }

  const focusPriority: FocusLayerId[] = ['action', 'damage', 'buffs', 'energy', 'monster', 'state'];

  function setLayerVisible(layer: TimelineLayerId, visible: boolean) {
    visibleLayers.value[layer] = visible;
    if (visible && layer !== 'auras') {
      focusLayer.value = layer;
    } else if (!visible && focusLayer.value === layer) {
      focusLayer.value = focusPriority.find(candidate => visibleLayers.value[candidate]) ?? 'action';
    }
  }

  function setFocusLayer(layer: FocusLayerId) {
    visibleLayers.value[layer] = true;
    focusLayer.value = layer;
  }

  function focusEditableLayer(layer: EditableLayerId) {
    setFocusLayer(layer);
  }

  function toggleLayerChip(layer: TimelineLayerId) {
    const next = !visibleLayers.value[layer];
    setLayerVisible(layer, next);
  }

  function toggleLayerLock(layer: EditableLayerId) {
    lockedLayers.value[layer] = !lockedLayers.value[layer];
  }

  function toggleActorCollapse(actorId: string) {
    collapsedActors.value[actorId] = !collapsedActors.value[actorId];
  }

  function setSelection(ids: string[], options?: { preserveBuffBar?: boolean }) {
    selectedIds.value = [...new Set(ids)];
    if (!options?.preserveBuffBar) {
      selectedBuffBarId.value = '';
    }
  }

  function selectBuffBar(barId: string, recordIds: string[] = []) {
    selectedBuffBarId.value = barId;
    selectedIds.value = [...new Set(recordIds)];
  }

  function clearBuffBarSelection() {
    selectedBuffBarId.value = '';
  }

  function toggleSelection(id: string, options?: { preserveBuffBar?: boolean }) {
    const next = new Set(selectedIds.value);
    if (next.has(id) && next.size > 1) next.delete(id);
    else next.add(id);
    selectedIds.value = [...next];
    if (!options?.preserveBuffBar) {
      selectedBuffBarId.value = '';
    }
  }

  function addOrJumpMarker() {
    const existing = markers.value.find(marker => Math.abs(marker.timeMs - cursorMs.value) <= 20);
    if (existing) {
      markers.value = markers.value.filter(marker => marker.id !== existing.id);
      return 'removed';
    }
    const index = markers.value.length + 1;
    markers.value = [...markers.value, {
      id: `marker-${Date.now()}-${index}`,
      timeMs: cursorMs.value,
      label: `标记 ${index}`,
    }].sort((a, b) => a.timeMs - b.timeMs);
    return 'added';
  }

  function toggleDockCollapsed() {
    dockCollapsed.value = !dockCollapsed.value;
  }

  function openObservations(tab: typeof observationTab.value = 'combat') {
    observationTab.value = tab;
    observationDrawerOpen.value = true;
  }

  function resetProjectScopedState(options?: { projectId?: string; linkedTeamId?: string; resetCursor?: boolean }) {
    if (options?.projectId !== undefined) syncedProjectId = options.projectId;
    selectedIds.value = [];
    selectedBuffBarId.value = '';
    customDurations.value = {};
    markers.value = [];
    comboStep.value = 1;
    pendingSmartSwitch.value = false;
    linkedTeamId.value = options?.linkedTeamId;
    statusHint.value = '';
    if (options?.resetCursor) cursorMs.value = 0;
  }

  function syncProject(projectId: string, options?: { linkedTeamId?: string; resetCursor?: boolean }) {
    if (syncedProjectId === projectId) return;
    resetProjectScopedState({
      projectId,
      linkedTeamId: options?.linkedTeamId,
      resetCursor: options?.resetCursor,
    });
  }

  return {
    cursorMs,
    scale,
    orientation,
    snapEnabled,
    timeUnit,
    fps,
    focusLayer,
    visibleLayers,
    lockedLayers,
    collapsedActors,
    selectedIds,
    selectedBuffBarId,
    customDurations,
    markers,
    clipboard,
    comboStep,
    pendingSmartSwitch,
    linkedTeamId,
    statusHint,
    observationDrawerOpen,
    observationTab,
    shortcutsOpen,
    teamPickerOpen,
    damagePickerOpen,
    buffPickerOpen,
    monsterEditorOpen,
    timingDialogOpen,
    dockCollapsed,
    setCursor,
    setFps,
    setScale,
    setTimeUnit,
    setOrientation,
    setSnapEnabled,
    setLayerVisible,
    setFocusLayer,
    focusEditableLayer,
    toggleLayerChip,
    toggleLayerLock,
    toggleActorCollapse,
    setSelection,
    selectBuffBar,
    clearBuffBarSelection,
    toggleSelection,
    addOrJumpMarker,
    toggleDockCollapsed,
    openObservations,
    resetProjectScopedState,
    syncProject,
  };
});
