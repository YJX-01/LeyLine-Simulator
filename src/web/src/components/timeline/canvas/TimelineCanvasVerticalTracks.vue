<script setup lang="ts">
import type { EditableLayerId, FocusLayerId } from '../../../domain/timeline';
import {
  actorDisplayName,
  actorPortraitId,
  handleSubLanePointerDown,
  useTimelineCanvasContext,
} from '../../../composables/timeline/use-timeline-canvas-context';
import { TRACK_LEAD_PX } from '../../../composables/timeline/use-timeline-canvas-viewport';
import GameIcon from '../../../shared/ui/GameIcon.vue';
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
  monsterLaneInfo, globalBuffVerticalWidth, pxAt, spanPx,
  visibleSubTracks, verticalLaneWidth,
} = viewport;
</script>

<template>
  <div class="v-shell" :style="{ '--v-sticky-top': '0px' }">
    <div class="v-grid">
      <TimelineCanvasRuler
        orientation="vertical"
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

      <svg class="v-grid-overlay" :style="{ height: `${trackLengthPx}px` }" aria-hidden="true">
        <line
          v-for="tick in gridTicks"
          :key="`vg-${tick.kind}-${tick.timeMs}`"
          :class="tick.major ? 'grid-line-major' : 'grid-line-medium'"
          x1="0"
          :y1="tick.posPx + 0.5"
          x2="100%"
          :y2="tick.posPx + 0.5"
        />
      </svg>

      <span
        v-if="effectiveTimeRange && effectiveTimeRange.endMs > effectiveTimeRange.startMs"
        class="v-global-time-range"
        :style="{
          top: `${56 + pxAt(effectiveTimeRange.startMs)}px`,
          height: `${Math.max(2, pxAt(effectiveTimeRange.endMs) - pxAt(effectiveTimeRange.startMs))}px`,
        }"
        aria-hidden="true"
      ></span>
      <span
        v-for="marker in canvasProps.markers"
        :key="`vm-global-${marker.id}`"
        class="v-global-marker"
        :style="{ top: `${56 + pxAt(marker.timeMs)}px` }"
        aria-hidden="true"
      ></span>
      <span
        class="v-global-playhead"
        :style="{ top: `${56 + cursorPx}px` }"
        aria-hidden="true"
      ></span>
      <span
        v-for="(guide, idx) in snapGuides"
        :key="`v-snap-${idx}-${guide.timeMs}`"
        class="v-global-snap"
        :class="guide.kind === 'grid' ? 'is-grid' : 'is-semantic'"
        :style="{ top: `${56 + pxAt(guide.timeMs)}px` }"
        aria-hidden="true"
      ></span>

      <TimelineCanvasMonsterBar
        v-if="canvasProps.visibleLayers.monster"
        orientation="vertical"
        :focus-layer="canvasProps.focusLayer"
        :monster-lane-info="monsterLaneInfo"
        :enemy-segments="canvasProps.projection.enemySegments"
        :display-duration-ms="displayDurationMs"
        :time-unit="canvasProps.timeUnit"
        :fps="canvasProps.fps"
        :px-at="pxAt"
        :span-px="spanPx"
        :track-length-px="trackLengthPx"
        @focus-layer="host.focusLayer"
        @open-monster-editor="host.openMonsterEditor"
      />

      <TimelineTopLaneShell
        v-if="canvasProps.visibleLayers.buffs"
        orientation="vertical"
        tone="anemo"
        l1-icon="attackPercent"
        l1-label="全局"
        l2-icon="attackPercent"
        l2-label="增益"
        head-title="全局增益轨（元素共鸣、月兆满辉与极星辉域，点击聚焦即可快捷添加）"
        :focused="canvasProps.focusLayer === 'buffs' && Boolean(canvasProps.focusGlobalBuffs)"
        clickable
        :vertical-width-px="globalBuffVerticalWidth"
        :track-length-px="trackLengthPx"
        col-class="v-global-buff-col"
        @head-click="host.focusLayer('buffs', '__global__')"
        @lane-pointerdown="(ev, lane) => { host.selectActor('__global__'); handleLanePointerDown(ev, lane); }"
        @lane-context="(ev, lane) => handleLaneContext(ev, '__global__', 'buffs', lane)"
      >
        <TimelineDerivedLayers
          mode="buffs-v"
          element="anemo"
          :scale="canvasProps.scale"
          :length-px="trackLengthPx"
          :lead-px="TRACK_LEAD_PX"
          :time-unit="canvasProps.timeUnit"
          :fps="canvasProps.fps"
          :col-width-px="globalBuffVerticalWidth"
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
        orientation="vertical"
        tone="cryo"
        l1-icon="elementalMastery"
        l1-label="目标"
        l2-icon="elementalMastery"
        l2-label="附着"
        head-title="目标附着层"
        :vertical-width-px="96"
        :track-length-px="trackLengthPx"
        col-class="v-aura-col"
        @lane-pointerdown="handleLanePointerDown"
        @lane-context="(ev, lane) => handleLaneContext(ev, canvasProps.project.candidate.actors[0]?.id ?? '', 'auras', lane)"
      >
        <div
          v-for="aura in canvasProps.projection.auraItems"
          :key="aura.id"
          class="v-aura-item"
          :data-element="aura.element"
          :style="{ top: `${pxAt(aura.startMs)}px`, height: `${Math.max(22, pxAt(aura.endMs) - pxAt(aura.startMs))}px` }"
          :title="aura.label"
        >
          {{ aura.label }}
        </div>
      </TimelineTopLaneShell>

      <template v-for="actor in canvasProps.project.candidate.actors" :key="actor.id">
        <div
          v-if="visibleSubTracks(actor.id).length"
          class="v-actor-group"
          :data-element="canvasProps.projection.byActor.get(actor.id)?.element ?? 'anemo'"
          :data-actor-lane-id="actor.id"
          :data-actor-lane-name="actorDisplayName(actor)"
        >
          <div class="v-actor-sticky-head">
            <button
              type="button"
              class="actor-col-head v-actor-l1"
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
                :size="22"
              />
              <span class="group-actor-name">{{ actorDisplayName(actor) }}</span>
              <span v-if="canvasProps.collapsedActors[actor.id]" class="l1-collapse-dot" aria-hidden="true">+</span>
            </button>

            <div class="v-actor-l2-row">
              <div
                v-for="sub in visibleSubTracks(actor.id)"
                :key="`${actor.id}-vhead-${sub.id}`"
                class="v-sub-head"
                :class="[
                  {
                    focused: actor.id === canvasProps.activeActorId
                      && canvasProps.focusLayer === sub.id
                      && !(sub.id === 'buffs' && canvasProps.focusGlobalBuffs),
                  },
                  `vhead-${sub.id}`,
                ]"
                :style="{ width: `${verticalLaneWidth(actor.id, sub.id)}px` }"
                :title="`${actorDisplayName(actor)} ${sub.label}轨`"
                @click="host.focusLayer(sub.id as FocusLayerId, actor.id)"
              >
                <span class="v-sub-lbl">
                  <GameIcon kind="stats" :id="sub.statIcon" :size="12" />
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

          <div class="v-actor-lanes">
            <div
              v-for="sub in visibleSubTracks(actor.id)"
              :key="`${actor.id}-vlane-${sub.id}`"
              class="v-lane-body"
              :class="[
                `vlane-${sub.id}`,
                {
                  focused: actor.id === canvasProps.activeActorId
                    && canvasProps.focusLayer === sub.id
                    && !(sub.id === 'buffs' && canvasProps.focusGlobalBuffs),
                  locked: sub.editable && canvasProps.lockedLayers[sub.id as EditableLayerId],
                },
              ]"
              :style="{ width: `${verticalLaneWidth(actor.id, sub.id)}px`, height: `${trackLengthPx}px` }"
              :aria-label="`${actorDisplayName(actor)}${sub.label}轨`"
              @pointerdown="handleSubLanePointerDown(ctx, $event, actor.id)"
              @contextmenu.prevent="handleLaneContext($event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
            >
              <TimelineTrackLaneContent
                orientation="vertical"
                :actor-id="actor.id"
                :actor-name="actorDisplayName(actor)"
                :sub-id="sub.id"
                :lane="canvasProps.projection.byActor.get(actor.id)"
                :element="canvasProps.projection.byActor.get(actor.id)?.element ?? 'anemo'"
                :col-width-px="verticalLaneWidth(actor.id, sub.id)"
              />
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
