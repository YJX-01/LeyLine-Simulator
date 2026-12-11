<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import {
  spanToPx,
  timeToPx,
  type ProjectedBuffBar,
  type ProjectedEnergyItem,
  type ProjectedEnergyPoint,
} from '../../domain/timeline';

const props = withDefaults(defineProps<{
  mode: 'energy-h' | 'buffs-h' | 'energy-v' | 'buffs-v';
  element: Element;
  scale: number;
  lengthPx: number;
  leadPx?: number;
  selectedIds?: readonly string[];
  selectedBuffBarId?: string;
  energyCurve: readonly ProjectedEnergyPoint[];
  energyWarnings: readonly { timeMs: number; label: string }[];
  energyItems?: readonly ProjectedEnergyItem[];
  buffs: readonly ProjectedBuffBar[];
  colWidthPx?: number;
}>(), {
  leadPx: 0,
  selectedIds: () => [],
  selectedBuffBarId: '',
  energyItems: () => [],
  colWidthPx: 48,
});

const emit = defineEmits<{
  'select-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
}>();

const selectedSet = computed(() => new Set(props.selectedIds));

function isBuffSelected(bar: ProjectedBuffBar): boolean {
  if (props.selectedBuffBarId) return props.selectedBuffBarId === bar.id;
  return Boolean(bar.isConfirmedRecord && bar.recordId && selectedSet.value.has(bar.recordId));
}

function buffDisplayLabel(bar: ProjectedBuffBar): string {
  if (bar.ownerId !== bar.recipientId && bar.ownerName && !bar.label.includes(bar.ownerName)) {
    return `${bar.ownerName} ${bar.label}`;
  }
  return bar.label;
}

function isBarPending(bar: ProjectedBuffBar): boolean {
  return !bar.disabled && (bar.unconfirmed || (!bar.isConfirmedRecord && bar.requiresApplication));
}

function buffTooltip(bar: ProjectedBuffBar): string {
  const scopeText = bar.scope === 'team' ? '全队' : bar.scope === 'target' ? '目标减益' : '自身';
  const stateText = bar.disabled
    ? '已禁用'
    : isBarPending(bar)
      ? '待确认'
      : '生效中';
  const stackText = bar.stacks !== undefined
    ? ` ${bar.stacks}${bar.maxStacks ? `/${bar.maxStacks}` : ''}层`
    : '';
  const snapText = bar.snapshot ? ' 锁面板' : '';
  const lines = [
    `${buffDisplayLabel(bar)}（${scopeText} ${stateText}${stackText}${snapText}）`,
    `${(bar.startMs / 1000).toFixed(2)}s 至 ${(bar.endMs / 1000).toFixed(2)}s`,
    '点击查看详情与编辑 / 右键快捷操作',
  ];
  return lines.join('\n');
}

function posPx(ms: number): number {
  return timeToPx(ms, props.scale, props.leadPx);
}

function spanPx(ms: number): number {
  return spanToPx(ms, props.scale);
}

const energyPolylineH = computed(() => {
  if (props.energyCurve.length < 2) return '';
  return props.energyCurve
    .map(pt => `${posPx(pt.timeMs)},${Math.round(28 - pt.ratio * 22)}`)
    .join(' ');
});

const energyPolylineV = computed(() => {
  if (props.energyCurve.length < 2) return '';
  const maxX = Math.max(24, props.colWidthPx - 8);
  return props.energyCurve
    .map(pt => `${Math.round(6 + pt.ratio * (maxX - 6))},${posPx(pt.timeMs)}`)
    .join(' ');
});

const energyConnectorsH = computed(() =>
  props.energyItems
    .filter(item => item.sourceTimeMs !== undefined && item.timeMs >= item.sourceTimeMs)
    .map(item => ({
      id: item.id,
      x1: posPx(item.sourceTimeMs!),
      x2: posPx(item.timeMs),
    })),
);

const energyConnectorsV = computed(() =>
  props.energyItems
    .filter(item => item.sourceTimeMs !== undefined && item.timeMs >= item.sourceTimeMs)
    .map(item => ({
      id: item.id,
      y1: posPx(item.sourceTimeMs!),
      y2: posPx(item.timeMs),
    })),
);
</script>

