<script setup lang="ts">
import { formatTimelineRange, type EditableLayerId, type FocusLayerId } from '../../../entities/project/timeline';
import {
  actorDisplayName,
  actorPortraitId,
  handleSubLanePointerDown,
  useTimelineCanvasContext,
} from '../composables/use-timeline-canvas-context';
import { TRACK_LEAD_PX } from '../composables/use-timeline-canvas-viewport';
import GameIcon from '../../../shared/game/GameIcon.vue';
import TimelineCanvasMonsterBar from './TimelineCanvasMonsterBar.vue';
import TimelineCanvasRuler from './TimelineCanvasRuler.vue';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineTopLaneShell from './TimelineTopLaneShell.vue';
import TimelineTrackLaneContent from './TimelineTrackLaneContent.vue';

const ctx = useTimelineCanvasContext();
const { props: canvasProps, interaction, viewport, host } = ctx;
const {
  rulerGhost, snapGuides, effectiveTimeRange, previewBuffRange,
  handleRulerPointerDown, handleRulerMove, clearRulerGhost, handleRulerContext,
  startTimeRangeResize, handleLanePointerDown, handleLaneContext,
  handleBuffClick, startBuffDrag, startBuffResize,
} = interaction;
const {
  displayDurationMs, trackLengthPx, cursorPx, ticks, gridTicks,
  monsterLaneInfo, globalBuffLaneStyle, pxAt, spanPx,
  visibleSubTracks, laneDynamicStyle,
} = viewport;
</script>

