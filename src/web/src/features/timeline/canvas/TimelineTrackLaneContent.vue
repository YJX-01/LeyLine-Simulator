<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Element } from '@leyline/schema';
import type { ActionSubRow, ActorTimelineProjection, ProjectedActionClip } from '../domain';
import {
  clampTimeMs,
  formatTimelineTime,
  resolveClipVisualSpans,
  type TimelineLayerId,
  type TimelineOrientation,
} from '../../../entities/project/timeline';
import { useTimelineCanvasContext } from '../composables/use-timeline-canvas-context';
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
} from '../composables/use-timeline-canvas-viewport';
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
  colWidthPx?: number;
}>();

const { props: canvasProps, interaction, viewport, host } = useTimelineCanvasContext();
const {
  selectedSet,
  previewTimeMs,
  previewActionRange,
  previewIntervalRange,
  previewBuffRange,
  handleRecordClick,
  handleBuffClick,
  handleStateClick,
  startRecordDrag,
  startActionResize,
  startBuffDrag,
  startBuffResize,
  startStateDrag,
  startIntervalResize,
} = interaction;
const { trackLengthPx, damageLayoutByActor, pxAt, spanPx } = viewport;

const hoveredActionId = ref<string | null>(null);
const liveSelectedIds = computed(() => [...selectedSet.value]);
const damageLayout = computed(() => damageLayoutByActor.value.get(props.actorId));

function rangePx(startMs: number, endMs: number): number {
  return Math.max(0, pxAt(endMs) - pxAt(startMs));
}

const actionVisualSpans = computed(() =>
  resolveClipVisualSpans(
    (props.lane?.actions ?? []).map(clip => {
      const range = previewActionRange(clip.id, clip.timeMs, clip.windupMs);
      return {
        id: clip.id,
        row: clip.row,
        startPx: pxAt(range.startMs),
        endPx: pxAt(range.startMs + Math.max(1, range.windupMs)),
      };
    }),
    {
      minUnconstrainedPx: 4,
      minCrowdedPx: 2,
      gapPx: 1,
    },
  ),
);

type EnergyDisplayMode = 'full' | 'compact' | 'dot';

const energyDisplayById = computed(() => {
  const map = new Map<string, { mode: EnergyDisplayMode; shortLabel: string }>();
  const list = (props.lane?.energyItems ?? [])
    .map(item => ({ item, pos: pxAt(previewTimeMs(item.id, item.timeMs)) }))
    .sort((a, b) => a.pos - b.pos || a.item.order - b.item.order);
  for (let i = 0; i < list.length; i++) {
    const cur = list[i];
    const prevDist = i > 0 ? cur.pos - list[i - 1].pos : Infinity;
    const nextDist = i + 1 < list.length ? list[i + 1].pos - cur.pos : Infinity;
    const nearest = Math.min(prevDist, nextDist);
    const mode: EnergyDisplayMode = props.orientation === 'horizontal'
      ? (nearest < 32 ? 'dot' : nearest < 84 ? 'compact' : 'full')
      : (nearest < 20 ? 'dot' : nearest < 28 ? 'compact' : 'full');
    const countMatch = cur.item.label.match(/×[\d.]+/);
    const shortLabel = countMatch ? countMatch[0] : cur.item.label.slice(0, 3);
    map.set(cur.item.id, { mode, shortLabel });
  }
  return map;
});

function actionWindupPx(actionId: string, baseStartMs: number, baseWindupMs: number): number {
  const visual = actionVisualSpans.value.get(actionId);
  if (visual !== undefined) return visual;
  const range = previewActionRange(actionId, baseStartMs, baseWindupMs);
  return rangePx(range.startMs, range.startMs + Math.max(1, range.windupMs));
}

type CooldownBand = {
  key: string;
  clipId: string;
  row: ActionSubRow;
  startPx: number;
  spanPx: number;
  tuckPx: number;
  showReadyTick: boolean;
  conflict: boolean;
  active: boolean;
};