<template>
  <template v-if="mode === 'energy-h'">
    <svg
      v-if="energyPolylineH || energyConnectorsH.length"
      class="energy-svg h-energy-svg"
      :style="{ width: `${lengthPx}px` }"
      :viewBox="`0 0 ${lengthPx} 32`"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        v-for="conn in energyConnectorsH"
        :key="`conn-${conn.id}`"
        :x1="conn.x1"
        y1="16"
        :x2="conn.x2"
        y2="16"
        :stroke="`var(--element-${element}-deep)`"
        stroke-width="1.5"
        stroke-dasharray="4 3"
        opacity="0.7"
      />
      <polyline
        v-if="energyPolylineH"
        fill="none"
        :stroke="`var(--element-${element}-primary)`"
        stroke-width="2"
        :points="energyPolylineH"
      />
    </svg>
    <span
      v-for="(warn, index) in energyWarnings"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line"
      :style="{ left: `${posPx(warn.timeMs)}px` }"
      :title="warn.label"
    ></span>
  </template>

  <template v-else-if="mode === 'buffs-h'">
    <div
      v-for="bar in buffs"
      :key="bar.id"
      class="buff-bar interactive"
      :class="[
        `cat-${bar.category}`,
        `scope-${bar.scope}`,
        {
          disabled: bar.disabled,
          unconfirmed: isBarPending(bar),
          selected: isBuffSelected(bar),
        },
      ]"
      :data-buff-id="bar.id"
      :data-buff-scope="bar.scope"
      :data-record-id="bar.isConfirmedRecord ? bar.recordId : undefined"
      :style="{
        left: `${posPx(bar.startMs)}px`,
        width: `${Math.max(46, spanPx(bar.endMs - bar.startMs))}px`,
        top: `${3 + bar.row * 20}px`,
      }"
      :title="buffTooltip(bar)"
      role="button"
      tabindex="0"
      :aria-label="`选择增益 ${buffDisplayLabel(bar)}`"
      :aria-pressed="isBuffSelected(bar)"
      @click.stop="emit('select-buff', $event, bar)"
      @keydown.enter.stop="emit('select-buff', $event as unknown as MouseEvent, bar)"
      @contextmenu.prevent.stop="emit('context-buff', $event, bar)"
    >
      <span v-if="bar.scope === 'team'" class="buff-badge scope-tag" data-ui-badge="mini">全队</span>
      <span v-else-if="bar.scope === 'target'" class="buff-badge target-tag" data-ui-badge="mini">目标</span>
      <span class="buff-label">{{ buffDisplayLabel(bar) }}</span>
      <span v-if="bar.stacks !== undefined" class="buff-badge" data-ui-badge="mini">×{{ bar.stacks }}</span>
      <span v-if="bar.snapshot" class="buff-badge snap-tag" data-ui-badge="mini">锁</span>
      <span v-if="bar.disabled" class="buff-badge off-tag" data-ui-badge="mini">禁用</span>
      <span v-else-if="isBarPending(bar)" class="buff-badge" data-ui-badge="mini">待确认</span>
    </div>
  </template>

  <template v-else-if="mode === 'energy-v'">
    <svg
      v-if="energyPolylineV || energyConnectorsV.length"
      class="energy-svg v-energy-svg"
      :style="{ height: `${lengthPx}px` }"
      :viewBox="`0 0 ${Math.max(40, colWidthPx)} ${lengthPx}`"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        v-for="conn in energyConnectorsV"
        :key="`vconn-${conn.id}`"
        x1="24"
        :y1="conn.y1"
        x2="24"
        :y2="conn.y2"
        :stroke="`var(--element-${element}-deep)`"
        stroke-width="1.5"
        stroke-dasharray="4 3"
        opacity="0.7"
      />
      <polyline
        v-if="energyPolylineV"
        fill="none"
        :stroke="`var(--element-${element}-primary)`"
        stroke-width="2"
        :points="energyPolylineV"
      />
    </svg>
    <span
      v-for="(warn, index) in energyWarnings"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line-v"
      :style="{ top: `${posPx(warn.timeMs)}px` }"
      :title="warn.label"
    ></span>
  </template>

  <template v-else>
    <div
      v-for="bar in buffs"
      :key="bar.id"
      class="buff-strip-v interactive"
      :class="[
        `cat-${bar.category}`,
        `scope-${bar.scope}`,
        {
          disabled: bar.disabled,
          unconfirmed: isBarPending(bar),
          snapshot: bar.snapshot,
          selected: isBuffSelected(bar),
        },
      ]"
      :data-buff-id="bar.id"
      :data-buff-scope="bar.scope"
      :data-record-id="bar.isConfirmedRecord ? bar.recordId : undefined"
      :style="{
        top: `${posPx(bar.startMs)}px`,
        height: `${Math.max(18, spanPx(bar.endMs - bar.startMs))}px`,
        left: `${5 + bar.row * 12}px`,
      }"
      :title="buffTooltip(bar)"
      role="button"
      tabindex="0"
      :aria-label="`选择增益 ${buffDisplayLabel(bar)}`"
      :aria-pressed="isBuffSelected(bar)"
      @click.stop="emit('select-buff', $event, bar)"
      @keydown.enter.stop="emit('select-buff', $event as unknown as MouseEvent, bar)"
      @contextmenu.prevent.stop="emit('context-buff', $event, bar)"
    ></div>
  </template>
