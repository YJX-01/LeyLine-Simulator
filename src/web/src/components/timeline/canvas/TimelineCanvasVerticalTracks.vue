<script setup lang="ts">
import type { Project } from '@leyline/schema';
import type {
  EditableLayerId,
  FocusLayerId,
  ProjectedBuffBar,
  ProjectedDamageClip,
  ProjectedStateItem,
  RulerTick,
  SnapGuide,
  TimelineLayerId,
  TimelineProjection,
  TimeUnit,
} from '../../../domain/timeline';
import type { TimelineMarker, TimelineTimeRange } from '../../../stores/axis/axis-editor';
import type { RulerGhostState } from '../../../composables/timeline/use-timeline-canvas-interaction';
import { TRACK_LEAD_PX, type MonsterLaneInfo, type SubTrackSpec } from '../../../composables/timeline/use-timeline-canvas-viewport';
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
  visibleSubTracks: (actorId: string) => SubTrackSpec[];
  verticalLaneWidth: (actorId: string, subId: TimelineLayerId) => number;
  globalBuffVerticalWidth: number;
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewActionRange: (actionId: string, baseStartMs: number, baseWindupMs: number) => { startMs: number; windupMs: number };
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  previewBuffRange: (recordId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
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
    class="v-shell"
    :style="{ '--v-sticky-top': '0px' }"
  >
    <div class="v-grid">
      <TimelineCanvasRuler
        orientation="vertical"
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
        v-if="timeRange && timeRange.endMs > timeRange.startMs"
        class="v-global-time-range"
        :style="{ top: `${56 + pxAt(timeRange.startMs)}px`, height: `${Math.max(2, pxAt(timeRange.endMs) - pxAt(timeRange.startMs))}px` }"
        aria-hidden="true"
      ></span>
      <span
        v-for="marker in markers"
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
        v-if="visibleLayers.monster"
        orientation="vertical"
        :focus-layer="focusLayer"
        :monster-lane-info="monsterLaneInfo"
        :enemy-segments="projection.enemySegments"
        :display-duration-ms="displayDurationMs"
        :time-unit="timeUnit"
        :fps="fps"
        :px-at="pxAt"
        :span-px="spanPx"
        :track-length-px="trackLengthPx"
        @focus-layer="emit('focus-layer', $event)"
        @open-monster-editor="emit('open-monster-editor')"
      />

      <TimelineTopLaneShell
        v-if="visibleLayers.buffs"
        orientation="vertical"
        tone="anemo"
        l1-icon="attackPercent"
        l1-label="全局"
        l2-icon="attackPercent"
        l2-label="增益"
        head-title="全局增益轨（元素共鸣、月兆满辉与极星辉域，点击聚焦即可快捷添加）"
        :focused="focusLayer === 'buffs' && Boolean(focusGlobalBuffs)"
        clickable
        :vertical-width-px="globalBuffVerticalWidth"
        :track-length-px="trackLengthPx"
        col-class="v-global-buff-col"
        @head-click="emit('focus-layer', 'buffs', '__global__')"
        @lane-pointerdown="(ev, lane) => { emit('select-actor', '__global__'); emit('lane-pointerdown', ev, lane); }"
        @lane-context="(ev, lane) => emit('lane-context', ev, '__global__', 'buffs', lane)"
      >
        <TimelineDerivedLayers
          mode="buffs-v"
          element="anemo"
          :scale="scale"
          :length-px="trackLengthPx"
          :lead-px="TRACK_LEAD_PX"
          :time-unit="timeUnit"
          :fps="fps"
          :col-width-px="globalBuffVerticalWidth"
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
        @lane-pointerdown="(ev, lane) => emit('lane-pointerdown', ev, lane)"
        @lane-context="(ev, lane) => emit('lane-context', ev, project.candidate.actors[0]?.id ?? '', 'auras', lane)"
      >
        <div
          v-for="aura in projection.auraItems"
          :key="aura.id"
          class="v-aura-item"
          :data-element="aura.element"
          :style="{ top: `${pxAt(aura.startMs)}px`, height: `${Math.max(22, pxAt(aura.endMs) - pxAt(aura.startMs))}px` }"
          :title="aura.label"
        >
          {{ aura.label }}
        </div>
      </TimelineTopLaneShell>

      <template v-for="actor in project.candidate.actors" :key="actor.id">
        <div
          v-if="visibleSubTracks(actor.id).length"
          class="v-actor-group"
          :data-element="projection.byActor.get(actor.id)?.element ?? 'anemo'"
          :data-actor-lane-id="actor.id"
          :data-actor-lane-name="actorDisplayName(actor)"
        >
          <div class="v-actor-sticky-head">
            <button
              type="button"
              class="actor-col-head v-actor-l1"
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
                :size="22"
              />
              <span class="group-actor-name">{{ actorDisplayName(actor) }}</span>
              <span v-if="collapsedActors[actor.id]" class="l1-collapse-dot" aria-hidden="true">+</span>
            </button>

            <div class="v-actor-l2-row">
              <div
                v-for="sub in visibleSubTracks(actor.id)"
                :key="`${actor.id}-vhead-${sub.id}`"
                class="v-sub-head"
                :class="[{ focused: actor.id === activeActorId && focusLayer === sub.id && !(sub.id === 'buffs' && focusGlobalBuffs) }, `vhead-${sub.id}`]"
                :style="{ width: `${verticalLaneWidth(actor.id, sub.id)}px` }"
                :title="`${actorDisplayName(actor)} ${sub.label}轨`"
                @click="emit('focus-layer', sub.id as FocusLayerId, actor.id)"
              >
                <span class="v-sub-lbl">
                  <GameIcon kind="stats" :id="sub.statIcon" :size="12" />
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

          <div class="v-actor-lanes">
            <div
              v-for="sub in visibleSubTracks(actor.id)"
              :key="`${actor.id}-vlane-${sub.id}`"
              class="v-lane-body"
              :class="[
                `vlane-${sub.id}`,
                {
                  focused: actor.id === activeActorId && focusLayer === sub.id && !(sub.id === 'buffs' && focusGlobalBuffs),
                  locked: sub.editable && lockedLayers[sub.id as EditableLayerId],
                },
              ]"
              :style="{ width: `${verticalLaneWidth(actor.id, sub.id)}px`, height: `${trackLengthPx}px` }"
              :aria-label="`${actorDisplayName(actor)}${sub.label}轨`"
              @pointerdown="handleSubLanePointerDown($event, actor.id)"
              @contextmenu.prevent="emit('lane-context', $event, actor.id, sub.id, $event.currentTarget as HTMLElement)"
            >
              <TimelineTrackLaneContent
                orientation="vertical"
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
                :col-width-px="verticalLaneWidth(actor.id, sub.id)"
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
  </div>
