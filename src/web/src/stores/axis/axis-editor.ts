import { storageKeyFor } from '@leyline/schema/version';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { FloatingPanelPosition } from '../../composables/ui/use-floating-panel-drag';
import {
  clampFps,
  clampScale,
  clampTimeMs,
  cloneAxisEditorSessionSnapshot,
  createDefaultAxisEditorSessionSnapshot,
  createDefaultLockedLayers,
  createDefaultVisibleLayers,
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
  type AxisEditorPrefs,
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

function readPrefs(): AxisEditorPrefs {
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

function writePrefs(prefs: AxisEditorPrefs): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(prefsKey, JSON.stringify(prefs));
  } catch {
    /* Ignore quota errors for UI preferences. */
  }
}

function createEditorRefs(saved: AxisEditorPrefs) {
  return {
    cursorMs: ref(0),
    scale: ref(DEFAULT_SCALE_PX),
    orientation: ref<TimelineOrientation>(saved.orientation ?? 'horizontal'),
    showPermanentBuffs: ref(false),
    timeUnit: ref<TimeUnit>(saved.timeUnit ?? 's'),
    fps: ref<number>(saved.fps ?? DEFAULT_FPS),
    focusLayer: ref<FocusLayerId>('action'),
    focusGlobalBuffs: ref(false),
    cycleInputModes: ref<FocusLayerId[]>(saved.cycleInputModes ?? [...DEFAULT_CYCLE_INPUT_MODES]),
    visibleLayers: ref<Record<TimelineLayerId, boolean>>(createDefaultVisibleLayers()),
    lockedLayers: ref<Record<EditableLayerId, boolean>>(createDefaultLockedLayers()),
    collapsedActors: ref<Record<string, boolean>>({}),
    selectedIds: ref<string[]>([]),
    selectedBuffBarId: ref(''),
    selectedStateItemId: ref(''),
    timeRange: ref<TimelineTimeRange | null>(null),
    customDurations: ref<Record<string, number>>({}),
    markers: ref<TimelineMarker[]>([]),
    clipboard: ref<TimelineClipboard | null>(null),
    comboStep: ref(1),
    actorStances: ref<Record<string, string | null>>({}),
    pendingSmartSwitch: ref(false),
    linkedTeamId: ref<string | undefined>(),
    statusHint: ref(''),
    stateOverrideDialogOpen: ref(false),
    stateOverrideDialogStartMs: ref<number | undefined>(undefined),
    stateOverrideDialogActorId: ref<string | undefined>(undefined),
    settingsOpen: ref(false),
    settingsTab: ref<'delay' | 'shortcuts'>('delay'),
    teamPickerOpen: ref(false),
    damagePickerOpen: ref(false),
    buffPickerOpen: ref(false),
    monsterEditorOpen: ref(false),
    dockCollapsed: ref(false),
    inspectorPosition: ref<FloatingPanelPosition | null>(saved.inspectorPosition ?? null),
    inspectorOpen: ref(false),
  };
}

type EditorRefs = ReturnType<typeof createEditorRefs>;

function applySessionSnapshot(refs: EditorRefs, next: AxisEditorSessionSnapshot): void {
  refs.cursorMs.value = next.cursorMs;
  refs.scale.value = next.scale;
  refs.collapsedActors.value = next.collapsedActors;
  refs.selectedIds.value = next.selectedIds;
  refs.selectedBuffBarId.value = next.selectedBuffBarId;
  refs.selectedStateItemId.value = next.selectedStateItemId ?? '';
  refs.timeRange.value = next.timeRange ?? null;
  refs.customDurations.value = next.customDurations;
  refs.markers.value = next.markers;
  refs.clipboard.value = next.clipboard;
  refs.comboStep.value = next.comboStep;
  refs.actorStances.value = next.actorStances ?? {};
  refs.pendingSmartSwitch.value = next.pendingSmartSwitch;
  refs.linkedTeamId.value = next.linkedTeamId;
  refs.statusHint.value = next.statusHint;
}

