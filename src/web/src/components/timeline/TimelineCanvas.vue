<script setup lang="ts">
import { computed, ref } from 'vue';
import { elements, type Project } from '@leyline/schema';
import type { EditableLayerId, FocusLayerId, TimelineLayerId } from '../../domain/workbench/timeline-nle';
import { selectIdsInBox, type SelectableItemBox } from '../../domain/workbench/timeline-nle';
import type { ProjectedActionClip, ProjectedBuffBar, ProjectedDamageClip, TimelineProjection } from '../../domain/workbench/timeline-projection';
import {
  buildRulerTicks,
  clampTimeMs,
  fitScaleForDuration,
  formatHoverTime,
  msToFrame,
  snapTimeMs,
  zoomScrollOffset,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/workbench/timeline-scale';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import type { TimelineMarker } from '../../stores/axis-editor';
import GameIcon from '../GameIcon.vue';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineTrackBlock from './TimelineTrackBlock.vue';

const props = defineProps<{
  project: Project;
  projection: TimelineProjection;
  orientation: TimelineOrientation;
  dockCollapsed?: boolean;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  selectedBuffBarId?: string;
  markers: readonly TimelineMarker[];
  cursorMs: number;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  snapEnabled: boolean;
}>();

const emit = defineEmits<{
  seek: [ms: number];
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'select-many': [ids: string[]];
  'clear-selection': [];
  'move-record': [id: string, nextMs: number];
  'shift-selection': [deltaMs: number];
  'resize-interval': [intervalId: string, edge: 'start' | 'end', nextMs: number];
  'toggle-collapse': [actorId: string];
  'toggle-lock': [layer: EditableLayerId];
  'focus-layer': [layer: FocusLayerId];
  'open-monster-editor': [];
  'zoom-scale': [nextScale: number];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-lane': [event: MouseEvent, actorId: string, layer: TimelineLayerId, timeMs: number];
  'context-ruler': [event: MouseEvent, timeMs: number];
}>();

const scrollRef = ref<HTMLElement>();
const rulerGhost = ref<{ posPx: number; label: string } | null>(null);
const marquee = ref<{ x: number; y: number; w: number; h: number } | null>(null);
const dragHud = ref<{
  guideMs: number | null;
  text: string;
  x: number;
  y: number;
  snapped: boolean;
} | null>(null);

const selectedSet = computed(() => new Set(props.selectedIds));
const dragPreview = ref<{ ids: Set<string>; deltaMs: number } | null>(null);

function previewTimeMs(id: string, baseMs: number): number {
  const preview = dragPreview.value;
  if (!preview || !preview.ids.has(id)) return baseMs;
  return clampTimeMs(baseMs + preview.deltaMs);
}

const TRACK_LEAD_PX = 14;
const displayDurationMs = computed(() => clampTimeMs(Math.max(props.projection.durationMs, props.cursorMs + 3000)));
const trackLengthPx = computed(() => Math.max(920, TRACK_LEAD_PX + Math.round(displayDurationMs.value / 1000 * props.scale) + 72));
const ticks = computed(() => buildRulerTicks(displayDurationMs.value, props.scale, props.timeUnit, props.fps));
const cursorPx = computed(() => TRACK_LEAD_PX + Math.round(props.cursorMs / 1000 * props.scale));
const subStepPx = computed(() => Math.max(8, Math.round(props.scale / 8)));
const showVerticalSubCol = computed(() => props.visibleLayers.energy || props.visibleLayers.buffs);

const monsterLaneInfo = computed(() => {
  const enemy = props.project.enemy;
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
  return TRACK_LEAD_PX + Math.round(ms / 1000 * props.scale);
}

function spanPx(ms: number): number {
  return Math.round(ms / 1000 * props.scale);
}

function msFromClient(container: HTMLElement, clientX: number, clientY: number): number {
  const rect = container.getBoundingClientRect();
  const offset = (props.orientation === 'horizontal' ? clientX - rect.left : clientY - rect.top) - TRACK_LEAD_PX;
  return clampTimeMs(offset / props.scale * 1000);
}

function snapCandidate(rawMs: number, bypass: boolean) {
  return snapTimeMs(rawMs, {
    enabled: props.snapEnabled,
    bypass,
    unit: props.timeUnit,
    fps: props.fps,
    scalePxPerSec: props.scale,
    playheadMs: props.cursorMs,
    actionEdgesMs: props.projection.actionEdgesMs,
    markersMs: props.markers.map(marker => marker.timeMs),
  });
}

function formatShortDamage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '';
  if (value >= 10000) return `${(value / 10000).toFixed(1)}万`;
  return Math.round(value).toLocaleString('zh-CN');
}

function actionTooltip(actorName: string, clip: ProjectedActionClip): string {
  const sourceLabel = clip.timingSource === 'measured'
    ? '实测帧'
    : clip.timingSource === 'override'
      ? '手动时长'
      : '参考估算时长';
  const lines = [
    `${actorName} ${clip.label}${clip.variantBadge ? ` ${clip.variantBadge}` : ''}`,
    formatHoverTime(clip.timeMs, props.fps),
    `前摇 ${clip.windupMs}ms（${sourceLabel}）${clip.activeMs ? ` 持续 ${(clip.activeMs / 1000).toFixed(1)}s` : ''}${clip.cooldownMs ? ` 冷却 ${(clip.cooldownMs / 1000).toFixed(1)}s` : ''}`,
  ];
  if (clip.warningText) lines.push(`告警 ${clip.warningText}`);
  lines.push('拖拽移动 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

function damageTooltip(actorName: string, clip: ProjectedDamageClip): string {
  const lines = [
    `${actorName} ${clip.label}`,
    formatHoverTime(clip.timeMs, props.fps),
    clip.value === null ? '伤害 待确认' : `伤害 ${clip.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`,
  ];
  if (clip.isDerived) {
    lines.push(clip.hasTimeOverride ? '自动展开 已手动覆写时刻' : clip.timingSource === 'estimated' ? '自动展开 参考估算时刻' : '自动展开');
  }
  lines.push('拖拽移动 (Alt 精确 1ms) 右键菜单');
  return lines.join('\n');
}

function handleRulerMove(event: MouseEvent) {
  const target = event.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  const rawOffset = props.orientation === 'horizontal' ? event.clientX - rect.left : event.clientY - rect.top;
  const ms = clampTimeMs((rawOffset - TRACK_LEAD_PX) / props.scale * 1000);
  rulerGhost.value = {
    posPx: Math.max(TRACK_LEAD_PX, Math.round(rawOffset)),
    label: `${(ms / 1000).toFixed(2)}s / ${msToFrame(ms, props.fps)}f`,
  };
}

function clearRulerGhost() {
  rulerGhost.value = null;
}

function handleRulerPointerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  const update = (ev: PointerEvent) => {
    const raw = msFromClient(target, ev.clientX, ev.clientY);
    emit('seek', snapCandidate(raw, ev.altKey).timeMs);
  };
  update(event);
  const cleanup = () => {
    target.removeEventListener('pointermove', update);
    target.removeEventListener('pointerup', cleanup);
    target.removeEventListener('pointercancel', cleanup);
  };
  target.addEventListener('pointermove', update);
  target.addEventListener('pointerup', cleanup, { once: true });
  target.addEventListener('pointercancel', cleanup, { once: true });
}

function handleRulerContext(event: MouseEvent) {
  const target = event.currentTarget as HTMLElement;
  emit('context-ruler', event, msFromClient(target, event.clientX, event.clientY));
}

function handleLaneContext(event: MouseEvent, actorId: string, layer: TimelineLayerId) {
  if ((event.target as HTMLElement).closest('[data-record-id]')) return;
  const target = event.currentTarget as HTMLElement;
  emit('context-lane', event, actorId, layer, msFromClient(target, event.clientX, event.clientY));
}

function handleLanePointerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  if ((event.target as HTMLElement).closest('[data-record-id]')) return;
  const lane = event.currentTarget as HTMLElement;
  const scroller = scrollRef.value;
  if (!scroller) return;

  const startX = event.clientX;
  const startY = event.clientY;
  const scrollRect = scroller.getBoundingClientRect();
  let dragged = false;

  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!dragged && Math.hypot(dx, dy) < 6) return;
    dragged = true;
    const x1 = startX - scrollRect.left + scroller.scrollLeft;
    const y1 = startY - scrollRect.top + scroller.scrollTop;
    const x2 = ev.clientX - scrollRect.left + scroller.scrollLeft;
    const y2 = ev.clientY - scrollRect.top + scroller.scrollTop;
    marquee.value = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1),
    };
  };

  const end = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
    if (!dragged) {
      const raw = msFromClient(lane, ev.clientX, ev.clientY);
      emit('seek', ev.altKey ? raw : snapCandidate(raw, false).timeMs);
      emit('clear-selection');
      return;
    }
    const box = {
      left: Math.min(startX, ev.clientX),
      right: Math.max(startX, ev.clientX),
      top: Math.min(startY, ev.clientY),
      bottom: Math.max(startY, ev.clientY),
    };
    const items: SelectableItemBox[] = [];
    scroller.querySelectorAll<HTMLElement>('[data-record-id]').forEach(node => {
      const id = node.dataset.recordId;
      if (!id || id.startsWith('state:')) return;
      const rect = node.getBoundingClientRect();
      items.push({ id, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    });
    const hit = selectIdsInBox(items, box);
    if (hit.length) emit('select-many', hit);
    marquee.value = null;
  };

  const cancel = () => {
    marquee.value = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
}

function startRecordDrag(
  event: PointerEvent,
  id: string,
  actorId: string,
  startTimeMs: number,
  layer: EditableLayerId,
) {
  if (event.button !== 0 || props.lockedLayers[layer]) return;
  event.stopPropagation();
  const isSelected = selectedSet.value.has(id);
  if (!isSelected && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    emit('select-record', id, actorId, false, false);
  }
  const multiDrag = isSelected && props.selectedIds.length > 1;
  const target = event.currentTarget as HTMLElement;
  const startAxis = props.orientation === 'horizontal' ? event.clientX : event.clientY;
  target.setPointerCapture(event.pointerId);
  let nextMs = startTimeMs;
  let moved = false;

  const snapReason: Record<string, string> = {
    playhead: '吸附播放头',
    'action-edge': '吸附动作边',
    marker: '吸附标记',
    grid: '',
    exact: '精确 1ms',
  };

  const move = (ev: PointerEvent) => {
    const curAxis = props.orientation === 'horizontal' ? ev.clientX : ev.clientY;
    if (!moved && Math.abs(curAxis - startAxis) < 4) return;
    moved = true;
    const rawDeltaMs = (curAxis - startAxis) / props.scale * 1000;
    const rawTarget = clampTimeMs(startTimeMs + rawDeltaMs);
    const snapped = snapCandidate(rawTarget, ev.altKey);
    nextMs = snapped.timeMs;

    const delta = nextMs - startTimeMs;
    dragPreview.value = {
      ids: multiDrag ? new Set(props.selectedIds) : new Set([id]),
      deltaMs: delta,
    };

    const showGuide = snapped.snappedTo === 'playhead' || snapped.snappedTo === 'action-edge' || snapped.snappedTo === 'marker';
    const note = snapReason[snapped.snappedTo];
    dragHud.value = {
      guideMs: showGuide ? nextMs : null,
      text: `${(nextMs / 1000).toFixed(2)}s Δ${delta >= 0 ? '+' : ''}${delta}ms${note ? ` ${note}` : ''}`,
      x: Math.min(window.innerWidth - 230, ev.clientX + 14),
      y: Math.max(10, ev.clientY - 38),
      snapped: showGuide,
    };
  };

  const end = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', end);
    target.removeEventListener('pointercancel', cancel);
    dragHud.value = null;
    dragPreview.value = null;
    if (moved && nextMs !== startTimeMs) {
      if (multiDrag) emit('shift-selection', nextMs - startTimeMs);
      else emit('move-record', id, nextMs);
    }
  };

  const cancel = () => {
    nextMs = startTimeMs;
    dragPreview.value = null;
    end();
  };

  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', end, { once: true });
  target.addEventListener('pointercancel', cancel, { once: true });
}

