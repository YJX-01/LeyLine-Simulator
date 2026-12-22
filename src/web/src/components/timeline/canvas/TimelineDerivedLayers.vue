<script setup lang="ts">
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import {
  buffBarDisplayLabel,
  buffBarScopeBadge,
  formatBuffBarTooltip,
  isBuffBarEditable,
  isBuffBarPending,
  resolveClipVisualSpans,
  timeToPx,
  type ProjectedBuffBar,
  type ProjectedEnergyItem,
  type ProjectedEnergyPoint,
  type TimeUnit,
} from '../../../domain/timeline';

const props = withDefaults(defineProps<{
  mode: 'energy-h' | 'buffs-h' | 'energy-v' | 'buffs-v';
  element: Element;
  scale: number;
  lengthPx: number;
  leadPx?: number;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
  selectedIds?: readonly string[];
  selectedBuffBarId?: string;
  energyCurve: readonly ProjectedEnergyPoint[];
  energyWarnings: readonly { timeMs: number; label: string }[];
  energyItems?: readonly ProjectedEnergyItem[];
  buffs: readonly ProjectedBuffBar[];
  colWidthPx?: number;
  previewBuffRange?: (recordId: string | undefined, startMs: number, endMs: number) => { startMs: number; endMs: number };
}>(), {
  leadPx: 0,
  timeUnit: 's',
  fps: 60,
  locked: false,
  selectedIds: () => [],
  selectedBuffBarId: '',
  energyItems: () => [],
  colWidthPx: 72,
});

const emit = defineEmits<{
  'select-buff': [event: MouseEvent, bar: ProjectedBuffBar];
  'buff-dragstart': [event: PointerEvent, bar: ProjectedBuffBar];
  'buff-resizestart': [event: PointerEvent, bar: ProjectedBuffBar, edge: 'start' | 'end'];
  'context-buff': [event: MouseEvent, bar: ProjectedBuffBar];
}>();

const selectedSet = computed(() => new Set(props.selectedIds));

function isBuffSelected(bar: ProjectedBuffBar): boolean {
  if (props.selectedBuffBarId) return props.selectedBuffBarId === bar.id;
  return Boolean(bar.meta.isConfirmedRecord && bar.recordId && selectedSet.value.has(bar.recordId));
}

function barRange(bar: ProjectedBuffBar): { startMs: number; endMs: number } {
  return props.previewBuffRange
    ? props.previewBuffRange(bar.recordId, bar.startMs, bar.endMs)
    : { startMs: bar.startMs, endMs: bar.endMs };
}

const canEditBar = (bar: ProjectedBuffBar) => isBuffBarEditable(bar, props.locked);
const isBarPending = (bar: ProjectedBuffBar) => isBuffBarPending(bar);
const scopeBadge = (bar: ProjectedBuffBar) => buffBarScopeBadge(bar);
const barDisplayLabel = (bar: ProjectedBuffBar) => buffBarDisplayLabel(bar);
const buffTooltip = (bar: ProjectedBuffBar) =>
  formatBuffBarTooltip(bar, barRange(bar), props.locked, props.timeUnit, props.fps);

function posPx(ms: number): number { return timeToPx(ms, props.scale, props.leadPx); }

const buffVisualSpans = computed(() =>
  resolveClipVisualSpans(
    props.buffs.map(bar => {
      const range = barRange(bar);
      return {
        id: bar.id,
        row: bar.row,
        startPx: posPx(range.startMs),
        endPx: posPx(range.endMs),
      };
    }),
    {
      minUnconstrainedPx: props.mode === 'buffs-h' ? 28 : 24,
      minCrowdedPx: 1,
    },
  ),
);

function buffSpanPx(bar: ProjectedBuffBar): number {
  return buffVisualSpans.value.get(bar.id) ?? (props.mode === 'buffs-h' ? 28 : 24);
}

const energyPolylineH = computed(() => {
  if (props.energyCurve.length < 2) return '';
  return props.energyCurve
    .map(pt => `${posPx(pt.timeMs)},${Math.round(40 - pt.ratio * 32)}`)
    .join(' ');
});

