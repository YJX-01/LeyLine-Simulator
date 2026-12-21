import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { removeInvalidStorageKey } from '../../platform/local-cache-cleanup';
import type {
  EditableLayerId,
  FocusLayerId,
  TimelineClipboard,
  TimelineLayerId,
} from '../../domain/timeline';
import {
  clampFps,
  clampScale,
  clampTimeMs,
  DEFAULT_FPS,
  DEFAULT_SCALE_PX,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/timeline';

export interface TimelineMarker {
  id: string;
  timeMs: number;
  label: string;
}

export interface TimelineTimeRange {
  startMs: number;
  endMs: number;
}

export interface AxisEditorSessionSnapshot {
  cursorMs: number;
  scale: number;
  collapsedActors: Record<string, boolean>;
  selectedIds: string[];
  selectedBuffBarId: string;
  selectedStateItemId?: string;
  timeRange?: TimelineTimeRange | null;
  customDurations: Record<string, number>;
  markers: TimelineMarker[];
  clipboard: TimelineClipboard | null;
  comboStep: number;
  actorStances?: Record<string, string | null>;
  pendingSmartSwitch: boolean;
  linkedTeamId?: string;
  statusHint: string;
  syncedProjectId: string;
}

export interface FloatingPanelPosition {
  x: number;
  y: number;
}

export const INPUT_MODE_ORDER: readonly FocusLayerId[] = ['action', 'damage', 'buffs', 'energy', 'monster', 'state'];
export const DEFAULT_CYCLE_INPUT_MODES: readonly FocusLayerId[] = ['action', 'damage', 'buffs'];

const VALID_FOCUS_LAYERS = new Set<string>(INPUT_MODE_ORDER);

const prefsKey = storageKeyFor('axis-editor-prefs');

function parseCycleInputModes(raw: unknown): FocusLayerId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  const picked = new Set<FocusLayerId>();
  for (const item of raw) {
    if (typeof item === 'string' && VALID_FOCUS_LAYERS.has(item)) {
      picked.add(item as FocusLayerId);
    }
  }
  if (picked.size === 0) return undefined;
  return INPUT_MODE_ORDER.filter(layer => picked.has(layer));
}

function parseSavedPosition(raw: unknown): FloatingPanelPosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.x !== 'number' || typeof record.y !== 'number') return null;
  if (!Number.isFinite(record.x) || !Number.isFinite(record.y)) return null;
  return { x: Math.round(record.x), y: Math.round(record.y) };
}

function readPrefs(): Partial<{
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  inspectorPosition: FloatingPanelPosition | null;
  cycleInputModes: FocusLayerId[];
}> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(prefsKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      removeInvalidStorageKey(prefsKey);
      return {};
    }
    const record = parsed as Record<string, unknown>;
    return {
      orientation: record.orientation === 'vertical' ? 'vertical' : 'horizontal',
      timeUnit: record.timeUnit === 'ms' || record.timeUnit === 'frame' ? record.timeUnit : 's',
      fps: typeof record.fps === 'number' ? clampFps(record.fps) : DEFAULT_FPS,
      inspectorPosition: parseSavedPosition(record.inspectorPosition),
      cycleInputModes: parseCycleInputModes(record.cycleInputModes),
    };
  } catch {
    removeInvalidStorageKey(prefsKey);
    return {};
  }
}