function startIntervalResize(
  event: PointerEvent,
  intervalId: string,
  edge: 'start' | 'end',
  initialMs: number,
) {
  if (event.button !== 0 || props.lockedLayers.state) return;
  event.stopPropagation();
  const startAxis = props.orientation === 'horizontal' ? event.clientX : event.clientY;
  let nextMs = initialMs;
  const move = (ev: PointerEvent) => {
    const curAxis = props.orientation === 'horizontal' ? ev.clientX : ev.clientY;
    const raw = clampTimeMs(initialMs + (curAxis - startAxis) / props.scale * 1000);
    nextMs = snapCandidate(raw, ev.altKey).timeMs;
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', cancel);
  };
  const end = () => {
    cleanup();
    if (nextMs !== initialMs) emit('resize-interval', intervalId, edge, nextMs);
  };
  const cancel = () => {
    cleanup();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end, { once: true });
  window.addEventListener('pointercancel', cancel, { once: true });
}

function handleWheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const scroller = scrollRef.value;
  const factor = event.deltaY < 0 ? 1.15 : 0.87;
  const nextScale = Math.max(24, Math.min(240, Math.round(props.scale * factor)));
  if (nextScale === props.scale) return;
  if (scroller) {
    const currentScroll = props.orientation === 'horizontal' ? scroller.scrollLeft : scroller.scrollTop;
    const viewport = props.orientation === 'horizontal' ? scroller.clientWidth : scroller.clientHeight;
    const nextScroll = zoomScrollOffset(props.cursorMs, props.scale, nextScale, currentScroll, viewport);
    emit('zoom-scale', nextScale);
    requestAnimationFrame(() => {
      if (props.orientation === 'horizontal') scroller.scrollLeft = nextScroll;
      else scroller.scrollTop = nextScroll;
    });
  } else {
    emit('zoom-scale', nextScale);
  }
}