</template>

<style scoped>
.v-shell {
  display: grid;
  min-width: max-content;
}

.v-grid {
  display: flex;
  min-width: max-content;
  position: relative;
}

.v-grid-overlay {
  position: absolute;
  top: 56px;
  left: 64px;
  right: 0;
  width: calc(100% - 64px);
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

.v-global-time-range {
  position: absolute;
  left: 64px;
  right: 0;
  background: color-mix(in srgb, var(--element-hydro-light) 36%, transparent);
  border-top: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
  border-bottom: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
  pointer-events: none;
  z-index: 2;
}

.v-global-playhead {
  position: absolute;
  left: 64px;
  right: 0;
  height: 2px;
  margin-top: -1px;
  background: var(--ink);
  pointer-events: none;
  z-index: 8;
}

.v-global-marker {
  position: absolute;
  left: 64px;
  right: 0;
  border-top: 1px dashed var(--element-geo-primary);
  pointer-events: none;
  z-index: 4;
}

.v-global-snap {
  position: absolute;
  left: 64px;
  right: 0;
  pointer-events: none;
  z-index: 9;
}

.v-global-snap.is-semantic {
  height: 2px;
  margin-top: -1px;
  background: var(--element-hydro-primary);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--element-hydro-light) 70%, transparent);
}