</template>

<style scoped>
.energy-svg {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  z-index: 2;
}

.h-energy-svg {
  height: 100%;
}

.v-energy-svg {
  width: 100%;
}

.energy-warn-line {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 2px;
  background: var(--element-pyro-deep);
  pointer-events: none;
  z-index: 3;
}

.energy-warn-line-v {
  position: absolute;
  left: 2px;
  right: 2px;
  height: 2px;
  background: var(--element-pyro-deep);
  pointer-events: none;
  z-index: 3;
}

.buff-bar {
  position: absolute;
  height: 18px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  overflow: hidden;
  pointer-events: auto;
  z-index: 3;
}

.buff-bar.cat-character {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.buff-bar.cat-weapon {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.buff-bar.cat-artifact {
  background: var(--element-geo-light);
  border-color: var(--element-geo-primary);
  color: var(--element-geo-deep);
}

.buff-bar.cat-scene {
  background: var(--element-electro-light);
  border-color: var(--element-electro-primary);
  color: var(--element-electro-deep);
}

.buff-bar.scope-target {
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
  color: var(--element-pyro-deep);
}

.buff-bar.scope-team {
  border-left-width: 3px;
}

.buff-bar.unconfirmed {
  border-style: dashed;
  background: var(--surface);
}

.buff-bar.disabled {
  border-style: dashed;
  background: var(--surface-subtle);
  border-color: var(--line);
  color: var(--muted);
  opacity: 0.72;
}

.buff-bar.disabled .buff-label {
  text-decoration: line-through;
}

.buff-bar.interactive,
.buff-strip-v.interactive {
  cursor: pointer;
}

.buff-bar.interactive:hover,
.buff-strip-v.interactive:hover {
  filter: brightness(0.95);
}

.buff-bar.selected,
.buff-strip-v.selected {
  box-shadow: 0 0 0 2px var(--element-hydro-deep);
  z-index: 5;
}

.buff-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.buff-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 13px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  flex-shrink: 0;
}

.buff-badge.scope-tag {
  background: var(--element-hydro-deep);
  color: var(--surface-raised);
}

.buff-badge.target-tag {
  background: var(--element-pyro-deep);
  color: var(--surface-raised);
}

.buff-badge.snap-tag {
  background: var(--element-electro-deep);
  color: var(--surface-raised);
}

.buff-badge.off-tag {
  background: var(--line);
  color: var(--muted);
}

.buff-strip-v {
  position: absolute;
  width: 9px;
  border-radius: 3px;
  background: var(--element-geo-primary);
  border: 1px solid color-mix(in srgb, var(--ink) 16%, transparent);
  opacity: 0.92;
  z-index: 3;
}

.buff-strip-v.cat-character { background: var(--element-anemo-primary); }
.buff-strip-v.cat-weapon { background: var(--element-hydro-primary); }
.buff-strip-v.cat-scene { background: var(--element-electro-primary); }
.buff-strip-v.scope-target { background: var(--element-pyro-primary); }
.buff-strip-v.snapshot { border-top: 3px solid var(--element-electro-deep); }
.buff-strip-v.unconfirmed { opacity: 0.45; border-style: dashed; }
.buff-strip-v.disabled { background: var(--line); opacity: 0.5; border-style: dashed; }
</style>