const energyPolylineV = computed(() => {
  if (props.energyCurve.length < 2) return '';
  const maxX = Math.max(28, props.colWidthPx - 8);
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
      :viewBox="`0 0 ${lengthPx} 46`"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        v-for="conn in energyConnectorsH"
        :key="`conn-${conn.id}`"
        :x1="conn.x1"
        y1="23"
        :x2="conn.x2"
        y2="23"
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
          permanent: bar.meta.permanent,
          unconfirmed: isBarPending(bar),
          selected: isBuffSelected(bar),
          editable: canEditBar(bar),
          locked,
          compact: buffSpanPx(bar) < 64,
          micro: buffSpanPx(bar) < 22,
        },
      ]"
      :data-buff-id="bar.id"
      :data-buff-scope="bar.scope"
      :data-buff-permanent="bar.meta.permanent ? 'true' : undefined"
      :data-record-id="bar.meta.isConfirmedRecord ? bar.recordId : undefined"
      :style="{
        left: `${posPx(barRange(bar).startMs)}px`,
        width: `${buffSpanPx(bar)}px`,
        top: `${8 + bar.row * 34}px`,
      }"
      :title="buffTooltip(bar)"
      role="button"
      tabindex="0"
      :aria-label="`选择增益 ${bar.label}`"
      :aria-pressed="isBuffSelected(bar)"
      @click.stop="emit('select-buff', $event, bar)"
      @pointerdown="emit('buff-dragstart', $event, bar)"
      @keydown.enter.stop="emit('select-buff', $event as unknown as MouseEvent, bar)"
      @contextmenu.prevent.stop="emit('context-buff', $event, bar)"
      @dragstart.prevent
    >
      <span
        v-if="canEditBar(bar)"
        class="buff-resize-handle left"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'start')"
      ></span>
      <span
        v-if="bar.meta.permanent"
        class="buff-badge perm-tag"
        data-ui-badge="mini"
      >常驻</span>
      <span
        v-if="scopeBadge(bar)"
        class="buff-badge scope-tag"
        :class="`scope-tone-${scopeBadge(bar)!.tone}`"
        data-ui-badge="mini"
      >{{ scopeBadge(bar)!.label }}</span>
      <span class="buff-label">{{ barDisplayLabel(bar) }}</span>
      <span v-if="bar.meta.stacks !== undefined" class="buff-badge" data-ui-badge="mini">×{{ bar.meta.stacks }}</span>
      <span v-if="bar.disabled" class="buff-badge off-tag" data-ui-badge="mini">禁用</span>
      <span v-else-if="isBarPending(bar)" class="buff-badge" data-ui-badge="mini">未启用</span>
      <span
        v-if="canEditBar(bar)"
        class="buff-resize-handle right"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'end')"
      ></span>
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
        x1="28"
        :y1="conn.y1"
        x2="28"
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
          permanent: bar.meta.permanent,
          unconfirmed: isBarPending(bar),
          selected: isBuffSelected(bar),
          editable: canEditBar(bar),
          locked,
          compact: buffSpanPx(bar) < 44,
          micro: buffSpanPx(bar) < 22,
        },
      ]"
      :data-buff-id="bar.id"
      :data-buff-scope="bar.scope"
      :data-buff-permanent="bar.meta.permanent ? 'true' : undefined"
      :data-record-id="bar.meta.isConfirmedRecord ? bar.recordId : undefined"
      :style="{
        top: `${posPx(barRange(bar).startMs)}px`,
        height: `${buffSpanPx(bar)}px`,
        left: `${6 + bar.row * 30}px`,
      }"
      :title="buffTooltip(bar)"
      role="button"
      tabindex="0"
      :aria-label="`选择增益 ${bar.label}`"
      :aria-pressed="isBuffSelected(bar)"
      @click.stop="emit('select-buff', $event, bar)"
      @pointerdown="emit('buff-dragstart', $event, bar)"
      @keydown.enter.stop="emit('select-buff', $event as unknown as MouseEvent, bar)"
      @contextmenu.prevent.stop="emit('context-buff', $event, bar)"
      @dragstart.prevent
    >
      <span
        v-if="canEditBar(bar)"
        class="buff-resize-handle top"
        title="拖动调整开始时间"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'start')"
      ></span>
      <span
        v-if="bar.meta.permanent"
        class="buff-badge perm-tag v-buff-scope"
        data-ui-badge="mini"
      >常驻</span>
      <span
        v-if="scopeBadge(bar)"
        class="buff-badge scope-tag v-buff-scope"
        :class="`scope-tone-${scopeBadge(bar)!.tone}`"
        data-ui-badge="mini"
      >{{ scopeBadge(bar)!.label }}</span>
      <span class="v-buff-label">{{ barDisplayLabel(bar) }}</span>
      <span
        v-if="canEditBar(bar)"
        class="buff-resize-handle bottom"
        title="拖动调整结束时间"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'end')"
      ></span>
    </div>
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
  height: 30px;
  padding: 0 8px;
  border-radius: 4px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  pointer-events: auto;
  touch-action: none;
  z-index: 3;
}

