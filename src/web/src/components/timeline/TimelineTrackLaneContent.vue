<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import {
  formatTimelineTime,
  resolveClipVisualSpans,
  type ActorTimelineProjection,
  type EditableLayerId,
  type ProjectedBuffBar,
  type ProjectedDamageClip,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/timeline';
import {
  actionTooltip,
  damageTooltip,
  formatShortDamage,
  TRACK_LEAD_PX,
} from '../../composables/use-timeline-canvas-viewport';
import TimelineDerivedLayers from './TimelineDerivedLayers.vue';
import TimelineStateLayer from './TimelineStateLayer.vue';
import TimelineTrackBlock from './TimelineTrackBlock.vue';

const props = defineProps<{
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
  selectedStateItemId?: string;
  scale: number;
  timeUnit?: TimeUnit;
  fps: number;
  displayDurationMs: number;
  trackLengthPx: number;
  colWidthPx?: number;
  damageLayout?: { items: (ProjectedDamageClip & { row: number })[]; rowCount: number };
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  previewTimeMs: (id: string, baseMs: number) => number;
  previewActionRange: (actionId: string, baseStartMs: number, baseWindupMs: number) => { startMs: number; windupMs: number };
  previewIntervalRange: (intervalId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
  previewBuffRange: (recordId: string | undefined, baseStartMs: number, baseEndMs: number) => { startMs: number; endMs: number };
}>();

const emit = defineEmits<{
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

function rangePx(startMs: number, endMs: number): number {
  return Math.max(0, props.pxAt(endMs) - props.pxAt(startMs));
}

const actionVisualSpans = computed(() =>
  resolveClipVisualSpans(
    (props.lane?.actions ?? []).map(clip => {
      const range = props.previewActionRange(clip.id, clip.timeMs, clip.windupMs);
      return {
        id: clip.id,
        row: 0,
        startPx: props.pxAt(range.startMs),
        endPx: props.pxAt(range.startMs + Math.max(1, range.windupMs)),
      };
    }),
    {
      minUnconstrainedPx: props.orientation === 'horizontal' ? 16 : 18,
      minCrowdedPx: 1,
    },
  ),
);

function actionWindupPx(actionId: string, baseStartMs: number, baseWindupMs: number): number {
  const visual = actionVisualSpans.value.get(actionId);
  if (visual !== undefined) return visual;
  const range = props.previewActionRange(actionId, baseStartMs, baseWindupMs);
  return rangePx(range.startMs, range.startMs + Math.max(1, range.windupMs));
}
</script>

<template>
  <template v-if="subId === 'action'">
    <TimelineTrackBlock
      v-for="clip in lane?.actions ?? []"
      :key="clip.id"
      :id="clip.id"
      kind="action"
      :orientation="orientation"
      :element="element"
      :label="clip.shortLabel"
      :variant-badge="clip.variantBadge"
      :pos-px="pxAt(previewActionRange(clip.id, clip.timeMs, clip.windupMs).startMs)"
      :windup-px="actionWindupPx(clip.id, clip.timeMs, clip.windupMs)"
      :active-px="clip.activeMs > 0 ? spanPx(clip.activeMs) : 0"
      :cooldown-px="clip.cooldownMs > clip.activeMs ? spanPx(clip.cooldownMs - clip.activeMs) : 0"
      :selected="selectedSet.has(clip.id)"
      :estimated="clip.estimated"
      :has-warning="clip.hasWarning"
      :tooltip="actionTooltip(actorName, clip, fps, timeUnit)"
      :locked="lockedLayers.action"
      :accessible-label="`选择动作 ${clip.label}`"
      @select="emit('select-record', clip.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="emit('record-dragstart', $event, clip.id, actorId, clip.timeMs, 'action')"
      @resizestart="(ev, edge) => emit('action-resizestart', ev, clip.id, actorId, clip.timeMs, clip.windupMs, edge)"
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
      :snapshot="clip.snapshot"
      :pos-px="pxAt(previewTimeMs(clip.id, clip.timeMs))"
      :top-px="orientation === 'horizontal' && (damageLayout?.rowCount ?? 1) > 1 ? 10 + clip.row * 24 : undefined"
      :left-px="orientation === 'vertical' ? ((damageLayout?.rowCount ?? 1) <= 1 ? 40 : 12 + clip.row * 20) : undefined"
      :height-px="orientation === 'horizontal' ? Math.round(6 + clip.share * 9) : undefined"
      :selected="selectedSet.has(clip.id)"
      :tooltip="damageTooltip(actorName, clip, fps, timeUnit)"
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
      :tooltip="`${item.label}\n${formatTimelineTime(item.timeMs, timeUnit ?? 's', fps)}\n右键打开菜单`"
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
      :time-unit="timeUnit"
      :fps="fps"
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
    <TimelineStateLayer
      :orientation="orientation"
      :actor-id="actorId"
      :actor-name="actorName"
      :element="element"
      :items="lane?.states ?? []"
      :selected-state-item-id="selectedStateItemId"
      :locked="lockedLayers.state"
      :time-unit="timeUnit"
      :fps="fps"
      :px-at="pxAt"
      :preview-interval-range="previewIntervalRange"
      @select-state="emit('select-state', $event)"
      @state-dragstart="(ev, item) => emit('state-dragstart', ev, item)"
      @state-resizestart="(ev, item, edge) => emit('interval-resizestart', ev, item, edge)"
      @context-state="(ev, item) => emit('context-state', ev, item)"
    />
  </template>
</template>
