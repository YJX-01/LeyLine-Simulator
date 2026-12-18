<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  buildTimelineEvolution,
  type TimelineEvolutionGroupBy,
} from '../../domain/analysis/chart-data';
import type { TimelineDamageSelectionSummary } from '../../domain/timeline';
import EChartCanvas from '../charts/EChartCanvas.vue';
import {
  buildGradientStackedAreaOption,
  buildStackedAreaOption,
  buildStackedBarOption,
} from '../charts/timeline-options';
import ChoiceGroup from '../ui/ChoiceGroup.vue';

type EvolutionView = 'gradient-area' | 'cumulative-area' | 'bar';

const props = withDefaults(defineProps<{
  composition?: TimelineDamageSelectionSummary | null;
  loading?: boolean;
}>(), {
  composition: null,
  loading: false,
});

const view = ref<EvolutionView>('gradient-area');
const groupBy = ref<TimelineEvolutionGroupBy>('actor');

const viewOptions = [
  { value: 'gradient-area', label: '渐变堆叠面积' },
  { value: 'cumulative-area', label: '累计堆叠面积' },
  { value: 'bar', label: '堆叠柱图' },
];

const groupOptions = [
  { value: 'actor', label: '按角色' },
  { value: 'element', label: '按元素' },
];

const evolutionData = computed(() => buildTimelineEvolution(props.composition, groupBy.value));

const hasContent = computed(() =>
  Boolean(props.composition && props.composition.hitCount > 1 && evolutionData.value.buckets.length > 0),
);

const chartAriaLabel = computed(() => {
  const map: Record<EvolutionView, string> = {
    'gradient-area': '时间轴时段伤害渐变堆叠面积图',
    'cumulative-area': '时间轴累计伤害堆叠面积图',
    bar: '时间轴分段伤害紧挨堆叠柱状图',
  };
  return map[view.value];
});

const chartOption = computed(() => {
  if (!hasContent.value) return null;
  if (view.value === 'gradient-area') {
    return buildGradientStackedAreaOption(evolutionData.value);
  }
  if (view.value === 'cumulative-area') {
    return buildStackedAreaOption(evolutionData.value);
  }
  return buildStackedBarOption(evolutionData.value);
});
</script>

<template>
  <section v-if="hasContent" class="library-section analysis-panel" aria-label="时间演进与爆发节奏">
    <header class="analysis-panel-head">
      <div class="head-title-group">
        <h2>时间演进与爆发节奏</h2>
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
      </div>
      <div class="head-controls">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="时间演进视图"
          :model-value="view"
          :options="viewOptions"
          @update:model-value="view = $event as EvolutionView"
        />
        <ChoiceGroup
          joined
          small
          tone="hydro"
          label="分组方式"
          :model-value="groupBy"
          :options="groupOptions"
          @update:model-value="groupBy = $event as TimelineEvolutionGroupBy"
        />
      </div>
    </header>

    <EChartCanvas
      v-if="chartOption"
      :option="chartOption"
      :height="320"
      :label="chartAriaLabel"
    />
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 12px;
  align-content: start;
  min-width: 0;
}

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
</style>
