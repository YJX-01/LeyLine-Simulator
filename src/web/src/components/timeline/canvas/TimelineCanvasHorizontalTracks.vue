<script setup lang="ts">
import type { Project } from '@leyline/schema';
import {
  formatTimelineRange,
  type EditableLayerId,
  type FocusLayerId,
  type ProjectedBuffBar,
  type ProjectedDamageClip,
  type ProjectedStateItem,
  type RulerTick,
  type SnapGuide,
  type TimelineLayerId,
  type TimelineProjection,
  type TimeUnit,
} from '../../../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../stores/axis/axis-editor';
import type { RulerGhostState } from '../../../composables/timeline/use-timeline-canvas-interaction';
import {
  TRACK_LEAD_PX,
  type MonsterLaneInfo,
  type SubTrackSpec,
} from '../../../composables/timeline/use-timeline-canvas-viewport';
import GameIcon from '../../ui/GameIcon.vue';
import TimelineCanvasMonsterBar from './TimelineCanvasMonsterBar.vue';
import TimelineCanvasRuler from './TimelineCanvasRuler.vue';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineTopLaneShell from './TimelineTopLaneShell.vue';
import TimelineTrackLaneContent from './TimelineTrackLaneContent.vue';

defineProps<{
  project: Project;
  projection: TimelineProjection;
  activeActorId: string;
  focusLayer: FocusLayerId;
  focusGlobalBuffs?: boolean;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  selectedSet: ReadonlySet<string>;
  selectedBuffBarId?: string;
  selectedStateItemId?: string;
  markers: readonly TimelineMarker[];
  timeRange?: TimelineTimeRange | null;
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  displayDurationMs: number;
  trackLengthPx: number;
  cursorPx: number;
  ticks: readonly RulerTick[];
  gridTicks: readonly RulerTick[];
  monsterLaneInfo: MonsterLaneInfo;
  rulerGhost: RulerGhostState | null;
  snapGuides: readonly SnapGuide[];
  damageLayoutByActor: ReadonlyMap<string, { items: (ProjectedDamageClip & { row: number })[]; rowCount: number }>;
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewActionRange: (actionId: string, baseStartMs: number, baseWindupMs: number) => { startMs: number; windupMs: number };
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  previewBuffRange: (recordId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  visibleSubTracks: (actorId: string) => SubTrackSpec[];
  isSlimLane: (actorId: string, subId: TimelineLayerId) => boolean;
  laneDynamicStyle: (actorId: string, subId: TimelineLayerId) => Record<string, string> | undefined;
  globalBuffLaneStyle: Record<string, string>;
}>();

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId, actorId?: string];
  'select-actor': [actorId: string];
  'toggle-collapse': [actorId: string];
  'toggle-lock': [layer: EditableLayerId];
  'open-monster-editor': [];
  'ruler-pointerdown': [event: PointerEvent, target: HTMLElement];
  'ruler-move': [event: MouseEvent, target: HTMLElement];
  'ruler-leave': [];
  'ruler-context': [event: MouseEvent, target: HTMLElement];
  'time-range-resizestart': [event: PointerEvent, edge: 'start' | 'end'];
  'inspect-time-range': [];
  'lane-pointerdown': [event: PointerEvent, lane: HTMLElement];
  'lane-context': [event: MouseEvent, actorId: string, layer: TimelineLayerId, lane: HTMLElement];
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'select-state': [item: ProjectedStateItem];
  'record-dragstart': [event: PointerEvent, id: string, actorId: string, startTimeMs: number, layer: EditableLayerId];
  'action-resizestart': [event: PointerEvent, id: string, actorId: string, startTimeMs: number, windupMs: number, edge: 'start' | 'end'];
  'buff-dragstart': [event: PointerEvent, bar: ProjectedBuffBar];
  'buff-resizestart': [event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end'];
  'state-dragstart': [event: PointerEvent, item: ProjectedStateItem];
  'interval-resizestart': [event: PointerEvent, item: ProjectedStateItem, edge: 'start' | 'end'];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-state': [event: MouseEvent, item: ProjectedStateItem];
}>();

