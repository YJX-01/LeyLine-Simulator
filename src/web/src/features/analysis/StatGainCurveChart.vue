<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MarginalStatKey, SubstatMarginalResult } from '@leyline/engine';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import type { ChartTone } from '../../shared/lib/workbench-labels';
import type { UiCategory } from '../../shared/ui/ui-types';
import UiButton from '../../shared/ui/UiButton.vue';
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

const chartToneToCategory: Partial<Record<ChartTone, UiCategory>> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

function statTone(stat: MarginalStatKey): ChartTone {
  return props.toneMap.get(stat) ?? preferredTone[stat];
}

function statCategory(tone: ChartTone): UiCategory | undefined {
  return chartToneToCategory[tone];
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
  <div class="ui-stack" data-gap="md">
    <div class="ui-split">
      <h3 class="subblock-title">{{ title || '1～10 条收益曲线' }}</h3>
      <div class="ui-cluster" data-gap="sm" role="group" aria-label="曲线图例">
        <UiButton
          v-for="entry in entries"
          :key="entry.stat"
          variant="outline"
          :tone="statCategory(statTone(entry.stat)) ? undefined : 'neutral'"
          size="md"
          :pressed="!hiddenStats.has(entry.stat)"
          class="legend-chip"
          :data-category="statCategory(statTone(entry.stat))"
          @click="toggleLegend(entry.stat)"
          @mouseenter="highlightStat(entry.stat)"
          @mouseleave="downplayStat(entry.stat)"
        >
          <span class="legend-swatch" aria-hidden="true" />
          <span>{{ statLabel(entry.stat) }}</span>
        </UiButton>
      </div>
    </div>

    <EChartCanvas
      ref="chartRef"
      :option="chartOption"
      :height="256"
      label="1至10条词条收益折线图"
      @chart-click="onChartClick"
    />

    <div class="ui-cluster" data-gap="xs" role="group" aria-label="选择追加词条数">
      <UiButton
        v-for="step in chartSteps"
        :key="step"
        variant="outline"
        tone="info"
        size="sm"
        :pressed="activeRoll === step"
        class="ui-tabular step-btn"
        @click="activeRoll = step"
      >{{ step }}</UiButton>
    </div>

    <div class="ui-cluster chart-readout" data-gap="sm">
      <span class="ui-tabular readout-title">追加 {{ activeRoll }} 条</span>
      <div v-if="activeReadouts.length" class="ui-cluster" data-gap="sm">
        <span
          v-for="item in activeReadouts"
          :key="item.stat"
          class="readout-chip"
          :data-category="statCategory(item.tone)"
          :data-tone="statCategory(item.tone) ? undefined : 'neutral'"
          :title="readoutTooltip(item.stat, item.point)"
        >
          <span class="legend-swatch" aria-hidden="true" />
          <span class="readout-stat">{{ item.label }}</span>
          <strong class="ui-tabular readout-value">{{ formatSignedPercent(item.point.cumulativeGain) }}</strong>
        </span>
      </div>
      <span v-else class="library-page-status">请至少开启一项词条曲线</span>
    </div>
  </div>
</template>