function computeFitScale(): number {
  const scroller = scrollRef.value;
  const viewport = scroller
    ? (props.orientation === 'horizontal' ? Math.max(360, scroller.clientWidth - 118) : Math.max(320, scroller.clientHeight - 48))
    : 760;
  return fitScaleForDuration(props.projection.activeSpanMs || 15000, viewport);
}

defineExpose({ computeFitScale });

const subTrackOrder: { id: TimelineLayerId; label: string; statIcon: string; editable: boolean }[] = [
  { id: 'action', label: '动作', statIcon: 'attack', editable: true },
  { id: 'damage', label: '伤害', statIcon: 'critDamage', editable: true },
  { id: 'buffs', label: '增益', statIcon: 'attackPercent', editable: false },
  { id: 'energy', label: '充能', statIcon: 'energyRecharge', editable: true },
  { id: 'state', label: '状态', statIcon: 'cooldownReduction', editable: true },
];

function visibleSubTracks(actorId: string) {
  const enabled = subTrackOrder.filter(item => props.visibleLayers[item.id]);
  if (props.collapsedActors[actorId]) return enabled.slice(0, 1);
  return enabled;
}

function isSlimLane(actorId: string, subId: TimelineLayerId): boolean {
  const lane = props.projection.byActor.get(actorId);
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
  for (const [actorId, lane] of props.projection.byActor.entries()) {
    const rowEnds: number[] = [];
    const items: (ProjectedDamageClip & { row: number })[] = [];
    for (const clip of lane.damages) {
      const x = pxAt(previewTimeMs(clip.id, clip.timeMs));
      let row = rowEnds.findIndex(endPx => endPx <= x - 8);
      if (row === -1) {
        row = rowEnds.length;
        rowEnds.push(x + 8);
      } else {
        rowEnds[row] = x + 8;
      }
      items.push({ ...clip, row });
    }
    result.set(actorId, { items, rowCount: Math.max(1, rowEnds.length) });
  }
  return result;
});

function damageLaneHeight(actorId: string): number {
  const layout = damageLayoutByActor.value.get(actorId);
  if (!layout || !layout.items.length) return 24;
  return layout.rowCount === 1 ? 34 : Math.max(34, layout.rowCount * 22 + 8);
}

function laneDynamicStyle(actorId: string, subId: TimelineLayerId): Record<string, string> | undefined {
  if (subId === 'buffs') {
    const lane = props.projection.byActor.get(actorId);
    return { height: `${buffLaneHeight(lane?.buffRowCount ?? 1, Boolean(lane?.buffs.length))}px` };
  }
  if (subId === 'damage') {
    return { height: `${damageLaneHeight(actorId)}px` };
  }
  return undefined;
}
</script>

