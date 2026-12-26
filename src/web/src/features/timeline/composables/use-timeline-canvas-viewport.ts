import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { elements, type Project } from '@leyline/schema';
import type { ProjectedActionClip, ProjectedDamageClip, TimelineProjection } from '../domain';
import {
  buildRulerTicks,
  clampScale,
  clampTimeMs,
  fitScaleForDuration,
  formatTimelineTime,
  pxToTime,
  spanToPx,
  timeToPx,
  TRACK_LEAD_PX,
  zoomScrollOffsetForAnchor,
  type FocusLayerId,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../entities/project/timeline';
import { realElementLabel } from '../../../shared/lib/workbench-labels';

export { TRACK_LEAD_PX };

const HORIZONTAL_HEAD_WIDTH_PX = 108;
const VERTICAL_STICKY_HEADER_HEIGHT_PX = 56;
const HORIZONTAL_SUB_TRACK_HEIGHT_PX = 46;
export const ACTION_SUB_ROW_HEIGHT_PX = 34;
const ACTION_LANE_HEIGHT_PX = ACTION_SUB_ROW_HEIGHT_PX * 3;
export const ACTION_CLIP_ROW_INSET_PX = 4;
const VERTICAL_BASE_LANE_WIDTH_PX = 96;
export const ACTION_SUB_COL_WIDTH_PX = 42;
const ACTION_VERTICAL_LANE_WIDTH_PX = ACTION_SUB_COL_WIDTH_PX * 3;
export const ACTION_VERTICAL_CLIP_WIDTH_PX = 36;
export const ACTION_VERTICAL_CLIP_INSET_PX = 3;

const SUB_TRACK_ORDER = [
  { id: 'action' as TimelineLayerId, label: '动作', statIcon: 'attack', editable: true },
  { id: 'damage' as TimelineLayerId, label: '伤害', statIcon: 'critDamage', editable: true },
  { id: 'buffs' as TimelineLayerId, label: '增益', statIcon: 'attackPercent', editable: true },
  { id: 'energy' as TimelineLayerId, label: '充能', statIcon: 'energyRecharge', editable: true },
  { id: 'state' as TimelineLayerId, label: '状态', statIcon: 'cooldownReduction', editable: true },
] as const;

type SubTrackSpec = (typeof SUB_TRACK_ORDER)[number];

export type MonsterLaneInfo = {
  level: number;
  defRed: number;
  defIgn: number;
  resistances: { element: (typeof elements)[number]; label: string; pct: number }[];
};

export function formatShortDamage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  return value >= 10000 ? `${(value / 10000).toFixed(1)}万` : Math.round(value).toLocaleString('zh-CN');
}

