<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Element } from '@leyline/schema';
import {
  clampTimeMs,
  formatTimelineTime,
  resolveClipVisualSpans,
  type ActionSubRow,
  type ActorTimelineProjection,
  type EditableLayerId,
  type ProjectedActionClip,
  type ProjectedBuffBar,
  type ProjectedDamageClip,
  type ProjectedStateItem,
  type TimelineLayerId,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../domain/timeline';
import {
  ACTION_CLIP_ROW_INSET_PX,
  ACTION_SUB_COL_WIDTH_PX,
  ACTION_SUB_ROW_HEIGHT_PX,
  ACTION_VERTICAL_CLIP_INSET_PX,
  ACTION_VERTICAL_CLIP_WIDTH_PX,
  actionTooltip,
  damageTooltip,
  formatShortDamage,
  TRACK_LEAD_PX,
} from '../../../composables/timeline/use-timeline-canvas-viewport';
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

const hoveredActionId = ref<string | null>(null);

function rangePx(startMs: number, endMs: number): number {
  return Math.max(0, props.pxAt(endMs) - props.pxAt(startMs));
}

const actionVisualSpans = computed(() =>
  resolveClipVisualSpans(
    (props.lane?.actions ?? []).map(clip => {
      const range = props.previewActionRange(clip.id, clip.timeMs, clip.windupMs);
      return {
        id: clip.id,
        row: clip.row,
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

const actionCooldownBands = computed<{
  key: string;
  clipId: string;
  row: ActionSubRow;
  startPx: number;
  spanPx: number;
  tuckPx: number;
  showReadyTick: boolean;
  conflict: boolean;
  active: boolean;
}[]>(() => {
  if (props.subId !== 'action') return [];
  const actions = props.lane?.actions ?? [];
  if (!actions.length) return [];

  const byRow = new Map<ActionSubRow, {
    clip: ProjectedActionClip;
    startMs: number;
    startPx: number;
    visualSpan: number;
    visualEndPx: number;
    readyPx?: number;
  }[]>();

  for (const clip of actions) {
    const range = props.previewActionRange(clip.id, clip.timeMs, clip.windupMs);
    const startPx = props.pxAt(range.startMs);
    const visualSpan = actionWindupPx(clip.id, clip.timeMs, clip.windupMs);
    const readyPx = clip.cooldownMs > 0
      ? props.pxAt(clampTimeMs(range.startMs + clip.cooldownStartOffsetMs + clip.cooldownMs))
      : undefined;
    const bucket = byRow.get(clip.row) ?? [];
    bucket.push({
      clip,
      startMs: range.startMs,
      startPx,
      visualSpan,
      visualEndPx: startPx + visualSpan,
      readyPx,
    });
    byRow.set(clip.row, bucket);
  }

  const bands: {
    key: string;
    clipId: string;
    row: ActionSubRow;
    startPx: number;
    spanPx: number;
    tuckPx: number;
    showReadyTick: boolean;
    conflict: boolean;
    active: boolean;
  }[] = [];
  for (const [row, items] of byRow.entries()) {
    items.sort((a, b) => a.startMs - b.startMs || a.clip.order - b.clip.order);
    for (let i = 0; i < items.length; i++) {
      const cur = items[i];
      if (cur.readyPx === undefined) continue;
      const bandStartPx = cur.visualEndPx;
      const readyPx = cur.readyPx;
      if (readyPx <= bandStartPx) continue;

      const tuckPx = Math.min(3, Math.max(0, Math.floor(cur.visualSpan) - 1));
      const isActive = props.selectedSet.has(cur.clip.id) || hoveredActionId.value === cur.clip.id;
      const next = items[i + 1];

      if (!next || next.startPx >= readyPx) {
        bands.push({
          key: `${cur.clip.id}-cd`,
          clipId: cur.clip.id,
          row,
          startPx: bandStartPx,
          spanPx: readyPx - bandStartPx,
          tuckPx,
          showReadyTick: true,
          conflict: false,
          active: isActive,
        });
      } else if (next.clip.hasWarning) {
        if (next.startPx > bandStartPx) {
          bands.push({
            key: `${cur.clip.id}-cd`,
            clipId: cur.clip.id,
            row,
            startPx: bandStartPx,
            spanPx: next.startPx - bandStartPx,
            tuckPx,
            showReadyTick: false,
            conflict: false,
            active: isActive,
          });
        }
        const conflictStartPx = Math.max(bandStartPx, next.startPx);
        if (readyPx > conflictStartPx) {
          bands.push({
            key: `${cur.clip.id}-cd-conflict`,
            clipId: cur.clip.id,
            row,
            startPx: conflictStartPx,
            spanPx: readyPx - conflictStartPx,
            tuckPx: 0,
            showReadyTick: true,
            conflict: true,
            active: isActive || props.selectedSet.has(next.clip.id) || hoveredActionId.value === next.clip.id,
          });
        }
      } else if (next.startPx > bandStartPx) {
        bands.push({
          key: `${cur.clip.id}-cd`,
          clipId: cur.clip.id,
          row,
          startPx: bandStartPx,
          spanPx: next.startPx - bandStartPx,
          tuckPx,
          showReadyTick: false,
          conflict: false,
          active: isActive,
        });
      }
    }
  }
  return bands;
});
</script>

<template>
  <template v-if="subId === 'action'">
    <div
      class="action-subrow-guides"
      :class="orientation === 'horizontal' ? 'is-h' : 'is-v'"
      aria-hidden="true"
    >
      <span
        class="action-subrow-guide"
        :style="orientation === 'horizontal'
          ? { top: `${ACTION_SUB_ROW_HEIGHT_PX}px` }
          : { left: `${ACTION_SUB_COL_WIDTH_PX}px` }"
      ></span>
      <span
        class="action-subrow-guide"
        :style="orientation === 'horizontal'
          ? { top: `${ACTION_SUB_ROW_HEIGHT_PX * 2}px` }
          : { left: `${ACTION_SUB_COL_WIDTH_PX * 2}px` }"
      ></span>
    </div>

    <span
      v-for="band in actionCooldownBands"
      :key="band.key"
      :class="[
        orientation === 'horizontal' ? 'clip-cd-band' : 'v-clip-cd-band',
        { active: band.active, conflict: band.conflict, 'has-ready': band.showReadyTick },
      ]"
      :data-element="element"
      :data-cd-clip-id="band.clipId"
      :data-action-row="band.row"
      :style="orientation === 'horizontal'
        ? {
            left: `${band.startPx - band.tuckPx}px`,
            width: `${band.spanPx + band.tuckPx}px`,
            top: `${band.row * ACTION_SUB_ROW_HEIGHT_PX + ACTION_CLIP_ROW_INSET_PX}px`,
          }
        : {
            top: `${band.startPx - band.tuckPx}px`,
            height: `${band.spanPx + band.tuckPx}px`,
            left: `${band.row * ACTION_SUB_COL_WIDTH_PX + ACTION_VERTICAL_CLIP_INSET_PX}px`,
            width: `${ACTION_VERTICAL_CLIP_WIDTH_PX}px`,
          }"
      aria-hidden="true"
    ></span>

    <TimelineTrackBlock
      v-for="clip in lane?.actions ?? []"
      :key="clip.id"
      :id="clip.id"
      kind="action"
      :orientation="orientation"
      :element="element"
      :label="clip.shortLabel"
      :variant-badge="clip.variantBadge"
      :action-row="clip.row"
      :pos-px="pxAt(previewActionRange(clip.id, clip.timeMs, clip.windupMs).startMs)"
      :top-px="orientation === 'horizontal' ? clip.row * ACTION_SUB_ROW_HEIGHT_PX + ACTION_CLIP_ROW_INSET_PX : undefined"
      :left-px="orientation === 'vertical' ? clip.row * ACTION_SUB_COL_WIDTH_PX + ACTION_VERTICAL_CLIP_INSET_PX : undefined"
      :width-px="orientation === 'vertical' ? ACTION_VERTICAL_CLIP_WIDTH_PX : undefined"
      :windup-px="actionWindupPx(clip.id, clip.timeMs, clip.windupMs)"
      :active-px="clip.activeMs > 0 ? spanPx(clip.activeMs) : 0"
      :selected="selectedSet.has(clip.id)"
      :estimated="clip.timingSource === 'estimated'"
      :has-warning="clip.hasWarning"
      :tooltip="actionTooltip(actorName, clip, fps, timeUnit)"
      :locked="lockedLayers.action"
      :accessible-label="`选择动作 ${clip.label}`"
      @mouseenter="hoveredActionId = clip.id"
      @mouseleave="hoveredActionId = hoveredActionId === clip.id ? null : hoveredActionId"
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

<style scoped>
.action-subrow-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.action-subrow-guides.is-h .action-subrow-guide {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: color-mix(in srgb, var(--line) 48%, transparent);
}

.action-subrow-guides.is-v .action-subrow-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: color-mix(in srgb, var(--line) 48%, transparent);
}

.clip-cd-band {
  --cd-edge: color-mix(in srgb, var(--el-deep) 50%, transparent);
  --cd-ready-edge: var(--el-deep);
  box-sizing: border-box;
  position: absolute;
  height: 26px;
  border-top: 1px solid var(--cd-edge);
  border-bottom: 1px solid var(--cd-edge);
  border-left: 0;
  border-right: 0;
  border-radius: 0;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--el-primary) 20%, transparent) 0%,
    color-mix(in srgb, var(--el-primary) 10%, transparent) 60%,
    color-mix(in srgb, var(--el-primary) 4.5%, transparent) 100%
  );
  pointer-events: none;
  z-index: 2;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.clip-cd-band.has-ready {
  border-right: 3px solid var(--cd-ready-edge);
  border-radius: 0 4px 4px 0;
}

.clip-cd-band.active {
  --cd-edge: color-mix(in srgb, var(--el-deep) 78%, transparent);
  --cd-ready-edge: var(--el-deep);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--el-primary) 28%, transparent) 0%,
    color-mix(in srgb, var(--el-primary) 15%, transparent) 60%,
    color-mix(in srgb, var(--el-primary) 7%, transparent) 100%
  );
}

