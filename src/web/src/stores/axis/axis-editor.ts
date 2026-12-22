import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { FloatingPanelPosition } from '../../composables/ui/use-floating-panel-drag';
import {
  clampFps,
  clampScale,
  clampTimeMs,
  cloneTimelineClipboard,
  DEFAULT_CYCLE_INPUT_MODES,
  DEFAULT_FPS,
  DEFAULT_SCALE_PX,
  INPUT_MODE_ORDER,
  nextCycledFocusLayer,
  normalizeCycleInputModes,
  normalizeTimeRange,
  parseAxisEditorPrefs,
  resolveLayerVisibilityFocus,
  toggleCycleInputModeList,
  toggleMarkerAtCursor,
  toggleSelectionId,
  updateActorStanceMap,
  type AxisEditorSessionSnapshot,
  type EditableLayerId,
  type FocusLayerId,
  type TimelineClipboard,
  type TimelineLayerId,
  type TimelineMarker,
  type TimelineOrientation,
  type TimelineTimeRange,
  type TimeUnit,
} from '../../domain/timeline';
import { removeInvalidStorageKey } from '../../platform/local-cache-cleanup';

export { DEFAULT_CYCLE_INPUT_MODES, INPUT_MODE_ORDER };
export type { AxisEditorSessionSnapshot, TimelineMarker, TimelineTimeRange };

const prefsKey = storageKeyFor('axis-editor-prefs');

