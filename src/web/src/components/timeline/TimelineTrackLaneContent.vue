<script setup lang="ts">
import type { Element } from '@leyline/schema';
import {
  formatHoverTime,
  type ActorTimelineProjection,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedDamageClip,
  type TimelineLayerId,
  type TimelineOrientation,
} from '../../domain/timeline';
import {
  actionTooltip,
  damageTooltip,
  formatShortDamage,
  TRACK_LEAD_PX,
} from '../../composables/use-timeline-canvas-viewport';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineTrackBlock from './TimelineTrackBlock.vue';

defineProps<{
  orientation: TimelineOrientation;
  actorId: string;
  actorName: string;
  subId: TimelineLayerId;
  lane?: ActorTimelineProjection;
  element: Element;
  lockedLayers: Record<EditableLayerId, boolean>;
  selectedIds: readonly string[];
  selectedSet: ReadonlySet<string>;
  selectedBuffBarId?: string;
  scale: number;
  fps: number;
  displayDurationMs: number;
  trackLengthPx: number;
  colWidthPx?: number;
  damageLayout?: { items: (ProjectedDamageClip & { row: number })[]; rowCount: number };
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  previewBuffRange: (recordId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
}>();

const emit = defineEmits<{
  'select-record': [id: string, actorId: string, additive: boolean, range: boolean];
  'select-buff': [bar: ProjectedBuffBar, additive: boolean, range: boolean];
  'record-dragstart': [event: PointerEvent, id: string, actorId: string, startTimeMs: number, layer: EditableLayerId];
  'buff-dragstart': [event: PointerEvent, bar: ProjectedBuffBar];
  'buff-resizestart': [event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end'];
  'interval-resizestart': [event: PointerEvent, intervalId: string, edge: 'start' | 'end', initialStartMs: number, initialEndMs: number];
  'context-record': [event: MouseEvent, id: string];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-interval': [event: MouseEvent, intervalId: string];
}>();
</script>

<template>
  <template v-if="subId === 'action'">
    <span
      v-for="(span, idx) in lane?.onFieldSpans ?? []"
      :key="`${actorId}-onfield-${idx}`"
      :class="orientation === 'horizontal' ? 'onfield-span' : 'v-onfield-span'"
      :style="orientation === 'horizontal'
        ? { left: `${pxAt(span.startMs)}px`, width: `${Math.max(4, spanPx((span.openEnded ? displayDurationMs : span.endMs) - span.startMs))}px` }
        : { top: `${pxAt(span.startMs)}px`, height: `${Math.max(4, spanPx((span.openEnded ? displayDurationMs : span.endMs) - span.startMs))}px` }"
      aria-hidden="true"
    ></span>
    <TimelineTrackBlock
      v-for="clip in lane?.actions ?? []"
      :key="clip.id"
      :id="clip.id"
      kind="action"
      :orientation="orientation"
      :element="element"
      :label="clip.label"
      :variant-badge="clip.variantBadge"
      :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
      :windup-px="spanPx(clip.windupMs)"
      :active-px="clip.activeMs > 0 ? spanPx(clip.activeMs) : 0"
      :cooldown-px="clip.cooldownMs > clip.activeMs ? spanPx(clip.cooldownMs - clip.activeMs) : 0"
      :selected="selectedSet.has(clip.id)"
      :estimated="clip.estimated"
      :has-warning="clip.hasWarning"
      :tooltip="actionTooltip(actorName, clip, fps)"
      :locked="lockedLayers.action"
      :accessible-label="`选择动作 ${clip.label}`"
      @select="emit('select-record', clip.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="emit('record-dragstart', $event, clip.id, actorId, clip.timeMs, 'action')"
      @contextmenu="emit('context-record', $event, clip.id)"
    />
  </template>

  <template v-else-if="subId === 'damage'">
    <TimelineTrackBlock
      v-for="clip in damageLayout?.items ?? []"
      :key="clip.id"
      :id="clip.id"
      kind="damage"
      :orientation="orientation"
      :element="clip.element"
      :label="orientation === 'horizontal' ? clip.label : clip.shortLabel"
      :damage-text="formatShortDamage(clip.value)"
      :hero="clip.share >= 0.6"
      :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
      :top-px="orientation === 'horizontal' && (damageLayout?.rowCount ?? 1) > 1 ? 6 + clip.row * 22 : undefined"
      :left-px="orientation === 'vertical' ? 14 + clip.row * 18 : undefined"
      :height-px="orientation === 'horizontal' ? Math.round(6 + clip.share * 9) : undefined"
      :selected="selectedSet.has(clip.id)"
      :tooltip="damageTooltip(actorName, clip, fps)"
      :locked="lockedLayers.damage"
      :accessible-label="`选择伤害点 ${clip.label}`"
      @select="emit('select-record', clip.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="emit('record-dragstart', $event, clip.id, actorId, clip.timeMs, 'damage')"
      @contextmenu="emit('context-record', $event, clip.id)"
    />
  </template>

  <template v-else-if="subId === 'energy'">
    <TimelineDerivedLayers
      :mode="orientation === 'horizontal' ? 'energy-h' : 'energy-v'"
      :element="element"
      :scale="scale"
      :length-px="trackLengthPx"
      :lead-px="TRACK_LEAD_PX"
      :energy-curve="lane?.energyCurve ?? []"
      :energy-warnings="lane?.energyWarnings ?? []"
      :energy-items="lane?.energyItems ?? []"
      :buffs="[]"
      :col-width-px="colWidthPx"
    />
    <TimelineTrackBlock
      v-for="item in lane?.energyItems ?? []"
      :key="item.id"
      :id="item.id"
      kind="energy"
      :orientation="orientation"
      :element="item.element ?? 'anemo'"
      :label="item.label"
      :pos-px="pxAt(previewTimeMs(item.id, item.timeMs))"
      :selected="selectedSet.has(item.id)"
      :tooltip="`${item.label}\n${formatHoverTime(item.timeMs, fps)}\n右键打开菜单`"
      :locked="lockedLayers.energy"
      :accessible-label="`选择充能记录 ${item.label}`"
      @select="emit('select-record', item.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="emit('record-dragstart', $event, item.id, actorId, item.timeMs, 'energy')"
      @contextmenu="emit('context-record', $event, item.id)"
    />
  </template>

  <template v-else-if="subId === 'buffs'">
    <TimelineDerivedLayers
      :mode="orientation === 'horizontal' ? 'buffs-h' : 'buffs-v'"
      :element="element"
      :scale="scale"
      :length-px="trackLengthPx"
      :lead-px="TRACK_LEAD_PX"
      :locked="lockedLayers.buffs"
      :selected-ids="selectedIds"
      :selected-buff-bar-id="selectedBuffBarId"
      :energy-curve="[]"
      :energy-warnings="[]"
      :buffs="lane?.buffs ?? []"
      :col-width-px="colWidthPx"
      :preview-buff-range="previewBuffRange"
      @select-buff="(ev, bar) => emit('select-buff', bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
      @buff-dragstart="(ev, bar) => emit('buff-dragstart', ev, bar)"
      @buff-resizestart="(ev, bar, edge) => emit('buff-resizestart', ev, bar, edge)"
      @context-buff="(ev, bar) => emit('context-buff', ev, bar)"
    />
  </template>

  <template v-else>
    <TimelineTrackBlock
      v-for="item in lane?.states ?? []"
      :key="item.id"
      :id="item.id"
      :kind="item.kind === 'interval' ? 'state-interval' : 'state-event'"
      :orientation="orientation"
      :element="element"
      :label="item.label"
      :pos-px="pxAt(item.kind === 'event' ? previewTimeMs(item.id, item.startMs) : previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs)"
      :span-px="item.kind === 'interval' ? spanPx(previewIntervalRange(item.intervalId, item.startMs, item.endMs).endMs - previewIntervalRange(item.intervalId, item.startMs, item.endMs).startMs) : spanPx(item.endMs - item.startMs)"
      :selected="selectedSet.has(item.id)"
      :tooltip="`${item.label}\n${formatHoverTime(item.startMs, fps)} 至 ${formatHoverTime(item.endMs, fps)}${item.kind === 'interval' ? (orientation === 'horizontal' ? '\n拖动左右边缘调整时长，右键可删除' : '\n拖动上下边缘调整时长，右键可删除') : ''}`"
      :locked="lockedLayers.state"
      :accessible-label="`选择状态 ${item.label}`"
      @select="item.kind === 'event' ? emit('select-record', item.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey) : undefined"
      @dragstart="item.kind === 'event' ? emit('record-dragstart', $event, item.id, actorId, item.startMs, 'state') : undefined"
      @resizestart="(ev, edge) => item.intervalId ? emit('interval-resizestart', ev, item.intervalId, edge, item.startMs, item.endMs) : undefined"
      @contextmenu="item.kind === 'event' ? emit('context-record', $event, item.id) : (item.intervalId ? emit('context-interval', $event, item.intervalId) : undefined)"
    />
  </template>
</template>

<style scoped>
.onfield-span {
  position: absolute;
  top: 2px;
  bottom: 2px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-light) 48%, transparent);
  border-bottom: 2px solid color-mix(in srgb, var(--el-primary) 72%, transparent);
  pointer-events: none;
  z-index: 2;
}

.v-onfield-span {
  position: absolute;
  left: 2px;
  right: 2px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-light) 44%, transparent);
  border-left: 2px solid color-mix(in srgb, var(--el-primary) 72%, transparent);
  pointer-events: none;
  z-index: 2;
}
</style>
