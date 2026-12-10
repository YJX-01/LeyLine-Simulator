<script setup lang="ts">
import type { Project } from '@leyline/schema';
import {
  formatHoverTime,
  type EditableLayerId,
  type FocusLayerId,
  type ProjectedBuffBar,
  type ProjectedDamageClip,
  type RulerTick,
  type TimelineLayerId,
  type TimelineProjection,
  type TimeUnit,
} from '../../domain/timeline';
import type { TimelineMarker } from '../../stores/axis-editor';
import type { DragHudState, RulerGhostState } from '../../composables/use-timeline-canvas-interaction';
import {
  actionTooltip,
  damageTooltip,
  formatShortDamage,
  TRACK_LEAD_PX,
  type MonsterLaneInfo,
  type SubTrackSpec,
} from '../../composables/use-timeline-canvas-viewport';
import GameIcon from '../ui/GameIcon.vue';
import TimelineCanvasMonsterBar from './TimelineCanvasMonsterBar.vue';
import TimelineCanvasRuler from './TimelineCanvasRuler.vue';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineTrackBlock from './TimelineTrackBlock.vue';

defineProps<{
  project: Project;
  projection: TimelineProjection;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  lockedLayers: Record<EditableLayerId, boolean>;
  collapsedActors: Record<string, boolean>;
  selectedIds: readonly string[];
  selectedSet: ReadonlySet<string>;
  selectedBuffBarId?: string;
  markers: readonly TimelineMarker[];
  scale: number;
  timeUnit: TimeUnit;
  fps: number;
  displayDurationMs: number;
  trackLengthPx: number;
  cursorPx: number;
  subStepPx: number;
  ticks: readonly RulerTick[];
  monsterLaneInfo: MonsterLaneInfo;
  rulerGhost: RulerGhostState | null;
  dragHud: DragHudState | null;
  damageLayoutByActor: ReadonlyMap<string, { items: (ProjectedDamageClip & { row: number })[]; rowCount: number }>;
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  visibleSubTracks: (actorId: string) => SubTrackSpec[];
  isSlimLane: (actorId: string, subId: TimelineLayerId) => boolean;
  laneDynamicStyle: (actorId: string, subId: TimelineLayerId) => Record<string, string> | undefined;
}>();

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId];
  'toggle-collapse': [actorId: string];
  'toggle-lock': [layer: EditableLayerId];
  'open-monster-editor': [];
  'ruler-pointerdown': [event: PointerEvent, target: HTMLElement];
  'ruler-move': [event: MouseEvent, target: HTMLElement];
  'ruler-leave': [];
  'ruler-context': [event: MouseEvent, target: HTMLElement];
  'lane-pointerdown': [event: PointerEvent, lane: HTMLElement];
  'lane-context': [event: MouseEvent, actorId: string, layer: TimelineLayerId, lane: HTMLElement];
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'record-dragstart': [event: PointerEvent, id: string, actorId: string, startTimeMs: number, layer: EditableLayerId];
  'interval-resizestart': [event: PointerEvent, intervalId: string, edge: 'start' | 'end', initialStartMs: number, initialEndMs: number];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-interval': [event: MouseEvent, intervalId: string];
}>();
</script>

