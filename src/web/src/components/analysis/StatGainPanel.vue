<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MarginalStatKey, RollTierMode, SubstatMarginalResult } from '@leyline/engine';
import { formatExactStatValue } from '../../domain/account/account-presentation';
import { damageNumber } from '../../domain/calculator/factors';
import ChoiceGroup from '../ChoiceGroup.vue';

type CritMode = 'expected' | 'critical';
type ElementTone = 'pyro' | 'geo' | 'anemo' | 'hydro' | 'electro' | 'dendro' | 'cryo';

const props = withDefaults(defineProps<{
  result?: SubstatMarginalResult | null;
  loading?: boolean;
  tier: RollTierMode;
  critMode: CritMode;
}>(), {
  result: null,
  loading: false,
});

const emit = defineEmits<{
  'update:tier': [value: RollTierMode];
  'update:critMode': [value: CritMode];
}>();

const tierOptions = [
  { value: 'average', label: '平均档' },
  { value: 'max', label: '最高档' },
];

const critModeOptions = [
  { value: 'expected', label: '期望' },
  { value: 'critical', label: '暴击' },
];

const shortStatLabels: Record<MarginalStatKey, string> = {
  critRate: '暴击率',
  critDamage: '暴击伤害',
  attackPercent: '大攻击',
  hpPercent: '大生命',
  defensePercent: '大防御',
  elementalMastery: '元素精通',
  energyRecharge: '元素充能',
  attack: '小攻击',
  hp: '小生命',
  defense: '小防御',
};

const paletteOrder: readonly ElementTone[] = ['pyro', 'geo', 'anemo', 'hydro', 'electro', 'dendro', 'cryo'];

const preferredTone: Record<MarginalStatKey, ElementTone> = {
  critRate: 'pyro',
  critDamage: 'geo',
  attackPercent: 'anemo',
  hpPercent: 'hydro',
  defensePercent: 'dendro',
  elementalMastery: 'electro',
  energyRecharge: 'cryo',
  attack: 'dendro',
  hp: 'cryo',
  defense: 'electro',
};

const SVG_WIDTH = 480;
const SVG_HEIGHT = 220;
const PAD_LEFT = 62;
const PAD_RIGHT = 18;
const PAD_TOP = 16;
const PAD_BOTTOM = 30;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
const PLOT_BOTTOM = PAD_TOP + PLOT_HEIGHT;

const hiddenStats = ref<Set<MarginalStatKey>>(new Set());
const hoveredStat = ref<MarginalStatKey | null>(null);
const activeRoll = ref<number>(10);

const sortedEntries = computed(() => {
  const entries = props.result?.entries ?? [];
  return [...entries].sort((a, b) => b.singleRollGain - a.singleRollGain);
});

const topChartEntries = computed(() => sortedEntries.value.slice(0, 6));

const statToneMap = computed(() => {
  const map = new Map<MarginalStatKey, ElementTone>();
  const used = new Set<ElementTone>();
  for (const entry of topChartEntries.value) {
    const preferred = preferredTone[entry.stat];
    const chosen = !used.has(preferred)
      ? preferred
      : (paletteOrder.find(tone => !used.has(tone)) ?? preferred);
    used.add(chosen);
    map.set(entry.stat, chosen);
  }
  for (const entry of sortedEntries.value) {
    if (!map.has(entry.stat)) map.set(entry.stat, preferredTone[entry.stat]);
  }
  return map;
});

function statTone(stat: MarginalStatKey): ElementTone {
  return statToneMap.value.get(stat) ?? preferredTone[stat];
}

function statLabel(stat: MarginalStatKey): string {
  return shortStatLabels[stat] ?? stat;
}

const visibleChartEntries = computed(() =>
  topChartEntries.value.filter(entry => !hiddenStats.value.has(entry.stat)),
);

