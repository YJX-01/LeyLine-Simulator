import type { Ref } from 'vue';
import type { Project } from '@leyline/schema';
import type { ProjectedBuffBar, ProjectedStateItem, SnapGuide, SnapTarget, TimelineProjection } from '../domain';
import type {
  EditableLayerId,
  FocusLayerId,
  TimelineLayerId,
  TimelineMarker,
  TimelineOrientation,
  TimelineTimeRange,
  TimeUnit,
} from '../../../entities/project/timeline';

export type RulerGhostState = { posPx: number; label: string; snapped?: boolean };
export type MarqueeState = { x: number; y: number; w: number; h: number };
export type DragHudState = { text: string; x: number; y: number; snapped: boolean; bypassed: boolean };

export type CanvasInteractionState = {
  previews: {
    dragHud: Ref<DragHudState | null>;
    snapGuides: Ref<SnapGuide[]>;
    drag: Ref<{ ids: Set<string>; deltaMs: number } | null>;
    actionResize: Ref<{ id: string; startMs: number; endMs: number } | null>;
    intervalResize: Ref<{ id: string; startMs: number; endMs: number } | null>;
    buffResize: Ref<{ id: string; startMs: number; endMs: number } | null>;
    timeRange: Ref<{ id: string; startMs: number; endMs: number } | null>;
  };
  overlay: {
    rulerGhost: Ref<RulerGhostState | null>;
    marquee: Ref<MarqueeState | null>;
    marqueePreviewIds: Ref<Set<string>>;
  };
  formatters: {
    formatTime: (ms: number) => string;
    formatDelta: (deltaMs: number) => string;
    msFromClient: (container: HTMLElement, clientX: number, clientY: number) => number;
    gridTicksMs: () => readonly number[];
    buildSnapTargets: (options: { includePlayhead: boolean; excludeIds?: ReadonlySet<string> }) => SnapTarget[];
  };
  armSuppressClick: (id: string) => void;
  trackCleanup: (cleanup: () => void) => () => void;
};

export type TimelineCanvasInteractionSource = {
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
};

export type CanvasInteractionEvent =
  | { type: 'seek'; ms: number }
  | { type: 'select-record'; id: string; actorId: string; additive: boolean; range: boolean }
  | { type: 'select-buff'; bar: ProjectedBuffBar; additive: boolean; range: boolean }
  | { type: 'select-state'; item: ProjectedStateItem }
  | { type: 'select-many'; ids: string[] }
  | { type: 'clear-selection' }
  | { type: 'move-record'; id: string; nextMs: number }
  | { type: 'move-state-override'; item: ProjectedStateItem; nextStartMs: number }
  | { type: 'move-buff-to-actor'; buffId: string; nextStartMs: number; recipientId: string }
  | { type: 'shift-selection'; deltaMs: number }
  | { type: 'resize-action'; actionId: string; nextStartMs: number; nextDurationMs: number }
  | { type: 'resize-interval'; item: ProjectedStateItem; edge: 'start' | 'end'; nextMs: number }
  | { type: 'resize-buff'; buffId: string; edge: 'start' | 'end'; nextMs: number }
  | { type: 'set-time-range'; range: TimelineTimeRange | null }
  | { type: 'context-lane'; event: MouseEvent; actorId: string; layer: TimelineLayerId; timeMs: number }
  | { type: 'context-ruler'; event: MouseEvent; timeMs: number };

export type CanvasInteractionOptions = {
  onCanvasEvent: (event: CanvasInteractionEvent) => void;
  canMoveBuffToActor?: boolean;
  canSetTimeRange?: boolean;
  getGridTicksMs?: () => readonly number[];
};