<template>
  <div class="canvas-shell" :class="[`mode-${orientation}`, { 'dock-collapsed': dockCollapsed }]">
    <div
      ref="scrollRef"
      class="canvas-scroll"
      role="region"
      aria-label="时间轴轨道"
      tabindex="0"
      @wheel="handleWheel"
      @mouseleave="clearRulerGhost"
    >
      <!-- Horizontal NLE Mode -->
      <div
        v-if="orientation === 'horizontal'"
        class="h-tracks"
        :style="{ '--track-len': `${trackLengthPx}px`, '--track-lead': `${TRACK_LEAD_PX}px`, '--grid-step': `${scale}px`, '--sub-step': `${subStepPx}px` }"
      >
        <!-- Tactile 3-tier Pro Ruler -->
        <div class="h-ruler-row">
          <div class="h-sticky-head ruler-head" title="时间标尺（拖动搓轴 / 右键菜单）">
            <svg class="head-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
            <span class="ruler-unit-tag">{{ timeUnit === 'ms' ? 'ms' : timeUnit === 'frame' ? `${fps}f` : 's' }}</span>
          </div>
          <div
            class="h-ruler-scale"
            @pointerdown="handleRulerPointerDown"
            @mousemove="handleRulerMove"
            @mouseleave="clearRulerGhost"
            @contextmenu.prevent="handleRulerContext"
          >
            <span
              v-for="tick in ticks"
              :key="tick.timeMs"
              :class="tick.major ? 'h-tick-major' : 'h-tick-mid'"
              :style="{ left: `${pxAt(tick.timeMs)}px` }"
            >
              <span v-if="tick.major" class="tick-lbl">{{ tick.label }}</span>
            </span>
            <span
              v-for="marker in markers"
              :key="marker.id"
              class="marker-flag"
              data-ui-badge="normal"
              :style="{ left: `${pxAt(marker.timeMs)}px` }"
            >
              {{ marker.label }}
            </span>
            <span v-if="rulerGhost" class="ruler-ghost-line" :style="{ left: `${rulerGhost.posPx}px` }" aria-hidden="true"></span>
            <span v-if="rulerGhost" class="ruler-ghost-pill" data-ui-badge="normal" :style="{ left: `${rulerGhost.posPx}px` }">{{ rulerGhost.label }}</span>
            <span class="playhead-cap" :style="{ left: `${cursorPx}px` }" aria-hidden="true"></span>
          </div>
        </div>

        <!-- Global full-height continuous Playhead & Snap Guide & Markers -->
        <span
          v-for="marker in markers"
          :key="`line-${marker.id}`"
          class="global-marker-line"
          :style="{ left: `calc(var(--head-w) + ${pxAt(marker.timeMs)}px)` }"
          aria-hidden="true"
        ></span>
        <span
          class="global-playhead"
          :style="{ left: `calc(var(--head-w) + ${cursorPx}px)` }"
          aria-hidden="true"
        ></span>
        <span
          v-if="dragHud?.guideMs !== null && dragHud?.guideMs !== undefined"
          class="global-snap-guide"
          :style="{ left: `calc(var(--head-w) + ${pxAt(dragHud.guideMs)}px)` }"
          aria-hidden="true"
        ></span>

        <!-- Top Monster State Layer (Level, Def Shred, Resistances) -->
        <div v-if="visibleLayers.monster" class="h-lane-row monster-row">
          <div
            class="h-sticky-head lane-head"
            :class="{ focused: focusLayer === 'monster' }"
            :title="`怪物状态层 (F6)\n点击聚焦并调整怪物等级与元素抗性`"
            @click="emit('focus-layer', 'monster')"
          >
            <span class="lane-head-lbl">
              <GameIcon kind="stats" id="defense" :size="15" />
              <span>怪物</span>
            </span>
          </div>
          <div
            class="h-lane monster-lane"
            @click="emit('open-monster-editor')"
          >
            <div class="monster-strip">
              <span class="m-pill level">Lv.{{ monsterLaneInfo.level }}</span>
              <span v-if="monsterLaneInfo.defRed" class="m-pill">减防 {{ monsterLaneInfo.defRed }}%</span>
              <span v-if="monsterLaneInfo.defIgn" class="m-pill">无视 {{ monsterLaneInfo.defIgn }}%</span>
              <span
                v-for="res in monsterLaneInfo.resistances"
                :key="res.element"
                class="m-pill res"
                :data-element="res.element === 'physical' ? 'geo' : res.element"
                :class="{ custom: Math.abs(res.pct - 10) > 1e-6 }"
              >
                {{ res.label }} {{ res.pct }}%
              </span>
              <button
                type="button"
                class="ui-action soft m-edit-btn"
                data-size="sm"
                data-accent="pyro"
                @click.stop="emit('open-monster-editor')"
              >
                调抗性
              </button>
            </div>
          </div>
        </div>

        <!-- Top Target Aura Slot -->
        <div v-if="visibleLayers.auras" class="h-lane-row aura-row">
          <div class="h-sticky-head lane-head" title="目标附着层 (F5)">
            <span class="lane-head-lbl">
              <GameIcon kind="stats" id="elementalMastery" :size="15" />
              <span>附着</span>
            </span>
          </div>
          <div
            class="h-lane aura-lane"
            @pointerdown="handleLanePointerDown"
            @contextmenu.prevent="handleLaneContext($event, project.candidate.actors[0]?.id ?? '', 'auras')"
          >
            <div
              v-for="aura in projection.auraItems"
              :key="aura.id"
              class="aura-pill"
              :data-element="aura.element"
              :style="{ left: `${pxAt(aura.startMs)}px`, width: `${Math.max(66, spanPx(aura.endMs - aura.startMs))}px` }"
              :title="`${aura.label}\n${formatHoverTime(aura.startMs, fps)} 至 ${formatHoverTime(aura.endMs, fps)}`"
            >
              {{ aura.label }}
            </div>
          </div>
        </div>

        <!-- Per-actor compact grouped lanes -->
        <template v-for="actor in project.candidate.actors" :key="actor.id">
          <div
            class="h-group-header"
            :data-element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
          >
            <div class="h-sticky-head group-head">
              <span class="group-actor">
                <button
                  type="button"
                  class="head-icon-btn always"
                  :aria-expanded="!collapsedActors[actor.id]"
                  :aria-label="`${collapsedActors[actor.id] ? '展开' : '收起'}${actor.name ?? '角色'}子轨`"
                  :title="`${collapsedActors[actor.id] ? '展开' : '收起'}子轨`"
                  @click="emit('toggle-collapse', actor.id)"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path :d="collapsedActors[actor.id] ? 'm9 6 6 6-6 6' : 'm6 9 6 6 6-6'" />
                  </svg>
                </button>
                <span class="group-actor-name">{{ actor.name ?? actor.build?.character.identity.name ?? '角色' }}</span>
              </span>
            </div>
            <div
              class="h-group-banner"
              @pointerdown="handleLanePointerDown"
              @contextmenu.prevent="handleLaneContext($event, actor.id, 'action')"
            ></div>
          </div>

          <div
            v-for="sub in visibleSubTracks(actor.id)"
            :key="`${actor.id}-${sub.id}`"
            class="h-lane-row"
            :class="{
              dim: focusLayer !== sub.id,
              locked: sub.editable && lockedLayers[sub.id as EditableLayerId],
            }"
            :data-element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
          >
            <div
              class="h-sticky-head lane-head"
              :class="[{ focused: focusLayer === sub.id, slim: isSlimLane(actor.id, sub.id) }, `head-${sub.id}`]"
              :style="laneDynamicStyle(actor.id, sub.id)"
              @click="emit('focus-layer', sub.id as FocusLayerId)"
            >
              <span class="lane-head-lbl">
                <GameIcon kind="stats" :id="sub.statIcon" :size="15" />
                <span>{{ sub.label }}</span>
              </span>
              <button
                v-if="sub.editable"
                type="button"
                class="head-icon-btn"
                :aria-pressed="lockedLayers[sub.id as EditableLayerId]"
                :aria-label="`${lockedLayers[sub.id as EditableLayerId] ? '解锁' : '锁定'}${sub.label}层`"
                :title="`${lockedLayers[sub.id as EditableLayerId] ? '解锁' : '锁定'}${sub.label}层`"
                @click.stop="emit('toggle-lock', sub.id as EditableLayerId)"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path :d="lockedLayers[sub.id as EditableLayerId] ? 'M8 11V7a4 4 0 1 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.7'" />
                </svg>
              </button>
            </div>

            <div
              class="h-lane"
              :class="[`lane-${sub.id}`, { slim: isSlimLane(actor.id, sub.id) }]"
              :style="laneDynamicStyle(actor.id, sub.id)"
              @pointerdown="handleLanePointerDown"
              @contextmenu.prevent="handleLaneContext($event, actor.id, sub.id)"
            >
              <template v-if="sub.id === 'action'">
                <span
                  v-for="(span, idx) in projection.byActor.get(actor.id)?.onFieldSpans ?? []"
                  :key="`${actor.id}-onfield-${idx}`"
                  class="onfield-span"
                  :style="{ left: `${pxAt(span.startMs)}px`, width: `${Math.max(4, spanPx((span.openEnded ? displayDurationMs : span.endMs) - span.startMs))}px` }"
                ></span>
                <TimelineTrackBlock
                  v-for="clip in projection.byActor.get(actor.id)?.actions ?? []"
                  :key="clip.id"
                  :id="clip.id"
                  kind="action"
                  orientation="horizontal"
                  :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                  :label="clip.label"
                  :variant-badge="clip.variantBadge"
                  :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
                  :windup-px="spanPx(clip.windupMs)"
                  :active-px="clip.activeMs > 0 ? spanPx(clip.activeMs) : 0"
                  :cooldown-px="clip.cooldownMs > clip.activeMs ? spanPx(clip.cooldownMs - clip.activeMs) : 0"
                  :selected="selectedSet.has(clip.id)"
                  :estimated="clip.estimated"
                  :has-warning="clip.hasWarning"
                  :tooltip="actionTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip)"
                  :locked="lockedLayers.action"
                  :accessible-label="`选择动作 ${clip.label}`"
                  @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                  @dragstart="startRecordDrag($event, clip.id, actor.id, clip.timeMs, 'action')"
                  @contextmenu="emit('context-record', $event, clip.id)"
                />
              </template>

              <template v-else-if="sub.id === 'damage'">
                <TimelineTrackBlock
                  v-for="clip in damageLayoutByActor.get(actor.id)?.items ?? []"
                  :key="clip.id"
                  :id="clip.id"
                  kind="damage"
                  orientation="horizontal"
                  :element="clip.element"
                  :label="clip.label"
                  :damage-text="formatShortDamage(clip.value)"
                  :hero="clip.share >= 0.6"
                  :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
                  :top-px="(damageLayoutByActor.get(actor.id)?.rowCount ?? 1) > 1 ? 4 + clip.row * 22 : undefined"
                  :height-px="Math.round(5 + clip.share * 9)"
                  :selected="selectedSet.has(clip.id)"
                  :tooltip="damageTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip)"
                  :locked="lockedLayers.damage"
                  :accessible-label="`选择伤害点 ${clip.label}`"
                  @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                  @dragstart="startRecordDrag($event, clip.id, actor.id, clip.timeMs, 'damage')"
                  @contextmenu="emit('context-record', $event, clip.id)"
                />
              </template>

              <template v-else-if="sub.id === 'energy'">
                <TimelineDerivedLayers
                  mode="energy-h"
                  :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                  :scale="scale"
                  :length-px="trackLengthPx"
                  :lead-px="TRACK_LEAD_PX"
                  :energy-curve="projection.byActor.get(actor.id)?.energyCurve ?? []"
                  :energy-warnings="projection.byActor.get(actor.id)?.energyWarnings ?? []"
                  :energy-items="projection.byActor.get(actor.id)?.energyItems ?? []"
                  :buffs="[]"
                />
                <TimelineTrackBlock
                  v-for="item in projection.byActor.get(actor.id)?.energyItems ?? []"
                  :key="item.id"
                  :id="item.id"
                  kind="energy"
                  orientation="horizontal"
                  :element="item.element ?? 'anemo'"
                  :label="item.label"
                  :pos-px="pxAt(previewTimeMs(item.id, item.timeMs))"
                  :selected="selectedSet.has(item.id)"
                  :tooltip="`${item.label}\n${formatHoverTime(item.timeMs, fps)}\n右键打开菜单`"
                  :locked="lockedLayers.energy"
                  :accessible-label="`选择充能记录 ${item.label}`"
                  @select="emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                  @dragstart="startRecordDrag($event, item.id, actor.id, item.timeMs, 'energy')"
                  @contextmenu="emit('context-record', $event, item.id)"
                />
              </template>

              <template v-else-if="sub.id === 'buffs'">
                <TimelineDerivedLayers
                  mode="buffs-h"
                  :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                  :scale="scale"
                  :length-px="trackLengthPx"
                  :lead-px="TRACK_LEAD_PX"
                  :selected-ids="selectedIds"
                  :selected-buff-bar-id="selectedBuffBarId"
                  :energy-curve="[]"
                  :energy-warnings="[]"
                  :buffs="projection.byActor.get(actor.id)?.buffs ?? []"
                  @select-buff="(ev, bar) => emit('select-buff', bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
                  @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
                />
              </template>

              <template v-else>
                <TimelineTrackBlock
                  v-for="item in projection.byActor.get(actor.id)?.states ?? []"
                  :key="item.id"
                  :id="item.id"
                  :kind="item.kind === 'interval' ? 'state-interval' : 'state-event'"
                  orientation="horizontal"
                  :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                  :label="item.label"
                  :pos-px="pxAt(item.kind === 'event' ? previewTimeMs(item.id, item.startMs) : item.startMs)"
                  :span-px="spanPx(item.endMs - item.startMs)"
                  :selected="selectedSet.has(item.id)"
                  :tooltip="`${item.label}\n${formatHoverTime(item.startMs, fps)} 至 ${formatHoverTime(item.endMs, fps)}`"
                  :locked="lockedLayers.state"
                  :accessible-label="`选择状态 ${item.label}`"
                  @select="item.kind === 'event' ? emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey) : undefined"
                  @dragstart="item.kind === 'event' ? startRecordDrag($event, item.id, actor.id, item.startMs, 'state') : undefined"
                  @resizestart="(ev, edge) => item.intervalId ? startIntervalResize(ev, item.intervalId, edge, edge === 'start' ? item.startMs : item.endMs) : undefined"
                  @contextmenu="item.kind === 'event' ? emit('context-record', $event, item.id) : undefined"
                />
              </template>
            </div>
          </div>
        </template>
      </div>

      <!-- Vertical Waterfall Mode (Canvas Left + Inspector Right) -->
      <div
        v-else
        class="v-shell"
        :style="{ '--grid-step': `${scale}px` }"
      >
        <div v-if="visibleLayers.monster" class="v-monster-bar" @click="emit('open-monster-editor')">
          <span class="lane-head-lbl">
            <GameIcon kind="stats" id="defense" :size="15" />
            <span>怪物</span>
          </span>
          <div class="monster-strip">
            <span class="m-pill level">Lv.{{ monsterLaneInfo.level }}</span>
            <span v-if="monsterLaneInfo.defRed" class="m-pill">减防 {{ monsterLaneInfo.defRed }}%</span>
            <span v-if="monsterLaneInfo.defIgn" class="m-pill">无视 {{ monsterLaneInfo.defIgn }}%</span>
            <span
              v-for="res in monsterLaneInfo.resistances"
              :key="res.element"
              class="m-pill res"
              :data-element="res.element === 'physical' ? 'geo' : res.element"
              :class="{ custom: Math.abs(res.pct - 10) > 1e-6 }"
            >
              {{ res.label }} {{ res.pct }}%
            </span>
            <button
              type="button"
              class="ui-action soft m-edit-btn"
              data-size="sm"
              data-accent="pyro"
              @click.stop="emit('open-monster-editor')"
            >
              调抗性
            </button>
          </div>
        </div>

        <div class="v-grid">
          <div class="v-ruler-col">
            <div class="v-col-head" title="时间标尺（拖动搓轴 / 右键菜单）">
              <svg class="head-svg" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
            </div>
            <div
              class="v-ruler-body"
              :style="{ height: `${trackLengthPx}px` }"
              @pointerdown="handleRulerPointerDown"
              @mousemove="handleRulerMove"
              @mouseleave="clearRulerGhost"
              @contextmenu.prevent="handleRulerContext"
            >
              <div
                v-for="tick in ticks"
                :key="tick.timeMs"
                :class="tick.major ? 'v-tick' : 'v-tick-mid'"
                :style="{ top: `${pxAt(tick.timeMs)}px` }"
              >
                {{ tick.label }}
              </div>
              <span
                v-for="marker in markers"
                :key="marker.id"
                class="v-marker-flag"
                data-ui-badge="mini"
                :style="{ top: `${pxAt(marker.timeMs)}px` }"
              >
                {{ marker.label }}
              </span>
              <span v-if="rulerGhost" class="v-ghost-pill" data-ui-badge="mini" :style="{ top: `${rulerGhost.posPx}px` }">{{ rulerGhost.label }}</span>
              <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
            </div>
          </div>

          <div v-if="visibleLayers.auras" class="v-aura-col">
            <div class="v-col-head">附着</div>
            <div
              class="v-lane-body"
              :style="{ height: `${trackLengthPx}px` }"
              @pointerdown="handleLanePointerDown"
              @contextmenu.prevent="handleLaneContext($event, project.candidate.actors[0]?.id ?? '', 'auras')"
            >
              <div
                v-for="aura in projection.auraItems"
                :key="aura.id"
                class="v-aura-item"
                :data-element="aura.element"
                :style="{ top: `${pxAt(aura.startMs)}px`, height: `${Math.max(24, spanPx(aura.endMs - aura.startMs))}px` }"
                :title="aura.label"
              >
                {{ aura.label }}
              </div>
              <span
                v-for="marker in markers"
                :key="`vm-aura-${marker.id}`"
                class="v-marker-line"
                :style="{ top: `${pxAt(marker.timeMs)}px` }"
                aria-hidden="true"
              ></span>
              <span
                v-if="dragHud?.guideMs !== null && dragHud?.guideMs !== undefined"
                class="v-snap-guide"
                :style="{ top: `${pxAt(dragHud.guideMs)}px` }"
                aria-hidden="true"
              ></span>
              <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
            </div>
          </div>

          <div
            v-for="actor in project.candidate.actors"
            :key="actor.id"
            class="v-actor-group"
            :data-element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
          >
            <div class="v-main-col">
              <div class="v-col-head actor-col-head">
                <GameIcon
                  kind="characters"
                  :id="actor.build?.character.id"
                  :name="actor.name"
                  :size="22"
                />
                <span class="group-actor-name">{{ actor.name ?? actor.build?.character.identity.name ?? '角色' }}</span>
              </div>
              <div
                class="v-lane-body"
                :style="{ height: `${trackLengthPx}px` }"
                @pointerdown="handleLanePointerDown"
                @contextmenu.prevent="handleLaneContext($event, actor.id, 'action')"
              >
                <span
                  v-for="(span, idx) in visibleLayers.action ? (projection.byActor.get(actor.id)?.onFieldSpans ?? []) : []"
                  :key="`${actor.id}-vonfield-${idx}`"
                  class="v-onfield-span"
                  :style="{ top: `${pxAt(span.startMs)}px`, height: `${Math.max(4, spanPx((span.openEnded ? displayDurationMs : span.endMs) - span.startMs))}px` }"
                  aria-hidden="true"
                ></span>
                <span
                  v-for="marker in markers"
                  :key="`vm-${actor.id}-${marker.id}`"
                  class="v-marker-line"
                  :style="{ top: `${pxAt(marker.timeMs)}px` }"
                  aria-hidden="true"
                ></span>
                <span
                  v-if="dragHud?.guideMs !== null && dragHud?.guideMs !== undefined"
                  class="v-snap-guide"
                  :style="{ top: `${pxAt(dragHud.guideMs)}px` }"
                  aria-hidden="true"
                ></span>
                <template v-if="visibleLayers.action">
                  <TimelineTrackBlock
                    v-for="clip in projection.byActor.get(actor.id)?.actions ?? []"
                    :key="clip.id"
                    :id="clip.id"
                    kind="action"
                    orientation="vertical"
                    :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                    :label="clip.label"
                    :variant-badge="clip.variantBadge"
                    :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
                    :windup-px="spanPx(clip.windupMs)"
                    :active-px="clip.activeMs > 0 ? spanPx(clip.activeMs) : 0"
                    :cooldown-px="clip.cooldownMs > clip.activeMs ? spanPx(clip.cooldownMs - clip.activeMs) : 0"
                    :selected="selectedSet.has(clip.id)"
                    :estimated="clip.estimated"
                    :has-warning="clip.hasWarning"
                    :tooltip="actionTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip)"
                    :locked="lockedLayers.action"
                    :accessible-label="`选择动作 ${clip.label}`"
                    @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                    @dragstart="startRecordDrag($event, clip.id, actor.id, clip.timeMs, 'action')"
                    @contextmenu="emit('context-record', $event, clip.id)"
                  />
                </template>
                <template v-if="visibleLayers.damage">
                  <TimelineTrackBlock
                    v-for="clip in projection.byActor.get(actor.id)?.damages ?? []"
                    :key="clip.id"
                    :id="clip.id"
                    kind="damage"
                    orientation="vertical"
                    :element="clip.element"
                    :label="clip.shortLabel"
                    :damage-text="formatShortDamage(clip.value)"
                    :hero="clip.share >= 0.6"
                    :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
                    :selected="selectedSet.has(clip.id)"
                    :tooltip="damageTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip)"
                    :locked="lockedLayers.damage"
                    :accessible-label="`选择伤害点 ${clip.label}`"
                    @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                    @dragstart="startRecordDrag($event, clip.id, actor.id, clip.timeMs, 'damage')"
                    @contextmenu="emit('context-record', $event, clip.id)"
                  />
                </template>
                <template v-if="visibleLayers.energy">
                  <TimelineTrackBlock
                    v-for="item in projection.byActor.get(actor.id)?.energyItems ?? []"
                    :key="item.id"
                    :id="item.id"
                    kind="energy"
                    orientation="vertical"
                    :element="item.element ?? 'anemo'"
                    :label="item.label"
                    :pos-px="pxAt(previewTimeMs(item.id, item.timeMs))"
                    :selected="selectedSet.has(item.id)"
                    :tooltip="`${item.label}\n${formatHoverTime(item.timeMs, fps)}\n右键打开菜单`"
                    :locked="lockedLayers.energy"
                    :accessible-label="`选择充能记录 ${item.label}`"
                    @select="emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                    @dragstart="startRecordDrag($event, item.id, actor.id, item.timeMs, 'energy')"
                    @contextmenu="emit('context-record', $event, item.id)"
                  />
                </template>
                <template v-if="visibleLayers.state">
                  <TimelineTrackBlock
                    v-for="item in projection.byActor.get(actor.id)?.states ?? []"
                    :key="item.id"
                    :id="item.id"
                    :kind="item.kind === 'interval' ? 'state-interval' : 'state-event'"
                    orientation="vertical"
                    :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                    :label="item.label"
                    :pos-px="pxAt(item.kind === 'event' ? previewTimeMs(item.id, item.startMs) : item.startMs)"
                    :span-px="spanPx(item.endMs - item.startMs)"
                    :selected="selectedSet.has(item.id)"
                    :tooltip="`${item.label}\n${formatHoverTime(item.startMs, fps)}`"
                    :locked="lockedLayers.state"
                    :accessible-label="`选择状态 ${item.label}`"
                    @select="item.kind === 'event' ? emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey) : undefined"
                    @dragstart="item.kind === 'event' ? startRecordDrag($event, item.id, actor.id, item.startMs, 'state') : undefined"
                    @resizestart="(ev, edge) => item.intervalId ? startIntervalResize(ev, item.intervalId, edge, edge === 'start' ? item.startMs : item.endMs) : undefined"
                    @contextmenu="item.kind === 'event' ? emit('context-record', $event, item.id) : undefined"
                  />
                </template>
                <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
              </div>
            </div>

            <div v-if="showVerticalSubCol" class="v-sub-col" aria-label="辅助图层细子列">
              <div class="v-col-head sub-head" :title="visibleLayers.energy && visibleLayers.buffs ? '充能与增益细子列' : visibleLayers.energy ? '充能折线' : '增益覆盖'">
                <GameIcon v-if="visibleLayers.energy" kind="stats" id="energyRecharge" :size="14" />
                <GameIcon v-if="visibleLayers.buffs" kind="stats" id="attackPercent" :size="14" />
              </div>
              <div
                class="v-lane-body"
                :style="{ height: `${trackLengthPx}px` }"
                @pointerdown="handleLanePointerDown"
              >
                <TimelineDerivedLayers
                  mode="subcol-v"
                  :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
                  :scale="scale"
                  :length-px="trackLengthPx"
                  :lead-px="TRACK_LEAD_PX"
                  :selected-ids="selectedIds"
                  :selected-buff-bar-id="selectedBuffBarId"
                  :energy-curve="projection.byActor.get(actor.id)?.energyCurve ?? []"
                  :energy-warnings="projection.byActor.get(actor.id)?.energyWarnings ?? []"
                  :buffs="projection.byActor.get(actor.id)?.buffs ?? []"
                  :show-energy="visibleLayers.energy"
                  :show-buffs="visibleLayers.buffs"
                  @select-buff="(ev, bar) => emit('select-buff', bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
                  @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
                />
                <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Marquee selection overlay -->
      <div
        v-if="marquee"
        class="marquee-box"
        :style="{ left: `${marquee.x}px`, top: `${marquee.y}px`, width: `${marquee.w}px`, height: `${marquee.h}px` }"
      ></div>
    </div>

    <!-- Live Drag Delta & Snap HUD -->
    <div
      v-if="dragHud"
      class="drag-hud"
      :class="{ snapped: dragHud.snapped }"
      :style="{ left: `${dragHud.x}px`, top: `${dragHud.y}px` }"
    >
      {{ dragHud.text }}
    </div>
  </div>