export function actionTooltip(
  actorName: string,
  clip: ProjectedActionClip,
  fps: number,
  unit: TimeUnit = 's',
): string {
  const sourceLabel = clip.timingSource === 'measured'
    ? '实测帧'
    : clip.timingSource === 'override'
      ? '手动时长'
      : '通用帧表时长';
  const cooldownReadyMs = clip.cooldownMs > 0
    ? clampTimeMs(clip.timeMs + clip.cooldownStartOffsetMs + clip.cooldownMs)
    : undefined;
  const readyText = cooldownReadyMs !== undefined ? `（就绪 ${formatTimelineTime(cooldownReadyMs, unit, fps)}）` : '';
  const cooldownText = clip.cooldownMs
    ? ` 冷却 ${formatTimelineTime(clip.cooldownMs, unit, fps)}${readyText}`
    : '';
  const lines = [
    `${actorName} ${clip.label}${clip.variantBadge ? ` ${clip.variantBadge}` : ''}`,
    formatTimelineTime(clip.timeMs, unit, fps),
    `前摇 ${formatTimelineTime(clip.windupMs, unit, fps)}（${sourceLabel}）`
      + `${clip.activeMs ? ` 持续 ${formatTimelineTime(clip.activeMs, unit, fps)}` : ''}${cooldownText}`,
  ];
  if (clip.warningText) lines.push(`告警 ${clip.warningText}`);
  lines.push('拖拽移动或拖动边缘调时长 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

export function damageTooltip(
  actorName: string,
  clip: ProjectedDamageClip,
  fps: number,
  unit: TimeUnit = 's',
): string {
  const lines = [
    `${actorName} ${clip.label}`,
    formatTimelineTime(clip.timeMs, unit, fps),
    clip.value === null ? '伤害 —' : `伤害 ${clip.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`,
  ];
  if (clip.snapshot) {
    const sourceText = clip.snapshotSourceTimeMs !== undefined
      ? `取自 ${formatTimelineTime(clip.snapshotSourceTimeMs, unit, fps)}${clip.snapshotSourceLabel ? ` ${clip.snapshotSourceLabel}` : ''}`
      : (clip.snapshotSourceLabel ?? '本击即时');
    lines.push(`锁面板（${sourceText}）`);
  }
  if (clip.isDerived) {
    lines.push(
      clip.hasTimeOverride
        ? '自动展开 已手动覆写时刻'
        : clip.timingSource === 'estimated'
          ? '自动展开 通用帧表时刻'
          : '自动展开',
    );
  }
  lines.push('拖拽移动 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

function rowLaneHeight(rowCount: number, hasItems: boolean): number {
  return !hasItems || rowCount <= 1
    ? HORIZONTAL_SUB_TRACK_HEIGHT_PX
    : Math.max(HORIZONTAL_SUB_TRACK_HEIGHT_PX, rowCount * 34 + 12);
}

function layoutDamageRows(
  projection: TimelineProjection,
  orientation: TimelineOrientation,
  pxAt: (ms: number) => number,
  previewTimeMs: (id: string, baseMs: number) => number,
) {
  const result = new Map<string, { items: (ProjectedDamageClip & { row: number })[]; rowCount: number }>();
  const gapPx = orientation === 'vertical' ? 20 : 16;
  for (const [actorId, lane] of projection.byActor.entries()) {
    const rowEnds: number[] = [];
    const items: (ProjectedDamageClip & { row: number })[] = [];
    for (const clip of lane.damages) {
      const pos = pxAt(previewTimeMs(clip.id, clip.timeMs));
      let row = rowEnds.findIndex(endPx => endPx <= pos - gapPx);
      if (row === -1) {
        row = rowEnds.length;
        rowEnds.push(pos + gapPx);
      } else {
        rowEnds[row] = pos + gapPx;
      }
      items.push({ ...clip, row });
    }
    result.set(actorId, { items, rowCount: Math.max(1, rowEnds.length) });
  }
  return result;
}

export function useTimelineCanvasViewport(
  source: {
    project: Project;
    projection: TimelineProjection;
    orientation: TimelineOrientation;
    focusLayer: FocusLayerId;
    visibleLayers: Record<TimelineLayerId, boolean>;
    collapsedActors: Record<string, boolean>;
    cursorMs: number;
    scale: number;
    timeUnit: TimeUnit;
    fps: number;
  },
  scrollRef: Ref<HTMLElement | undefined>,
  previewTimeMs: (id: string, baseMs: number) => number,
  onZoomScale: (nextScale: number) => void,
) {
  const viewportWidth = ref(960);
  const viewportHeight = ref(560);
  let resizeObserver: ResizeObserver | null = null;
  let pendingZoomAnchor: { anchorMs: number; viewportOffsetPx: number } | null = null;

  function syncViewportSize() {
    const el = scrollRef.value;
    if (!el) return;
    if (el.clientWidth > 0) viewportWidth.value = el.clientWidth;
    if (el.clientHeight > 0) viewportHeight.value = el.clientHeight;
  }

  onMounted(() => {
    syncViewportSize();
    if (typeof ResizeObserver !== 'undefined' && scrollRef.value) {
      resizeObserver = new ResizeObserver(() => syncViewportSize());
      resizeObserver.observe(scrollRef.value);
    }
  });

  onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    resizeObserver = null;
  });

  const stickyLeadPx = computed(() =>
    source.orientation === 'horizontal' ? HORIZONTAL_HEAD_WIDTH_PX : VERTICAL_STICKY_HEADER_HEIGHT_PX,
  );
  const trackViewportSpanPx = computed(() =>
    Math.max(
      360,
      source.orientation === 'horizontal'
        ? viewportWidth.value - HORIZONTAL_HEAD_WIDTH_PX
        : viewportHeight.value - stickyLeadPx.value,
    ),
  );
  const displayDurationMs = computed(() => clampTimeMs(Math.max(
    source.projection.durationMs,
    source.cursorMs + 3000,
    Math.ceil(((trackViewportSpanPx.value + 96) / clampScale(source.scale)) * 1000),
  )));
  const trackLengthPx = computed(() =>
    Math.max(trackViewportSpanPx.value, timeToPx(displayDurationMs.value, source.scale, TRACK_LEAD_PX) + 48),
  );
  const ticks = computed(() =>
    buildRulerTicks(displayDurationMs.value, source.scale, source.timeUnit, source.fps, source.orientation, TRACK_LEAD_PX),
  );
  const gridTicks = computed(() => ticks.value.filter(tick => tick.kind === 'major' || tick.kind === 'medium'));
  const cursorPx = computed(() => timeToPx(source.cursorMs, source.scale, TRACK_LEAD_PX));

  const monsterLaneInfo = computed(() => {
    const enemy = source.project.enemy;
    return {
      level: enemy?.level ?? 100,
      defRed: Number(((enemy?.defenseReduction ?? 0) * 100).toPrecision(10)),
      defIgn: Number(((enemy?.defenseIgnore ?? 0) * 100).toPrecision(10)),
      resistances: elements.map(el => ({
        element: el,
        label: realElementLabel(el),
        pct: Number((((enemy?.resistances[el] ?? 0.1) * 100)).toPrecision(10)),
      })),
    };
  });

  const pxAt = (ms: number) => timeToPx(ms, source.scale, TRACK_LEAD_PX);
  const spanPx = (ms: number) => spanToPx(ms, source.scale);
  const msFromClient = (container: HTMLElement, clientX: number, clientY: number) => {
    const rect = container.getBoundingClientRect();
    const offset = source.orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top;
    return pxToTime(offset, source.scale, TRACK_LEAD_PX);
  };

  watch(() => source.scale, (nextScale, prevScale) => {
    const scroller = scrollRef.value;
    if (!scroller || nextScale === prevScale) {
      pendingZoomAnchor = null;
      return;
    }
    const horizontal = source.orientation === 'horizontal';
    const currentScroll = horizontal ? scroller.scrollLeft : scroller.scrollTop;
    const trackViewSpan = trackViewportSpanPx.value;
    let anchorMs: number;
    let viewportOffsetPx: number;
    if (pendingZoomAnchor) {
      ({ anchorMs, viewportOffsetPx } = pendingZoomAnchor);
      pendingZoomAnchor = null;
    } else {
      const playheadOffset = timeToPx(source.cursorMs, prevScale, TRACK_LEAD_PX) - currentScroll;
      if (playheadOffset >= 0 && playheadOffset <= trackViewSpan) {
        anchorMs = source.cursorMs;
        viewportOffsetPx = playheadOffset;
      } else {
        viewportOffsetPx = Math.round(trackViewSpan / 2);
        anchorMs = pxToTime(currentScroll + viewportOffsetPx, prevScale, TRACK_LEAD_PX);
      }
    }
    const nextScroll = zoomScrollOffsetForAnchor(anchorMs, nextScale, viewportOffsetPx, TRACK_LEAD_PX);
    void nextTick(() => {
      if (horizontal) scroller.scrollLeft = nextScroll;
      else scroller.scrollTop = nextScroll;
    });
  });

  function handleWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const nextScale = clampScale(source.scale * (event.deltaY < 0 ? 1.15 : 0.87));
    if (nextScale === source.scale) return;
    const scroller = scrollRef.value;
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      const horizontal = source.orientation === 'horizontal';
      const offsetPx = (horizontal ? event.clientX - rect.left : event.clientY - rect.top) - stickyLeadPx.value;
      const pointerInTrackView = Math.max(0, Math.min(trackViewportSpanPx.value, offsetPx));
      const currentScroll = horizontal ? scroller.scrollLeft : scroller.scrollTop;
      pendingZoomAnchor = {
        anchorMs: pxToTime(currentScroll + pointerInTrackView, source.scale, TRACK_LEAD_PX),
        viewportOffsetPx: pointerInTrackView,
      };
    }
    onZoomScale(nextScale);
  }

  const computeFitScale = () => fitScaleForDuration(source.projection.activeSpanMs || 15000, trackViewportSpanPx.value);

  function ensureCursorVisible(): void {
    const scroller = scrollRef.value;
    if (!scroller) return;
    const horizontal = source.orientation === 'horizontal';
    const currentScroll = horizontal ? scroller.scrollLeft : scroller.scrollTop;
    const viewSpan = trackViewportSpanPx.value;
    const pos = cursorPx.value;
    const margin = Math.min(48, Math.round(viewSpan * 0.12));
    const next = pos < currentScroll + margin
      ? Math.max(0, Math.round(pos - margin))
      : pos > currentScroll + viewSpan - margin
        ? Math.max(0, Math.round(pos - viewSpan + margin))
        : null;
    if (next !== null) {
      if (horizontal) scroller.scrollLeft = next;
      else scroller.scrollTop = next;
    }
  }

  function visibleSubTracks(actorId: string): SubTrackSpec[] {
    const enabled = SUB_TRACK_ORDER.filter(item => source.visibleLayers[item.id]);
    if (!enabled.length) return [];
    return source.collapsedActors[actorId]
      ? [enabled.find(item => item.id === source.focusLayer) ?? enabled[0]]
      : enabled;
  }

  const damageLayoutByActor = computed(() =>
    layoutDamageRows(source.projection, source.orientation, pxAt, previewTimeMs),
  );

  function laneDynamicStyle(actorId: string, subId: TimelineLayerId): Record<string, string> | undefined {
    if (subId === 'action') return { height: `${ACTION_LANE_HEIGHT_PX}px` };
    if (subId === 'buffs') {
      const lane = source.projection.byActor.get(actorId);
      return { height: `${rowLaneHeight(lane?.buffRowCount ?? 1, Boolean(lane?.buffs.length))}px` };
    }
    if (subId === 'state') {
      const lane = source.projection.byActor.get(actorId);
      return { height: `${rowLaneHeight(lane?.stateRowCount ?? 1, Boolean(lane?.states.length))}px` };
    }
    if (subId === 'damage') {
      const layout = damageLayoutByActor.value.get(actorId);
      const h = !layout || !layout.items.length || layout.rowCount <= 1
        ? HORIZONTAL_SUB_TRACK_HEIGHT_PX
        : Math.max(HORIZONTAL_SUB_TRACK_HEIGHT_PX, layout.rowCount * 24 + 14);
      return { height: `${h}px` };
    }
    return undefined;
  }

  const globalBuffLaneStyle = computed(() => ({
    height: `${rowLaneHeight(source.projection.globalBuffRowCount, Boolean(source.projection.globalBuffs.length))}px`,
  }));
  const globalBuffVerticalWidth = computed(() =>
    Math.max(VERTICAL_BASE_LANE_WIDTH_PX, 12 + Math.max(1, source.projection.globalBuffRowCount) * 30),
  );

  function verticalLaneWidth(actorId: string, subId: TimelineLayerId): number {
    if (subId === 'action') return ACTION_VERTICAL_LANE_WIDTH_PX;
    if (subId === 'damage') {
      return Math.max(VERTICAL_BASE_LANE_WIDTH_PX, 16 + Math.max(1, damageLayoutByActor.value.get(actorId)?.rowCount ?? 1) * 20);
    }
    if (subId === 'buffs') {
      return Math.max(VERTICAL_BASE_LANE_WIDTH_PX, 12 + Math.max(1, source.projection.byActor.get(actorId)?.buffRowCount ?? 1) * 30);
    }
    if (subId === 'state') {
      return Math.max(VERTICAL_BASE_LANE_WIDTH_PX, 12 + Math.max(1, source.projection.byActor.get(actorId)?.stateRowCount ?? 1) * 30);
    }
    return VERTICAL_BASE_LANE_WIDTH_PX;
  }

  return {
    displayDurationMs,
    trackLengthPx,
    ticks,
    gridTicks,
    cursorPx,
    monsterLaneInfo,
    pxAt,
    spanPx,
    msFromClient,
    handleWheel,
    computeFitScale,
    ensureCursorVisible,
    visibleSubTracks,
    damageLayoutByActor,
    laneDynamicStyle,
    globalBuffLaneStyle,
    globalBuffVerticalWidth,
    verticalLaneWidth,
  };
}
