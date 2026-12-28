<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import type { TimelineProjection } from '../domain';
import {
  formatTimelineRange,
  type EditableLayerId,
  type FocusLayerId,
  type TimelineLayerId,
} from '../../../entities/project/timeline';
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

const VERTICAL_RULER_HEAD_PX = 56;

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
  monsterLaneInfo, globalBuffLaneStyle, globalBuffVerticalWidth, pxAt, spanPx,
  visibleSubTracks, laneDynamicStyle, verticalLaneWidth,
} = viewport;

const isHorizontal = computed(() => canvasProps.orientation === 'horizontal');

const rootStyle = computed<Record<string, string> | undefined>(() =>
  isHorizontal.value
    ? { '--track-len': `${trackLengthPx.value}px`, '--track-lead': `${TRACK_LEAD_PX}px` }
    : undefined,
);

const globalTimeRangeStyle = computed((): Record<string, string> | undefined => {
  const range = effectiveTimeRange.value;
  if (!range || range.endMs <= range.startMs) return undefined;
  const startPx = pxAt(range.startMs);
  const sizePx = Math.max(2, pxAt(range.endMs) - startPx);
  if (isHorizontal.value) {
    return { left: `calc(var(--head-w) + ${startPx}px)`, width: `${sizePx}px` };
  }
  return { top: `${VERTICAL_RULER_HEAD_PX + startPx}px`, height: `${sizePx}px` };
});

function globalPosStyle(posPx: number): Record<string, string> {
  return isHorizontal.value
    ? { left: `calc(var(--head-w) + ${posPx}px)` }
    : { top: `${VERTICAL_RULER_HEAD_PX + posPx}px` };
}

function auraItemStyle(aura: TimelineProjection['auraItems'][number]): Record<string, string> {
  const startPx = pxAt(aura.startMs);
  const span = pxAt(aura.endMs) - startPx;
  return isHorizontal.value
    ? { left: `${startPx}px`, width: `${Math.max(60, span)}px` }
    : { top: `${startPx}px`, height: `${Math.max(22, span)}px` };
}

function auraItemTitle(aura: TimelineProjection['auraItems'][number]): string {
  return isHorizontal.value
    ? `${aura.label}\n${formatTimelineRange(aura.startMs, aura.endMs, canvasProps.timeUnit, canvasProps.fps)}`
    : aura.label;
}

function actorElement(actorId: string): Element {
  return canvasProps.projection.byActor.get(actorId)?.element ?? 'anemo';
}

function isSubTrackFocused(actorId: string, subId: TimelineLayerId): boolean {
  return actorId === canvasProps.activeActorId
    && canvasProps.focusLayer === subId
    && !(subId === 'buffs' && canvasProps.focusGlobalBuffs);
}

function subHeadStyle(actorId: string, subId: TimelineLayerId): Record<string, string> | undefined {
  return isHorizontal.value
    ? laneDynamicStyle(actorId, subId)
    : { width: `${verticalLaneWidth(actorId, subId)}px` };
}

function subLaneStyle(actorId: string, subId: TimelineLayerId): Record<string, string> | undefined {
  return isHorizontal.value
    ? laneDynamicStyle(actorId, subId)
    : { width: `${verticalLaneWidth(actorId, subId)}px`, height: `${trackLengthPx.value}px` };
}
</script>

