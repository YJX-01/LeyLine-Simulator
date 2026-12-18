<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import {
  buildSmoothPath,
  collectChartSteps,
  computeGainY,
  computeHitColumns,
  computeStepX,
  computeYAxis,
  formatSignedPercent,
  PAD_LEFT,
  PAD_RIGHT,
  PAD_TOP,
  PLOT_BOTTOM,
  PLOT_HEIGHT,
  preferredTone,
  readoutTooltip,
  statLabel,
  SVG_HEIGHT,
  SVG_WIDTH,
  type ChartPoint,
  type ElementTone,
} from './stat-gain-chart';

const props = defineProps<{
  entries: readonly SubstatMarginalResult['entries'][number][];
  maxSteps?: number;
  toneMap: ReadonlyMap<MarginalStatKey, ElementTone>;
  title?: string;
}>();

const hiddenStats = ref<Set<MarginalStatKey>>(new Set());
const hoveredStat = ref<MarginalStatKey | null>(null);
const activeRoll = ref<number>(10);

function statTone(stat: MarginalStatKey): ElementTone {
  return props.toneMap.get(stat) ?? preferredTone[stat];
}

const visibleChartEntries = computed(() =>
  props.entries.filter(entry => !hiddenStats.value.has(entry.stat)),
);

const chartSteps = computed(() => collectChartSteps(props.entries, props.maxSteps));

watch(
  chartSteps,
  steps => {
    if (!steps.length) return;
    if (!steps.includes(activeRoll.value)) {
      activeRoll.value = steps[steps.length - 1];
    }
  },
  { immediate: true },
);

watch(
  () => props.entries,
  entries => {
    const valid = new Set(entries.map(entry => entry.stat));
    if (hoveredStat.value && !valid.has(hoveredStat.value)) {
      hoveredStat.value = null;
    }
  },
);

function toggleLegend(stat: MarginalStatKey) {
  const next = new Set(hiddenStats.value);
  if (next.has(stat)) {
    next.delete(stat);
  } else {
    next.add(stat);
  }
  hiddenStats.value = next;
}

function stepX(roll: number): number {
  return computeStepX(chartSteps.value, roll);
}

const hitColumns = computed(() => computeHitColumns(chartSteps.value));
const yAxis = computed(() => computeYAxis(visibleChartEntries.value));

const seriesList = computed(() =>
  visibleChartEntries.value.map(entry => {
    const orderedPoints = [...entry.curve]
      .sort((a, b) => a.rolls - b.rolls)
      .map<ChartPoint>(point => ({
        rolls: point.rolls,
        x: stepX(point.rolls),
        y: computeGainY(yAxis.value, point.cumulativeGain),
        addedValue: point.addedValue,
        damage: point.damage,
        cumulativeGain: point.cumulativeGain,
        marginalGain: point.marginalGain,
      }));
    return {
      stat: entry.stat,
      label: statLabel(entry.stat),
      tone: statTone(entry.stat),
      points: orderedPoints,
      path: buildSmoothPath(orderedPoints),
    };
  }),
);

const activeReadouts = computed(() =>
  seriesList.value.flatMap(series => {
    const point = series.points.find(item => item.rolls === activeRoll.value) ?? series.points[series.points.length - 1];
    if (!point) return [];
    return [{
      stat: series.stat,
      label: series.label,
      tone: series.tone,
      point,
    }];
  }),
);
</script>

<template>
  <div class="curve-column">
    <div class="curve-head">
      <h3 class="subblock-title">{{ title || '1～10 条收益曲线' }}</h3>
      <div class="legend-list" role="group" aria-label="曲线图例">
        <button
          v-for="entry in entries"
          :key="entry.stat"
          type="button"
          class="legend-chip"
          :class="[`tone-${statTone(entry.stat)}`, { 'is-hidden': hiddenStats.has(entry.stat) }]"
          :aria-pressed="!hiddenStats.has(entry.stat)"
          @click="toggleLegend(entry.stat)"
          @mouseenter="hoveredStat = entry.stat"
          @mouseleave="hoveredStat = null"
        >
          <span class="legend-swatch" aria-hidden="true" />
          <span>{{ statLabel(entry.stat) }}</span>
        </button>
      </div>
    </div>

    <div class="chart-frame">
      <svg
        class="analysis-chart-svg"
        :viewBox="`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`"
        role="img"
        aria-label="1至10条词条收益折线图"
      >
        <g class="chart-grid">
          <template v-for="tick in yAxis.ticks" :key="tick.label">
            <line
              class="chart-grid-line"
              :class="{ 'is-zero': tick.value === 0 }"
              :x1="PAD_LEFT"
              :x2="SVG_WIDTH - PAD_RIGHT"
              :y1="tick.y"
              :y2="tick.y"
            />
            <text
              class="chart-axis-text"
              :x="PAD_LEFT - 8"
              :y="tick.y"
              text-anchor="end"
              dominant-baseline="middle"
              font-size="14"
            >{{ tick.label }}</text>
          </template>
        </g>

        <g class="chart-x-axis">
          <text
            v-for="step in chartSteps"
            :key="step"
            class="chart-axis-text"
            :class="{ 'is-active': step === activeRoll }"
            :x="stepX(step)"
            :y="SVG_HEIGHT - 8"
            text-anchor="middle"
            font-size="14"
          >{{ step }}</text>
        </g>

        <line
          class="chart-focus-line"
          :x1="stepX(activeRoll)"
          :x2="stepX(activeRoll)"
          :y1="PAD_TOP"
          :y2="PLOT_BOTTOM"
        />

        <g
          v-for="series in seriesList"
          :key="series.stat"
          class="chart-series"
          :class="[
            `tone-${series.tone}`,
            {
              'is-dimmed': hoveredStat != null && hoveredStat !== series.stat,
              'is-highlighted': hoveredStat === series.stat,
            },
          ]"
        >
          <path class="chart-series-line" :d="series.path" />
          <circle
            v-for="point in series.points"
            :key="point.rolls"
            class="chart-series-dot"
            :class="{ 'is-active': point.rolls === activeRoll }"
            :cx="point.x"
            :cy="point.y"
            :r="point.rolls === activeRoll ? 4.5 : 2.6"
          />
        </g>

        <g class="chart-hit-layer">
          <rect
            v-for="col in hitColumns"
            :key="col.step"
            class="chart-hit-col"
            :x="col.x"
            :y="PAD_TOP"
            :width="col.width"
            :height="PLOT_HEIGHT"
            @mouseenter="activeRoll = col.step"
            @click="activeRoll = col.step"
          />
        </g>
      </svg>
    </div>

    <div class="step-selector" role="group" aria-label="选择追加词条数">
      <button
        v-for="step in chartSteps"
        :key="step"
        type="button"
        class="step-btn"
        :aria-pressed="activeRoll === step"
        @click="activeRoll = step"
      >{{ step }}</button>
    </div>

    <div class="chart-readout">
      <span class="readout-title">追加 {{ activeRoll }} 条</span>
      <div v-if="activeReadouts.length" class="readout-items">
        <span
          v-for="item in activeReadouts"
          :key="item.stat"
          class="readout-chip"
          :class="`tone-${item.tone}`"
          :title="readoutTooltip(item.stat, item.point)"
        >
          <span class="legend-swatch" aria-hidden="true" />
          <span class="readout-stat">{{ item.label }}</span>
          <strong class="readout-value">{{ formatSignedPercent(item.point.cumulativeGain) }}</strong>
        </span>
      </div>
      <span v-else class="library-page-status">请至少开启一项词条曲线</span>
    </div>
  </div>
