<script setup lang="ts">
import { formatTimelineRange, type FocusLayerId, type ProjectedEnemySegment, type TimelineOrientation, type TimeUnit } from '../../domain/timeline';
import type { MonsterLaneInfo } from '../../composables/use-timeline-canvas-viewport';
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
    tone="pyro"
    l1-icon="defense"
    l1-label="怪物"
    l2-icon="defense"
    :l2-label="orientation === 'horizontal' ? '怪物' : '抗性'"
    head-title="怪物抗性轨，点击聚焦并调整怪物等级与元素抗性"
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
    @lane-click="emit('focus-layer', 'monster'); emit('open-monster-editor')"
  >
    <div
      v-for="(seg, idx) in enemySegments"
      :key="seg.id"
      :class="[
        orientation === 'horizontal' ? 'monster-res-bar' : 'v-monster-res-bar',
        { base: seg.isBase, custom: !seg.isBase },
      ]"
      :data-enemy-segment-id="seg.segmentId ?? seg.id"
      :style="orientation === 'horizontal'
        ? { left: `${pxAt(seg.startMs)}px`, width: `${Math.max(88, pxAt(segmentEndMs(seg, idx)) - pxAt(seg.startMs))}px` }
        : { top: `${pxAt(seg.startMs)}px`, height: `${Math.max(48, pxAt(segmentEndMs(seg, idx)) - pxAt(seg.startMs))}px` }"
      :title="segmentTooltip(seg, idx)"
      role="button"
      tabindex="0"
      @click.stop="emit('focus-layer', 'monster'); emit('open-monster-editor')"
      @keydown.enter.stop="emit('focus-layer', 'monster'); emit('open-monster-editor')"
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
        <button
          type="button"
          class="ui-action soft m-edit-btn"
          :class="{ 'v-m-edit-btn': orientation === 'vertical' }"
          data-size="sm"
          data-accent="pyro"
          @click.stop="emit('open-monster-editor')"
        >
          调抗性
        </button>
      </div>
    </div>
  </TimelineTopLaneShell>
</template>

<style scoped>
.monster-res-bar {
  position: absolute;
  top: 8px;
  height: 30px;
  border-radius: 4px;
  border: 1px dashed color-mix(in srgb, var(--element-pyro-primary) 72%, var(--line));
  background: color-mix(in srgb, var(--element-pyro-light) 44%, transparent);
  display: flex;
  align-items: center;
  overflow: hidden;
  cursor: pointer;
  z-index: 3;
}

.v-monster-res-bar {
  position: absolute;
  left: 6px;
  right: 6px;
  border-radius: 4px;
  border: 1px dashed color-mix(in srgb, var(--element-pyro-primary) 72%, var(--line));
  background: color-mix(in srgb, var(--element-pyro-light) 44%, transparent);
  overflow: hidden;
  cursor: pointer;
  z-index: 3;
}

.monster-res-bar.custom,
.v-monster-res-bar.custom {
  border-style: solid;
  border-color: var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 78%, var(--surface-raised));
}

.monster-res-bar:hover,
.v-monster-res-bar:hover {
  filter: brightness(0.97);
}

.monster-bar-content {
  position: sticky;
  left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  white-space: nowrap;
}

.v-monster-bar-content {
  position: sticky;
  top: 62px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 6px 5px;
}

.v-monster-bar-content .m-pill,
.v-monster-bar-content .m-badge {
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.m-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--element-pyro-deep);
  color: var(--surface-raised);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  flex-shrink: 0;
}

.m-badge.base {
  background: color-mix(in srgb, var(--element-pyro-deep) 78%, var(--surface-raised));
}

.m-pill {
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
}

.m-pill.level {
  border-color: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.m-pill.res {
  color: var(--muted);
  font-weight: 600;
}

.m-pill.res.custom {
  border-color: var(--el-primary);
  background: var(--el-light);
  color: var(--el-deep);
  font-weight: 700;
}

.m-edit-btn {
  margin-left: 4px;
}

.v-m-edit-btn {
  margin-left: 0;
  margin-top: 2px;
  width: 100%;
}
</style>
