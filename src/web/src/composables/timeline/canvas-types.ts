import type { Ref } from 'vue';
import type { Project } from '@leyline/schema';
import type {
  EditableLayerId,
  FocusLayerId,
  ProjectedBuffBar,
  ProjectedStateItem,
  SnapGuide,
  SnapTarget,
  TimelineLayerId,
  TimelineOrientation,
  TimelineProjection,
  TimeUnit,
} from '../../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../stores/axis/axis-editor';

export interface RulerGhostState {
  posPx: number;
  label: string;
  snapped?: boolean;
}

export interface MarqueeState {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DragHudState {
  text: string;
  x: number;
  y: number;
  snapped: boolean;
  bypassed: boolean;
}

export interface TimelineRangePreview {
  id: string;
  startMs: number;
  endMs: number;
}

export interface TimelineCanvasPreviews {
  dragHud: Ref<DragHudState | null>;
  snapGuides: Ref<SnapGuide[]>;
  drag: Ref<{ ids: Set<string>; deltaMs: number } | null>;
  actionResize: Ref<TimelineRangePreview | null>;
  intervalResize: Ref<TimelineRangePreview | null>;
  buffResize: Ref<TimelineRangePreview | null>;
  timeRange: Ref<TimelineRangePreview | null>;
}

export interface TimelineCanvasOverlayState {
  rulerGhost: Ref<RulerGhostState | null>;
  marquee: Ref<MarqueeState | null>;
  marqueePreviewIds: Ref<Set<string>>;
}

export interface TimelineCanvasFormatters {
  formatTime: (ms: number) => string;
  formatDelta: (deltaMs: number) => string;
  msFromClient: (container: HTMLElement, clientX: number, clientY: number) => number;
  gridTicksMs: () => readonly number[];
  buildSnapTargets: (options: { includePlayhead: boolean; excludeIds?: ReadonlySet<string> }) => SnapTarget[];
}

export interface CanvasInteractionState {
  previews: TimelineCanvasPreviews;
  overlay: TimelineCanvasOverlayState;
  formatters: TimelineCanvasFormatters;
  armSuppressClick: (id: string) => void;
  trackCleanup: (cleanup: () => void) => () => void;
}

export interface TimelineCanvasInteractionSource {
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  markers: readonly TimelineMarker[];
  timeRange?: TimelineTimeRange | null;
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
}

export interface TimelineCanvasInteractionCallbacks {
  seek: (ms: number) => void;
  selectRecord: (id: string, actorId: string, additive: boolean, range: boolean) => void;
  selectBuff: (bar: ProjectedBuffBar, additive: boolean, range: boolean) => void;
  selectState: (item: ProjectedStateItem) => void;
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  moveRecord: (id: string, nextMs: number) => void;
  moveStateOverride: (item: ProjectedStateItem, nextStartMs: number) => void;
  moveBuffToActor?: (buffId: string, nextStartMs: number, recipientId: string) => void;
  shiftSelection: (deltaMs: number) => void;
  resizeAction: (actionId: string, nextStartMs: number, nextDurationMs: number) => void;
  resizeInterval: (item: ProjectedStateItem, edge: 'start' | 'end', nextMs: number) => void;
  resizeBuff: (buffId: string, edge: 'start' | 'end', nextMs: number) => void;
  setTimeRange?: (range: TimelineTimeRange | null) => void;
  contextLane: (event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number) => void;
  contextRuler: (event: MouseEvent, timeMs: number) => void;
  getGridTicksMs?: () => readonly number[];
}