function actorPortraitId(actor: Project['candidate']['actors'][number]): string | undefined {
  return actor.build?.character.derivedFrom?.id ?? actor.build?.character.id;
}

function actorDisplayName(actor: Project['candidate']['actors'][number]): string {
  return actor.name ?? actor.build?.character.identity.name ?? '角色';
}

function handleSubLanePointerDown(event: PointerEvent, actorId: string) {
  if (!(event.target as HTMLElement | null)?.closest('[data-record-id], [data-buff-id], [data-state-id]')) {
    emit('select-actor', actorId);
  }
  emit('lane-pointerdown', event, event.currentTarget as HTMLElement);
}
</script>

<template>
  <div
    class="h-tracks"
    :style="{ '--track-len': `${trackLengthPx}px`, '--track-lead': `${TRACK_LEAD_PX}px` }"
  >
    <TimelineCanvasRuler
      orientation="horizontal"
      :time-unit="timeUnit"
      :fps="fps"
      :track-length-px="trackLengthPx"
      :cursor-px="cursorPx"
      :ticks="ticks"
      :markers="markers"
      :time-range="timeRange"
      :ruler-ghost="rulerGhost"
      :snap-guides="snapGuides"
      :px-at="pxAt"
      @ruler-pointerdown="(ev, target) => emit('ruler-pointerdown', ev, target)"
      @ruler-move="(ev, target) => emit('ruler-move', ev, target)"
      @ruler-leave="emit('ruler-leave')"
      @ruler-context="(ev, target) => emit('ruler-context', ev, target)"
      @time-range-resizestart="(ev, edge) => emit('time-range-resizestart', ev, edge)"
      @inspect-time-range="emit('inspect-time-range')"
    />

    <svg class="h-grid-overlay" :width="trackLengthPx" aria-hidden="true">
      <line
        v-for="tick in gridTicks"
        :key="`hg-${tick.kind}-${tick.timeMs}`"
        :class="tick.major ? 'grid-line-major' : 'grid-line-medium'"
        :x1="tick.posPx + 0.5"
        y1="0"
        :x2="tick.posPx + 0.5"
        y2="100%"
      />
    </svg>

    <span
      v-if="timeRange && timeRange.endMs > timeRange.startMs"
      class="global-time-range"
      :style="{ left: `calc(var(--head-w) + ${pxAt(timeRange.startMs)}px)`, width: `${Math.max(2, pxAt(timeRange.endMs) - pxAt(timeRange.startMs))}px` }"
      aria-hidden="true"
    ></span>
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
      v-for="(guide, idx) in snapGuides"
      :key="`h-snap-${idx}-${guide.timeMs}`"
      class="global-snap-guide"
      :class="guide.kind === 'grid' ? 'is-grid' : 'is-semantic'"
      :style="{ left: `calc(var(--head-w) + ${pxAt(guide.timeMs)}px)` }"
      aria-hidden="true"
    ></span>

    <TimelineCanvasMonsterBar
      v-if="visibleLayers.monster"
      orientation="horizontal"
      :focus-layer="focusLayer"
      :monster-lane-info="monsterLaneInfo"
      :enemy-segments="projection.enemySegments"
      :display-duration-ms="displayDurationMs"
      :time-unit="timeUnit"
      :fps="fps"
      :px-at="pxAt"
      :span-px="spanPx"
      @focus-layer="emit('focus-layer', $event)"
      @open-monster-editor="emit('open-monster-editor')"
    />

    <TimelineTopLaneShell
      v-if="visibleLayers.buffs"
      orientation="horizontal"
      tone="anemo"
      l1-icon="attackPercent"
      l1-label="全局"
      l2-icon="attackPercent"
      l2-label="增益"
      head-title="全局增益轨（元素共鸣、月兆满辉与极星辉域，点击聚焦即可快捷添加）"
      :focused="focusLayer === 'buffs' && Boolean(focusGlobalBuffs)"
      clickable
      :lane-style="globalBuffLaneStyle"
      row-class="global-buff-row"
      head-class="global-buff-head"
      l1-class="h-row-l1 global-buff-l1"
      l2-class="h-row-l2 global-buff-l2"
      lane-class="global-buff-lane"
      @head-click="emit('focus-layer', 'buffs', '__global__')"
      @lane-pointerdown="(ev, lane) => { emit('select-actor', '__global__'); emit('lane-pointerdown', ev, lane); }"
      @lane-context="(ev, lane) => emit('lane-context', ev, '__global__', 'buffs', lane)"
    >
      <TimelineDerivedLayers
        mode="buffs-h"
        element="anemo"
        :scale="scale"
        :length-px="trackLengthPx"
        :lead-px="TRACK_LEAD_PX"
        :time-unit="timeUnit"
        :fps="fps"
        :locked="lockedLayers.buffs"
        :selected-ids="selectedIds"
        :selected-buff-bar-id="selectedBuffBarId"
        :energy-curve="[]"
        :energy-warnings="[]"
        :buffs="projection.globalBuffs"
        :preview-buff-range="previewBuffRange"
        @select-buff="(ev, bar) => emit('select-buff', bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
        @buff-dragstart="(ev, bar) => emit('buff-dragstart', ev, bar)"
        @buff-resizestart="(ev, bar, edge) => emit('buff-resizestart', ev, bar, edge)"
        @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
      />
    </TimelineTopLaneShell>

    <TimelineTopLaneShell
      v-if="visibleLayers.auras"
      orientation="horizontal"
      tone="cryo"
      l1-icon="elementalMastery"
      l1-label="目标"
      l2-icon="elementalMastery"
      l2-label="附着"
      head-title="目标附着层"
      row-class="aura-row"
      head-class="aura-head"
      l1-class="h-row-l1 aura-l1"
      l2-class="h-row-l2 aura-l2"
      lane-class="aura-lane"
      @lane-pointerdown="(ev, lane) => emit('lane-pointerdown', ev, lane)"
      @lane-context="(ev, lane) => emit('lane-context', ev, project.candidate.actors[0]?.id ?? '', 'auras', lane)"
    >
      <div
        v-for="aura in projection.auraItems"
        :key="aura.id"
        class="aura-pill"
        :data-element="aura.element"
        :style="{ left: `${pxAt(aura.startMs)}px`, width: `${Math.max(60, pxAt(aura.endMs) - pxAt(aura.startMs))}px` }"
        :title="`${aura.label}\n${formatTimelineRange(aura.startMs, aura.endMs, timeUnit, fps)}`"
      >
        {{ aura.label }}
      </div>
    </TimelineTopLaneShell>

    <template v-for="actor in project.candidate.actors" :key="actor.id">
      <div
        v-if="visibleSubTracks(actor.id).length"
        class="h-actor-block"
        :data-element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
        :data-actor-lane-id="actor.id"
        :data-actor-lane-name="actorDisplayName(actor)"
      >
        <div class="h-actor-sticky">
          <button
            type="button"
            class="h-actor-l1"
            :class="{ collapsed: collapsedActors[actor.id] }"
            :aria-expanded="!collapsedActors[actor.id]"
            :aria-label="`${collapsedActors[actor.id] ? '展开' : '收起'}${actorDisplayName(actor)}子轨`"
            :title="`${actorDisplayName(actor)}（点击${collapsedActors[actor.id] ? '展开' : '收起'}子轨）`"
            @click="emit('toggle-collapse', actor.id)"
          >
            <GameIcon
              kind="characters"
              :id="actorPortraitId(actor)"
              :name="actorDisplayName(actor)"
              :size="26"
            />
            <span v-if="collapsedActors[actor.id]" class="l1-collapse-dot" aria-hidden="true">+</span>
          </button>

          <div class="h-actor-l2-list">
            <div
              v-for="sub in visibleSubTracks(actor.id)"
              :key="`${actor.id}-head-${sub.id}`"
              class="h-sub-head"
              :class="[{ focused: actor.id === activeActorId && focusLayer === sub.id && !(sub.id === 'buffs' && focusGlobalBuffs), slim: isSlimLane(actor.id, sub.id) }, `head-${sub.id}`]"
              :style="laneDynamicStyle(actor.id, sub.id)"
              @click="emit('focus-layer', sub.id as FocusLayerId, actor.id)"
            >
              <span class="lane-head-lbl">
                <GameIcon kind="stats" :id="sub.statIcon" :size="13" />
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
          </div>
        </div>

        <div class="h-actor-lanes">
          <div
            v-for="sub in visibleSubTracks(actor.id)"
            :key="`${actor.id}-lane-${sub.id}`"
            class="h-lane"
            :class="[
              `lane-${sub.id}`,
              {
                slim: isSlimLane(actor.id, sub.id),
                focused: actor.id === activeActorId && focusLayer === sub.id && !(sub.id === 'buffs' && focusGlobalBuffs),
                locked: sub.editable && lockedLayers[sub.id as EditableLayerId],
              },
            ]"
            :style="laneDynamicStyle(actor.id, sub.id)"
            @pointerdown="handleSubLanePointerDown($event, actor.id)"
            @contextmenu.prevent="emit('lane-context', $event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
          >
            <TimelineTrackLaneContent
              orientation="horizontal"
              :actor-id="actor.id"
              :actor-name="actorDisplayName(actor)"
              :sub-id="sub.id"
              :lane="projection.byActor.get(actor.id)"
              :element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
              :locked-layers="lockedLayers"
              :selected-ids="selectedIds"
              :selected-set="selectedSet"
              :selected-buff-bar-id="selectedBuffBarId"
              :selected-state-item-id="selectedStateItemId"
              :scale="scale"
              :time-unit="timeUnit"
              :fps="fps"
              :display-duration-ms="displayDurationMs"
              :track-length-px="trackLengthPx"
              :damage-layout="damageLayoutByActor.get(actor.id)"
              :px-at="pxAt"
              :span-px="spanPx"
              :preview-time-ms="previewTimeMs"
              :preview-action-range="previewActionRange"
              :preview-interval-range="previewIntervalRange"
              :preview-buff-range="previewBuffRange"
              @select-record="(id, actorId, additive, range) => emit('select-record', id, actorId, additive, range)"
              @select-buff="(bar, additive, range) => emit('select-buff', bar, additive, range)"
              @select-state="item => emit('select-state', item)"
              @record-dragstart="(ev, id, actorId, startMs, layer) => emit('record-dragstart', ev, id, actorId, startMs, layer)"
              @action-resizestart="(ev, id, actorId, startMs, windupMs, edge) => emit('action-resizestart', ev, id, actorId, startMs, windupMs, edge)"
              @buff-dragstart="(ev, bar) => emit('buff-dragstart', ev, bar)"
              @buff-resizestart="(ev, bar, edge) => emit('buff-resizestart', ev, bar, edge)"
              @state-dragstart="(ev, item) => emit('state-dragstart', ev, item)"
              @interval-resizestart="(ev, item, edge) => emit('interval-resizestart', ev, item, edge)"
              @context-record="(ev, id) => emit('context-record', ev, id)"
              @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
              @context-state="(ev, item) => emit('context-state', ev, item)"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.h-tracks {
  width: max(100%, calc(var(--head-w) + var(--track-len)));
  min-width: 100%;
  min-height: 100%;
  position: relative;
  background-color: var(--surface-subtle);
}