<template>
  <div
    class="h-tracks"
    :style="{ '--track-len': `${trackLengthPx}px`, '--track-lead': `${TRACK_LEAD_PX}px`, '--grid-step': `${scale}px`, '--sub-step': `${subStepPx}px` }"
  >
    <TimelineCanvasRuler
      orientation="horizontal"
      :time-unit="timeUnit"
      :fps="fps"
      :track-length-px="trackLengthPx"
      :cursor-px="cursorPx"
      :ticks="ticks"
      :markers="markers"
      :ruler-ghost="rulerGhost"
      :px-at="pxAt"
      @ruler-pointerdown="(ev, target) => emit('ruler-pointerdown', ev, target)"
      @ruler-move="(ev, target) => emit('ruler-move', ev, target)"
      @ruler-leave="emit('ruler-leave')"
      @ruler-context="(ev, target) => emit('ruler-context', ev, target)"
    />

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

    <TimelineCanvasMonsterBar
      v-if="visibleLayers.monster"
      orientation="horizontal"
      :focus-layer="focusLayer"
      :monster-lane-info="monsterLaneInfo"
      @focus-layer="emit('focus-layer', $event)"
      @open-monster-editor="emit('open-monster-editor')"
    />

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
        @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
        @contextmenu.prevent="emit('lane-context', $event, project.candidate.actors[0]?.id ?? '', 'auras', $event.currentTarget as HTMLElement)"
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
          @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
          @contextmenu.prevent="emit('lane-context', $event, actor.id, 'action', $event.currentTarget as HTMLElement)"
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
          @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
          @contextmenu.prevent="emit('lane-context', $event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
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
              :tooltip="actionTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip, fps)"
              :locked="lockedLayers.action"
              :accessible-label="`选择动作 ${clip.label}`"
              @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
              @dragstart="emit('record-dragstart', $event, clip.id, actor.id, clip.timeMs, 'action')"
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
              :tooltip="damageTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip, fps)"
              :locked="lockedLayers.damage"
              :accessible-label="`选择伤害点 ${clip.label}`"
              @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
              @dragstart="emit('record-dragstart', $event, clip.id, actor.id, clip.timeMs, 'damage')"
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
              @dragstart="emit('record-dragstart', $event, item.id, actor.id, item.timeMs, 'energy')"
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
              :pos-px="pxAt(item.kind === 'event' ? previewTimeMs(item.id, item.startMs) : previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs)"
              :span-px="item.kind === 'interval' ? spanPx(previewIntervalRange(item.intervalId, item.startMs, item.endMs).endMs - previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs) : spanPx(item.endMs - item.startMs)"
              :selected="selectedSet.has(item.id)"
              :tooltip="`${item.label}\n${formatHoverTime(item.startMs, fps)} 至 ${formatHoverTime(item.endMs, fps)}${item.kind === 'interval' ? '\n拖动左右边缘调整时长，右键可删除' : ''}`"
              :locked="lockedLayers.state"
              :accessible-label="`选择状态 ${item.label}`"
              @select="item.kind === 'event' ? emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey) : undefined"
              @dragstart="item.kind === 'event' ? emit('record-dragstart', $event, item.id, actor.id, item.startMs, 'state') : undefined"
              @resizestart="(ev, edge) => item.intervalId ? emit('interval-resizestart', ev, item.intervalId, edge, item.startMs, item.endMs) : undefined"
              @contextmenu="item.kind === 'event' ? emit('context-record', $event, item.id) : (item.intervalId ? emit('context-interval', $event, item.intervalId) : undefined)"
            />
          </template>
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
  background-image: repeating-linear-gradient(
    90deg,
    color-mix(in srgb, var(--line) 42%, transparent) 0 1px,
    transparent 1px var(--grid-step)
  );
  background-position: calc(var(--head-w) + var(--track-lead)) 0;
}

.h-group-header,
.h-lane-row {
  display: flex;
  width: 100%;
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
  top: 38px;
  bottom: 0;
  border-left: 2px dashed var(--element-hydro-deep);
  pointer-events: none;
  z-index: 9;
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

.lane-head-lbl :deep(.stats) {
  color: inherit;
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

.aura-lane {
  background-color: color-mix(in srgb, var(--element-cryo-light) 22%, var(--surface));
}

.lane-buffs {
  background-color: color-mix(in srgb, var(--element-geo-light) 18%, var(--surface-raised));
}

.head-icon-btn {
  --button-hover-border: var(--line);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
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
  --button-hover-border: var(--element-pyro-primary);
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
  border-radius: 4px;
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
</style>