</template>

<style scoped>
.curve-column {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
  --tone-primary: var(--element-anemo-primary);
  --tone-light: var(--element-anemo-light);
  --tone-deep: var(--element-anemo-deep);
}

.tone-pyro { --tone-primary: var(--element-pyro-primary); --tone-light: var(--element-pyro-light); --tone-deep: var(--element-pyro-deep); }
.tone-geo { --tone-primary: var(--element-geo-primary); --tone-light: var(--element-geo-light); --tone-deep: var(--element-geo-deep); }
.tone-anemo { --tone-primary: var(--element-anemo-primary); --tone-light: var(--element-anemo-light); --tone-deep: var(--element-anemo-deep); }
.tone-hydro { --tone-primary: var(--element-hydro-primary); --tone-light: var(--element-hydro-light); --tone-deep: var(--element-hydro-deep); }
.tone-electro { --tone-primary: var(--element-electro-primary); --tone-light: var(--element-electro-light); --tone-deep: var(--element-electro-deep); }
.tone-dendro { --tone-primary: var(--element-dendro-primary); --tone-light: var(--element-dendro-light); --tone-deep: var(--element-dendro-deep); }
.tone-cryo { --tone-primary: var(--element-cryo-primary); --tone-light: var(--element-cryo-light); --tone-deep: var(--element-cryo-deep); }

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.curve-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.legend-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.legend-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--tone-primary);
  border-radius: var(--control-radius);
  background: var(--tone-light);
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  white-space: nowrap;
}

.legend-chip.is-hidden {
  border-color: var(--line);
  background: var(--surface);
  color: var(--muted);
  font-weight: 500;
}

.legend-swatch {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--tone-primary);
  flex: none;
}

.legend-chip.is-hidden .legend-swatch {
  background: var(--line);
}

.chart-frame {
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.analysis-chart-svg {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
  fill: none;
  stroke: none;
}

.chart-grid-line {
  stroke: var(--line);
  stroke-width: 1;
  stroke-dasharray: 3 3;
}

.chart-grid-line.is-zero {
  stroke: color-mix(in srgb, var(--muted) 55%, var(--line));
  stroke-dasharray: none;
}

.chart-focus-line {
  stroke: color-mix(in srgb, var(--element-hydro-primary) 65%, var(--line));
  stroke-width: 1.5;
  stroke-dasharray: 4 3;
}

.analysis-chart-svg .chart-axis-text {
  fill: var(--muted);
  stroke: none;
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.analysis-chart-svg .chart-axis-text.is-active {
  fill: var(--ink);
  font-weight: 700;
}

.chart-series {
  transition: opacity 140ms ease;
}

.chart-series.is-dimmed {
  opacity: 0.25;
}

.chart-series-line {
  fill: none;
  stroke: var(--tone-primary);
  stroke-width: 2.25;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.chart-series.is-highlighted .chart-series-line {
  stroke-width: 3.25;
}

.chart-series-dot {
  fill: var(--surface-raised);
  stroke: var(--tone-primary);
  stroke-width: 1.8;
}

.chart-series-dot.is-active {
  fill: var(--tone-primary);
  stroke: var(--surface-raised);
  stroke-width: 2;
}

.chart-hit-col {
  fill: transparent;
  stroke: none;
  cursor: pointer;
}

.step-selector {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.step-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.step-btn[aria-pressed='true'] {
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.chart-readout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.readout-title {
  font-size: var(--font-body);
  font-weight: 700;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.readout-items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
}

.readout-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--font-body);
  color: var(--ink);
  white-space: nowrap;
}

.readout-stat {
  color: var(--muted);
}

.readout-value {
  color: var(--tone-deep);
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .chart-series {
    transition: none;
  }
}
</style>