</template>

<style scoped>
.canvas-shell,
.canvas-shell *,
.canvas-shell *::before,
.canvas-shell *::after {
  box-sizing: border-box;
}

.canvas-shell {
  --head-w: 112px;
  --track-lead: 14px;
  position: relative;
  min-width: 0;
  overflow: hidden;
  background: var(--surface-raised);
  font-size: var(--font-timeline-compact);
}

.canvas-scroll {
  overflow: auto;
  height: clamp(460px, calc(100vh - 270px), 900px);
  position: relative;
  font-variant-numeric: tabular-nums;
  background: var(--surface-subtle);
  outline: none;
}

.canvas-shell.dock-collapsed .canvas-scroll {
  height: clamp(540px, calc(100vh - 205px), 980px);
}

.canvas-shell.mode-vertical .canvas-scroll {
  height: clamp(540px, calc(100vh - 205px), 980px);
}

.canvas-scroll:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

/* Horizontal NLE Layout (Pixel-aligned track width + sticky header) */
.h-tracks {
  width: max(100%, calc(var(--head-w) + var(--track-len)));
  min-width: 100%;
  min-height: 100%;
  position: relative;
  background-color: var(--surface-subtle);
  background-image: repeating-linear-gradient(
    90deg,
    color-mix(in srgb, var(--line) 42%, transparent) 0 1px,
    transparent 1px var(--grid-step)
  );
  background-position: calc(var(--head-w) + var(--track-lead)) 0;
}

