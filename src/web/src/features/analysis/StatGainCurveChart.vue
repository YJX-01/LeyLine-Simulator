<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import type { ChartTone } from '../../shared/lib/workbench-labels';
import { buildStatGainCurveOption } from './charts/matrix-options';
import {
  collectChartSteps,
  formatSignedPercent,
  preferredTone,
  readoutTooltip,
  statLabel,
} from './charts/stat-gain-chart';

const props = defineProps<{
  entries: readonly SubstatMarginalResult['entries'][number][];
  maxSteps?: number;
  toneMap: ReadonlyMap<MarginalStatKey, ChartTone>;
  title?: string;
}>();

const hiddenStats = ref<Set<MarginalStatKey>>(new Set());
const activeRoll = ref<number>(10);
const chartRef = ref<InstanceType<typeof EChartCanvas> | null>(null);

function statTone(stat: MarginalStatKey): ChartTone {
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
  <div class="an-curve-column">
    <div class="ui-panel-head curve-head">
      <h3 class="subblock-title">{{ title || '1～10 条收益曲线' }}</h3>
      <div class="ui-control-row legend-list" role="group" aria-label="曲线图例">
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

    <div class="ui-control-row step-selector" role="group" aria-label="选择追加词条数">
      <button
        v-for="step in chartSteps"
        :key="step"
        type="button"
        class="step-btn"
        :aria-pressed="activeRoll === step"
        @click="activeRoll = step"
      >{{ step }}</button>
    </div>

    <div class="ui-control-row chart-readout">
      <span class="readout-title">追加 {{ activeRoll }} 条</span>
      <div v-if="activeReadouts.length" class="ui-control-row readout-items">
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