function readPrefs() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(prefsKey);
    if (!raw) return {};
    const parsed = parseAxisEditorPrefs(raw);
    if (!parsed.valid) removeInvalidStorageKey(prefsKey);
    return parsed.prefs;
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
  const showPermanentBuffs = ref(false);
  const timeUnit = ref<TimeUnit>(saved.timeUnit ?? 's');
  const fps = ref<number>(saved.fps ?? DEFAULT_FPS);
  const focusLayer = ref<FocusLayerId>('action');
  const focusGlobalBuffs = ref(false);
  const cycleInputModes = ref<FocusLayerId[]>(saved.cycleInputModes ?? [...DEFAULT_CYCLE_INPUT_MODES]);
  const visibleLayers = ref<Record<TimelineLayerId, boolean>>({ action: true, damage: true, buffs: true, energy: false, auras: false, monster: false, state: false });
  const lockedLayers = ref<Record<EditableLayerId, boolean>>({ action: false, damage: false, buffs: false, energy: false, state: false });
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

  const savePrefs = () => {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(prefsKey, JSON.stringify({
        orientation: orientation.value, timeUnit: timeUnit.value, fps: fps.value,
        inspectorPosition: inspectorPosition.value, cycleInputModes: cycleInputModes.value,
      }));
    } catch { /* Ignore quota errors for UI preferences. */ }
  };

  const setFocusLayer = (layer: FocusLayerId, options?: { global?: boolean }) => {
    visibleLayers.value[layer] = true;
    focusLayer.value = layer;
    focusGlobalBuffs.value = layer === 'buffs' && Boolean(options?.global);
  };
  const setLayerVisible = (layer: TimelineLayerId, visible: boolean) => {
    const next = resolveLayerVisibilityFocus(visibleLayers.value, layer, visible, focusLayer.value, focusGlobalBuffs.value);
    focusLayer.value = next.focusLayer;
    focusGlobalBuffs.value = next.focusGlobalBuffs;
  };
  const setSelection = (ids: string[], options?: { preserveBuffBar?: boolean; preserveStateItem?: boolean }) => {
    selectedIds.value = [...new Set(ids)];
    if (!options?.preserveBuffBar) selectedBuffBarId.value = '';
    if (!options?.preserveStateItem) selectedStateItemId.value = '';
  };
  const resetProjectScopedState = (options?: { projectId?: string; linkedTeamId?: string; resetCursor?: boolean }) => {
    if (options?.projectId !== undefined) syncedProjectId = options.projectId;
    selectedIds.value = []; selectedBuffBarId.value = ''; selectedStateItemId.value = '';
    timeRange.value = null; customDurations.value = {}; markers.value = [];
    comboStep.value = 1; actorStances.value = {}; pendingSmartSwitch.value = false;
    linkedTeamId.value = options?.linkedTeamId; statusHint.value = '';
    if (options?.resetCursor) cursorMs.value = 0;
  };
  const closeAllDialogs = () => {
    stateOverrideDialogOpen.value = settingsOpen.value = teamPickerOpen.value = damagePickerOpen.value = buffPickerOpen.value = monsterEditorOpen.value = inspectorOpen.value = false;
  };

  return {
    cursorMs, scale, orientation, showPermanentBuffs, timeUnit, fps, focusLayer, focusGlobalBuffs, cycleInputModes,
    visibleLayers, lockedLayers, collapsedActors, selectedIds, selectedBuffBarId, selectedStateItemId, timeRange,
    customDurations, markers, clipboard, comboStep, actorStances, pendingSmartSwitch, linkedTeamId, statusHint,
    stateOverrideDialogOpen, stateOverrideDialogStartMs, stateOverrideDialogActorId, settingsOpen, settingsTab,
    teamPickerOpen, damagePickerOpen, buffPickerOpen, monsterEditorOpen, dockCollapsed, inspectorPosition, inspectorOpen,
    setCycleInputModes: (next: readonly FocusLayerId[]) => { cycleInputModes.value = normalizeCycleInputModes(next) ?? []; savePrefs(); },
    toggleCycleInputMode: (layer: FocusLayerId) => { cycleInputModes.value = toggleCycleInputModeList(cycleInputModes.value, layer); savePrefs(); },
    cycleFocusLayer: () => { const next = nextCycledFocusLayer(cycleInputModes.value, focusLayer.value); if (next) setFocusLayer(next); return next; },
    setInspectorPosition: (next: FloatingPanelPosition | null) => { inspectorPosition.value = next ? { x: Math.round(next.x), y: Math.round(next.y) } : null; savePrefs(); },
    setCursor: (ms: number) => { cursorMs.value = clampTimeMs(ms); },
    setFps: (next: number) => { fps.value = clampFps(next); savePrefs(); },
    setScale: (next: number) => { scale.value = clampScale(next); },
    setTimeUnit: (next: TimeUnit) => { timeUnit.value = next; savePrefs(); },
    setOrientation: (next: TimelineOrientation) => { orientation.value = next; savePrefs(); },
    toggleShowPermanentBuffs: () => { showPermanentBuffs.value = !showPermanentBuffs.value; },
    setLayerVisible, setFocusLayer,
    toggleLayerChip: (layer: TimelineLayerId) => setLayerVisible(layer, !visibleLayers.value[layer]),
    toggleLayerLock: (layer: EditableLayerId) => { lockedLayers.value[layer] = !lockedLayers.value[layer]; },
    toggleActorCollapse: (actorId: string) => { collapsedActors.value[actorId] = !collapsedActors.value[actorId]; },
    setSelection,
    selectBuffBar: (barId: string, recordIds: string[] = []) => { selectedBuffBarId.value = barId; selectedStateItemId.value = ''; selectedIds.value = [...new Set(recordIds)]; },
    clearBuffBarSelection: () => { selectedBuffBarId.value = ''; },
    selectStateItem: (itemId: string) => { selectedStateItemId.value = itemId; selectedBuffBarId.value = ''; selectedIds.value = []; },
    clearStateItemSelection: () => { selectedStateItemId.value = ''; },
    setTimeRange: (next: TimelineTimeRange | null) => { timeRange.value = normalizeTimeRange(next); },
    clearTimeRange: () => { timeRange.value = null; },
    openStateOverrideDialog: (options?: { actorId?: string; startMs?: number }) => { stateOverrideDialogActorId.value = options?.actorId; stateOverrideDialogStartMs.value = options?.startMs; stateOverrideDialogOpen.value = true; },
    toggleSelection: (id: string, options?: { preserveBuffBar?: boolean }) => { selectedIds.value = toggleSelectionId(selectedIds.value, id); if (!options?.preserveBuffBar) selectedBuffBarId.value = ''; },
    addOrJumpMarker: () => { const res = toggleMarkerAtCursor(markers.value, cursorMs.value); markers.value = res.markers; return res.action; },
    toggleDockCollapsed: () => { dockCollapsed.value = !dockCollapsed.value; },
    setActorStance: (actorId: string, stanceId: string | null) => { const next = updateActorStanceMap(actorStances.value, actorId, stanceId); if (next) actorStances.value = next; },
    resetProjectScopedState,
    syncProject: (projectId: string, options?: { linkedTeamId?: string; resetCursor?: boolean }) => { if (syncedProjectId !== projectId) resetProjectScopedState({ projectId, linkedTeamId: options?.linkedTeamId, resetCursor: options?.resetCursor }); },
    openSettings: (tab: 'delay' | 'shortcuts' = 'delay') => { settingsTab.value = tab; settingsOpen.value = true; },
    captureSessionState: (): AxisEditorSessionSnapshot => ({
      cursorMs: cursorMs.value, scale: scale.value, collapsedActors: { ...collapsedActors.value }, selectedIds: [...selectedIds.value],
      selectedBuffBarId: selectedBuffBarId.value, selectedStateItemId: selectedStateItemId.value,
      timeRange: timeRange.value ? { ...timeRange.value } : null, customDurations: { ...customDurations.value },
      markers: markers.value.map(marker => ({ ...marker })), clipboard: cloneTimelineClipboard(clipboard.value),
      comboStep: comboStep.value, actorStances: { ...actorStances.value }, pendingSmartSwitch: pendingSmartSwitch.value,
      linkedTeamId: linkedTeamId.value, statusHint: statusHint.value, syncedProjectId,
    }),
    restoreSessionState: (snapshot?: AxisEditorSessionSnapshot, projectId = '') => {
      closeAllDialogs();
      if (!snapshot) { cursorMs.value = 0; scale.value = DEFAULT_SCALE_PX; collapsedActors.value = {}; clipboard.value = null; resetProjectScopedState({ projectId, linkedTeamId: undefined, resetCursor: true }); return; }
      cursorMs.value = snapshot.cursorMs; scale.value = snapshot.scale; collapsedActors.value = { ...snapshot.collapsedActors };
      selectedIds.value = [...snapshot.selectedIds]; selectedBuffBarId.value = snapshot.selectedBuffBarId; selectedStateItemId.value = snapshot.selectedStateItemId ?? '';
      timeRange.value = snapshot.timeRange ? { ...snapshot.timeRange } : null; customDurations.value = { ...snapshot.customDurations };
      markers.value = snapshot.markers.map(marker => ({ ...marker })); clipboard.value = cloneTimelineClipboard(snapshot.clipboard);
      comboStep.value = snapshot.comboStep; actorStances.value = { ...(snapshot.actorStances ?? {}) };
      pendingSmartSwitch.value = snapshot.pendingSmartSwitch; linkedTeamId.value = snapshot.linkedTeamId;
      statusHint.value = snapshot.statusHint; syncedProjectId = snapshot.syncedProjectId || projectId;
    },
  };
});