.h-ruler-row,
.h-group-header,
.h-lane-row {
  display: flex;
  width: 100%;
}

/* Tactile 3-tier Pro Ruler */
.h-ruler-row {
  position: sticky;
  top: 0;
  z-index: 12;
  height: 38px;
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 34%, var(--line));
  box-shadow: 0 2px 8px color-mix(in srgb, var(--ink) 7%, transparent);
}

.h-sticky-head {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 22%, var(--line));
  padding: 0 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 4%, transparent);
}

.ruler-head {
  z-index: 14;
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  color: var(--muted);
  justify-content: center;
  gap: 5px;
  font-weight: 700;
}

.ruler-unit-tag {
  font-size: var(--font-timeline-compact);
  color: var(--element-hydro-deep);
}

.head-svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.h-ruler-scale {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  cursor: ew-resize;
  user-select: none;
  background-image: repeating-linear-gradient(
    90deg,
    color-mix(in srgb, var(--muted) 22%, transparent) 0 1px,
    transparent 1px var(--sub-step)
  );
  background-size: 100% 5px;
  background-position: var(--track-lead) bottom;
  background-repeat: no-repeat;
}

.h-tick-major {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
}

.h-tick-major::before {
  content: '';
  position: absolute;
  left: 0;
  bottom: 0;
  width: 1px;
  height: 12px;
  background: color-mix(in srgb, var(--muted) 56%, transparent);
}