.h-grid-overlay {
  position: absolute;
  top: 34px;
  bottom: 0;
  left: var(--head-w);
  height: calc(100% - 34px);
  pointer-events: none;
  z-index: 1;
}

.grid-line-major {
  stroke: color-mix(in srgb, var(--line) 72%, transparent);
  stroke-width: 1;
}

.grid-line-medium {
  stroke: color-mix(in srgb, var(--line) 36%, transparent);
  stroke-width: 1;
}

.global-time-range {
  position: absolute;
  top: 34px;
  bottom: 0;
  background: color-mix(in srgb, var(--element-hydro-light) 36%, transparent);
  border-left: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
  border-right: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
  pointer-events: none;
  z-index: 2;
}

.global-playhead {
  position: absolute;
  top: 34px;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: var(--ink);
  pointer-events: none;
  z-index: 8;
}

.global-marker-line {
  position: absolute;
  top: 34px;
  bottom: 0;
  border-left: 1px dashed var(--element-geo-primary);
  pointer-events: none;
  z-index: 4;
}

.global-snap-guide {
  position: absolute;
  top: 34px;
  bottom: 0;
  pointer-events: none;
  z-index: 9;
}

.global-snap-guide.is-semantic {
  width: 2px;
  margin-left: -1px;
  background: var(--element-hydro-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--element-hydro-light) 70%, transparent);
}

