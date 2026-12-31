<script setup lang="ts">
import type { ProjectedEnergyPoint } from '@leyline/engine';
import { computed } from 'vue';
import type { Element } from '@leyline/schema';
import type { CardTone } from '../../../entities/combat';
import type { UiCategory } from '../../../shared/ui/ui-types';
import {
  buffBarDisplayLabel,
  buffBarScopeBadge,
  formatBuffBarTooltip,
  isBuffBarEditable,
  isBuffBarPending,
  type ProjectedBuffBar,
  type ProjectedEnergyItem,
} from '../domain';
import { resolveClipVisualSpans, timeToPx, type TimeUnit } from '../../../entities/project/timeline';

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
  if (props.selectedBuffBarId && props.selectedBuffBarId === bar.id) return true;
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
const TONE_TO_CATEGORY: Record<Exclude<CardTone, 'neutral'>, UiCategory> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

function toCategory(tone: CardTone): UiCategory | undefined {
  return tone === 'neutral' ? undefined : TONE_TO_CATEGORY[tone];
}

function barCategory(bar: ProjectedBuffBar): UiCategory {
  if (bar.scope === 'target') return 'cat-3';
  if (bar.category === 'character' || bar.category === 'resonance') return 'cat-1';
  if (bar.category === 'weapon' || bar.category === 'gleam') return 'cat-2';
  if (bar.category === 'scene') return 'cat-4';
  return 'cat-5';
}
const buffTooltip = (bar: ProjectedBuffBar) =>
  formatBuffBarTooltip(bar, barRange(bar), props.locked, props.timeUnit, props.fps);

function posPx(ms: number): number {
  return timeToPx(ms, props.scale, props.leadPx);
}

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
      minUnconstrainedPx: 6,
      minCrowdedPx: 2,
      gapPx: 1,
    },
  ),
);

function buffSpanPx(bar: ProjectedBuffBar): number {
  return buffVisualSpans.value.get(bar.id) ?? 6;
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
      :data-element="element"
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
        stroke="var(--el-deep)"
        stroke-width="1.5"
        stroke-dasharray="4 3"
        opacity="0.7"
      />
      <polyline
        v-if="energyPolylineH"
        fill="none"
        stroke="var(--el-primary)"
        stroke-width="2"
        :points="energyPolylineH"
      />
    </svg>
    <span
      v-for="(warn, index) in energyWarnings"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line"
      :style="{ left: `${posPx(warn.timeMs)}px` }"
      :title="`能量预警\n${warn.label}`"
    ></span>
  </template>

  <template v-else-if="mode === 'buffs-h'">
    <div
      v-for="bar in buffs"
      :key="bar.id"
      class="buff-bar interactive"
      :class="{
        disabled: bar.disabled,
        permanent: bar.meta.permanent,
        unconfirmed: isBarPending(bar),
        selected: isBuffSelected(bar),
        editable: canEditBar(bar),
        locked,
        compact: buffSpanPx(bar) < 64,
        micro: buffSpanPx(bar) < 22,
        sliver: buffSpanPx(bar) < 10,
      }"
      :data-category="barCategory(bar)"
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
        v-if="canEditBar(bar) && buffSpanPx(bar) >= 10"
        class="buff-resize-handle left"
        title="调整开始时间&#10;拖动边缘修改起点（按住 Alt 精确到 1ms）"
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
        :data-category="toCategory(scopeBadge(bar)!.tone)"
        :data-tone="scopeBadge(bar)!.tone === 'neutral' ? 'neutral' : undefined"
        data-ui-badge="mini"
      >{{ scopeBadge(bar)!.label }}</span>
      <span class="buff-label">{{ barDisplayLabel(bar) }}</span>
      <span v-if="bar.meta.stacks !== undefined" class="buff-badge" data-ui-badge="mini">×{{ bar.meta.stacks }}</span>
      <span v-if="bar.disabled" class="buff-badge off-tag" data-ui-badge="mini">禁用</span>
      <span v-else-if="isBarPending(bar)" class="buff-badge" data-ui-badge="mini">未启用</span>
      <span
        v-if="canEditBar(bar) && buffSpanPx(bar) >= 10"
        class="buff-resize-handle right"
        title="调整结束时间&#10;拖动边缘修改终点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'end')"
      ></span>
    </div>
  </template>

  <template v-else-if="mode === 'energy-v'">
    <svg
      v-if="energyPolylineV || energyConnectorsV.length"
      class="energy-svg v-energy-svg"
      :data-element="element"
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
        stroke="var(--el-deep)"
        stroke-width="1.5"
        stroke-dasharray="4 3"
        opacity="0.7"
      />
      <polyline
        v-if="energyPolylineV"
        fill="none"
        stroke="var(--el-primary)"
        stroke-width="2"
        :points="energyPolylineV"
      />
    </svg>
    <span
      v-for="(warn, index) in energyWarnings"
      :key="`${warn.timeMs}-${index}`"
      class="energy-warn-line-v"
      :style="{ top: `${posPx(warn.timeMs)}px` }"
      :title="`能量预警\n${warn.label}`"
    ></span>
  </template>

  <template v-else>
    <div
      v-for="bar in buffs"
      :key="bar.id"
      class="buff-strip-v interactive"
      :class="{
        disabled: bar.disabled,
        permanent: bar.meta.permanent,
        unconfirmed: isBarPending(bar),
        selected: isBuffSelected(bar),
        editable: canEditBar(bar),
        locked,
        compact: buffSpanPx(bar) < 64,
        micro: buffSpanPx(bar) < 22,
        sliver: buffSpanPx(bar) < 10,
      }"
      :data-category="barCategory(bar)"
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
        v-if="canEditBar(bar) && buffSpanPx(bar) >= 10"
        class="buff-resize-handle top"
        title="调整开始时间&#10;拖动边缘修改起点（按住 Alt 精确到 1ms）"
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
        :data-category="toCategory(scopeBadge(bar)!.tone)"
        :data-tone="scopeBadge(bar)!.tone === 'neutral' ? 'neutral' : undefined"
        data-ui-badge="mini"
      >{{ scopeBadge(bar)!.label }}</span>
      <span class="v-buff-label">{{ barDisplayLabel(bar) }}</span>
      <span v-if="bar.meta.stacks !== undefined" class="buff-badge v-buff-stacks" data-ui-badge="mini">×{{ bar.meta.stacks }}</span>
      <span v-if="bar.disabled" class="buff-badge off-tag v-buff-scope" data-ui-badge="mini">禁用</span>
      <span v-else-if="isBarPending(bar)" class="buff-badge v-buff-scope" data-ui-badge="mini">未启用</span>
      <span
        v-if="canEditBar(bar) && buffSpanPx(bar) >= 10"
        class="buff-resize-handle bottom"
        title="调整结束时间&#10;拖动边缘修改终点（按住 Alt 精确到 1ms）"
        @pointerdown.stop="emit('buff-resizestart', $event, bar, 'end')"
      ></span>
    </div>
  </template>
</template>