.buff-bar.cat-character,
.buff-strip-v.cat-character {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.buff-bar.cat-weapon,
.buff-strip-v.cat-weapon {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.buff-bar.cat-artifact,
.buff-strip-v.cat-artifact {
  background: var(--element-geo-light);
  border-color: var(--element-geo-primary);
  color: var(--element-geo-deep);
}

.buff-bar.cat-scene,
.buff-strip-v.cat-scene {
  background: var(--element-electro-light);
  border-color: var(--element-electro-primary);
  color: var(--element-electro-deep);
}

.buff-bar.cat-resonance,
.buff-strip-v.cat-resonance {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

.buff-bar.cat-gleam,
.buff-strip-v.cat-gleam {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.buff-bar.permanent,
.buff-strip-v.permanent {
  border-style: dashed;
  background: color-mix(in srgb, var(--surface-raised) 36%, transparent);
}

.buff-bar.scope-target,
.buff-strip-v.scope-target {
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
  color: var(--element-pyro-deep);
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

.buff-bar.editable,
.buff-strip-v.editable {
  cursor: grab;
}

.buff-bar.editable:active,
.buff-strip-v.editable:active {
  cursor: grabbing;
}

.buff-bar.locked,
.buff-strip-v.locked {
  cursor: default;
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
  height: 15px;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-badge-mini);
  font-weight: 700;
  flex-shrink: 0;
}

.buff-badge.scope-tag, .buff-badge.scope-tone-anemo { background: var(--element-anemo-deep); color: var(--surface-raised); }
.buff-badge.scope-tone-geo { background: var(--element-geo-deep); color: var(--surface-raised); }
.buff-badge.scope-tone-hydro { background: var(--element-hydro-deep); color: var(--surface-raised); }
.buff-badge.scope-tone-pyro { background: var(--element-pyro-deep); color: var(--surface-raised); }
.buff-badge.scope-tone-electro { background: var(--element-electro-deep); color: var(--surface-raised); }
.buff-badge.perm-tag { background: color-mix(in srgb, var(--ink) 14%, var(--surface-raised)); color: var(--ink); }

.buff-badge.off-tag {
  background: var(--line);
  color: var(--muted);
}

.buff-strip-v {
  position: absolute;
  width: 26px;
  padding: 6px 2px;
  border-radius: 4px;
  background: var(--element-geo-light);
  border: 1px solid var(--element-geo-primary);
  color: var(--element-geo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  overflow: hidden;
  touch-action: none;
  z-index: 3;
}

.buff-strip-v.unconfirmed {
  opacity: 0.65;
  border-style: dashed;
  background: var(--surface);
}
.buff-strip-v.disabled {
  background: var(--surface-subtle);
  border-color: var(--line);
  color: var(--muted);
  opacity: 0.72;
  border-style: dashed;
}

.v-buff-scope {
  writing-mode: vertical-rl;
  text-orientation: upright;
  height: auto;
  width: 17px;
  padding: 3px 0;
  line-height: 1.05;
}

.v-buff-label {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-height: 100%;
}

.buff-resize-handle {
  position: absolute;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
}

.buff-resize-handle.left,
.buff-resize-handle.right {
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
}

.buff-resize-handle.left { left: 0; }
.buff-resize-handle.right { right: 0; }

.buff-resize-handle.top,
.buff-resize-handle.bottom {
  left: 0;
  right: 0;
  height: 8px;
  cursor: ns-resize;
}

.buff-resize-handle.top { top: 0; border-radius: 3px 3px 0 0; }
.buff-resize-handle.bottom { bottom: 0; border-radius: 0 0 3px 3px; }

.buff-resize-handle.top::after,
.buff-resize-handle.bottom::after {
  content: '';
  width: 14px;
  height: 2px;
  border-radius: 1px;
  background: currentColor;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.buff-bar:hover .buff-resize-handle.left,
.buff-bar:hover .buff-resize-handle.right,
.buff-bar.selected .buff-resize-handle.left,
.buff-bar.selected .buff-resize-handle.right {
  background: color-mix(in srgb, currentColor 20%, transparent);
}

.buff-strip-v:hover .buff-resize-handle.top,
.buff-strip-v:hover .buff-resize-handle.bottom,
.buff-strip-v.selected .buff-resize-handle.top,
.buff-strip-v.selected .buff-resize-handle.bottom {
  background: color-mix(in srgb, currentColor 26%, transparent);
}

.buff-strip-v:hover .buff-resize-handle.top::after,
.buff-strip-v:hover .buff-resize-handle.bottom::after,
.buff-strip-v.selected .buff-resize-handle.top::after,
.buff-strip-v.selected .buff-resize-handle.bottom::after {
  opacity: 0.92;
}

.buff-strip-v .buff-resize-handle:hover {
  background: color-mix(in srgb, var(--element-hydro-deep) 36%, transparent);
}

.buff-bar.compact {
  padding: 0 4px;
}

.buff-bar.compact .perm-tag,
.buff-bar.compact .scope-tag {
  display: none;
}

.buff-bar.micro {
  padding: 0;
  justify-content: center;
}

.buff-bar.micro .buff-label,
.buff-bar.micro .buff-badge {
  display: none;
}

.buff-bar.micro .buff-resize-handle.left,
.buff-bar.micro .buff-resize-handle.right {
  width: 3px;
}

.buff-strip-v.compact {
  padding: 3px 1px;
}

.buff-strip-v.compact .v-buff-scope {
  display: none;
}

.buff-strip-v.micro {
  padding: 0;
  justify-content: center;
}

.buff-strip-v.micro .v-buff-label,
.buff-strip-v.micro .buff-badge {
  display: none;
}

.buff-strip-v.micro .buff-resize-handle.top,
.buff-strip-v.micro .buff-resize-handle.bottom {
  height: 3px;
}

.buff-bar.interactive:hover,
.buff-strip-v.interactive:hover {
  z-index: 4;
}
</style>