export const useAxisEditorStore = defineStore('axis-editor', () => {
  const saved = readPrefs();

  const cursorMs = ref(0);
  const scale = ref(DEFAULT_SCALE_PX);
  const orientation = ref<TimelineOrientation>(saved.orientation ?? 'horizontal');
  const showPermanentBuffs = ref<boolean>(false);
  const timeUnit = ref<TimeUnit>(saved.timeUnit ?? 's');
  const fps = ref<number>(saved.fps ?? DEFAULT_FPS);

  const focusLayer = ref<FocusLayerId>('action');
  const focusGlobalBuffs = ref(false);
  const cycleInputModes = ref<FocusLayerId[]>(saved.cycleInputModes ?? [...DEFAULT_CYCLE_INPUT_MODES]);
  const visibleLayers = ref<Record<TimelineLayerId, boolean>>({
    action: true,
    damage: true,
    buffs: true,
    energy: false,
    auras: false,
    monster: false,
    state: false,
  });
  const lockedLayers = ref<Record<EditableLayerId, boolean>>({
    action: false,
    damage: false,
    buffs: false,
    energy: false,
    state: false,
  });
  const collapsedActors = ref<Record<string, boolean>>({});

  const selectedIds = ref<string[]>([]);
  const selectedBuffBarId = ref('');
  const selectedStateItemId = ref('');
  const timeRange = ref<TimelineTimeRange | null>(null);
  const customDurations = ref<Record<string, number>>({});
  const markers = ref<TimelineMarker[]>([]);
  const clipboard = ref<TimelineClipboard | null>(null);

  const comboStep = ref(1);
  const actorStances = ref<Record<string, string | null>>({});
  const pendingSmartSwitch = ref(false);
  const linkedTeamId = ref<string | undefined>();
  const statusHint = ref('');
  let syncedProjectId = '';
  const stateOverrideDialogOpen = ref(false);
  const stateOverrideDialogStartMs = ref<number | undefined>(undefined);
  const stateOverrideDialogActorId = ref<string | undefined>(undefined);
  const settingsOpen = ref(false);
  const settingsTab = ref<'delay' | 'shortcuts'>('delay');
  const teamPickerOpen = ref(false);
  const damagePickerOpen = ref(false);
  const buffPickerOpen = ref(false);
  const monsterEditorOpen = ref(false);
  const dockCollapsed = ref(false);
  const inspectorPosition = ref<FloatingPanelPosition | null>(saved.inspectorPosition ?? null);
  const inspectorOpen = ref(false);

  function savePrefs() {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(prefsKey, JSON.stringify({
        orientation: orientation.value,
        timeUnit: timeUnit.value,
        fps: fps.value,
        inspectorPosition: inspectorPosition.value,
        cycleInputModes: cycleInputModes.value,
      }));
    } catch { /* Ignore quota errors for UI preferences. */ }
  }

  function setCycleInputModes(next: readonly FocusLayerId[]) {
    const picked = new Set<FocusLayerId>();
    for (const layer of next) {
      if (VALID_FOCUS_LAYERS.has(layer)) picked.add(layer);
    }
    cycleInputModes.value = INPUT_MODE_ORDER.filter(layer => picked.has(layer));
    savePrefs();
  }

  function toggleCycleInputMode(layer: FocusLayerId) {
    if (!VALID_FOCUS_LAYERS.has(layer)) return;
    const picked = new Set<FocusLayerId>(cycleInputModes.value);
    if (picked.has(layer)) picked.delete(layer);
    else picked.add(layer);
    cycleInputModes.value = INPUT_MODE_ORDER.filter(item => picked.has(item));
    savePrefs();
  }

  function cycleFocusLayer(): FocusLayerId | null {
    const cycle = cycleInputModes.value;
    if (!cycle.length) return null;
    const idx = cycle.indexOf(focusLayer.value);
    const next = idx >= 0 ? cycle[(idx + 1) % cycle.length] : cycle[0];
    setFocusLayer(next);
    return next;
  }

  function setInspectorPosition(next: FloatingPanelPosition | null) {
    inspectorPosition.value = next ? { x: Math.round(next.x), y: Math.round(next.y) } : null;
    savePrefs();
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

  function setShowPermanentBuffs(next: boolean) {
    showPermanentBuffs.value = next;
  }

  function toggleShowPermanentBuffs() {
    showPermanentBuffs.value = !showPermanentBuffs.value;
  }

  const focusPriority: FocusLayerId[] = ['action', 'damage', 'buffs', 'energy', 'monster', 'state'];

  function setLayerVisible(layer: TimelineLayerId, visible: boolean) {
    visibleLayers.value[layer] = visible;
    if (visible && layer !== 'auras') {
      focusLayer.value = layer;
      if (layer !== 'buffs') focusGlobalBuffs.value = false;
    } else if (!visible && focusLayer.value === layer) {
      focusLayer.value = focusPriority.find(candidate => visibleLayers.value[candidate]) ?? 'action';
      focusGlobalBuffs.value = false;
    }
  }

  function setFocusLayer(layer: FocusLayerId, options?: { global?: boolean }) {
    visibleLayers.value[layer] = true;
    focusLayer.value = layer;
    focusGlobalBuffs.value = layer === 'buffs' && Boolean(options?.global);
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

  function setSelection(ids: string[], options?: { preserveBuffBar?: boolean; preserveStateItem?: boolean }) {
    selectedIds.value = [...new Set(ids)];
    if (!options?.preserveBuffBar) {
      selectedBuffBarId.value = '';
    }
    if (!options?.preserveStateItem) {
      selectedStateItemId.value = '';
    }
  }

  function selectBuffBar(barId: string, recordIds: string[] = []) {
    selectedBuffBarId.value = barId;
    selectedStateItemId.value = '';
    selectedIds.value = [...new Set(recordIds)];
  }

  function clearBuffBarSelection() {
    selectedBuffBarId.value = '';
  }

  function selectStateItem(itemId: string) {
    selectedStateItemId.value = itemId;
    selectedBuffBarId.value = '';
    selectedIds.value = [];
  }

  function clearStateItemSelection() {
    selectedStateItemId.value = '';
  }

  function setTimeRange(next: TimelineTimeRange | null) {
    if (!next) {
      timeRange.value = null;
      return;
    }
    if (!Number.isFinite(next.startMs) || !Number.isFinite(next.endMs)) {
      timeRange.value = null;
      return;
    }
    const a = clampTimeMs(next.startMs);
    const b = clampTimeMs(next.endMs);
    const startMs = Math.min(a, b);
    const endMs = Math.max(a, b);
    if (endMs <= startMs) {
      timeRange.value = null;
      return;
    }
    timeRange.value = { startMs, endMs };
  }

  function clearTimeRange() {
    timeRange.value = null;
  }

  function openStateOverrideDialog(options?: { actorId?: string; startMs?: number }) {
    stateOverrideDialogActorId.value = options?.actorId;
    stateOverrideDialogStartMs.value = options?.startMs;
    stateOverrideDialogOpen.value = true;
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

  function setActorStance(actorId: string, stanceId: string | null) {
    if (!actorId) return;
    if (stanceId === null) {
      if (actorId in actorStances.value) {
        const next = { ...actorStances.value };
        delete next[actorId];
        actorStances.value = next;
      }
      return;
    }
    actorStances.value = { ...actorStances.value, [actorId]: stanceId };
  }

  function resetProjectScopedState(options?: { projectId?: string; linkedTeamId?: string; resetCursor?: boolean }) {
    if (options?.projectId !== undefined) syncedProjectId = options.projectId;
    selectedIds.value = [];
    selectedBuffBarId.value = '';
    selectedStateItemId.value = '';
    timeRange.value = null;
    customDurations.value = {};
    markers.value = [];
    comboStep.value = 1;
    actorStances.value = {};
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

  function openSettings(tab: 'delay' | 'shortcuts' = 'delay') {
    settingsTab.value = tab;
    settingsOpen.value = true;
  }

  function closeAllDialogs() {
    stateOverrideDialogOpen.value = false;
    settingsOpen.value = false;
    teamPickerOpen.value = false;
    damagePickerOpen.value = false;
    buffPickerOpen.value = false;
    monsterEditorOpen.value = false;
    inspectorOpen.value = false;
  }

  function captureSessionState(): AxisEditorSessionSnapshot {
    return {
      cursorMs: cursorMs.value,
      scale: scale.value,
      collapsedActors: { ...collapsedActors.value },
      selectedIds: [...selectedIds.value],
      selectedBuffBarId: selectedBuffBarId.value,
      selectedStateItemId: selectedStateItemId.value,
      timeRange: timeRange.value ? { ...timeRange.value } : null,
      customDurations: { ...customDurations.value },
      markers: markers.value.map(marker => ({ ...marker })),
      clipboard: clipboard.value ? JSON.parse(JSON.stringify(clipboard.value)) as TimelineClipboard : null,
      comboStep: comboStep.value,
      actorStances: { ...actorStances.value },
      pendingSmartSwitch: pendingSmartSwitch.value,
      linkedTeamId: linkedTeamId.value,
      statusHint: statusHint.value,
      syncedProjectId,
    };
  }

  function restoreSessionState(snapshot?: AxisEditorSessionSnapshot, projectId = '') {
    closeAllDialogs();
    if (!snapshot) {
      cursorMs.value = 0;
      scale.value = DEFAULT_SCALE_PX;
      collapsedActors.value = {};
      clipboard.value = null;
      resetProjectScopedState({ projectId, linkedTeamId: undefined, resetCursor: true });
      return;
    }
    cursorMs.value = snapshot.cursorMs;
    scale.value = snapshot.scale;
    collapsedActors.value = { ...snapshot.collapsedActors };
    selectedIds.value = [...snapshot.selectedIds];
    selectedBuffBarId.value = snapshot.selectedBuffBarId;
    selectedStateItemId.value = snapshot.selectedStateItemId ?? '';
    timeRange.value = snapshot.timeRange ? { ...snapshot.timeRange } : null;
    customDurations.value = { ...snapshot.customDurations };
    markers.value = snapshot.markers.map(marker => ({ ...marker }));
    clipboard.value = snapshot.clipboard ? JSON.parse(JSON.stringify(snapshot.clipboard)) as TimelineClipboard : null;
    comboStep.value = snapshot.comboStep;
    actorStances.value = { ...(snapshot.actorStances ?? {}) };
    pendingSmartSwitch.value = snapshot.pendingSmartSwitch;
    linkedTeamId.value = snapshot.linkedTeamId;
    statusHint.value = snapshot.statusHint;
    syncedProjectId = snapshot.syncedProjectId || projectId;
  }

  return {
    cursorMs,
    scale,
    orientation,
    showPermanentBuffs,
    timeUnit,
    fps,
    focusLayer,
    focusGlobalBuffs,
    cycleInputModes,
    setCycleInputModes,
    toggleCycleInputMode,
    cycleFocusLayer,
    visibleLayers,
    lockedLayers,
    collapsedActors,
    selectedIds,
    selectedBuffBarId,
    selectedStateItemId,
    timeRange,
    customDurations,
    markers,
    clipboard,
    comboStep,
    actorStances,
    setActorStance,
    pendingSmartSwitch,
    linkedTeamId,
    statusHint,
    stateOverrideDialogOpen,
    stateOverrideDialogStartMs,
    stateOverrideDialogActorId,
    settingsOpen,
    settingsTab,
    openSettings,
    teamPickerOpen,
    damagePickerOpen,
    buffPickerOpen,
    monsterEditorOpen,
    dockCollapsed,
    inspectorPosition,
    inspectorOpen,
    setCursor,
    setFps,
    setScale,
    setTimeUnit,
    setOrientation,
    setInspectorPosition,
    setShowPermanentBuffs,
    toggleShowPermanentBuffs,
    setLayerVisible,
    setFocusLayer,
    focusEditableLayer,
    toggleLayerChip,
    toggleLayerLock,
    toggleActorCollapse,
    setSelection,
    selectBuffBar,
    clearBuffBarSelection,
    selectStateItem,
    clearStateItemSelection,
    setTimeRange,
    clearTimeRange,
    openStateOverrideDialog,
    toggleSelection,
    addOrJumpMarker,
    toggleDockCollapsed,
    resetProjectScopedState,
    syncProject,
    captureSessionState,
    restoreSessionState,
  };
});