.tick-lbl {
  position: absolute;
  top: 3px;
  left: 5px;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1.15;
  white-space: nowrap;
}

.h-tick-mid {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 8px;
  background: color-mix(in srgb, var(--muted) 36%, transparent);
  pointer-events: none;
}

/* Global full-height playhead, markers & magnetic snap guide */
.global-playhead {
  position: absolute;
  top: 38px;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: linear-gradient(180deg, var(--element-pyro-deep) 0%, color-mix(in srgb, var(--element-pyro-primary) 75%, transparent) 100%);
  box-shadow: 0 0 6px color-mix(in srgb, var(--element-pyro-primary) 35%, transparent);
  pointer-events: none;
  z-index: 8;
}

.global-marker-line {
  position: absolute;
  top: 38px;
  bottom: 0;
  border-left: 1px dashed var(--element-geo-primary);
  pointer-events: none;
  z-index: 4;
}

.global-snap-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 2px dashed var(--element-hydro-deep);
  pointer-events: none;
  z-index: 11;
}

.ruler-ghost-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: color-mix(in srgb, var(--element-hydro-deep) 65%, transparent);
  pointer-events: none;
  z-index: 10;
}

.ruler-ghost-pill {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge);
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
  z-index: 11;
}

.h-group-header {
  border-top: 1px solid var(--line);
}

.group-head {
  height: 28px;
  background: var(--el-light);
  border-left: 3px solid var(--el-primary);
  color: var(--el-deep);
  font-weight: 700;
  padding-left: 5px;
}

