<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { buildStatGainCurveOption } from '../charts/matrix-options';
import {
  collectChartSteps,
  formatSignedPercent,
  preferredTone,
  readoutTooltip,
  statLabel,
  type ElementTone,
} from './stat-gain-chart';

const props = defineProps<{
  entries: readonly SubstatMarginalResult['entries'][number][];
  maxSteps?: number;
  toneMap: ReadonlyMap<MarginalStatKey, ElementTone>;
  title?: string;
}>();

const hiddenStats = ref<Set<MarginalStatKey>>(new Set());
const activeRoll = ref<number>(10);
const chartRef = ref<InstanceType<typeof EChartCanvas> | null>(null);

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

function highlightStat(stat: MarginalStatKey) {
  if (hiddenStats.value.has(stat)) return;
  chartRef.value?.dispatchAction({ type: 'highlight', seriesName: statLabel(stat) });
}

function downplayStat(stat: MarginalStatKey) {
  if (hiddenStats.value.has(stat)) return;
  chartRef.value?.dispatchAction({ type: 'downplay', seriesName: statLabel(stat) });
}

function toggleLegend(stat: MarginalStatKey) {
  const next = new Set(hiddenStats.value);
  if (next.has(stat)) {
    next.delete(stat);
  } else {
    next.add(stat);
  }
  hiddenStats.value = next;
}

const chartOption = computed(() =>
  buildStatGainCurveOption(
    visibleChartEntries.value,
    chartSteps.value,
    activeRoll.value,
    props.toneMap,
  ),
);

function onChartClick(params: Record<string, unknown>) {
  const idx = params.dataIndex;
  if (typeof idx === 'number' && chartSteps.value[idx] != null) {
    activeRoll.value = chartSteps.value[idx];
  }
}

const activeReadouts = computed(() =>
  visibleChartEntries.value.flatMap(entry => {
    const ordered = [...entry.curve].sort((a, b) => a.rolls - b.rolls);
    const point = ordered.find(item => item.rolls === activeRoll.value) ?? ordered[ordered.length - 1];
    if (!point) return [];
    return [{
      stat: entry.stat,
      label: statLabel(entry.stat),
      tone: statTone(entry.stat),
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
          @mouseenter="highlightStat(entry.stat)"
          @mouseleave="downplayStat(entry.stat)"
        >
          <span class="legend-swatch" aria-hidden="true" />
          <span>{{ statLabel(entry.stat) }}</span>
        </button>
      </div>
    </div>

    <EChartCanvas
      ref="chartRef"
      :option="chartOption"
      :height="256"
      label="1至10条词条收益折线图"
      @chart-click="onChartClick"
    />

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

.tone-pyro {
  --tone-primary: var(--element-pyro-primary);
  --tone-light: var(--element-pyro-light);
  --tone-deep: var(--element-pyro-deep);
}
.tone-geo {
  --tone-primary: var(--element-geo-primary);
  --tone-light: var(--element-geo-light);
  --tone-deep: var(--element-geo-deep);
}
.tone-anemo {
  --tone-primary: var(--element-anemo-primary);
  --tone-light: var(--element-anemo-light);
  --tone-deep: var(--element-anemo-deep);
}
.tone-hydro {
  --tone-primary: var(--element-hydro-primary);
  --tone-light: var(--element-hydro-light);
  --tone-deep: var(--element-hydro-deep);
}
.tone-electro {
  --tone-primary: var(--element-electro-primary);
  --tone-light: var(--element-electro-light);
  --tone-deep: var(--element-electro-deep);
}
.tone-dendro {
  --tone-primary: var(--element-dendro-primary);
  --tone-light: var(--element-dendro-light);
  --tone-deep: var(--element-dendro-deep);
}
.tone-cryo {
  --tone-primary: var(--element-cryo-primary);
  --tone-light: var(--element-cryo-light);
  --tone-deep: var(--element-cryo-deep);
}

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
</style>