<template>
  <div :class="isHorizontal ? 'h-tracks' : 'v-grid'" :style="rootStyle">
    <TimelineCanvasRuler
      :orientation="canvasProps.orientation"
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

    <svg
      :class="isHorizontal ? 'h-grid-overlay' : 'v-grid-overlay'"
      :width="isHorizontal ? trackLengthPx : undefined"
      :style="isHorizontal ? undefined : { height: `${trackLengthPx}px` }"
      aria-hidden="true"
    >
      <line
        v-for="tick in gridTicks"
        :key="`${isHorizontal ? 'hg' : 'vg'}-${tick.kind}-${tick.timeMs}`"
        :class="tick.major ? 'grid-line-major' : 'grid-line-medium'"
        :x1="isHorizontal ? tick.posPx + 0.5 : 0"
        :y1="isHorizontal ? 0 : tick.posPx + 0.5"
        :x2="isHorizontal ? tick.posPx + 0.5 : '100%'"
        :y2="isHorizontal ? '100%' : tick.posPx + 0.5"
      />
    </svg>

    <span
      v-if="globalTimeRangeStyle"
      :class="isHorizontal ? 'global-time-range' : 'v-global-time-range'"
      :style="globalTimeRangeStyle"
      aria-hidden="true"
    ></span>
    <span
      v-for="marker in canvasProps.markers"
      :key="`${isHorizontal ? 'line' : 'vm-global'}-${marker.id}`"
      :class="isHorizontal ? 'global-marker-line' : 'v-global-marker'"
      :style="globalPosStyle(pxAt(marker.timeMs))"
      aria-hidden="true"
    ></span>
    <span
      :class="isHorizontal ? 'global-playhead' : 'v-global-playhead'"
      :style="globalPosStyle(cursorPx)"
      aria-hidden="true"
    ></span>
    <span
      v-for="(guide, idx) in snapGuides"
      :key="`${isHorizontal ? 'h' : 'v'}-snap-${idx}-${guide.timeMs}`"
      :class="[
        isHorizontal ? 'global-snap-guide' : 'v-global-snap',
        guide.kind === 'grid' ? 'is-grid' : 'is-semantic',
      ]"
      :style="globalPosStyle(pxAt(guide.timeMs))"
      aria-hidden="true"
    ></span>

    <TimelineCanvasMonsterBar
      v-if="canvasProps.visibleLayers.monster"
      :orientation="canvasProps.orientation"
      :focus-layer="canvasProps.focusLayer"
      :monster-lane-info="monsterLaneInfo"
      :enemy-segments="canvasProps.projection.enemySegments"
      :display-duration-ms="displayDurationMs"
      :time-unit="canvasProps.timeUnit"
      :fps="canvasProps.fps"
      :px-at="pxAt"
      :span-px="spanPx"
      :track-length-px="isHorizontal ? undefined : trackLengthPx"
      @focus-layer="host.focusLayer"
      @open-monster-editor="host.openMonsterEditor"
    />

    <TimelineTopLaneShell
      v-if="canvasProps.visibleLayers.buffs"
      :orientation="canvasProps.orientation"
      category="buff"
      l1-icon="attackPercent"
      l1-label="全局"
      l2-icon="attackPercent"
      l2-label="增益"
      head-title="全局增益轨（元素共鸣、月兆满辉与极星辉域，点击聚焦即可快捷添加）"
      :focused="canvasProps.focusLayer === 'buffs' && Boolean(canvasProps.focusGlobalBuffs)"
      clickable
      :lane-style="isHorizontal ? globalBuffLaneStyle : undefined"
      :vertical-width-px="isHorizontal ? undefined : globalBuffVerticalWidth"
      :track-length-px="isHorizontal ? undefined : trackLengthPx"
      :row-class="isHorizontal ? 'global-buff-row' : undefined"
      :head-class="isHorizontal ? 'global-buff-head' : undefined"
      :l1-class="isHorizontal ? 'h-row-l1 global-buff-l1' : undefined"
      :l2-class="isHorizontal ? 'h-row-l2 global-buff-l2' : undefined"
      :lane-class="isHorizontal ? 'global-buff-lane' : undefined"
      :col-class="isHorizontal ? undefined : 'v-global-buff-col'"
      @head-click="host.focusLayer('buffs', '__global__')"
      @lane-pointerdown="(ev, lane) => { host.selectActor('__global__'); handleLanePointerDown(ev, lane); }"
      @lane-context="(ev, lane) => handleLaneContext(ev, '__global__', 'buffs', lane)"
    >
      <TimelineDerivedLayers
        :mode="isHorizontal ? 'buffs-h' : 'buffs-v'"
        element="anemo"
        :scale="canvasProps.scale"
        :length-px="trackLengthPx"
        :lead-px="TRACK_LEAD_PX"
        :time-unit="canvasProps.timeUnit"
        :fps="canvasProps.fps"
        :col-width-px="isHorizontal ? undefined : globalBuffVerticalWidth"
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
      :orientation="canvasProps.orientation"
      category="cat-7"
      l1-icon="elementalMastery"
      l1-label="目标"
      l2-icon="elementalMastery"
      l2-label="附着"
      head-title="目标附着层"
      :vertical-width-px="isHorizontal ? undefined : 96"
      :track-length-px="isHorizontal ? undefined : trackLengthPx"
      :row-class="isHorizontal ? 'aura-row' : undefined"
      :head-class="isHorizontal ? 'aura-head' : undefined"
      :l1-class="isHorizontal ? 'h-row-l1 aura-l1' : undefined"
      :l2-class="isHorizontal ? 'h-row-l2 aura-l2' : undefined"
      :lane-class="isHorizontal ? 'aura-lane' : undefined"
      :col-class="isHorizontal ? undefined : 'v-aura-col'"
      @lane-pointerdown="handleLanePointerDown"
      @lane-context="(ev, lane) => handleLaneContext(ev, canvasProps.project.candidate.actors[0]?.id ?? '', 'auras', lane)"
    >
      <div
        v-for="aura in canvasProps.projection.auraItems"
        :key="aura.id"
        :class="isHorizontal ? 'aura-pill' : 'v-aura-item'"
        :data-element="aura.element"
        :style="auraItemStyle(aura)"
        :title="auraItemTitle(aura)"
      >
        {{ aura.label }}
      </div>
    </TimelineTopLaneShell>

    <template v-for="actor in canvasProps.project.candidate.actors" :key="actor.id">
      <div
        v-if="visibleSubTracks(actor.id).length"
        :class="isHorizontal ? 'h-actor-block' : 'v-actor-group'"
        :data-element="actorElement(actor.id)"
        :data-actor-lane-id="actor.id"
        :data-actor-lane-name="actorDisplayName(actor)"
      >
        <div :class="isHorizontal ? 'h-actor-sticky' : 'v-actor-sticky-head'">
          <button
            type="button"
            :class="[
              isHorizontal ? 'h-actor-l1' : 'actor-col-head v-actor-l1',
              { collapsed: canvasProps.collapsedActors[actor.id] },
            ]"
            :data-testid="isHorizontal ? 'timeline-actor-header' : undefined"
            :aria-expanded="!canvasProps.collapsedActors[actor.id]"
            :aria-label="`${canvasProps.collapsedActors[actor.id] ? '展开' : '收起'}${actorDisplayName(actor)}子轨`"
            :title="`${actorDisplayName(actor)}（点击${canvasProps.collapsedActors[actor.id] ? '展开' : '收起'}子轨）`"
            @click="host.toggleCollapse(actor.id)"
          >
            <GameIcon
              kind="characters"
              :id="actorPortraitId(actor)"
              :name="actorDisplayName(actor)"
              :size="isHorizontal ? 26 : 22"
            />
            <span v-if="!isHorizontal" class="group-actor-name">{{ actorDisplayName(actor) }}</span>
            <span v-if="canvasProps.collapsedActors[actor.id]" class="l1-collapse-dot" aria-hidden="true">+</span>
          </button>

          <div :class="isHorizontal ? 'h-actor-l2-list' : 'v-actor-l2-row'">
            <div
              v-for="sub in visibleSubTracks(actor.id)"
              :key="`${actor.id}-${isHorizontal ? 'head' : 'vhead'}-${sub.id}`"
              :class="[
                isHorizontal ? 'h-sub-head' : 'v-sub-head',
                { focused: isSubTrackFocused(actor.id, sub.id) },
                `${isHorizontal ? 'head' : 'vhead'}-${sub.id}`,
              ]"
              :style="subHeadStyle(actor.id, sub.id)"
              :title="isHorizontal ? undefined : `${actorDisplayName(actor)} ${sub.label}轨`"
              @click="host.focusLayer(sub.id as FocusLayerId, actor.id)"
            >
              <span :class="isHorizontal ? 'lane-head-lbl' : 'v-sub-lbl'">
                <GameIcon kind="stats" :id="sub.statIcon" :size="isHorizontal ? 13 : 12" />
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

        <div :class="isHorizontal ? 'h-actor-lanes' : 'v-actor-lanes'">
          <div
            v-for="sub in visibleSubTracks(actor.id)"
            :key="`${actor.id}-${isHorizontal ? 'lane' : 'vlane'}-${sub.id}`"
            :class="[
              isHorizontal ? 'h-lane' : 'v-lane-body',
              `${isHorizontal ? 'lane' : 'vlane'}-${sub.id}`,
              {
                focused: isSubTrackFocused(actor.id, sub.id),
                locked: sub.editable && canvasProps.lockedLayers[sub.id as EditableLayerId],
              },
            ]"
            :style="subLaneStyle(actor.id, sub.id)"
            :aria-label="isHorizontal ? undefined : `${actorDisplayName(actor)}${sub.label}轨`"
            @pointerdown="handleSubLanePointerDown(ctx, $event, actor.id)"
            @contextmenu.prevent="handleLaneContext($event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
          >
            <TimelineTrackLaneContent
              :orientation="canvasProps.orientation"
              :actor-id="actor.id"
              :actor-name="actorDisplayName(actor)"
              :sub-id="sub.id"
              :lane="canvasProps.projection.byActor.get(actor.id)"
              :element="actorElement(actor.id)"
              :col-width-px="isHorizontal ? undefined : verticalLaneWidth(actor.id, sub.id)"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
