import { computed, type Ref } from 'vue';
import { elements, type Project } from '@leyline/schema';
import {
  buildRulerTicks,
  clampTimeMs,
  fitScaleForDuration,
  formatHoverTime,
  type ProjectedActionClip,
  type ProjectedDamageClip,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimelineProjection,
  type TimeUnit,
  zoomScrollOffset,
} from '../domain/timeline';
import { realElementLabel } from '../domain/shared/workbench-labels';

export const TRACK_LEAD_PX = 14;

export interface SubTrackSpec {
  id: TimelineLayerId;
  label: string;
  statIcon: string;
  editable: boolean;
}

const SUB_TRACK_ORDER: readonly SubTrackSpec[] = [
  { id: 'action', label: '动作', statIcon: 'attack', editable: true },
  { id: 'damage', label: '伤害', statIcon: 'critDamage', editable: true },
  { id: 'buffs', label: '增益', statIcon: 'attackPercent', editable: false },
  { id: 'energy', label: '充能', statIcon: 'energyRecharge', editable: true },
  { id: 'state', label: '状态', statIcon: 'cooldownReduction', editable: true },
];

export interface MonsterLaneInfo {
  level: number;
  defRed: number;
  defIgn: number;
  resistances: { element: (typeof elements)[number]; label: string; pct: number }[];
}

export function formatShortDamage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  if (value >= 10000) return `${(value / 10000).toFixed(1)}万`;
  return Math.round(value).toLocaleString('zh-CN');
}