const chartSteps = computed<number[]>(() => {
  const stepSet = new Set<number>();
  for (const entry of topChartEntries.value) {
    for (const point of entry.curve) {
      if (Number.isFinite(point.rolls)) stepSet.add(point.rolls);
    }
  }
  if (!stepSet.size) {
    const count = Math.max(1, props.result?.maxSteps ?? 10);
    return Array.from({ length: count }, (_, index) => index + 1);
  }
  return [...stepSet].sort((a, b) => a - b);
});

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
  topChartEntries,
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
  const steps = chartSteps.value;
  if (steps.length <= 1) return PAD_LEFT + PLOT_WIDTH / 2;
  const index = steps.indexOf(roll);
  const clampedIndex = index >= 0 ? index : 0;
  return PAD_LEFT + (clampedIndex / (steps.length - 1)) * PLOT_WIDTH;
}

const hitColumns = computed(() => {
  const steps = chartSteps.value;
  return steps.map((step, index) => {
    const cx = stepX(step);
    const start = index === 0 ? PAD_LEFT : (stepX(steps[index - 1]) + cx) / 2;
    const end = index === steps.length - 1 ? SVG_WIDTH - PAD_RIGHT : (cx + stepX(steps[index + 1])) / 2;
    return {
      step,
      x: start,
      width: Math.max(1, end - start),
    };
  });
});

const yAxis = computed(() => {
  const gains: number[] = [0];
  for (const entry of visibleChartEntries.value) {
    for (const point of entry.curve) {
      if (Number.isFinite(point.cumulativeGain)) gains.push(point.cumulativeGain);
    }
  }
  const minPct = Math.min(...gains) * 100;
  const maxPct = Math.max(...gains) * 100;
  const span = Math.max(1, maxPct - minPct);
  const niceSteps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 15, 20, 25, 50, 100];
  const targetStep = span / 4;
  const stepPct = niceSteps.find(step => step >= targetStep) ?? Math.ceil(targetStep / 50) * 50;
  const lowPct = Math.floor(minPct / stepPct) * stepPct;
  const highPct = Math.max(lowPct + stepPct, Math.ceil(maxPct / stepPct) * stepPct);
  const ticks: { value: number; label: string; y: number }[] = [];
  for (let pct = lowPct; pct <= highPct + stepPct * 0.001; pct += stepPct) {
    const cleanPct = Number(pct.toFixed(4));
    const ratio = (cleanPct - lowPct) / (highPct - lowPct);
    const y = PLOT_BOTTOM - ratio * PLOT_HEIGHT;
    const prefix = cleanPct > 0 ? '+' : '';
    ticks.push({
      value: cleanPct / 100,
      label: `${prefix}${cleanPct}%`,
      y,
    });
  }
  return {
    low: lowPct / 100,
    high: highPct / 100,
    ticks,
  };
});

function gainY(gain: number): number {
  const { low, high } = yAxis.value;
  if (!Number.isFinite(gain) || high <= low) return PLOT_BOTTOM;
  const ratio = (gain - low) / (high - low);
  return PLOT_BOTTOM - ratio * PLOT_HEIGHT;
}

interface ChartPoint {
  rolls: number;
  x: number;
  y: number;
  addedValue: number;
  damage: number;
  cumulativeGain: number;
  marginalGain: number;
}

function buildSmoothPath(points: readonly ChartPoint[]): string {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }
  const n = points.length;
  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const deltaX = points[i + 1].x - points[i].x;
    const deltaY = points[i + 1].y - points[i].y;
    dx.push(deltaX);
    slopes.push(deltaX !== 0 ? deltaY / deltaX : 0);
  }
  const tangents: number[] = [slopes[0]];
  for (let i = 1; i < n - 1; i++) {
    const s0 = slopes[i - 1];
    const s1 = slopes[i];
    if (s0 * s1 <= 0) {
      tangents.push(0);
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents.push((w1 + w2) / (w1 / s0 + w2 / s1));
    }
  }
  tangents.push(slopes[n - 2]);

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = points[i].x + seg;
    const cp1y = points[i].y + tangents[i] * seg;
    const cp2x = points[i + 1].x - seg;
    const cp2y = points[i + 1].y - tangents[i + 1] * seg;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }
  return d;
}

