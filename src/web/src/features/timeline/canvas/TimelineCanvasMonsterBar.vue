<script setup lang="ts">
import type { ProjectedEnemySegment } from '../domain';
import {
  formatTimelineRange,
  type FocusLayerId,
  type TimelineOrientation,
  type TimeUnit,
} from '../../../entities/project/timeline';
import type { MonsterLaneInfo } from '../composables/use-timeline-canvas-viewport';
import UiButton from '../../../shared/ui/UiButton.vue';
import TimelineTopLaneShell from './TimelineTopLaneShell.vue';

const props = withDefaults(defineProps<{
  orientation: TimelineOrientation;
  focusLayer: FocusLayerId;
  monsterLaneInfo: MonsterLaneInfo;
  enemySegments: readonly ProjectedEnemySegment[];
  displayDurationMs: number;
  timeUnit?: TimeUnit;
  fps?: number;
  pxAt: (ms: number) => number;
  spanPx: (ms: number) => number;
  trackLengthPx?: number;
}>(), {
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId];
  'open-monster-editor': [];
}>();

function segmentEndMs(seg: ProjectedEnemySegment, index: number): number {
  if (index === props.enemySegments.length - 1 && seg.isBase) {
    return Math.max(seg.endMs, props.displayDurationMs);
  }
  return seg.endMs;
}

function segmentCustomResistances(seg: ProjectedEnemySegment) {
  return seg.resistances.filter(res => Math.abs(res.pct - 10) > 1e-6);
}

function segmentUniformResPct(seg: ProjectedEnemySegment): number | null {
  if (!seg.resistances.length) return null;
  const first = seg.resistances[0].pct;
  return seg.resistances.every(res => Math.abs(res.pct - first) <= 1e-6) ? first : null;
}

function segmentTooltip(seg: ProjectedEnemySegment, index: number): string {
  const endMs = segmentEndMs(seg, index);
  const rangeText = seg.isBase && props.enemySegments.length === 1
    ? '常驻全轴'
    : formatTimelineRange(seg.startMs, endMs, props.timeUnit, props.fps);
  const resText = seg.resistances.map(res => `${res.label} ${res.pct}%`).join(' / ');
  const defParts: string[] = [];
  if (seg.defRed) defParts.push(`减防 ${seg.defRed}%`);
  if (seg.defIgn) defParts.push(`无视 ${seg.defIgn}%`);
  return [
    `${seg.label}（Lv.${seg.level}${defParts.length ? ` ${defParts.join(' ')}` : ''}）`,
    rangeText,
    resText,
    '点击调整怪物等级与元素抗性',
  ].join('\n');
}
</script>

<template>
  <TimelineTopLaneShell
    :orientation="orientation"
    tone="danger"
    l1-icon="defense"
    l1-label="怪物"
    l2-icon="defense"
    :l2-label="orientation === 'horizontal' ? '怪物' : '抗性'"
    head-title="怪物抗性轨&#10;点击聚焦并调整怪物等级与元素抗性"
    :focused="focusLayer === 'monster'"
    clickable
    :track-length-px="trackLengthPx"
    row-class="monster-row"
    head-class="monster-sticky"
    l1-class="h-row-l1 monster-l1"
    l2-class="h-row-l2 monster-l2"
    lane-class="monster-lane"
    col-class="v-monster-col"
    @head-click="emit('focus-layer', 'monster')"
    @lane-click="emit('open-monster-editor')"
  >
    <div
      v-for="(seg, idx) in enemySegments"
      :key="seg.id"
      :class="[
        orientation === 'horizontal' ? 'monster-res-bar' : 'v-monster-res-bar',
        { base: seg.isBase, custom: !seg.isBase },
      ]"
      data-tone="danger"
      :data-enemy-segment-id="seg.segmentId ?? seg.id"
      :style="orientation === 'horizontal'
        ? { left: `${pxAt(seg.startMs)}px`, width: `${Math.max(88, pxAt(segmentEndMs(seg, idx)) - pxAt(seg.startMs))}px` }
        : { top: `${pxAt(seg.startMs)}px`, height: `${Math.max(48, pxAt(segmentEndMs(seg, idx)) - pxAt(seg.startMs))}px` }"
      :title="segmentTooltip(seg, idx)"
      role="button"
      tabindex="0"
      @click.stop="emit('open-monster-editor')"
      @keydown.enter.stop="emit('open-monster-editor')"
    >
      <div :class="orientation === 'horizontal' ? 'monster-bar-content' : 'v-monster-bar-content'">
        <span class="m-badge" :class="{ base: seg.isBase }" data-ui-badge="mini">{{ seg.isBase ? '常驻' : seg.label }}</span>
        <span class="m-pill level">Lv.{{ seg.level }}</span>
        <span v-if="seg.defRed" class="m-pill">减防 {{ seg.defRed }}%</span>
        <span v-if="seg.defIgn" class="m-pill">无视 {{ seg.defIgn }}%</span>
        <template v-if="segmentUniformResPct(seg) !== null">
          <span class="m-pill res" :class="{ custom: Math.abs(segmentUniformResPct(seg)! - 10) > 1e-6 }">
            全抗 {{ segmentUniformResPct(seg) }}%
          </span>
        </template>
        <template v-else>
          <span
            v-for="res in (segmentCustomResistances(seg).length ? segmentCustomResistances(seg) : seg.resistances)"
            :key="res.element"
            class="m-pill res"
            :data-element="res.element === 'physical' ? 'geo' : res.element"
            :class="{ custom: Math.abs(res.pct - 10) > 1e-6 }"
          >
            {{ res.label }} {{ res.pct }}%
          </span>
          <span v-if="segmentCustomResistances(seg).length && segmentCustomResistances(seg).length < seg.resistances.length" class="m-pill res">
            其余 10%
          </span>
        </template>
        <UiButton
          class="m-edit-btn"
          :class="{ 'v-m-edit-btn': orientation === 'vertical' }"
          variant="soft"
          size="sm"
          tone="danger"
          @click.stop="emit('open-monster-editor')"
        >
          调抗性
        </UiButton>
      </div>
    </div>
  </TimelineTopLaneShell>
</template>
