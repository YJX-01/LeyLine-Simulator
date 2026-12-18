<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import { buildBuffChordGraph, type BuffChordMode } from '../../domain/analysis/chart-data';
import type { TimelineDamageSelectionSummary } from '../../domain/timeline';
import EChartCanvas from '../charts/EChartCanvas.vue';
import { buildBuffChordOption } from '../charts/matrix-options';
import ChoiceGroup from '../ui/ChoiceGroup.vue';

const props = withDefaults(defineProps<{
  result?: EffectAttributionResult | null;
  composition?: TimelineDamageSelectionSummary | null;
  roleName?: string;
  loading?: boolean;
}>(), {
  result: null,
  composition: null,
  roleName: undefined,
  loading: false,
});

const mode = ref<BuffChordMode>('source');

const modeOptions = [
  { value: 'source', label: '按来源' },
  { value: 'buff', label: '按增益项' },
];

const chordGraph = computed(() =>
  buildBuffChordGraph(props.result, props.composition, {
    mode: mode.value,
    fallbackRecipientName: props.roleName,
  }),
);

const hasContent = computed(() =>
  chordGraph.value.nodes.length >= 2 && chordGraph.value.links.length > 0,
);

const chartOption = computed(() =>
  hasContent.value ? buildBuffChordOption(chordGraph.value) : null,
);
</script>

<template>
  <section v-if="hasContent || loading" class="library-section analysis-panel" aria-label="增益作用和弦图">
    <header class="analysis-panel-head">
      <div class="head-title-group">
        <h2>增益作用和弦图</h2>
        <span v-if="loading" class="library-page-status" role="status">计算中</span>
      </div>
      <div v-if="hasContent" class="head-controls">
        <ChoiceGroup
          joined
          small
          tone="anemo"
          label="和弦维度"
          :model-value="mode"
          :options="modeOptions"
          @update:model-value="mode = $event as BuffChordMode"
        />
      </div>
    </header>

    <p v-if="!hasContent" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '暂无可绘制的增益作用关系' }}
    </p>

    <EChartCanvas
      v-else-if="chartOption"
      :option="chartOption"
      :height="360"
      label="增益作用关系和弦图"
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
</style>