const actionCooldownBands = computed<CooldownBand[]>(() => {
  if (props.subId !== 'action') return [];
  const list = props.lane?.actions ?? [];
  if (!list.length) return [];

  const byRow = new Map<ActionSubRow, {
    clip: ProjectedActionClip;
    startMs: number;
    startPx: number;
    visualSpan: number;
    visualEndPx: number;
    readyPx?: number;
  }[]>();

  for (const clip of list) {
    const range = previewActionRange(clip.id, clip.timeMs, clip.windupMs);
    const startPx = pxAt(range.startMs);
    const visualSpan = actionWindupPx(clip.id, clip.timeMs, clip.windupMs);
    const readyPx = clip.cooldownMs > 0
      ? pxAt(clampTimeMs(range.startMs + clip.cooldownStartOffsetMs + clip.cooldownMs))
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

  const bands: CooldownBand[] = [];
  for (const [row, items] of byRow.entries()) {
    items.sort((a, b) => a.startMs - b.startMs || a.clip.order - b.clip.order);
    for (let i = 0; i < items.length; i++) {
      const cur = items[i];
      if (cur.readyPx === undefined) continue;
      const bandStartPx = cur.visualEndPx;
      const readyPx = cur.readyPx;
      if (readyPx <= bandStartPx) continue;

      const tuckPx = Math.min(3, Math.max(0, Math.floor(cur.visualSpan) - 1));
      const isActive = selectedSet.value.has(cur.clip.id) || hoveredActionId.value === cur.clip.id;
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
            active: isActive || selectedSet.value.has(next.clip.id) || hoveredActionId.value === next.clip.id,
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
      :tooltip="actionTooltip(actorName, clip, canvasProps.fps, canvasProps.timeUnit)"
      :locked="canvasProps.lockedLayers.action"
      :accessible-label="`选择动作 ${clip.label}`"
      @mouseenter="hoveredActionId = clip.id"
      @mouseleave="hoveredActionId = hoveredActionId === clip.id ? null : hoveredActionId"
      @select="handleRecordClick(clip.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="startRecordDrag($event, clip.id, actorId, clip.timeMs, 'action')"
      @resizestart="(ev, edge) => startActionResize(ev, clip.id, actorId, clip.timeMs, clip.windupMs, edge)"
      @contextmenu="host.contextRecord($event, clip.id)"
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
      :tooltip="damageTooltip(actorName, clip, canvasProps.fps, canvasProps.timeUnit)"
      :locked="canvasProps.lockedLayers.damage"
      :accessible-label="`选择伤害点 ${clip.label}`"
      @select="handleRecordClick(clip.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="startRecordDrag($event, clip.id, actorId, clip.timeMs, 'damage')"
      @contextmenu="host.contextRecord($event, clip.id)"
    />
  </template>

  <template v-else-if="subId === 'energy'">
    <TimelineDerivedLayers
      :mode="orientation === 'horizontal' ? 'energy-h' : 'energy-v'"
      :element="element"
      :scale="canvasProps.scale"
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
      :energy-display="energyDisplayById.get(item.id)?.mode"
      :short-energy-label="energyDisplayById.get(item.id)?.shortLabel"
      :pos-px="pxAt(previewTimeMs(item.id, item.timeMs))"
      :selected="selectedSet.has(item.id)"
      :tooltip="`${item.label}\n${formatTimelineTime(item.timeMs, canvasProps.timeUnit, canvasProps.fps)}\n右键打开菜单`"
      :locked="canvasProps.lockedLayers.energy"
      :accessible-label="`选择充能记录 ${item.label}`"
      @select="handleRecordClick(item.id, actorId, $event.ctrlKey || $event.metaKey, $event.shiftKey)"
      @dragstart="startRecordDrag($event, item.id, actorId, item.timeMs, 'energy')"
      @contextmenu="host.contextRecord($event, item.id)"
    />
  </template>

  <template v-else-if="subId === 'buffs'">
    <TimelineDerivedLayers
      :mode="orientation === 'horizontal' ? 'buffs-h' : 'buffs-v'"
      :element="element"
      :scale="canvasProps.scale"
      :length-px="trackLengthPx"
      :lead-px="TRACK_LEAD_PX"
      :time-unit="canvasProps.timeUnit"
      :fps="canvasProps.fps"
      :locked="canvasProps.lockedLayers.buffs"
      :selected-ids="liveSelectedIds"
      :selected-buff-bar-id="canvasProps.selectedBuffBarId"
      :energy-curve="[]"
      :energy-warnings="[]"
      :buffs="lane?.buffs ?? []"
      :col-width-px="colWidthPx"
      :preview-buff-range="previewBuffRange"
      @select-buff="(ev, bar) => handleBuffClick(bar, ev.ctrlKey || ev.metaKey, ev.shiftKey)"
      @buff-dragstart="startBuffDrag"
      @buff-resizestart="startBuffResize"
      @context-buff="host.contextBuff"
    />
  </template>

  <template v-else>
    <TimelineStateLayer
      :orientation="orientation"
      :actor-id="actorId"
      :actor-name="actorName"
      :element="element"
      :items="lane?.states ?? []"
      :selected-ids="liveSelectedIds"
      :selected-state-item-id="canvasProps.selectedStateItemId"
      :locked="canvasProps.lockedLayers.state"
      :time-unit="canvasProps.timeUnit"
      :fps="canvasProps.fps"
      :px-at="pxAt"
      :preview-interval-range="previewIntervalRange"
      @select-state="handleStateClick"
      @state-dragstart="startStateDrag"
      @state-resizestart="startIntervalResize"
      @context-state="host.contextState"
    />
  </template>
</template>
