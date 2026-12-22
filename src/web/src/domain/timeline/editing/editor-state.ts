import { clonePlain } from '../../shared/clone';
import {
  clampFps,
  clampTimeMs,
  DEFAULT_FPS,
  DEFAULT_SCALE_PX,
  type TimelineOrientation,
  type TimeUnit,
} from '../actions/timeline-scale';
import type { EditableLayerId, FocusLayerId, TimelineLayerId } from '../nle/layers';
import type { TimelineClipboard } from '../nle/clipboard';

export type TimelineMarker = { id: string; timeMs: number; label: string };
export type TimelineTimeRange = { startMs: number; endMs: number };

export type AxisEditorSessionSnapshot = {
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
};

export type AxisEditorPrefs = {
  orientation?: TimelineOrientation;
  timeUnit?: TimeUnit;
  fps?: number;
  inspectorPosition?: { x: number; y: number } | null;
  cycleInputModes?: FocusLayerId[];
};

export const INPUT_MODE_ORDER: readonly FocusLayerId[] = ['action', 'damage', 'buffs', 'energy', 'monster', 'state'];
export const DEFAULT_CYCLE_INPUT_MODES: readonly FocusLayerId[] = ['action', 'damage', 'buffs'];
const VALID_FOCUS_LAYERS = new Set<string>(INPUT_MODE_ORDER);

export function normalizeCycleInputModes(raw: unknown): FocusLayerId[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return [];
  const picked = new Set<FocusLayerId>();
  for (const item of raw) if (typeof item === 'string' && VALID_FOCUS_LAYERS.has(item)) picked.add(item as FocusLayerId);
  return picked.size === 0 ? undefined : INPUT_MODE_ORDER.filter(layer => picked.has(layer));
}

export function toggleCycleInputModeList(current: readonly FocusLayerId[], layer: FocusLayerId): FocusLayerId[] {
  if (!VALID_FOCUS_LAYERS.has(layer)) return [...current];
  const picked = new Set<FocusLayerId>(current);
  if (picked.has(layer)) picked.delete(layer);
  else picked.add(layer);
  return INPUT_MODE_ORDER.filter(item => picked.has(item));
}

export function nextCycledFocusLayer(cycle: readonly FocusLayerId[], current: FocusLayerId): FocusLayerId | null {
  if (!cycle.length) return null;
  const idx = cycle.indexOf(current);
  return idx >= 0 ? cycle[(idx + 1) % cycle.length] : cycle[0];
}

export function parseAxisEditorPrefs(raw: string): { valid: boolean; prefs: AxisEditorPrefs } {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { valid: false, prefs: {} };
    const record = parsed as Record<string, unknown>;
    const pos = record.inspectorPosition;
    const inspectorPosition = pos && typeof pos === 'object' && !Array.isArray(pos)
      && typeof (pos as Record<string, unknown>).x === 'number' && typeof (pos as Record<string, unknown>).y === 'number'
      && Number.isFinite((pos as Record<string, unknown>).x) && Number.isFinite((pos as Record<string, unknown>).y)
      ? { x: Math.round((pos as Record<string, number>).x), y: Math.round((pos as Record<string, number>).y) }
      : null;
    return {
      valid: true,
      prefs: {
        orientation: record.orientation === 'vertical' ? 'vertical' : 'horizontal',
        timeUnit: record.timeUnit === 'ms' || record.timeUnit === 'frame' ? record.timeUnit : 's',
        fps: typeof record.fps === 'number' ? clampFps(record.fps) : DEFAULT_FPS,
        inspectorPosition,
        cycleInputModes: normalizeCycleInputModes(record.cycleInputModes),
      },
    };
  } catch {
    return { valid: false, prefs: {} };
  }
}

export function resolveLayerVisibilityFocus(
  visibleLayers: Record<TimelineLayerId, boolean>,
  layer: TimelineLayerId,
  visible: boolean,
  currentFocus: FocusLayerId,
  currentGlobal: boolean,
): { focusLayer: FocusLayerId; focusGlobalBuffs: boolean } {
  visibleLayers[layer] = visible;
  if (visible && layer !== 'auras') {
    return { focusLayer: layer, focusGlobalBuffs: layer === 'buffs' ? currentGlobal : false };
  }
  if (!visible && currentFocus === layer) {
    return { focusLayer: INPUT_MODE_ORDER.find(candidate => visibleLayers[candidate]) ?? 'action', focusGlobalBuffs: false };
  }
  return { focusLayer: currentFocus, focusGlobalBuffs: currentGlobal };
}