.group-actor {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.group-actor-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.h-group-banner {
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 28px;
  background: linear-gradient(90deg, color-mix(in srgb, var(--el-light) 38%, var(--surface-raised)) 0%, var(--surface-raised) 36%);
  position: relative;
}

.h-lane-row {
  border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
}

.h-lane-row.dim .h-lane {
  background-color: color-mix(in srgb, var(--surface-subtle) 55%, var(--surface-raised));
}

.h-lane-row.locked .h-lane {
  background-image: repeating-linear-gradient(-45deg, transparent 0 8px, color-mix(in srgb, var(--muted) 8%, transparent) 8px 16px);
}

.lane-head {
  height: 40px;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
}

.lane-head.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 46%, var(--surface));
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.lane-head-lbl {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.h-lane {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 40px;
  cursor: crosshair;
  background-color: var(--surface-raised);
  background-image: repeating-linear-gradient(
    90deg,
    color-mix(in srgb, var(--line) 54%, transparent) 0 1px,
    transparent 1px var(--grid-step)
  );
  background-position: var(--track-lead) 0;
}

.head-damage,
.lane-damage { height: 34px; }
.head-energy,
.lane-energy { height: 38px; }
.head-state,
.lane-state { height: 34px; }
.lane-head.slim,
.h-lane.slim { height: 24px; }

.aura-row .lane-head,
.aura-lane {
  height: 30px;
}

.lane-head-lbl :deep(.stats),
.sub-head :deep(.stats) {
  color: inherit;
}

.monster-row .lane-head,
.monster-lane {
  height: 36px;
}

.monster-lane {
  display: flex;
  align-items: center;
  padding: 0 10px;
  cursor: pointer;
  background-color: color-mix(in srgb, var(--element-pyro-light) 26%, var(--surface));
}

.monster-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.m-pill {
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
}

.m-pill.level {
  border-color: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.m-pill.res {
  color: var(--muted);
  font-weight: 600;
}

.m-pill.res.custom {
  border-color: var(--el-primary);
  background: var(--el-light);
  color: var(--el-deep);
  font-weight: 700;
}

.m-edit-btn {
  margin-left: 4px;
}

.aura-lane {
  background-color: color-mix(in srgb, var(--element-cryo-light) 22%, var(--surface));
}

.lane-buffs {
  background-color: color-mix(in srgb, var(--element-geo-light) 18%, var(--surface-raised));
}

.head-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  opacity: 0.38;
  flex-shrink: 0;
}

.head-icon-btn svg {
  width: 13px;
  height: 13px;
}

.h-sticky-head:hover .head-icon-btn,
.head-icon-btn:focus-visible,
.head-icon-btn[aria-pressed='true'],
.head-icon-btn.always {
  opacity: 1;
}

.head-icon-btn:hover {
  background: var(--surface-subtle);
  border-color: var(--line);
  color: var(--ink);
}

.head-icon-btn[aria-pressed='true'] {
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
  color: var(--element-pyro-deep);
}

.onfield-span {
  position: absolute;
  top: 2px;
  bottom: 2px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-light) 48%, transparent);
  border-bottom: 2px solid color-mix(in srgb, var(--el-primary) 72%, transparent);
  pointer-events: none;
}

.aura-pill {
  position: absolute;
  top: 3px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  color: var(--el-deep);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  z-index: 2;
}

/* Vertical Waterfall Layout */
.v-shell {
  display: grid;
  min-width: max-content;
}

.v-monster-bar {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 12;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--element-pyro-light) 26%, var(--surface));
  cursor: pointer;
}

.v-grid {
  display: flex;
  min-width: max-content;
  position: relative;
}

.v-ruler-col {
  width: 68px;
  flex-shrink: 0;
  position: sticky;
  left: 0;
  z-index: 10;
  background: linear-gradient(90deg, var(--surface) 0%, var(--surface-subtle) 100%);
  border-right: 1px solid color-mix(in srgb, var(--muted) 32%, var(--line));
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 5%, transparent);
}

.v-col-head {
  position: sticky;
  top: 0;
  z-index: 9;
  height: 36px;
  padding: 0 8px;
  background: var(--surface-subtle);
  border-bottom: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-weight: 700;
  white-space: nowrap;
}

.v-ruler-col .v-col-head {
  z-index: 11;
  color: var(--muted);
}

.v-ruler-body,
.v-lane-body {
  position: relative;
  cursor: crosshair;
}

.v-lane-body {
  background-image: repeating-linear-gradient(180deg, color-mix(in srgb, var(--line) 48%, transparent) 0 1px, transparent 1px var(--grid-step));
  background-position: 0 var(--track-lead);
}

.v-tick {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px solid color-mix(in srgb, var(--muted) 45%, transparent);
  padding: 2px 5px;
  color: var(--ink);
  font-weight: 700;
  pointer-events: none;
}

.v-tick-mid {
  position: absolute;
  right: 0;
  width: 10px;
  border-top: 1px solid color-mix(in srgb, var(--muted) 32%, transparent);
  pointer-events: none;
}

.v-aura-col {
  width: 92px;
  flex-shrink: 0;
  border-right: 1px solid var(--line);
  background: color-mix(in srgb, var(--element-cryo-light) 22%, var(--surface));
}

.v-aura-item {
  position: absolute;
  left: 4px;
  right: 4px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  color: var(--el-deep);
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.v-actor-group {
  display: flex;
  border-right: 1px solid var(--line);
}

.v-main-col {
  width: 162px;
  flex-shrink: 0;
}

.actor-col-head {
  background: var(--el-light);
  color: var(--el-deep);
  border-top: 3px solid var(--el-primary);
}

.v-sub-col {
  width: 40px;
  flex-shrink: 0;
  border-left: 1px dashed var(--line);
  background: color-mix(in srgb, var(--surface-subtle) 55%, var(--surface-raised));
}

.sub-head {
  padding: 0 2px;
  gap: 3px;
  color: var(--muted);
}

/* Playhead, Markers, Magnetic Snap Guide & Drag HUD */
.playhead-cap {
  position: absolute;
  top: 1px;
  transform: translateX(-50%);
  width: 14px;
  height: 15px;
  background: linear-gradient(180deg, var(--element-pyro-primary), var(--element-pyro-deep));
  clip-path: polygon(10% 0, 90% 0, 100% 55%, 50% 100%, 0 55%);
  filter: drop-shadow(0 1px 2px color-mix(in srgb, var(--element-pyro-deep) 35%, transparent));
  pointer-events: none;
  z-index: 12;
}

.v-playhead {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--element-pyro-deep);
  pointer-events: none;
  z-index: 7;
}

.v-marker-line {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed var(--element-geo-primary);
  pointer-events: none;
  z-index: 4;
}

.v-marker-flag {
  position: absolute;
  right: 2px;
  transform: translateY(-50%);
  padding: 0 4px;
  height: 15px;
  border-radius: 3px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  pointer-events: none;
  z-index: 9;
}

.v-ghost-pill {
  position: absolute;
  right: 2px;
  transform: translateY(-50%);
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  white-space: nowrap;
  pointer-events: none;
  z-index: 11;
}

.v-snap-guide {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 2px dashed var(--element-hydro-deep);
  pointer-events: none;
  z-index: 10;
}

.v-onfield-span {
  position: absolute;
  left: 2px;
  right: 2px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-light) 44%, transparent);
  border-left: 2px solid color-mix(in srgb, var(--el-primary) 72%, transparent);
  pointer-events: none;
  z-index: 1;
}

.marker-flag {
  position: absolute;
  bottom: 2px;
  padding: 0 5px;
  height: 18px;
  border-radius: 3px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-badge);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  z-index: 10;
  pointer-events: none;
}

.marquee-box {
  position: absolute;
  border: 1px solid var(--element-hydro-deep);
  background: color-mix(in srgb, var(--element-hydro-light) 45%, transparent);
  pointer-events: none;
  z-index: 14;
}

.drag-hud {
  position: fixed;
  z-index: 60;
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--ink);
  color: var(--surface-raised);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  white-space: nowrap;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--ink) 26%, transparent);
}

.drag-hud.snapped {
  background: var(--element-hydro-deep);
}

@media (max-width: 700px) {
  .canvas-shell {
    --head-w: 92px;
  }
}
</style>