.global-snap-guide.is-grid {
  border-left: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
}

.h-actor-block {
  display: flex;
  width: 100%;
  border-bottom: 1px solid var(--line);
}

.h-actor-sticky {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  display: flex;
  align-items: stretch;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 24%, var(--line));
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 5%, transparent);
}

.h-actor-l1 {
  position: relative;
  width: var(--head-l1-w);
  flex: 0 0 var(--head-l1-w);
  padding: 2px;
  border: 0;
  border-left: 3px solid var(--el-primary);
  border-right: 1px solid color-mix(in srgb, var(--el-primary) 26%, var(--line));
  border-radius: 0;
  background: var(--el-light);
  color: var(--el-deep);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.h-actor-l1:hover {
  filter: brightness(0.96);
}

.h-actor-l1:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.l1-collapse-dot {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 13px;
  height: 13px;
  border-radius: 3px;
  background: var(--el-deep);
  color: var(--surface-raised);
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.h-actor-l2-list {
  width: var(--head-l2-w);
  flex: 0 0 var(--head-l2-w);
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.h-sub-head {
  height: 46px;
  padding: 0 4px 0 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
  min-width: 0;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
  background: var(--surface);
  border-top: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
}

.h-sub-head:first-child {
  border-top: 0;
}

.h-sub-head.focused {
  background: color-mix(in srgb, var(--ink) 7%, var(--surface));
  box-shadow:
    inset 0 2px 0 color-mix(in srgb, var(--ink) 38%, transparent),
    inset 0 -2px 0 color-mix(in srgb, var(--ink) 38%, transparent);
  border-radius: 0;
  color: var(--ink);
  font-weight: 700;
}

.lane-head-lbl {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  white-space: nowrap;
}

.lane-head-lbl :deep(.stats) {
  color: inherit;
}

.h-actor-lanes {
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  display: flex;
  flex-direction: column;
}

.h-lane {
  position: relative;
  width: 100%;
  height: 46px;
  cursor: crosshair;
  background-color: var(--surface-raised);
  border-top: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
}

.h-actor-lanes > .h-lane:first-child {
  border-top: 0;
}

.h-lane.aura-lane {
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 46px;
  border-top: 0;
  background-color: var(--surface-raised);
}

.h-lane.focused {
  background-color: color-mix(in srgb, var(--ink) 3.5%, var(--surface-raised));
  box-shadow:
    inset 0 2px 0 color-mix(in srgb, var(--ink) 28%, transparent),
    inset 0 -2px 0 color-mix(in srgb, var(--ink) 28%, transparent);
  border-radius: 0;
}

.h-lane.locked {
  background-image: repeating-linear-gradient(-45deg, transparent 0 8px, color-mix(in srgb, var(--muted) 8%, transparent) 8px 16px);
}

.head-damage, .lane-damage,
.head-buffs, .lane-buffs,
.head-energy, .lane-energy,
.head-state, .lane-state { height: 46px; }

.head-icon-btn {
  --button-hover-border: var(--line);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  min-height: 18px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  opacity: 0.35;
  flex-shrink: 0;
  cursor: pointer;
}

.head-icon-btn svg {
  width: 12px;
  height: 12px;
}

.h-sub-head:hover .head-icon-btn,
.head-icon-btn:focus-visible,
.head-icon-btn[aria-pressed='true'] { opacity: 1; }
.head-icon-btn:hover { background: var(--surface-subtle); border-color: var(--line); color: var(--ink); }
.head-icon-btn[aria-pressed='true'] {
  --button-hover-border: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
  color: var(--element-pyro-deep);
}
.aura-pill {
  position: absolute; top: 11px; height: 24px; padding: 0 7px; border-radius: 4px;
  background: var(--el-light); border: 1px solid var(--el-primary); color: var(--el-deep);
  font-weight: 700; display: inline-flex; align-items: center;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; z-index: 2;
}
</style>