.clip-cd-band.conflict {
  --cd-edge: color-mix(in srgb, var(--element-pyro-deep) 70%, transparent);
  --cd-ready-edge: var(--element-pyro-deep);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--element-pyro-primary) 24%, transparent) 0%,
    color-mix(in srgb, var(--element-pyro-primary) 10%, transparent) 100%
  );
}

.v-clip-cd-band {
  --cd-edge: color-mix(in srgb, var(--el-deep) 50%, transparent);
  --cd-ready-edge: var(--el-deep);
  box-sizing: border-box;
  position: absolute;
  border-left: 1px solid var(--cd-edge);
  border-right: 1px solid var(--cd-edge);
  border-top: 0;
  border-bottom: 0;
  border-radius: 0;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--el-primary) 20%, transparent) 0%,
    color-mix(in srgb, var(--el-primary) 10%, transparent) 60%,
    color-mix(in srgb, var(--el-primary) 4.5%, transparent) 100%
  );
  pointer-events: none;
  z-index: 2;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.v-clip-cd-band.has-ready {
  border-bottom: 3px solid var(--cd-ready-edge);
  border-radius: 0 0 4px 4px;
}

.v-clip-cd-band.active {
  --cd-edge: color-mix(in srgb, var(--el-deep) 78%, transparent);
  --cd-ready-edge: var(--el-deep);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--el-primary) 28%, transparent) 0%,
    color-mix(in srgb, var(--el-primary) 15%, transparent) 60%,
    color-mix(in srgb, var(--el-primary) 7%, transparent) 100%
  );
}

.v-clip-cd-band.conflict {
  --cd-edge: color-mix(in srgb, var(--element-pyro-deep) 70%, transparent);
  --cd-ready-edge: var(--element-pyro-deep);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--element-pyro-primary) 24%, transparent) 0%,
    color-mix(in srgb, var(--element-pyro-primary) 10%, transparent) 100%
  );
}
</style>
