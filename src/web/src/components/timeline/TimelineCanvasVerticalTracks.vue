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
  ticks: readonly RulerTick[];
  showVerticalSubCol: boolean;
  monsterLaneInfo: MonsterLaneInfo;
  rulerGhost: RulerGhostState | null;
  dragHud: DragHudState | null;
  damageLayoutByActor: ReadonlyMap<string, { items: (ProjectedDamageClip & { row: number })[]; rowCount: number }>;
  verticalSubColWidth: (actorId: string) => number;
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
}>();

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId];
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
    class="v-shell"
    :style="{ '--grid-step': `${scale}px`, '--v-sticky-top': visibleLayers.monster ? '36px' : '0px' }"
  >
    <TimelineCanvasMonsterBar
      v-if="visibleLayers.monster"
      orientation="vertical"
      :focus-layer="focusLayer"
      :monster-lane-info="monsterLaneInfo"
      @focus-layer="emit('focus-layer', $event)"
      @open-monster-editor="emit('open-monster-editor')"
    />

    <div class="v-grid">
      <TimelineCanvasRuler
        orientation="vertical"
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

      <div v-if="visibleLayers.auras" class="v-aura-col">
        <div class="v-col-head">附着</div>
        <div
          class="v-lane-body"
          :style="{ height: `${trackLengthPx}px` }"
          @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
          @contextmenu.prevent="emit('lane-context', $event, project.candidate.actors[0]?.id ?? '', 'auras', $event.currentTarget as HTMLElement)"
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
        <div class="v-main-col" :class="{ 'has-damage': visibleLayers.damage }">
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
            @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
            @contextmenu.prevent="emit('lane-context', $event, actor.id, 'action', $event.currentTarget as HTMLElement)"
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
                :tooltip="actionTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip, fps)"
                :locked="lockedLayers.action"
                :accessible-label="`选择动作 ${clip.label}`"
                @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                @dragstart="emit('record-dragstart', $event, clip.id, actor.id, clip.timeMs, 'action')"
                @contextmenu="emit('context-record', $event, clip.id)"
              />
            </template>
            <template v-if="visibleLayers.damage">
              <TimelineTrackBlock
                v-for="clip in damageLayoutByActor.get(actor.id)?.items ?? []"
                :key="clip.id"
                :id="clip.id"
                kind="damage"
                orientation="vertical"
                :element="clip.element"
                :label="clip.shortLabel"
                :damage-text="formatShortDamage(clip.value)"
                :hero="clip.share >= 0.6"
                :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
                :right-px="4 + clip.row * 18"
                :selected="selectedSet.has(clip.id)"
                :tooltip="damageTooltip(actor.name ?? actor.build?.character.identity.name ?? '角色', clip, fps)"
                :locked="lockedLayers.damage"
                :accessible-label="`选择伤害点 ${clip.label}`"
                @select="emit('select-record', clip.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
                @dragstart="emit('record-dragstart', $event, clip.id, actor.id, clip.timeMs, 'damage')"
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
                @dragstart="emit('record-dragstart', $event, item.id, actor.id, item.timeMs, 'energy')"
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
                :pos-px="pxAt(item.kind === 'event' ? previewTimeMs(item.id, item.startMs) : previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs)"
                :span-px="item.kind === 'interval' ? spanPx(previewIntervalRange(item.intervalId, item.startMs, item.endMs).endMs - previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs) : spanPx(item.endMs - item.startMs)"
                :selected="selectedSet.has(item.id)"
                :tooltip="`${item.label}\n${formatHoverTime(item.startMs, fps)}${item.kind === 'interval' ? ` 至 ${formatHoverTime(item.endMs, fps)}\n拖动上下边缘调整时长，右键可删除` : ''}`"
                :locked="lockedLayers.state"
                :accessible-label="`选择状态 ${item.label}`"
                @select="item.kind === 'event' ? emit('select-record', item.id, actor.id, $event.ctrlKey || $event.metaKey, $event.shiftKey) : undefined"
                @dragstart="item.kind === 'event' ? emit('record-dragstart', $event, item.id, actor.id, item.startMs, 'state') : undefined"
                @resizestart="(ev, edge) => item.intervalId ? emit('interval-resizestart', ev, item.intervalId, edge, item.startMs, item.endMs) : undefined"
                @contextmenu="item.kind === 'event' ? emit('context-record', $event, item.id) : (item.intervalId ? emit('context-interval', $event, item.intervalId) : undefined)"
              />
            </template>
            <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
          </div>
        </div>

        <div
          v-if="showVerticalSubCol"
          class="v-sub-col"
          :style="{ width: `${verticalSubColWidth(actor.id)}px` }"
          aria-label="辅助图层细子列"
        >
          <div class="v-col-head sub-head" :title="visibleLayers.energy && visibleLayers.buffs ? '充能与增益细子列' : visibleLayers.energy ? '充能折线' : '增益覆盖'">
            <GameIcon v-if="visibleLayers.energy" kind="stats" id="energyRecharge" :size="14" />
            <GameIcon v-if="visibleLayers.buffs" kind="stats" id="attackPercent" :size="14" />
          </div>
          <div
            class="v-lane-body"
            :style="{ height: `${trackLengthPx}px` }"
            @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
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
              :sub-col-width-px="verticalSubColWidth(actor.id)"
              @select-buff="(ev, bar) => emit('select-buff', bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
              @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
            />
            <span class="v-playhead" :style="{ top: `${cursorPx}px` }"></span>
          </div>
        </div>
      </div>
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

.v-col-head {
  position: sticky;
  top: var(--v-sticky-top, 0px);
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

.v-lane-body {
  position: relative;
  cursor: crosshair;
  background-image: repeating-linear-gradient(180deg, color-mix(in srgb, var(--line) 48%, transparent) 0 1px, transparent 1px var(--grid-step));
  background-position: 0 var(--track-lead);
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
  border-radius: 4px;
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
  width: 172px;
  flex-shrink: 0;
}

.v-main-col.has-damage :deep(.v-clip),
.v-main-col.has-damage :deep(.v-clip-energy),
.v-main-col.has-damage :deep(.v-state-interval),
.v-main-col.has-damage :deep(.v-clip-state-event) {
  right: 28px;
}

.actor-col-head {
  background: var(--el-light);
  color: var(--el-deep);
  border-top: 3px solid var(--el-primary);
}

.group-actor-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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

.sub-head :deep(.stats) {
  color: inherit;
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
</style>