function readSessionSnapshot(refs: EditorRefs, syncedProjectId: string): AxisEditorSessionSnapshot {
  return cloneAxisEditorSessionSnapshot({
    cursorMs: refs.cursorMs.value,
    scale: refs.scale.value,
    collapsedActors: refs.collapsedActors.value,
    selectedIds: refs.selectedIds.value,
    selectedBuffBarId: refs.selectedBuffBarId.value,
    selectedStateItemId: refs.selectedStateItemId.value,
    timeRange: refs.timeRange.value,
    customDurations: refs.customDurations.value,
    markers: refs.markers.value,
    clipboard: refs.clipboard.value,
    comboStep: refs.comboStep.value,
    actorStances: refs.actorStances.value,
    pendingSmartSwitch: refs.pendingSmartSwitch.value,
    linkedTeamId: refs.linkedTeamId.value,
    statusHint: refs.statusHint.value,
    syncedProjectId,
  });
}

export const useAxisEditorStore = defineStore('axis-editor', () => {
  const refs = createEditorRefs(readPrefs());
  let syncedProjectId = '';

  const savePrefs = () => writePrefs({
    orientation: refs.orientation.value,
    timeUnit: refs.timeUnit.value,
    fps: refs.fps.value,
    inspectorPosition: refs.inspectorPosition.value,
    cycleInputModes: refs.cycleInputModes.value,
  });

  const setFocusLayer = (layer: FocusLayerId, options?: { global?: boolean }) => {
    refs.visibleLayers.value[layer] = true;
    refs.focusLayer.value = layer;
    refs.focusGlobalBuffs.value = layer === 'buffs' && Boolean(options?.global);
  };
  const setLayerVisible = (layer: TimelineLayerId, visible: boolean) => {
    const next = resolveLayerVisibilityFocus(
      refs.visibleLayers.value,
      layer,
      visible,
      refs.focusLayer.value,
      refs.focusGlobalBuffs.value,
    );
    refs.focusLayer.value = next.focusLayer;
    refs.focusGlobalBuffs.value = next.focusGlobalBuffs;
  };
  const setSelection = (ids: string[], options?: { preserveBuffBar?: boolean; preserveStateItem?: boolean }) => {
    refs.selectedIds.value = [...new Set(ids)];
    if (!options?.preserveBuffBar) refs.selectedBuffBarId.value = '';
    if (!options?.preserveStateItem) refs.selectedStateItemId.value = '';
  };
  const resetProjectScopedState = (options?: { projectId?: string; linkedTeamId?: string; resetCursor?: boolean }) => {
    if (options?.projectId !== undefined) syncedProjectId = options.projectId;
    refs.selectedIds.value = [];
    refs.selectedBuffBarId.value = '';
    refs.selectedStateItemId.value = '';
    refs.timeRange.value = null;
    refs.customDurations.value = {};
    refs.markers.value = [];
    refs.comboStep.value = 1;
    refs.actorStances.value = {};
    refs.pendingSmartSwitch.value = false;
    refs.linkedTeamId.value = options?.linkedTeamId;
    refs.statusHint.value = '';
    if (options?.resetCursor) refs.cursorMs.value = 0;
  };
  const closeAllDialogs = () => {
    refs.stateOverrideDialogOpen.value = false;
    refs.settingsOpen.value = false;
    refs.teamPickerOpen.value = false;
    refs.damagePickerOpen.value = false;
    refs.buffPickerOpen.value = false;
    refs.monsterEditorOpen.value = false;
    refs.inspectorOpen.value = false;
  };

  return {
    ...refs,
    setCycleInputModes: (next: readonly FocusLayerId[]) => {
      refs.cycleInputModes.value = normalizeCycleInputModes(next) ?? [];
      savePrefs();
    },
    toggleCycleInputMode: (layer: FocusLayerId) => {
      refs.cycleInputModes.value = toggleCycleInputModeList(refs.cycleInputModes.value, layer);
      savePrefs();
    },
    cycleFocusLayer: () => {
      const next = nextCycledFocusLayer(refs.cycleInputModes.value, refs.focusLayer.value);
      if (next) setFocusLayer(next);
      return next;
    },
    setInspectorPosition: (next: FloatingPanelPosition | null) => {
      refs.inspectorPosition.value = next ? { x: Math.round(next.x), y: Math.round(next.y) } : null;
      savePrefs();
    },
    setCursor: (ms: number) => { refs.cursorMs.value = clampTimeMs(ms); },
    setFps: (next: number) => {
      refs.fps.value = clampFps(next);
      savePrefs();
    },
    setScale: (next: number) => { refs.scale.value = clampScale(next); },
    setTimeUnit: (next: TimeUnit) => {
      refs.timeUnit.value = next;
      savePrefs();
    },
    setOrientation: (next: TimelineOrientation) => {
      refs.orientation.value = next;
      savePrefs();
    },
    toggleShowPermanentBuffs: () => { refs.showPermanentBuffs.value = !refs.showPermanentBuffs.value; },
    setLayerVisible,
    setFocusLayer,
    toggleLayerChip: (layer: TimelineLayerId) => setLayerVisible(layer, !refs.visibleLayers.value[layer]),
    toggleLayerLock: (layer: EditableLayerId) => { refs.lockedLayers.value[layer] = !refs.lockedLayers.value[layer]; },
    toggleActorCollapse: (actorId: string) => { refs.collapsedActors.value[actorId] = !refs.collapsedActors.value[actorId]; },
    setSelection,
    selectBuffBar: (barId: string, recordIds: string[] = []) => {
      refs.selectedBuffBarId.value = barId;
      refs.selectedStateItemId.value = '';
      refs.selectedIds.value = [...new Set(recordIds)];
    },
    clearBuffBarSelection: () => { refs.selectedBuffBarId.value = ''; },
    selectStateItem: (itemId: string) => {
      refs.selectedStateItemId.value = itemId;
      refs.selectedBuffBarId.value = '';
      refs.selectedIds.value = [];
    },
    clearStateItemSelection: () => { refs.selectedStateItemId.value = ''; },
    setTimeRange: (next: TimelineTimeRange | null) => { refs.timeRange.value = normalizeTimeRange(next); },
    clearTimeRange: () => { refs.timeRange.value = null; },
    openStateOverrideDialog: (options?: { actorId?: string; startMs?: number }) => {
      refs.stateOverrideDialogActorId.value = options?.actorId;
      refs.stateOverrideDialogStartMs.value = options?.startMs;
      refs.stateOverrideDialogOpen.value = true;
    },
    toggleSelection: (id: string, options?: { preserveBuffBar?: boolean }) => {
      refs.selectedIds.value = toggleSelectionId(refs.selectedIds.value, id);
      if (!options?.preserveBuffBar) refs.selectedBuffBarId.value = '';
    },
    addOrJumpMarker: () => {
      const res = toggleMarkerAtCursor(refs.markers.value, refs.cursorMs.value);
      refs.markers.value = res.markers;
      return res.action;
    },
    toggleDockCollapsed: () => { refs.dockCollapsed.value = !refs.dockCollapsed.value; },
    setActorStance: (actorId: string, stanceId: string | null) => {
      const next = updateActorStanceMap(refs.actorStances.value, actorId, stanceId);
      if (next) refs.actorStances.value = next;
    },
    resetProjectScopedState,
    syncProject: (projectId: string, options?: { linkedTeamId?: string; resetCursor?: boolean }) => {
      if (syncedProjectId !== projectId) {
        resetProjectScopedState({ projectId, linkedTeamId: options?.linkedTeamId, resetCursor: options?.resetCursor });
      }
    },
    openSettings: (tab: 'delay' | 'shortcuts' = 'delay') => {
      refs.settingsTab.value = tab;
      refs.settingsOpen.value = true;
    },
    captureSessionState: () => readSessionSnapshot(refs, syncedProjectId),
    restoreSessionState: (snapshot?: AxisEditorSessionSnapshot, projectId = '') => {
      closeAllDialogs();
      const next = snapshot
        ? cloneAxisEditorSessionSnapshot(snapshot, projectId)
        : createDefaultAxisEditorSessionSnapshot(projectId);
      applySessionSnapshot(refs, next);
      syncedProjectId = next.syncedProjectId;
    },
  };
});