.v-global-snap.is-grid {
  border-top: 1px dashed color-mix(in srgb, var(--element-hydro-deep) 70%, transparent);
}

.v-col-head {
  position: sticky;
  top: var(--v-sticky-top, 0px);
  z-index: 10;
  height: 56px;
  padding: 0 6px;
  background: var(--surface-subtle);
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 28%, var(--line));
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-weight: 700;
  white-space: nowrap;
}

.v-aura-item {
  position: absolute;
  left: 4px;
  right: 4px;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--el-light);
  border: 1px solid var(--el-primary);
  color: var(--el-deep);
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  z-index: 2;
}

.v-actor-group {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  flex-shrink: 0;
}

.v-actor-sticky-head {
  position: sticky;
  top: var(--v-sticky-top, 0px);
  z-index: 10;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  box-shadow: 0 2px 6px color-mix(in srgb, var(--ink) 5%, transparent);
}

.v-actor-l1 {
  position: relative;
  height: 30px;
  width: 100%;
  padding: 0 8px;
  border: 0;
  border-top: 3px solid var(--el-primary);
  border-bottom: 1px solid color-mix(in srgb, var(--el-primary) 26%, var(--line));
  border-radius: 0;
  background: var(--el-light);
  color: var(--el-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
}

.v-actor-l1:hover {
  filter: brightness(0.96);
}

.v-actor-l1:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.group-actor-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 96px;
}

.l1-collapse-dot {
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
  flex-shrink: 0;
}

.v-actor-l2-row {
  display: flex;
  height: 26px;
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 28%, var(--line));
  background: var(--surface);
}

.v-sub-head {
  height: 100%;
  flex-shrink: 0;
  padding: 0 4px;
  border-left: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.v-sub-head:first-child {
  border-left: 0;
}

.v-sub-head.focused {
  background: color-mix(in srgb, var(--ink) 7%, var(--surface));
  box-shadow:
    inset 2px 0 0 color-mix(in srgb, var(--ink) 38%, transparent),
    inset -2px 0 0 color-mix(in srgb, var(--ink) 38%, transparent);
  border-radius: 0;
  color: var(--ink);
  font-weight: 700;
}

.v-sub-lbl {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}

.v-sub-lbl :deep(.stats) {
  color: inherit;
}

.head-icon-btn {
  --button-hover-border: var(--line);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  min-height: 17px;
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
  width: 11px;
  height: 11px;
}

.v-sub-head:hover .head-icon-btn,
.head-icon-btn:focus-visible,
.head-icon-btn[aria-pressed='true'] { opacity: 1; }
.head-icon-btn:hover {
  background: var(--surface-subtle);
  border-color: var(--line);
  color: var(--ink);
}
.head-icon-btn[aria-pressed='true'] {
  --button-hover-border: var(--element-pyro-primary);
  background: var(--element-pyro-light); border-color: var(--element-pyro-primary); color: var(--element-pyro-deep);
}
.v-actor-lanes { display: flex; }
.v-lane-body {
  position: relative; flex-shrink: 0; cursor: crosshair; background-color: var(--surface-raised);
  border-left: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
}
.v-actor-lanes > .v-lane-body:first-child { border-left: 0; }
.v-aura-col > .v-lane-body { border-left: 0; background-color: var(--surface-raised); }
.v-lane-body.focused {
  background-color: color-mix(in srgb, var(--ink) 3.5%, var(--surface-raised));
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--ink) 28%, transparent), inset -2px 0 0 color-mix(in srgb, var(--ink) 28%, transparent);
  border-radius: 0;
}
.v-lane-body.locked { background-image: repeating-linear-gradient(-45deg, transparent 0 8px, color-mix(in srgb, var(--muted) 8%, transparent) 8px 16px); }
</style>