export function normalizeTimeRange(next: TimelineTimeRange | null): TimelineTimeRange | null {
  if (!next || !Number.isFinite(next.startMs) || !Number.isFinite(next.endMs)) return null;
  const a = clampTimeMs(next.startMs), b = clampTimeMs(next.endMs);
  const startMs = Math.min(a, b), endMs = Math.max(a, b);
  return endMs > startMs ? { startMs, endMs } : null;
}

export function toggleSelectionId(selectedIds: readonly string[], id: string): string[] {
  const next = new Set(selectedIds);
  if (next.has(id) && next.size > 1) next.delete(id);
  else next.add(id);
  return [...next];
}

export function toggleMarkerAtCursor(
  markers: readonly TimelineMarker[],
  cursorMs: number,
): { action: 'added' | 'removed'; markers: TimelineMarker[] } {
  const existing = markers.find(marker => Math.abs(marker.timeMs - cursorMs) <= 20);
  if (existing) return { action: 'removed', markers: markers.filter(marker => marker.id !== existing.id) };
  const index = markers.length + 1;
  return {
    action: 'added',
    markers: [...markers, { id: `marker-${Date.now()}-${index}`, timeMs: cursorMs, label: `标记 ${index}` }]
      .sort((a, b) => a.timeMs - b.timeMs),
  };
}

export function updateActorStanceMap(
  current: Readonly<Record<string, string | null>>,
  actorId: string,
  stanceId: string | null,
): Record<string, string | null> | null {
  if (!actorId) return null;
  if (stanceId === null) {
    if (!(actorId in current)) return null;
    const next = { ...current };
    delete next[actorId];
    return next;
  }
  return { ...current, [actorId]: stanceId };
}

export function cloneTimelineClipboard(clipboard: TimelineClipboard | null): TimelineClipboard | null {
  return clipboard ? clonePlain(clipboard) : null;
}

export function createDefaultVisibleLayers(): Record<TimelineLayerId, boolean> {
  return {
    action: true,
    damage: true,
    buffs: true,
    energy: false,
    auras: false,
    monster: false,
    state: false,
  };
}

export function createDefaultLockedLayers(): Record<EditableLayerId, boolean> {
  return {
    action: false,
    damage: false,
    buffs: false,
    energy: false,
    state: false,
  };
}

export function cloneAxisEditorSessionSnapshot(
  snapshot: AxisEditorSessionSnapshot,
  fallbackProjectId = '',
): AxisEditorSessionSnapshot {
  return {
    cursorMs: snapshot.cursorMs,
    scale: snapshot.scale,
    collapsedActors: { ...snapshot.collapsedActors },
    selectedIds: [...snapshot.selectedIds],
    selectedBuffBarId: snapshot.selectedBuffBarId,
    selectedStateItemId: snapshot.selectedStateItemId ?? '',
    timeRange: snapshot.timeRange ? { ...snapshot.timeRange } : null,
    customDurations: { ...snapshot.customDurations },
    markers: snapshot.markers.map(marker => ({ ...marker })),
    clipboard: cloneTimelineClipboard(snapshot.clipboard),
    comboStep: snapshot.comboStep,
    actorStances: { ...(snapshot.actorStances ?? {}) },
    pendingSmartSwitch: snapshot.pendingSmartSwitch,
    linkedTeamId: snapshot.linkedTeamId,
    statusHint: snapshot.statusHint,
    syncedProjectId: snapshot.syncedProjectId || fallbackProjectId,
  };
}

export function createDefaultAxisEditorSessionSnapshot(projectId = ''): AxisEditorSessionSnapshot {
  return {
    cursorMs: 0,
    scale: DEFAULT_SCALE_PX,
    collapsedActors: {},
    selectedIds: [],
    selectedBuffBarId: '',
    selectedStateItemId: '',
    timeRange: null,
    customDurations: {},
    markers: [],
    clipboard: null,
    comboStep: 1,
    actorStances: {},
    pendingSmartSwitch: false,
    linkedTeamId: undefined,
    statusHint: '',
    syncedProjectId: projectId,
  };
}