const seriesList = computed(() =>
  visibleChartEntries.value.map(entry => {
    const orderedPoints = [...entry.curve]
      .sort((a, b) => a.rolls - b.rolls)
      .map<ChartPoint>(point => ({
        rolls: point.rolls,
        x: stepX(point.rolls),
        y: gainY(point.cumulativeGain),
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

function formatSignedPercent(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  const pct = value * 100;
  const threshold = 0.5 * 10 ** -decimals;
  const normalized = Math.abs(pct) < threshold ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(decimals)}%`;
}

function formatWeight(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const clamped = Math.max(0, value);
  return clamped.toFixed(2);
}

function barWidth(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  return `${Math.min(100, ratio * 100)}%`;
}

function rankRowTooltip(entry: SubstatMarginalResult['entries'][number]): string {
  const stepText = formatExactStatValue(entry.stat, entry.stepValue);
  const deltaSign = entry.singleRollDelta >= 0 ? '+' : '';
  return `${statLabel(entry.stat)} +${stepText}，伤害变化 ${deltaSign}${damageNumber(entry.singleRollDelta)}（收益 ${formatSignedPercent(entry.singleRollGain, 4)}）`;
}

function readoutTooltip(stat: MarginalStatKey, point: ChartPoint): string {
  const addedText = formatExactStatValue(stat, point.addedValue);
  return `${statLabel(stat)} +${addedText}，伤害 ${damageNumber(point.damage)}（累计 ${formatSignedPercent(point.cumulativeGain, 4)}，单条 ${formatSignedPercent(point.marginalGain, 4)}）`;
}
</script>

<template>
  <section class="library-section analysis-panel" aria-label="词条边际收益">
    <header class="analysis-panel-head">
      <div class="head-title-group">
        <h2>词条边际收益</h2>
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
      </div>
      <div class="head-controls">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="词条档位"
          :model-value="tier"
          :options="tierOptions"
          @update:model-value="emit('update:tier', $event as RollTierMode)"
        />
        <ChoiceGroup
          joined
          small
          tone="hydro"
          label="伤害口径"
          :model-value="critMode"
          :options="critModeOptions"
          @update:model-value="emit('update:critMode', $event as CritMode)"
        />
      </div>
    </header>

    <p v-if="!sortedEntries.length" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无有效词条收益' }}
    </p>

    <div v-else class="stat-gain-grid">
      <div class="rank-column">
        <h3 class="subblock-title">+1 词条排行</h3>
        <ul class="rank-list">
          <li
            v-for="entry in sortedEntries"
            :key="entry.stat"
            class="rank-row"
            :class="`tone-${statTone(entry.stat)}`"
            :title="rankRowTooltip(entry)"
          >
            <span class="rank-stat">{{ statLabel(entry.stat) }}</span>
            <span class="rank-track" aria-hidden="true">
              <i :style="{ width: barWidth(entry.equivalentRatio) }" />
            </span>
            <strong
              class="rank-gain"
              :class="{ 'is-negative': entry.singleRollGain < 0 }"
            >{{ formatSignedPercent(entry.singleRollGain) }}</strong>
            <span class="weight-pill">{{ formatWeight(entry.equivalentRatio) }}</span>
          </li>
        </ul>
      </div>

      <div class="curve-column">
        <div class="curve-head">
          <h3 class="subblock-title">1～10 条收益曲线</h3>
          <div class="legend-list" role="group" aria-label="曲线图例">
            <button
              v-for="entry in topChartEntries"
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
    </div>
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 14px;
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

.analysis-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.head-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.head-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.analysis-empty {
  margin: 0;
  padding: 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  text-align: center;
}

.stat-gain-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 16px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.rank-column,
.curve-column {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
}

.subblock-title {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
}

.rank-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.rank-row {
  display: grid;
  grid-template-columns: 64px minmax(52px, 1fr) 72px 52px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.rank-stat {
  font-size: var(--font-body);
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}

.rank-track {
  height: 10px;
  min-width: 0;
  border-radius: 5px;
  background: var(--tone-light);
  overflow: hidden;
}

.rank-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--tone-primary);
  transition: width 160ms ease;
}

.rank-gain {
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.rank-gain.is-negative {
  color: var(--element-pyro-deep);
}

.weight-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 6px;
  border-radius: var(--control-radius);
  background: var(--tone-light);
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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

@media (max-width: 820px) {
  .stat-gain-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 420px) {
  .rank-row {
    grid-template-columns: 60px minmax(40px, 1fr) 68px 48px;
    gap: 6px;
    padding: 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rank-track > i,
  .chart-series {
    transition: none;
  }
}
</style>