export function actionTooltip(actorName: string, clip: ProjectedActionClip, fps: number): string {
  const sourceLabel = clip.timingSource === 'measured'
    ? '实测帧'
    : clip.timingSource === 'override'
      ? '手动时长'
      : '参考估算时长';
  const lines = [
    `${actorName} ${clip.label}${clip.variantBadge ? ` ${clip.variantBadge}` : ''}`,
    formatHoverTime(clip.timeMs, fps),
    `前摇 ${clip.windupMs}ms（${sourceLabel}）${clip.activeMs ? ` 持续 ${(clip.activeMs / 1000).toFixed(1)}s` : ''}${clip.cooldownMs ? ` 冷却 ${(clip.cooldownMs / 1000).toFixed(1)}s` : ''}`,
  ];
  if (clip.warningText) lines.push(`告警 ${clip.warningText}`);
  lines.push('拖拽移动 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

export function damageTooltip(actorName: string, clip: ProjectedDamageClip, fps: number): string {
  const lines = [
    `${actorName} ${clip.label}`,
    formatHoverTime(clip.timeMs, fps),
    clip.value === null ? '伤害 待确认' : `伤害 ${clip.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`,
  ];
  if (clip.isDerived) {
    lines.push(clip.hasTimeOverride ? '自动展开 已手动覆写时刻' : clip.timingSource === 'estimated' ? '自动展开 参考估算时刻' : '自动展开');
  }
  lines.push('拖拽移动 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

export interface TimelineCanvasViewportSource {
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  visibleLayers: Record<TimelineLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
}

export function useTimelineCanvasViewport(
  source: TimelineCanvasViewportSource,
  scrollRef: Ref<HTMLElement | undefined>,
  previewTimeMs: (id: string, baseMs: number) => number,
  onZoomScale: (nextScale: number) => void,
) {
  const displayDurationMs = computed(() => clampTimeMs(Math.max(source.projection.durationMs, source.cursorMs + 3000)));
  const trackLengthPx = computed(() => Math.max(920, TRACK_LEAD_PX + Math.round(displayDurationMs.value / 1000 * source.scale) + 72));
  const ticks = computed(() => buildRulerTicks(displayDurationMs.value, source.scale, source.timeUnit, source.fps));
  const cursorPx = computed(() => TRACK_LEAD_PX + Math.round(source.cursorMs / 1000 * source.scale));
  const subStepPx = computed(() => Math.max(8, Math.round(source.scale / 8)));
  const showVerticalSubCol = computed(() => source.visibleLayers.energy || source.visibleLayers.buffs);

  const monsterLaneInfo = computed<MonsterLaneInfo>(() => {
    const enemy = source.project.enemy;
    const level = enemy?.level ?? 100;
    const defRed = Number(((enemy?.defenseReduction ?? 0) * 100).toPrecision(10));
    const defIgn = Number(((enemy?.defenseIgnore ?? 0) * 100).toPrecision(10));
    const resistances = elements.map(el => ({
      element: el,
      label: realElementLabel(el),
      pct: Number((((enemy?.resistances[el] ?? 0.1) * 100)).toPrecision(10)),
    }));
    return { level, defRed, defIgn, resistances };
  });

  function pxAt(ms: number): number {
    return TRACK_LEAD_PX + Math.round(ms / 1000 * source.scale);
  }

  function spanPx(ms: number): number {
    return Math.round(ms / 1000 * source.scale);
  }

  function msFromClient(container: HTMLElement, clientX: number, clientY: number): number {
    const rect = container.getBoundingClientRect();
    const offset = (source.orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top) - TRACK_LEAD_PX;
    return clampTimeMs(offset / source.scale * 1000);
  }

  function handleWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const scroller = scrollRef.value;
    const factor = event.deltaY < 0 ? 1.15 : 0.87;
    const nextScale = Math.max(24, Math.min(240, Math.round(source.scale * factor)));
    if (nextScale === source.scale) return;
    if (scroller) {
      const currentScroll = source.orientation === 'horizontal' ? scroller.scrollLeft : scroller.scrollTop;
      const viewport = source.orientation === 'horizontal' ? scroller.clientWidth : scroller.clientHeight;
      const nextScroll = zoomScrollOffset(source.cursorMs, source.scale, nextScale, currentScroll, viewport);
      onZoomScale(nextScale);
      requestAnimationFrame(() => {
        if (source.orientation === 'horizontal') scroller.scrollLeft = nextScroll;
        else scroller.scrollTop = nextScroll;
      });
    } else {
      onZoomScale(nextScale);
    }
  }

  function computeFitScale(): number {
    const scroller = scrollRef.value;
    const viewport = scroller
      ? (source.orientation === 'horizontal' ? Math.max(360, scroller.clientWidth - 118) : Math.max(320, scroller.clientHeight - 48))
      : 760;
    return fitScaleForDuration(source.projection.activeSpanMs || 15000, viewport);
  }

  function visibleSubTracks(actorId: string) {
    const enabled = SUB_TRACK_ORDER.filter(item => source.visibleLayers[item.id]);
    if (source.collapsedActors[actorId]) return enabled.slice(0, 1);
    return enabled;
  }

  function isSlimLane(actorId: string, subId: TimelineLayerId): boolean {
    const lane = source.projection.byActor.get(actorId);
    if (!lane) return false;
    if (subId === 'damage') return lane.damages.length === 0;
    if (subId === 'buffs') return lane.buffs.length === 0;
    if (subId === 'state') return lane.states.length === 0;
    return false;
  }

  function buffLaneHeight(rowCount: number, hasBuffs: boolean): number {
    return hasBuffs ? Math.max(28, rowCount * 24 + 8) : 24;
  }

  const damageLayoutByActor = computed(() => {
    const result = new Map<string, { items: (ProjectedDamageClip & { row: number })[]; rowCount: number }>();
    for (const [actorId, lane] of source.projection.byActor.entries()) {
      const rowEnds: number[] = [];
      const items: (ProjectedDamageClip & { row: number })[] = [];
      for (const clip of lane.damages) {
        const pos = pxAt(previewTimeMs(clip.id, clip.timeMs));
        let row = rowEnds.findIndex(endPx => endPx <= pos - 18);
        if (row === -1) {
          row = rowEnds.length;
          rowEnds.push(pos + 18);
        } else {
          rowEnds[row] = pos + 18;
        }
        items.push({ ...clip, row });
      }
      result.set(actorId, { items, rowCount: Math.max(1, rowEnds.length) });
    }
    return result;
  });

  function verticalSubColWidth(actorId: string): number {
    if (!source.visibleLayers.buffs) return 40;
    const rows = Math.max(1, source.projection.byActor.get(actorId)?.buffRowCount ?? 1);
    return Math.max(40, 8 + rows * 9);
  }

  function damageLaneHeight(actorId: string): number {
    const layout = damageLayoutByActor.value.get(actorId);
    if (!layout || !layout.items.length) return 24;
    return layout.rowCount === 1 ? 34 : Math.max(34, layout.rowCount * 22 + 8);
  }

  function laneDynamicStyle(actorId: string, subId: TimelineLayerId): Record<string, string> | undefined {
    if (subId === 'buffs') {
      const lane = source.projection.byActor.get(actorId);
      return { height: `${buffLaneHeight(lane?.buffRowCount ?? 1, Boolean(lane?.buffs.length))}px` };
    }
    if (subId === 'damage') {
      return { height: `${damageLaneHeight(actorId)}px` };
    }
    return undefined;
  }

  return {
    displayDurationMs,
    trackLengthPx,
    ticks,
    cursorPx,
    subStepPx,
    showVerticalSubCol,
    monsterLaneInfo,
    pxAt,
    spanPx,
    msFromClient,
    handleWheel,
    computeFitScale,
    visibleSubTracks,
    isSlimLane,
    damageLayoutByActor,
    verticalSubColWidth,
    laneDynamicStyle,
  };
}