<template>
  <div
    class="h-tracks"
    :style="{ '--track-len': `${trackLengthPx}px`, '--track-lead': `${TRACK_LEAD_PX}px` }"
  >
    <TimelineCanvasRuler
      orientation="horizontal"
      :time-unit="canvasProps.timeUnit"
      :fps="canvasProps.fps"
      :track-length-px="trackLengthPx"
      :cursor-px="cursorPx"
      :ticks="ticks"
      :markers="canvasProps.markers"
      :time-range="effectiveTimeRange"
      :ruler-ghost="rulerGhost"
      :snap-guides="snapGuides"
      :px-at="pxAt"
      @ruler-pointerdown="handleRulerPointerDown"
      @ruler-move="handleRulerMove"
      @ruler-leave="clearRulerGhost"
      @ruler-context="handleRulerContext"
      @time-range-resizestart="startTimeRangeResize"
      @inspect-time-range="host.inspectTimeRange"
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
      v-if="effectiveTimeRange && effectiveTimeRange.endMs > effectiveTimeRange.startMs"
      class="global-time-range"
      :style="{
        left: `calc(var(--head-w) + ${pxAt(effectiveTimeRange.startMs)}px)`,
        width: `${Math.max(2, pxAt(effectiveTimeRange.endMs) - pxAt(effectiveTimeRange.startMs))}px`,
      }"
      aria-hidden="true"
    ></span>
    <span
      v-for="marker in canvasProps.markers"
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
      v-if="canvasProps.visibleLayers.monster"
      orientation="horizontal"
      :focus-layer="canvasProps.focusLayer"
      :monster-lane-info="monsterLaneInfo"
      :enemy-segments="canvasProps.projection.enemySegments"
      :display-duration-ms="displayDurationMs"
      :time-unit="canvasProps.timeUnit"
      :fps="canvasProps.fps"
      :px-at="pxAt"
      :span-px="spanPx"
      @focus-layer="host.focusLayer"
      @open-monster-editor="host.openMonsterEditor"
    />

    <TimelineTopLaneShell
      v-if="canvasProps.visibleLayers.buffs"
      orientation="horizontal"
      category="buff"
      l1-icon="attackPercent"
      l1-label="全局"
      l2-icon="attackPercent"
      l2-label="增益"
      head-title="全局增益轨（元素共鸣、月兆满辉与极星辉域，点击聚焦即可快捷添加）"
      :focused="canvasProps.focusLayer === 'buffs' && Boolean(canvasProps.focusGlobalBuffs)"
      clickable
      :lane-style="globalBuffLaneStyle"
      row-class="global-buff-row"
      head-class="global-buff-head"
      l1-class="h-row-l1 global-buff-l1"
      l2-class="h-row-l2 global-buff-l2"
      lane-class="global-buff-lane"
      @head-click="host.focusLayer('buffs', '__global__')"
      @lane-pointerdown="(ev, lane) => { host.selectActor('__global__'); handleLanePointerDown(ev, lane); }"
      @lane-context="(ev, lane) => handleLaneContext(ev, '__global__', 'buffs', lane)"
    >
      <TimelineDerivedLayers
        mode="buffs-h"
        element="anemo"
        :scale="canvasProps.scale"
        :length-px="trackLengthPx"
        :lead-px="TRACK_LEAD_PX"
        :time-unit="canvasProps.timeUnit"
        :fps="canvasProps.fps"
        :locked="canvasProps.lockedLayers.buffs"
        :selected-ids="canvasProps.selectedIds"
        :selected-buff-bar-id="canvasProps.selectedBuffBarId"
        :energy-curve="[]"
        :energy-warnings="[]"
        :buffs="canvasProps.projection.globalBuffs"
        :preview-buff-range="previewBuffRange"
        @select-buff="(ev, bar) => handleBuffClick(bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
        @buff-dragstart="startBuffDrag"
        @buff-resizestart="startBuffResize"
        @context-buff="host.contextBuff"
      />
    </TimelineTopLaneShell>

    <TimelineTopLaneShell
      v-if="canvasProps.visibleLayers.auras"
      orientation="horizontal"
      category="cat-7"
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
      @lane-pointerdown="handleLanePointerDown"
      @lane-context="(ev, lane) => handleLaneContext(ev, canvasProps.project.candidate.actors[0]?.id ?? '', 'auras', lane)"
    >
      <div
        v-for="aura in canvasProps.projection.auraItems"
        :key="aura.id"
        class="aura-pill"
        :data-element="aura.element"
        :style="{ left: `${pxAt(aura.startMs)}px`, width: `${Math.max(60, pxAt(aura.endMs) - pxAt(aura.startMs))}px` }"
        :title="`${aura.label}\n${formatTimelineRange(aura.startMs, aura.endMs, canvasProps.timeUnit, canvasProps.fps)}`"
      >
        {{ aura.label }}
      </div>
    </TimelineTopLaneShell>

    <template v-for="actor in canvasProps.project.candidate.actors" :key="actor.id">
      <div
        v-if="visibleSubTracks(actor.id).length"
        class="h-actor-block"
        :data-element="canvasProps.projection.byActor.get(actor.id)?.element ?? 'anemo'"
        :data-actor-lane-id="actor.id"
        :data-actor-lane-name="actorDisplayName(actor)"
      >
        <div class="h-actor-sticky">
          <button
            type="button"
            class="h-actor-l1"
            data-testid="timeline-actor-header"
            :class="{ collapsed: canvasProps.collapsedActors[actor.id] }"
            :aria-expanded="!canvasProps.collapsedActors[actor.id]"
            :aria-label="`${canvasProps.collapsedActors[actor.id] ? '展开' : '收起'}${actorDisplayName(actor)}子轨`"
            :title="`${actorDisplayName(actor)}（点击${canvasProps.collapsedActors[actor.id] ? '展开' : '收起'}子轨）`"
            @click="host.toggleCollapse(actor.id)"
          >
            <GameIcon
              kind="characters"
              :id="actorPortraitId(actor)"
              :name="actorDisplayName(actor)"
              :size="26"
            />
            <span v-if="canvasProps.collapsedActors[actor.id]" class="l1-collapse-dot" aria-hidden="true">+</span>
          </button>

          <div class="h-actor-l2-list">
            <div
              v-for="sub in visibleSubTracks(actor.id)"
              :key="`${actor.id}-head-${sub.id}`"
              class="h-sub-head"
              :class="[
                {
                  focused: actor.id === canvasProps.activeActorId
                    && canvasProps.focusLayer === sub.id
                    && !(sub.id === 'buffs' && canvasProps.focusGlobalBuffs),
                },
                `head-${sub.id}`,
              ]"
              :style="laneDynamicStyle(actor.id, sub.id)"
              @click="host.focusLayer(sub.id as FocusLayerId, actor.id)"
            >
              <span class="lane-head-lbl">
                <GameIcon kind="stats" :id="sub.statIcon" :size="13" />
                <span>{{ sub.label }}</span>
              </span>
              <button
                v-if="sub.editable"
                type="button"
                class="head-icon-btn"
                :aria-pressed="canvasProps.lockedLayers[sub.id as EditableLayerId]"
                :aria-label="`${canvasProps.lockedLayers[sub.id as EditableLayerId] ? '解锁' : '锁定'}${sub.label}层`"
                :title="`${canvasProps.lockedLayers[sub.id as EditableLayerId] ? '解锁' : '锁定'}${sub.label}层`"
                @click.stop="host.toggleLock(sub.id as EditableLayerId)"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path :d="canvasProps.lockedLayers[sub.id as EditableLayerId] ? 'M8 11V7a4 4 0 1 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.7'" />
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
                focused: actor.id === canvasProps.activeActorId
                  && canvasProps.focusLayer === sub.id
                  && !(sub.id === 'buffs' && canvasProps.focusGlobalBuffs),
                locked: sub.editable && canvasProps.lockedLayers[sub.id as EditableLayerId],
              },
            ]"
            :style="laneDynamicStyle(actor.id, sub.id)"
            @pointerdown="handleSubLanePointerDown(ctx, $event, actor.id)"
            @contextmenu.prevent="handleLaneContext($event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
          >
            <TimelineTrackLaneContent
              orientation="horizontal"
              :actor-id="actor.id"
              :actor-name="actorDisplayName(actor)"
              :sub-id="sub.id"
              :lane="canvasProps.projection.byActor.get(actor.id)"
              :element="canvasProps.projection.byActor.get(actor.id)?.element ?? 'anemo'"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
